import test from 'node:test';
import assert from 'node:assert/strict';
import { rolePacks, selectRolePacks } from '../shared/role-packs.js';

const normalized = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

test('every authored competency has at least two distinct nonempty assessment prompts', () => {
  for (const pack of rolePacks) for (const competency of pack.competencies) {
    assert.ok(competency.questionPrompts.every(prompt => prompt.trim().length > 0), competency.id);
    const unique = new Set(competency.questionPrompts.map(normalized));
    assert.equal(unique.size, competency.questionPrompts.length, `${competency.id}: duplicate prompt`);
    assert.ok(unique.size >= 2, `${competency.id}: needs another distinct assessment item`);
  }
});

// Each new scenario introduces a different decision or failure boundary, rather
// than restating the first prompt with different wording. These content checks
// preserve that authored distinction and the role-specific focus.
const scenarios = [
  ['frontend.accessibility.v1', 'Design a dialog that can be completed using only a keyboard.', /validation error/i, /focus|keyboard/i],
  ['backend.transactions.v1', 'Design an order update when the payment provider is unavailable.', /dispatcher.*crashes/i, /local commit|outbox/i],
  ['platform.overload.v1', 'Your upstream slows down and memory grows. What do you measure and bound first?', /retry.*traffic/i, /recover|recovery/i],
  ['platform.rollout.v1', 'How would you release a new renderer while preserving recovery?', /new.*data format/i, /rollback|old reader/i],
  ['data.query.v1', 'A customer-status query sorts by time and paginates. How would you validate an index?', /skew|uneven/i, /write cost|writes/i],
  ['data.measurement.v1', 'A repeated-question score rose. What evidence would show independent learning?', /missing.*follow-up|follow-up.*missing/i, /denominator|attrition/i],
  ['product.discovery.v1', 'A stakeholder urgently asks for a dashboard. What do you clarify first?', /onboarding/i, /small.*test|small.*experiment/i],
  ['product.experiment.v1', 'How would you evaluate a tutor against generic chat with the same time budget?', /completion/i, /guardrail|stop/i],
  ['behavioral.tradeoffs.v1', 'Describe an architecture disagreement. What was the strongest case for the other option?', /real.*decision/i, /new evidence|changed.*constraint/i],
] as const;

test('added scenarios retain the original first prompt and introduce another applied decision', () => {
  const competencies = rolePacks.flatMap(pack => pack.competencies);
  for (const [id, original, context, decision] of scenarios) {
    const competency = competencies.find(item => item.id === id)!;
    assert.ok(competency, id);
    assert.equal(competency.questionPrompts[0], original, `${id}: preserve original item identity`);
    const applied = competency.questionPrompts[1]!;
    assert.match(applied, context, id);
    assert.match(applied, decision, id);
    assert.equal(competency.version, 'competency-v1');
    assert.equal(competency.rubric.version, 'anchored-v1');
  }
});

test('question bank additions preserve role selection boundaries', () => {
  for (const [role, id] of [['Angular frontend engineer','frontend-angular'], ['Backend engineer','backend'], ['Site reliability SRE','platform'], ['Data analyst','data'], ['Product manager','product'], ['QA Engineer','quality-engineering']] as const) {
    const packs = selectRolePacks({ role, stack: [], goal: '' });
    assert.deepEqual(packs.map(pack => pack.id), [id, 'behavioral','interview-stages']);
  }
});
