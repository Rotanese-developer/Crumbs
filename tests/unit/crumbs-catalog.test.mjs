// The built-in food list: every food has a unique id and name, an icon, real portions,
// and each category has foods in it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { FOODS, CATEGORIES, CATEGORY_BY_ID, EMOJI_PALETTE, slugify } from '../../app/js/catalog.js';
import { UNIT_SETS, ALL_UNITS } from '../../app/js/units.js';

test('catalog: ids and names are unique', () => {
  const ids = new Set(), names = new Set();
  for (const f of FOODS) {
    assert.ok(!ids.has(f.id), `duplicate id ${f.id}`);
    assert.ok(!names.has(f.name.toLowerCase()), `duplicate name ${f.name}`);
    ids.add(f.id); names.add(f.name.toLowerCase());
  }
});

test('catalog: every food has a name, an icon, a category and a known portion set', () => {
  for (const f of FOODS) {
    assert.ok(f.name && f.name.trim() === f.name, `bad name "${f.name}"`);
    assert.ok(f.emoji && !/^[\x00-\x7f]+$/.test(f.emoji), `${f.name}: missing icon`);
    assert.ok(CATEGORY_BY_ID[f.cat], `${f.name}: unknown category ${f.cat}`);
    assert.ok(UNIT_SETS[f.unitSet], `${f.name}: unknown unit set "${f.unitSet}"`);
    assert.ok(f.units.length >= 2, `${f.name}: needs at least two portions`);
    assert.ok(f.id.startsWith(f.cat + '.'), `${f.name}: id should start with its category`);
  }
});

test('catalog: every unit in every set is one people can also pick under "More units"', () => {
  for (const [name, units] of Object.entries(UNIT_SETS)) {
    assert.equal(new Set(units).size, units.length, `${name} lists a unit twice`);
    for (const u of units) assert.ok(ALL_UNITS.includes(u), `${name}: "${u}" missing from ALL_UNITS`);
  }
});

test('catalog: every category has foods, and the list is broad', () => {
  for (const c of CATEGORIES) {
    const n = FOODS.filter(f => f.cat === c.id).length;
    assert.ok(n >= 10, `${c.name} has only ${n} foods`);
  }
  assert.ok(FOODS.length >= 1000, `only ${FOODS.length} foods`);
});

test('catalog: everyday foods from the request are there (oz, slices, pieces)', () => {
  const need = ['Banana', 'Apple', 'White bread', 'White rice', 'Chicken breast', 'Salmon', 'Milk chocolate', 'Cheddar cheese', 'Potato chips', 'Pepperoni pizza', 'Black coffee', 'Scrambled eggs'];
  const names = new Set(FOODS.map(f => f.name));
  const missing = need.filter(n => !names.has(n));
  assert.deepEqual(missing, [], 'missing everyday foods');
  const bread = FOODS.find(f => f.name === 'White bread');
  assert.equal(bread.units[0], 'slice');
  assert.ok(FOODS.find(f => f.name === 'Chicken breast').units.includes('oz'));
  assert.ok(FOODS.find(f => f.name === 'Banana').units.includes('piece'));
});

test('catalog: icons are emoji that iPhones on iOS 16.4 or later can show (Unicode 15 or older)', () => {
  // Newer emoji (Unicode 15.1+, e.g. lime, brown mushroom; 16, e.g. root vegetable) show as boxes on older phones.
  const tooNew = ['🍋‍🟩', '🍄‍🟫', '🫜', '🫟'];
  for (const f of FOODS) for (const e of tooNew) assert.ok(!f.emoji.includes(e), `${f.name} uses a too-new emoji`);
  for (const e of EMOJI_PALETTE) assert.ok(!tooNew.includes(e));
});

test('slugify makes stable ids', () => {
  assert.equal(slugify('PB&J sandwich'), 'pb-j-sandwich');
  assert.equal(slugify('Crème brûlée'), 'creme-brulee');
  assert.equal(slugify('  Jalapeño!! '), 'jalapeno');
});

test('catalog: seasonings, herbs and spices are there with pinch / tsp portions', () => {
  const sea = FOODS.filter(f => f.cat === 'seasonings');
  assert.ok(sea.length >= 50, `only ${sea.length} seasonings`);
  for (const n of ['Salt', 'Black pepper', 'Garlic powder', 'Paprika', 'Cumin', 'Cinnamon', 'Italian seasoning', 'Taco seasoning', 'Lemon juice', 'Cilantro', 'Old Bay', 'Tajín', 'Everything bagel seasoning']) {
    assert.ok(sea.some(f => f.name === n), `missing ${n}`);
  }
  assert.deepEqual(FOODS.find(f => f.name === 'Salt').units.slice(0, 2), ['pinch', 'tsp']);
  assert.ok(FOODS.find(f => f.name === 'Basil').units.includes('sprig'));
  assert.ok(FOODS.find(f => f.name === 'Lemon juice').units.includes('squeeze'));
});

test('catalog: Filipino and Pacific Islands foods, and foods listed in a second category', () => {
  const fil = FOODS.filter(f => f.cat === 'filipino'), pac = FOODS.filter(f => f.cat === 'pacific');
  assert.ok(fil.length >= 100, `only ${fil.length} Filipino foods`);
  assert.ok(pac.length >= 120, `only ${pac.length} Pacific Islands foods`);
  const names = new Set(FOODS.map(f => f.name));
  for (const n of ['Pork adobo', 'Sisig', 'Kare-kare', 'Pinakbet', 'Dinuguan', 'Longganisa', 'Balut', 'Chicharon', 'Puto', 'Bibingka', 'Ensaymada', 'Pandesal', 'Taho', 'Turon', 'Kwek-kwek',
    'Chicken kelaguen', 'Chamorro red rice', 'Kadon pika', 'Fruit bat soup', 'Spam musubi', 'Kón', 'Palusami', "'Ota 'ika", "Po'e", 'Pulaka', 'Takihi', 'Ika mata', 'Kalua pork', 'Laulau', 'Poi', 'Haupia', 'Malasada',
    'Lambanog', 'Tuba (coconut wine)', 'Kava', 'Mai tai', 'Salabat', 'Mango shake', 'Kona coffee', 'Banana ketchup', "Fina'denne'"]) {
    assert.ok(names.has(n), `missing ${n}`);
  }
  // Regional drinks keep their drink or alcohol category, so the memory check counts them.
  assert.equal(FOODS.find(f => f.name === 'Lambanog').cat, 'alcohol');
  assert.equal(FOODS.find(f => f.name === 'Kava').cat, 'drinks');
  // "Also listed in" names a real, different category; existing ids stay where they were.
  for (const f of FOODS) {
    assert.ok(Array.isArray(f.also), `${f.name}: also should be a list`);
    for (const c of f.also) {
      assert.ok(CATEGORY_BY_ID[c], `${f.name}: unknown category ${c}`);
      assert.notEqual(c, f.cat, `${f.name}: also lists its own category`);
    }
  }
  for (const id of ['asian.lumpia', 'asian.chicken-adobo', 'asian.pancit', 'asian.halo-halo', 'drinks.coconut-water', 'meat.luncheon-meat']) {
    const f = FOODS.find(x => x.id === id);
    assert.ok(f, `${id} kept its id`);
    assert.ok(f.also.includes('filipino') || f.also.includes('pacific'), `${id} shows in a new category`);
  }
});
