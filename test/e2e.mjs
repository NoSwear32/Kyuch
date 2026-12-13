// UI smoke test (drives the real app with Playwright; it is not a dependency of this project).
// Run:  PLAYWRIGHT_FROM=/path/to/a/folder-with-node_modules-containing-playwright  node test/e2e.mjs
// It needs the release signing key (see RELEASING.md) to sign its mock update, and never types into your real windows.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
if (!process.env.PLAYWRIGHT_FROM) throw new Error('Set PLAYWRIGHT_FROM to a folder whose node_modules contains playwright');
const require = createRequire(path.join(process.env.PLAYWRIGHT_FROM, 'package.json'));
const { _electron } = require('playwright');
const K = path.resolve(import.meta.dirname, '..'), T = '/tmp/kt';
import http from 'node:http'; import crypto from 'node:crypto'; import os from 'node:os';
const keyPath = os.homedir() + '/.config/kyuch-release/ed25519.pem';
const debBytes = crypto.randomBytes(1_500_000); let tamper = false, slow = false;
const sig = crypto.sign(null, debBytes, crypto.createPrivateKey(fs.readFileSync(keyPath))).toString('base64');
const mock = http.createServer((req, res) => {
  const base = 'http://127.0.0.1:' + mock.address().port;
  if (req.url === '/api') return res.end(JSON.stringify({ tag_name: 'v9.9.9', body: 'Mock release notes', html_url: base, assets: [
    { name: 'kyuch_9.9.9_amd64.deb', browser_download_url: base + '/d.deb', size: 1_500_000 }, { name: 'kyuch_9.9.9_amd64.deb.sig', browser_download_url: base + '/d.sig' }] }));
  if (req.url === '/d.deb') {
    const body = tamper ? Buffer.concat([debBytes, Buffer.from('x')]) : debBytes;
    res.setHeader('content-length', body.length);
    if (!slow) return res.end(body);
    let i = 0; const timer = setInterval(() => { if (i >= body.length) { clearInterval(timer); return res.end(); } res.write(body.subarray(i, i + 100_000)); i += 100_000; }, 120);
    req.on('close', () => clearInterval(timer)); return;
  }
  if (req.url === '/d.sig') return res.end(sig);
  res.statusCode = 404; res.end();
});
await new Promise((r) => mock.listen(0, '127.0.0.1', r));
fs.rmSync(T + '/ud', { recursive: true, force: true }); fs.rmSync(T + '/e2e.kdbx', { force: true });
fs.mkdirSync(T + '/ud', { recursive: true }); fs.writeFileSync(T + '/ud/config.json', JSON.stringify({ autoUpdateCheck: false }));
const app = await _electron.launch({ executablePath: K + '/node_modules/electron/dist/electron', args: ['.', '--user-data-dir=' + T + '/ud'], cwd: K, env: { ...process.env, ELECTRON_ENABLE_LOGGING: '1', KYUCH_UPDATE_API: 'http://127.0.0.1:' + mock.address().port + '/api' } });
// The tests get a clipboard of their own: the real one is yours, and on Wayland a window can only set it while it has focus.
await app.evaluate(({ clipboard }) => { let held = ''; clipboard.writeText = (t) => { held = String(t); }; clipboard.readText = () => held; clipboard.clear = () => { held = ''; }; });
await app.evaluate(({ dialog, BrowserWindow }, f) => {
  dialog.showSaveDialog = async () => ({ canceled: false, filePath: f });
  dialog.showMessageBox = async () => ({ response: 1 });
  const w = BrowserWindow.getAllWindows()[0]; w.show(); w.focus(); w.webContents.setBackgroundThrottling(false);
}, T + '/e2e.kdbx');
const page = await app.firstWindow();
await page.evaluate(() => { window.__confirms = []; window.confirm = (m) => { window.__confirms.push(m); return true; }; }); // record and accept window.confirm() prompts
const confirms = () => page.evaluate(() => window.__confirms);
const errs = []; page.on('pageerror', (e) => errs.push(e.message)); page.on('console', (m) => m.type() === 'error' && errs.push(m.text()));
const shot = async (n) => { const b = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString('base64')); fs.writeFileSync(`${T}/${n}.png`, Buffer.from(b, 'base64')); };
const shotWin = async (n, name) => { const b = await app.evaluate(async ({ BrowserWindow }, nm) => (await BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes(nm)).webContents.capturePage()).toPNG().toString('base64'), name); fs.writeFileSync(`${T}/${n}.png`, Buffer.from(b, 'base64')); };
const shotEditor = (n) => shotWin(n, 'editor.html');
// Entry/folder editor, Settings and the generator are separate popup windows. These helpers open one and hand back that window's page.
const openWin = async (action, ready, a = app) => {
  const [pop] = await Promise.all([a.waitForEvent('window'), action()]);
  await pop.waitForSelector(ready);
  return pop;
};
const openEditor = (action) => openWin(action, '#entryForm:not([hidden]), #folderForm:not([hidden])');
const viaLogoMenu = (id, pg = page) => async () => { await pg.click('#brandBtn'); await pg.click(id); };
const settingsWin = (a = app, pg = page) => openWin(viaLogoMenu('#mSettings', pg), '#tabGeneral', a);
const genWin = () => openWin(() => page.click('#btnGen'), '#genDlg[open]');
const addEntryWin = () => openEditor(async () => { await page.click('#btnAdd'); await page.click('#addEntry'); });
const addFolderWin = () => openEditor(async () => { await page.click('#btnAdd'); await page.click('#addFolder'); });
const editEntryWin = () => openEditor(() => page.click('#detail button:has-text("Edit")'));
const closeWinOn = async (pop, selector, pg) => { const closed = pop.waitForEvent('close'); await pop.click(selector).catch((e) => { if (!/has been closed/.test(e.message)) throw e; }); await closed; await pg.waitForTimeout(200); };
const closeWin = (pop, selector) => closeWinOn(pop, selector, page);
const saveWin = (pop) => closeWin(pop, '#edSave');
const cancelWin = (pop) => closeWin(pop, '#edCancel');
const rowsOf = (p) => p.evaluate(() => [...document.querySelectorAll('#gList .genrow input')].map((i) => i.value));
const ok = (c, m) => { if (!c) throw new Error('FAIL: ' + m); console.log('ok:', m); };

await page.click('#btnNewDb');
await page.fill('#nPw', 'hunter2'); await page.fill('#nPw2', 'hunter2'); await page.press('#nPw2', 'Enter');
await page.waitForSelector('#app:not([hidden])');
ok(true, 'database created and app shown');

// folder with settings, then nested folder inheriting
const wWork = await addFolderWin();
await wWork.fill('#fName', 'Work'); await wWork.selectOption('#sAuto', 'true'); await wWork.fill('#sSeq', '{PASSWORD}{ENTER}'); await wWork.fill('#sClip', '30');
await saveWin(wWork);
await page.click('.node:has-text("Work")');
const wDeep = await addFolderWin(); await wDeep.fill('#fName', 'Deep'); await wDeep.waitForTimeout(100);
ok((await wDeep.getAttribute('#sSeq', 'placeholder')).includes('{PASSWORD}{ENTER}') && (await wDeep.getAttribute('#sSeq', 'placeholder')).includes('Work'), 'child placeholder shows inherited sequence + source');
ok((await wDeep.getAttribute('#sClip', 'placeholder')).includes('30'), 'child placeholder shows inherited clipboard time');
await saveWin(wDeep);
await page.click('.node:has-text("Deep")');

// entry
const wGit = await addEntryWin();
ok((await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)) === 2 && await page.evaluate(() => !document.getElementById('entryForm')), 'New entry opens in a window of its own, not inside the main window');
await wGit.fill('#eTitle', 'GitHub'); await wGit.fill('#eUser', 'octo'); await wGit.fill('#ePass', 's3cret!'); await wGit.fill('#eUrl', 'github.com'); await wGit.fill('#eNotes', 'my comment');
await saveWin(wGit);
await page.waitForSelector('tbody tr');
await page.click('tbody tr');
const det = await page.textContent('#detail');
ok(det.includes('GitHub') && det.includes('octo') && det.includes('my comment') && !det.includes('s3cret'), 'detail shows entry without password');
await page.click('#detail button:has-text("Show")');
ok((await page.textContent('#detail')).includes('s3cret!'), 'show reveals password');
await page.click('#detail .field:has-text("Username") button');
ok(await app.evaluate(({ clipboard }) => clipboard.readText()) === 'octo', 'copy username -> clipboard');
await page.click('#detail .field:has-text("Password") button:has-text("Copy")');
ok(await app.evaluate(({ clipboard }) => clipboard.readText()) === 's3cret!', 'copy password -> clipboard');
await shot('main');

// search + save + lock + unlock
const sw = () => page.evaluate(() => Math.round(document.getElementById('search').getBoundingClientRect().width));
ok((await sw()) === 0 && await page.isVisible('#btnSearch'), 'search is a magnifying glass until pressed');
await page.click('#btnSearch'); await page.waitForTimeout(350);
ok((await sw()) > 150 && await page.evaluate(() => document.activeElement.id === 'search'), 'pressing the magnifier expands it into a focused search field');
await page.fill('#search', 'octo'); ok((await page.textContent('#list')).includes('Work / Deep'), 'search finds entry with folder path');
await page.evaluate(() => document.getElementById('search').blur()); await page.waitForTimeout(350);
ok((await sw()) > 150, 'a search with text stays open when it loses focus');
await page.focus('#search'); await page.keyboard.press('Escape'); await page.waitForTimeout(350);
ok((await sw()) === 0 && (await page.inputValue('#search')) === '' && (await page.locator('tbody tr').count()) >= 0, 'Escape clears the search and shrinks it back to the magnifier');
await page.click('#btnSave');
await page.click('#btnLock'); await page.waitForSelector('#lock:not([hidden])'); await shot('lock');
const lockText = await page.textContent('#lock'); const recentText = await page.textContent('#recent');
ok(recentText.trim() === 'e2e' && !lockText.includes('/') && !/\.kdbx/i.test(lockText), 'database list shows only the name (no path, no .kdbx): ' + JSON.stringify(recentText.trim()));
await page.click('#recent button');
ok((await page.textContent('#unlockPath')) === 'e2e', 'unlock form shows only the name');
const tryOpen = (p) => page.evaluate((path) => kyuch.call('db:open', { path, password: 'x' }).then(() => 'no error', (e) => e.message), p);
const stranger = await tryOpen('/tmp/kt/never-chosen.kdbx');
ok(stranger === 'That file was not chosen in a file dialog', 'the page cannot name a file the user never picked: ' + stranger);
const creating = await page.evaluate(() => kyuch.call('db:create', { path: '/tmp/kt/evil-overwrite.kdbx', password: 'x' }).then(() => 'created', (e) => e.message));
ok(creating === 'That file was not chosen in a file dialog' && !fs.existsSync('/tmp/kt/evil-overwrite.kdbx'), 'db:create refuses a path that did not come from the save dialog');
fs.renameSync(T + '/e2e.kdbx', T + '/e2e.moved');
const gone = await tryOpen(T + '/e2e.kdbx'); fs.renameSync(T + '/e2e.moved', T + '/e2e.kdbx');
ok(gone === 'That database file no longer exists' && !gone.includes('/tmp'), 'a deleted database gives a plain message without the path: ' + gone);
await page.fill('#unlockPw', 'wrong'); await page.press('#unlockPw', 'Enter');
await page.waitForFunction(() => document.getElementById('lockErr').textContent.length);
ok((await page.textContent('#lockErr')) === 'Wrong master password', 'wrong password rejected with message');
await page.fill('#unlockPw', 'hunter2'); await page.press('#unlockPw', 'Enter');
await page.waitForSelector('#app:not([hidden])');
await shot('unlocked');
ok((await page.textContent('#tree')).includes('Deep'), 'data persisted across lock/unlock');
ok(errs.length === 0, 'no renderer errors ' + errs.join('|'));
// auto-lock with an open dialog and unsaved edits: must save, lock, and leave no dialog/password on screen
await page.evaluate(async () => { await kyuch.call('group:add', { parentId: S.dbs[0].root.id, name: 'Dirty' }); });
const wLock = await addEntryWin(); await wLock.fill('#eTitle', 'Unsaved'); await wLock.fill('#ePass', 'plaintext-pw');
await page.evaluate(() => lock(true));
await page.waitForSelector('#lock:not([hidden])'); await page.waitForTimeout(500);
ok(wLock.isClosed() && await page.evaluate(() => document.querySelectorAll('dialog[open]').length === 0), 'locking closes an open editor window (and the plaintext password in it) and any dialog');
await page.click('#recent button'); await page.fill('#unlockPw', 'hunter2'); await page.press('#unlockPw', 'Enter');
await page.waitForSelector('#app:not([hidden])');
ok((await page.textContent('#tree')).includes('Dirty'), 'auto-lock saved unsaved edits before locking');
// branding, generator, theme
const logoInfo = (sel) => page.evaluate((s) => { const el = document.querySelector(s), cs = getComputedStyle(el), r = el.getBoundingClientRect(); return { w: r.width, h: r.height, mask: cs.maskImage || cs.webkitMaskImage, bg: cs.backgroundColor }; }, sel);
const pngLoads = (name) => page.evaluate((n) => new Promise((res) => { const i = new Image(); i.onload = () => res(i.naturalWidth > 0); i.onerror = () => res(false); i.src = n; }), name);
const bar = await logoInfo('#brand');
ok(bar.mask.includes('logo-text.png') && bar.h === 18 && Math.abs(bar.w / bar.h - 3.149) < 0.05 && await pngLoads('logo-text.png') && await pngLoads('logo-mark.png'), 'the name logo is drawn in the toolbar (mask image loads, correct proportions): ' + JSON.stringify(bar));
const wG = await genWin();
ok((await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)) === 2 && await page.evaluate(() => !document.getElementById('genDlg')), 'the generator opens in a window of its own, not inside the main window');
ok((await wG.inputValue('#gOut')).length === 20, 'generator opens with a 20 char password');
await wG.fill('#gLenN', '32'); await wG.dispatchEvent('#gLenN', 'input'); await wG.uncheck('#gSymbols');
const gp = await wG.inputValue('#gOut');
ok(gp.length === 32 && /^[A-Za-z0-9]+$/.test(gp), 'length + symbol toggle respected: ' + gp.length);
await wG.click('#gCopy'); await wG.waitForTimeout(150);
ok(await app.evaluate(({ clipboard }) => clipboard.readText()) === gp, 'generator Copy puts the password on the clipboard');
await wG.check('#gMulti');
ok(await wG.isVisible('#gCountWrap') && await wG.isVisible('#gList') && !(await wG.isVisible('#gOut')), 'multiple-passwords checkbox reveals the count box and the list');
const rows = () => rowsOf(wG);
await wG.fill('#gCount', '30'); await wG.dispatchEvent('#gCount', 'input');
const r30 = await rows(); ok(r30.length === 30 && r30.every((p) => /^[A-Za-z0-9]{32}$/.test(p)) && new Set(r30).size === 30, '30 distinct passwords generated with the current settings');
await wG.fill('#gCount', '99'); await wG.dispatchEvent('#gCount', 'change');
ok((await wG.inputValue('#gCount')) === '30' && (await rows()).length === 30, 'count is capped at 30');
await wG.fill('#gCount', '4'); await wG.dispatchEvent('#gCount', 'change');
await wG.click('#gCopy'); await wG.waitForTimeout(150);
const four = await rows(), clip = await app.evaluate(({ clipboard }) => clipboard.readText());
ok(four.length === 4 && clip === four.join('\n'), 'Copy all puts exactly the 4 listed passwords on the clipboard');
await wG.fill('#gCount', '12'); await shotWin('genmulti', 'genwin.html'); await wG.fill('#gCount', '4');
await wG.click('#gRegen'); ok(JSON.stringify(await rows()) !== JSON.stringify(four), 'Regenerate makes a fresh list');
await wG.uncheck('#gMulti');
await wG.press('#gLenN', 'Enter'); await wG.waitForTimeout(300);
ok(!wG.isClosed(), 'Enter in a generator field does not close the generator window');
ok((await wG.inputValue('#gOut')).length === 32 && !(await wG.isVisible('#gList')), 'unchecking returns to a single password');
await closeWin(wG, '#genForm button[value=cancel]');
ok(wG.isClosed(), 'Close closes the generator window');
const wG2 = await genWin(); await closeWin(wG2, '#edX');
const wG3 = await genWin(); const g3 = wG3.waitForEvent('close'); await wG3.evaluate(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))).catch(() => {}); await g3;
ok(wG2.isClosed() && wG3.isClosed(), 'the generator window also closes with its X button and Escape');
const wGen = await addEntryWin(); await wGen.click('#eGen'); const gp2 = await wGen.inputValue('#gOut'); await wGen.click('#gUse'); await wGen.waitForFunction(() => document.getElementById('ePass').value !== '', null, { timeout: 5000 }).catch(() => {}); // the page fills the field a moment after the dialog closes
ok((await wGen.inputValue('#ePass')) === gp2 && gp2.length === 32, 'Use password fills the entry form');
ok((await wGen.inputValue('#gOut')) === '', 'generator output wiped after closing');
await wGen.click('#eGen'); await wGen.check('#gMulti'); await wGen.fill('#gCount', '3');
ok(!(await wGen.isVisible('#gUse')), 'single "Use password" button is replaced by per-row Use buttons');
const pick = (await rowsOf(wGen))[1]; await wGen.click('#gList .genrow:nth-child(2) button.primary');
await wGen.waitForTimeout(250); // the wipe runs a tick after the dialog closes
ok((await wGen.inputValue('#ePass')) === pick && (await wGen.evaluate(() => document.querySelectorAll('#gList .genrow').length)) === 0, 'a row\'s Use fills the entry form with exactly that password, then the list is wiped');
await wGen.evaluate(() => localStorage.removeItem('kyuch.gen'));
await cancelWin(wGen);
const bg = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
const setTheme = (theme) => page.evaluate((th) => kyuch.call('cfg:set', { autoLockMin: 5, altTabDelayMs: 500, theme: th }).then((c) => { S.cfg = c; applyTheme(c.theme); }), theme); // keep the page's saved settings in step, like the real controls do
await setTheme('light'); const lightBg = await bg();
await page.click('#themeBtn'); await page.waitForTimeout(200);
const darkBg = await bg(); await shot('dark');
ok(lightBg !== darkBg && darkBg === 'rgb(27, 29, 34)', 'theme button switches light -> dark: ' + lightBg + ' -> ' + darkBg);
await page.click('#themeBtn'); await page.waitForTimeout(200);
ok((await bg()) === lightBg, 'theme button switches back to light'); await shot('light');
await setTheme('dark'); ok((await bg()) === darkBg, 'settings theme "dark" applies');
await setTheme('system');
// Themes: 8 cards, live preview, Cancel reverts, Apply saves, the logo takes the theme colour
const bodyBg = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
await setTheme('dark');
ok((await logoInfo('#brand')).bg === 'rgb(248, 88, 0)', 'default themes keep the brand-orange logo');
const wS = await settingsWin();
ok((await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('settings.html')).isModal())) && await page.evaluate(() => !document.getElementById('settingsDlg')), 'Settings opens in its own modal window, not inside the main window');
const cardIds = await wS.evaluate(() => [...document.querySelectorAll('#aThemes .theme-card')].map((c) => c.dataset.theme));
ok(JSON.stringify(cardIds) === JSON.stringify(['system', 'dark', 'light', 'ocean', 'forest', 'amethyst', 'sand', 'blossom']), 'Settings offers 8 themes: ' + cardIds.join(', '));
const tabs = await wS.evaluate(() => [...document.querySelectorAll('[data-tab]')].map((b) => b.textContent));
ok(JSON.stringify(tabs) === JSON.stringify(['General', 'Appearance', 'Auto-type', 'Security', 'Accessibility']), 'Settings is split into tabs, with an Accessibility tab: ' + tabs.join(', '));
ok(await wS.isVisible('#aLock') && !(await wS.isVisible('#aThemes')) && !(await wS.isVisible('#aButtons')), 'only the General tab is showing at first');
await wS.click('#tabAppearance');
ok(await wS.isVisible('#aThemes') && !(await wS.isVisible('#aLock')), 'the Appearance tab swaps in the theme picker');
const sBg = () => wS.evaluate(() => getComputedStyle(document.body).backgroundColor);
const primaryBg = () => wS.evaluate(() => getComputedStyle(document.getElementById('edSave')).backgroundColor);
ok((await primaryBg()) === 'rgb(248, 88, 0)', 'Dark theme: primary buttons are the brand orange');
await wS.click('#aThemes [data-theme="light"]');
ok((await primaryBg()) === 'rgb(201, 66, 0)', 'Light theme: primary buttons are a deeper orange (readable with white text)');
await wS.click('#aThemes [data-theme="dark"]');
await shotWin('themes', 'settings.html');
await wS.click('#aThemes [data-theme="ocean"]');
ok((await sBg()) === 'rgb(11, 26, 38)', 'clicking a theme previews it live (Ocean)');
ok((await bodyBg()) === 'rgb(27, 29, 34)', 'the main window keeps its theme until Apply');
await cancelWin(wS);
ok((await bodyBg()) === 'rgb(27, 29, 34)', 'Cancel leaves the saved theme');
const wS2 = await settingsWin();
await wS2.click('#tabAppearance'); await wS2.click('#aThemes [data-theme="blossom"]'); await saveWin(wS2);
ok((await bodyBg()) === 'rgb(251, 241, 245)' && (await page.evaluate(() => kyuch.call('cfg:get'))).theme === 'blossom', 'Apply saves the chosen theme and the main window follows (Blossom)');
const expectBg = { ocean: 'rgb(11, 26, 38)', forest: 'rgb(14, 26, 20)', amethyst: 'rgb(23, 18, 31)', sand: 'rgb(245, 239, 227)', blossom: 'rgb(251, 241, 245)' };
for (const [name, bg] of Object.entries(expectBg)) { await setTheme(name); if ((await bodyBg()) !== bg) throw new Error('FAIL: theme ' + name + ' background ' + (await bodyBg())); await shot('theme-' + name); }
ok(true, 'all five new themes apply their own colours');
await setTheme('system');
// title bar size (was 44 px; -20% = 35 px) and smaller window buttons
const dims = await page.evaluate(() => ({ bar: document.getElementById('top').getBoundingClientRect().height, btn: document.getElementById('wMin').getBoundingClientRect().width, glyph: document.querySelector('#wClose svg').getBoundingClientRect().width }));
ok(Math.round(dims.bar) === 35 && Math.round(dims.btn) === 24 && Math.round(dims.glyph) === 12, 'title bar is 35 px tall, window buttons are 24 px circles: ' + JSON.stringify(dims));
// Alt+Tab delay is in milliseconds, default 500
await page.evaluate(() => kyuch.call('cfg:set', { autoLockMin: 5, altTabDelayMs: 500, theme: 'system' }));
const wA = await settingsWin();
ok((await wA.textContent('body')).includes('Alt+Tab delay (milliseconds') && (await wA.inputValue('#aDelay')) === '500', 'Settings shows the Alt+Tab delay in milliseconds, default 500');
ok(!(await wA.isChecked('#aAutoUpd')), 'Settings has the daily update check switch (off in this run)');
ok(await wA.isChecked('#aConfirmRm'), 'Settings has "Ask before removing a database from the list" (on by default)');
await wA.click('#tabAutotype'); await wA.fill('#aDelay', '250'); await wA.click('#tabGeneral'); await wA.check('#aAutoUpd'); await saveWin(wA);
ok((await page.evaluate(() => kyuch.call('cfg:get'))).altTabDelayMs === 250, 'new Alt+Tab delay is saved (250 ms)');
ok((await page.evaluate(() => kyuch.call('cfg:get'))).autoUpdateCheck === true, 'daily update check switch is saved');
await page.evaluate(() => kyuch.call('cfg:set', { autoUpdateCheck: false }));
const partial = await page.evaluate(() => kyuch.call('cfg:set', { confirmRemoveDb: true }));
ok(partial.altTabDelayMs === 250 && partial.autoLockMin === 5, 'cfg:set with a single key leaves every other setting alone');
await page.evaluate(() => kyuch.call('cfg:set', { autoLockMin: 5, altTabDelayMs: 500, theme: 'system', autoUpdateCheck: false }));
await page.evaluate(() => kyuch.call('cfg:set', { autoLockMin: 5, altTabDelayMs: 500, theme: 'system' }));
// One-time password tab
const totpMod = require(K + '/totp.js');
const near = (input, digits) => [-30000, 0, 30000].map((d) => totpMod.code(totpMod.parse(input, { digits }), Date.now() + d).code); // tolerate a window rollover mid-test
const wOtp = await addEntryWin();
await wOtp.fill('#eTitle', 'OTP Site'); await wOtp.fill('#ePass', 'pw-otp');
ok(await wOtp.isVisible('#tabBtnOtp') && await wOtp.isVisible('#eUser') && !(await wOtp.isVisible('#panelOtp')), 'entry editor has a Details tab (active) and a One-time password tab');
await wOtp.click('#tabBtnOtp');
ok(await wOtp.isVisible('#panelOtp') && !(await wOtp.isVisible('#eUser')), 'One-time password tab replaces the details fields');
await wOtp.fill('#oSecret', 'JBSWY3DPEHPK3PXP');
await wOtp.waitForFunction(() => /^\d{3} \d{3}$/.test(document.getElementById('oCode').textContent));
const shown = (await wOtp.textContent('#oCode')).replace(' ', '');
await shotEditor('otp'); ok(near('JBSWY3DPEHPK3PXP').includes(shown) && await wOtp.isVisible('#oBar'), 'secret key shows the matching 6-digit code with a countdown: ' + shown);
await wOtp.fill('#oSecret', 'otpauth://totp/Ex:me?secret=JBSWY3DPEHPK3PXP&issuer=Ex&digits=8&period=60&algorithm=SHA256');
await wOtp.waitForFunction(() => document.getElementById('oCode').textContent.replace(' ', '').length === 8);
const linkVals = await wOtp.evaluate(() => [oDigits.value, oPeriod.value, oAlg.value, oDigits.disabled]);
ok(JSON.stringify(linkVals) === JSON.stringify(['8', '60', 'SHA256', true]), 'a pasted otpauth:// link fills (and locks) digits, period and algorithm');
await wOtp.fill('#oSecret', '1!!');
await wOtp.waitForFunction(() => document.getElementById('oErr').textContent.length > 0);
await wOtp.click('#edSave'); await wOtp.waitForTimeout(300);
ok(!wOtp.isClosed() && await wOtp.isVisible('#panelOtp'), 'an invalid secret blocks saving and keeps the OTP tab open');
await wOtp.fill('#oSecret', 'JBSWY3DPEHPK3PXP');
await wOtp.waitForFunction(() => /^\d{3} \d{3}$/.test(document.getElementById('oCode').textContent));
ok(JSON.stringify(await wOtp.evaluate(() => [oDigits.value, oPeriod.value, oAlg.value, oDigits.disabled])) === JSON.stringify(['6', '30', 'SHA1', false]), 'replacing a link with a bare secret resets digits/period/algorithm to defaults');
await saveWin(wOtp);
ok(wOtp.isClosed(), 'the editor window, and the secret in it, is gone after saving');
await page.click('tbody tr:has-text("OTP Site")');
await page.waitForFunction(() => /^\d{3} \d{3}$/.test((document.querySelector('#detail .otpcode') || {}).textContent || ''));
const dShown = (await page.textContent('#detail .otpcode')).replace(' ', '');
ok((await page.textContent('#detail')).includes('One-time password') && near('JBSWY3DPEHPK3PXP').includes(dShown), 'detail pane shows the live code: ' + dShown);
await page.click('#detail .field:has-text("One-time password") button'); await page.waitForTimeout(200);
const copied = await app.evaluate(({ clipboard }) => clipboard.readText());
ok(near('JBSWY3DPEHPK3PXP').includes(copied), 'Copy puts the current code (not the secret) on the clipboard ' + JSON.stringify({ length: copied.length, digits: /^\d+$/.test(copied), toast: await page.textContent('#toast') })); // tolerant of a 30 s window rollover
const wEd = await editEntryWin(); await wEd.click('#tabBtnOtp');
await wEd.waitForFunction(() => /^\d{3} \d{3}$/.test(document.getElementById('oCode').textContent));
ok((await wEd.inputValue('#oSecret')).startsWith('otpauth://totp/') && (await wEd.inputValue('#oSecret')).includes('JBSWY3DPEHPK3PXP'), 'editing shows the stored otpauth:// link');
await cancelWin(wEd);
ok(wEd.isClosed(), 'cancel closes the editor window, taking the secret with it');

// ---- fixes from the code review ----
// keyboard navigation: the entry list and the folder tree work without a mouse, and focus survives re-rendering
await page.click('.node:has-text("Deep")');
await page.focus('tbody tr >> nth=0'); await page.keyboard.press('Enter');
await page.keyboard.press('ArrowDown');
ok(await page.evaluate(() => entries.get(selEntry).e.title === 'OTP Site' && document.activeElement.matches('tbody tr.sel')), 'entry list: Enter selects, ArrowDown moves the selection and keeps the focus');
await page.focus('.node:has-text("Work")'); await page.keyboard.press('ArrowDown');
ok(await page.evaluate(() => groups.get(selGroup).g.name === 'Deep' && document.activeElement.matches('.node.sel')), 'folder tree: ArrowDown selects the next folder and keeps the focus');
// recycle bin: first delete moves it there, deleting it from the bin is really permanent
await page.evaluate(async () => { setState(await kyuch.call('entry:add', { groupId: S.dbs[0].root.id, title: 'ToBin' })); });
await page.click('.node:has-text("e2e")'); await page.click('tbody tr:has-text("ToBin")'); await page.click('#detail button:has-text("Delete")'); await page.waitForTimeout(300);
await page.click('.node:has-text("Recycle Bin")');
ok(await page.isVisible('tbody tr:has-text("ToBin")'), 'a deleted entry lands in the Recycle Bin');
await page.click('tbody tr:has-text("ToBin")'); await page.click('#detail button:has-text("Delete")'); await page.waitForTimeout(300);
const cf = await confirms();
ok((await page.locator('tbody tr:has-text("ToBin")').count()) === 0 && /Recycle Bin/.test(cf.at(-2)) && /Permanently delete/.test(cf.at(-1)), 'deleting from the bin is permanent, and the prompt says so: ' + cf.at(-1));
// master password change needs the new password twice
const wP = await settingsWin();
await wP.click('#tabAutotype'); const hasLayout = await wP.isVisible('#aLayout') && (await wP.inputValue('#aLayout')) === 'auto'; await wP.click('#tabSecurity');
ok(hasLayout && await wP.isVisible('#aPwBox') && await wP.isVisible('#aPwDb'), 'Settings has a keyboard layout choice for auto-type (Linux) and the master password fields');
await wP.fill('#aNewPw', 'abc'); await wP.fill('#aNewPw2', 'abd'); await wP.click('#edSave'); await wP.waitForTimeout(250);
ok(!wP.isClosed() && (await wP.textContent('#aErr')).includes('do not match'), 'a mistyped new master password is refused before anything is saved');
await wP.fill('#aNewPw', ''); await wP.fill('#aNewPw2', ''); await cancelWin(wP);
// a stored OTP link the user did not touch is saved exactly as it was (extra parameters survive)
const keepUri = 'otpauth://totp/X?secret=JBSWY3DPEHPK3PXP&extra=keepme&digits=7';
const keepId = await page.evaluate(async (u) => { setState(await kyuch.call('entry:add', { groupId: S.dbs[0].root.id, title: 'KeepOtp', otp: u })); return [...entries.values()].find((x) => x.e.title === 'KeepOtp').e.id; }, keepUri);
await page.click('.node:has-text("e2e")'); await page.click('tbody tr:has-text("KeepOtp")'); const wKeep = await editEntryWin();
await wKeep.fill('#eNotes', 'edited without touching the OTP tab'); await saveWin(wKeep);
const afterEdit = await page.evaluate((id) => kyuch.call('entry:get', { id }), keepId);
ok(afterEdit.otp === keepUri && afterEdit.notes.startsWith('edited'), 'an untouched OTP link is saved exactly as stored');
// pressing OK on an entry without changing anything adds no history



// Add menu, icon picker Cancel, custom icon, window controls, About + update flow
await page.click('#btnAdd'); ok(await page.isVisible('#addMenu') && (await page.textContent('#addMenu')).includes('Entry') && (await page.textContent('#addMenu')).includes('Folder'), 'Add button opens a menu with Entry and Folder');
await shot('addmenu'); await page.keyboard.press('Escape'); ok(!(await page.isVisible('#addMenu')), 'Escape closes the Add menu');
const wI = await addEntryWin();
await wI.click('#eIcon'); await wI.waitForSelector('#iconDlg[open]');
ok((await wI.locator('#iconGrid button').count()) === 140 && await wI.evaluate(() => [...document.querySelectorAll('#iconGrid .kic')].every((k) => k.style.backgroundPosition)), 'the icon picker offers all 140 icons (69 KeePass + the new set), drawn from the sprite sheet');
await shotEditor('icons');
await wI.click('#iconGrid button[title="#85"]'); await wI.waitForTimeout(150);
const pos = await wI.evaluate(() => getComputedStyle(document.querySelector('#eIcon .kic')).backgroundPosition.split(' ').map(parseFloat));
ok(Math.abs(pos[0] - 500 / 9) < 0.1 && Math.abs(pos[1] - 800 / 13) < 0.1 && (await wI.evaluate(() => getComputedStyle(document.querySelector('#eIcon .kic')).backgroundImage)).includes('icons.png'), 'picking icon #85 shows that cell of the sprite on the button (inline CSSOM styles pass the CSP): ' + pos);
await wI.click('#eIcon'); await wI.waitForSelector('#iconDlg[open]');
await wI.click('#iconClose'); await wI.waitForTimeout(150);
ok(!(await wI.evaluate(() => document.getElementById('iconDlg').open)) && !wI.isClosed(), 'icon picker Cancel closes it and keeps the editor window open');
await app.evaluate(({ dialog }, f) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [f] }); }, K + '/brand/png/icon-64.png');
await wI.fill('#eTitle', 'Iconic'); await wI.click('#eIcon'); await wI.click('#iconAdd'); await wI.waitForTimeout(400);
ok(await wI.evaluate(() => !document.getElementById('iconDlg').open && !!document.querySelector('#eIcon img.ico')), 'adding a custom icon applies it and shows it on the button');
await saveWin(wI);
await page.click('tbody tr:has-text("Iconic")');
ok(await page.evaluate(() => !!document.querySelector('#detail h2 img.ico') && !!document.querySelector('tbody tr.sel img.ico')), 'custom icon shown in the list and detail pane');
// the editor window can be dismissed without saving, and the main page contains no editor forms any more
const wEsc = await addEntryWin(); await wEsc.fill('#eTitle', 'never saved');
const escClosed = wEsc.waitForEvent('close'); await wEsc.evaluate(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))).catch(() => {}); await escClosed; await page.waitForTimeout(200);
ok(wEsc.isClosed() && (await page.locator('tbody tr:has-text("never saved")').count()) === 0, 'Escape closes the editor window without saving');
const wX = await addFolderWin(); await closeWin(wX, '#edX');
ok(wX.isClosed(), 'the X button closes the editor window');
const wMod = await addEntryWin();
ok((await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('editor.html')).isModal())), 'the editor is modal over the main window');
await cancelWin(wMod);
ok(await page.evaluate(() => !document.getElementById('entryForm') && !document.getElementById('entryDlg') && !document.getElementById('folderForm')), 'the main window has no entry or folder form any more');
await page.click('#btnSave'); await page.waitForTimeout(300);
const wasMax = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isMaximized());
await page.click('#wMax'); await page.waitForTimeout(500);
ok((await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isMaximized())) === !wasMax, 'maximize button toggles the window');
await page.click('#wMax'); await page.waitForTimeout(300);
await page.click('#wMin'); await page.waitForTimeout(500);
ok(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isMinimized()), 'minimize button minimizes the window');
await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.restore(); w.show(); w.focus(); }); await page.waitForTimeout(400);
await viaLogoMenu('#mAbout')(); await page.waitForSelector('#aboutDlg[open]');
ok((await page.textContent('#aboutVersion')).includes(JSON.parse(fs.readFileSync(K + '/package.json', 'utf8')).version) && (await page.textContent('#aboutDlg')).includes('Made by NoSwear32') && await page.evaluate(() => document.querySelectorAll('#aboutDlg .logomark, #aboutDlg .logoword').length === 2), 'About shows logo, version and author');
await page.click('#updCheck'); await page.waitForFunction(() => document.getElementById('updStatus').textContent.includes('available')); await shot('about');
ok((await page.textContent('#updNotes')).includes('Mock release notes') && await page.isVisible('#updInstall'), 'update check finds the newer (mock) release');
slow = true;
await page.click('#updInstall');
await page.waitForFunction(() => { const b = document.getElementById('updBar'); return !b.hidden && b.value > 0 && b.value < b.max; });
ok(await page.isVisible('#updBar') && await page.isVisible('#updCancel') && !(await page.isVisible('#updInstall')), 'while downloading: a progress bar and Cancel replace the Download button');
await shot('updating');
ok((await page.evaluate(() => getComputedStyle(document.getElementById('updCancel')).backgroundColor)) === 'rgb(217, 58, 63)', 'the Cancel button is red');
ok(/\d+\.\d of 1\.4 MB \(\d+%\)/.test(await page.textContent('#updPct')), 'progress text shows size and percent: ' + (await page.textContent('#updPct')));
const v1 = await page.evaluate(() => document.getElementById('updBar').value); await page.waitForTimeout(300);
ok((await page.evaluate(() => document.getElementById('updBar').value)) > v1, 'the bar keeps advancing');
await page.click('#updCancel');
await page.waitForFunction(() => document.getElementById('updStatus').textContent === 'Download cancelled.');
ok(await page.isVisible('#updInstall') && !(await page.isVisible('#updCancel')) && !(await page.isVisible('#updBar')), 'Cancel stops the download and brings back the Download button');
slow = false;
await page.click('#updInstall'); await page.waitForFunction(() => /verified|failed/i.test(document.getElementById('updStatus').textContent));
ok((await page.textContent('#updStatus')).includes('signature verified'), 'signed update downloads and verifies: ' + (await page.textContent('#updStatus')).slice(0, 60));
tamper = true;
await page.click('#updCheck'); await page.waitForFunction(() => document.getElementById('updStatus').textContent.includes('available')); await page.click('#updInstall');
await page.waitForFunction(() => /failed/i.test(document.getElementById('updStatus').textContent));
ok((await page.textContent('#updStatus')).includes('Signature check FAILED'), 'tampered update is refused'); tamper = false;
await page.click('#aboutForm button[value=cancel]');
await page.click('tbody tr:has-text("Iconic")');
// ---- right-click menu on an entry ----
await page.evaluate(async () => { setState(await kyuch.call('entry:add', { groupId: S.dbs[0].root.id, title: 'Linky', username: 'lin', password: 'linpw', url: 'example.org', icon: 85 })); });
await page.click('.node:has-text("e2e")');
ok(await page.evaluate(() => { const k = [...document.querySelectorAll('tbody tr')].find((r) => r.textContent.includes('Linky')).querySelector('.kic'); return !!k && getComputedStyle(k).backgroundPosition !== '0% 0%'; }), 'list rows draw the new sprite icons');
await app.evaluate(({ shell }) => { globalThis.__opened = []; shell.openExternal = async (u) => { globalThis.__opened.push(u); }; }); // never open a real browser from a test
await page.click('tbody tr:has-text("Linky")', { button: 'right' });
const ctxText = await page.textContent('#ctxMenu');
ok(await page.isVisible('#ctxMenu') && ['Edit entry', 'Copy username', 'Copy password', 'Auto-type', 'Open URL', 'Open with', 'Move to', 'Delete'].every((t) => ctxText.includes(t)), 'right-clicking an entry opens its menu: ' + ctxText.replace(/\s+/g, ' '));
await shot('ctxmenu');
await page.click('#ctxMenu button:has-text("Copy username")'); await page.waitForTimeout(150);
ok(!(await page.isVisible('#ctxMenu')) && await app.evaluate(({ clipboard }) => clipboard.readText()) === 'lin', 'Copy username from the menu copies it and closes the menu');
await page.click('tbody tr:has-text("Linky")', { button: 'right' }); await page.click('#ctxMenu button:has-text("Copy password")'); await page.waitForTimeout(150);
ok(await app.evaluate(({ clipboard }) => clipboard.readText()) === 'linpw', 'Copy password from the menu');
await page.click('tbody tr:has-text("Linky")', { button: 'right' }); await page.click('#ctxMenu button:has-text("Open URL")'); await page.waitForTimeout(200);
ok(JSON.stringify(await app.evaluate(() => globalThis.__opened)) === JSON.stringify(['https://example.org']), 'Open URL uses the browser chosen in Settings (here the system default)');
await page.click('tbody tr:has-text("Linky")', { button: 'right' }); await page.hover('#ctxMenu .subwrap:has-text("Open with")');
const owText = await page.textContent('#ctxMenu .subwrap:has-text("Open with") .sub');
ok(await page.isVisible('#ctxMenu .sub') && owText.includes('System default'), '"Open with" lists the browsers to choose from: ' + owText.replace(/\s+/g, ' ').trim());
await shot('openwith');
await page.click('#ctxMenu .sub button:has-text("System default")'); await page.waitForTimeout(200);
ok((await app.evaluate(() => globalThis.__opened)).length === 2, 'choosing a browser in "Open with" opens the link');
const badBrowser = await page.evaluate(() => kyuch.call('entry:open', { id: [...entries.values()].find((x) => x.e.title === 'Linky').e.id, browser: 'sh -c evil' }).then(() => 'opened', (e) => e.message));
ok(badBrowser === 'Unknown browser' && (await app.evaluate(() => globalThis.__opened)).length === 2, 'a browser that is not in the fixed list is refused');
await page.click('tbody tr:has-text("Iconic")', { button: 'right' });
ok(await page.isDisabled('#ctxMenu button:has-text("Open URL")') && await page.isDisabled('#ctxMenu button:has-text("Open with")'), 'an entry without a URL has Open URL / Open with greyed out');
await page.keyboard.press('Escape'); ok(!(await page.isVisible('#ctxMenu')), 'Escape closes the entry menu');
await page.click('tbody tr:has-text("Linky")', { button: 'right' }); await page.hover('#ctxMenu .subwrap:has-text("Move to")');
const mvText = await page.textContent('#ctxMenu .subwrap:has-text("Move to") .sub');
ok(mvText.includes('Work') && mvText.includes('Deep') && !mvText.includes('Recycle Bin'), '"Move to" lists the folders (not the Recycle Bin): ' + mvText.replace(/\s+/g, ' ').trim());
await page.click('#ctxMenu .sub button:has-text("Deep")'); await page.waitForTimeout(300);
ok((await page.locator('tbody tr:has-text("Linky")').count()) === 0, 'Move to sends the entry to that folder');
await page.click('.node:has-text("Deep")');
ok((await page.locator('tbody tr:has-text("Linky")').count()) === 1, 'the entry is now in the chosen folder');
const wCtx = await openEditor(async () => { await page.click('tbody tr:has-text("Linky")', { button: 'right' }); await page.click('#ctxMenu button:has-text("Edit entry")'); });
ok((await wCtx.inputValue('#eTitle')) === 'Linky', 'Edit entry from the menu opens the entry editor window'); await cancelWin(wCtx);
await page.click('tbody tr:has-text("Linky")', { button: 'right' }); await page.click('#ctxMenu button:has-text("Delete")'); await page.waitForTimeout(300);
ok((await page.locator('tbody tr:has-text("Linky")').count()) === 0 && /Recycle Bin/.test((await confirms()).at(-1)), 'Delete from the menu asks, then moves the entry to the Recycle Bin');
await page.click('.node:has-text("e2e")');
// ---- notes under the buttons, icons vs letters, several databases at once, copying entries between them ----
await page.evaluate(async () => { setState(await kyuch.call('entry:add', { groupId: S.dbs[0].root.id, title: 'CopyA', username: 'ua', password: 'pa-secret', notes: 'note text', tags: ['t1'], otp: 'otpauth://totp/X?secret=JBSWY3DPEHPK3PXP', icon: 90 })); });
await page.evaluate(async () => { setState(await kyuch.call('entry:add', { groupId: S.dbs[0].root.id, title: 'CopyB', username: 'ub', password: 'pb-secret' })); });
await page.click('.node.dbroot'); await page.click('tbody tr:has-text("CopyA")');
ok(await page.evaluate(() => { const a = document.querySelector('#detail .actions'), n = document.querySelector('#detail .notesbox'); return !!n && !!(a.compareDocumentPosition(n) & Node.DOCUMENT_POSITION_FOLLOWING); }), 'the comments are shown below the Auto-type / Edit / Delete buttons');
const looks = (sel) => page.evaluate((q) => { const b = document.querySelector(q), i = b.querySelector('svg.bi'), l = b.querySelector('.bl'); return { icon: !!i && getComputedStyle(i).display !== 'none', label: !!l && getComputedStyle(l).display !== 'none', name: b.getAttribute('aria-label') || b.title }; }, sel);
const checkIcons = async (wantIcon) => {
  for (const sel of ['#btnAdd', '#btnSave', '#btnLock', '#btnGen', '#themeBtn']) { const l = await looks(sel); if (!l.name || l.icon !== wantIcon || l.label === wantIcon) throw new Error('FAIL: ' + sel + ' ' + JSON.stringify(l)); }
  const inDetail = await page.evaluate(() => [...document.querySelectorAll('#detail button, #list .bar button')].map((b) => [b.getAttribute('aria-label'), getComputedStyle(b.querySelector('svg.bi') || b).display, b.querySelector('svg.bi') ? 'svg' : 'none']));
  return inDetail;
};
const inIcons = await checkIcons(true);
ok(inIcons.length >= 8 && inIcons.every(([n, , k]) => n && k === 'svg'), 'every button has an icon (add, save, lock, generator, theme, folder settings, delete folder, copy, show, auto-type, edit, delete): ' + inIcons.map((x) => x[0]).join(', '));
const sp = await looks('#btnSearch'); ok(sp.icon && !sp.label, 'the search button is always a magnifier');
await page.click('#detail .field:has-text("Password") button >> nth=0');
ok(await page.evaluate(() => [...document.querySelectorAll('#detail .field')].find((f) => f.textContent.startsWith('Password')).querySelector('button').getAttribute('aria-label')) === 'Hide', 'Show turns into Hide (eye-off icon) when the password is shown'); await page.click('#detail .field:has-text("Password") button >> nth=0');
await shot('icons-mode');
await page.evaluate(() => kyuch.call('cfg:set', { theme: 'dark' })); await page.waitForTimeout(250);
const tc = await page.evaluate(() => getComputedStyle(document.getElementById('btnSave')).color);
ok(/^rgb\((2[0-9]{2}|1[89][0-9])/.test(tc), 'the icons take the text colour, which is near white on the dark themes: ' + tc);
await page.evaluate(() => kyuch.call('cfg:set', { theme: 'system' })); await page.waitForTimeout(150);
const wAcc = await settingsWin(); await wAcc.click('#tabAccess');
ok(await wAcc.isVisible('#aButtons') && (await wAcc.inputValue('#aButtons')) === 'icons', 'Settings > Accessibility offers icons or letters for the buttons (icons by default)');
await wAcc.selectOption('#aButtons', 'text'); await saveWin(wAcc); await page.waitForTimeout(200);
await checkIcons(false).catch((e) => { throw e; });
ok((await page.evaluate(() => document.body.dataset.buttons)) === 'text' && (await looks('#btnSave')).label && !(await looks('#btnSave')).icon, 'switching to letters shows the text labels instead of icons');
ok((await looks('#btnSearch')).icon, 'the search stays a magnifier in letters mode');
await shot('letters-mode');
await page.evaluate(() => kyuch.call('cfg:set', { buttonStyle: 'icons' })); await page.waitForTimeout(200);
ok((await looks('#btnSave')).icon, 'and back to icons');
// a second database, stacked under its own folder in the tree
fs.rmSync(T + '/second.kdbx', { force: true });
await app.evaluate(({ dialog }, f) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: f }); }, T + '/second.kdbx');
await viaLogoMenu('#mNew')(); await page.waitForSelector('#newDbDlg[open]');
await page.fill('#nPw', 'pw2'); await page.fill('#nPw2', 'pw2'); await page.press('#nPw2', 'Enter');
await page.waitForFunction(() => document.querySelectorAll('.node.dbroot').length === 2);
const roots = await page.evaluate(() => [...document.querySelectorAll('.node.dbroot')].map((n) => n.textContent.replace(/^\s*[▾▸]?\s*/, '').trim().replace(/ •$/, '')));
ok(JSON.stringify(roots) === JSON.stringify(['e2e', 'second']) && !(await page.isVisible('#lock')), 'a second database is added to the view without closing the first, stacked in the folder tree: ' + roots.join(' | '));
await shot('two-dbs');
// copy two entries from the first database into the second
await page.click('.node.dbroot >> nth=0'); await page.click('tbody tr:has-text("CopyA")'); await page.click('tbody tr:has-text("CopyB")', { modifiers: ['Control'] });
ok((await page.textContent('#detail')).includes('2 selected') && (await page.locator('tbody tr.sel').count()) === 2, 'Ctrl-click selects several entries');
await page.click('tbody tr:has-text("CopyB")', { button: 'right' });
ok((await page.textContent('#ctxMenu')).includes('2 selected') && !(await page.textContent('#ctxMenu')).includes('Copy username'), 'right-clicking a selection offers actions for all of them');
await page.hover('#ctxMenu .subwrap:has-text("Copy all to")');
const dests = await page.evaluate(() => [...document.querySelectorAll('#ctxMenu .subwrap')].find((w) => w.textContent.startsWith('Copy all to')).querySelectorAll('.sub button').values().map((b) => b.textContent.trim()).toArray());
ok(dests.includes('e2e') && dests.includes('second') && !dests.includes('Recycle Bin'), '"Copy all to" lists the folders of every open database: ' + dests.join(', '));
await shot('copyto');
await page.click('#ctxMenu .sub button:has-text("second")'); await page.waitForTimeout(400);
await page.click('.node.dbroot >> nth=1');
const rowsTxt = await page.textContent('#list');
ok(rowsTxt.includes('CopyA') && rowsTxt.includes('CopyB'), 'both entries now appear in the second database');
await page.click('.node.dbroot >> nth=0');
ok((await page.textContent('#list')).includes('CopyA'), 'and the originals are still in the first (copy, not move)');
const pair = await page.evaluate(async () => {
  const ids = (t) => [...entries.values()].filter((x) => x.e.title === t).map((x) => ({ id: x.e.id, db: x.db }));
  const [a1, a2] = ids('CopyA'); const g1 = await kyuch.call('entry:get', { id: a1.id }), g2 = await kyuch.call('entry:get', { id: a2.id });
  return { n: ids('CopyA').length, same: ['username', 'password', 'notes', 'otp', 'icon'].every((k) => g1[k] === g2[k]) && JSON.stringify(g1.tags) === JSON.stringify(g2.tags), diffId: a1.id !== a2.id, diffDb: a1.db !== a2.db, pw: g2.password };
});
ok(pair.n === 2 && pair.same && pair.diffId && pair.diffDb && pair.pw === 'pa-secret', 'the copy keeps username, password, notes, tags, icon and one-time password, under a new id: ' + JSON.stringify(pair));
ok(await page.evaluate(() => document.getElementById('btnSave').hasAttribute('data-dirty')), 'the Save button shows unsaved changes');
const moveAcross = await page.evaluate(() => { const a = [...entries.values()].find((x) => x.e.title === 'CopyA'); const other = [...groups.values()].find((x) => x.db !== a.db); return kyuch.call('move', { id: a.e.id, toId: other.g.id }).then(() => 'moved', (e) => e.message); });
ok(/Copy/.test(moveAcross), 'moving between databases is refused (copy is the way): ' + moveAcross);
const dropped = await page.evaluate(async () => { const b = [...entries.values()].find((x) => x.e.title === 'CopyB' && x.db === S.dbs[0].path); const to = S.dbs[1].root.id; await drop([b.e.id], to); return [...entries.values()].filter((x) => x.e.title === 'CopyB').length; });
ok(dropped === 3, 'dropping an entry onto a folder of another database copies it');
await page.click('#btnSave'); await page.waitForTimeout(500);
ok(await page.evaluate(() => S.dbs.every((d) => !d.dirty) && !document.getElementById('btnSave').hasAttribute('data-dirty')), 'Save writes every database with changes');
ok(fs.statSync(T + '/second.kdbx').size > 0, 'the second database file exists on disk');
// opening an already open database is refused; closing one leaves the other
const dup = await page.evaluate((p) => kyuch.call('db:open', { path: p, password: 'pw2' }).then(() => 'opened', (e) => e.message), T + '/second.kdbx');
ok(dup === 'That database is already open', 'the same database cannot be opened twice: ' + dup);
await page.click('.node.dbroot >> nth=1'); await viaLogoMenu('#mClose')(); await page.waitForFunction(() => document.querySelectorAll('.node.dbroot').length === 1);
ok(!(await page.isVisible('#lock')) && (await page.evaluate(() => kyuch.call('cfg:get'))).recent.every((r) => !r.endsWith('second.kdbx')), 'Close database closes just the selected one and takes it off the list, the first stays open');
// add it back with Open database…, with a wrong password first
await app.evaluate(({ dialog }, f) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [f] }); }, T + '/second.kdbx');
await viaLogoMenu('#mOpen')(); await page.waitForSelector('#pwDlg[open]');
await page.fill('#pwIn', 'nope'); await page.press('#pwIn', 'Enter'); await page.waitForTimeout(500);
ok(await page.evaluate(() => document.getElementById('pwDlg').open) && (await page.textContent('#pwErr')) === 'Wrong master password', 'Open database asks for the password in a dialog; a wrong one is reported there and the dialog stays');
await page.fill('#pwIn', 'pw2'); await page.press('#pwIn', 'Enter');
await page.waitForFunction(() => document.querySelectorAll('.node.dbroot').length === 2);
ok((await page.locator('.node.dbroot').count()) === 2, 'Open database adds another database to the view');
await page.click('.node.dbroot >> nth=1'); await page.click('#list tbody tr:has-text("CopyA")');
ok((await page.textContent('#status')).includes('second.kdbx'), 'the status bar shows the selected database');
// ---- "Select more" ----
await page.evaluate(async () => {
  const root = S.dbs[0].root.id;
  applyState(await kyuch.call('group:add', { parentId: root, name: 'Bulk' })); applyState(await kyuch.call('group:add', { parentId: root, name: 'Target' }));
  const bulk = S.dbs[0].root.groups.find((g) => g.name === 'Bulk').id;
  for (const title of ['S1', 'S2', 'S3', 'S4']) applyState(await kyuch.call('entry:add', { groupId: bulk, title, username: 'u', password: 'p' }));
  expanded.add(root); render();
});
const titles = (folder, db = 0) => page.evaluate(([f, d]) => (S.dbs[d].root.groups.find((g) => g.name === f)?.entries ?? []).map((e) => e.title).sort().join(), [folder, db]);
const more = '#list button[title="Select more"]', row = (t) => `#list tbody tr:has-text("${t}")`;
const openBulk = () => page.click('.node:has-text("Bulk")');
const tickTwo = async (a, b) => { await page.click(more); await page.click(row(a)); await page.click(row(b)); };
await openBulk(); await tickTwo('S1', 'S2');
ok((await page.locator('#list td.tick input:checked').count()) === 2 && (await page.textContent('#list .bar')).includes('2 selected'), 'Select more shows checkboxes, and a plain click ticks a row');
await page.click(more);
const selMenu = await page.textContent('#ctxMenu');
ok(await page.isVisible('#ctxMenu') && ['Move all to', 'Copy all to', 'Delete all', 'Cancel'].every((t) => selMenu.includes(t)), 'pressing Select more again offers Move all to, Copy all to, Delete all, Cancel');
await shot('selectmore');
await page.click('#ctxMenu button:has-text("Cancel")');
ok((await page.locator('#list td.tick').count()) === 0 && (await page.locator('#list tbody tr.sel').count()) === 0, 'Cancel leaves the mode with nothing selected');
await tickTwo('S1', 'S2'); await page.click(row('S3'), { button: 'right' }); await page.hover('#ctxMenu .subwrap:has-text("Move all to")');
await page.click('#ctxMenu .sub button:has-text("Target")'); await page.waitForTimeout(500);
ok(await titles('Target') === 'S1,S2' && await titles('Bulk') === 'S3,S4', 'right-click, Move all to moves exactly the ticked entries (not the row under the pointer)');
ok((await page.locator('#list td.tick').count()) === 0, 'and the mode ends');
await tickTwo('S3', 'S4'); await page.click(more); await page.hover('#ctxMenu .subwrap:has-text("Copy all to")');
await page.click('#ctxMenu .sub button:has-text("second")'); await page.waitForTimeout(500);
ok((await page.evaluate(() => S.dbs[1].root.entries.map((e) => e.title))).filter((t) => t === 'S3' || t === 'S4').length === 2 && await titles('Bulk') === 'S3,S4', 'Copy all to copies into another database and keeps the originals');
await openBulk(); await page.click(more); await page.click('#list', { button: 'right', position: { x: 40, y: 300 } });
ok(await page.isVisible('#ctxMenu') && await page.isDisabled('#ctxMenu button:has-text("Delete all")') && await page.isEnabled('#ctxMenu button:has-text("Cancel")'), 'right-click beside the rows with nothing ticked: only Cancel is active');
await page.keyboard.press('Escape'); await page.keyboard.press('Escape');
ok(!(await page.isVisible('#ctxMenu')) && (await page.locator('#list td.tick').count()) === 0, 'Esc closes the menu, then leaves the mode');
await tickTwo('S3', 'S4'); await page.click(more); await page.click('#ctxMenu button:has-text("Delete all")'); await page.waitForTimeout(500);
ok(await titles('Bulk') === '' && (await page.evaluate(() => S.dbs[0].root.groups.find((g) => g.isBin).entries.map((e) => e.title))).includes('S4'), 'Delete all moves the ticked entries to the Recycle Bin');
// ---- right-click a database ----
const dbMenu = async (n) => page.click(`.node.dbroot >> nth=${n}`, { button: 'right' });
await dbMenu(1);
const dbText = await page.textContent('#ctxMenu');
ok(['Copy whole', 'Edit', 'Close database'].every((t) => dbText.includes(t)), 'right-clicking a database offers Copy whole, Edit, Close database');
await page.hover('#ctxMenu .subwrap:has-text("Copy whole")');
const wholeDests = await page.evaluate(() => [...document.querySelectorAll('#ctxMenu .sub button')].map((b) => b.textContent.trim()));
ok(wholeDests[0] === 'e2e' && !wholeDests.includes('second'), 'Copy whole only offers folders of other databases: ' + wholeDests.join(', '));
await page.click('#ctxMenu .sub button >> nth=0'); await page.waitForTimeout(600);
ok((await titles('second')).includes('CopyA') && (await titles('second')).includes('S3'), 'Copy whole puts the database into a new folder of the other one');
const wDb = await openEditor(async () => { await dbMenu(1); await page.click('#ctxMenu button:has-text("Edit")'); });
ok(await wDb.inputValue('#fName') === 'second', 'Edit opens the settings of the whole database');
await wDb.fill('#fName', 'renamed db'); await saveWin(wDb); await page.waitForTimeout(400);
ok((await page.textContent('.node.dbroot >> nth=1')).includes('renamed db'), 'renaming it shows in the folder tree');
await page.evaluate(async () => applyState(await kyuch.call('group:update', { id: S.dbs[1].root.id, name: 'second' })));
await page.click('#btnSave'); await page.waitForTimeout(600);
await dbMenu(1); await page.click('#ctxMenu button:has-text("Close database")'); await page.waitForFunction(() => document.querySelectorAll('.node.dbroot').length === 1);
ok(true, 'Close database from the right-click menu closes that one');
await viaLogoMenu('#mOpen')(); await page.waitForSelector('#pwDlg[open]'); await page.fill('#pwIn', 'pw2'); await page.press('#pwIn', 'Enter');
await page.waitForFunction(() => document.querySelectorAll('.node.dbroot').length === 2);
fs.copyFileSync(T + '/second.kdbx', T + '/twin.kdbx');
const twin = await page.evaluate(async (p) => kyuch.call('db:open', { path: await kyuch.call('pick:open'), password: 'pw2' }).then(() => 'opened', (e) => e.message), await app.evaluate(({ dialog }, f) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [f] }); }, T + '/twin.kdbx'));
ok(/copy of a database/.test(twin), 'a copy of an open database file is refused, since both would answer to the same ids: ' + twin);
// lock locks all of them
await page.click('#btnLock'); await page.waitForSelector('#lock:not([hidden])');
ok((await page.locator('#recent .recentrow').count()) >= 1, 'Lock closes every open database');
await page.click('#recent .recentrow:has-text("e2e") .grow'); await page.fill('#unlockPw', 'hunter2'); await page.press('#unlockPw', 'Enter'); await page.waitForSelector('#app:not([hidden])');
await page.click('.node.dbroot');
// ---- "Add already opened database" ----
const savedRows = () => page.evaluate(() => [...document.querySelectorAll('#recent .recentrow .grow')].map((b) => b.textContent));
await viaLogoMenu('#mAddOpened')(); await page.waitForSelector('#lock:not([hidden])'); await page.waitForSelector('#recent .recentrow:has-text("second")');
ok(!(await savedRows()).some((t) => t.includes('e2e')) && await page.isVisible('#lockBack') && !(await page.isVisible('#btnAdd')), 'Add already opened database shows the saved databases that are not open: ' + (await savedRows()).join(', '));
await shot('addsaved');
await page.click('#lockBack');
ok(await page.isVisible('#app') && !(await page.isVisible('#lock')) && await page.isVisible('#btnAdd'), 'Back returns to the open database');
await viaLogoMenu('#mAddOpened')(); await page.waitForSelector('#lockBack:not([hidden])'); await page.keyboard.press('Escape');
ok(await page.isVisible('#app'), 'so does Esc');
await viaLogoMenu('#mAddOpened')(); await page.click('#recent .recentrow:has-text("second") .grow'); await page.fill('#unlockPw', 'pw2'); await page.press('#unlockPw', 'Enter');
await page.waitForFunction(() => document.querySelectorAll('.node.dbroot').length === 2);
ok(await page.isVisible('#app') && !(await page.isVisible('#lock')) && (await page.textContent('#status')).includes('second.kdbx'), 'the saved database opens next to the current one and is selected');
ok(await page.evaluate(() => [...document.querySelectorAll('#logoMenu button')].every((b) => b.title.length > 10)), 'every option in the logo menu explains itself on hover');
ok(await page.evaluate(() => { const b = [...document.querySelectorAll('#tools button[data-i]')].map((x) => x.getBoundingClientRect()); return b.at(-1).right - b[0].left < 120; }), 'the top-left icons sit close together');
await page.click('#btnLock'); await page.waitForSelector('#lock:not([hidden])');
await page.click('#recent .recentrow:has-text("e2e") .grow'); await page.fill('#unlockPw', 'hunter2'); await page.press('#unlockPw', 'Enter'); await page.waitForSelector('#app:not([hidden])');
await page.click('.node.dbroot');

// ---- several URLs in one entry ----
const wU = await addEntryWin();
await wU.fill('#eTitle', 'Many'); await wU.fill('#eUrl', 'one.example');
await wU.click('#eUrlAdd'); await wU.click('#eUrlAdd');
const extra = wU.locator('#eMoreUrls input');
await extra.nth(0).fill('two.example'); await extra.nth(1).fill('three.example');
for (let i = 0; i < 7; i++) await wU.click('#eUrlAdd');
ok((await extra.count()) === 9 && await wU.isDisabled('#eUrlAdd'), '+ adds URL fields and stops at 10 in all');
await shotEditor('urls');
await wU.locator('#eMoreUrls button').last().click();
ok((await extra.count()) === 8 && await wU.isEnabled('#eUrlAdd'), 'removing one lets another be added');
await Promise.all([wU.waitForEvent('close'), extra.nth(1).press('Enter').catch(() => {})]); // the window closes under the key press
ok(true, 'Enter in a URL field saves (it does not press + or \u00d7)');
await page.click('tbody tr:has-text("Many")'); await page.waitForTimeout(200);
const urlLabels = await page.evaluate(() => [...document.querySelectorAll('#detail .field label')].map((l) => l.textContent).filter((t) => t.startsWith('URL')));
ok(urlLabels.join() === 'URL 1,URL 2,URL 3', 'the detail pane lists every URL, empty fields dropped: ' + urlLabels.join());
const before = (await app.evaluate(() => globalThis.__opened)).length;
await page.click('#detail .field:has-text("URL 2") button[aria-label="Open"]'); await page.click('#detail .field:has-text("URL 3") button[aria-label="Copy"]'); await page.waitForTimeout(300);
ok((await app.evaluate(() => globalThis.__opened)).slice(before).join() === 'https://two.example' && await app.evaluate(({ clipboard }) => clipboard.readText()) === 'three.example', 'Open and Copy act on their own URL');
await shot('manyurls');
await page.click('tbody tr:has-text("Many")', { button: 'right' }); await page.hover('#ctxMenu .subwrap:has-text("Open URL")');
await page.click('#ctxMenu .sub button:has-text("three.example")'); await page.waitForTimeout(300);
ok((await app.evaluate(() => globalThis.__opened)).at(-1) === 'https://three.example', 'right-click, Open URL offers each address');
await page.fill('#search', 'three.example').catch(async () => { await page.click('#btnSearch'); await page.fill('#search', 'three.example'); });
ok((await page.textContent('#list')).includes('Many'), 'search finds an entry by any of its URLs');
await page.fill('#search', ''); await page.click('.node.dbroot >> nth=0');
const wU2 = await openEditor(async () => { await page.click('tbody tr:has-text("Many")', { button: 'right' }); await page.click('#ctxMenu button:has-text("Edit entry")'); });
ok((await wU2.evaluate(() => [...document.querySelectorAll('#eMoreUrls input')].map((i) => i.value).join())) === 'two.example,three.example', 'the extra URLs are there when the entry is edited again');
await cancelWin(wU2);
await page.click('#btnSave'); await page.waitForTimeout(500);
// ---- window buttons, logo menu, Settings/About on the database screen ----
await page.hover('#wMin');
const circ = await page.evaluate(() => { const b = document.getElementById('wMin'), cs = getComputedStyle(b); return { bg: cs.backgroundColor, radius: cs.borderRadius, w: Math.round(b.getBoundingClientRect().width) }; });
ok(circ.bg === 'rgba(128, 128, 128, 0.34)' && circ.radius.includes('50%') && circ.w === 24, 'hovering a window button shows a gray circle: ' + JSON.stringify(circ));
await page.hover('#wClose');
ok((await page.evaluate(() => getComputedStyle(document.getElementById('wClose')).backgroundColor)) === 'rgba(128, 128, 128, 0.34)', 'the close button gets the same gray circle (no red)');
await page.click('#brandBtn');
const menuText = await page.textContent('#logoMenu');
ok(await page.isVisible('#logoMenu') && ['New database', 'Open database', 'Lock', 'Close database', 'Settings', 'About', 'Quit Kyuch'].every((s) => menuText.includes(s)), 'clicking the logo opens a menu with database, lock, settings and quit actions');
await page.hover('#mSettings');
ok((await page.evaluate(() => getComputedStyle(document.getElementById('mSettings')).backgroundColor)) !== 'rgba(0, 0, 0, 0)', 'logo menu items light up on hover like the other menus');
await page.keyboard.press('Escape'); ok(!(await page.isVisible('#logoMenu')), 'Escape closes the logo menu');
await page.click('#brandBtn'); await page.click('#mLock'); await page.waitForSelector('#lock:not([hidden])');
ok(await page.isVisible('#brandBtn') && !(await page.locator('#btnSettings, #btnAbout').count()) && !(await page.isVisible('#btnAdd')) && !(await page.isVisible('#btnSave')), 'Settings and About are gone from the toolbar (they live in the logo menu); the database screen keeps the logo menu and hides the vault-only buttons');
await page.click('#brandBtn');
ok(await page.isVisible('#mSettings') && await page.isVisible('#mAbout') && !(await page.isVisible('#mLock')) && !(await page.isVisible('#mClose')), 'the logo menu on the database screen offers Settings and About, not Lock / Close');
await page.keyboard.press('Escape');
const mk = await logoInfo('#lock .logomark');
ok(mk.mask.includes('logo-mark.png') && Math.abs(mk.w / mk.h - 640 / 557) < 0.02 && await pngLoads('icons.png'), 'the new key logo is drawn with the right proportions: ' + JSON.stringify(mk));
const wL = await settingsWin();
ok((await wL.locator('#aThemes .theme-card').count()) === 8 && !(await wL.isVisible('#tabSecurity')) && (await wL.locator('#aBrowser option').first().textContent()) === 'System default', 'Settings opens without a database: themes, browser choice, no master-password fields');
ok(await wL.isChecked('#aTray') && await wL.isChecked('#aTrayLock'), 'closing to the tray (and locking when it goes there) is on by default');
await cancelWin(wL);
await viaLogoMenu('#mAbout')(); await page.waitForSelector('#aboutDlg[open]'); await page.click('#aboutForm button[value=cancel]');
await page.click('#recent button'); await page.fill('#unlockPw', 'hunter2'); await page.press('#unlockPw', 'Enter'); await page.waitForSelector('#app:not([hidden])');
// NOTE: real auto-type (Alt+Tab + typing) is deliberately NOT run here: it types into whatever window the desktop
// switches to, which on a real desktop is the developer's own app. Key events are covered by unit tests; the typing
// itself is covered by the sandboxed harness (a textarea in our own window). Verify Alt+Tab by hand.
await app.close();

// Daily update check: first launch shows the popup, the next launch within 24 h stays quiet, and the switch turns it off.
const launch = (ud) => _electron.launch({ executablePath: K + '/node_modules/electron/dist/electron', args: ['.', '--user-data-dir=' + ud], cwd: K,
  env: { ...process.env, KYUCH_UPDATE_API: 'http://127.0.0.1:' + mock.address().port + '/api', KYUCH_AUTOCHECK_DELAY_MS: '600' } });
const openDialogs = (pg) => pg.evaluate(() => [...document.querySelectorAll('dialog[open]')].map((d) => d.id));
fs.rmSync(T + '/ud2', { recursive: true, force: true });
let a2 = await launch(T + '/ud2'), p2 = await a2.firstWindow();
await p2.waitForSelector('#aboutDlg[open]', { timeout: 20000 });
const popup = await p2.textContent('#aboutDlg');
ok(popup.includes('Version 9.9.9 is available') && popup.includes('Mock release notes') && await p2.isVisible('#updInstall'), 'daily check: a popup offers the newer version on first launch of the day');
await a2.close();
const saved = JSON.parse(fs.readFileSync(T + '/ud2/config.json', 'utf8'));
ok(saved.lastUpdateCheck > Date.now() - 60000, 'the successful check is remembered');
a2 = await launch(T + '/ud2'); p2 = await a2.firstWindow(); await p2.waitForTimeout(3500);
ok((await openDialogs(p2)).length === 0, 'second launch within a day: no check, no popup');
await a2.close();
fs.rmSync(T + '/ud3', { recursive: true, force: true }); fs.mkdirSync(T + '/ud3', { recursive: true }); fs.writeFileSync(T + '/ud3/config.json', JSON.stringify({ autoUpdateCheck: false }));
a2 = await launch(T + '/ud3'); p2 = await a2.firstWindow(); await p2.waitForTimeout(3500);
ok((await openDialogs(p2)).length === 0, 'switched off in Settings: no check at launch');
await a2.close();

// ---- removing databases from the list (the file survives) and the close button minimizing to the tray ----
fs.rmSync(T + '/ud5', { recursive: true, force: true }); fs.mkdirSync(T + '/ud5', { recursive: true });
fs.writeFileSync(T + '/ud5/config.json', JSON.stringify({ autoUpdateCheck: false, recent: [T + '/e2e.kdbx', T + '/never-created.kdbx'] }));
const a5 = await launch(T + '/ud5'); const p5 = await a5.firstWindow();
await p5.waitForSelector('#recent .recentrow >> nth=1');
ok((await p5.locator('#recent .recentrow').count()) === 2 && (await p5.locator('#recent .trash').first().getAttribute('title')).includes('file is not deleted'), 'every database in the list has a trash can');
await p5.click('#recent .recentrow:nth-child(2) .trash'); await p5.waitForSelector('#rmDlg[open]');
ok((await p5.textContent('#rmDlg')).includes('never-created') && (await p5.textContent('#rmDlg')).includes("Don't show this again"), 'removing asks first, with a "Don\'t show this again" checkbox');
await p5.click('#rmForm button[value=cancel]'); await p5.waitForTimeout(150);
ok((await p5.locator('#recent .recentrow').count()) === 2, 'Cancel keeps the database in the list');
await p5.click('#recent .recentrow:nth-child(2) .trash'); await p5.waitForSelector('#rmDlg[open]'); await p5.click('#rmForm button.primary');
await p5.waitForFunction(() => document.querySelectorAll('#recent .recentrow').length === 1);
ok((await p5.evaluate(() => kyuch.call('cfg:get'))).confirmRemoveDb === true, 'without the checkbox the question keeps coming');
await p5.click('#recent .recentrow .trash'); await p5.waitForSelector('#rmDlg[open]'); await p5.check('#rmAsk'); await p5.click('#rmForm button.primary');
await p5.waitForFunction(() => document.querySelectorAll('#recent .recentrow').length === 0);
const cfg5 = JSON.parse(fs.readFileSync(T + '/ud5/config.json', 'utf8'));
ok(cfg5.recent.length === 0 && fs.existsSync(T + '/e2e.kdbx') && cfg5.confirmRemoveDb === false, 'removed databases leave the list (saved), the database file is untouched, and "Don\'t show again" is remembered');
await a5.evaluate(({ dialog }, f) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [f] }); }, T + '/e2e.kdbx');
await p5.click('#btnOpenDb'); await p5.fill('#unlockPw', 'hunter2'); await p5.press('#unlockPw', 'Enter'); await p5.waitForSelector('#app:not([hidden])');
ok(true, 'a removed database can be added again with Open file');
// "Don't show again" can be turned back on in Settings
const w5 = await settingsWin(a5, p5);
ok(!(await w5.isChecked('#aConfirmRm')), 'Settings shows the question as switched off');
await w5.check('#aConfirmRm'); await closeWinOn(w5, '#edSave', p5);
ok((await p5.evaluate(() => kyuch.call('cfg:get'))).confirmRemoveDb === true, 'Settings turns the question back on');
// Close database: asks about unsaved changes, then locks and removes the database from the list
await a5.evaluate(({ dialog }) => { globalThis.__answer = 2; dialog.showMessageBox = async () => ({ response: globalThis.__answer }); });
await p5.evaluate(async () => { setState(await kyuch.call('group:add', { parentId: S.dbs[0].root.id, name: 'Unsaved' })); });
await viaLogoMenu('#mClose', p5)(); await p5.waitForTimeout(400);
ok(!(await p5.isVisible('#lock')) && (await p5.evaluate(() => kyuch.call('cfg:get'))).recent.length === 1, 'Close database with unsaved changes asks first; Cancel keeps the database open and in the list');
await a5.evaluate(() => { globalThis.__answer = 1; });
await viaLogoMenu('#mClose', p5)(); await p5.waitForSelector('#lock:not([hidden])');
ok((await p5.locator('#recent .recentrow').count()) === 0 && (await p5.evaluate(() => kyuch.call('cfg:get'))).recent.length === 0 && fs.existsSync(T + '/e2e.kdbx'), 'Close database locks it, takes it off the list, and keeps the file');
await p5.click('#btnOpenDb'); await p5.fill('#unlockPw', 'hunter2'); await p5.press('#unlockPw', 'Enter'); await p5.waitForSelector('#app:not([hidden])');
ok(!(await p5.evaluate(() => [...document.querySelectorAll('#tree .node')].some((n) => n.textContent.includes('Unsaved')))), 'Close database > "Don\'t save" really discarded the change');
await a5.evaluate(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 1 }); });
await p5.click('#wClose'); await p5.waitForTimeout(800);
const visible = () => a5.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible());
ok(!(await visible()) && (await p5.evaluate(() => S === null)), 'the close button hides the window to the tray, and locks the database on the way');
await a5.evaluate(({ app }) => app.emit('second-instance'));      // launching Kyuch again brings the hidden window back
await p5.waitForTimeout(400);
ok(await visible(), 'a hidden window comes back when Kyuch is started again');
await p5.evaluate(() => kyuch.call('cfg:set', { closeToTray: false }));
const closed = a5.waitForEvent('close'); await p5.click('#wClose');
await Promise.race([closed, new Promise((_, rej) => setTimeout(() => rej(new Error('FAIL: the app did not quit with "minimize to tray" off')), 15000))]);
ok(true, 'with "minimize to tray" turned off, the close button quits Kyuch');
mock.close();
