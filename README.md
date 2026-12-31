# Crumbs

**Crumbs** is a small app for logging what you eat *when you eat it*, so you don't have to rebuild the whole day from memory at night before entering it in MyFitnessPal. It runs from your iPhone's Home Screen like an app, works offline, and keeps your food log on your phone.

- **Two taps to log:** about 1,390 foods with icons, in 33 categories (fruit, vegetables, bread, rice and pasta, meat, fish, eggs, dairy, snacks, chocolate and candy, desserts, drinks, alcohol, fast food, dishes from Asia, **the Philippines, the Pacific Islands** (Chamorro, Carolinian, Chuukese, Pohnpeian, Kosraean, Yapese, Palauan, Marshallese, Kiribati, Tuvalu, Tokelau, Niue, Cook Islands, Samoa, Tonga, Tahiti, Hawaiʻi, Fiji and Māori), India, Latin America, the Middle East, Africa and Europe, sauces, and **seasonings, herbs and spices**). Search forgives typos. Anything missing can be typed in or saved as your own food with an icon.
- **Seasonings and extras without extra work:** the portion sheet asks "Anything on it or with it?" and suggests what fits the food (salt, pepper, olive oil and garlic powder for chicken; creamer and sugar for coffee; dressing and croutons for a salad). Tap to add, adjust the amount (a pinch, a tsp, a tbsp), or search all 62 seasonings. Each one is logged as its own entry, tucked under its food. Next time, **Same as last time** adds them in one tap. Forgot one? Tap the food on the Today screen to add, change or remove its extras.
- **An amount wheel:** spin to the amount, in **DEC** (down to hundredths) or **FRAC** (⅛ ¼ ⅓ ⅜ ½ ⅝ ⅔ ¾ ⅞), for foods and their extras.
- **Portions you can picture:** oz, slices, pieces, cups, grams, handfuls, cans and more. Every amount shows a conversion and a picture ("3 oz ≈ 85 g · about your palm (a deck of cards)"), and **Use your hand** sets it for you: fist ≈ 1 cup, palm ≈ 3 oz of meat, thumb ≈ 1 tbsp, thumb tip ≈ 1 tsp. It remembers how much you usually have.
- **Less tapping for what you eat often:** "Usually at lunch" shows what you've had at this meal before. **Your meals** saves a whole meal from the Today screen; one tap logs it again, and you untick anything you skipped. An optional one-tap setting logs your usual amount straight away.
- **Hints while you still remember:** when you open Crumbs after a quiet few hours it asks "3 hours since your chicken breast. Anything since?", with one-tap drink, snack, sweet and fruit links.
- **Evening memory check:** your "regulars" that are missing today (one tap adds the usual amount), prompts for the things people most often forget (drinks, sweets, snacks, sauces, oil and seasonings, bites and tastes), gaps in your day, and cues to picture where you were, plus checking your photos and bank app.
- **MyFitnessPal checklist:** the day is grouped like your diary (Breakfast, Lunch, Dinner, Snacks), ounces show grams, and you tick each item off as you enter it. An optional number on the app icon counts what isn't entered yet.
- **Your plan, where you'll see it:** pick a "when…, then…" plan ("When I finish a meal, I will log it in Crumbs right after"). It pops up the first time you open Crumbs each day, and stays in bold on Today and Add.
- **Reminders that carry hints:** Crumbs writes reminder text from what you usually eat ("Usually: burrito bowl. Oil, butter, sauce, dressing or seasoning on it? A drink with it?"). Add it to Calendar as daily events with alerts, or copy it into the Reminders app. The app shows how.
- **Optional sync to your own private GitHub repository:** one readable JSON file per day (`days/2026-12/2026-12-18.json`). Your other browsers and devices stay in step, you can look back at any week, and you (or Claude) can read the files directly. Off until you set it up in **More → Sync to GitHub**.
- **Check this browser:** **More → Check this browser** tests storage, the offline copy, search and sync in the browser you're using (Safari, Dia, Chrome…) and gives a copyable report.
- **Your data stays on the phone.** It works offline, has backup and restore and a CSV export, and has no account and no tracking. It isn't affiliated with MyFitnessPal.

Why it works this way, with sources and confidence levels: [`docs/CRUMBS-RESEARCH-REPORT.md`](docs/CRUMBS-RESEARCH-REPORT.md).

---

## Put it on your iPhone

Crumbs is published at **https://rotanese-developer.github.io/Crumbs/** by the "Publish app" action whenever `main` changes.

1. Open that address in **Safari**.
2. Tap **Share → Add to Home Screen → Add**. If you see an "Open as Web App" switch, leave it on.
3. Always open Crumbs from that icon: Safari and the icon keep separate copies of your data.

On a Windows PC, open the same address in Edge or Chrome and choose **Install app** in the menu if you want it in a window of its own.

**Moved from Mindloft:** Crumbs used to be at `/Mindloft/crumbs/`. If you added that one to your Home Screen, delete its icon and add the new address.

## Privacy

- No account, no analytics, no trackers, no ads. The app's security policy only lets it talk to its own site and, if you turn on sync, GitHub's API (`api.github.com`).
- What you log is stored in the browser on your device (IndexedDB). Back it up from **More → Back up**.
- Sync is optional and goes only to a repository you own; Crumbs refuses to sync to a public one. The access token stays in that browser (not in backups or exports). Use a fine-grained token limited to that one repository with **Contents: Read and write**. Photos, settings, saved meals and usual portions are not synced.
- Crumbs isn't affiliated with MyFitnessPal and doesn't connect to it; it only helps you enter things there yourself.

---

## For developers

There's no build step and there are no dependencies: plain HTML, CSS and JavaScript modules in `app/`.

```bash
npm start            # serve app/ at http://127.0.0.1:8080/
npm run check        # every script parses as a module
npm test             # unit tests (Node's built-in test runner)
npm run e2e          # browser tests (needs Playwright with Chromium installed)
npm run stamp        # after changing anything in app/: update the offline file list in app/sw.js
npm run test:all     # everything above, in order
```

The GitHub Action runs the syntax check, the unit tests and the offline-list check before publishing `app/`. The browser tests run locally.

- `app/js`: `catalog.js` (the food list), `units.js` (portions), `logic.js` (search, days, memory check, export, backup merge; unit-tested), `sync.js` (GitHub sync: one commit per sync, three-way merge per entry; unit-tested against `tests/helpers/fake-github.mjs`), `db.js`, `ui.js`, `wheel.js` (the DEC / FRAC amount wheel), `main.js` (screens, including the `#/selftest` browser check).
- Tests: `tests/unit/crumbs-*.test.mjs`, `tests/e2e/crumbs.test.mjs`. The browser tests answer GitHub's API with the same fake, so they never contact GitHub.
- `docs/CRUMBS-RESEARCH-REPORT.md`: research behind Crumbs (memory, paper vs app, reminders, habits, portions) with sources and confidence levels.
- Storage names: the database is `crumbs` and the offline cache is `crumbs-<version>`. Other apps share the `rotanese-developer.github.io` origin (and with it the browser's storage), so never rename these to something another app uses, such as anything starting with `mindloft`.

## License

MIT. See [LICENSE](LICENSE).
