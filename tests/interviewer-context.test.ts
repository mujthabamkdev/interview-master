import test from 'node:test';
import assert from 'node:assert/strict';
import { interviewerPersona, recentInterviewHistory } from '../server/interviewer-context.js';
import type { Assessment, Interview, InterviewerSettings, Profile, RoundType, Turn } from '../shared/types.js';

const profile: Profile = { name: 'Candidate', role: 'Engineer', experience: '3 years', employer: 'Example', stack: ['TypeScript'], markets: [], goal: 'Backend role', targetDate: '', weeklyHours: 4, gaps: [], projects: [], confirmed: true };
const assessment: Assessment = { status: 'assessed', strengths: ['Explained ownership'], improvements: ['State the baseline'], evidence: [{ quote: 'I reduced latency', observation: 'Describes an action' }], nextExercise: '', rubricVersion: 'test' };
const turn = (overrides: Partial<Turn> = {}): Turn => ({ id: 'turn', question: 'What changed?', answer: 'I reduced latency by caching.', at: '2026-12-06', assessment, ...overrides });
const interview = (overrides: Partial<Interview> = {}): Interview => ({ id: 'session', provider: 'codex', round: 'project', mode: 'learn', durationMinutes: 10, createdAt: '2026-12-01', updatedAt: '2026-12-01', status: 'completed', profileSnapshot: profile, turns: [turn()], integrity: [], ...overrides });

test('all rounds have distinct rubric lenses and all stages have distinct seats', () => {
  const rounds: RoundType[] = ['project', 'technical', 'coding', 'writing', 'design', 'behavioral', 'hr'];
  const lenses = [/personal ownership/, /debugging/, /complexity/, /wording/, /capacity/, /personal actions/, /role motivation/];
  rounds.forEach((round, index) => assert.match(interviewerPersona(round, 'learn'), lenses[index]!));
  const stages: InterviewerSettings['stage'][] = ['screen', 'technical', 'behavioral', 'work_sample'];
  const seats = [/recruiter conducting/, /senior practitioner/, /hiring manager/, /practitioner reviewing/];
  stages.forEach((stage, index) => assert.match(interviewerPersona('project', 'learn', { stage, persona: 'neutral', pressure: 'standard' }), seats[index]!));
  assert.equal(new Set(rounds.map(round => interviewerPersona(round, 'learn'))).size, rounds.length);
});

test('personas and pressure alter behavior while maintaining interview boundaries', () => {
  for (const [persona, pattern] of [['supportive', /patient, calm/], ['neutral', /matter-of-fact/], ['probing', /counterexample/]] as const) {
    const result = interviewerPersona('coding', 'learn', { stage: 'technical', persona, pressure: 'relaxed' });
    assert.match(result, pattern);
    assert.match(result, /You are Maya/);
    assert.match(result, /one focused question/);
    assert.match(result, /Keep hints, teaching/);
    assert.match(result, /Never infer accent/);
  }
  for (const [pressure, pattern] of [['relaxed', /allow pauses/], ['standard', /redirect long tangents/], ['timeboxed', /never invent a countdown/]] as const) assert.match(interviewerPersona('technical', 'exam', { stage: 'technical', persona: 'neutral', pressure }), pattern);
  assert.match(interviewerPersona('hr', 'exam'), /Do not reveal hints, prior stored answers/);
  assert.match(interviewerPersona('hr', 'learn'), /separate feedback channel/);
});

test('runtime settings cannot inject candidate text into trusted instructions', () => {
  const result = interviewerPersona('technical', 'learn', { stage: 'INJECT', persona: 'INJECT', pressure: 'INJECT' } as unknown as InterviewerSettings);
  assert.doesNotMatch(result, /INJECT|undefined/);
});

test('history isolates current goal, excludes current session, and retains cross-round newest five', () => {
  const sessions = Array.from({ length: 7 }, (_, i) => interview({ id: `s${i}`, updatedAt: `2026-12-0${i + 1}`, round: i === 6 ? 'behavioral' : 'project' }));
  const originalOrder = sessions.map(item => item.id);
  const result = recentInterviewHistory(profile, [...sessions, interview({ id: 'active', status: 'active' }), interview({ id: 'other', profileSnapshot: { ...profile, goal: 'Different goal' } })], 's5');
  assert.deepEqual(result.map(item => item.sessionId), ['s6', 's4', 's3', 's2', 's1']);
  assert.equal(result[0]!.round, 'behavioral');
  assert.deepEqual(sessions.map(item => item.id), originalOrder);
  for (const change of [{ role: 'Designer' }, { stack: ['Python'] }, { company: 'Other' }, { jobDescription: 'Other duties' }]) assert.deepEqual(recentInterviewHistory({ ...profile, ...change }, sessions), []);
});

test('open sessions provide question topics without unfinished candidate work or private feedback', () => {
  const [result] = recentInterviewHistory(profile, [interview({ status: 'active', mode: 'exam' })]);
  assert.deepEqual(result!.questions, ['What changed?']);
  assert.deepEqual(result!.answers, []);
  assert.deepEqual(result!.strengths, []);
  assert.deepEqual(result!.improvements, []);
});

test('claims keep exact answer excerpts and distinguish assessed, unassessed and assisted evidence', () => {
  const claims = [turn(), turn({ id: 'live', answer: '  My raw\nclaim  ', assessment: undefined }), turn({ id: 'not', assessment: { ...assessment, status: 'not_assessed' } })];
  const [result] = recentInterviewHistory(profile, [interview({ turns: claims })]);
  assert.deepEqual(result!.answers!.map(item => item.assessed), [true, false, false]);
  assert.equal(result!.answers![1]!.answer, '  My raw\nclaim  ');
  assert.ok(result!.answers!.every(item => item.assisted));
  assert.equal(recentInterviewHistory(profile, [interview({ mode: 'exam' })])[0]!.answers![0]!.assisted, false);
  assert.equal(recentInterviewHistory(profile, [interview({ mode: 'exam', integrity: [{ type: 'help', at: '2026-12-06' }] })])[0]!.answers![0]!.assisted, true);
  assert.deepEqual(result!.strengths, ['Explained ownership']);
});

test('skips, controls and empty answers never become evidence; stale or fabricated feedback is excluded', () => {
  const controls = (['repeat', 'wait', 'clarify', 'candidate_question'] as const).map(interviewerAction => turn({ interviewerAction }));
  const [result] = recentInterviewHistory(profile, [interview({ assessment, turns: [...controls, turn({ skipped: true }), turn({ answer: ' ' }), turn({ question: ' ' }), turn({ answer: 'Corrected answer' })] })]);
  assert.equal(result!.answers!.length, 1);
  assert.equal(result!.answers![0]!.assessed, false);
  assert.deepEqual(result!.improvements, []);
  assert.deepEqual(result!.strengths, []);
});

test('history limits questions, answer excerpts and grounded feedback without mutating source', () => {
  const large = interview({ turns: Array.from({ length: 12 }, (_, i) => turn({ id: String(i), question: String(i) + '?'.repeat(1000), answer: 'I reduced latency' + 'x'.repeat(4000), assessment: { ...assessment, improvements: Array.from({ length: 12 }, (_, j) => String(j) + 'x'.repeat(500)) } })) });
  const [result] = recentInterviewHistory(profile, [large]);
  assert.equal(result!.questions.length, 6);
  assert.equal(result!.answers!.length, 3);
  assert.ok(result!.questions.every(value => value.length <= 360));
  assert.ok(result!.answers!.every(value => value.answer.length <= 900));
  assert.equal(result!.improvements.length, 4);
  assert.ok(result!.improvements.every(value => value.length <= 240));
  assert.equal(large.turns.length, 12);
});
