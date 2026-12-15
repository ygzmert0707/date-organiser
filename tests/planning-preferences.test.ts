import assert from 'node:assert/strict';
import test from 'node:test';
import {
  extractPlanningPreferences,
  isPlanningPreferenceNote,
  PLANNING_PREFERENCE_KEYS,
  PLANNING_PREFERENCE_LABELS,
} from '../lib/planning-preferences';

test('exports stable preference keys and English labels', () => {
  assert.deepEqual(PLANNING_PREFERENCE_KEYS, ['location', 'budget', 'access', 'dietary']);
  assert.deepEqual(PLANNING_PREFERENCE_LABELS, {
    location: 'Location', budget: 'Budget', access: 'Access needs', dietary: 'Dietary needs',
  });
});

test('extracts the shared location, flexible usual budget, and explicit lack of access needs', () => {
  const result = extractPlanningPreferences('Our current location is newcastle city centre, our budget is usually £15–20 but can be flexible, and no access needs');
  assert.deepEqual(result.defaults, {
    location: 'Newcastle city centre', budget: '£15–20, flexible', access: 'No access needs',
  });
  assert.deepEqual(result.current, result.defaults);
});

test('explicit changes update durable defaults', () => {
  assert.deepEqual(extractPlanningPreferences('Budget is now £25 each'), {
    defaults: { budget: '£25 each' }, current: { budget: '£25 each' },
  });
  assert.deepEqual(extractPlanningPreferences("we’ve moved to Durham"), {
    defaults: { location: 'Durham' }, current: { location: 'Durham' },
  });
  assert.deepEqual(extractPlanningPreferences('Our usual budget is £20 each'), {
    defaults: { budget: '£20 each' }, current: { budget: '£20 each' },
  });
});

test('temporary plan qualifiers produce current values without changing defaults', () => {
  const result = extractPlanningPreferences('For this date, our budget is £50 each and we are in York');
  assert.deepEqual(result.defaults, {});
  assert.deepEqual(result.current, { location: 'York', budget: '£50 each' });
  assert.deepEqual(extractPlanningPreferences('Budget is now £25 each for this plan'), {
    defaults: {}, current: { budget: '£25 each' },
  });
  assert.deepEqual(extractPlanningPreferences('£35 tonight', { previousQuestion: 'What is your budget for tonight?' }).defaults, {});
});

test('short budget and location answers need a focused question and only durable questions save defaults', () => {
  assert.deepEqual(extractPlanningPreferences('£20 each', { previousQuestion: 'What is your usual budget?' }), {
    defaults: { budget: '£20 each' }, current: { budget: '£20 each' },
  });
  assert.deepEqual(extractPlanningPreferences('£20 each', { previousQuestion: 'What should we spend tonight?' }), {
    defaults: {}, current: { budget: '£20 each' },
  });
  assert.deepEqual(extractPlanningPreferences('Durham', { previousQuestion: 'Which city are you based in?' }), {
    defaults: {}, current: { location: 'Durham' },
  });
  assert.deepEqual(extractPlanningPreferences('Durham', { previousQuestion: 'Where are you usually based?' }), {
    defaults: { location: 'Durham' }, current: { location: 'Durham' },
  });
  assert.deepEqual(extractPlanningPreferences('£20 each', { previousQuestion: 'Where should we go and what should we spend?' }), {
    defaults: {}, current: {},
  });
  assert.deepEqual(extractPlanningPreferences('What location should I use?'), { defaults: {}, current: {} });
  assert.deepEqual(extractPlanningPreferences('Use different details for this plan.'), { defaults: {}, current: {} });
});

test('review context accepts a terse unambiguous edit and rejects a bare no', () => {
  const review = { budget: '£15 each', access: 'No access needs' };
  assert.deepEqual(extractPlanningPreferences('£25 each', { review }), {
    defaults: { budget: '£25 each' }, current: { budget: '£25 each' },
  });
  assert.deepEqual(extractPlanningPreferences('no access needs', { review }), {
    defaults: { access: 'No access needs' }, current: { access: 'No access needs' },
  });
  assert.deepEqual(extractPlanningPreferences('no', { review }), { defaults: {}, current: {} });
  assert.deepEqual(extractPlanningPreferences('no', { previousQuestion: 'Any access or dietary needs?' }), { defaults: {}, current: {} });
});

test('captures explicit access and dietary accommodations, including Turkish phrases', () => {
  assert.deepEqual(extractPlanningPreferences('We need step-free access and vegetarian food'), {
    defaults: { access: 'Step-free access', dietary: 'Vegetarian food' },
    current: { access: 'Step-free access', dietary: 'Vegetarian food' },
  });
  assert.deepEqual(extractPlanningPreferences('Genelde helal yemek tercih ediyoruz ve erişim ihtiyacımız yok'), {
    defaults: { access: 'No access needs', dietary: 'Helal yemek' },
    current: { access: 'No access needs', dietary: 'Helal yemek' },
  });
});

test('does not record private contact or credential data or medical diagnoses', () => {
  assert.deepEqual(extractPlanningPreferences('Our location is 12 Example Street, Newcastle'), { defaults: {}, current: {} });
  assert.deepEqual(extractPlanningPreferences('I have an autism diagnosis and need quiet venues'), { defaults: {}, current: {} });
  assert.deepEqual(extractPlanningPreferences('Our access needs are because of an autism diagnosis'), { defaults: {}, current: {} });
  assert.deepEqual(extractPlanningPreferences('Our dietary needs are gluten-free; my email is me@example.com'), { defaults: {}, current: {} });
});

test('flags old structured planning notes for review but ignores activity likes', () => {
  assert.equal(isPlanningPreferenceNote('We usually spend £20 each and are based in Durham'), true);
  assert.equal(isPlanningPreferenceNote('No dietary needs'), true);
  assert.equal(isPlanningPreferenceNote('No food allergies reported'), true);
  assert.equal(isPlanningPreferenceNote('No dietary restrictions reported'), true);
  assert.equal(isPlanningPreferenceNote('We have a shellfish allergy.'), true);
  assert.equal(isPlanningPreferenceNote('They like museums, hiking and cosy cafés'), false);
  assert.equal(isPlanningPreferenceNote('She likes vegetarian food'), false);
  assert.equal(isPlanningPreferenceNote('I have an autism diagnosis'), false);
});
