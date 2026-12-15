import test from 'node:test';
import assert from 'node:assert/strict';
import { plannerIngredientText, shoppingRows } from '../src/modules/kitchen/meal-shopping.ts';

const source = (id, ingredients, factor = 1, revision = '1') => ({
  id, revision, label: `Meal ${id}`, factor, ingredients,
});

test('shopping combines compatible units and scales Bengali quantities', () => {
  const rows = shoppingRows([
    source('a', ['1 cup rice', '২৫০ গ্রাম flour', '১ কাপ চাল'], 2),
    source('b', ['2 cups rice', '1 kg flour', '1 tbsp rice']),
  ]);
  assert.deepEqual(rows.map(({ text }) => text), ['4 cup rice', '1500 g flour', '2 cup চাল', '1 tbsp rice']);
  assert.deepEqual(rows[0].sources, ['Meal a', 'Meal b']);
});

test('mixed fractions scale and ambiguous amounts stay separate', () => {
  const rows = shoppingRows([
    source('a', ['1½ cup rice', '1–2 chillies', 'salt to taste', '1 pinch of salt'], 2),
    source('b', ['1–2 chillies']),
  ]);
  assert.deepEqual(rows.map(({ text }) => text), ['3 cup rice', '1–2 chillies', 'salt to taste', '1 pinch of salt', '1–2 chillies']);
  assert.notEqual(rows[1].key, rows[4].key);
});

test('check state follows the affected ingredient sources', () => {
  const rice = source('a', ['1 cup rice']);
  const oil = source('b', ['2 tbsp oil']);
  const before = shoppingRows([rice, oil]);
  const after = shoppingRows([source('a', ['1 cup rice'], 2, '2'), oil]);
  assert.notEqual(before[0].key, after[0].key);
  assert.equal(before[1].key, after[1].key);
  assert.equal(shoppingRows([oil, rice])[1].key, before[0].key);
});

test('existing recipe ingredient formats are readable', () => {
  assert.deepEqual(plannerIngredientText('["1 cup rice", {"quantity":2,"unit":"g","name":"salt"}]'), ['1 cup rice', '2 g salt']);
  assert.deepEqual(plannerIngredientText('salt to taste'), ['salt to taste']);
  assert.deepEqual(plannerIngredientText(null), []);
});
