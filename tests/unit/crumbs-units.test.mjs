// Portions: plural words, fractions, typed amounts, quick picks and +/- steps.
import test from 'node:test';
import assert from 'node:assert/strict';
import { altAmount, portionHint, handOptions, HAND_GUIDE, unitLabel, formatQty, formatAmount, AMOUNT_FRACTIONS, isFraction, toFraction, isMetric } from '../../app/js/units.js';

test('unitLabel: plurals read naturally', () => {
  assert.equal(unitLabel('slice', 1), 'slice');
  assert.equal(unitLabel('slice', 2), 'slices');
  assert.equal(unitLabel('slice', 0.5), 'slice');
  assert.equal(unitLabel('oz', 3), 'oz');
  assert.equal(unitLabel('fl oz', 8), 'fl oz');
  assert.equal(unitLabel('large', 2), 'large');
  assert.equal(unitLabel('half', 2), 'halves');
  assert.equal(unitLabel('glass', 2), 'glasses');
  assert.equal(unitLabel('patty', 2), 'patties');
  assert.equal(unitLabel('dash', 3), 'dashes');
  assert.equal(unitLabel('box', 2), 'boxes');
  assert.equal(unitLabel('piece', 3), 'pieces');
});

test('formatQty and formatAmount use kitchen fractions', () => {
  assert.equal(formatQty(1), '1');
  assert.equal(formatQty(0.5), '½');
  assert.equal(formatQty(1.5), '1½');
  assert.equal(formatQty(0.25), '¼');
  assert.equal(formatQty(2.75), '2¾');
  assert.equal(formatQty(1 / 3), '⅓');
  assert.equal(formatQty(2.4), '2.4');
  assert.equal(formatAmount(2, 'slice'), '2 slices');
  assert.equal(formatAmount(1.5, 'cup'), '1½ cups');
  assert.equal(formatAmount(6, 'oz'), '6 oz');
});

test('every wheel fraction reads back as itself after saving', () => {
  assert.deepEqual(AMOUNT_FRACTIONS.map(f => f[1]), ['–', '⅛', '¼', '⅓', '⅜', '½', '⅝', '⅔', '¾', '⅞']);
  for (const [v, text] of AMOUNT_FRACTIONS.slice(1)) for (const whole of [0, 1, 27]) {
    const saved = Math.round((whole + v) * 1000) / 1000;
    assert.equal(formatQty(saved), (whole || '') + text);
    assert.ok(isFraction(saved));
    assert.equal(toFraction(saved), saved);
  }
  assert.equal(formatQty(0.33), '⅓', 'older amounts typed as 0.33');
  for (const [q, text] of [[0.13, '0.13'], [0.38, '0.38'], [2.4, '2.4'], [0.99, '0.99']]) {
    assert.equal(formatQty(q), text);
    assert.equal(isFraction(q), false);
  }
});

test('toFraction picks the nearest, carries over, and never gives 0', () => {
  assert.equal(toFraction(2.4), 2.375);
  assert.equal(toFraction(0.96), 1);
  assert.equal(toFraction(3.02), 3);
  assert.equal(toFraction(0.02), 0.125);
  assert.deepEqual(['g', 'ml', 'oz', 'cup'].map(isMetric), [true, true, false, false]);
});

test('altAmount converts for MyFitnessPal (oz ↔ g, fl oz ↔ ml, cups, tbsp)', () => {
  assert.equal(altAmount(3, 'oz'), '85 g');
  assert.equal(altAmount(8, 'oz'), '225 g');
  assert.equal(altAmount(100, 'g'), '3.5 oz');
  assert.equal(altAmount(12, 'fl oz'), '355 ml');
  assert.equal(altAmount(250, 'ml'), '8.5 fl oz');
  assert.equal(altAmount(1, 'cup'), '240 ml');
  assert.equal(altAmount(2, 'tbsp'), '6 tsp');
  assert.equal(altAmount(1, 'lb'), '455 g');
  assert.equal(altAmount(1, 'piece'), '');
  assert.equal(altAmount(0, 'oz'), '');
});

test('portionHint: grams plus a hand or object you can picture', () => {
  assert.equal(portionHint(3, 'oz', 'meat'), '≈ 85 g · about your palm (a deck of cards)');
  assert.equal(portionHint(6, 'oz', 'poultry'), '≈ 170 g · about 2 palms');
  assert.equal(portionHint(3, 'oz', 'dairy'), '≈ 85 g', 'palms only for meat, fish and tofu');
  assert.equal(portionHint(1, 'cup'), '≈ 240 ml · about a fist (a baseball)');
  assert.equal(portionHint(0.5, 'cup'), '≈ 120 ml · about half a fist');
  assert.equal(portionHint(1, 'tbsp'), '= 3 tsp · about your whole thumb');
  assert.equal(portionHint(1, 'tsp'), 'about a thumb tip');
  assert.equal(portionHint(2, 'slice'), '');
});

test('hand guide: only the hands that fit the food’s portions', () => {
  assert.equal(HAND_GUIDE.length, 4);
  assert.deepEqual(handOptions(['oz', 'piece', 'serving', 'g'], 'poultry').map(g => g.id), ['palm']);
  assert.deepEqual(handOptions(['cup', 'bowl', 'oz', 'g'], 'grains').map(g => g.id), ['fist']);
  assert.deepEqual(handOptions(['tbsp', 'tsp', 'g'], 'nuts').map(g => g.id), ['thumb', 'tip']);
  assert.deepEqual(handOptions(['piece', 'g'], 'fruit'), []);
});
