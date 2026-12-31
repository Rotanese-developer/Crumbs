// Crumbs food log, end to end on an iPhone-sized screen: logging from categories, search,
// typed foods and your own foods; portions; the Day screen and its MyFitnessPal checkboxes;
// the evening memory check; history; settings; backup and restore; CSV; offline; and
// running from its own folder of a shared github.io site without touching other apps' data.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { openApp } from '../helpers/browser.mjs';
import { fakeGitHub } from '../helpers/fake-github.mjs';

const sheet = 'dialog.sheet[open]';

/** Spins an amount wheel to a value the way a thumb does: by scrolling each column. */
async function spin(page, qty, { label = 'Amount', mode = null } = {}) {
  const wheel = page.locator(`${sheet} .wheel[aria-label="${label}"]`);
  const frac = { 0: 0, 0.125: 1, 0.25: 2, 0.333: 3, 0.375: 4, 0.5: 5, 0.625: 6, 0.667: 7, 0.75: 8, 0.875: 9 };
  const rest = Math.round((qty % 1) * 1000) / 1000;
  const want = mode || (rest in frac ? 'FRAC' : 'DEC');
  await wheel.locator('.wheel-mode-btn', { hasText: want }).click();
  const cols = await wheel.locator('.wheel-col').count();
  const whole = Math.floor(qty), cents = Math.round(rest * 100);
  const rows = [...(cols - (want === 'DEC' ? 2 : 1) === 3 ? [Math.floor(whole / 100), Math.floor(whole / 10) % 10, whole % 10] : [whole]),
    ...(want === 'DEC' ? [Math.floor(cents / 10), cents % 10] : [frac[rest]])];
  for (const [i, row] of rows.entries()) {
    const col = wheel.locator('.wheel-col').nth(i);
    await col.evaluate((el, top) => { el.scrollTop = top; }, row * 40);
    await page.waitForFunction(([el, r]) => el.getAttribute('aria-valuenow') === String(r), [await col.elementHandle(), row]);
  }
}

async function logFromSheet(page, { qty, unit, meal } = {}) {
  await page.waitForSelector(sheet);
  if (unit) await page.locator(`${sheet} .chip`, { hasText: new RegExp(`^${unit}$`) }).first().click();
  if (qty != null) await spin(page, Number(qty));
  if (meal) await page.locator(`${sheet} .seg-btn`, { hasText: meal }).click();
  await page.locator(`${sheet} button[type=submit]`).click();
  await page.waitForSelector(sheet, { state: 'detached' });
}

/** Go to a screen and wait until it has finished drawing. */
async function nav(page, hash, waitFor) {
  await page.evaluate(h => { location.hash = h; }, hash);
  await page.waitForFunction(h => document.getElementById('view').dataset.route === h, hash);
  if (waitFor) await page.waitForSelector(waitFor);
}

const entries = (page) => page.evaluate(async () => {
  const DB = await import(new URL('./js/db.js', document.baseURI).href);
  return (await DB.allEntries()).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
});

test('Crumbs: log food, check it off for MyFitnessPal, memory check', async (t) => {
  // 12:40 on a weekday: lunch time.
  const app = await openApp({ phone: true, clockTime: new Date(2026, 2, 10, 12, 40) });
  const { page } = app;
  try {
    await t.test('first visit: welcome card and all 33 food categories', async () => {
      assert.equal(await page.title(), 'Crumbs');
      await page.waitForSelector('.card.intro');
      assert.equal(await page.locator('.grid.cats .tile').count(), 33);
      assert.match(await page.textContent('.top-sub'), /Today · Lunch/);
    });

    await t.test('category → food → portion sheet → logged, with Undo', async () => {
      await page.locator('.card.intro button', { hasText: 'Got it' }).click();
      await page.locator('.grid.cats .tile', { hasText: 'Fruits' }).click();
      await page.waitForFunction(() => location.hash.includes('cat=fruit'));
      await page.locator('.tile', { hasText: /^🍌Banana$/ }).click();
      await page.waitForSelector(sheet);
      assert.equal(await page.textContent(`${sheet} .qty-out`), '1');
      assert.equal(await page.textContent(`${sheet} .qty-unit`), 'piece');
      assert.equal(await page.getAttribute(`${sheet} .seg-btn[aria-pressed="true"]`, 'aria-pressed'), 'true');
      assert.match(await page.textContent(`${sheet} .seg-btn[aria-pressed="true"]`), /Lunch/);
      await spin(page, 0.5);
      await page.locator(`${sheet} button[type=submit]`).click();
      await page.waitForSelector('.toast:has-text("Logged")');
      assert.match(await page.textContent('.toast'), /Logged ½ piece Banana · Lunch/);
      const list = await entries(page);
      assert.equal(list.length, 1);
      assert.equal(list[0].qty, 0.5);
      assert.equal(list[0].day, '2026-03-10');
      assert.match(list[0].time, /^12:4\d$/);
    });

    await t.test('Undo removes it again', async () => {
      await page.locator('.toast-act', { hasText: 'Undo' }).click();
      await page.waitForFunction(async () => {
        const DB = await import(new URL('./js/db.js', document.baseURI).href);
        return (await DB.allEntries()).length === 0;
      });
    });

    await t.test('search with a typo, change unit to oz and spin the wheel', async () => {
      await nav(page, '#/add', '.search');
      await page.fill('.search', 'chiken brest');
      await page.locator('.results .tile', { hasText: 'Chicken breast' }).first().click();
      await logFromSheet(page, { unit: 'oz', qty: '6' });
      const e = (await entries(page)).at(-1);
      assert.deepEqual([e.name, e.qty, e.unit, e.meal], ['Chicken breast', 6, 'oz', 'lunch']);
      await page.waitForFunction(() => document.querySelector('.search').value === '', null, { timeout: 5000 }); // search clears for the next item
    });

    await t.test('"anything with it?" suggests the extras people forget', async () => {
      await page.waitForSelector('.card.with-it');
      await page.locator('.card.with-it .chip', { hasText: 'A drink' }).click();
      await page.waitForFunction(() => location.hash.includes('cat=drinks') && location.hash.includes('meal=lunch'));
      await page.locator('.tile', { hasText: 'Iced tea' }).first().click();
      await logFromSheet(page, { unit: 'fl oz', qty: '16' });
      const e = (await entries(page)).at(-1);
      assert.deepEqual([e.name, e.qty, e.unit, e.meal], ['Iced tea', 16, 'fl oz', 'lunch']);
    });

    await t.test('a food that is not in the list is logged as typed', async () => {
      await nav(page, '#/add', '.search');
      await page.fill('.search', "grandma's lasagna rolls");
      await page.locator('.typed button', { hasText: /as typed/ }).click();
      await page.waitForSelector(sheet);
      assert.equal(await page.inputValue(`${sheet} [aria-label="Food name"]`), "Grandma's lasagna rolls");
      assert.equal(await page.textContent(`${sheet} .log-emoji`), '🍝', 'icon borrowed from Lasagna');
      await logFromSheet(page, { meal: 'Dinner' });
      const e = (await entries(page)).at(-1);
      assert.equal(e.name, "Grandma's lasagna rolls");
      assert.equal(e.foodId, null);
      assert.equal(e.meal, 'dinner');
      assert.equal(e.unit, 'serving');
    });

    await t.test('save your own food with an icon and portions, then find it in search', async () => {
      await page.fill('.search', 'Protein cookie dough bites');
      await page.locator('.typed button', { hasText: 'Save as my food' }).click();
      await page.waitForSelector(`${sheet} .emoji-grid`);
      await page.locator(`${sheet} .emoji-btn[aria-label="Icon 🍪"]`).click();
      await page.selectOption(`${sheet} select`, 'snacks');
      await page.locator(`${sheet} button[type=submit]`).click();
      // Saving opens its portion sheet straight away.
      await page.waitForSelector(`${sheet} .qty-out`);
      await logFromSheet(page, { qty: '3', unit: 'piece' });
      const e = (await entries(page)).at(-1);
      assert.equal(e.name, 'Protein cookie dough bites');
      assert.equal(e.emoji, '🍪');
      assert.match(e.foodId, /^my\./);
      await page.fill('.search', 'cookie dough');
      await page.waitForSelector('.results .tile:has-text("Protein cookie dough bites")');
    });

    await t.test('"Your usual" remembers the last portion; one-tap logging uses it', async () => {
      await page.fill('.search', '');
      await page.waitForSelector('.section-head:has-text("Your usual")');
      const tile = page.locator('.tile', { hasText: 'Chicken breast' }).first();
      assert.match(await tile.textContent(), /6 oz/);
      await nav(page, '#/more', '.switch input');
      await page.locator('.switch', { hasText: 'One-tap logging' }).locator('input').check();
      await nav(page, '#/add', '.search');
      const before = (await entries(page)).length;
      await page.locator('.tile', { hasText: 'Chicken breast' }).first().click();
      await page.waitForSelector('.toast:has-text("Logged 6 oz Chicken breast")');
      assert.equal(await page.locator(sheet).count(), 0, 'no sheet with one-tap logging');
      assert.equal((await entries(page)).length, before + 1);
      // Change on the message opens it to adjust.
      await page.locator('.toast-act', { hasText: 'Change' }).click();
      await page.waitForSelector(`${sheet} .qty-out`);
      await spin(page, 4);
      await page.locator(`${sheet} button[type=submit]`).click();
      await page.waitForSelector(sheet, { state: 'detached' });
      assert.equal((await entries(page)).at(-1).qty, 4);
      await nav(page, '#/more', '.switch input');
      await page.locator('.switch', { hasText: 'One-tap logging' }).locator('input').uncheck();
    });

    await t.test('Day screen: grouped by MyFitnessPal meal, tick items off, edit, delete with Undo', async () => {
      await nav(page, '#/day', '.meal');
      const heads = await page.locator('.meal-head h2').allTextContents();
      assert.deepEqual(heads.map(s => s.replace(/[^\w ·\d]/gu, '').trim().split(' ')[0]), ['Breakfast', 'Lunch', 'Dinner', 'Snacks']);
      assert.match(await page.textContent('.summary'), /5 things logged/);
      assert.match(await page.textContent('.summary'), /0 of 5 in MyFitnessPal/);
      await page.locator('.entry', { hasText: 'Iced tea' }).locator('.check input').check();
      await page.waitForFunction(() => /1 of 5 in MyFitnessPal/.test(document.querySelector('.summary').textContent));
      await page.reload();
      await page.waitForSelector('.entry.done:has-text("Iced tea")');
      // Edit
      await page.locator('.entry', { hasText: "Grandma's lasagna rolls" }).locator('.entry-main').click();
      await page.waitForSelector(`${sheet} .qty-out`);
      await spin(page, 1.5);
      await page.fill(`${sheet} [aria-label="Note"]`, 'with garlic bread');
      await page.locator(`${sheet} button[type=submit]`).click();
      await page.waitForFunction(() => /1½ servings · 12:4\d PM · with garlic bread/.test(document.querySelector('.page.day').textContent));
      // Delete, then Undo
      await page.locator('.entry', { hasText: 'Protein cookie dough bites' }).locator('.entry-main').click();
      await page.locator(`${sheet} button`, { hasText: 'Delete' }).click();
      await page.waitForSelector('.entry:has-text("Protein cookie dough bites")', { state: 'detached' });
      await page.locator('.toast-act', { hasText: 'Undo' }).click();
      await page.waitForSelector('.entry:has-text("Protein cookie dough bites")');
    });

    await t.test('copy the day as text', async () => {
      await app.context.grantPermissions(['clipboard-read', 'clipboard-write']);
      await page.locator('button[aria-label="Copy this day as text"]').click();
      await page.waitForSelector('.toast:has-text("Copied")');
      const text = await page.evaluate(() => navigator.clipboard.readText());
      assert.match(text, /^Today — food log/);
      assert.match(text, /Lunch\n• 6 oz Chicken breast/);
      assert.match(text, /✓ 16 fl oz Iced tea/);
    });

    await t.test('memory check: gaps, forgotten-food prompts, adding from a prompt, then back', async () => {
      await page.clock.setFixedTime(new Date(2026, 2, 10, 21, 15));
      await nav(page, '#/review/2026-03-10', '.prompts');
      assert.ok(await page.locator('.prompt').count() >= 7);
      assert.match(await page.textContent('.prompt:has-text("Drinks")'), /Logged: Iced tea/);
      assert.match(await page.textContent('.gaps'), /Anything before 12:4\d PM\?/);
      assert.match(await page.textContent('.gaps'), /Anything after 12:4\d PM\?/);
      await page.locator('.prompt', { hasText: 'Sweets' }).locator('a', { hasText: 'Add' }).click();
      await page.waitForSelector('.banner:has-text("Back to memory check")');
      await page.locator('.tile', { hasText: 'Dark chocolate' }).first().click();
      await logFromSheet(page, { unit: 'square', qty: '2', meal: 'Snacks' });
      await page.locator('.banner a', { hasText: 'Back to memory check' }).click();
      await page.waitForSelector('.prompts');
      assert.match(await page.textContent('.prompt:has-text("Sweets")'), /Logged: Dark chocolate/);
      await page.locator('.prompt', { hasText: 'Alcohol' }).locator('button', { hasText: 'No' }).click();
      await page.waitForSelector('.prompt.answered:has-text("Alcohol")');
    });

    await t.test('checklist for MyFitnessPal, then finish the day', async () => {
      await page.locator('a', { hasText: 'Next: enter in MyFitnessPal' }).click();
      await page.waitForSelector('.steps li.now:has-text("Enter in MyFitnessPal")');
      for (const name of ['Chicken breast', 'Dark chocolate']) await page.locator('.entry', { hasText: name }).first().locator('.check input').check();
      await page.waitForFunction(() => /3 of 6 entered/.test(document.querySelector('.summary').textContent));
      await page.locator('button', { hasText: 'Finish day' }).click();
      await page.waitForSelector(`${sheet}:has-text("Finish anyway?")`);
      await page.locator(`${sheet} button`, { hasText: 'Finish' }).click();
      await page.waitForSelector('.done-card');
      assert.match(await page.textContent('.done-card'), /6 things logged/);
    });

    await t.test('history shows the day, its count and that it was checked', async () => {
      await nav(page, '#/history', '.day-list');
      const row = page.locator('.day-row', { hasText: 'Today' });
      assert.match(await row.textContent(), /6 · 3\/6 in MFP/);
      assert.match(await row.textContent(), /checked/);
      assert.match(await page.textContent('.history .summary'), /Logged on 1 of the last 7 days/);
    });

    await t.test('after midnight, food counts toward the day before (until 4 AM)', async () => {
      await page.clock.setFixedTime(new Date(2026, 2, 11, 0, 50));
      await nav(page, '#/add', '.search');
      assert.match(await page.textContent('.top-sub'), /Today · Snacks/);
      await page.fill('.search', 'popcorn');
      await page.locator('.results .tile').first().click();
      await logFromSheet(page);
      const e = (await entries(page)).at(-1);
      assert.equal(e.day, '2026-03-10');
      assert.equal(e.time, '00:50');
      assert.equal(e.meal, 'snacks');
    });

    await t.test('the layout fits a small iPhone without sideways scrolling', async () => {
      await page.setViewportSize({ width: 320, height: 640 });
      for (const hash of ['#/add', '#/add?cat=asian', '#/day/2026-03-10', '#/review/2026-03-10', '#/review/2026-03-10?step=2', '#/history', '#/more', '#/foods']) {
        await nav(page, hash, '.page');
        const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        assert.ok(over <= 0, `${hash} overflows by ${over}px`);
      }
      await page.setViewportSize({ width: 390, height: 664 });
    });

    await t.test('every button and link has a name a screen reader can read', async () => {
      for (const hash of ['#/add', '#/day/2026-03-10', '#/review/2026-03-10', '#/more']) {
        await nav(page, hash, '.page');
        const unnamed = await page.evaluate(() => [...document.querySelectorAll('button, a, input, select')]
          .filter(el => el.offsetParent !== null || el.type === 'checkbox')
          .filter(el => !(el.getAttribute('aria-label') || el.textContent.trim() || el.closest('label')?.textContent.trim() || el.placeholder))
          .map(el => el.outerHTML.slice(0, 80)));
        assert.deepEqual(unnamed, [], hash);
      }
    });

    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('Crumbs: backup, restore, CSV, delete everything', async (t) => {
  const app = await openApp({ phone: true, clockTime: new Date(2026, 4, 2, 8, 15) });
  const { page } = app;
  const dir = fs.mkdtempSync('/tmp/crumbs-e2e-');
  try {
    await t.test('log two things', async () => {
      await page.fill('.search', 'oatmeal');
      await page.locator('.results .tile').first().click();
      await logFromSheet(page);
      await page.fill('.search', 'black coffee');
      await page.locator('.results .tile', { hasText: 'Black coffee' }).click();
      await logFromSheet(page, { qty: '12', unit: 'fl oz' });
      assert.equal((await entries(page)).length, 2);
    });

    await t.test('choose a plan, so the backup has one', async () => {
      await nav(page, '#/more', '#your-plan');
      await page.locator('#your-plan select').nth(0).selectOption('finish a meal');
      await page.locator('#your-plan select').nth(1).selectOption('snap a photo in Crumbs');
      await page.waitForSelector('.toast:has-text("Plan saved")');
    });

    let backupPath;
    await t.test('back up: a JSON file with the entries', async () => {
      await nav(page, '#/more', '.more');
      const [dl] = await Promise.all([page.waitForEvent('download'), page.locator('button', { hasText: 'Back up' }).click()]);
      assert.equal(dl.suggestedFilename(), 'crumbs-backup-2026-05-02.json');
      backupPath = dir + '/backup.json';
      await dl.saveAs(backupPath);
      const data = JSON.parse(fs.readFileSync(backupPath, 'utf8'));
      assert.equal(data.kind, 'crumbs-backup');
      assert.equal(data.entries.length, 2);
      assert.ok(data.usage && Object.keys(data.usage).length === 2);
      await page.waitForSelector('.card:has-text("Last backup: May 2, 2026")');
    });

    await t.test('CSV export for a spreadsheet', async () => {
      const [dl] = await Promise.all([page.waitForEvent('download'), page.locator('button', { hasText: 'Export spreadsheet' }).click()]);
      const p = dir + '/log.csv';
      await dl.saveAs(p);
      const csv = fs.readFileSync(p, 'utf8').trim().split('\r\n');
      assert.equal(csv.length, 3);
      assert.equal(csv[0], 'date,time,meal,food,amount,unit,note,entered_in_myfitnesspal');
      assert.match(csv[2], /^2026-05-02,08:15,Breakfast,Black coffee,12,fl oz,,no$/);
    });

    await t.test('delete everything asks first, then empties the app', async () => {
      await page.locator('button', { hasText: 'Delete everything' }).click();
      await page.locator(`${sheet} button`, { hasText: 'Delete everything' }).click();
      await page.waitForSelector('.card.intro');
      assert.equal((await entries(page)).length, 0);
    });

    await t.test('restore brings it all back, including your usual foods', async () => {
      await nav(page, '#/more', '.more');
      const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.locator('button', { hasText: 'Restore' }).click()]);
      await chooser.setFiles(backupPath);
      await page.waitForSelector(`${sheet}:has-text("It adds 2 entries")`);
      await page.locator(`${sheet} button`, { hasText: 'Restore' }).click();
      await page.waitForSelector('.toast:has-text("Restored")');
      assert.equal((await entries(page)).length, 2);
      await nav(page, '#/add', '.search');
      await page.waitForSelector('.section-head:has-text("Your usual")');
      assert.match(await page.textContent('.tile:has-text("Black coffee")'), /12 fl oz/);
      assert.match(await page.textContent('.plan-note'), /When I finish a meal, I will snap a photo in Crumbs\./);
    });

    await t.test('a file that is not a backup is refused', async () => {
      const bad = dir + '/bad.json';
      fs.writeFileSync(bad, JSON.stringify({ hello: 'world' }));
      await nav(page, '#/more', '.more');
      const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.locator('button', { hasText: 'Restore' }).click()]);
      await chooser.setFiles(bad);
      await page.waitForSelector('.toast:has-text("not a Crumbs backup")');
      assert.equal((await entries(page)).length, 2);
    });

    assert.deepEqual(app.errors, []);
  } finally { await app.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('Crumbs in its own folder of a shared site (as on GitHub Pages)', async (t) => {
  const app = await openApp({ phone: true, base: '/Crumbs/' });
  const { page, url, origin } = app;
  try {
    await t.test('files, icons and the Home Screen manifest stay inside /Crumbs/', async () => {
      assert.ok(url.endsWith('/Crumbs/'));
      const m = await page.evaluate(async () => {
        const bad = [];
        for (const l of document.querySelectorAll('link[href]')) { const r = await fetch(l.href); if (!r.ok) bad.push(l.href); }
        const href = document.querySelector('link[rel=manifest]').href;
        const j = await (await fetch(href)).json();
        const abs = u => new URL(u, href).href;
        return { bad, start: abs(j.start_url), scope: abs(j.scope), icons: await Promise.all(j.icons.map(async i => (await fetch(abs(i.src))).status)) };
      });
      assert.deepEqual(m.bad, []);
      assert.equal(m.scope, url);
      assert.equal(m.start, url + '#/add');
      assert.ok(m.icons.every(s => s === 200));
    });

    await t.test('works offline after the first visit', async () => {
      const scope = await page.evaluate(async () => (await navigator.serviceWorker.ready).scope);
      assert.equal(scope, url);
      await page.waitForFunction(() => !!navigator.serviceWorker.controller, null, { timeout: 15000 });
      await app.context.setOffline(true);
      await page.reload();
      await page.waitForSelector('.grid.cats .tile');
      await page.fill('.search', 'mango');
      await page.locator('.results .tile', { hasText: /^🥭Mango$/ }).click();
      await logFromSheet(page);
      assert.equal((await entries(page)).length, 1);
      await app.context.setOffline(false);
    });

    await t.test("leaves other apps' caches and databases on the same site alone", async () => {
      // Other apps on rotanese-developer.github.io (such as Mindloft) share this origin, and with
      // it the cache store and IndexedDB. Crumbs may only clear its own old "crumbs-" caches.
      const ctx = await app.browser.newContext({ viewport: { width: 390, height: 664 } });
      const p = await ctx.newPage();
      const errs = [];
      p.on('pageerror', e => errs.push(e.message));
      try {
        // Outside /Crumbs/ (a 404 page on the same origin), set up what another app would leave.
        await p.goto(origin);
        await p.evaluate(async () => {
          await (await caches.open('mindloft-0123456789ab')).put('/x', new Response('kept'));
          await (await caches.open('another-app')).put('/y', new Response('kept'));
          await (await caches.open('crumbs-oldversion')).put('/z', new Response('old'));
          await new Promise((ok, no) => { const r = indexedDB.open('mindloft', 1); r.onupgradeneeded = () => r.result.createObjectStore('s'); r.onsuccess = () => { r.result.close(); ok(); }; r.onerror = () => no(r.error); });
        });
        await p.goto(url);
        await p.waitForSelector('.grid.cats .tile');
        assert.equal(await p.title(), 'Crumbs');
        await p.waitForFunction(() => !!navigator.serviceWorker.controller, null, { timeout: 15000 });
        const keys = await p.evaluate(async () => (await caches.keys()).sort());
        assert.ok(keys.includes('mindloft-0123456789ab') && keys.includes('another-app'), 'other caches kept: ' + keys);
        assert.ok(!keys.includes('crumbs-oldversion'), 'its own old cache cleared: ' + keys);
        assert.ok(keys.some(k => /^crumbs-[0-9a-f]{12}$/.test(k)), 'its current cache: ' + keys);
        const dbs = await p.evaluate(async () => (await indexedDB.databases()).map(d => d.name).sort());
        assert.ok(dbs.includes('crumbs') && dbs.includes('mindloft'), 'separate databases: ' + dbs);
        // Its worker answers only inside /Crumbs/: the site root offline is not served Crumbs' page.
        await ctx.setOffline(true);
        await p.goto(url + '#/day');
        await p.waitForSelector('.page.day');
        assert.equal(await p.title(), 'Crumbs');
        await assert.rejects(p.goto(origin));
        await ctx.setOffline(false);
        assert.deepEqual(errs, []);
      } finally { await ctx.close(); }
    });

    assert.deepEqual(app.errors, []);
    assert.deepEqual(app.networkErrors, [], 'no file failed to load');
  } finally { await app.close(); }
});

test('Crumbs: seasonings, add-ons, hand portions, saved meals, habit hints, reminders', async (t) => {
  // Monday lunchtime. The clock is moved forward day by day to build up habits.
  const app = await openApp({ phone: true, clockTime: new Date(2026, 2, 2, 12, 30) });
  const { page } = app;
  const setTime = async (d) => { await page.clock.setFixedTime(d); await nav(page, '#/history', '.history'); };
  const forDay = async (day) => (await entries(page)).filter(e => e.day === day);
  const dir = fs.mkdtempSync('/tmp/crumbs-e2e-');
  try {
    await t.test('Seasonings, Herbs & Spices: its own category, pinch portions; Back stays in the app', async () => {
      await nav(page, '#/add?cat=seasonings', '.grid .tile');
      assert.ok(await page.locator('.grid .tile').count() >= 50);
      await page.locator('.tile', { hasText: /^🧂Salt$/ }).click();
      await page.waitForSelector(`${sheet} .qty-out`);
      assert.equal(await page.textContent(`${sheet} .qty-unit`), 'pinch');
      assert.equal(await page.locator(`${sheet} .addons`).count(), 1, 'add-on picker is there');
      await page.locator(`${sheet} button[aria-label=Close]`).click();
      await page.locator('button[aria-label="All foods"]').click();
      await page.waitForFunction(() => location.hash === '#/add' && document.getElementById('view').dataset.route === '#/add');
      await page.waitForSelector('.grid.cats .tile');
    });

    await t.test('Filipino and Pacific Islands: own foods first, shared foods after; local names find foods', async () => {
      await nav(page, '#/add?cat=filipino', '.grid .tile');
      const names = await page.locator('.grid .tile').allTextContents();
      assert.ok(names.length >= 150, `only ${names.length} Filipino foods`);
      assert.equal(names[0], '🍖Pork adobo', 'own foods come first');
      for (const n of ['🌯Lumpia', '🍗Chicken adobo', '🍧Halo-halo', '🥥Coconut water', '🥥Tuba (coconut wine)']) assert.ok(names.includes(n), `Filipino lists ${n}`);
      assert.ok(names.indexOf('🌯Lumpia') > names.indexOf('🥥Coconut candy'), 'shared foods come after its own');
      await nav(page, '#/add?cat=pacific', '.grid .tile');
      const pac = await page.locator('.grid .tile').allTextContents();
      for (const n of ['🍗Chicken kelaguen', '🍙Spam musubi', '🦇Fruit bat soup', '🥥Kava', '🥫Luncheon meat']) assert.ok(pac.includes(n), `Pacific lists ${n}`);
      await page.locator('button[aria-label="All foods"]').click();
      await page.waitForSelector('.grid.cats .tile');
      for (const [q, want] of [['sakau', 'Kava'], ['kelaguen', 'Chicken kelaguen'], ['kadu fanihi', 'Fruit bat soup'], ['buko juice', 'Coconut water'], ['polvoron', 'Pulburon']]) {
        await page.fill('.search', q);
        await page.waitForFunction((w) => document.querySelector('.results .tile')?.textContent.endsWith(w), want);
      }
      await page.fill('.search', '');
    });

    await t.test('portion sheet: gram conversion, hand guide, and add-ons logged as their own entries', async () => {
      await page.fill('.search', 'chicken breast');
      await page.locator('.results .tile', { hasText: 'Chicken breast' }).first().click();
      await page.waitForSelector(sheet);
      await page.locator(`${sheet} .chip`, { hasText: /^oz$/ }).click();
      await page.locator(`${sheet} .chip`, { hasText: 'Use your hand' }).click();
      await page.locator(`${sheet} .hand-btn`, { hasText: 'Palm' }).click();
      assert.equal(await page.textContent(`${sheet} .qty-out`), '3');
      assert.equal(await page.textContent(`${sheet} .portion-hint`), '≈ 85 g · about your palm (a deck of cards)');
      await page.locator(`${sheet} .addons .chip`, { hasText: /\bSalt$/ }).click();
      await page.locator(`${sheet} .addons .chip`, { hasText: /\bOlive oil$/ }).click();
      await page.locator(`${sheet} .addons .chip`, { hasText: 'More…' }).click();
      await page.fill(`${sheet} input[aria-label="Search add-ons"]`, 'smoked papr');
      await page.locator(`${sheet} .addon-results .chip`, { hasText: 'Smoked paprika' }).click();
      await page.locator(`${sheet} button[aria-label^="Olive oil amount"]`).click();
      await spin(page, 1.5, { label: 'Olive oil amount' });
      await page.selectOption(`${sheet} select[aria-label="Smoked paprika portion"]`, 'tsp');
      assert.equal(await page.textContent(`${sheet} button[type=submit]`), 'Log it + 3 extras');
      await page.locator(`${sheet} button[type=submit]`).click();
      await page.waitForSelector('.toast:has-text("Logged 3 oz Chicken breast + salt, olive oil, smoked paprika · Lunch")');
      const list = await entries(page);
      assert.equal(list.length, 4);
      const main = list.find(e => e.name === 'Chicken breast');
      const extras = list.filter(e => e.addonOf === main.id);
      assert.deepEqual(extras.map(e => [e.name, e.qty, e.unit]).sort(), [['Olive oil', 1.5, 'tbsp'], ['Salt', 1, 'pinch'], ['Smoked paprika', 1, 'tsp']]);
      assert.ok(extras.every(e => e.meal === 'lunch' && e.time === main.time && e.note === 'with chicken breast'));
    });

    await t.test('next time, "Same as last time" picks the same add-ons in one tap', async () => {
      await page.fill('.search', 'chicken breast');
      await page.locator('.results .tile', { hasText: 'Chicken breast' }).first().click();
      await page.waitForSelector(sheet);
      assert.equal(await page.textContent(`${sheet} .qty-out`), '3', 'remembers 3 oz');
      await page.locator(`${sheet} .chip`, { hasText: 'Same as last time' }).click();
      assert.equal(await page.textContent(`${sheet} button[type=submit]`), 'Log it + 3 extras');
      assert.equal(await page.locator(`${sheet} .addon-rows li`).count(), 3);
      await page.locator(`${sheet} button[aria-label=Close]`).click();
      await page.waitForSelector(sheet, { state: 'detached' });
    });

    await t.test('Day screen tucks add-ons under their food; deleting the food takes them along (with Undo)', async () => {
      await nav(page, '#/day', '.meal');
      assert.equal(await page.locator('.entry.addon').count(), 3);
      await page.locator('.entry:not(.addon)', { hasText: 'Chicken breast' }).locator('.entry-main').click();
      await page.locator(`${sheet} button`, { hasText: 'Delete' }).click();
      await page.waitForSelector('.toast:has-text("Deleted Chicken breast and 3 extras")');
      assert.equal((await entries(page)).length, 0);
      await page.locator('.toast-act', { hasText: 'Undo' }).click();
      await page.waitForSelector('.entry.addon');
      assert.equal((await entries(page)).length, 4);
    });

    await t.test('save the meal, then log it again the next day, unticking what you skipped', async () => {
      await page.locator('button[aria-label="Save lunch as a meal"]').click();
      await page.waitForSelector(`${sheet} [aria-label="Name"]`);
      assert.equal(await page.inputValue(`${sheet} [aria-label="Name"]`), 'Chicken breast');
      await page.fill(`${sheet} [aria-label="Name"]`, 'Chicken lunch');
      await page.locator(`${sheet} button[type=submit]`).click();
      await page.waitForSelector('.toast:has-text("Saved “Chicken lunch”")');
      await setTime(new Date(2026, 2, 3, 12, 35));
      await nav(page, '#/add', '.meal-card');
      await page.locator('.meal-card', { hasText: 'Chicken lunch' }).click();
      await page.waitForSelector(`${sheet} .meal-item`);
      assert.equal(await page.locator(`${sheet} .meal-item input:checked`).count(), 4);
      await page.locator(`${sheet} .meal-item`, { hasText: 'Smoked paprika' }).locator('input').uncheck();
      assert.equal(await page.textContent(`${sheet} button[type=submit]`), 'Log 3 items');
      await page.locator(`${sheet} button[type=submit]`).click();
      await page.waitForSelector('.toast:has-text("Logged Chicken lunch (3 items) · Lunch")');
      const day = await forDay('2026-03-03');
      assert.deepEqual(day.map(e => e.name).sort(), ['Chicken breast', 'Olive oil', 'Salt']);
      const main = day.find(e => e.name === 'Chicken breast');
      assert.ok(day.filter(e => e !== main).every(e => e.addonOf === main.id), 'add-ons stay linked');
    });

    await t.test('"Anything since?" nudge after a few quiet hours', async () => {
      await setTime(new Date(2026, 2, 3, 16, 0));
      await nav(page, '#/add', '.card.nudge');
      assert.match(await page.textContent('.card.nudge'), /3 hours since your chicken breast \(12:35 PM\)\. Anything since\?/);
      await page.locator('.card.nudge button', { hasText: 'Nothing' }).click();
      await page.waitForSelector('.card.nudge', { state: 'detached' });
    });

    await t.test('"Usually at lunch" offers what you had at lunch on other days', async () => {
      await setTime(new Date(2026, 2, 4, 12, 20));
      await nav(page, '#/add', '.search');
      assert.match(await page.textContent('.card.nudge'), /Nothing logged yet today/);
      const head = page.locator('.section-head', { hasText: 'Usually at lunch' });
      await head.waitFor();
      const tile = page.locator('.grid').first().locator('.tile', { hasText: 'Chicken breast' });
      assert.match(await tile.textContent(), /3 oz/);
      const usualText = await page.locator('.section-head:has-text("Your usual") + .grid').textContent().catch(() => '');
      assert.ok(!/Salt|Olive oil/.test(usualText), 'seasonings and oils are add-ons, not "usual" tiles');
      await tile.click();
      await logFromSheet(page);
      assert.equal((await forDay('2026-03-04')).length, 1);
    });

    await t.test('memory check: your regulars that are missing today, added in one tap', async () => {
      await setTime(new Date(2026, 2, 5, 21, 0));
      await nav(page, '#/review/2026-03-05', '.regulars');
      const card = await page.textContent('.regulars');
      assert.match(card, /Chicken breast/);
      assert.match(card, /Usually 3 oz · lunch · 3 of 14 days/);
      assert.ok(!/Salt/.test(card), 'add-ons are not listed as regulars');
      await page.locator('.regulars .prompt', { hasText: 'Chicken breast' }).locator('button', { hasText: 'Add' }).click();
      await page.waitForSelector('.toast:has-text("Added 3 oz Chicken breast · Lunch")');
      const e = (await forDay('2026-03-05'))[0];
      assert.deepEqual([e.name, e.meal, e.qty, e.unit], ['Chicken breast', 'lunch', 3, 'oz']);
      assert.ok(await page.locator('details.cues').count() === 1, 'memory cues are offered');
    });

    await t.test('MyFitnessPal checklist shows grams next to ounces', async () => {
      await nav(page, '#/review/2026-03-05?step=2', '.entries');
      assert.match(await page.textContent('.entries'), /3 oz \(≈ 85 g\)/);
    });

    await t.test('reminders: hints from your foods, your own times, a calendar file with alerts, copyable text', async () => {
      await nav(page, '#/more', '.rems');
      const lunch = page.locator('.rem', { hasText: 'After lunch' });
      assert.match(await lunch.textContent(), /Usually: chicken breast\./);
      await lunch.locator('input[type=time]').fill('13:15');
      await lunch.locator('input[type=time]').dispatchEvent('change');
      await page.waitForFunction(async () => {
        const DB = await import(new URL('./js/db.js', document.baseURI).href);
        return (await DB.getKV('settings'))?.reminderTimes?.lunch === '13:15';
      });
      await page.reload();
      await page.waitForSelector('.rems');
      assert.equal(await page.inputValue('.rem:has-text("After lunch") input[type=time]'), '13:15');
      const [dl] = await Promise.all([page.waitForEvent('download'), page.locator('.rem', { hasText: 'After lunch' }).locator('button', { hasText: 'Add' }).click()]);
      assert.equal(dl.suggestedFilename(), 'crumbs-lunch.ics');
      const p = dir + '/lunch.ics';
      await dl.saveAs(p);
      const ics = fs.readFileSync(p, 'utf8').replace(/\r\n /g, '');
      assert.match(ics, /BEGIN:VEVENT[\s\S]*DTSTART:20260305T131500[\s\S]*RRULE:FREQ=DAILY[\s\S]*SUMMARY:Crumbs: log lunch[\s\S]*Usually: chicken breast[\s\S]*BEGIN:VALARM[\s\S]*TRIGGER:PT0M[\s\S]*END:VEVENT/);
      const [all] = await Promise.all([page.waitForEvent('download'), page.locator('button', { hasText: 'Add all three to Calendar' }).click()]);
      await all.saveAs(dir + '/all.ics');
      assert.equal((fs.readFileSync(dir + '/all.ics', 'utf8').match(/BEGIN:VEVENT/g) || []).length, 3);
      await app.context.grantPermissions(['clipboard-read', 'clipboard-write']);
      await page.locator('button', { hasText: 'Copy reminder text' }).click();
      await page.waitForSelector('.toast:has-text("Copied")');
      const text = await page.evaluate(() => navigator.clipboard.readText());
      assert.match(text, /^1:15 PM {2}Crumbs: log lunch\n/);
      assert.match(text, /9:00 PM {2}Crumbs: memory check, then MyFitnessPal/);
    });

    await t.test('one-tap logging on another day uses that meal’s usual time, add-ons included', async () => {
      await page.locator('.switch', { hasText: 'One-tap logging' }).locator('input').check();
      await nav(page, '#/add?day=2026-03-04&meal=dinner', '.search');
      await page.locator('.tile', { hasText: 'Chicken breast' }).first().click();
      await page.waitForSelector('.toast:has-text("Logged 3 oz Chicken breast + salt, olive oil, smoked paprika")');
      const dinner = (await forDay('2026-03-04')).filter(e => e.meal === 'dinner');
      assert.equal(dinner.length, 4);
      assert.ok(dinner.every(e => e.time === '18:30'), 'dinner time, not the snack time');
      await nav(page, '#/more', '.switch input');
      await page.locator('.switch', { hasText: 'One-tap logging' }).locator('input').uncheck();
    });

    await t.test('backups include saved meals', async () => {
      const [dl] = await Promise.all([page.waitForEvent('download'), page.locator('button', { hasText: 'Back up' }).click()]);
      await dl.saveAs(dir + '/b.json');
      const data = JSON.parse(fs.readFileSync(dir + '/b.json', 'utf8'));
      assert.equal(data.meals.length, 1);
      assert.equal(data.meals[0].name, 'Chicken lunch');
      assert.ok(data.usage['poultry.chicken-breast'].addons.length === 3);
    });

    await t.test('Your foods and meals: rename and delete a saved meal', async () => {
      await nav(page, '#/foods', '.foods');
      await page.locator('button[aria-label="Rename Chicken lunch"]').click();
      await page.fill(`${sheet} [aria-label="Name"]`, 'Gym lunch');
      await page.locator(`${sheet} button[type=submit]`).click();
      await page.waitForSelector('.food-list:has-text("Gym lunch")');
      await page.locator('button[aria-label="Delete Gym lunch"]').click();
      await page.locator(`${sheet} button`, { hasText: 'Delete' }).click();
      await page.waitForSelector('.card:has-text("None yet. On the Today screen")');
    });

    await t.test('new screens fit 320px and every control has a name', async () => {
      await page.setViewportSize({ width: 320, height: 640 });
      await nav(page, '#/add', '.search');
      await page.fill('.search', 'black coffee');
      await page.locator('.results .tile', { hasText: 'Black coffee' }).click();
      await page.waitForSelector(sheet);
      await page.locator(`${sheet} .addons .chip`, { hasText: 'Coffee creamer' }).click();
      await page.locator(`${sheet} .addons .chip`, { hasText: 'More…' }).click();
      const over = await page.evaluate(() => { const b = document.querySelector('dialog.sheet[open] .sheet-body'); return b.scrollWidth - b.clientWidth; });
      assert.ok(over <= 0, `sheet overflows by ${over}px`);
      const unnamed = await page.evaluate(() => [...document.querySelectorAll('dialog.sheet[open] button, dialog.sheet[open] input, dialog.sheet[open] select')]
        .filter(el => !(el.getAttribute('aria-label') || el.textContent.trim() || el.closest('label')?.textContent.trim() || el.placeholder))
        .map(el => el.outerHTML.slice(0, 80)));
      assert.deepEqual(unnamed, []);
      await page.locator(`${sheet} button[aria-label=Close]`).click();
      for (const hash of ['#/add', '#/review/2026-03-05', '#/more', '#/foods']) {
        await nav(page, hash, '.page');
        const o = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        assert.ok(o <= 0, `${hash} overflows by ${o}px`);
      }
      await page.setViewportSize({ width: 390, height: 664 });
    });

    assert.deepEqual(app.errors, []);
  } finally { await app.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('Crumbs: sync to a private GitHub repository, and the browser self-test', async (t) => {
  const app = await openApp({ phone: true, base: '/Crumbs/' });
  const { page } = app;
  const fake = fakeGitHub({ owner: 'me', repo: 'crumbs-data', token: 'right-token-1234567890' });
  const pub = fakeGitHub({ owner: 'me', repo: 'public-log', isPrivate: false, token: 'wrong-token-1234567890' });
  // GitHub's API, answered by the fakes (the real one is never contacted).
  await app.context.route('https://api.github.com/**', async (route) => {
    const req = route.request();
    const which = req.url().includes('/repos/me/public-log') ? pub : fake;
    const res = await which.fetch(req.url(), { method: req.method(), headers: await req.allHeaders(), body: req.postData() || undefined });
    await route.fulfill({ status: res.status, body: await res.text(), headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*' } });
  });
  const today = await page.evaluate(() => { const d = new Date(); if (d.getHours() < 4) d.setDate(d.getDate() - 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; });
  const dayFile = `days/${today.slice(0, 7)}/${today}.json`;
  const waitFor = async (fn, what, ms = 15000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return; await page.waitForTimeout(200); } assert.fail('timed out waiting for ' + what); };
  const checkText = async (name) => (await page.locator('.st-row', { hasText: name }).first().innerText()).replace(/\s+/g, ' ');
  try {
    await t.test('self-test: storage, offline copy, food search pass in this browser', async () => {
      await page.waitForFunction(() => !!navigator.serviceWorker.controller, null, { timeout: 15000 });
      await nav(page, '#/selftest', '.st-list');
      assert.match(await checkText('Saving and reading back'), /Works/);
      assert.equal(await page.locator('.st-row.pass', { hasText: 'Saving and reading back' }).count(), 1);
      assert.equal(await page.locator('.st-row.pass', { hasText: 'Works offline' }).count(), 1, await checkText('Works offline'));
      assert.match(await checkText('Works offline'), /All \d+ app files are saved/);
      assert.equal(await page.locator('.st-row.pass', { hasText: 'Food list and search' }).count(), 1);
      assert.match(await checkText('Sync to GitHub'), /Not set up/);
      assert.equal(await page.locator('.st-row.fail').count(), 0);
      await page.locator('button', { hasText: 'Copy results' }).click();
      await page.waitForSelector('.toast');
    });

    await t.test('setting up sync refuses a public repository and a wrong token', async () => {
      await nav(page, '#/more', '#sync');
      await page.locator('#sync button', { hasText: 'Set up sync' }).click();
      await page.waitForSelector(sheet);
      await page.fill(`${sheet} input[aria-label="Repository"]`, 'https://github.com/me/public-log');
      await page.fill(`${sheet} input[aria-label="Access token"]`, 'wrong-token-1234567890');
      await page.locator(`${sheet} button[type=submit]`).click();
      await page.waitForSelector(`${sheet} .form-error:has-text("Make it private")`);
      // That token doesn't open the private one.
      await page.fill(`${sheet} input[aria-label="Repository"]`, 'me/crumbs-data');
      await page.locator(`${sheet} button[type=submit]`).click();
      await page.waitForSelector(`${sheet} .form-error:has-text("access token")`);
      assert.equal(fake.paths().length, 0, 'nothing written');
    });

    await t.test('connecting with the right token sets up the repository', async () => {
      await page.fill(`${sheet} input[aria-label="Access token"]`, 'right-token-1234567890');
      await page.locator(`${sheet} button[type=submit]`).click();
      await page.waitForSelector(sheet, { state: 'detached' });
      await page.waitForSelector('.toast:has-text("Synced")');
      assert.ok(fake.paths().includes('README.md') && fake.paths().includes('crumbs-data.json'), fake.paths().join());
      await page.waitForSelector('#sync .sync-status.ok');
      assert.match(await page.locator('#sync').innerText(), /me\/crumbs-data/);
    });

    await t.test('logging a food saves it to the day file a few seconds later', async () => {
      await nav(page, '#/add', '.grid.cats .tile');
      await page.fill('.search', 'banana');
      await page.locator('.results .tile', { hasText: /^🍌Banana/ }).first().click();
      await logFromSheet(page);
      await waitFor(() => fake.read(dayFile)?.includes('Banana'), 'the banana in ' + dayFile);
      const day = JSON.parse(fake.read(dayFile));
      assert.equal(day.day, today);
      assert.equal(day.entries.length, 1);
      assert.equal(day.entries[0].name, 'Banana');
    });

    await t.test('a change from another device comes in with Sync now', async () => {
      const day = JSON.parse(fake.read(dayFile));
      day.entries.push({ ...day.entries[0], id: 'e-other-device', name: 'Bagel', emoji: '🥯', foodId: null, time: '08:05', meal: 'breakfast', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
      fake.edit(dayFile, JSON.stringify(day));
      await nav(page, '#/more', '#sync');
      await page.locator('#sync button', { hasText: 'Sync now' }).click();
      await page.waitForSelector('.toast:has-text("1 brought in")');
      assert.deepEqual((await entries(page)).map(e => e.name).sort(), ['Bagel', 'Banana']);
      await nav(page, '#/day', '.page.day');
      assert.match(await page.locator('.page.day').innerText(), /Bagel/);
    });

    await t.test('food that syncs in behind the plan card shows once the card closes', async () => {
      await page.evaluate(async () => { const DB = await import(new URL('./js/db.js', document.baseURI).href); await DB.setKV('plan', { when: 'finish a meal', then: 'log it in Crumbs right after', evening: '' }); });
      await nav(page, '#/day', '.page.day');
      const day = JSON.parse(fake.read(dayFile));
      Object.assign(day.entries.find(e => e.name === 'Bagel'), { qty: 3, updatedAt: new Date(Date.now() + 1000).toISOString() });
      fake.edit(dayFile, JSON.stringify(day));
      await page.reload();
      await page.waitForSelector('dialog.sheet.center[open]');
      const bagel = async () => (await entries(page)).find(e => e.name === 'Bagel');
      await waitFor(async () => (await bagel()).qty === 3, 'the change to come in behind the card');
      await page.locator('dialog.center button', { hasText: 'Got it' }).click();
      const row = page.locator('.entry', { hasText: 'Bagel' });
      await page.waitForTimeout(500);
      assert.match(await row.innerText(), /^3 /m);
      await row.locator('.check').click();
      await waitFor(async () => (await bagel()).done, 'the tick');
      assert.equal((await bagel()).qty, 3, 'ticking it keeps the other device’s amount');
    });

    await t.test('the token stays out of backups; the self-test checks the repository', async () => {
      const exported = await page.evaluate(async () => JSON.stringify(await (await import(new URL('./js/db.js', document.baseURI).href)).exportAll()));
      assert.ok(!exported.includes('right-token'), 'no token in the backup');
      await nav(page, '#/selftest', '.st-list');
      assert.equal(await page.locator('.st-row.pass', { hasText: 'Sync to GitHub' }).count(), 1, await checkText('Sync to GitHub'));
      assert.match(await checkText('Sync to GitHub'), /me\/crumbs-data: private, can save/);
    });

    await t.test('turning sync off forgets the token and keeps the entries', async () => {
      await nav(page, '#/more', '#sync');
      await page.locator('#sync button', { hasText: 'Turn off sync' }).click();
      await page.locator(`${sheet} button`, { hasText: 'Turn off' }).click();
      await page.waitForSelector('#sync button:has-text("Set up sync")');
      const kv = await page.evaluate(async () => (await import(new URL('./js/db.js', document.baseURI).href)).getKV('sync'));
      assert.equal(kv, null);
      assert.equal((await entries(page)).length, 2);
      const commits = fake.commitCount();
      await nav(page, '#/add', '.grid.cats .tile');
      await page.fill('.search', 'apple');
      await page.locator('.results .tile', { hasText: /^🍎Apple$/ }).first().click();
      await logFromSheet(page);
      await page.waitForTimeout(5000);
      assert.equal(fake.commitCount(), commits, 'nothing synced after turning it off');
    });

    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('Crumbs: amount wheel, extras on logged food, and nothing cut off', async (t) => {
  const app = await openApp({ phone: true, clockTime: new Date(2026, 2, 10, 12, 40) });
  const { page } = app;
  page.setDefaultTimeout(8000);
  const open = async (name) => {
    await nav(page, '#/add', '.search');
    await page.fill('.search', name);
    await page.locator('.results .tile').filter({ has: page.locator(`.tile-name:text-is("${name}")`) }).click();
    await page.waitForSelector(`${sheet} .wheel-col`);
  };
  const editRow = async (name) => {
    await page.locator('.entry').filter({ has: page.locator(`.entry-name:text-is("${name}")`) }).locator('.entry-main').click();
    await page.waitForSelector(`${sheet} .wheel-col`);
  };
  const save = async () => { await page.locator(`${sheet} button[type=submit]`).click(); await page.waitForSelector(sheet, { state: 'detached' }); };
  const amount = () => page.textContent(`${sheet} .qty-out`);
  try {
    await t.test('the wheel is the only way to set an amount, and FRAC has every eighth and third', async () => {
      await open('White rice');
      assert.equal(await page.locator(`${sheet} .log-form input[inputmode], ${sheet} [aria-label="Quick amounts"], ${sheet} .round-btn`).count(), 0);
      assert.deepEqual(await page.locator(`${sheet} .wheel-col`).nth(1).locator('.wheel-row').allTextContents(), ['–', '⅛', '¼', '⅓', '⅜', '½', '⅝', '⅔', '¾', '⅞']);
      for (const [q, text] of [[0.125, '⅛'], [1.333, '1⅓'], [2.375, '2⅜'], [0.625, '⅝'], [3.667, '3⅔'], [5.875, '5⅞'], [100, '100']]) {
        await spin(page, q);
        assert.equal(await amount(), text);
      }
    });

    await t.test('DEC goes to hundredths; switching keeps a fraction exact and moves a decimal to the nearest one', async () => {
      await spin(page, 2.35);
      assert.equal(await amount(), '2.35');
      await page.locator(`${sheet} .wheel-mode-btn`, { hasText: 'FRAC' }).click();
      assert.equal(await amount(), '2⅓');
      await spin(page, 0.333);
      await page.locator(`${sheet} .wheel-mode-btn`, { hasText: 'DEC' }).click();
      assert.equal(await amount(), '⅓');
      await save();
      assert.equal((await entries(page)).at(-1).qty, 0.333);
    });

    await t.test('taps and arrow keys work; zero is refused; DEC is remembered', async () => {
      await open('White rice');
      assert.equal(await page.getAttribute(`${sheet} .wheel-mode-btn:text("DEC")`, 'aria-pressed'), 'true');
      const cols = page.locator(`${sheet} .wheel-col`);
      await spin(page, 0, { mode: 'DEC' });
      await page.locator(`${sheet} button[type=submit]`).click();
      await page.waitForSelector(`${sheet} .form-error:has-text("above 0")`);
      for (const n of ['1', '2']) {
        await cols.nth(0).locator('.wheel-row', { hasText: new RegExp(`^${n}$`) }).click();
        assert.equal(await amount(), n, 'a tap counts at once');
        await page.waitForTimeout(400);
      }
      await cols.nth(1).focus();
      await page.keyboard.press('ArrowUp');
      assert.equal(await amount(), '2.1');
      await page.keyboard.press('End');
      assert.equal(await amount(), '2.9');
      await page.waitForTimeout(500);
      assert.equal(await amount(), '2.9', 'the glide of the tap does not change it');
      await save();
      assert.equal((await entries(page)).at(-1).qty, 2.9);
    });

    await t.test('grams get a column per digit', async () => {
      await open('White rice');
      await page.locator(`${sheet} .chip`, { hasText: /^g$/ }).click();
      assert.equal(await amount(), '100');
      assert.equal(await page.locator(`${sheet} .wheel-col`).count(), 5);
      await spin(page, 347, { mode: 'DEC' });
      await save();
      const e = (await entries(page)).at(-1);
      assert.deepEqual([e.qty, e.unit], [347, 'g']);
    });

    await t.test('from Today: add extras to food, a snack and a drink that are already logged', async () => {
      for (const name of ['Potato chips', 'Cola', 'Lumpia']) { await open(name); await save(); }
      for (const [name, query, extra] of [['Potato chips', 'salsa', 'Salsa'], ['Cola', 'lemon juice', 'Lemon juice'], ['Lumpia', 'banana ketchup', 'Banana ketchup']]) {
        await nav(page, '#/day', '.entry');
        await editRow(name);
        assert.match(await page.textContent(`${sheet} .addons`), /Anything.* with it\?/);
        await page.locator(`${sheet} .addons .chip`, { hasText: 'More…' }).click();
        await page.fill(`${sheet} [aria-label="Search add-ons"]`, query);
        await page.locator(`${sheet} .addon-results .chip`, { hasText: new RegExp(`${extra}$`) }).first().click();
        await page.locator(`${sheet} button[aria-label^="${extra} amount"]`).click();
        await spin(page, 2.25, { label: `${extra} amount` });
        await save();
        const list = await entries(page), main = list.find(e => e.name === name);
        assert.deepEqual(list.filter(e => e.addonOf === main.id).map(e => [e.name, e.qty, e.meal, e.time]), [[extra, 2.25, main.meal, main.time]]);
      }
    });

    await t.test('from Today: change one extra, swap another, and leave an untouched one alone', async () => {
      await nav(page, '#/day', '.entry');
      await editRow('Lumpia');
      await page.locator(`${sheet} .addons > .chips .chip`, { hasText: 'Soy sauce' }).click();
      await save();
      const kids = async () => { const l = await entries(page); const m = l.find(e => e.name === 'Lumpia'); return l.filter(e => e.addonOf === m.id); };
      const before = await kids();
      assert.deepEqual(before.map(e => e.name), ['Banana ketchup', 'Soy sauce']);
      await editRow('Lumpia');
      assert.equal(await page.locator(`${sheet} .addon-rows li`).count(), 2, 'shows what it already has');
      await page.locator(`${sheet} button[aria-label="Remove Soy sauce"]`).click();
      await page.locator(`${sheet} .seg-btn`, { hasText: 'Dinner' }).click();
      await save();
      let after = await kids();
      assert.deepEqual(after.map(e => [e.id, e.name, e.qty, e.meal]), [[before[0].id, 'Banana ketchup', 2.25, 'dinner']]);
      const stamp = after[0].updatedAt;
      await editRow('Lumpia');
      await save();
      after = await kids();
      assert.equal(after[0].updatedAt, stamp, 'unchanged extras are not written again');
    });

    await t.test('an extra opened by itself points to its food instead of taking extras', async () => {
      await editRow('Banana ketchup');
      await spin(page, 3.5);
      assert.equal(await page.locator(`${sheet} .addons`).count(), 0);
      await page.locator(`${sheet} button`, { hasText: 'Save and open Lumpia' }).click();
      await page.waitForSelector(`${sheet} .addon-rows li`);
      assert.equal(await page.textContent(`${sheet} button[aria-label^="Banana ketchup amount"]`), '3½', 'the change made first was saved');
      await page.locator(`${sheet} button[aria-label=Close]`).click();
      await page.waitForSelector(sheet, { state: 'detached' });
    });

    await t.test('extras: Undo a removal, keep ticks, and no entry ever goes missing from Today', async () => {
      const put = (entry) => page.evaluate(async (e) => (await import(new URL('./js/db.js', document.baseURI).href)).putEntry(e), entry);
      const kid = async () => (await entries(page)).find(e => e.name === 'Banana ketchup');
      const k = await kid();
      await put({ ...k, done: true });
      await nav(page, '#/add'); await nav(page, '#/day', '.entry');
      await editRow('Lumpia');
      const same = page.locator(`${sheet} .chip`, { hasText: 'Same as last time' });
      await page.locator(`${sheet} button[aria-label="Remove Banana ketchup"]`).click();
      await same.click();
      await save();
      assert.deepEqual([(await kid()).id, (await kid()).done], [k.id, true], 'taking it off and putting it back keeps its tick');
      await editRow('Lumpia');
      await page.locator(`${sheet} button[aria-label="Remove Banana ketchup"]`).click();
      await save();
      await page.waitForSelector('.toast:has-text("removed banana ketchup")');
      assert.equal(await kid(), undefined);
      await page.locator('.toast-act', { hasText: 'Undo' }).click();
      await page.waitForSelector('.entry.addon:has-text("Banana ketchup")');
      await put({ ...await kid(), id: 'e-deep', name: 'Extra of an extra', addonOf: k.id });
      await nav(page, '#/add'); await nav(page, '#/day', '.entry');
      assert.equal(await page.locator('.entry').count(), (await entries(page)).length);
      await page.evaluate(async () => (await import(new URL('./js/db.js', document.baseURI).href)).deleteEntry('e-deep'));
    });

    await t.test('on a short screen the extras question shows at once, and an opened wheel is in view', async () => {
      await nav(page, '#/add'); await nav(page, '#/day', '.entry');
      await page.setViewportSize({ width: 390, height: 660 });
      await editRow('Lumpia');
      const inView = (sel) => page.evaluate(([d, q]) => { const b = document.querySelector(`${d} ${q}`).getBoundingClientRect(); return b.top >= 0 && b.bottom <= document.querySelector(`${d} .sheet-actions`).getBoundingClientRect().top; }, [sheet, sel]);
      assert.ok(await inView('.addons .label'), 'question is above the Save bar');
      await page.locator(`${sheet} .addon-amt`).first().click();
      await page.waitForTimeout(100);
      assert.ok(await inView('.addon-rows .wheel-drum'), 'wheel is above the Save bar');
      await page.locator(`${sheet} button[aria-label=Close]`).click();
    });

    await t.test('editing an old entry leaves "Same as last time" alone', async () => {
      await page.evaluate(async () => {
        const DB = await import(new URL('./js/db.js', document.baseURI).href);
        const e = (await DB.allEntries()).find(x => x.name === 'Lumpia');
        await DB.putEntry({ ...e, id: 'e-old', day: '2026-02-01' });
      });
      await nav(page, '#/day/2026-02-01', '.entry');
      await editRow('Lumpia');
      await page.locator(`${sheet} .addons > .chips .chip`, { hasText: 'Sriracha' }).click();
      await save();
      const last = await page.evaluate(async () => (await (await import(new URL('./js/db.js', document.baseURI).href)).getKV('usage'))['asian.lumpia'].addons.map(a => a.id));
      assert.deepEqual(last, ['sauces.banana-ketchup']);
    });

    await t.test('a double tap on Log it or Save counts once', async () => {
      const twice = () => page.evaluate((s) => { const b = document.querySelector(`${s} button[type=submit]`); b.click(); b.click(); }, sheet);
      const n = (await entries(page)).length;
      await open('Bagel');
      await twice();
      await page.waitForSelector(sheet, { state: 'detached' });
      assert.equal((await entries(page)).length, n + 1);
      await nav(page, '#/day', '.entry');
      await editRow('Bagel');
      await page.locator(`${sheet} .addons > .chips .chip`).first().click();
      await twice();
      await page.waitForSelector(sheet, { state: 'detached' });
      await page.waitForTimeout(200);
      assert.equal((await entries(page)).length, n + 2);
    });

    await t.test('extras search: "cool" is whipped cream, nothing else', async () => {
      await open('White rice');
      await page.locator(`${sheet} .addons .chip`, { hasText: 'More…' }).click();
      await page.fill(`${sheet} [aria-label="Search add-ons"]`, 'cool');
      assert.deepEqual((await page.locator(`${sheet} .addon-results .chip`).allTextContents()).map(x => x.replace(/^\S+ /, '')), ['Whipped cream']);
      await page.locator(`${sheet} button[aria-label=Close]`).click();
    });

    await t.test('no text is cut off on any screen, at normal and large text and on a small phone', async () => {
      const long = 'Grandma’s slow-cooked coconut chicken with breadfruit, taro leaves and calamansi, leftovers';
      await nav(page, '#/add', '.search');
      await page.fill('.search', long);
      await page.locator('.typed button', { hasText: /as typed/ }).click();
      await page.waitForSelector(sheet);
      await page.fill(`${sheet} [aria-label="Note"]`, 'half of it at the beach barbecue with the whole family, then the other half in the car on the way home');
      await save();
      const cut = () => page.evaluate(async () => {
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))); // text boxes size themselves on the first frame
        return [...document.querySelectorAll('body *')].filter(el => {
        const box = el.getBoundingClientRect(), css = getComputedStyle(el);
        if (!box.width || !box.height || el.matches('.visually-hidden, .meal-cards *, .wheel *, svg *')) return false;
        const text = [...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim()) || el.matches('textarea, input:not([type=checkbox]), select');
        return text && (box.right > innerWidth + 1 || box.left < -1 || (css.overflowX !== 'visible' && el.scrollWidth > el.clientWidth + 1) || (css.overflowY === 'hidden' && el.scrollHeight > el.clientHeight + 2));
      }).map(el => `${el.tagName}.${el.className}: ${(el.value || el.textContent).slice(0, 50)}`);
      });
      for (const [width, rem] of [[390, 16], [390, 21], [320, 16]]) {
        await page.setViewportSize({ width, height: 664 });
        await page.addStyleTag({ content: `html { font-size: ${rem}px !important; }` });
        const at = `at ${width}px, ${rem}px text`;
        for (const cat of ['pacific', 'filipino', 'drinks', 'snacks', 'desserts', 'seasonings', 'dishes']) {
          await nav(page, `#/add?cat=${cat}`, '.tile');
          assert.deepEqual(await cut(), [], `${cat} ${at}`);
        }
        for (const hash of ['#/add', '#/history', '#/more', '#/review/2026-03-10', '#/day']) {
          await nav(page, hash);
          assert.deepEqual(await cut(), [], `${hash} ${at}`);
        }
        await editRow(long);
        assert.deepEqual(await cut(), [], `edit sheet ${at}`);
        const body = await page.$eval(`${sheet} .sheet-body`, el => [el.scrollWidth, el.clientWidth]);
        assert.equal(body[0], body[1], `sheet does not slide sideways ${at}`);
        await page.locator(`${sheet} button[aria-label=Close]`).click();
        await page.waitForSelector(sheet, { state: 'detached' });
      }
    });

    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('Crumbs: your plan pops up once a day and stays in bold on Today and Add', async (t) => {
  const app = await openApp({ phone: true, clockTime: new Date(2026, 2, 10, 9, 0) });
  const { page } = app;
  page.setDefaultTimeout(8000);
  const card = 'dialog.sheet.center[open]';
  const at = (d, h, m = 0) => page.clock.setFixedTime(new Date(2026, 2, d, h, m));
  const settle = () => page.waitForTimeout(250);
  const start = async () => { await page.reload(); await page.waitForSelector('#view[data-route]'); await settle(); };
  /** What an iPhone does with a Home Screen app: it sleeps, then wakes without starting again. */
  const sleepAndWake = async (d, h, m) => {
    const turn = (s) => page.evaluate((v) => { Object.defineProperty(document, 'visibilityState', { value: v, configurable: true }); document.dispatchEvent(new Event('visibilitychange')); }, s);
    await turn('hidden'); await at(d, h, m); await turn('visible'); await settle();
  };
  const shown = () => page.locator(card).count();
  const gotIt = async () => { await page.locator(`${card} button`, { hasText: 'Got it' }).click(); await page.waitForSelector(card, { state: 'detached' }); await settle(); };
  const pick = async (label, value) => { await page.locator('#your-plan select').nth(['When I', 'I will', 'Memory check'].indexOf(label)).selectOption(value); await settle(); };
  try {
    await t.test('without a full plan there is no card and no empty box', async () => {
      await start();
      assert.equal(await shown(), 0);
      await nav(page, '#/more', '#your-plan');
      await pick('When I', 'finish a meal');
      await start();
      assert.equal(await shown(), 0, 'half a plan is not shown');
      await nav(page, '#/day', '.page.day');
      assert.equal(await page.locator('.plan-note').count(), 0);
    });

    await t.test('the first open of the day shows it; "Got it" keeps it away for the day', async () => {
      await nav(page, '#/more', '#your-plan');
      await pick('I will', 'log it in Crumbs right after');
      await pick('Memory check', 'When my evening reminder goes off');
      await start();
      assert.equal(await page.textContent(`${card} .plan-main`), 'When I finish a meal, I will log it in Crumbs right after.');
      assert.equal(await page.textContent(`${card} .plan-evening`), 'When my evening reminder goes off: memory check, then MyFitnessPal.');
      const box = await page.locator(card).boundingBox(), size = page.viewportSize();
      assert.ok(Math.abs(box.y + box.height / 2 - size.height / 2) < 3 && Math.abs(box.x + box.width / 2 - size.width / 2) < 3, 'in the middle');
      await start();
      assert.equal(await shown(), 1, 'not closed yet, so it comes back');
      await gotIt();
      await start();
      assert.equal(await shown(), 0);
      await sleepAndWake(10, 21);
      assert.equal(await shown(), 0);
    });

    await t.test('bold on Today and Add; not on other days or inside a category', async () => {
      for (const hash of ['#/day', '#/add']) {
        await nav(page, hash);
        const css = await page.$eval('.plan-note', el => ({ weight: +getComputedStyle(el.querySelector('.plan-main')).fontWeight, pad: parseFloat(getComputedStyle(el).paddingTop), below: el.nextElementSibling.getBoundingClientRect().top - el.getBoundingClientRect().bottom }));
        assert.ok(css.weight >= 700 && css.pad >= 20 && css.below >= 20, `${hash} ${JSON.stringify(css)}`);
      }
      for (const hash of ['#/day/2026-03-09', '#/add?cat=fruit', '#/history']) {
        await nav(page, hash);
        assert.equal(await page.locator('.plan-note').count(), 0, hash);
      }
    });

    await t.test('waking the app the next day shows it once; before 6 AM is still the day before', async () => {
      await sleepAndWake(11, 1);
      assert.equal(await shown(), 0, '1 AM still belongs to March 10');
      await sleepAndWake(11, 7);
      assert.equal(await shown(), 1);
      await sleepAndWake(11, 8);
      assert.equal(await shown(), 1, 'one card, not two');
      await gotIt();
      await sleepAndWake(11, 12);
      assert.equal(await shown(), 0);
    });

    await t.test('it never covers food you are in the middle of logging', async () => {
      await nav(page, '#/add', '.search');
      await page.fill('.search', 'banana');
      await page.locator('.results .tile').first().click();
      await page.waitForSelector(`${sheet} .wheel-col`);
      await sleepAndWake(12, 8);
      assert.equal(await page.locator('dialog').count(), 1);
      assert.equal(await shown(), 0);
      await logFromSheet(page);
      await sleepAndWake(12, 9);
      assert.equal(await shown(), 1, 'it waits for the next time');
    });

    await t.test('"Change my plan" opens the plan, and a change shows everywhere without another card', async () => {
      await page.locator(`${card} button`, { hasText: 'Change my plan' }).click();
      await page.waitForSelector('#your-plan');
      await settle();
      const top = await page.$eval('#your-plan', el => el.getBoundingClientRect().top);
      const bar = await page.$eval('.top', el => el.getBoundingClientRect().bottom);
      assert.ok(top >= bar && top < 200, `plan card is right under the title (${top}, ${bar})`);
      await pick('When I', 'pour a drink');
      await nav(page, '#/day', '.plan-note');
      assert.match(await page.textContent('.plan-note .plan-main'), /^When I pour a drink, /);
      await start();
      assert.equal(await shown(), 0);
    });

    await t.test('a double tap on "Got it" never reaches the food underneath', async () => {
      await nav(page, '#/add', '.search');
      const before = (await entries(page)).length;
      await page.setViewportSize({ width: 390, height: 844 });
      for (const [i, gap] of [0, 80, 200].entries()) {
        await at(16 + i, 9);
        await start();
        const b = await page.locator(`${card} button`, { hasText: 'Got it' }).boundingBox();
        const tap = () => page.touchscreen.tap(b.x + b.width / 4, b.y + b.height / 2);
        await tap();
        await page.waitForTimeout(gap);
        await tap();
        await settle();
        assert.equal(await page.locator('dialog').count(), 0, `nothing opened (${gap} ms)`);
        assert.equal((await entries(page)).length, before, `nothing logged (${gap} ms)`);
        assert.match(page.url(), /#\/add$/);
      }
      await page.waitForTimeout(400);
      await page.locator('.tile').first().tap();
      await page.waitForTimeout(200);
      assert.ok(await page.locator('dialog').count() || !/#\/add$/.test(page.url()) || (await entries(page)).length > before, 'taps work again');
      for (const d of await page.locator('dialog button[aria-label=Close]').all()) await d.click();
    });

    await t.test('if the phone is too full to save, the buttons still work', async () => {
      await at(19, 9);
      await start();
      await page.evaluate(() => { window.realPut = IDBObjectStore.prototype.put; IDBObjectStore.prototype.put = () => { throw new DOMException('full', 'QuotaExceededError'); }; });
      await page.locator(`${card} button`, { hasText: 'Change my plan' }).click();
      await page.waitForSelector('#your-plan');
      await page.evaluate(() => { IDBObjectStore.prototype.put = window.realPut; });
      await settle();
    });

    await t.test('closing it another way counts too: outside tap, Esc, ✕', async () => {
      const ways = [() => page.mouse.click(10, 10), () => page.keyboard.press('Escape'), () => page.locator(`${card} button[aria-label=Close]`).click()];
      for (const [i, close] of ways.entries()) {
        await at(13 + i, 9);
        await start();
        assert.equal(await shown(), 1);
        await close();
        await page.waitForSelector(card, { state: 'detached' });
        await settle();
        await start();
        assert.equal(await shown(), 0);
      }
    });

    await t.test('fits a small phone, large text, and a phone turned sideways', async () => {
      await at(20, 9);
      await start();
      for (const [width, height, rem] of [[390, 844, 16], [390, 660, 16], [320, 568, 21], [844, 390, 16]]) {
        await page.setViewportSize({ width, height });
        await page.addStyleTag({ content: `html { font-size: ${rem}px !important; }` });
        await settle();
        const r = await page.$eval(card, el => { const b = el.getBoundingClientRect(), s = el.querySelector('.sheet-body'); return { in: b.left >= 0 && b.top >= 0 && b.right <= innerWidth && b.bottom <= innerHeight, wide: s.scrollWidth - s.clientWidth }; });
        assert.deepEqual(r, { in: true, wide: 0 }, `${width}x${height}`);
        await page.locator(`${card} button`, { hasText: 'Got it' }).scrollIntoViewIfNeeded();
      }
    });

    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});
