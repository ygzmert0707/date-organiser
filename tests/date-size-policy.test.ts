import assert from 'node:assert/strict';
import test from 'node:test';
import { getDateSizeOptions, normalizeDateScale } from '../lib/date-scale';

test('size options follow the activity and contextual scope', () => {
  assert.deepEqual(getDateSizeOptions('Making pizza'), ['small']);
  assert.deepEqual(getDateSizeOptions('Minecraft together'), ['small']);
  assert.deepEqual(getDateSizeOptions('European holiday'), ['large']);
  assert.deepEqual(getDateSizeOptions('Concert'), ['small', 'medium', 'large']);
  assert.deepEqual(getDateSizeOptions('Concert', 'Local small venue'), ['small']);
  assert.deepEqual(getDateSizeOptions('Concert', 'Overnight in another city'), ['large']);
  assert.equal(normalizeDateScale('Making pizza', '', 'large'), 'small');
  assert.equal(normalizeDateScale('Concert', '', 'medium'), 'medium');
});
