// Vault logic on top of kdbxweb. No Electron here so it can be tested headless.
// Passwords never leave this module except through secret()/getEntry().
const fs = require('node:fs');
const kdbxweb = require('kdbxweb');
const { argon2d, argon2id } = require('hash-wasm');
const totp = require('./totp');
const { ProtectedValue, KdbxUuid } = kdbxweb;

const MAX_KDF_MEMORY_KIB = 1024 * 1024;      // 1 GiB
const MAX_KDF_WORK = 20_480;                  // MiB x passes (1 GiB x 20): tens of seconds at the very most
const MAX_KDF_LANES = 16;

const KDF_TIMEOUT_MS = 120_000;
const { Worker } = require('node:worker_threads');

// Runs the derivation in a worker thread that we can kill; falls back to the main thread only if a worker cannot even start.
function argon2Job(job) {
  return new Promise((resolve, reject) => {
    let w;
    try { w = new Worker(require('node:path').join(__dirname, 'argon2-worker.js'), { workerData: job }); } catch {
      const hash = job.type === 2 ? argon2id : argon2d;
      return hash({ password: job.password, salt: job.salt, parallelism: job.parallelism, iterations: job.iterations, memorySize: job.memory, hashLength: job.hashLength, outputType: 'binary' }).then(resolve, reject);
    }
    const timer = setTimeout(() => { w.terminate(); reject(new Error('Opening this database takes unusually long (heavy key derivation settings), so Kyuch stopped it')); }, KDF_TIMEOUT_MS);
    w.once('message', (m) => { clearTimeout(timer); w.terminate(); m.ok ? resolve(m.hash) : reject(new Error(m.error)); });
    w.once('error', (e) => { clearTimeout(timer); reject(e); });
  });
}

// Electron's BoringSSL has no crypto.argon2, so use WASM (memory is in KiB for both APIs).
kdbxweb.CryptoEngine.setArgon2Impl(async (pw, salt, memory, iterations, hashLength, parallelism, type, version) => {
  if (version !== 0x13) throw new Error('Argon2 v1.0 databases are not supported');
  // A hostile database can declare absurd key-derivation costs (hundreds of GB, billions of passes) just to hang or crash the app on open.
  // Legitimate settings sit far below these limits (Kyuch itself uses 64 MiB x 3).
  if (memory > MAX_KDF_MEMORY_KIB || parallelism > MAX_KDF_LANES || (memory / 1024) * iterations > MAX_KDF_WORK) {
    throw new Error('This database asks for unreasonably heavy key derivation settings, so Kyuch will not open it');
  }
  const out = await argon2Job({ password: new Uint8Array(pw), salt: new Uint8Array(salt), memory, iterations, hashLength, parallelism, type });
  return out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength);
});

// Final fallback when no folder up the chain sets a value.
const DEFAULTS = { autoType: true, searching: true, autoTypeSeq: '{USERNAME}{TAB}{PASSWORD}{ENTER}', clipboardClear: 12, typeDelay: 12 };
const NUM_KEYS = ['clipboardClear', 'typeDelay']; // stored in group customData (KDBX4 only)
const LIMITS = { clipboardClear: 86_400, typeDelay: 1000 }; // seconds / milliseconds; also what timers and the typing helper accept

const rawSetting = (g, key) => {
  if (key === 'autoType') return g.enableAutoType ?? null;
  if (key === 'searching') return g.enableSearching ?? null;
  if (key === 'autoTypeSeq') return g.defaultAutoTypeSeq || null;
  const v = (g.customData?.get('kyuch.' + key) ?? g.customData?.get('keeper.' + key))?.value; // keeper.* = pre-rename databases
  if (v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(n, LIMITS[key]) : null; // NaN/garbage = not set, so the value is inherited
};

// Walk up from the folder; first folder that sets the key wins.
function resolve(group, key) {
  for (let g = group; g; g = g.parentGroup) {
    const value = rawSetting(g, key);
    if (value !== null) return { value, from: g.name };
  }
  return { value: DEFAULTS[key], from: null };
}

const resolveAll = (group) => Object.fromEntries(Object.keys(DEFAULTS).map((k) => [k, resolve(group, k)]));

function writeSettings(g, s) {
  if ('autoType' in s) g.enableAutoType = s.autoType;
  if ('searching' in s) g.enableSearching = s.searching;
  if ('autoTypeSeq' in s) g.defaultAutoTypeSeq = s.autoTypeSeq || '';
  for (const k of NUM_KEYS) {
    if (!(k in s)) continue;
    g.customData ??= new Map();
    g.customData.delete('keeper.' + k);
    const n = Number(s[k]);
    if (s[k] === null || s[k] === '' || s[k] === undefined || !Number.isFinite(n)) g.customData.delete('kyuch.' + k);
    else g.customData.set('kyuch.' + k, { value: String(Math.min(LIMITS[k], Math.max(0, Math.round(n)))) });
  }
}

// kdbxweb's defaults (1 MiB, 2 passes) are far too weak; use 64 MiB / 3 passes / 2 lanes.
function hardenKdf(db) {
  const p = db.header.kdfParameters, T = kdbxweb.VarDictionary.ValueType;
  if (!p || p.get('M') === undefined) return; // AES-KDF (legacy) is replaced by upgrade()
  p.set('M', T.UInt64, new kdbxweb.Int64(64 * 1024 * 1024));
  p.set('I', T.UInt64, new kdbxweb.Int64(3));
  p.set('P', T.UInt32, 2);
}

// Windows antivirus / sync clients often hold a file open for a moment, which makes the replacing rename fail with EPERM/EBUSY: retry briefly.
async function renameReplacing(from, to, tries = 6) {
  for (let i = 0; ; i++) {
    try { return fs.renameSync(from, to); } catch (e) {
      if (i >= tries - 1 || !['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) throw e;
      await new Promise((r) => setTimeout(r, 80 * (i + 1)));
    }
  }
}

const str = (v) => (v instanceof ProtectedValue ? v.getText() : v || '');

// An entry's first address is the standard URL field. Further ones go in KP2A_URL, KP2A_URL_1, ... as Keepass2Android and KeePassXC name them.
const MAX_URLS = 10; // the standard one included
const urlKeys = (e) => [...e.fields.keys()].filter((k) => /^KP2A_URL(_\d+)?$/.test(k)).sort((a, b) => (Number(a.slice(9)) || 0) - (Number(b.slice(9)) || 0));
const moreUrls = (e) => urlKeys(e).map((k) => str(e.fields.get(k))).filter(Boolean);
// An entry another app gave more than the limit keeps them all; it just cannot gain any.
const checkUrls = (list, had = 0) => {
  if (list === undefined) return;
  if (!Array.isArray(list) || list.some((u) => typeof u !== 'string')) throw new Error('Invalid URL list');
  if (list.length > Math.max(MAX_URLS - 1, had)) throw new Error(`An entry can have up to ${MAX_URLS} URLs`);
};

class Vault {
  constructor(db, path) { this.db = db; this.path = path; this.rev = 0; this.savedRev = 0; }

  // `dirty` = changed since the last save STARTED. An edit made while a save is in flight bumps rev, so it still counts as unsaved afterwards.
  get dirty() { return this.rev !== this.savedRev; }
  touch() { this.rev++; }

  static async create(path, password, name = 'Kyuch') {
    const db = kdbxweb.Kdbx.create(new kdbxweb.Credentials(ProtectedValue.fromString(password)), name);
    db.upgrade(); // KDBX4 + Argon2 + custom data support
    hardenKdf(db);
    db.createRecycleBin();
    const v = new Vault(db, path);
    await v.save();
    return v;
  }

  static async open(path, password) {
    const buf = fs.readFileSync(path);
    const cred = new kdbxweb.Credentials(ProtectedValue.fromString(password));
    const db = await kdbxweb.Kdbx.load(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), cred);
    return new Vault(db, path);
  }

  get legacy() { return this.db.versionMajor < 4; }
  upgrade() { this.db.upgrade(); hardenKdf(this.db); this.touch(); }

  // opts.copy: write a backup elsewhere without switching this vault to it or clearing its unsaved state.
  // Saves run one after another: two at once (Ctrl+S twice, or auto-lock during a save) would fight over the temp file.
  save(path, opts) {
    const run = () => this._save(path, opts);
    this._saves = (this._saves ?? Promise.resolve()).then(run, run);
    return this._saves;
  }

  async _save(path = this.path, { copy = false } = {}) {
    const rev = this.rev;
    this.db.cleanup({ customIcons: true, historyRules: true }); // drop unused uploaded icons, trim history to the database's limits
    const data = Buffer.from(await this.db.save());
    let target = path;
    try { target = fs.realpathSync(path); } catch { /* new file */ } // a vault that is a symlink (sync folders): replace what it points to, not the link
    const tmp = target + '.tmp';
    try {
      fs.rmSync(tmp, { force: true });                  // never write through a pre-planted symlink at the temp name...
      const fd = fs.openSync(tmp, 'wx', 0o600);          // ...and fail if something sneaks in between (O_EXCL)
      try { fs.writeSync(fd, data); fs.fsyncSync(fd); } finally { fs.closeSync(fd); } // on disk before the rename, so a power cut cannot leave a truncated database
      await renameReplacing(tmp, target); // atomic: a crash mid-write can't corrupt the existing file
    } catch (e) {
      try { fs.rmSync(tmp, { force: true }); } catch { /* best effort */ }
      throw e;
    }
    if (!copy) { this.path = path; this.savedRev = rev; }
  }

  async changePassword(password) {
    await this.db.credentials.setPassword(ProtectedValue.fromString(password));
    this.db.meta.masterKeyChanged = new Date();
    this.touch();
  }

  // ---- custom icons (stored in the database, so other KeePass apps show them too) ----
  addIcon(png, name = 'icon') {
    const id = KdbxUuid.random();
    const data = png.buffer.slice(png.byteOffset, png.byteOffset + png.byteLength);
    this.db.meta.customIcons.set(id.id, { data, name, lastModified: new Date() });
    this.touch();
    return id.id;
  }
  icons() {
    return Object.fromEntries([...this.db.meta.customIcons].filter(([, i]) => i.data.byteLength <= 256 * 1024) // ours are ~64 px; a huge one is not an icon
      .map(([id, i]) => [id, 'data:image/png;base64,' + Buffer.from(i.data).toString('base64')]));
  }
  _setIcon(item, p) {
    if (p.icon !== undefined) item.icon = p.icon;
    if (p.customIcon === undefined) return;
    if (p.customIcon && !this.db.meta.customIcons.has(p.customIcon)) throw new Error('Icon not found');
    item.customIcon = p.customIcon ? new KdbxUuid(p.customIcon) : undefined;
  }

  // ---- lookup ----
  get root() { return this.db.getDefaultGroup(); }
  get binEnabled() { return !!(this.db.meta.recycleBinEnabled && this.db.meta.recycleBinUuid); } // databases from other apps may have it switched off
  get bin() { return this.binEnabled ? this.db.getGroup(this.db.meta.recycleBinUuid) : null; }
  group(id) { const g = this.db.getGroup(id); if (!g) throw new Error('Folder not found'); return g; }
  entry(id) {
    for (const e of this.root.allEntries()) if (e.uuid.id === id) return e;
    throw new Error('Entry not found');
  }
  owns(id) { return !!this.db.getGroup(id) || [...this.root.allEntries()].some((e) => e.uuid.id === id); } // does this id belong to this database?
  // Does it hold any folder or entry id that `other` also has? (A copy of the same file does.) Actions are routed by id, so such two cannot be open together.
  clashes(other) {
    const ids = (v) => [...v.root.allGroups(), ...v.root.allEntries()].map((x) => x.uuid.id), held = new Set(ids(other));
    return ids(this).some((id) => held.has(id));
  }
  // Copy an entry out of another open database (or this one) with everything it carries: custom fields, attachments, history, icon.
  importEntry(groupId, src, id) { this.db.importEntry(src.entry(id), this.group(groupId), src.db); this.touch(); }
  // "Copy whole": everything in another open database goes into a new folder here. Its Recycle Bin stays behind.
  importGroup(parentId, src, from = src.root, into = this.group(parentId)) {
    if (src === this) throw new Error('Choose a folder in another database');
    const g = this.db.createGroup(into, (from === src.root && src.db.meta.name) || from.name);
    for (const k of ['icon', 'notes', 'enableAutoType', 'enableSearching', 'defaultAutoTypeSeq']) g[k] = from[k];
    if (from.customData) g.customData = new Map(from.customData); // the folder's own Kyuch settings
    const image = from.customIcon && src.db.meta.customIcons.get(from.customIcon.id);
    if (image) { this.db.meta.customIcons.set(from.customIcon.id, image); g.customIcon = from.customIcon; }
    for (const e of from.entries) this.db.importEntry(e, g, src.db);
    for (const c of from.groups) if (c !== src.bin) this.importGroup(null, src, c, g);
    this.touch();
  }
  inBin(item) { const b = this.bin; for (let g = item; g; g = g.parentGroup) if (g === b) return true; return false; }

  // ---- renderer-safe view (no passwords) ----
  tree() {
    const bin = this.bin;
    const walk = (g) => {
      const eff = resolveAll(g);
      return {
        id: g.uuid.id, name: (g === this.root && this.db.meta.name) || g.name, icon: g.icon ?? 48, customIcon: g.customIcon?.id ?? null, notes: g.notes || '', isBin: g === bin,
        raw: Object.fromEntries(Object.keys(DEFAULTS).map((k) => [k, rawSetting(g, k)])),
        effective: eff,
        entries: g.entries.map((e) => ({
          id: e.uuid.id, title: str(e.fields.get('Title')), username: str(e.fields.get('UserName')),
          url: str(e.fields.get('URL')), moreUrls: moreUrls(e), notes: str(e.fields.get('Notes')), icon: e.icon ?? 0, customIcon: e.customIcon?.id ?? null,
          tags: e.tags, hasOtp: e.fields.has('otp'), searchable: eff.searching.value,
          autoType: e.autoType.enabled, autoTypeSeq: e.autoType.defaultSequence || '',
        })),
        groups: g.groups.map(walk),
      };
    };
    return walk(this.root);
  }

  // ---- folders ----
  addGroup(parentId, { name, icon, customIcon, notes, settings }) {
    const g = this.db.createGroup(this.group(parentId), name || 'New folder');
    this._setIcon(g, { icon, customIcon });
    g.notes = notes || '';
    writeSettings(g, settings || {});
    this.touch();
    return g.uuid.id;
  }

  updateGroup(id, { name, icon, customIcon, notes, settings }) {
    const g = this.group(id);
    if (name !== undefined && g !== this.root) g.name = name || 'New folder'; // an empty name would leave an unlabelled, hard-to-click row
    else if (name && name !== (this.db.meta.name || g.name)) g.name = this.db.meta.name = name; // renaming the database
    this._setIcon(g, { icon, customIcon });
    if (notes !== undefined) g.notes = notes;
    if (settings) writeSettings(g, settings);
    g.times.update();
    this.touch();
  }

  deleteGroup(id) {
    const g = this.group(id);
    if (g === this.root || g === this.bin) throw new Error('This folder cannot be deleted');
    this.remove(g);
    this.touch();
  }

  // Into the bin normally; for something already in the bin (or with no bin) it is gone for good. kdbxweb's remove() would just
  // leave an item that is already in the bin where it is, so permanent deletion has to be an explicit move to nowhere.
  remove(item) {
    if (this.inBin(item) || !this.binEnabled) this.db.move(item, null); else this.db.remove(item);
    this.touch();
  }

  move(id, toId) {
    const to = this.group(toId);
    const item = this.db.getGroup(id) || this.entry(id);
    if (item === this.root || item === this.bin) throw new Error('This folder cannot be moved');
    if (item.entries) for (let g = to; g; g = g.parentGroup) if (g === item) throw new Error('Cannot move a folder into itself');
    this.db.move(item, to);
    this.touch();
  }

  // ---- entries ----
  addEntry(groupId, props) {
    checkUrls(props.moreUrls);
    const e = this.db.createEntry(this.group(groupId));
    this._fill(e, props);
    return e.uuid.id;
  }

  updateEntry(id, props) {
    const e = this.entry(id);
    checkUrls(props.moreUrls, urlKeys(e).length);
    if (!this._differs(id, props)) return; // pressing OK without changing anything must not add an identical history snapshot (it holds the password)
    e.pushHistory();
    this._fill(e, props);
    e.times.update();
  }

  _differs(id, p) {
    const cur = this.getEntry(id);
    return Object.keys(p).some((k) => k in cur && JSON.stringify(k === 'customIcon' ? p[k] || null : p[k]) !== JSON.stringify(cur[k]));
  }

  _fill(e, p) {
    const set = { title: 'Title', username: 'UserName', url: 'URL', notes: 'Notes' };
    for (const [k, f] of Object.entries(set)) if (p[k] !== undefined) e.fields.set(f, p[k]);
    if (p.password !== undefined) e.fields.set('Password', ProtectedValue.fromString(p.password));
    if (p.moreUrls !== undefined) this._setMoreUrls(e, p.moreUrls.map((u) => u.trim()).filter(Boolean));
    this._setIcon(e, p);
    if (p.tags !== undefined) e.tags = p.tags;
    if (p.otp !== undefined) { // otpauth:// link in the protected 'otp' field, as KeePassXC does
      if (p.otp) { totp.parse(p.otp); e.fields.set('otp', ProtectedValue.fromString(p.otp)); } else e.fields.delete('otp');
    }
    if (p.autoType !== undefined) e.autoType.enabled = !!p.autoType;
    if (p.autoTypeSeq !== undefined) e.autoType.defaultSequence = p.autoTypeSeq || undefined;
    this.touch();
  }

  _setMoreUrls(e, list) {
    if (JSON.stringify(list) === JSON.stringify(moreUrls(e))) return; // unchanged: leave the other app's field names alone
    const old = new Map(urlKeys(e).map((k) => [str(e.fields.get(k)), e.fields.get(k)])); // a value that was stored protected stays protected
    for (const k of urlKeys(e)) e.fields.delete(k);
    list.forEach((u, i) => e.fields.set(i ? `KP2A_URL_${i}` : 'KP2A_URL', old.get(u) ?? u));
  }

  deleteEntry(id) { this.remove(this.entry(id)); }

  // Full entry including the password, for the edit dialog only.
  getEntry(id) {
    const e = this.entry(id);
    return { id, title: str(e.fields.get('Title')), username: str(e.fields.get('UserName')), password: str(e.fields.get('Password')),
      url: str(e.fields.get('URL')), moreUrls: moreUrls(e), notes: str(e.fields.get('Notes')), icon: e.icon ?? 0, customIcon: e.customIcon?.id ?? null, tags: e.tags, otp: str(e.fields.get('otp')),
      autoType: e.autoType.enabled, autoTypeSeq: e.autoType.defaultSequence || '' };
  }

  secret(id, field) { return str(this.entry(id).fields.get(field)); }
  url(id, n = 0) { const e = this.entry(id); return n ? moreUrls(e)[n - 1] ?? '' : str(e.fields.get('URL')); } // n: 0 = the first address

  // Current one-time code for an entry, or null if it has none. Throws a readable error if the stored data is unusable.
  otpInfo(id, now = Date.now()) {
    const raw = this.secret(id, 'otp');
    if (!raw) return null;
    try { return totp.code(totp.parse(raw), now); } catch (e) { throw new Error('Unsupported one-time password data: ' + e.message); }
  }

  // Everything auto-type needs for one entry, with inherited settings resolved.
  typeInfo(id) {
    const e = this.entry(id);
    const eff = resolveAll(e.parentGroup);
    return {
      enabled: e.autoType.enabled && eff.autoType.value,
      seq: e.autoType.defaultSequence || eff.autoTypeSeq.value,
      delay: eff.typeDelay.value,
      fields: { USERNAME: this.secret(id, 'UserName'), PASSWORD: this.secret(id, 'Password'), URL: this.secret(id, 'URL'),
        TITLE: this.secret(id, 'Title'), NOTES: this.secret(id, 'Notes'), OTP: this.otpInfo(id)?.code ?? '' },
    };
  }

  clipboardClear(id) { return resolve(this.entry(id).parentGroup, 'clipboardClear').value; }
}

module.exports = { Vault, DEFAULTS, resolve, resolveAll };
