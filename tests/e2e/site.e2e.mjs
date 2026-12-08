/*
 * End-to-end check of the real site in a browser, served the way GitHub Pages
 * serves it (unknown paths → 404.html). Covers the portfolio, routing, the lesson
 * page served at /translator ("Learn Bukharian by Speaking"), lazy loading, mobile
 * layout, offline use and JS errors.
 *
 *   npm run e2e
 */
import { createServer } from 'node:http';
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import { chromium } from 'playwright';

const ROOT = resolve(import.meta.dirname, '../..');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.json': 'application/json', '.css': 'text/css', '.pdf': 'application/pdf', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.woff2': 'font/woff2', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json', '.xml': 'application/xml', '.txt': 'text/plain' };
let lockOnline = true;        // mock of contact/worker.ts; accepts only the FAKE answer [4]
let lockEndpoint = '';        // injected as data-endpoint (server mode); empty = the page's own local lock
const FAKE_EMAIL = 'someone@example.com';

const server = createServer((req, res) => {
  let p = decodeURIComponent((req.url ?? '/').split('?')[0].split('#')[0]);
  if (p === '/api/reveal' && req.method === 'POST' && lockOnline) {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const { cells } = JSON.parse(body);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(cells.join(',') === '4' ? { ok: true, email: FAKE_EMAIL } : { ok: false }));
    });
    return;
  }
  if (p.endsWith('/')) p += 'index.html';           // GitHub Pages serves index.html for directories
  const fp = join(ROOT, p);
  if (fp.startsWith(ROOT) && existsSync(fp) && statSync(fp).isFile()) {
    res.writeHead(200, { 'Content-Type': MIME[extname(fp)] ?? 'application/octet-stream' });
    if (p === '/index.html' && lockEndpoint) {
      let h = readFileSync(fp, 'utf8');
      if (lockEndpoint) h = h.replace('id="emailGate"', `id="emailGate" data-endpoint="${lockEndpoint}"`);
      return res.end(h);
    }
    return createReadStream(fp).pipe(res);
  }
  res.writeHead(404, { 'Content-Type': 'text/html' });
  createReadStream(join(ROOT, '404.html')).pipe(res);
});

let pass = 0, fail = 0;
const ok = (name, cond, extra) => { if (cond) pass++; else { fail++; console.log('  FAIL:', name, extra === undefined ? '' : JSON.stringify(extra).slice(0, 300)); } };

await new Promise((r) => server.listen(0, r));
const BASE = `http://localhost:${server.address().port}`;
const browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});      // CI uses Playwright's own browser; CHROMIUM_PATH points at another build
const errors = [];
const watch = (page) => page.on('pageerror', (e) => errors.push(e.message));

async function state(page) {
  return page.evaluate(() => ({
    path: location.pathname,
    portHidden: document.getElementById('view-portfolio').hidden,
    transHidden: document.getElementById('view-translator').hidden,
    activeTab: !!document.querySelector('[data-route="/translator"].active'),
    title: document.title,
  }));
}
try {
  // ── 1. Portfolio does not download the translator ───────────────────────
  const page = await browser.newPage();
  watch(page);
  const requested = [];
  page.on('request', (r) => requested.push(r.url()));
  await page.goto(BASE + '/', { waitUntil: 'networkidle' });
  let s = await state(page);
  ok('home shows portfolio', !s.portHidden && s.transHidden, s);
  ok('home tab not active', !s.activeTab, s);
  // Email lock: neither a readable address nor the solution is in any served file.
  const served = ['index.html', 'assets/email-gate.js', 'assets/site.css', 'assets/site.js', 'assets/hero.js'].map((f) => readFileSync(join(ROOT, f), 'utf8')).join('\n');
  ok('lock: no address in served files', !/@gmail|%40gmail|cdn-cgi/i.test(served) && !served.includes(['__cf', '_email__'].join('')) && !/[a-z0-9._%+-]+@[a-z0-9-]+\.[a-z]{2,}/i.test(served));
  ok('lock: card is sealed', /Sealed/.test(await page.textContent('#emailHandle')) && !/@/.test(await page.textContent('#emailGate')));
  // Local mode (no endpoint configured): wrong answers are refused without any network call.
  await page.click('#emailOpen');
  await page.waitForSelector('dialog.vault[open]');
  ok('lock: one grid with fixed tiles and 32 slots', (await page.locator('.dg-main .dc-fixed').count()) === 17 && (await page.locator('.dg-main .dc-tap').count()) === 32);
  ok('lock: transmit disabled until a cell is lit', await page.isDisabled('.vault-controls .eg-btn:not(.eg-ghost)'));
  const box = async (p, i) => (await p.locator(`.dc-tap[data-i="${i}"]`).boundingBox());
  const b21 = await box(page, 21), b23 = await box(page, 23);
  await page.mouse.move(b21.x + b21.width / 2, b21.y + b21.height / 2); await page.mouse.down();
  await page.mouse.move(b23.x + b23.width / 2, b23.y + b23.height / 2, { steps: 8 }); await page.mouse.up();
  ok('lock: dragging paints a run of slots', (await page.locator('.dc-tap.on').count()) === 3);
  const reqBefore = requested.length;
  await page.click('.vault-controls .eg-btn:not(.eg-ghost)');
  await page.waitForFunction(() => /Not whole/.test(document.querySelector('.vault-msg')?.textContent ?? ''));
  ok('lock (local): wrong answer → "Not whole yet.", nothing revealed, no request', !/@/.test(await page.textContent('dialog.vault')) && requested.length === reqBefore);
  await page.click('.vault-controls .eg-ghost');
  ok('lock: clear empties the grid', (await page.locator('.dc-tap.on').count()) === 0);
  await page.focus('.dc-tap[data-i="4"]'); await page.keyboard.press('Space'); await page.waitForTimeout(100);
  ok('lock: keyboard (Space) toggles a slot', (await page.locator('.dc-tap.on').count()) === 1);
  await page.click('.vault-controls .eg-ghost');
  await page.keyboard.press('Escape');
  ok('lock: Escape closes the dialog', !(await page.isVisible('dialog.vault')));
  // Server mode (data-endpoint set): mock worker accepts only the fake answer [0].
  lockEndpoint = '/api/reveal';
  const sv = await browser.newPage(); watch(sv);
  await sv.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
  await sv.click('#emailOpen');
  await sv.click('.dc-tap[data-i="5"]');
  await sv.click('.vault-controls .eg-btn:not(.eg-ghost)');
  await sv.waitForFunction(() => /Not whole/.test(document.querySelector('.vault-msg')?.textContent ?? ''));
  ok('lock (server): wrong answer refused', !/@/.test(await sv.textContent('dialog.vault')));
  await sv.click('.dc-tap[data-i="5"]');
  await sv.click('.dc-tap[data-i="4"]');
  await sv.click('.vault-controls .eg-btn:not(.eg-ghost)');
  await sv.waitForFunction((e) => document.querySelector('.vault-email')?.textContent === e, FAKE_EMAIL, { timeout: 6000 });
  ok('lock (server): correct answer unlocks with a mailto link', (await sv.getAttribute('.vault-email', 'href')) === 'mailto:' + FAKE_EMAIL);
  ok('lock: copy button shown', await sv.isVisible('.vault-open .eg-btn'));
  ok('lock: card shows the address afterwards', (await sv.getAttribute('#emailHandle a', 'href')) === 'mailto:' + FAKE_EMAIL);
  await sv.close();
  lockOnline = false;
  const off = await browser.newPage(); watch(off);
  await off.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
  await off.click('#emailOpen'); await off.click('.dc-tap[data-i="4"]'); await off.click('.vault-controls .eg-btn:not(.eg-ghost)');
  await off.waitForFunction(() => /unreachable/.test(document.querySelector('.vault-msg')?.textContent ?? ''), null, { timeout: 5000 }).then(() => ok('lock (server): endpoint down → clear message', true), () => ok('lock (server): endpoint down → clear message', false));
  await off.close();
  lockOnline = true; lockEndpoint = '';

  ok('portfolio does not load the lesson page or the old translator app', !requested.some((u) => u.includes('/translator/')), requested.filter((u) => u.includes('translator')));

  // ── 2. Routing ───────────────────────────────────────────────────────────
  await page.click('.nav-links a[data-route="/translator"]');
  s = await state(page);
  ok('nav → /translator', s.path === '/translator' && !s.transHidden && s.portHidden, s);
  ok('nav tab active', s.activeTab, s);
  ok('title', /Learn Bukharian/.test(s.title), s);
  const learnFrame = page.frameLocator('#learn-frame');
  await learnFrame.locator('h1').waitFor({ timeout: 10000 });
  ok('lesson page loaded on first visit', requested.some((u) => u.endsWith('/translator/learn/')), requested.filter((u) => u.includes('translator')));
  ok('the old translator app is not loaded', !requested.some((u) => u.includes('/translator/app/')), requested.filter((u) => u.includes('/translator/app/')));

  // ── 3. Learn Bukharian by Speaking (the page served at /translator) ─────
  const learnHtml = readFileSync(join(ROOT, 'translator/learn/index.html'), 'utf8');
  const DATA = JSON.parse(learnHtml.match(/const PATH = (.*);\n/)[1]);
  const lf = page.frames().find((f) => f.url().endsWith('/translator/learn/'));
  const lsGet = (k) => lf.evaluate((key) => localStorage.getItem(key), k);
  ok('learn: shown inside the portfolio view', await page.isVisible('#learn-frame') && /Learn Bukharian by Speaking/.test(await learnFrame.locator('h1').textContent()));
  ok('learn: lists every lesson', (await learnFrame.locator('.lesson-row').count()) === DATA.lessons.length && DATA.lessons.length === 12, await learnFrame.locator('.lesson-row').count());
  ok('learn: lessons grouped by level', (await learnFrame.locator('.lvl-head').count()) >= 2);
  // first lesson, start to finish
  const first = DATA.lessons[0];
  await learnFrame.locator('.lesson-row').first().click();
  ok('learn: lesson opens at step 1', (await learnFrame.locator('.player-top').textContent()).includes(`1/${first.steps.length}`) && /Sholüm/.test(await learnFrame.locator('.sentence').textContent()));
  for (let i = 0; i < first.steps.length; i++) {
    const kind = first.steps[i].t;
    if (kind === 'check') {
      await learnFrame.locator('.check-input').fill('x');
      await learnFrame.locator('.reveal').waitFor({ state: 'hidden' });
      await learnFrame.getByText('Show answer').click();
      const answer = (await learnFrame.locator('.reveal').textContent()).replace(/[\s.?!]/g, '');
      ok(`learn: check step reveals the answer (${first.steps[i].bu})`, answer === first.steps[i].tokens.map((t) => t[0]).join('').replace(/[\s.?!]/g, ''), answer);
    }
    await learnFrame.locator('.pn-next').click();
  }
  await learnFrame.locator('.done-screen').waitFor();
  ok('learn: finishing a lesson shows the done screen', /done!/.test(await learnFrame.locator('.done-screen h2').textContent()));
  ok('learn: progress saved in this browser', JSON.parse((await lsGet('bkh_prog_v1')) || '{}')[first.id] === 'done');
  await learnFrame.locator('#dn-home').click();
  ok('learn: finished lesson is marked done', (await learnFrame.locator('.lesson-row.done').count()) === 1);
  // saving a word
  await learnFrame.locator('.lesson-row').first().click();
  await learnFrame.locator('.tok').first().click();
  ok('learn: tapping a word shows its meaning and offers to save it', /Sholüm/.test(await learnFrame.locator('.word-pop').textContent()) && /hello, peace/.test(await learnFrame.locator('.word-pop .g').textContent()) && (await learnFrame.getByText('+ Save word').count()) === 1);
  await learnFrame.getByText('+ Save word').click();
  ok('learn: saved word counted on My Words', (await learnFrame.locator('#wbadge').textContent()) === '1');
  await learnFrame.locator('nav button[data-v="words"]').click();
  ok('learn: My Words lists it', (await learnFrame.locator('#mw-grid .w').count()) === 1 && /Sholüm/.test(await learnFrame.locator('#mw-grid .w').first().textContent()));
  // spaced repetition (translator/learn/srs.js): two cards per word, Anki-style scheduling
  ok('srs: the new word is marked new and one card is ready', /new/.test(await learnFrame.locator('#mw-grid .due').textContent()) && /Study 1 card/.test(await learnFrame.locator('#mw-practice').textContent()));
  await learnFrame.locator('#mw-practice').click();
  ok('srs: a new word is first shown Buxori → English', /Buxori → English/.test(await learnFrame.locator('#pfc .dir').textContent()) && /Sholüm/.test(await learnFrame.locator('#pfc .q').textContent()));
  ok('srs: rating buttons stay hidden until the answer is shown', await learnFrame.locator('#pr-row').evaluate((e) => getComputedStyle(e).visibility) === 'hidden');
  await learnFrame.locator('#pfc').click();
  ok('learn: flashcard flips', await learnFrame.locator('#pfc.flip').count() === 1 && await learnFrame.locator('#pr-row').evaluate((e) => getComputedStyle(e).visibility) === 'visible');
  const btnText = await learnFrame.locator('#pr-row button').allTextContents();
  ok('srs: four buttons with Anki’s intervals for a new card (1m, 6m, 10m, 4d)', JSON.stringify(btnText) === JSON.stringify(['Again1m', 'Hard6m', 'Good10m', 'Easy4d']), btnText);
  await learnFrame.locator('#pr-row button[data-r="3"]').click();      // Good → 10-minute step
  const srs1 = JSON.parse((await lsGet('bkh_srs_v1')) || '{}').cards?.['sholüm|r'];
  ok('srs: Good on a new card moves it to the 10-minute learning step', srs1?.state === 'learn' && srs1?.step === 1 && Math.abs(srs1.due - srs1.last - 600000) < 1000, srs1);
  ok('srs: a learning card due within 20 minutes is shown again (learn-ahead)', /Sholüm/.test(await learnFrame.locator('#pfc .q').textContent()));
  await learnFrame.locator('#pfc .q').click({ trial: true }); await page.keyboard.press('Space');     // space: show answer
  ok('srs: space shows the answer', await learnFrame.locator('#pfc.flip').count() === 1);
  ok('srs: the second step offers a 1-day review on Good', /Good1d/.test((await learnFrame.locator('#pr-row').textContent()).replace(/\s/g, '')));
  await page.keyboard.press('3');                                         // 3: Good
  const srs2 = JSON.parse((await lsGet('bkh_srs_v1')) || '{}').cards;
  ok('srs: Good again graduates it to a 1-day review; the English → Buxori card is still new', srs2['sholüm|r'].state === 'review' && srs2['sholüm|r'].ivl === 1 && srs2['sholüm|p'].state === 'new', srs2);
  ok('srs: the other direction waits until tomorrow, so the session ends', /All caught up/.test(await learnFrame.locator('#words').textContent()) && /Next card due in/.test(await learnFrame.locator('#words').textContent()));
  await learnFrame.locator('#pr-again').click();                          // Practice anyway: both cards, no scheduling
  ok('srs: practice-anyway shows both cards and says the schedule is unchanged', /1 \/ 2/.test(await learnFrame.locator('.srs-counts').textContent()) && /schedule unchanged/.test(await learnFrame.locator('.srs-counts').textContent()));
  for (let i = 0; i < 2; i++) { await learnFrame.locator('#pfc').click(); await learnFrame.locator('#pr-row button[data-r="3"]').click(); }
  ok('learn: practice finishes', /Practice complete/.test(await learnFrame.locator('#words').textContent()));
  ok('srs: practice-anyway left the schedule alone', JSON.stringify(JSON.parse(await lsGet('bkh_srs_v1')).cards) === JSON.stringify(srs2));
  await learnFrame.locator('#pr-back').click();
  ok('srs: the word list shows when it is next due', /next review in|other direction still new/.test(await learnFrame.locator('#mw-grid .due').textContent()), await learnFrame.locator('#mw-grid .due').textContent());
  // reload: everything persists
  await lf.evaluate(() => location.reload());
  await learnFrame.locator('h1').waitFor();
  ok('learn: saved words and progress survive a reload', (await learnFrame.locator('#wbadge').textContent()) === '1' && (await learnFrame.locator('.lesson-row.done').count()) === 1);
  // explore / search
  await learnFrame.locator('nav button[data-v="explore"]').click();
  await learnFrame.locator('#ex-search').fill('Mishpoho');
  await learnFrame.locator('.rc').first().waitFor();
  ok('learn: Explore search finds a word from the book', /Mishpoho/.test(await learnFrame.locator('#ex-body').textContent()));
  ok('learn: footer says the audio is approximate', /audio is approximate/.test(await learnFrame.locator('footer').textContent()));
  // no request leaves the site
  const out = [];
  page.on('request', (q) => { if (!q.url().startsWith(BASE)) out.push(q.url()); });
  await lf.evaluate(() => location.reload());
  await learnFrame.locator('h1').waitFor();
  await page.waitForTimeout(500);
  ok('learn: reloading it makes no request to another site', out.length === 0, out);
  ok('learn: the page holds no network calls or external hosts', !/fetch\(|XMLHttpRequest|WebSocket|https?:\/\/(?!www\.w3\.org)/.test(learnHtml));

  // ── 5. History, back button, logo, anchors ──────────────────────────────
  await page.goBack();
  s = await state(page);
  ok('back → portfolio', s.path === '/' && !s.portHidden, s);
  await page.goForward();
  s = await state(page);
  ok('forward → translator', s.path === '/translator' && !s.transHidden, s);
  await page.click('.tr-back');
  s = await state(page);
  ok('"← Portfolio" → portfolio', s.path === '/' && !s.portHidden, s);
  await page.click('.nav-links a[data-route="/translator"]');
  await page.click('.nav-logo');
  s = await state(page);
  ok('logo → home', s.path === '/' && !s.portHidden, s);
  await page.click('.nav-links a[data-route="/translator"]');
  await page.click('.nav-links a[href="#projects"]');
  s = await state(page);
  ok('anchor from translator → portfolio', s.transHidden && !s.portHidden, s);
  await page.close();

  // ── 6. Direct visit to /translator (404.html → redirect → restore) ─────
  const p2 = await browser.newPage(); watch(p2);
  await p2.goto(BASE + '/translator', { waitUntil: 'domcontentloaded' });
  await p2.waitForFunction(() => location.pathname === '/translator' && !document.getElementById('view-translator').hidden, null, { timeout: 8000 }).catch(() => {});
  s = await state(p2);
  ok('direct /translator restores view', s.path === '/translator' && !s.transHidden, s);
  await p2.frameLocator('#learn-frame').locator('.lesson-row').first().waitFor({ timeout: 10000 }).then(() => ok('direct visit: lessons ready', true), () => ok('direct visit: lessons ready', false));
  await p2.close();

  // ── 8. Desktop + mobile layout ──────────────────────────────────────────
  const d = await browser.newPage({ viewport: { width: 1280, height: 900 } }); watch(d);
  await d.goto(BASE + '/', { waitUntil: 'networkidle' });
  ok('desktop: nav links visible', await d.isVisible('.nav-links'));
  ok('desktop: hamburger hidden', !(await d.isVisible('.nav-toggle')));
  // Credentials: every certification and the degree are listed with their status.
  const creds = await d.$$eval('#certifications .cred', (els) => els.map((e) => e.textContent.replace(/\s+/g, ' ').trim()));
  ok('desktop: six credentials listed', creds.length === 6 && ['CySA+', 'Security+', 'Network+', 'A+', 'Project+', 'B.S. Cybersecurity'].every((n) => creds.some((c) => c.includes(n))), creds);
  ok('desktop: five earned, the degree in progress', creds.filter((c) => /Earned/.test(c)).length === 5 && creds.some((c) => /B\.S\. Cybersecurity.*In progress/.test(c)), creds);
  // Scroll spy: the nav link of the section in view is marked current.
  await d.evaluate(() => document.getElementById('certifications').scrollIntoView({ behavior: 'instant' }));
  await d.waitForFunction(() => document.querySelector('.nav-links a[href="#certifications"]').getAttribute('aria-current') === 'true', null, { timeout: 3000 })
    .then(() => ok('desktop: scroll spy marks the section in view', true), () => ok('desktop: scroll spy marks the section in view', false));
  ok('desktop: only one nav link is current', (await d.locator('.nav-links a[aria-current="true"]').count()) === 1);
  // Hero: the byte field is drawn (towards the upper right).
  await d.evaluate(() => scrollTo({ top: 0, behavior: 'instant' }));
  await d.waitForFunction(() => document.querySelector('[data-hexfield]')?.classList.contains('is-ready'), null, { timeout: 4000 }).catch(() => {});
  const inked = await d.evaluate(() => {
    const c = document.querySelector('[data-hexfield]');
    if (!c || !c.width) return 0;
    const px = c.getContext('2d').getImageData(Math.floor(c.width * 0.6), Math.floor(c.height * 0.15), Math.floor(c.width * 0.35), Math.floor(c.height * 0.35)).data;
    let n = 0; for (let i = 3; i < px.length; i += 4) if (px[i] > 0) n++;
    return n;
  });
  ok('desktop: hero byte field is drawn', inked > 2000, { inked });
  // Theme: the toggle switches, persists across a reload, and the lesson page follows it.
  const th0 = await d.evaluate(() => document.documentElement.dataset.theme);
  await d.click('.theme-toggle');
  await d.waitForFunction((t) => document.documentElement.dataset.theme !== t, th0);
  const th1 = await d.evaluate(() => document.documentElement.dataset.theme);
  ok('desktop: theme toggle switches and saves the choice', ['light', 'dark'].includes(th1) && th1 !== th0 && (await d.evaluate(() => localStorage.getItem('theme'))) === th1, { th0, th1 });
  ok('desktop: theme toggle label offers the other theme', (await d.getAttribute('.theme-toggle', 'aria-label')) === 'Switch to ' + th0 + ' theme');
  await d.reload({ waitUntil: 'networkidle' });
  ok('desktop: theme choice survives a reload', (await d.evaluate(() => document.documentElement.dataset.theme)) === th1);
  await d.click('.nav-links a[data-route="/translator"]');
  await d.frameLocator('#learn-frame').locator('.lesson-row').first().waitFor({ timeout: 10000 });
  const frameTheme = () => d.frames().find((f) => f.url().endsWith('/translator/learn/')).evaluate(() => document.documentElement.dataset.theme);
  ok('desktop: the lesson page uses the site theme', (await frameTheme()) === th1);
  await d.click('.theme-toggle');
  await d.waitForFunction((t) => document.documentElement.dataset.theme !== t, th1);
  await d.waitForTimeout(300);
  ok('desktop: the lesson page follows a theme switch live', (await frameTheme()) === th0);
  await d.close();

  // Reduced motion: the hero is still drawn, just not animated.
  const rmc = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });
  const rm = await rmc.newPage(); watch(rm);
  await rm.goto(BASE + '/', { waitUntil: 'networkidle' });
  await rm.waitForFunction(() => document.querySelector('[data-hexfield]')?.classList.contains('is-ready'), null, { timeout: 4000 }).catch(() => {});
  const still = await rm.evaluate(async () => {
    const c = document.querySelector('[data-hexfield]');
    const snap = () => c.toDataURL();
    const a = snap(); await new Promise((r) => setTimeout(r, 700)); return { drawn: c.width > 0 && a.length > 5000, same: a === snap() };
  });
  ok('reduced motion: hero drawn once and left still', still.drawn && still.same, still);
  await rmc.close();

  const m = await browser.newPage({ viewport: { width: 375, height: 800 }, isMobile: true, hasTouch: true }); watch(m);
  await m.goto(BASE + '/', { waitUntil: 'networkidle' });
  ok('mobile: no horizontal overflow (portfolio)', await m.evaluate(() => document.documentElement.scrollWidth - innerWidth) <= 1);
  ok('mobile: hamburger visible', await m.isVisible('.nav-toggle'));
  ok('mobile: CTA visible', await m.isVisible('.nav-cta'));
  ok('mobile: menu closed initially', !(await m.isVisible('.nav-links')));
  await m.tap('.nav-toggle'); await m.waitForTimeout(300);
  ok('mobile: menu opens', await m.isVisible(".nav-links a[href='#projects']"));
  ok('mobile: aria-expanded true', (await m.getAttribute('.nav-toggle', 'aria-expanded')) === 'true');
  await m.tap(".nav-links a[href='#skills']"); await m.waitForTimeout(700);
  ok('mobile: menu closes after link', !(await m.isVisible('.nav-links')));
  // smooth scroll: wait for it to arrive rather than a fixed delay (slow machines took longer than 700 ms)
  const skillsTop = await m.waitForFunction(() => Math.abs(document.getElementById('skills').getBoundingClientRect().top) < 120, null, { timeout: 3000 }).then(() => true, () => false);
  ok('mobile: scrolled to skills', skillsTop, await m.evaluate(() => document.getElementById('skills').getBoundingClientRect().top));
  const wide = await m.evaluate(() => [...document.querySelectorAll('section, .hero, .hero-facts, .work-item, .cap-grid, .cred, .facts, .now, .contact-row')]
    .filter((el) => el.offsetParent && el.getBoundingClientRect().right > innerWidth + 1).map((el) => el.id || el.className));
  ok('mobile: no element overflows the viewport', wide.length === 0, wide);
  await m.evaluate(() => document.getElementById('certifications').scrollIntoView({ behavior: 'instant' }));
  ok('mobile: all six credentials shown', (await m.locator('#certifications .cred').count()) === 6 && (await m.locator('#certifications .cred').last().isVisible()));
  await m.evaluate(() => scrollTo({ top: 0, behavior: 'instant' }));
  await m.tap('.nav-toggle'); await m.waitForTimeout(400);
  const mt0 = await m.evaluate(() => document.documentElement.dataset.theme);
  await m.tap('.sheet-theme');
  await m.waitForFunction((t) => document.documentElement.dataset.theme !== t, mt0, { timeout: 3000 }).catch(() => {});
  ok('mobile: theme switch in the menu works', (await m.evaluate(() => document.documentElement.dataset.theme)) !== mt0);
  ok('mobile: menu stays open after switching theme', await m.isVisible(".nav-links a[href='#projects']"));
  await m.tap('.nav-toggle'); await m.waitForTimeout(500);
  ok('mobile: toggle closes the menu', !(await m.isVisible('.nav-links')));
  ok('mobile: nav touch targets ≥ 40px', await m.evaluate(() => ['.nav-toggle', '.nav-cta'].every((q) => document.querySelector(q).getBoundingClientRect().height >= 40)));
  await m.evaluate(() => document.getElementById('emailGate').scrollIntoView());
  await m.tap('#emailOpen');
  await m.waitForSelector('dialog.vault[open]');
  const fit = await m.evaluate(() => { const d = document.querySelector('dialog.vault').getBoundingClientRect(); return { l: d.left, r: d.right, w: innerWidth, over: document.documentElement.scrollWidth - innerWidth }; });
  ok('mobile lock: dialog fits the screen, no horizontal scroll', fit.l >= 0 && fit.r <= fit.w && fit.over <= 1, fit);
  const tapSize = await m.$eval('.dc-tap', (e) => e.getBoundingClientRect().width);
  ok('mobile lock: grid cells are comfortable tap targets (≥ 34px)', tapSize >= 34, { tapSize });
  await m.tap('.dc-tap[data-i="4"]');
  await m.waitForTimeout(300);   // the browser's follow-up click must not undo the tap
  ok('mobile lock: tap lights a slot (and it stays lit)', (await m.locator('.dc-tap.on').count()) === 1);
  await m.tap('.dc-tap[data-i="4"]');
  await m.waitForTimeout(300);
  ok('mobile lock: second tap unlights it', (await m.locator('.dc-tap.on').count()) === 0);
  await m.tap('.vault-close');
  await m.evaluate(() => scrollTo(0, 0));
  await m.click('.nav-cta');
  s = await state(m);
  ok('mobile: CTA → translator', s.path === '/translator' && !s.transHidden, s);
  const mf = m.frameLocator('#learn-frame');
  await mf.locator('.lesson-row').first().waitFor({ timeout: 10000 });
  ok('mobile learn: no horizontal overflow', await m.evaluate(() => document.documentElement.scrollWidth - innerWidth) <= 1);
  ok('mobile learn: the frame fits the screen', await m.evaluate(() => { const b = document.getElementById('learn-frame').getBoundingClientRect(); return b.left >= 0 && b.right <= innerWidth + 1 && b.height >= 400; }));
  ok('mobile learn: no overflow inside the lesson page', await m.frames().find((f) => f.url().endsWith('/translator/learn/')).evaluate(() => document.documentElement.scrollWidth - innerWidth) <= 1);
  ok('mobile learn: lesson rows are comfortable tap targets', await mf.locator('.lesson-row').first().evaluate((e) => e.getBoundingClientRect().height >= 44));
  await m.close();

  // ── 8c. Offline (service worker) ─────────────────────────────────────────
  const octx = await browser.newContext();
  const op = await octx.newPage(); watch(op);
  await op.goto(BASE + '/', { waitUntil: 'load' });
  // one visit to the portfolio is enough: the worker caches the lesson page in the background
  const cached = await op.evaluate(async () => {
    await navigator.serviceWorker.ready;
    for (let i = 0; i < 100; i++) {
      const keys = (await (await caches.open('site-v4')).keys()).map((r) => new URL(r.url).pathname);
      if (keys.includes('/translator/learn/') && keys.includes('/index.html')) return keys;
      await new Promise((r) => setTimeout(r, 100));
    }
    return [];
  });
  ok('offline: the lesson page is cached after one visit', cached.length > 0, cached);
  ok('offline: the old translator app is not cached', !cached.some((k) => k.startsWith('/translator/app/')), cached);
  ok('offline: the site fonts are cached', cached.includes('/assets/fonts/schibsted-grotesk-latin.woff2'), cached);
  await octx.setOffline(true);
  await op.goto(BASE + '/translator', { waitUntil: 'domcontentloaded' }).catch(() => {});
  s = await state(op).catch(() => ({}));
  ok('offline: /translator opens from the cache', s.path === '/translator' && s.transHidden === false, s);
  await op.frameLocator('#learn-frame').locator('.lesson-row').first().waitFor({ timeout: 8000 }).then(() => ok('offline: lessons load', true), () => ok('offline: lessons load', false));
  await op.goto(BASE + '/', { waitUntil: 'domcontentloaded' }).catch(() => {});
  s = await state(op).catch(() => ({}));
  ok('offline: portfolio opens from the cache', s.portHidden === false, s);
  await octx.setOffline(false);
  await octx.close();

  // ── 9. Research page still fine ──────────────────────────────────────────
  const rp = await browser.newPage(); watch(rp);
  const resp = await rp.goto(BASE + '/research/', { waitUntil: 'domcontentloaded' });
  ok('research page loads', resp.status() === 200);
  ok('research: lists the Dragon case study', await rp.isVisible('a[href="/research/dragon/"]'));
  ok('research: nav marks Research as the current page', (await rp.getAttribute('.nav-links a[href="/research/"]', 'aria-current')) === 'page');
  await rp.goto(BASE + '/research/dragon/', { waitUntil: 'networkidle' });
  const tocN = await rp.locator('.toc a').count();
  ok('article: the table of contents lists every section', tocN === 10 && tocN === (await rp.locator('.prose h2[id]').count()), tocN);
  await rp.evaluate(() => document.getElementById('memory-safety').scrollIntoView({ behavior: 'instant' }));
  await rp.waitForFunction(() => document.querySelector('.toc a[href="#memory-safety"]')?.classList.contains('is-current'), null, { timeout: 3000 })
    .then(() => ok('article: the table of contents follows the reader', true), () => ok('article: the table of contents follows the reader', false));
  ok('article: PDF link present', await rp.isVisible('a[href="/research/dragon/Dragon_Writeup.pdf"]'));
  const nf = await rp.goto(BASE + '/no-such-page', { waitUntil: 'domcontentloaded' });
  await rp.waitForTimeout(400);
  ok('unknown paths get a real 404 page, not a redirect home', nf.status() === 404 && new URL(rp.url()).pathname === '/no-such-page' && /Page not found/.test(await rp.textContent('h1')));
  await rp.close();

  // ── 9b. Clocks: the hero shows the visitor's own time, the footer Israel's ──
  for (const tz of ['America/New_York', 'Asia/Tokyo']) {
    const cc = await browser.newContext({ timezoneId: tz, viewport: { width: 1280, height: 800 } });
    const cp = await cc.newPage(); watch(cp);
    await cp.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
    const want = (zone) => new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date());
    const got = await cp.evaluate(() => ({
      hero: document.querySelector('[data-clock="local"] time').textContent,
      place: document.querySelector('[data-clock="local"] [data-clock-zone]').textContent,
      footer: document.querySelector('[data-clock="Asia/Jerusalem"] time').textContent,
    }));
    const city = tz.split('/').pop().replace(/_/g, ' ');
    ok(`clock (${tz}): hero shows the visitor's time and place`, got.hero === want(tz) && got.place === city, got);
    ok(`clock (${tz}): footer still shows Israel time`, got.footer === want('Asia/Jerusalem'), got);
    await cc.close();
  }

  // ── 10. Every page: no horizontal overflow on a phone ──────────────────
  const pm = await browser.newPage({ viewport: { width: 360, height: 760 }, isMobile: true, hasTouch: true }); watch(pm);
  for (const path of ['/', '/research/', '/research/dragon/', '/no-such-page', '/translator/learn/']) {
    await pm.goto(BASE + path, { waitUntil: 'networkidle' });
    ok(`360px: no horizontal overflow on ${path}`, await pm.evaluate(() => document.documentElement.scrollWidth - innerWidth) <= 1);
  }
  await pm.close();

  ok('no JS errors on any page', errors.length === 0, errors);
} finally {
  await browser.close();
  server.close();
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
