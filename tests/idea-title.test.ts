import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeIdeaTitle } from '../lib/idea-title';

test('normalizes case, accents, Unicode forms and punctuation for duplicate titles', () => {
  assert.equal(normalizeIdeaTitle('  CAFÉ—HOPPING!  '), normalizeIdeaTitle('cafe hopping'));
  assert.equal(normalizeIdeaTitle('A Ｂ-C'), normalizeIdeaTitle('a b c'));
});

test('keeps clearly different activity titles distinct', () => {
  assert.notEqual(normalizeIdeaTitle('Pottery painting'), normalizeIdeaTitle('Painting pottery'));
  assert.notEqual(normalizeIdeaTitle('C++ workshop'), normalizeIdeaTitle('C# workshop'));
  assert.equal(normalizeIdeaTitle('!!!'), normalizeIdeaTitle('!!!'));
  assert.notEqual(normalizeIdeaTitle('!!!'), normalizeIdeaTitle('???'));
});
