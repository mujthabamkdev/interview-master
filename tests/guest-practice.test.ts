import test from 'node:test';
import assert from 'node:assert/strict';
import { GUEST_ANSWER_LIMIT, GUEST_EXPERIENCE_LEVELS, GUEST_QUESTIONS, guestCoverage, validGuestAnswer, validGuestDetails } from '../shared/guest-practice.js';

const details = { name: 'Sam', role: 'Engineer', experience: GUEST_EXPERIENCE_LEVELS[0] };
test('guest details require three bounded fields and a known experience level', () => {
  assert.equal(validGuestDetails(details), true);
  for (const invalid of [{ name: ' ' }, { name: 'n'.repeat(81) }, { role: ' ' }, { role: 'x' }, { role: 'r'.repeat(101) }, { experience: '' }, { experience: 'invalid' }]) {
    assert.equal(validGuestDetails({ ...details, ...invalid }), false);
  }
});
test('guest answers reject blank and oversized submissions without changing their content', () => {
  assert.equal(validGuestAnswer(' \n\t'), false);
  assert.equal(validGuestAnswer('A'), true);
  assert.equal(validGuestAnswer('a'.repeat(GUEST_ANSWER_LIMIT)), true);
  assert.equal(validGuestAnswer('a'.repeat(GUEST_ANSWER_LIMIT + 1)), false);
});
test('fixed default interview coverage measures only valid answers within five questions', () => {
  assert.equal(GUEST_QUESTIONS.length, 5);
  assert.deepEqual(guestCoverage([]), { answered: 0, total: 5, percent: 0 });
  assert.deepEqual(guestCoverage(['A', ' ', 'B']), { answered: 2, total: 5, percent: 40 });
  assert.deepEqual(guestCoverage(Array(9).fill('A')), { answered: 5, total: 5, percent: 100 });
  assert.equal(guestCoverage(['x'.repeat(GUEST_ANSWER_LIMIT + 1)]).answered, 0);
});
