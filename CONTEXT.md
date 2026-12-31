# Crumbs: handoff context

For the Claude chat "Food tracking app for iPhone", which builds Crumbs.

This file holds what that chat needs to know, so the owner doesn't have to repeat it. It was written on 17 Dec 2026 by the Mindloft chat.

Every point is labelled:
- **[Verified]**: checked on 17 Dec 2026, in the repositories or by running the tests.
- **[Owner]**: the owner said it in chat.
- **[Assumption]**: not confirmed yet. Confirm it before relying on it.
- **[Recommendation]**: a suggestion, not a decision.

---

## 0. Status: the move is done (17 Dec 2026) **[Verified]**

- **This repository** holds Crumbs 1.1 on `main` (commit `989f92a`), laid out as in section 5A:
  - `app/` is byte-for-byte the old `crumbs/` folder (same offline stamp, `9086c00d68cd`);
  - tests, tools and the "Publish app" workflow are simplified to one app, which publishes `app/`;
  - MIT license with "Copyright (c) 2026 Rotanese-developer" (the owner chose this in chat on 17 Dec 2026);
  - the research report's paths and address are updated.
- **Tests, run here before pushing:** check-syntax 7 files; unit tests 40/40; browser tests 43/43 (served from `/Crumbs/`, as GitHub Pages serves it); `stamp-sw --check` up to date.
  - The old "Crumbs next to Mindloft" browser test was replaced: it now checks that Crumbs clears only its own old `crumbs-` caches and leaves other apps' caches (such as `mindloft-…`) and the `mindloft` database alone. Breaking that rule in `sw.js` on purpose made the test fail.
- **Mindloft:** the Crumbs files were removed in commit `b9dd78b` on `main` (section 5B), in the same session, at the owner's choice ("do both now"). Mindloft's own `app/` is unchanged. Its suite: 62/62 unit, 95/95 browser tests, offline stamp `212c6652cc4a` (unchanged).
  - Kept on purpose: the comment in Mindloft's `app/sw.js` that mentions Crumbs. Editing it would show every installed Mindloft an "update" for nothing.
- **Pages is not on yet.** The first "Publish app" run passed its checks and failed at "configure-pages" with "Get Pages site failed" because Pages isn't enabled for this repository. The owner turns it on (section 5A, step 6) and re-runs the workflow.
- **Still unchecked:** the new address once it's live, its exact capitalisation, and a real iPhone.
- The old address, `/Mindloft/crumbs/`, now returns 404 (checked after Mindloft's publish run succeeded). Live Mindloft still opens without errors and kept its version. Nothing is lost: no food was logged.

### Update, 18 Dec 2026: version 1.2 **[Verified unless marked]**

- **Pages is on.** The owner turned it on and ran the workflow; https://rotanese-developer.github.io/Crumbs/ is live (capital C; `/crumbs/` is 404).
- **The owner's choices (in chat):** keep this repository public (a free account can't publish Pages from a private one); keep the food log in a SEPARATE private repository; sync it automatically; add a self-test page for other browsers such as Dia.
- **Sync** (`app/js/sync.js`): one readable JSON file per day, `days/YYYY-MM/YYYY-MM-DD.json`, plus `crumbs-data.json` and a `README.md`, in a private repo the owner creates. Set up in More → Sync to GitHub with a fine-grained token (Contents: Read and write, that repo only). The token stays in the browser's IndexedDB (key `sync`), never in backups. Public repos are refused. CSP now allows `https://api.github.com`.
  - To read the owner's log later: attach that repo to the session and read `days/…`. **[Assumption: the repo will be called `crumbs-data`; check.]**
- **Self-test:** `#/selftest` (More → Check this browser).
- **Tests:** unit 50/50 (10 new for sync, against `tests/helpers/fake-github.mjs`), browser 51/51 (8 new steps).
- **Not tested:** Dia or Safari on a real iPhone (only Chromium is available in the cloud session); sync against the real GitHub API (tests use the fake).

### Update, 18 Dec 2026: version 1.3 **[Verified unless marked]**

- **New categories:** Filipino (119 foods) and Pacific Islands (148 foods), from two food lists the owner pasted in chat **[Owner]**. Catalog: 1,387 foods in 33 categories.
- **Shown in two places:** a fifth, optional field on a catalog line lists other categories that also show the food. Existing foods keep their ids (Lumpia stays `asian.lumpia`, Coconut water stays `drinks.coconut-water`) but also show under Filipino or Pacific Islands. Regional drinks live in Drinks or Alcohol (Kava, Lambanog, Tuba) so the memory check still counts them.
- **Local names** are search aliases (sakau → Kava, kå'du fanihi → Fruit bat soup, polvoron → Pulburon, buko juice → Coconut water).
- **Names only, no meanings** for items the owner's lists marked preliminary or that could not be checked (for example Jāibo, Namonamo, Ukaeb, Billum, Puleleti): their aliases only name the island group. Okolehao and a "laulau drink" were left out, because the lists marked them unverified. **[Assumption: the owner may want to correct these.]**
- **Tests:** unit 51/51, browser 52/52, run twice.

### Update, 31 Dec 2026: version 1.4 **[Verified unless marked]**

- **Amount wheel** (`app/js/wheel.js`), for foods and extras: DEC (hundredths) and FRAC (eighths and thirds). The owner asked for the wheel as the only way to set an amount **[Owner]**, so typing, − / + and the quick amounts are gone. Grams and ml get one column per digit. A stored amount only changes when someone moves the wheel; one that isn't a fraction (2.4) opens in DEC.
- **Extras on logged food:** opening a food from Today shows its extras and can add, change or remove them (`saveExtras` in `main.js`). An extra opened by itself links to its food.
- **Text that was cut off:** long names and notes wrap everywhere. The Day box ran off the screen on the owner's iPhone (seen in a screenshot).
- **Search:** typo guesses only appear when nothing really matches ("cool" found Cook Islands foods). The extras search puts sauces, seasonings, fats and dairy first.
- **Double tap** on Log it or Save used to log twice; fixed.
- **Suggested extras** now cover drinks, alcohol, Filipino and Pacific foods. Sweets, nuts, dairy, sauces, seasonings, fats and supplements show only "More…" unless a rule fits.
- **Today shows every entry**, even an extra whose food is itself an extra. Removing an extra offers Undo. Editing an old entry no longer changes "Same as last time".
- **Tests run:** 52 unit tests and 60 browser steps pass in Chromium at iPhone size. A one-off sweep logged all 1,387 foods with the wheel and an extra, then reopened each from Today and added another. An independent review found 8 main issues, all addressed.
- **Not tested:** a real iPhone or Safari. The Day box fix and how the wheel feels need the owner's check.

### Update, 31 Dec 2026: version 1.5 **[Verified unless marked]**

- **Your plan, once a day** (`remindPlan` in `main.js`): a card in the middle with the plan in bold, "Got it" and "Change my plan". It shows the first time Crumbs is opened or woken each day (the day starts at the hour in Settings), counts as seen once closed (`meta.planSeenDay`), and waits if another sheet is open. The owner chose to keep the menus, with no typing **[Owner]**.
- **In bold on Today and Add** (`planNote`), with space around it. Nothing shows until both parts of the plan are chosen.
- **Restoring a backup brings the plan back** (it was saved but never restored). A plan already on the device wins.
- **An independent review found two serious problems, both fixed:** food syncing in behind an open sheet now shows when the sheet closes (an old amount on screen could be saved over the new one), and a double tap on the card can't log the food underneath (`ignoreTaps`).
- **Tests run:** 53 unit tests and 72 browser steps pass in Chromium at iPhone size.
- **Not tested:** a real iPhone.

---

## 1. The task

Move the Crumbs food log out of the Mindloft repository and into this repository, so it works on its own. Then remove every Crumbs file from Mindloft. **[Owner]**

- **Who does it:** this chat, the one that built Crumbs. The Mindloft chat only wrote this file. **[Owner]**
- **Name:** keep "Crumbs". The repository is `Rotanese-developer/Crumbs`. It is **public** and holds only `README.md` and this file. **[Owner] [Verified]**
- **Remove from Mindloft:** only the Crumbs files, listed in section 5. Mindloft's own app and files must stay exactly as they are. **[Owner, confirmed in chat]**
- **No food data has been logged yet**, so nothing on the phone needs moving. **[Owner]**
- **No pull request.** Push straight to this repository's default branch, `main`. **[Owner]**

## 2. About the owner (stable preferences)

- **Name:** the owner goes by **Rotanese-developer** on GitHub. That is a pen name. Never write their real name or email into files, commits or the license.
- **License:** use the pen name in the license too. The MIT license with "Copyright (c) 2026 Rotanese-developer", like Mindloft. **[Owner: confirmed in chat on 17 Dec 2026]**
- **Use:** personal use, on an iPhone (Home Screen web app) and a Windows PC. No App Store.
- **Privacy rules:** no analytics, no trackers, no ads, and no third-party calls unless the owner authorizes them. Data stays on the device.
- **Secrets:** never put API keys or tokens in code, docs or logs. If the owner pastes one in chat, tell them to replace it.
- **Ask first** before anything destructive or outward-facing: force pushes, deleting files on GitHub, or anything that costs money.
- **Tests:** never claim a test passed unless you ran it. Report what you couldn't check.
- **Copyright:** copy ideas only, never other apps' code, text, icons or images. Do not copy anything from MyFitnessPal, which Crumbs mentions only by name. The owner asked for this to be done carefully, so flag anything uncertain.
- **The owner's prompts:** they often paste a long "high-precision" prompt. They like plain language, and 3–5 clarifying questions before big tasks when they ask for them.
- **Commits:** author them as `Claude <noreply@anthropic.com>`. Use the trailers the session gives you. Don't put model names in files.

## 3. What Crumbs is now **[Verified]**

- **Where it lived:** in the Mindloft repo, `Rotanese-developer/Mindloft`, in the folder `crumbs/`. **Now:** `app/` in this repository (see section 0).
- **Where it was published:** https://rotanese-developer.github.io/Mindloft/crumbs/, by Mindloft's "Publish app" workflow. **Now:** this repository's own "Publish app" workflow, at https://rotanese-developer.github.io/Crumbs/ once Pages is on.
- **Its tests pass**, run in the Mindloft repo on 17 Dec 2026:
  - unit tests (`tests/unit/crumbs-*.test.mjs`): 40/40 pass;
  - browser tests (`tests/e2e/crumbs.test.mjs`): 43/43 pass.
- **What the app is:** a no-build, no-dependency web app (PWA) in plain HTML, CSS and JS modules. Full feature list: section "Also in this repository: Crumbs" of Mindloft's `README.md`. In short:
  - two-tap logging from about 1,090 foods in 31 categories, plus 62 seasonings (since 1.3: about 1,390 foods in 33 categories);
  - portions with conversions and hand sizes;
  - saved meals;
  - "anything since?" hints;
  - an evening memory check;
  - a MyFitnessPal checklist;
  - reminder text for Calendar or Reminders;
  - backup, restore and CSV export.
- **App files:**
  - `crumbs/index.html`, `manifest.webmanifest` (relative `start_url "./#/add"`, `scope "./"`), `sw.js`, `css/app.css`;
  - `icons/` (svg, 32, 180, 192, 512, maskable 512);
  - `js/`: `catalog.js` (foods), `units.js` (portions), `logic.js` (search, days, memory check, export, backup merge), `db.js`, `ui.js`, `main.js` (screens).
- **Research:** `docs/CRUMBS-RESEARCH-REPORT.md`. It refers to "`crumbs/` of this repository", so update that wording after the move.
- **Storage names:** the database is `crumbs`; the offline cache is `crumbs-<VERSION>`. The service worker deletes only caches starting with `crumbs-`.

## 4. The browser storage fact that matters **[Verified]**

Both apps are on the same origin, `rotanese-developer.github.io`, before and after the move. So they share IndexedDB and the cache store.

This is safe today because their names never clash:
- the databases are `crumbs` and `mindloft`;
- Crumbs only deletes caches starting with `crumbs-`, and Mindloft only those starting with `mindloft-`.

**Keep it that way:** never rename the Crumbs database or the cache prefix to anything starting with `mindloft`.

**On the iPhone:**
- A Home Screen web app keeps its data separate from Safari, so always open it from its icon.
- The new address means a new Home Screen icon. The owner should delete the old Crumbs icon and add the new one. With no data logged, that loses nothing.

## 5. The move, step by step

Do it in this order, so Crumbs is never offline.

### A. Build this repository

1. **Get a current copy of Mindloft.** Mindloft's history was **rewritten on 17 Dec 2026** to one commit, `f80699c`, to remove personal details.
   - Branch `claude/sharp-cray-tw9g51` was moved to that same commit.
   - Clone or reset fresh. Never push or merge the old commits back: `e5d5368`, `c75633c`, or anything older.
2. **Suggested layout [Recommendation]:**

   ```
   app/        ← everything from Mindloft's crumbs/
   docs/CRUMBS-RESEARCH-REPORT.md
   tests/unit/crumbs-*.test.mjs   (fix import paths: ../../crumbs/js → ../../app/js)
   tests/e2e/crumbs.test.mjs
   tests/helpers/serve.mjs, browser.mjs   (single app at the base, no crumbs/ sub-path)
   tools/check-syntax.mjs, tools/stamp-sw.mjs   (APPS = ['app'])
   .github/workflows/pages.yml   (check job + deploy app/ only)
   package.json, LICENSE, .gitignore, README.md, CONTEXT.md
   ```

   - The helpers, tools and workflow are copies of Mindloft's, written for two apps. Simplify them to one app.
   - Mindloft's workflow uses: `actions/checkout@v4`, `setup-node@v4` (node 22), `configure-pages@v5`, `upload-pages-artifact@v3`, `deploy-pages@v4`.
   - Its check job runs `check-syntax`, the unit tests and `stamp-sw --check`.
3. **README:** take the Crumbs section of Mindloft's README and update the install address.
4. **Run, and report real results:**
   - `node tools/stamp-sw.mjs`;
   - check-syntax, the unit tests, the e2e tests (`--test-concurrency=1`), and `stamp-sw --check`.
   - Also open the app served from a sub-folder (`/Crumbs/`), the way GitHub Pages serves it.
   - Playwright and Chromium are pre-installed in the cloud session.
5. **Push to `main`.**
6. **Turn on Pages (the owner does this).** The Pages API is blocked from the cloud session, so tell the owner to:
   1. open **Settings → Pages → Source: GitHub Actions**;
   2. then **Actions → Publish → Run workflow**.

   The expected address is `https://rotanese-developer.github.io/Crumbs/`. **[Assumption: check the exact capitalisation once it's live]** `rotanese-developer.github.io` is reachable from the cloud session, so you can check it with curl.

### B. Then clean Mindloft

Only after Crumbs is live at its new address.

Remove from `Rotanese-developer/Mindloft`:
- `crumbs/` (the whole folder);
- `tests/unit/crumbs-catalog.test.mjs`, `crumbs-logic.test.mjs`, `crumbs-units.test.mjs`, and `tests/e2e/crumbs.test.mjs`;
- `docs/CRUMBS-RESEARCH-REPORT.md`;
- in `README.md`: the "Also in this repository: Crumbs" section, and the Crumbs mentions in the developer section (`npm start`, `npm run stamp`, the `crumbs/js` and report lines);
- in `.github/workflows/pages.yml`: the two Crumbs comment lines and the `crumbs` copy lines;
- in `tools/check-syntax.mjs` and `tools/stamp-sw.mjs`: `crumbs` from the app list;
- in `tests/helpers/serve.mjs` and `browser.mjs`: the `crumbs` route and the `app: 'crumbs'` option.

Keep:
- **`app/sw.js`'s navigation check** (it ignores pages outside Mindloft's own page). It's harmless, and removing it would force a needless Mindloft update. **[Recommendation]**
- **`_site/` in `.gitignore`.** The workflow still builds `_site`.

Then:
- run Mindloft's full suite, `npm run test:all`, and report the numbers;
- check that `git grep -i crumbs` finds nothing unexpected;
- this is a normal commit to `main`. No force push is needed.

## 6. Open items and limits

- **The Mindloft chat has an open issue of its own:** the owner's iPhone doesn't show data synced from Windows. That chat is waiting for the owner's answers. Leave Mindloft's sync code alone.
- **Not yet tested:**
  - a real iPhone;
  - the new Pages address;
  - ~~the license choice (see section 2)~~: confirmed, MIT.
- **Access:** the cloud session can push to `Rotanese-developer/Crumbs` and `Rotanese-developer/Mindloft`. Many other web hosts are blocked by its network rules.
