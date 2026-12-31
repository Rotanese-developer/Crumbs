// Crumbs: log what you eat in two taps, then do a quick memory check and copy it into MyFitnessPal.
// Screens (hash routes):
//   #/add[?day&meal&cat&from=review]   pick a food (your usual ones, categories, search)
//   #/day[/YYYY-MM-DD]                 one day, by meal, with "entered in MyFitnessPal" checkboxes
//   #/review/YYYY-MM-DD[?step=2]       end-of-day memory check, then the MyFitnessPal checklist
//   #/history                          past days
//   #/more, #/foods                    reminders, habits, your foods, settings, sync, backup
//   #/selftest                         checks that this browser can run Crumbs (for Dia, Chrome, …)

import * as DB from './db.js';
import { FOODS, CATEGORIES, CATEGORY_BY_ID, EMOJI_PALETTE, slugify } from './catalog.js';
import { ALL_UNITS, formatAmount, formatQty, unitLabel, portionHint, altAmount, handOptions } from './units.js';
import { amountWheel } from './wheel.js';
import * as L from './logic.js';
import * as Sync from './sync.js';
import { h, fill, icon, openSheet, closeAllSheets, anySheetOpen, confirmBox, toast, copyText, saveFile, pickFile, downscalePhoto, growField, once, ignoreTaps } from './ui.js';

const APP_VERSION = '1.5.0';

const state = {
  settings: { ...L.DEFAULT_SETTINGS },
  usage: {},          // foodId → { count, last, qty, unit }
  days: {},           // day → { reviewedAt }
  plan: { when: '', then: '', evening: '' },
  meta: {},           // { introSeen, lastBackupAt, persisted, planSeenDay }
  custom: [],         // your own foods
  foods: [],          // custom + built-in
  byId: new Map(),
  meals: [],          // saved meals: foods you log together
  lastLogged: null,   // { entry, at } for the "anything with it?" prompt
  addQuery: '',
  nudgeHiddenFor: '', // the entry id whose "anything since?" nudge was dismissed
};

const view = () => document.getElementById('view');
const today = () => L.dayKey(new Date(), state.settings.dayStartHour);
const nowTime = () => L.hhmm(new Date());

// ---------------------------------------------------------------- startup

async function boot() {
  try {
    await DB.open();
    const [settings, usage, days, plan, meta, custom, meals] = await Promise.all([
      DB.getKV('settings'), DB.getKV('usage', {}), DB.getKV('days', {}), DB.getKV('plan'), DB.getKV('meta', {}), DB.customFoods(), DB.getKV('meals', []),
    ]);
    state.settings = { ...L.DEFAULT_SETTINGS, ...(settings || {}) };
    state.usage = usage || {};
    state.days = days || {};
    state.plan = { ...state.plan, ...(plan || {}) };
    state.meta = meta || {};
    state.meals = (meals || []).map(L.cleanMeal).filter(Boolean);
    setCustomFoods(custom);
    await loadSync();
  } catch (e) {
    view().replaceChildren(h('div', { class: 'page' }, h('div', { class: 'card error' },
      h('h2', null, 'Crumbs can’t open its storage'),
      h('p', null, String(e && e.message || e)),
      h('p', null, 'Private Browsing, or a full iPhone, can block it. Try opening Crumbs from its Home Screen icon.'))));
    return;
  }
  renderTabbar();
  window.addEventListener('hashchange', () => { closeAllSheets(); render(); });
  if (!location.hash || location.hash === '#' || location.hash === '#/') history.replaceState(null, '', '#/add');
  await render();
  registerServiceWorker();
  updateBadge();
  DB.onEntriesChanged(() => scheduleSync());
  window.addEventListener('online', () => scheduleSync(1000));
  if (sync.cfg) scheduleSync(1500);
  remindPlan();
}

function setCustomFoods(list) {
  state.custom = list.map(f => ({ ...f, custom: true, aliases: f.aliases || [] }))
    .sort((a, b) => a.name.localeCompare(b.name));
  state.foods = [...state.custom, ...FOODS];
  state.byId = new Map(state.foods.map(f => [f.id, f]));
}

async function saveMeta(patch) {
  state.meta = { ...state.meta, ...patch };
  await DB.setKV('meta', state.meta);
}

// ---------------------------------------------------------------- routing

function parseHash() {
  const raw = location.hash.replace(/^#/, '') || '/add';
  const [path, qs = ''] = raw.split('?');
  const parts = path.split('/').filter(Boolean).map(decodeURIComponent);
  return { parts, query: new URLSearchParams(qs) };
}

function go(hash, { replace = false } = {}) {
  if (replace) { history.replaceState(null, '', hash); render(); }
  else if (location.hash === hash) render();
  else location.hash = hash;
}

let renderSeq = 0;

/** Draws the current screen. keepScroll: re-draw after a change without jumping to the top. */
async function render({ keepScroll = false } = {}) {
  const seq = ++renderSeq;
  const y = window.scrollY;
  const { parts, query } = parseHash();
  const [name, arg] = parts;
  let el, tab = name;
  if (name !== 'add') state.addQuery = ''; // leaving the Add screen starts the next search fresh
  try {
    if (name === 'add') el = await addView(query);
    else if (name === 'day') { el = await dayView(L.isDay(arg) ? arg : today()); tab = 'day'; }
    else if (name === 'review' && L.isDay(arg)) { el = await reviewView(arg, query.get('step') === '2'); tab = 'day'; }
    else if (name === 'history') el = await historyView();
    else if (name === 'more') el = await moreView();
    else if (name === 'foods') { el = await foodsView(); tab = 'more'; }
    else if (name === 'selftest') { el = await selfTestView(); tab = 'more'; }
    else { history.replaceState(null, '', '#/add'); return render(); }
  } catch (e) {
    console.error(e);
    el = h('div', { class: 'page' }, h('div', { class: 'card error' }, h('h2', null, 'Something went wrong'), h('p', null, String(e && e.message || e))));
  }
  if (seq !== renderSeq) return;
  view().replaceChildren(el);
  view().dataset.route = location.hash; // lets tests wait for a screen to finish drawing
  markTab(tab);
  window.scrollTo(0, keepScroll ? y : 0);
  if (!keepScroll && query.get('show') === 'plan') document.getElementById('your-plan')?.scrollIntoView();
}

const refresh = () => render({ keepScroll: true });

// ---------------------------------------------------------------- tab bar

const TABS = [
  { id: 'add', label: 'Add', icon: 'add', hash: '#/add' },
  { id: 'day', label: 'Today', icon: 'today', hash: '#/day' },
  { id: 'history', label: 'History', icon: 'history', hash: '#/history' },
  { id: 'more', label: 'More', icon: 'more', hash: '#/more' },
];

function renderTabbar() {
  const bar = document.getElementById('tabbar');
  bar.setAttribute('aria-label', 'Main');
  bar.replaceChildren(...TABS.map(t => h('a', { class: 'tab', href: t.hash, dataset: { tab: t.id } }, icon(t.icon, 24), h('span', null, t.label))));
}

function markTab(id) {
  for (const a of document.querySelectorAll('#tabbar .tab')) {
    const on = a.dataset.tab === id;
    a.classList.toggle('on', on);
    if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  }
}

// ---------------------------------------------------------------- shared bits

function header(title, { back = null, right = null, sub = null } = {}) {
  return h('header', { class: 'top' },
    back ? h('button', { class: 'icon-btn', type: 'button', 'aria-label': back.label || 'Back', onclick: back.run }, icon('back')) : h('span', { class: 'top-spacer' }),
    h('div', { class: 'top-title' }, h('h1', null, title), sub ? h('div', { class: 'top-sub' }, sub) : null),
    right || h('span', { class: 'top-spacer' }));
}

function foodTile(food, onPick, usual = null) {
  const u = usual || state.usage[food.id];
  return h('button', { class: 'tile', type: 'button', onclick: () => onPick(food) },
    h('span', { class: 'tile-emoji', 'aria-hidden': 'true' }, food.emoji),
    h('span', { class: 'tile-name' }, food.name),
    u && u.unit ? h('span', { class: 'tile-sub' }, formatAmount(u.qty, u.unit)) : null);
}

function entryEmoji(e) { return e.emoji || state.byId.get(e.foodId)?.emoji || '🍽️'; }

/** Asks the browser to keep Crumbs' data (Safari tends to allow it for Home Screen apps). */
async function requestPersist() {
  try {
    if (!navigator.storage || !navigator.storage.persist) return false;
    if (await navigator.storage.persisted()) return true;
    return await navigator.storage.persist();
  } catch { return false; }
}

function isStandalone() {
  return window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
}

// ---------------------------------------------------------------- logging

/** Builds and saves one entry and remembers the portion. */
async function saveEntry({ food, name, emoji, qty, unit, meal, day, time, note = '', photo = null, addonOf = null }) {
  const now = new Date().toISOString();
  const entry = {
    id: L.newId('e'), day, time, meal,
    foodId: food && !food.adhoc ? food.id : null,
    name: name || food.name, emoji: emoji || food?.emoji || '🍽️',
    qty, unit, note, photoId: null, addonOf, done: false, createdAt: now, updatedAt: now,
  };
  if (photo) {
    entry.photoId = L.newId('p');
    await DB.putPhoto({ id: entry.photoId, data: photo });
  }
  await DB.putEntry(entry);
  if (entry.foodId) state.usage = L.bumpUsage(state.usage, entry.foodId, { qty, unit });
  return entry;
}

/**
 * Logs a food plus its add-ons (salt, oil, sauce… each its own entry, at the same meal and
 * time), remembers them for "Same as last time", and offers Change / Undo.
 */
async function logEntry({ food, name, emoji, qty, unit, meal, day, time, note = '', photo = null, addons = [], remember = false, quiet = false }) {
  const entry = await saveEntry({ food, name, emoji, qty, unit, meal, day, time, note, photo });
  const extras = [];
  for (const a of addons) {
    extras.push(await saveEntry({ food: a.food, qty: a.qty, unit: a.unit, meal, day, time, note: `with ${entry.name.toLowerCase()}`, addonOf: entry.id }));
  }
  // The portion sheet records the add-ons for "Same as last time"; logging without any
  // (or a repeat or one-tap log) keeps the last set rather than forgetting it.
  if (remember && entry.foodId && addons.length) state.usage = L.rememberAddons(state.usage, entry.foodId, addons.map(a => ({ id: a.food.id, qty: a.qty, unit: a.unit })));
  await DB.setKV('usage', state.usage);
  state.lastLogged = { entry, at: Date.now() };
  if (!state.meta.persistAsked) { saveMeta({ persistAsked: true }); requestPersist(); }
  if (!quiet) {
    const where = day === today() ? L.MEAL_BY_ID[meal].name : `${L.dayLabel(day, today())}, ${L.MEAL_BY_ID[meal].name}`;
    const plus = extras.length ? ` + ${extras.map(x => x.name.toLowerCase()).join(', ')}` : '';
    toast(`Logged ${formatAmount(qty, unit)} ${entry.name}${plus} · ${where}`, {
      actions: [
        { label: 'Change', run: () => editEntry(entry.id) },
        { label: 'Undo', run: async () => {
          for (const x of [entry, ...extras]) await DB.deleteEntry(x.id);
          if (state.lastLogged?.entry.id === entry.id) state.lastLogged = null;
          toast('Removed'); refresh();
        } },
      ],
    });
  }
  updateBadge();
  return { entry, extras };
}

/** Tapping a food: log at once (one-tap setting + a remembered portion) or open the portion sheet. */
async function pickFood(food, ctx) {
  const u = state.usage[food.id];
  const day = ctx.day || today();
  if (state.settings.instantLog && u && u.unit && !ctx.from && !food.adhoc) {
    // Work out the meal first so the time matches it (on another day, use that meal's usual time).
    const meal = ctx.meal || L.mealForTime(new Date(), state.settings);
    const time = day === today() ? nowTime() : L.MEAL_BY_ID[meal].defaultTime;
    const addons = (u.addons || []).map(a => ({ food: state.byId.get(a.id), qty: a.qty, unit: a.unit })).filter(a => a.food);
    await logEntry({ food, qty: u.qty, unit: u.unit, meal, day, time, addons });
    afterLog(ctx);
    return;
  }
  const saved = await logSheet({ food, ctx });
  if (saved) afterLog(ctx);
}

function afterLog(ctx) {
  state.addQuery = '';
  if (ctx.from === 'review') toast('Added. Tap “Back to memory check” when you’re done.');
  refresh();
}

/**
 * The portion sheet: amount (with hand and gram hints), add-ons, meal, time, note, photo.
 * Editing a logged entry also takes its extras (salt, sauce… logged with it), or, when the
 * entry is itself an extra, the food it went on. Resolves true when saved.
 */
function logSheet({ food, ctx = {}, entry = null, extras = [], parent = null }) {
  const editing = !!entry;
  const u = state.usage[food.id];
  const units = [...new Set([...(food.units || ['serving']), ...(entry && !(food.units || []).includes(entry.unit) ? [entry.unit] : [])])];
  const t = today();
  const s = {
    qty: entry ? entry.qty : (u?.qty || 1),
    unit: entry ? entry.unit : (u?.unit && (units.includes(u.unit) || ALL_UNITS.includes(u.unit)) ? u.unit : units[0]),
    day: entry ? entry.day : (ctx.day || t),
    meal: entry ? entry.meal : (ctx.meal || L.mealForTime(new Date(), state.settings)),
    time: '', note: entry ? entry.note : '',
    photo: null, photoChanged: false,
    name: entry ? entry.name : food.name,
    addons: new Map(), // food id → { food, qty, unit, entry? } (entry: already logged)
  };
  for (const x of extras) {
    // Two of the same extra, or one whose food is gone, get a key of their own.
    const known = state.byId.get(x.foodId);
    const f = known && !s.addons.has(known.id) ? known : { id: `entry:${x.id}`, adhoc: true, name: x.name, emoji: entryEmoji(x), units: known?.units || [x.unit, 'serving', 'piece', 'cup', 'oz', 'g'] };
    s.addons.set(f.id, { food: f, qty: x.qty, unit: x.unit, entry: x });
  }
  const logged = new Map([...s.addons].map(([id, a]) => [id, { ...a }]));
  s.time = entry ? entry.time : (s.day === t ? nowTime() : L.MEAL_BY_ID[s.meal].defaultTime);
  if (s.unit && !units.includes(s.unit)) units.push(s.unit);
  const lastAddons = (u?.addons || []).filter(a => state.byId.has(a.id));
  const suggestions = L.addonSuggestions(food, state.byId, state.usage, 8);

  return openSheet(editing ? 'Edit entry' : 'How much?', (close) => {
    const qtyOut = h('span', { class: 'qty-out' });
    const unitWord = h('span', { class: 'qty-unit' });
    const hint = h('p', { class: 'portion-hint', 'aria-live': 'polite' });
    const unitChips = h('div', { class: 'chips', role: 'group', 'aria-label': 'Unit' });
    const moreUnits = h('div', { class: 'chips more-units', role: 'group', 'aria-label': 'More units', hidden: true });
    const hands = handOptions(units, food.cat);
    const handBox = h('div', { class: 'hand-box', hidden: true });
    const mealChips = h('div', { class: 'seg', role: 'group', 'aria-label': 'Meal' });
    const photoBox = h('div', { class: 'photo-box' });
    const err = h('p', { class: 'form-error', role: 'alert' });
    const submit = h('button', { type: 'submit', class: 'btn primary big' }, editing ? 'Save' : 'Log it');

    const showQty = () => {
      qtyOut.textContent = formatQty(s.qty);
      unitWord.textContent = unitLabel(s.unit, s.qty || 2);
      hint.textContent = portionHint(s.qty, s.unit, food.cat);
    };
    const wheelOptions = { mode: state.meta.amountMode || 'frac', onMode: (m) => { wheelOptions.mode = m; saveMeta({ amountMode: m }); } };
    const wheel = amountWheel({ ...wheelOptions, readout: h('div', { class: 'qty-box' }, qtyOut, unitWord), qty: s.qty, unit: s.unit, onChange: (q) => { s.qty = q; err.textContent = ''; showQty(); } });
    const setUnit = (un, qty = null) => {
      const was = s.unit;
      s.unit = un;
      if (!units.includes(un)) units.push(un);
      // Switching between counts and weights: reset to a sensible starting amount.
      if (qty != null) s.qty = qty;
      else if ((/^(g|ml)$/.test(un)) !== (/^(g|ml)$/.test(was))) s.qty = /^(g|ml)$/.test(un) ? 100 : 1;
      drawUnits(); wheel.set(s.qty, un); showQty();
      moreUnits.hidden = true;
    };
    const drawUnits = () => {
      const mk = (un) => h('button', { type: 'button', class: 'chip', 'aria-pressed': String(un === s.unit), onclick: () => setUnit(un) }, un);
      fill(unitChips, units.map(mk),
        h('button', { type: 'button', class: 'chip ghost', 'aria-expanded': String(!moreUnits.hidden), onclick: (e) => { moreUnits.hidden = !moreUnits.hidden; e.currentTarget.setAttribute('aria-expanded', String(!moreUnits.hidden)); } }, 'More units…'),
        hands.length ? h('button', { type: 'button', class: 'chip ghost', 'aria-expanded': String(!handBox.hidden), onclick: (e) => { handBox.hidden = !handBox.hidden; e.currentTarget.setAttribute('aria-expanded', String(!handBox.hidden)); } }, '✋ Use your hand') : null);
      moreUnits.replaceChildren(...ALL_UNITS.filter(x => !units.includes(x)).map(mk));
    };
    fill(handBox,
      h('p', { class: 'muted small' }, 'No measuring cups? Compare it with your hand. Tap one, then spin the wheel for more. Hands differ, so it’s an estimate.'),
      h('div', { class: 'hand-grid' }, hands.map(g => h('button', { type: 'button', class: 'hand-btn', onclick: () => { setUnit(g.unit, g.qty); handBox.hidden = true; } },
        h('span', { class: 'hand-emoji', 'aria-hidden': 'true' }, g.emoji),
        h('span', null, h('strong', null, `${g.name} ≈ ${formatAmount(g.qty, g.unit)}`), h('br'), h('span', { class: 'muted' }, g.tip))))));

    // ---- add-ons: seasonings, sauces, butter and oil, milk in coffee…
    const addonChips = h('div', { class: 'chips', role: 'group', 'aria-label': 'Add-ons' });
    const addonRows = h('ul', { class: 'addon-rows' });
    const addonSearch = h('input', { class: 'field', type: 'search', placeholder: 'Search seasonings, sauces, cheese…', 'aria-label': 'Search add-ons', autocomplete: 'off', autocorrect: 'off', autocapitalize: 'none', spellcheck: false, enterkeyhint: 'done' });
    const addonResults = h('div', { class: 'chips addon-results' });
    const addonMore = h('div', { class: 'addon-more', hidden: true }, addonSearch, addonResults);
    const toggleAddon = (f) => {
      if (s.addons.has(f.id)) s.addons.delete(f.id);
      // Taking an already logged extra off and putting it back keeps its entry.
      else s.addons.set(f.id, logged.has(f.id) ? { ...logged.get(f.id) } : { food: f, ...L.addonPortion(f, food.id, state.usage) });
      drawAddons();
    };
    const addonChip = (f) => h('button', { type: 'button', class: 'chip', 'aria-pressed': String(s.addons.has(f.id)), onclick: () => toggleAddon(f) },
      h('span', { 'aria-hidden': 'true' }, f.emoji + ' '), f.name);
    const drawAddonResults = () => {
      const q = addonSearch.value.trim();
      const list = q ? L.searchFoods(q, state.foods, state.usage, 24, { prefer: L.EXTRA_CATS }).filter(f => f.id !== food.id)
        : state.foods.filter(f => f.cat === 'seasonings');
      addonResults.replaceChildren(...list.map(addonChip));
    };
    addonSearch.addEventListener('input', drawAddonResults);
    addonSearch.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); addonSearch.blur(); } });
    const sameAsLast = () => {
      // On a logged entry this only adds what's missing: it never drops or changes a logged extra.
      const last = lastAddons.map(a => [a.id, { food: state.byId.get(a.id), qty: a.qty, unit: a.unit }]);
      s.addons = new Map(editing ? [...last.map(([id, a]) => [id, logged.has(id) ? { ...logged.get(id) } : a]), ...s.addons] : last);
      drawAddons();
    };
    let openAddon = null, openWheel = null; // the extra whose wheel is open
    const drawAddons = () => {
      const shown = [...new Map([...suggestions, ...[...logged.values(), ...s.addons.values()].map(a => a.food)].map(f => [f.id, f])).values()];
      const isSame = lastAddons.length && (editing || lastAddons.length === s.addons.size) && lastAddons.every(a => s.addons.has(a.id));
      fill(addonChips,
        lastAddons.length ? h('button', { type: 'button', class: 'chip accent', 'aria-pressed': String(!!isSame), onclick: sameAsLast }, '↺ Same as last time') : null,
        shown.map(addonChip),
        h('button', { type: 'button', class: 'chip ghost', 'aria-expanded': String(!addonMore.hidden), onclick: (e) => {
          addonMore.hidden = !addonMore.hidden;
          e.currentTarget.setAttribute('aria-expanded', String(!addonMore.hidden));
          if (!addonMore.hidden) { drawAddonResults(); addonSearch.focus(); }
        } }, 'More…'));
      if (!addonMore.hidden) drawAddonResults();
      openWheel = null;
      addonRows.replaceChildren(...[...s.addons.values()].map(a => {
        const amount = h('button', { type: 'button', class: 'addon-amt', 'aria-expanded': String(openAddon === a.food.id), onclick: () => { openAddon = openAddon === a.food.id ? null : a.food.id; drawAddons(); if (openAddon) openWheel.el.scrollIntoView({ block: 'center' }); } });
        const showAmount = () => { amount.textContent = formatQty(a.qty); amount.setAttribute('aria-label', `${a.food.name} amount: ${formatQty(a.qty)}`); };
        showAmount();
        const spin = openAddon === a.food.id ? amountWheel({ ...wheelOptions, qty: a.qty, unit: a.unit, label: `${a.food.name} amount`, onChange: (q) => { a.qty = q; err.textContent = ''; showAmount(); } }) : null;
        if (spin) openWheel = spin;
        const unitSel = h('select', { class: 'addon-unit', 'aria-label': `${a.food.name} portion`, onchange: (e) => { a.unit = e.target.value; spin?.set(a.qty, a.unit); } },
          [...new Set([...(a.food.units || []), a.unit])].map(x => h('option', { value: x, selected: x === a.unit }, x)));
        unitSel.value = a.unit;
        return h('li', null, h('div', { class: 'addon-line' },
          h('span', { class: 'addon-emoji', 'aria-hidden': 'true' }, a.food.emoji),
          h('span', { class: 'addon-name' }, a.food.name),
          amount, unitSel,
          h('button', { type: 'button', class: 'mini-btn ghost', 'aria-label': `Remove ${a.food.name}`, onclick: () => toggleAddon(a.food) }, '✕')), spin?.el);
      }));
      if (!editing) submit.textContent = s.addons.size ? `Log it + ${s.addons.size} ${s.addons.size === 1 ? 'extra' : 'extras'}` : 'Log it';
    };
    const addonSection = parent ? h('p', { class: 'muted extra-of' }, `Logged with ${parent.name}. `,
      h('button', { type: 'button', class: 'btn small', onclick: async () => { if (await save()) editEntry(parent.id); } }, `Save and open ${parent.name}`)) : h('div', { class: 'addons' },
      h('div', { class: 'label' }, suggestions.length ? 'Anything on it or with it?' : 'Anything with it?'),
      addonChips, addonRows, addonMore);
    const drawMeals = () => {
      mealChips.replaceChildren(...L.MEALS.map(m => h('button', { type: 'button', class: 'seg-btn', 'aria-pressed': String(m.id === s.meal), onclick: () => {
        s.meal = m.id; drawMeals();
      } }, h('span', { 'aria-hidden': 'true' }, m.emoji), m.name)));
    };
    const drawPhoto = async () => {
      let data = s.photoChanged ? s.photo : null;
      if (!s.photoChanged && entry?.photoId) data = (await DB.getPhoto(entry.photoId))?.data || null;
      fill(photoBox,
        data ? h('img', { class: 'photo-thumb', src: data, alt: 'Photo of this food' }) : null,
        h('button', { type: 'button', class: 'btn small', onclick: async () => {
          const f = await pickFile('image/*');
          if (!f) return;
          try { s.photo = await downscalePhoto(f); s.photoChanged = true; drawPhoto(); }
          catch (e) { err.textContent = e.message; }
        } }, icon('camera', 18), data ? 'Retake' : 'Add photo'),
        data ? h('button', { type: 'button', class: 'btn small ghost', onclick: () => { s.photo = null; s.photoChanged = true; drawPhoto(); } }, 'Remove photo') : null);
    };

    const nameInput = (food.adhoc || editing) ? growField({ value: s.name, maxlength: 120, autocomplete: 'off', 'aria-label': 'Food name', oninput: (e) => { s.name = e.target.value; } }) : null;
    const timeInput = h('input', { class: 'field', type: 'time', value: s.time, 'aria-label': 'Time', oninput: (e) => { s.time = e.target.value; } });
    const dayInput = h('input', { class: 'field', type: 'date', value: s.day, max: L.addDays(t, 1), 'aria-label': 'Day', oninput: (e) => { if (L.isDay(e.target.value)) s.day = e.target.value; } });
    const noteInput = growField({ value: s.note, maxlength: 300, placeholder: 'e.g. half of it, at work, from the cafe', autocomplete: 'off', 'aria-label': 'Note', oninput: (e) => { s.note = e.target.value; } });

    const save = once(async () => {
      await Promise.all([wheel.settled(), openWheel?.settled()]);
      const q = s.qty;
      if (!(q > 0)) { err.textContent = 'Spin the wheel to an amount above 0.'; return false; }
      const empty = [...s.addons.values()].find(a => !(a.qty > 0));
      if (empty) { err.textContent = `Pick an amount above 0 for ${empty.food.name}, or remove it with ✕.`; return false; }
      const name = (s.name || '').trim();
      if (!name) { err.textContent = 'Give it a name.'; nameInput?.focus(); return false; }
      const time = /^\d{2}:\d{2}$/.test(s.time) ? s.time : nowTime();
      if (editing) {
        const next = { ...entry, name, qty: q, unit: s.unit, meal: s.meal, day: s.day, time, note: s.note.trim(), updatedAt: new Date().toISOString() };
        if (s.photoChanged) {
          if (entry.photoId) await DB.deletePhoto(entry.photoId);
          next.photoId = null;
          if (s.photo) { next.photoId = L.newId('p'); await DB.putPhoto({ id: next.photoId, data: s.photo }); }
        }
        await DB.putEntry(next);
        const removed = await saveExtras(next, entry, extras, [...s.addons.values()]);
        if (next.foodId && (next.qty !== entry.qty || next.unit !== entry.unit) && state.usage[next.foodId]) {
          state.usage = { ...state.usage, [next.foodId]: { ...state.usage[next.foodId], qty: next.qty, unit: next.unit } };
        }
        await DB.setKV('usage', state.usage);
        updateBadge();
        if (removed.length) toast(`Saved · removed ${removed.map(r => r.entry.name.toLowerCase()).join(', ')}`, { actions: [{ label: 'Undo', run: async () => { for (const r of removed) await DB.restoreEntry(r); updateBadge(); refresh(); } }] });
        else toast('Saved');
      } else {
        await logEntry({ food, name, emoji: food.emoji, qty: q, unit: s.unit, meal: s.meal, day: s.day, time, note: s.note.trim(), photo: s.photoChanged ? s.photo : null, addons: [...s.addons.values()], remember: true });
      }
      close(true);
      return true;
    });

    drawUnits(); showQty(); drawMeals(); drawPhoto();
    if (!parent) drawAddons();

    return h('form', { class: 'log-form', onsubmit: (e) => { e.preventDefault(); save(); } },
      h('div', { class: 'log-food' }, h('span', { class: 'log-emoji', 'aria-hidden': 'true' }, food.emoji || entry?.emoji || '🍽️'),
        nameInput || h('div', { class: 'log-name' }, food.name)),
      wheel.el,
      hint,
      h('div', { class: 'label' }, 'Portion'), unitChips, moreUnits, handBox,
      addonSection,
      h('div', { class: 'label' }, 'Meal'), mealChips,
      h('div', { class: 'two' },
        h('label', { class: 'mini' }, h('span', null, 'Time'), timeInput),
        h('label', { class: 'mini' }, h('span', null, 'Day'), dayInput)),
      h('label', { class: 'mini' }, h('span', null, 'Note (optional)'), noteInput),
      photoBox,
      err,
      h('div', { class: 'sheet-actions' },
        editing ? h('button', { type: 'button', class: 'btn danger ghost', onclick: async () => {
          const kids = (await DB.entriesForDay(entry.day)).filter(x => x.addonOf === entry.id);
          const removed = [await DB.deleteEntry(entry.id)];
          for (const k of kids) removed.push(await DB.deleteEntry(k.id));
          close(true);
          updateBadge();
          toast(kids.length ? `Deleted ${entry.name} and ${kids.length} ${kids.length === 1 ? 'extra' : 'extras'}` : `Deleted ${entry.name}`,
            { actions: [{ label: 'Undo', run: async () => { for (const r of removed) await DB.restoreEntry(r); updateBadge(); refresh(); } }] });
        } }, icon('trash', 18), 'Delete') : null,
        submit));
  }).then(v => { if (v) refresh(); return !!v; });
}

/**
 * After an entry is edited: moves its extras along with it, saves changed amounts, logs the
 * new ones and deletes the ones taken off (returned, for Undo). Extras that didn't change
 * aren't written again, and only the newest entry of a food sets its "Same as last time".
 */
async function saveExtras(next, before, had, now) {
  const keep = new Set(now.filter(a => a.entry).map(a => a.entry.id));
  const gone = had.filter(x => !keep.has(x.id));
  const moved = next.meal !== before.meal || next.day !== before.day || next.time !== before.time;
  let changed = gone.length > 0;
  const removed = [];
  for (const x of gone) removed.push(await DB.deleteEntry(x.id));
  for (const a of now) {
    if (!a.entry) {
      await saveEntry({ food: a.food, qty: a.qty, unit: a.unit, meal: next.meal, day: next.day, time: next.time, note: `with ${next.name.toLowerCase()}`, addonOf: next.id });
      changed = true;
      continue;
    }
    const newAmount = a.qty !== a.entry.qty || a.unit !== a.entry.unit;
    if (!newAmount && !moved) continue;
    changed ||= newAmount;
    await DB.putEntry({ ...a.entry, qty: a.qty, unit: a.unit, ...(moved ? { meal: next.meal, day: next.day, time: next.time } : {}), updatedAt: next.updatedAt });
  }
  const known = now.filter(a => state.byId.has(a.food.id));
  const newer = (e) => e.id !== next.id && e.foodId === next.foodId && !e.addonOf && `${e.day} ${e.time}` > `${next.day} ${next.time}`;
  if (changed && next.foodId && known.length && !(await DB.allEntries()).some(newer)) state.usage = L.rememberAddons(state.usage, next.foodId, known.map(a => ({ id: a.food.id, qty: a.qty, unit: a.unit })));
  return removed;
}

async function editEntry(id) {
  const entry = await DB.getEntry(id);
  if (!entry) { toast('That entry was removed.'); return; }
  const food = state.byId.get(entry.foodId) || { id: entry.foodId || 'adhoc', name: entry.name, emoji: entry.emoji, units: ['serving', 'piece', 'cup', 'oz', 'g'], adhoc: !entry.foodId };
  const sameDay = await DB.entriesForDay(entry.day);
  const parent = entry.addonOf ? (await DB.getEntry(entry.addonOf)) || null : null; // it may be on another day
  return logSheet({ food, entry, parent, extras: sameDay.filter(x => x.addonOf === entry.id) });
}

function adhocFood(name) {
  const clean = name.trim().replace(/\s+/g, ' ');
  const nice = clean.charAt(0).toUpperCase() + clean.slice(1);
  // Borrow an icon and portions from the closest food: the whole name, else its longest words.
  let guess = L.searchFoods(clean, FOODS, {}, 1)[0];
  if (!guess) {
    const words = L.normalize(clean).split(' ').filter(w => w.length >= 4).sort((a, b) => b.length - a.length);
    for (const w of words) { guess = L.searchFoods(w, FOODS, {}, 1)[0]; if (guess) break; }
  }
  return { id: 'adhoc', adhoc: true, name: nice, emoji: guess ? guess.emoji : '🍽️', units: guess ? guess.units : ['serving', 'piece', 'cup', 'oz', 'g'], cat: guess ? guess.cat : 'dishes' };
}

// ---------------------------------------------------------------- your own foods

/** Create or edit one of your foods. Resolves with the saved food (or null). */
function foodEditor(food = null, { name = '' } = {}) {
  const base = food || adhocFood(name || '');
  const s = { name: food ? food.name : base.name, emoji: base.emoji, cat: base.cat || 'dishes', units: [...(base.units || ['serving'])] };
  return openSheet(food ? 'Edit your food' : 'Save as your food', (close) => {
    const err = h('p', { class: 'form-error', role: 'alert' });
    const emojiBtn = h('span', { class: 'log-emoji', 'aria-hidden': 'true' }, s.emoji);
    const palette = h('div', { class: 'emoji-grid', role: 'group', 'aria-label': 'Icon' });
    const drawPalette = () => palette.replaceChildren(...EMOJI_PALETTE.map(em => h('button', { type: 'button', class: 'emoji-btn', 'aria-pressed': String(em === s.emoji), 'aria-label': `Icon ${em}`, onclick: () => { s.emoji = em; emojiBtn.textContent = em; drawPalette(); } }, em)));
    const unitBox = h('div', { class: 'chips', role: 'group', 'aria-label': 'Portions' });
    const drawUnits = () => unitBox.replaceChildren(...ALL_UNITS.map(u => h('button', { type: 'button', class: 'chip', 'aria-pressed': String(s.units.includes(u)), onclick: () => {
      s.units = s.units.includes(u) ? s.units.filter(x => x !== u) : [...s.units, u];
      drawUnits();
    } }, u)));
    drawPalette(); drawUnits();
    const save = once(async () => {
      const nm = s.name.trim();
      if (!nm) { err.textContent = 'Give it a name.'; return; }
      if (!s.units.length) { err.textContent = 'Pick at least one portion.'; return; }
      const clash = state.custom.find(f => f.name.toLowerCase() === nm.toLowerCase() && f.id !== food?.id);
      if (clash) { err.textContent = `You already have “${clash.name}”.`; return; }
      const saved = {
        id: food ? food.id : `my.${slugify(nm) || 'food'}-${L.newId('').slice(-4)}`,
        name: nm, emoji: s.emoji, cat: s.cat, units: s.units, aliases: [], custom: true, updatedAt: new Date().toISOString(),
      };
      await DB.putFood(saved);
      setCustomFoods([...state.custom.filter(f => f.id !== saved.id), saved]);
      close(saved);
    });
    return h('form', { class: 'log-form', onsubmit: (e) => { e.preventDefault(); save(); } },
      h('div', { class: 'log-food' }, emojiBtn,
        growField({ value: s.name, maxlength: 80, autocomplete: 'off', 'aria-label': 'Name', placeholder: 'Name', oninput: (e) => { s.name = e.target.value; } })),
      h('div', { class: 'label' }, 'Icon'), palette,
      h('label', { class: 'mini' }, h('span', null, 'Kind of food'),
        h('select', { class: 'field', value: s.cat, onchange: (e) => { s.cat = e.target.value; } }, CATEGORIES.map(c => h('option', { value: c.id }, `${c.emoji} ${c.name}`)))),
      h('div', { class: 'label' }, 'Portions (first one is the default)'), unitBox,
      err,
      h('div', { class: 'sheet-actions' }, h('button', { type: 'submit', class: 'btn primary big' }, 'Save food')));
  });
}

// ---------------------------------------------------------------- Add screen

async function addView(query) {
  const t = today();
  const ctx = {
    day: L.isDay(query.get('day')) ? query.get('day') : null,
    meal: L.MEAL_BY_ID[query.get('meal')] ? query.get('meal') : null,
    cat: CATEGORY_BY_ID[query.get('cat')] ? query.get('cat') : null,
    from: query.get('from') === 'review' ? 'review' : null,
  };
  const day = ctx.day || t;
  const [todays, recent] = await Promise.all([DB.entriesForDay(day), DB.entriesBetween(L.addDays(day, -28), L.addDays(day, -1))]);
  const pick = (food) => pickFood(food, ctx);
  const slot = ctx.meal || (day === t ? L.mealForTime(new Date(), state.settings) : 'snacks');
  const ctxParams = (extra = {}) => new URLSearchParams({ ...(ctx.day ? { day: ctx.day } : {}), ...(ctx.meal ? { meal: ctx.meal } : {}), ...(ctx.from ? { from: ctx.from } : {}), ...extra });

  const results = h('div', { class: 'results' });
  const search = h('input', {
    class: 'search', type: 'search', placeholder: 'Search foods or type anything', 'aria-label': 'Search foods',
    autocomplete: 'off', autocorrect: 'off', autocapitalize: 'none', spellcheck: false, enterkeyhint: 'done', value: state.addQuery,
  });

  const drawResults = () => {
    const q = search.value.trim();
    state.addQuery = search.value;
    if (!q) { fill(results, browse()); return; }
    const found = L.searchFoods(q, state.foods, state.usage, 60);
    const exact = found.some(f => L.normalize(f.name) === L.normalize(q));
    // With matches, they come first and typing-it-in is a quieter option underneath.
    const typed = exact ? null : h('div', { class: found.length ? 'typed quiet' : 'typed' },
      found.length ? h('p', { class: 'muted' }, 'Not in the list?') : h('p', { class: 'muted' }, 'No match in the list. Log it as typed: it still counts.'),
      h('div', { class: 'typed-btns' },
        h('button', { class: `btn${found.length ? '' : ' primary'}`, type: 'button', onclick: () => pick(adhocFood(q)) }, `Log “${q}” as typed`),
        h('button', { class: 'btn', type: 'button', onclick: async () => {
          const saved = await foodEditor(null, { name: q });
          if (saved) { search.value = ''; state.addQuery = ''; pick(saved); }
        } }, 'Save as my food')));
    fill(results,
      found.length ? h('div', { class: 'grid', style: { marginTop: '12px' } }, found.map(f => foodTile(f, pick))) : null,
      typed);
  };

  const browse = () => {
    if (ctx.cat) {
      const cat = CATEGORY_BY_ID[ctx.cat];
      // A category's own foods first, then foods from other categories that it also lists
      // (Filipino shows Lumpia and Coconut water, which live in East Asian and Drinks).
      const list = state.foods.filter(f => f.cat === ctx.cat || (f.also || []).includes(ctx.cat))
        .map((f, i) => [f, f.cat === ctx.cat ? i : 1e6 + i])
        .sort((a, b) => (state.usage[b[0].id]?.count || 0) - (state.usage[a[0].id]?.count || 0) || a[1] - b[1]).map(x => x[0]);
      return [
        h('div', { class: 'section-head' }, h('h2', null, `${cat.emoji} ${cat.name}`), h('span', { class: 'muted' }, `${list.length}`)),
        h('div', { class: 'grid' }, list.map(f => foodTile(f, pick))),
        h('p', { class: 'muted center' }, 'Not here? Type it in the search box.'),
      ];
    }
    const out = [];
    if (!state.meta.introSeen && !Object.keys(state.usage).length) {
      out.push(h('div', { class: 'card intro' },
        h('h2', null, 'Log it when you eat it'),
        h('p', null, 'Tap a food, pick how much, add the salt, oil or sauce that went on it, done. A few seconds while you still remember.'),
        h('p', null, 'In the evening, Crumbs walks you through a short memory check, then a checklist to copy everything into MyFitnessPal.'),
        h('div', { class: 'row-btns' },
          h('a', { class: 'btn', href: '#/more' }, 'Set up reminders'),
          h('button', { class: 'btn primary', type: 'button', onclick: async () => { await saveMeta({ introSeen: true }); refresh(); } }, 'Got it'))));
    }
    out.push(nudgeCard());
    const ll = state.lastLogged;
    if (ll && Date.now() - ll.at < 15 * 60_000 && ll.entry.day === day && !['drinks', 'alcohol', ...L.ADDON_CATS].includes(state.byId.get(ll.entry.foodId)?.cat)) {
      const go2 = (cat) => go(`#/add?${new URLSearchParams({ ...(ctx.day ? { day: ctx.day } : {}), meal: ll.entry.meal, cat, ...(ctx.from ? { from: ctx.from } : {}) })}`);
      out.push(h('div', { class: 'card with-it' },
        h('div', { class: 'with-title' }, `With your ${ll.entry.name.toLowerCase()}: anything else?`),
        h('div', { class: 'chips' },
          h('button', { class: 'chip', type: 'button', onclick: () => go2('drinks') }, '☕ A drink'),
          h('button', { class: 'chip', type: 'button', onclick: () => go2('bread') }, '🍞 Bread or a side'),
          h('button', { class: 'chip', type: 'button', onclick: () => go2('sauces') }, '🥫 A dip or sauce'),
          h('button', { class: 'chip', type: 'button', onclick: () => go2('desserts') }, '🍰 Dessert'),
          h('button', { class: 'chip ghost', type: 'button', onclick: () => { state.lastLogged = null; refresh(); } }, 'No'))));
    }
    if (state.meals.length) {
      out.push(h('div', { class: 'section-head' }, h('h2', null, 'Your meals'), h('span', { class: 'muted' }, 'log it all at once')),
        h('div', { class: 'meal-cards' }, state.meals.map(m => h('button', { class: 'meal-card', type: 'button', onclick: () => mealSheet(m, ctx) },
          h('span', { class: 'meal-card-emoji', 'aria-hidden': 'true' }, m.items.slice(0, 3).map(i => i.emoji).join('')),
          h('span', { class: 'meal-card-name' }, m.name),
          h('span', { class: 'tile-sub' }, `${m.items.length} ${m.items.length === 1 ? 'item' : 'items'}`)))));
    }
    const around = L.usualForMeal(recent, slot, { todayEntries: todays, n: 8 });
    const aroundFoods = around.map(x => {
      const f = x.foodId && state.byId.get(x.foodId);
      if (f) return f;
      const guess = adhocFood(x.name);
      return { ...guess, name: x.name, emoji: x.emoji || guess.emoji };
    });
    if (aroundFoods.length) {
      out.push(h('div', { class: 'section-head' }, h('h2', null, `Usually at ${L.MEAL_BY_ID[slot].name.toLowerCase()}`), h('span', { class: 'muted' }, 'from your last 4 weeks')),
        h('div', { class: 'grid' }, aroundFoods.map((f, i) => foodTile(f, pick, around[i]))));
    }
    const shown = new Set(aroundFoods.map(f => f.id));
    const usual = L.usualFoods(state.byId, state.usage, 40).filter(f => !L.ADDON_CATS.has(f.cat) && !shown.has(f.id)).slice(0, 12);
    if (usual.length) {
      out.push(h('div', { class: 'section-head' }, h('h2', null, 'Your usual'), state.settings.instantLog ? h('span', { class: 'muted' }, 'one tap logs it') : null),
        h('div', { class: 'grid' }, usual.map(f => foodTile(f, pick))));
    }
    out.push(h('div', { class: 'section-head' }, h('h2', null, 'Browse')),
      h('div', { class: 'grid cats' }, CATEGORIES.map(c => h('a', { class: 'tile cat', href: `#/add?${ctxParams({ cat: c.id })}` },
        h('span', { class: 'tile-emoji', 'aria-hidden': 'true' }, c.emoji), h('span', { class: 'tile-name' }, c.name)))));
    return out;
  };

  /** "It's been a while since your last entry: anything since?" (or nothing yet today). */
  function nudgeCard() {
    if (day !== t || ctx.from) return null;
    const now = nowTime();
    const cats = [['drinks', '☕ A drink'], ['snacks', '🍿 A snack'], ['sweets', '🍫 Something sweet'], ['fruit', '🍎 Fruit']];
    const chipsFor = (key) => h('div', { class: 'chips' },
      cats.map(([cat, label]) => h('a', { class: 'chip', href: `#/add?${ctxParams({ cat })}` }, label)),
      h('button', { class: 'chip ghost', type: 'button', onclick: () => { state.nudgeHiddenFor = key; refresh(); } }, 'Nothing'));
    if (!todays.length) {
      if (L.dayMinutes(now, state.settings.dayStartHour) < L.dayMinutes('10:30', state.settings.dayStartHour) || state.nudgeHiddenFor === `empty:${day}`) return null;
      return h('div', { class: 'card nudge' },
        h('div', { class: 'with-title' }, 'Nothing logged yet today. Coffee or breakfast earlier?'),
        h('div', { class: 'chips' },
          h('a', { class: 'chip', href: `#/add?${ctxParams({ meal: 'breakfast' })}` }, '🌅 Breakfast'),
          h('a', { class: 'chip', href: `#/add?${ctxParams({ cat: 'drinks' })}` }, '☕ A drink'),
          h('button', { class: 'chip ghost', type: 'button', onclick: () => { state.nudgeHiddenFor = `empty:${day}`; refresh(); } }, 'Nothing yet')));
    }
    const since = L.sinceLast(todays, now, { dayStartHour: state.settings.dayStartHour });
    if (!since || state.nudgeHiddenFor === since.last.id) return null;
    const hrs = Math.floor(since.minutes / 60);
    return h('div', { class: 'card nudge' },
      h('div', { class: 'with-title' }, `${hrs} ${hrs === 1 ? 'hour' : 'hours'} since your ${since.last.name.toLowerCase()} (${L.timeLabel(since.last.time)}). Anything since?`),
      chipsFor(since.last.id));
  }

  search.addEventListener('input', drawResults);
  search.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); search.blur(); } });
  drawResults();

  // Back from a category stays in the app (history.back() could leave it when opened from a link).
  const back = ctx.cat ? { label: 'All foods', run: () => go(`#/add${ctxParams().toString() ? '?' + ctxParams() : ''}`) } : null;
  const banner = (ctx.from === 'review' || ctx.day || ctx.meal) ? h('div', { class: 'banner' },
    h('span', null, `Adding to ${L.dayLabel(day, t)}${ctx.meal ? ', ' + L.MEAL_BY_ID[ctx.meal].name : ''}`),
    ctx.from === 'review' ? h('a', { class: 'btn small primary', href: `#/review/${day}` }, 'Back to memory check')
      : h('a', { class: 'btn small', href: `#/day/${day}` }, 'Done')) : null;
  const strip = todays.length ? h('a', { class: 'today-strip', href: `#/day/${day}` },
    h('span', { class: 'strip-emoji', 'aria-hidden': 'true' }, L.sortEntries(todays, state.settings.dayStartHour).slice(-5).map(entryEmoji).join(' ')),
    h('span', null, `${todays.length} logged ${day === t ? 'today' : 'on ' + L.dayLabel(day, t)}`), icon('next', 18)) : null;

  return h('div', { class: 'page add' },
    header(ctx.cat ? CATEGORY_BY_ID[ctx.cat].name : 'What did you eat?', { back, sub: ctx.cat ? null : L.dayLabel(day, t) + ' · ' + L.MEAL_BY_ID[slot].name }),
    banner, ctx.from || ctx.cat ? null : planNote(),
    h('div', { class: 'search-wrap' }, icon('search', 18), search,
      h('button', { class: 'icon-btn clear', type: 'button', 'aria-label': 'Clear search', onclick: () => { search.value = ''; drawResults(); search.focus(); } }, icon('close', 18))),
    strip, results);
}

// ---------------------------------------------------------------- your plan

const hasPlan = () => !!(state.plan.when && state.plan.then);

/** The plan in bold. evening: also the memory check line, if one is chosen. */
const planLines = ({ evening = false } = {}) => [
  h('p', { class: 'plan-main' }, `When I ${state.plan.when}, I will ${state.plan.then}.`),
  evening && state.plan.evening ? h('p', { class: 'plan-evening' }, `${state.plan.evening}: memory check, then MyFitnessPal.`) : null,
];

/** The plan at the top of Today and Add (nothing until both parts are chosen). */
function planNote(opts) {
  return hasPlan() ? h('section', { class: 'plan-note', 'aria-label': 'Your plan' }, h('p', { class: 'plan-label' }, 'Your plan'), planLines(opts)) : null;
}

/**
 * Shows the plan in the middle of the screen, the first time Crumbs is opened (or woken) each day.
 * It counts as seen once it's closed, and never covers something you're in the middle of.
 */
async function remindPlan() {
  if (!hasPlan() || state.meta.planSeenDay === today() || anySheetOpen()) return;
  const change = await openSheet('Your plan for today', (close) => h('div', { class: 'plan-card' },
    planLines({ evening: true }),
    h('button', { class: 'btn primary big', type: 'button', onclick: () => close() }, 'Got it'),
    h('button', { class: 'btn ghost', type: 'button', onclick: () => close(true) }, 'Change my plan')),
  { className: 'center' });
  ignoreTaps(400); // the second half of a double tap would log the food underneath
  await saveMeta({ planSeenDay: today() }).catch(console.warn); // phone full: it shows again next time, nothing is lost
  if (change) go('#/more?show=plan');
}

// ---------------------------------------------------------------- Day screen

async function dayView(day) {
  const t = today();
  const entries = await DB.entriesForDay(day);
  const total = entries.length, doneCount = entries.filter(e => e.done).length;
  const reviewed = state.days[day]?.reviewedAt;

  const toggleDone = async (e, on) => {
    await DB.putEntry({ ...e, done: on, updatedAt: new Date().toISOString() });
    updateBadge();
    refresh();
  };

  const groups = L.groupByMeal(entries, state.settings.dayStartHour).map(({ meal, entries: list }) => h('section', { class: 'meal' },
    h('div', { class: 'meal-head' },
      h('h2', null, h('span', { 'aria-hidden': 'true' }, meal.emoji + ' '), meal.name, list.length ? h('span', { class: 'count' }, ` · ${list.length}`) : null),
      list.length >= 2 ? h('button', { class: 'btn small ghost', type: 'button', 'aria-label': `Save ${meal.name.toLowerCase()} as a meal`, onclick: () => saveMealFrom(list, meal) }, '☆ Save') : null,
      day !== t && list.length ? h('button', { class: 'btn small ghost', type: 'button', onclick: () => repeatMeal(list, meal) }, 'Repeat today') : null,
      h('a', { class: 'btn small', href: `#/add?${new URLSearchParams({ day, meal: meal.id })}`, 'aria-label': `Add to ${meal.name}` }, '+ Add')),
    list.length ? h('ul', { class: 'entries' }, nestAddons(list).map(e => entryRow(e, toggleDone, { addon: !!e.addonOf && list.some(x => x.id === e.addonOf) }))) : null));

  const progress = total ? h('div', { class: 'card summary' },
    h('div', { class: 'sum-line' }, h('strong', null, `${total} ${total === 1 ? 'thing' : 'things'} logged`), h('span', { class: 'muted' }, `${doneCount} of ${total} in MyFitnessPal`)),
    h('div', { class: 'bar', role: 'progressbar', 'aria-label': 'Entered in MyFitnessPal', 'aria-valuemin': 0, 'aria-valuemax': total, 'aria-valuenow': doneCount }, h('span', { style: { width: `${Math.round(doneCount / total * 100)}%` } })),
    h('a', { class: 'btn primary big', href: `#/review/${day}` }, reviewed ? '✓ Memory check done · Open checklist' : 'Memory check, then MyFitnessPal')) : null;

  return h('div', { class: 'page day' },
    header(L.dayLabel(day, t), {
      back: { label: 'Previous day', run: () => go(`#/day/${L.addDays(day, -1)}`) },
      sub: day === t ? L.dayDate(day).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' }) : null,
      right: h('div', { class: 'top-right' },
        total ? h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Copy this day as text', onclick: async () => toast(await copyText(L.dayText(entries, L.dayLabel(day, t), state.settings.dayStartHour)) ? 'Copied. Paste it into Notes or a message.' : 'Couldn’t copy on this device.') }, icon('copy')) : null,
        day < t ? h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Next day', onclick: () => go(`#/day/${L.addDays(day, 1)}`) }, icon('next')) : h('span', { class: 'top-spacer' })),
    }),
    day === t ? planNote({ evening: true }) : null,
    total ? null : h('div', { class: 'card empty' }, h('p', null, day === t ? 'Nothing logged yet today.' : 'Nothing was logged on this day.'),
      h('a', { class: 'btn primary', href: day === t ? '#/add' : `#/add?day=${day}` }, 'Add food')),
    progress, groups);
}

/** Puts each add-on right after the food it went on (they share a time, so they're close already). */
function nestAddons(list) {
  const ids = new Set(list.map(e => e.id));
  const out = new Set();
  const add = (e) => {
    if (out.has(e)) return;
    out.add(e);
    for (const x of list) if (x.addonOf === e.id) add(x); // at any depth, so no entry goes missing
  };
  for (const e of list) if (!(e.addonOf && ids.has(e.addonOf))) add(e);
  for (const e of list) add(e);
  return [...out];
}

function entryRow(e, toggleDone, { addon = false, convert = false } = {}) {
  const thumb = h('span', { class: 'thumb', 'aria-hidden': 'true' }, entryEmoji(e));
  if (e.photoId) DB.getPhoto(e.photoId).then(p => { if (p?.data) thumb.replaceChildren(h('img', { src: p.data, alt: '' })); });
  const alt = convert ? altAmount(e.qty, e.unit) : '';
  return h('li', { class: `entry${e.done ? ' done' : ''}${addon ? ' addon' : ''}` },
    h('label', { class: 'check' },
      h('input', { type: 'checkbox', checked: !!e.done, 'aria-label': `${e.name}: entered in MyFitnessPal`, onchange: (ev) => toggleDone(e, ev.target.checked) }),
      h('span', { class: 'box', 'aria-hidden': 'true' }, icon('check', 18))),
    h('button', { class: 'entry-main', type: 'button', onclick: () => editEntry(e.id), 'aria-label': `Edit ${formatAmount(e.qty, e.unit)} ${e.name}` },
      thumb,
      h('span', { class: 'entry-text' },
        h('span', { class: 'entry-name' }, e.name),
        h('span', { class: 'entry-sub' }, [formatAmount(e.qty, e.unit) + (alt ? ` (≈ ${alt})` : ''), L.timeLabel(e.time), e.note].filter(Boolean).join(' · ')))));
}

async function repeatMeal(list, meal) {
  const t = today();
  const made = [];
  const newIds = new Map();
  for (const e of nestAddons(list)) {
    const copy = await saveEntry({ food: state.byId.get(e.foodId) || { adhoc: true, name: e.name, emoji: e.emoji }, name: e.name, emoji: e.emoji, qty: e.qty, unit: e.unit, meal: meal.id, day: t, time: e.time, note: e.note, addonOf: e.addonOf ? newIds.get(e.addonOf) || null : null });
    newIds.set(e.id, copy.id);
    made.push(copy);
  }
  await DB.setKV('usage', state.usage);
  state.lastLogged = null;
  updateBadge();
  toast(`Added ${made.length} to today’s ${meal.name.toLowerCase()}`, { actions: [{ label: 'Undo', run: async () => { for (const m of made) await DB.deleteEntry(m.id); updateBadge(); toast('Removed'); refresh(); } }] });
  refresh();
}

// ---------------------------------------------------------------- saved meals

async function saveMeals(list) {
  state.meals = list;
  await DB.setKV('meals', state.meals);
}

/** Saves a meal group from the Day screen as one of "Your meals". */
async function saveMealFrom(list, meal) {
  const ids = new Set(list.map(e => e.id));
  const items = nestAddons(list).map(e => ({ foodId: e.foodId, name: e.name, emoji: e.emoji, qty: e.qty, unit: e.unit, addon: !!(e.addonOf && ids.has(e.addonOf)) }));
  const name = await nameSheet('Save as a meal', L.mealName(items.filter(i => !i.addon)), `${items.length} items: ${items.map(i => i.name).join(', ')}. It shows on the Add screen; one tap logs them all.`);
  if (!name) return;
  const m = L.cleanMeal({ id: L.newId('m'), name, emoji: items[0].emoji, meal: meal.id, items, updatedAt: new Date().toISOString() });
  await saveMeals([...state.meals, m]);
  toast(`Saved “${m.name}”. Find it on the Add screen.`);
}

/** A tiny sheet that asks for a name. Resolves with the trimmed name or null. */
function nameSheet(title, value, help = '') {
  return openSheet(title, (close) => {
    const input = growField({ value, maxlength: 60, autocomplete: 'off', 'aria-label': 'Name' });
    const err = h('p', { class: 'form-error', role: 'alert' });
    return h('form', { class: 'log-form', onsubmit: (e) => { e.preventDefault(); const v = input.value.trim(); if (!v) { err.textContent = 'Give it a name.'; return; } close(v); } },
      help ? h('p', { class: 'muted' }, help) : null,
      h('label', { class: 'mini' }, h('span', null, 'Name'), input), err,
      h('div', { class: 'sheet-actions' }, h('button', { type: 'submit', class: 'btn primary big' }, 'Save')));
  }, { className: 'small' }).then(v => (typeof v === 'string' ? v : null));
}

/** Log a saved meal: every item ticked, untick what you skipped today. */
function mealSheet(m, ctx = {}) {
  const t = today();
  const s = { day: ctx.day || t, meal: ctx.meal || m.meal || L.mealForTime(new Date(), state.settings), on: m.items.map(() => true) };
  s.time = s.day === t ? nowTime() : L.MEAL_BY_ID[s.meal].defaultTime;
  return openSheet(m.name, (close) => {
    const submit = h('button', { type: 'submit', class: 'btn primary big' });
    const mealChips = h('div', { class: 'seg', role: 'group', 'aria-label': 'Meal' });
    const drawMeals = () => mealChips.replaceChildren(...L.MEALS.map(x => h('button', { type: 'button', class: 'seg-btn', 'aria-pressed': String(x.id === s.meal), onclick: () => { s.meal = x.id; drawMeals(); } }, h('span', { 'aria-hidden': 'true' }, x.emoji), x.name)));
    const count = () => { const n = s.on.filter(Boolean).length; submit.textContent = n ? `Log ${n} ${n === 1 ? 'item' : 'items'}` : 'Nothing ticked'; submit.disabled = !n; };
    const rows = m.items.map((it, i) => h('li', { class: it.addon ? 'addon' : null }, h('label', { class: 'meal-item' },
      h('input', { type: 'checkbox', checked: true, onchange: (e) => { s.on[i] = e.target.checked; count(); } }),
      h('span', { class: 'addon-emoji', 'aria-hidden': 'true' }, it.emoji),
      h('span', { class: 'addon-name' }, it.name),
      h('span', { class: 'muted' }, formatAmount(it.qty, it.unit)))));
    drawMeals(); count();
    const save = once(async () => {
      const time = /^\d{2}:\d{2}$/.test(s.time) ? s.time : nowTime();
      const made = [];
      let main = null; // add-ons (salt, oil…) stay linked to the food before them
      for (const [i, it] of m.items.entries()) {
        if (!s.on[i]) { if (!it.addon) main = null; continue; }
        const food = (it.foodId && state.byId.get(it.foodId)) || { adhoc: true, name: it.name, emoji: it.emoji };
        const e = await saveEntry({ food, name: it.name, emoji: it.emoji, qty: it.qty, unit: it.unit, meal: s.meal, day: s.day, time,
          ...(it.addon && main ? { addonOf: main.id, note: `with ${main.name.toLowerCase()}` } : {}) });
        if (!it.addon) main = e;
        made.push(e);
      }
      await DB.setKV('usage', state.usage);
      state.lastLogged = null;
      updateBadge();
      close(true);
      toast(`Logged ${m.name} (${made.length} ${made.length === 1 ? 'item' : 'items'}) · ${L.MEAL_BY_ID[s.meal].name}`, { actions: [{ label: 'Undo', run: async () => { for (const e of made) await DB.deleteEntry(e.id); updateBadge(); toast('Removed'); refresh(); } }] });
    });
    return h('form', { class: 'log-form', onsubmit: (e) => { e.preventDefault(); save(); } },
      h('p', { class: 'muted' }, 'Untick anything you didn’t have this time. Change amounts afterwards on the Today screen.'),
      h('ul', { class: 'meal-items' }, rows),
      h('div', { class: 'label' }, 'Meal'), mealChips,
      h('div', { class: 'two' },
        h('label', { class: 'mini' }, h('span', null, 'Time'), h('input', { class: 'field', type: 'time', value: s.time, 'aria-label': 'Time', oninput: (e) => { s.time = e.target.value; } })),
        h('label', { class: 'mini' }, h('span', null, 'Day'), h('input', { class: 'field', type: 'date', value: s.day, max: L.addDays(t, 1), 'aria-label': 'Day', oninput: (e) => { if (L.isDay(e.target.value)) s.day = e.target.value; } }))),
      h('div', { class: 'sheet-actions' }, submit));
  }).then(v => { if (v) { if (ctx.from === 'review') toast('Added. Tap “Back to memory check” when you’re done.'); refresh(); } return !!v; });
}

// ---------------------------------------------------------------- end-of-day review

async function reviewView(day, step2) {
  const t = today();
  const [entries, recent] = await Promise.all([DB.entriesForDay(day), step2 ? [] : DB.entriesBetween(L.addDays(day, -14), L.addDays(day, -1))]);
  const steps = h('ol', { class: 'steps', 'aria-label': 'Steps' },
    h('li', { class: step2 ? 'past' : 'now', 'aria-current': step2 ? null : 'step' }, 'Memory check'),
    h('li', { class: step2 ? 'now' : '', 'aria-current': step2 ? 'step' : null }, 'Enter in MyFitnessPal'));
  const head = header(step2 ? 'Enter in MyFitnessPal' : 'Memory check', {
    back: { label: 'Back', run: () => go(step2 ? `#/review/${day}` : `#/day/${day}`) },
    sub: L.dayLabel(day, t),
  });

  if (!step2) {
    const addHref = (cat) => `#/add?${new URLSearchParams({ day, ...(cat ? { cat } : {}), from: 'review' })}`;
    const gaps = L.memoryGaps(entries, { dayStartHour: state.settings.dayStartHour, isToday: day === t, nowTime: nowTime() });
    const loggedIn = (cats) => entries.filter(e => cats.includes(state.byId.get(e.foodId)?.cat));
    const checked = new Set(state.days[day]?.checked || []);
    const markNo = async (id, card) => {
      checked.add(id);
      card.classList.add('answered');
      state.days = { ...state.days, [day]: { ...(state.days[day] || {}), checked: [...checked] } };
      await DB.setKV('days', state.days);
    };
    const promptCard = (p) => {
      const have = loggedIn(p.cats);
      const card = h('li', { class: `prompt${checked.has(p.id) ? ' answered' : ''}` },
        h('span', { class: 'prompt-emoji', 'aria-hidden': 'true' }, p.emoji),
        h('div', { class: 'prompt-text' }, h('strong', null, p.title), h('span', null, p.hint),
          have.length ? h('span', { class: 'prompt-have' }, 'Logged: ' + have.map(e => e.name).join(', ')) : null),
        h('div', { class: 'prompt-btns' },
          h('a', { class: 'btn small primary', href: addHref(p.cats[0]) }, 'Add'),
          h('button', { class: 'btn small', type: 'button', onclick: (ev) => markNo(p.id, ev.currentTarget.closest('.prompt')) }, 'No')));
      return card;
    };
    const regulars = L.regularsMissing(recent, entries, { minDays: 3 }).filter(x => !checked.has(`reg:${x.key}`));
    const addRegular = async (x, row) => {
      const food = (x.foodId && state.byId.get(x.foodId)) || { adhoc: true, name: x.name, emoji: x.emoji };
      const e = await saveEntry({ food, name: x.name, emoji: x.emoji, qty: x.qty, unit: x.unit, meal: x.meal, day, time: x.time || L.MEAL_BY_ID[x.meal].defaultTime });
      await DB.setKV('usage', state.usage);
      updateBadge();
      row.classList.add('answered');
      toast(`Added ${formatAmount(x.qty, x.unit)} ${x.name} · ${L.MEAL_BY_ID[x.meal].name}`, { actions: [
        { label: 'Change', run: () => editEntry(e.id) },
        { label: 'Undo', run: async () => { await DB.deleteEntry(e.id); updateBadge(); refresh(); } }] });
    };
    const regularsCard = regulars.length ? h('div', { class: 'card regulars' },
      h('h2', null, 'Your regulars: today too?'),
      h('p', { class: 'muted' }, 'You had these on several of the last 14 days, but not on this one. One tap adds your usual amount.'),
      h('ul', { class: 'prompts' }, regulars.map(x => {
        const row = h('li', { class: 'prompt' },
          h('span', { class: 'prompt-emoji', 'aria-hidden': 'true' }, x.emoji),
          h('div', { class: 'prompt-text' }, h('strong', null, x.name), h('span', null, `Usually ${formatAmount(x.qty, x.unit)} · ${L.MEAL_BY_ID[x.meal].name.toLowerCase()} · ${x.days} of 14 days`)),
          h('div', { class: 'prompt-btns' },
            h('button', { class: 'btn small primary', type: 'button', onclick: () => addRegular(x, row) }, 'Add'),
            h('button', { class: 'btn small', type: 'button', onclick: () => markNo(`reg:${x.key}`, row) }, 'No')));
        return row;
      }))) : null;
    return h('div', { class: 'page review' }, head, steps,
      h('p', { class: 'lead' }, 'Most missed items are drinks, sweets, snacks and the extras that go with a meal. Look down the list. Tap Add for anything you haven’t logged.'),
      h('details', { class: 'card cues' }, h('summary', null, h('span', { 'aria-hidden': 'true' }, '🧠 '), 'Stuck? Picture your day'),
        h('ul', null,
          h('li', null, 'Where were you: home, work, school, the car, out?'),
          h('li', null, 'Who were you with? What were you doing: TV, desk, cooking, driving?'),
          h('li', null, 'Scroll your camera roll and your bank app: food photos and café, store or drive-thru payments.'),
          h('li', null, 'Look at your kitchen counter, bin and recycling.'))),
      gaps.length ? h('div', { class: 'card gaps' }, h('h2', null, 'Walk through the day'),
        h('ul', { class: 'gap-list' }, gaps.map(g => h('li', null, h('span', null, g.text), h('a', { class: 'btn small', href: addHref(null) }, 'Add'))))) : null,
      regularsCard,
      h('ul', { class: 'prompts' }, L.MEMORY_PROMPTS.map(promptCard)),
      h('div', { class: 'sticky-actions' }, h('a', { class: 'btn primary big', href: `#/review/${day}?step=2` }, 'Next: enter in MyFitnessPal')));
  }

  // Step 2: tick each item off as you enter it in MyFitnessPal, meal by meal.
  const total = entries.length;
  const doneCount = entries.filter(e => e.done).length;
  const toggle = async (e, on) => { await DB.putEntry({ ...e, done: on, updatedAt: new Date().toISOString() }); updateBadge(); refresh(); };
  const finish = async () => {
    const left = total - entries.filter(e => e.done).length;
    if (left && !await confirmBox('Finish anyway?', `${left} ${left === 1 ? 'item isn’t' : 'items aren’t'} ticked yet. You can come back to this day any time.`, { ok: 'Finish' })) return;
    state.days = { ...state.days, [day]: { ...(state.days[day] || {}), reviewedAt: new Date().toISOString() } };
    await DB.setKV('days', state.days);
    const week = Array.from({ length: 7 }, (_, i) => L.addDays(t, -i));
    const recent = await DB.entriesBetween(week[6], week[0]);
    const daysLogged = new Set(recent.map(e => e.day)).size;
    view().replaceChildren(h('div', { class: 'page review' }, header('Day complete', { sub: L.dayLabel(day, t) }),
      h('div', { class: 'card done-card' },
        h('div', { class: 'big-emoji', 'aria-hidden': 'true' }, '🍪'),
        h('h2', null, `${L.dayLabel(day, t)} is done`),
        h('p', null, `${total} ${total === 1 ? 'thing' : 'things'} logged. You logged food on ${daysLogged} of the last 7 days.`),
        h('p', { class: 'muted' }, 'Missing a day doesn’t undo a habit. Just log the next thing you eat.'),
        h('div', { class: 'row-btns' }, h('a', { class: 'btn', href: '#/history' }, 'History'), h('a', { class: 'btn primary', href: '#/add' }, 'Done')))));
    window.scrollTo(0, 0);
  };
  return h('div', { class: 'page review' }, head, steps,
    h('p', { class: 'lead' }, 'Open MyFitnessPal next to this. For each meal, search the food there, then tick it here. Ticked items fade so you don’t lose your place. Ounces and grams are converted for you.'),
    total ? h('div', { class: 'card summary' },
      h('div', { class: 'sum-line' }, h('strong', null, `${doneCount} of ${total} entered`),
        h('button', { class: 'btn small', type: 'button', onclick: async () => toast(await copyText(L.dayText(entries, L.dayLabel(day, t), state.settings.dayStartHour)) ? 'Copied the list.' : 'Couldn’t copy on this device.') }, icon('copy', 16), 'Copy list')),
      h('div', { class: 'bar', role: 'progressbar', 'aria-label': 'Entered in MyFitnessPal', 'aria-valuemin': 0, 'aria-valuemax': total, 'aria-valuenow': doneCount }, h('span', { style: { width: `${Math.round(doneCount / total * 100)}%` } })))
      : h('div', { class: 'card empty' }, h('p', null, 'Nothing logged for this day.'), h('a', { class: 'btn primary', href: `#/add?day=${day}&from=review` }, 'Add food')),
    L.groupByMeal(entries, state.settings.dayStartHour).filter(g => g.entries.length).map(({ meal, entries: list }) => h('section', { class: 'meal' },
      h('div', { class: 'meal-head' }, h('h2', null, h('span', { 'aria-hidden': 'true' }, meal.emoji + ' '), meal.name)),
      h('ul', { class: 'entries' }, nestAddons(list).map(e => entryRow(e, toggle, { addon: !!e.addonOf && list.some(x => x.id === e.addonOf), convert: true }))))),
    h('div', { class: 'sticky-actions' }, h('button', { class: 'btn primary big', type: 'button', onclick: finish }, 'Finish day')));
}

// ---------------------------------------------------------------- History

async function historyView() {
  const t = today();
  const from = L.addDays(t, -89);
  const entries = await DB.entriesBetween(from, t);
  const byDay = new Map();
  for (const e of entries) { if (!byDay.has(e.day)) byDay.set(e.day, []); byDay.get(e.day).push(e); }
  const week = Array.from({ length: 7 }, (_, i) => L.addDays(t, -i));
  const weekDays = week.filter(d => byDay.has(d)).length;
  const weekItems = week.reduce((n, d) => n + (byDay.get(d)?.length || 0), 0);
  const weekChecked = week.filter(d => state.days[d]?.reviewedAt).length;

  const rows = [];
  for (let i = 0; i < 90; i++) {
    const d = L.addDays(t, -i);
    const list = byDay.get(d);
    if (!list && i >= 14) continue;
    const done = list ? list.filter(e => e.done).length : 0;
    rows.push(h('li', null, h('a', { class: `day-row${list ? '' : ' empty'}`, href: `#/day/${d}` },
      h('span', { class: 'day-name' }, L.dayLabel(d, t)),
      h('span', { class: 'day-emoji', 'aria-hidden': 'true' }, list ? L.sortEntries(list, state.settings.dayStartHour).slice(0, 6).map(entryEmoji).join('') : ''),
      h('span', { class: 'day-meta' }, list ? `${list.length} · ${done === list.length ? '✓ in MFP' : `${done}/${list.length} in MFP`}` : 'nothing logged'),
      state.days[d]?.reviewedAt ? h('span', { class: 'badge', title: 'Memory check done' }, 'checked') : null)));
  }

  const dots = h('div', { class: 'week-dots', 'aria-hidden': 'true' }, [...week].reverse().map(d => h('span', { class: `dot${byDay.has(d) ? ' on' : ''}` }, L.dayDate(d).toLocaleDateString('en-US', { weekday: 'narrow' }))));
  return h('div', { class: 'page history' }, header('History'),
    h('div', { class: 'card summary' },
      h('div', { class: 'sum-line' }, h('strong', null, `Logged on ${weekDays} of the last 7 days`)),
      dots,
      h('p', { class: 'muted' }, `${weekItems} ${weekItems === 1 ? 'item' : 'items'} this week · memory check on ${weekChecked} ${weekChecked === 1 ? 'day' : 'days'}`)),
    h('ul', { class: 'day-list' }, rows),
    h('p', { class: 'muted center' }, 'Showing the last 90 days. Older days are kept, and included in backups and CSV exports.'));
}

// ---------------------------------------------------------------- More

const WHEN_OPTIONS = ['sit down to eat', 'unwrap a snack', 'pour a drink', 'finish a meal', 'put food on my plate'];
const THEN_OPTIONS = ['log it in Crumbs before the first bite', 'log it in Crumbs right after', 'snap a photo in Crumbs'];
const EVENING_OPTIONS = ['After dinner', 'When I get into bed', 'After I brush my teeth', 'When my evening reminder goes off'];

async function moreView() {
  const persisted = navigator.storage && navigator.storage.persisted ? await navigator.storage.persisted().catch(() => false) : false;
  const all = await DB.allEntries();
  const s = state.settings;

  const saveSettings = async (patch) => { state.settings = { ...state.settings, ...patch }; await DB.setKV('settings', state.settings); toast('Saved'); };
  const savePlan = async (patch) => { state.plan = { ...state.plan, ...patch }; await DB.setKV('plan', state.plan); };

  const planCard = h('section', { class: 'card', id: 'your-plan' },
    h('h2', null, 'Your plan'),
    h('p', { class: 'muted' }, 'A specific “when…, then…” plan works better than meaning to remember. Pick a moment you already have every time you eat.'),
    h('label', { class: 'mini' }, h('span', null, 'When I…'),
      h('select', { class: 'field', value: state.plan.when, onchange: (e) => savePlan({ when: e.target.value }).then(() => toast('Plan saved')) },
        h('option', { value: '' }, 'Choose a moment'), WHEN_OPTIONS.map(o => h('option', { value: o }, o)))),
    h('label', { class: 'mini' }, h('span', null, 'I will…'),
      h('select', { class: 'field', value: state.plan.then, onchange: (e) => savePlan({ then: e.target.value }).then(() => toast('Plan saved')) },
        h('option', { value: '' }, 'Choose what you do'), THEN_OPTIONS.map(o => h('option', { value: o }, o)))),
    h('label', { class: 'mini' }, h('span', null, 'Memory check and MyFitnessPal:'),
      h('select', { class: 'field', value: state.plan.evening, onchange: (e) => savePlan({ evening: e.target.value }).then(() => toast('Plan saved')) },
        h('option', { value: '' }, 'Choose when'), EVENING_OPTIONS.map(o => h('option', { value: o }, o)))),
    h('p', { class: 'muted' }, 'Your plan pops up the first time you open Crumbs each day, and stays at the top of Today and Add.'));

  const recent = await DB.entriesBetween(L.addDays(today(), -28), L.addDays(today(), -1));
  const times = { ...L.DEFAULT_SETTINGS.reminderTimes, ...(s.reminderTimes || {}) };
  const rems = () => L.DEFAULT_REMINDERS.map(r => ({ ...r, time: times[r.id] || r.time, ...L.reminderText(r, recent) }));
  const remRows = L.DEFAULT_REMINDERS.map(r => {
    const preview = h('p', { class: 'rem-text' });
    const draw = () => { const x = rems().find(y => y.id === r.id); fill(preview, h('strong', null, x.title), h('br'), x.body); };
    draw();
    return h('li', { class: 'rem' },
      h('div', { class: 'rem-head' },
        h('span', { class: 'rem-label' }, r.label),
        h('input', { class: 'field rem-time', type: 'time', value: times[r.id], 'aria-label': `${r.label} time`, onchange: async (e) => {
          if (!/^\d{2}:\d{2}$/.test(e.target.value)) return;
          times[r.id] = e.target.value;
          state.settings = { ...state.settings, reminderTimes: { ...times } };
          await DB.setKV('settings', state.settings);
        } }),
        h('button', { class: 'btn small', type: 'button', 'aria-label': `Add “${r.label}” to Calendar`, onclick: () => addToCalendar(rems().filter(x => x.id === r.id), `crumbs-${r.id}.ics`) }, '📅 Add')),
      preview);
  });

  const remindersCard = h('section', { class: 'card', id: 'reminders' },
    h('h2', null, h('span', { 'aria-hidden': 'true' }, '🔔 '), 'Reminders that jog your memory'),
    h('p', null, 'A web app can’t schedule its own notifications on iPhone, so Crumbs writes the reminder for your iPhone’s own apps. The text comes from what you usually eat, so the alert itself is a hint.'),
    h('ul', { class: 'rems' }, remRows),
    h('div', { class: 'stack' },
      h('button', { class: 'btn', type: 'button', onclick: () => addToCalendar(rems(), 'crumbs-reminders.ics') }, '📅 Add all three to Calendar'),
      h('button', { class: 'btn', type: 'button', onclick: async () => toast(await copyText(rems().map(x => `${L.timeLabel(x.time)}  ${x.title}\n${x.body}`).join('\n\n')) ? 'Copied. Paste into a reminder’s title or notes.' : 'Couldn’t copy on this device.') }, 'Copy reminder text')),
    h('p', { class: 'muted' }, 'Calendar: your iPhone asks to add a daily event with an alert. If nothing opens, tap the download arrow in Safari (or Files ▸ Downloads) and tap the file. Re-add them now and then so the hints keep up with what you eat.'),
    h('details', null, h('summary', null, 'Reminders app (most reliable)'),
      h('ol', null,
        h('li', null, 'Tap Copy reminder text above.'),
        h('li', null, 'Open Reminders, add a reminder, and paste. Keep the first line as the title and move the hint into Notes.'),
        h('li', null, 'Turn on Date and Time, set the time, and set Repeat to Daily. Do the same for the other two.'))),
    h('details', null, h('summary', null, 'Clock alarm'),
      h('p', null, 'In the Clock app, add an alarm for your evening check-in, label it “Crumbs: memory check”, and set it to repeat every day.')),
    h('details', null, h('summary', null, 'Shortcuts automation'),
      h('ol', null,
        h('li', null, 'Open Shortcuts, go to Automation, and add a new Time of Day automation.'),
        h('li', null, 'Pick the time, set it to Daily, and choose to run it without asking.'),
        h('li', null, 'Add the Show Notification action and paste a reminder’s text.')),
      h('p', { class: 'muted' }, 'Tapping the notification opens Shortcuts, not Crumbs. Keep Crumbs in your Dock so it’s one tap away.')),
    h('p', { class: 'muted' }, 'Tip: start with a reminder after each meal. Once logging feels automatic, the evening one may be all you need.'));

  const installCard = isStandalone() ? null : h('section', { class: 'card', id: 'install' },
    h('h2', null, h('span', { 'aria-hidden': 'true' }, '📲 '), 'Put Crumbs on your Home Screen'),
    h('ol', null,
      h('li', null, 'Open this page in Safari.'),
      h('li', null, 'Tap the Share button, then Add to Home Screen, then Add.'),
      h('li', null, 'Open Crumbs from the new icon from now on. Safari and the Home Screen app may keep separate copies of your data.')),
    h('p', { class: 'muted' }, 'On the Home Screen it opens full screen, works offline, and your iPhone is more likely to keep its data.'));

  const settingsCard = h('section', { class: 'card' },
    h('h2', null, 'Settings'),
    h('label', { class: 'switch' },
      h('input', { type: 'checkbox', checked: !!s.instantLog, onchange: (e) => saveSettings({ instantLog: e.target.checked }) }),
      h('span', null, h('strong', null, 'One-tap logging'), h('br'), h('span', { class: 'muted' }, 'Tapping one of “Your usual” foods logs your usual amount at once. Tap Change on the message to adjust.'))),
    h('label', { class: 'mini' }, h('span', null, 'A new day starts at'),
      h('select', { class: 'field', value: String(s.dayStartHour), onchange: (e) => saveSettings({ dayStartHour: Number(e.target.value) }) },
        [0, 1, 2, 3, 4, 5, 6].map(n => h('option', { value: String(n) }, n === 0 ? 'Midnight' : `${n}:00 AM`)))),
    h('p', { class: 'muted' }, 'A late-night snack before then counts toward the day before, like in a food diary.'),
    'setAppBadge' in navigator ? h('label', { class: 'switch' },
      h('input', { type: 'checkbox', checked: !!s.badge, onchange: async (e) => {
        const on = e.target.checked;
        if (on && 'Notification' in window && Notification.permission === 'default') { try { await Notification.requestPermission(); } catch { /* ignore */ } }
        await saveSettings({ badge: on });
        if (!on) { try { await navigator.clearAppBadge(); } catch { /* ignore */ } }
        updateBadge();
      } }),
      h('span', null, h('strong', null, 'Number on the app icon'), h('br'), h('span', { class: 'muted' }, 'Shows how many items from today and yesterday aren’t in MyFitnessPal yet. Your iPhone asks to allow notifications for this; Crumbs never sends any.'))) : null);

  const lastBackup = state.meta.lastBackupAt ? new Date(state.meta.lastBackupAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : 'never';
  const dataCard = h('section', { class: 'card' },
    h('h2', null, 'Your data'),
    h('p', null, `${all.length} ${all.length === 1 ? 'entry' : 'entries'}, ${state.custom.length} of your own ${state.custom.length === 1 ? 'food' : 'foods'}, ${state.meals.length} saved ${state.meals.length === 1 ? 'meal' : 'meals'}. ${sync.cfg ? `Stored on this device; entries also sync to ${sync.cfg.owner}/${sync.cfg.repo}.` : 'Stored only on this device.'} Last backup: ${lastBackup}.`),
    h('p', { class: persisted ? 'ok' : 'warn' }, persisted ? '✓ Your iPhone has agreed to keep this data.' : 'Your iPhone may clear website data you don’t use for a while. Adding Crumbs to the Home Screen and making a backup now and then keeps it safe.'),
    h('div', { class: 'stack' },
      h('button', { class: 'btn', type: 'button', onclick: backup }, 'Back up (save a file)'),
      h('button', { class: 'btn', type: 'button', onclick: restore }, 'Restore from a backup'),
      h('button', { class: 'btn', type: 'button', onclick: exportCSV }, 'Export spreadsheet (CSV)'),
      h('button', { class: 'btn danger ghost', type: 'button', onclick: wipeAll }, 'Delete everything')));

  return h('div', { class: 'page more' }, header('More'),
    remindersCard, planCard, installCard,
    h('a', { class: 'card link-card', href: '#/foods' }, h('span', { 'aria-hidden': 'true' }, '⭐'), h('span', null, h('strong', null, 'Your foods and meals'), h('br'), h('span', { class: 'muted' }, `${state.custom.length} ${state.custom.length === 1 ? 'food' : 'foods'}, ${state.meals.length} ${state.meals.length === 1 ? 'meal' : 'meals'} · add what the list doesn’t have`)), icon('next', 18)),
    settingsCard, syncCard(), dataCard,
    h('a', { class: 'card link-card', href: '#/selftest' }, h('span', { 'aria-hidden': 'true' }, '🩺'), h('span', null, h('strong', null, 'Check this browser'), h('br'), h('span', { class: 'muted' }, 'Tests storage, offline use and sync here, for example in Dia or Chrome')), icon('next', 18)),
    h('section', { class: 'card about' },
      h('h2', null, 'About Crumbs'),
      h('p', null, `Crumbs helps you remember what you ate so you can enter it in your food diary. It has ${FOODS.length.toLocaleString('en-US')} foods, seasonings and sauces with icons and everyday portions. It doesn’t count calories: your diary app does that.`),
      h('p', null, 'Not affiliated with MyFitnessPal. No account, no ads, no tracking. Nothing you log leaves this device unless you export it or turn on sync to your own private GitHub repository.'),
      h('p', { class: 'muted' }, `Version ${APP_VERSION}. Not medical or nutrition advice.`)));
}

/** Saves a calendar file with daily repeating events (each with an alert). Your phone offers to add them. */
function addToCalendar(reminders, filename) {
  const url = new URL('./', location.href).href;
  const ics = L.buildICS(reminders, { startDay: L.dayKey(new Date(), 0), url });
  const blob = new Blob([ics], { type: 'text/calendar' });
  const href = URL.createObjectURL(blob);
  const a = h('a', { href, download: filename, hidden: true });
  document.body.append(a);
  a.click();
  setTimeout(() => { a.remove(); URL.revokeObjectURL(href); }, 60_000);
  toast(reminders.length > 1 ? 'Calendar file ready: add each event when your iPhone asks.' : 'Calendar file ready: tap Add to Calendar when your iPhone asks.');
}

/** Puts the number of items not yet in MyFitnessPal (today and yesterday) on the app icon, if turned on. */
async function updateBadge() {
  if (!state.settings.badge || !('setAppBadge' in navigator)) return;
  try {
    const t = today();
    const n = (await DB.entriesBetween(L.addDays(t, -1), t)).filter(e => !e.done).length;
    if (n) await navigator.setAppBadge(n); else await navigator.clearAppBadge();
  } catch { /* badges are a bonus */ }
}

async function backup() {
  const data = await DB.exportAll();
  const file = { kind: 'crumbs-backup', version: 1, exportedAt: new Date().toISOString(), ...data };
  const name = `crumbs-backup-${today()}.json`;
  const how = await saveFile(name, JSON.stringify(file), 'application/json');
  if (how === 'cancelled') return;
  await saveMeta({ lastBackupAt: new Date().toISOString() });
  toast(how === 'shared' ? 'Backup ready. Save it to Files or iCloud Drive.' : 'Backup downloaded.');
  refresh();
}

async function restore() {
  const f = await pickFile('.json,application/json');
  if (!f) return;
  let incoming;
  try { incoming = JSON.parse(await f.text()); } catch { toast('That file isn’t a Crumbs backup.'); return; }
  try {
    const local = await DB.exportAll();
    const merged = L.mergeBackup(local, incoming);
    const { entriesAdded, entriesUpdated, foodsAdded, mealsAdded } = merged.stats;
    if (!await confirmBox('Restore this backup?', `It adds ${entriesAdded} ${entriesAdded === 1 ? 'entry' : 'entries'}, updates ${entriesUpdated}, and adds ${foodsAdded} of your foods and ${mealsAdded} saved ${mealsAdded === 1 ? 'meal' : 'meals'}. Nothing on this device is deleted.`, { ok: 'Restore' })) return;
    await DB.replaceAll(merged);
    state.usage = merged.usage; state.days = merged.days; state.meals = merged.meals; state.plan = { ...state.plan, ...merged.plan };
    updateBadge();
    setCustomFoods(await DB.customFoods());
    toast('Restored.');
    refresh();
  } catch (e) { toast(e.message || 'That backup couldn’t be read.'); }
}

async function exportCSV() {
  const all = await DB.allEntries();
  if (!all.length) { toast('Nothing to export yet.'); return; }
  const how = await saveFile(`crumbs-${today()}.csv`, L.entriesToCSV(all, state.settings.dayStartHour), 'text/csv');
  if (how !== 'cancelled') toast('Spreadsheet ready.');
}

async function wipeAll() {
  const synced = sync.cfg ? ` Sync is turned off on this device; the copy in ${sync.cfg.owner}/${sync.cfg.repo} on GitHub is kept.` : '';
  if (!await confirmBox('Delete everything?', 'This removes every entry, photo, your foods and settings from this device. It can’t be undone. Make a backup first if you might want it back.' + synced, { ok: 'Delete everything', danger: true })) return;
  clearTimeout(sync.timer);
  sync.cfg = null; sync.state = {}; sync.lastAt = null; sync.lastError = '';
  await DB.wipe();
  Object.assign(state, { settings: { ...L.DEFAULT_SETTINGS }, usage: {}, days: {}, plan: { when: '', then: '', evening: '' }, meta: {}, meals: [], lastLogged: null, addQuery: '', nudgeHiddenFor: '' });
  try { if ('clearAppBadge' in navigator) await navigator.clearAppBadge(); } catch { /* ignore */ }
  setCustomFoods([]);
  toast('Everything was deleted.');
  go('#/add');
}

// ---------------------------------------------------------------- Your foods

async function foodsView() {
  const list = state.custom;
  const mealsCard = h('section', { class: 'card' },
    h('h2', null, 'Your meals'),
    state.meals.length ? h('ul', { class: 'food-list' }, state.meals.map(m => h('li', null,
      h('span', { class: 'thumb', 'aria-hidden': 'true' }, m.items[0]?.emoji || '🍽️'),
      h('span', { class: 'entry-text' }, h('span', { class: 'entry-name' }, m.name), h('span', { class: 'entry-sub' }, m.items.map(i => `${formatAmount(i.qty, i.unit)} ${i.name}`).join(', '))),
      h('button', { class: 'icon-btn', type: 'button', 'aria-label': `Rename ${m.name}`, onclick: async () => {
        const name = await nameSheet('Rename meal', m.name);
        if (!name) return;
        await saveMeals(state.meals.map(x => x.id === m.id ? { ...x, name, updatedAt: new Date().toISOString() } : x));
        refresh();
      } }, icon('edit', 20)),
      h('button', { class: 'icon-btn', type: 'button', 'aria-label': `Delete ${m.name}`, onclick: async () => {
        if (!await confirmBox(`Delete ${m.name}?`, 'Entries you already logged stay.', { ok: 'Delete', danger: true })) return;
        await saveMeals(state.meals.filter(x => x.id !== m.id));
        refresh();
      } }, icon('trash', 20)))))
      : h('p', { class: 'muted' }, 'None yet. On the Today screen, tap ☆ Save next to a meal you eat often (2 or more items). Then one tap on the Add screen logs it all.'));
  return h('div', { class: 'page foods' },
    header('Your foods and meals', { back: { label: 'More', run: () => go('#/more') } }),
    mealsCard,
    h('h2', { class: 'section-title' }, 'Your foods'),
    h('p', { class: 'lead' }, 'Foods you save here show up in search and in their category, with your icon and portions.'),
    h('button', { class: 'btn primary', type: 'button', onclick: async () => { const f = await foodEditor(null, { name: '' }); if (f) { toast(`Saved ${f.name}`); refresh(); } } }, '+ New food'),
    list.length ? h('ul', { class: 'food-list' }, list.map(f => h('li', null,
      h('span', { class: 'thumb', 'aria-hidden': 'true' }, f.emoji),
      h('span', { class: 'entry-text' }, h('span', { class: 'entry-name' }, f.name), h('span', { class: 'entry-sub' }, `${CATEGORY_BY_ID[f.cat]?.name || ''} · ${f.units.join(', ')}`)),
      h('button', { class: 'icon-btn', type: 'button', 'aria-label': `Edit ${f.name}`, onclick: async () => { if (await foodEditor(f)) refresh(); } }, icon('edit', 20)),
      h('button', { class: 'icon-btn', type: 'button', 'aria-label': `Delete ${f.name}`, onclick: async () => {
        if (!await confirmBox(`Delete ${f.name}?`, 'Entries you already logged keep their name and icon.', { ok: 'Delete', danger: true })) return;
        await DB.deleteFood(f.id);
        setCustomFoods(state.custom.filter(x => x.id !== f.id));
        refresh();
      } }, icon('trash', 20)))))
      : h('p', { class: 'muted center' }, 'None yet. Search for something on the Add screen and tap “Save as my food”.'));
}

// ---------------------------------------------------------------- sync to GitHub (optional)

// Your entries, saved as one readable JSON file per day in a PRIVATE GitHub repository you own.
// The repository name and access token are kept in this browser only (never in backups).
const sync = { cfg: null, state: {}, lastAt: null, lastError: '', running: null, again: false, timer: 0, pending: false, authWarned: false, statusEl: null };

async function loadSync() {
  const cfg = await DB.getKV('sync', null);
  sync.cfg = cfg && cfg.owner && cfg.repo && cfg.token ? cfg : null;
  sync.state = (await DB.getKV('syncState', {})) || {};
  sync.lastAt = sync.state.lastSyncAt || null;
}

function deviceLabel() {
  const ua = navigator.userAgent;
  return /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows' : /Mac/.test(ua) ? 'Mac' : 'a browser';
}

/** Sync a few seconds after a change, so several quick taps become one save. */
function scheduleSync(ms = 4000) {
  if (!sync.cfg) return;
  clearTimeout(sync.timer);
  sync.pending = true;
  sync.timer = setTimeout(() => runSync(), ms);
}

function syncSummary(r) {
  const parts = [];
  if (r.uploaded) parts.push(`${r.uploaded} saved to GitHub`);
  if (r.removedThere) parts.push(`${r.removedThere} removed there`);
  if (r.downloaded) parts.push(`${r.downloaded} brought in`);
  if (r.removedHere) parts.push(`${r.removedHere} removed here`);
  return parts.length ? `Synced: ${parts.join(', ')}.` : 'Synced. Everything was already up to date.';
}

async function runSync({ quiet = true } = {}) {
  if (!sync.cfg) return null;
  if (sync.running) { sync.again = true; return sync.running; }
  clearTimeout(sync.timer);
  sync.pending = false;
  if (quiet && navigator.onLine === false) { sync.pending = true; return null; }
  sync.running = (async () => {
    paintSyncStatus('Syncing…');
    try {
      const out = await Sync.sync({
        client: new Sync.GitHubClient({ token: sync.cfg.token, owner: sync.cfg.owner, repo: sync.cfg.repo }),
        state: sync.state, deviceLabel: deviceLabel(),
        entries: () => DB.allEntries(),
        apply: (changes) => DB.applySync(changes),
      });
      if (!sync.cfg) return null; // turned off while it ran
      sync.state = out.state; sync.lastAt = out.state.lastSyncAt; sync.lastError = '';
      await DB.setKV('syncState', sync.state);
      if (out.report.downloaded || out.report.removedHere) {
        updateBadge();
        const redraw = () => { if (!location.hash.startsWith('#/more')) refresh(); };
        const sheet = document.querySelector('dialog.sheet[open]');
        // Behind an open sheet, wait until it closes: an old amount left on screen could be saved over the new one.
        if (sheet) sheet.addEventListener('close', redraw, { once: true }); else redraw();
      }
      if (!quiet) toast(syncSummary(out.report));
      return out.report;
    } catch (e) {
      sync.lastError = (e && e.message) || String(e);
      if (!quiet) toast(sync.lastError, { ms: 9000 });
      else if (e && e.kind === 'auth' && !sync.authWarned) { sync.authWarned = true; toast(`Sync to GitHub stopped: ${sync.lastError}`, { ms: 10000 }); }
      return null;
    } finally {
      sync.running = null;
      paintSyncStatus();
      if (sync.again) { sync.again = false; scheduleSync(500); }
    }
  })();
  return sync.running;
}

function syncStatusText() {
  if (sync.lastError) return '⚠️ ' + sync.lastError;
  if (!sync.lastAt) return 'Not synced yet.';
  const d = new Date(sync.lastAt);
  const sameDay = d.toDateString() === new Date().toDateString();
  return `✓ Last synced ${sameDay ? 'today' : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} at ${d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}.`;
}

function paintSyncStatus(text) {
  const el = sync.statusEl;
  if (!el) return; // also fills a card that is about to be shown
  el.textContent = text || syncStatusText();
  el.className = 'sync-status ' + (text ? 'muted' : sync.lastError ? 'warn' : 'ok');
}

function syncCard() {
  if (!sync.cfg) {
    sync.statusEl = null;
    return h('section', { class: 'card', id: 'sync' },
      h('h2', null, h('span', { 'aria-hidden': 'true' }, '☁️ '), 'Sync to GitHub (private)'),
      h('p', null, 'Saves what you log to a private GitHub repository you own, as one readable file per day. Your other browsers and devices get it too, and you can look back at any week, or ask Claude to read it.'),
      h('p', { class: 'muted' }, 'Photos, settings, saved meals and usual portions stay on this device.'),
      h('div', { class: 'stack' }, h('button', { class: 'btn primary', type: 'button', onclick: syncSetupSheet }, 'Set up sync')));
  }
  const { owner, repo } = sync.cfg;
  sync.statusEl = h('p', { class: 'sync-status', role: 'status' });
  const card = h('section', { class: 'card', id: 'sync' },
    h('h2', null, h('span', { 'aria-hidden': 'true' }, '☁️ '), 'Sync to GitHub (private)'),
    h('p', null, 'Your entries sync to ', h('a', { href: `https://github.com/${owner}/${repo}`, target: '_blank', rel: 'noopener noreferrer' }, `${owner}/${repo}`), ' a few seconds after each change, and when you open Crumbs.'),
    sync.statusEl,
    h('div', { class: 'stack' },
      h('button', { class: 'btn', type: 'button', onclick: async () => { await runSync({ quiet: false }); paintSyncStatus(); } }, 'Sync now'),
      h('button', { class: 'btn ghost', type: 'button', onclick: async () => {
        if (!await confirmBox('Turn off sync?', `Crumbs stops syncing on this device and forgets the access token. Your entries stay here, and the copy in ${owner}/${repo} stays on GitHub.`, { ok: 'Turn off' })) return;
        clearTimeout(sync.timer);
        sync.cfg = null; sync.state = {}; sync.lastAt = null; sync.lastError = '';
        await DB.setKV('sync', null); await DB.setKV('syncState', {});
        toast('Sync is off on this device.');
        refresh();
      } }, 'Turn off sync')),
    h('p', { class: 'muted' }, 'Photos, settings, saved meals and usual portions stay on this device. The access token is kept in this browser only and isn’t in backups.'));
  paintSyncStatus(sync.running ? 'Syncing…' : undefined);
  return card;
}

function syncSetupSheet() {
  return openSheet('Sync to GitHub', (close) => {
    const repoIn = h('input', { class: 'field', type: 'text', placeholder: 'your-name/crumbs-data', autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false', 'aria-label': 'Repository' });
    const tokenIn = h('input', { class: 'field', type: 'password', placeholder: 'github_pat_…', autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false', 'aria-label': 'Access token' });
    const err = h('p', { class: 'form-error', role: 'alert' });
    const go = h('button', { type: 'submit', class: 'btn primary big' }, 'Connect and sync');
    return h('form', { class: 'log-form', onsubmit: async (e) => {
      e.preventDefault();
      err.textContent = '';
      const where = Sync.parseRepo(repoIn.value);
      const token = tokenIn.value.trim();
      if (!where) { err.textContent = 'Type the repository as owner/name, for example your-name/crumbs-data.'; return; }
      if (token.length < 20) { err.textContent = 'Paste the access token from GitHub.'; return; }
      go.disabled = true; go.textContent = 'Checking…';
      try {
        const info = await Sync.checkRepo(new Sync.GitHubClient({ token, ...where }));
        if (!info.private) { err.textContent = `${info.fullName} is public: anyone could read your food log. Make it private on GitHub (Settings → Danger Zone → Change visibility), or use a private repository.`; return; }
        if (!info.canPush) { err.textContent = 'This token can read the repository but not save to it. Give it “Contents: Read and write”.'; return; }
        sync.cfg = { owner: where.owner, repo: where.repo, token, connectedAt: new Date().toISOString() };
        sync.state = {}; sync.lastAt = null; sync.lastError = ''; sync.authWarned = false;
        await DB.setKV('sync', sync.cfg); await DB.setKV('syncState', {});
        close(true);
        const r = await runSync({ quiet: false });
        refresh();
        if (r) await requestPersist();
      } catch (ex) {
        err.textContent = (ex && ex.message) || String(ex);
      } finally { go.disabled = false; go.textContent = 'Connect and sync'; }
    } },
      h('p', null, 'You need a ', h('strong', null, 'private'), ' GitHub repository for your food log, and an access token that may only change that repository.'),
      h('details', null, h('summary', null, 'How to make the access token (2 minutes)'),
        h('ol', null,
          h('li', null, 'On GitHub, open ', h('a', { href: 'https://github.com/settings/personal-access-tokens/new', target: '_blank', rel: 'noopener noreferrer' }, 'Settings → Developer settings → Fine-grained tokens → Generate new token'), '.'),
          h('li', null, 'Name it “Crumbs”. Pick an expiration (when it runs out, make a new one and connect again).'),
          h('li', null, 'Repository access: Only select repositories, and pick your food-log repository.'),
          h('li', null, 'Permissions: Repository permissions → Contents → Read and write.'),
          h('li', null, 'Generate the token, copy it, and paste it below. GitHub shows it only once.'))),
      h('label', { class: 'mini' }, h('span', null, 'Repository (owner/name)'), repoIn),
      h('label', { class: 'mini' }, h('span', null, 'Access token'), tokenIn),
      h('p', { class: 'muted' }, 'The token is kept in this browser only. It isn’t in backups or exports, and Crumbs sends it only to GitHub.'),
      err,
      h('div', { class: 'sheet-actions' }, go));
  });
}

// ---------------------------------------------------------------- browser self-test

/** Checks one browser (Safari, Dia, Chrome…) can run Crumbs: storage, offline copy, features. */
async function selfTestView() {
  const results = [];
  const add = (name, status, detail) => results.push({ name, status, detail });
  const ua = navigator.userAgent;
  add('Browser', 'info', ua);
  add('Opened from the Home Screen', isStandalone() ? 'pass' : 'warn',
    isStandalone() ? 'Yes: full screen, with its own storage.' : 'No, in a browser tab. That works, but the Home Screen icon keeps a separate copy of your data and is more likely to be kept by iPhone.');
  try {
    const mark = { at: new Date().toISOString(), n: Math.random() };
    await DB.setKV('selftest', mark);
    const back = await DB.getKV('selftest');
    add('Saving and reading back (IndexedDB)', back && back.n === mark.n ? 'pass' : 'fail', back && back.n === mark.n ? 'Works.' : 'What was saved did not come back.');
  } catch (e) { add('Saving and reading back (IndexedDB)', 'fail', String(e && e.message || e)); }
  try {
    const n = (await DB.allEntries()).length;
    add('Your entries in this browser', 'info', `${n} ${n === 1 ? 'entry' : 'entries'}.`);
  } catch { /* reported above */ }
  if (navigator.storage && navigator.storage.persisted) {
    const kept = await navigator.storage.persisted().catch(() => false);
    add('Browser promises to keep the data', kept ? 'pass' : 'warn', kept ? 'Yes.' : 'Not yet. The browser may clear it if storage runs low or it goes unused for weeks. Use it from the Home Screen, back up, or turn on sync.');
  } else add('Browser promises to keep the data', 'warn', 'This browser can’t say. Back up now and then, or turn on sync.');
  if (navigator.storage && navigator.storage.estimate) {
    try { const est = await navigator.storage.estimate(); add('Storage space', 'info', `${(est.usage / 1e6).toFixed(1)} MB used of about ${(est.quota / 1e9).toFixed(1)} GB allowed.`); } catch { /* optional */ }
  }
  // Offline copy: every file the service worker lists must be in its cache.
  if (!('serviceWorker' in navigator)) add('Works offline', 'fail', 'This browser has no service workers, so Crumbs needs the internet each time.');
  else if (!navigator.serviceWorker.controller) add('Works offline', 'warn', 'The offline copy isn’t active yet. Reload this page once while online, then check again.');
  else {
    try {
      const src = await (await fetch('./sw.js', { cache: 'no-store' })).text();
      const files = JSON.parse(/^const FILES = (.*);$/m.exec(src)[1]);
      const version = /^const VERSION = '([^']+)';$/m.exec(src)[1];
      const cache = await caches.open('crumbs-' + version);
      let missing = 0;
      for (const f of files) if (!(await cache.match(new URL(f, location.href).href, { ignoreSearch: true }))) missing++;
      add('Works offline', missing ? 'warn' : 'pass', missing ? `${missing} of ${files.length} files aren’t saved yet. Reload once while online.` : `All ${files.length} app files are saved on this device (version ${version}).`);
    } catch (e) { add('Works offline', 'warn', 'Couldn’t check the offline copy: ' + (e && e.message || e)); }
  }
  const hit = L.searchFoods('banana', state.foods, state.usage, 5)[0];
  add('Food list and search', hit && /banana/i.test(hit.name) && FOODS.length > 1000 ? 'pass' : 'fail', `${FOODS.length.toLocaleString('en-US')} foods; searching “banana” finds ${hit ? hit.name : 'nothing'}.`);
  add('Clock and day', 'info', `Now ${new Date().toLocaleString('en-US')} (${Intl.DateTimeFormat().resolvedOptions().timeZone}). Crumbs counts it as ${L.dayLabel(today(), today())}, ${today()}.`);
  add('Copy to clipboard', navigator.clipboard && navigator.clipboard.writeText ? 'pass' : 'warn', navigator.clipboard && navigator.clipboard.writeText ? 'Available.' : 'Not available; Crumbs falls back to selecting the text.');
  add('Saving files (backup, calendar)', navigator.share || 'download' in HTMLAnchorElement.prototype ? 'pass' : 'warn', navigator.share ? 'Uses the Share sheet.' : 'download' in HTMLAnchorElement.prototype ? 'Downloads the file.' : 'This browser may not save files.');
  add('Number on the app icon', 'setAppBadge' in navigator ? 'pass' : 'info', 'setAppBadge' in navigator ? 'Available.' : 'Not available here (optional).');
  if (!sync.cfg) add('Sync to GitHub', 'info', 'Not set up in this browser.');
  else {
    try {
      const info = await Sync.checkRepo(new Sync.GitHubClient({ token: sync.cfg.token, owner: sync.cfg.owner, repo: sync.cfg.repo }));
      add('Sync to GitHub', info.private && info.canPush ? 'pass' : 'warn', `${info.fullName}: ${info.private ? 'private' : 'PUBLIC'}, ${info.canPush ? 'can save' : 'read-only token'}. ${syncStatusText()}`);
    } catch (e) { add('Sync to GitHub', 'fail', String(e && e.message || e)); }
  }

  const count = st => results.filter(r => r.status === st).length;
  const sign = { pass: '✓', warn: '!', fail: '✗', info: 'i' };
  const text = [`Crumbs ${APP_VERSION} self-test, ${new Date().toISOString()}`, `${count('pass')} passed, ${count('warn')} to check, ${count('fail')} failed`, '',
    ...results.map(r => `${sign[r.status]} ${r.name}: ${r.detail}`)].join('\n');
  return h('div', { class: 'page selftest' }, header('Check this browser', { back: { label: 'Back to More', run: () => go('#/more') } }),
    h('section', { class: 'card' },
      h('p', { class: count('fail') ? 'warn' : 'ok' }, h('strong', null, `${count('pass')} passed, ${count('warn')} to check, ${count('fail')} failed`)),
      h('p', { class: 'muted' }, 'Run this in each browser you use (Safari, Dia, Chrome…). Each browser, and each Home Screen icon, keeps its own copy of your data unless sync is on.'),
      h('div', { class: 'stack' },
        h('button', { class: 'btn', type: 'button', onclick: async () => toast(await copyText(text) ? 'Results copied.' : 'Couldn’t copy on this device.') }, 'Copy results'),
        h('button', { class: 'btn ghost', type: 'button', onclick: () => render() }, 'Run again'))),
    h('ul', { class: 'st-list' }, results.map(r => h('li', { class: `st-row ${r.status}` },
      h('span', { class: 'st-mark', 'aria-hidden': 'true' }, sign[r.status]),
      h('span', null, h('strong', null, r.name), h('span', { class: 'visually-hidden' }, ` (${r.status === 'pass' ? 'passed' : r.status === 'warn' ? 'to check' : r.status === 'fail' ? 'failed' : 'information'})`), h('br'), h('span', { class: 'muted' }, r.detail))))));
}

// ---------------------------------------------------------------- offline updates

function registerServiceWorker() {
  if (!('serviceWorker' in navigator) || location.protocol === 'file:') return;
  navigator.serviceWorker.register('./sw.js', { scope: './' }).then((reg) => {
    const offer = (worker) => {
      if (!worker || !navigator.serviceWorker.controller) return;
      toast('A new version of Crumbs is ready.', { ms: 30000, actions: [{ label: 'Update', run: () => worker.postMessage({ type: 'skipWaiting' }) }] });
    };
    if (reg.waiting) offer(reg.waiting);
    reg.addEventListener('updatefound', () => {
      const w = reg.installing;
      w?.addEventListener('statechange', () => { if (w.state === 'installed') offer(w); });
    });
  }).catch(() => { /* offline support is a bonus; the app works without it */ });
  // Reload once when an update takes over; not on the very first install (nothing to replace).
  const hadController = !!navigator.serviceWorker.controller;
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (reloaded || !hadController) return;
    reloaded = true;
    location.reload();
  });
}

// When the app comes back from the background after midnight (or the day-start hour), redraw.
let lastDay = null;
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') { if (sync.pending) runSync(); return; }
  if (sync.cfg && (!sync.lastAt || Date.now() - Date.parse(sync.lastAt) > 60000)) scheduleSync(800);
  if (!lastDay || anySheetOpen()) return; // still starting, or in the middle of something: next time
  const d = today();
  const drawn = d !== lastDay ? render({ keepScroll: false }) : null;
  lastDay = d;
  Promise.resolve(drawn).then(remindPlan); // an iPhone often wakes the app instead of starting it again
});

boot().then(() => { lastDay = today(); });
