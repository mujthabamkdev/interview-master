import test from 'node:test';
import assert from 'node:assert/strict';
import { GUEST_ANSWER_LIMIT, GUEST_EXPERIENCE_LEVELS, GUEST_QUESTIONS, guestCoverage, guestAnswerExport, validGuestAnswer, validGuestDetails } from '../shared/guest-practice.js';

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

test('guest export preserves exact text and labels draft and missing answers without exporting identity', () => {
  const answer = '  My example\n<script>literal</script>  ';
  const draft = ' unfinished\n草稿 ';
  const exported = guestAnswerExport([answer, ''], draft, 2);
  assert.ok(exported.includes('Answer:\n' + answer));
  assert.ok(exported.includes('Answer (draft, not submitted):\n' + draft));
  assert.equal((exported.match(/empty \/ not answered/g) ?? []).length, 3);
  for (const question of GUEST_QUESTIONS) assert.ok(exported.includes(question.prompt));
  assert.ok(!exported.includes('score:'));
  assert.ok(!exported.includes(details.name));
  assert.equal(guestAnswerExport([]).includes('draft, not submitted'), false);
});

test('guest export retains the full maximum-length candidate answer and draft', () => {
  const saved = 'a'.repeat(GUEST_ANSWER_LIMIT - 2) + '\n ';
  const draft = '草'.repeat(GUEST_ANSWER_LIMIT);
  const text = guestAnswerExport([saved], draft, 1);
  assert.ok(text.includes('Answer:\n' + saved));
  assert.ok(text.includes('Answer (draft, not submitted):\n' + draft));
  assert.equal(text.split(draft).length, 2);
});
