import assert from 'node:assert/strict';
import test from 'node:test';
import { dateCardCover } from '../lib/date-card-covers';

test('two cards with the same preferred cover use different photos', () => {
  const first = dateCardCover('Food', 'Pizza B');
  const secondTitle = 'Pizza E';
  assert.equal(dateCardCover('Food', secondTitle), first);
  assert.notEqual(dateCardCover('Food', secondTitle, first), first);
  assert.equal(dateCardCover('Culture', 'Gallery', first), dateCardCover('Culture', 'Gallery'));
});

test('board-game cards also avoid the last photo', () => {
  const first = dateCardCover('Entertainment', 'Play a board game');
  assert.equal(first, '/date-cards/at-home.webp');
  assert.equal(dateCardCover('At home', 'Board games and tea', first), '/date-cards/at-home-2.webp');
});
