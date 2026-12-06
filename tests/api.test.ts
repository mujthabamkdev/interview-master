import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildApp, type AppOptions } from '../server/index.js';
import { VaultStore } from '../server/store.js';
import type { Interview, ModelResult } from '../shared/types.js';
import { encryptBackup, decryptBackup } from '../server/store.js';
import type { GenerateTurnInput } from '../server/providers.js';

const assessment: ModelResult = { question: 'What trade-off did you make?', done: false, assessment: { status: 'assessed', score: 80, confidence: 'medium', strengths: ['Concrete ownership'], improvements: ['Explain trade-offs'], evidence: [{ quote: 'switchMap', observation: 'Names a cancellation operator.' }], nextExercise: 'Demonstrate cancellation with a test.', rubricVersion: 'v1' } };
const opening = async (input: GenerateTurnInput): Promise<ModelResult> => ({question:`For ${input.profile.role}, explain a real technical decision. Conversation ${(input.recentHistory?.length??0)+1}.`,done:false,assessment:{status:'not_assessed',strengths:[],improvements:[],evidence:[],nextExercise:'',rubricVersion:'interview-v1',reason:'No answer submitted.'}});
async function fixture(generate: AppOptions['generate'] = async () => structuredClone(assessment)) {
  const store = new VaultStore(':memory:', Buffer.alloc(32, 3));
  const generatedInputs:GenerateTurnInput[]=[];
  const app = await buildApp({ store, env: { NODE_ENV: 'test' }, generate:input=>{generatedInputs.push(input);return input.turns.length?generate!(input):opening(input);}, staticRoot: false });
  const login = await app.inject({ method: 'POST', url: '/api/auth/local', payload: {} });
  const headers = { authorization: `Bearer ${login.json().accessToken}` };
  const profile = (await app.inject({ url: '/api/profile', headers })).json();
  await app.inject({ method: 'PUT', url: '/api/profile', headers, payload: { ...profile, name:'Test Candidate',role:'Backend Engineer',targetDate:'2027-04-01',weeklyHours:5,confirmed: true } });
  return { app, headers, store, generatedInputs, close: async () => { await app.close(); store.close(); } };
}
const newInterview = { provider: 'codex', round: 'technical', mode: 'learn', durationMinutes: 30 };

test('explicit typing startup recovers unavailable live voice without silently changing normal startup', async () => {
  const f = await fixture();
  try {
    const failedVoice = await f.app.inject({ method: 'POST', url: '/api/interviews', headers: f.headers, payload: { ...newInterview, liveVoice: true } });
    assert.equal(failedVoice.statusCode, 503, failedVoice.body);
    assert.equal(f.generatedInputs.length, 0, 'Failed voice must not silently request a text interview.');
    const recovered = await f.app.inject({ method: 'POST', url: '/api/interviews', headers: f.headers, payload: { ...newInterview, liveVoice: false } });
    assert.equal(recovered.statusCode, 200, recovered.body);
    const saved = recovered.json();
    assert.equal(saved.liveVoice, false);
    assert.equal(saved.round, newInterview.round);
    assert.ok(saved.turns[0].question);
    const answer = await f.app.inject({ method: 'POST', url: `/api/interviews/${saved.id}/turn`, headers: f.headers, payload: { answer: 'I use switchMap to cancel stale requests.', turnId: saved.turns[0].id } });
    assert.equal(answer.statusCode, 200, answer.body);
    assert.equal(answer.json().interview.turns[0].answer, 'I use switchMap to cancel stale requests.');
    const guided = await f.app.inject({ method: 'POST', url: '/api/interviews', headers: f.headers, payload: newInterview });
    assert.equal(guided.statusCode, 200, guided.body);
    assert.equal(guided.json().liveVoice, undefined, 'Existing guided voice startup keeps its mode.');
  } finally { await f.close(); }
});

test('a completed interview recap uses quoted evidence, persists, and is invalidated by transcript corrections', async () => {
  const store = new VaultStore(':memory:', Buffer.alloc(32, 5));
  let calls = 0;
  let afterStart: (() => Promise<unknown>) | undefined;
  const app = await buildApp({
    store, staticRoot: false, env: { NODE_ENV: 'test', INTERVIEW_ANTIGRAVITY_MODEL: 'gemini-4-hydrogen-low' },
    recap: async ({ model, turns }) => {
      assert.equal(model, 'gemini-4-hydrogen-low');
      assert.equal(turns.length, 1, 'Skips are not answer evidence');
      await afterStart?.();
      return { turnId: turns[0]!.turnId, quote: ++calls === 1 ? 'invented evidence' : turns[0]!.answer,
        strength: 'Identifies stale responses.', gap: 'Describe how you test an out-of-order response.',
        example: 'Resolve the newer response first, then resolve the older one. Confirm that the displayed result stays unchanged.' };
    },
  });
  try {
    const login = (await app.inject({ method: 'POST', url: '/api/auth/local' })).json();
    const headers = { authorization: `Bearer ${login.accessToken}` };
    const profile = (await app.inject({ url: '/api/profile', headers })).json();
    const at = new Date().toISOString();
    const round: Interview = {
      id: 'recap-round', round: 'technical', provider: 'codex', mode: 'exam', liveVoice: true, durationMinutes: 30,
      status: 'active', createdAt: at, updatedAt: at, profileSnapshot: profile, integrity: [],
      turns: [{ id: 'answer-one', at, question: 'How would you prevent stale responses?', answer: 'I would cancel the previous request.' },
        { id: 'skip', at, question: 'How would you measure it?', answer: 'I do not know yet.', skipped: true }],
    };
    const save = () => store.put(login.user.id, 'interviews', round.id, round);
    const url = `/api/interviews/${round.id}`;
    const recap = () => app.inject({ method: 'POST', url: `${url}/recap`, headers });
    const get = () => app.inject({ url, headers });
    const correct = (text: string) => app.inject({ method: 'PUT', url: '/api/practice/corrections', headers, payload: { interviewId: round.id, turnId: 'answer-one', text } });
    save();
    assert.equal((await recap()).statusCode, 409);
    assert.equal(calls, 0);
    round.status = 'completed'; save();
    assert.equal((await recap()).statusCode, 422);
    assert.equal((await get()).json().recap, undefined);
    const generated = await recap();
    assert.equal(generated.statusCode, 200, generated.body);
    assert.equal(generated.json().recap.quote, round.turns[0]!.answer);
    assert.equal(generated.json().assessment, undefined, 'A recap does not create a score');
    assert.deepEqual((await recap()).json().recap, (await get()).json().recap);
    assert.equal(calls, 2, 'Cached feedback is reused');
    const passphrase = 'offline-recap-fixture';
    const backup = await app.inject({ method: 'POST', url: '/api/export', headers, payload: { passphrase } });
    assert.equal(backup.statusCode, 200, backup.body);
    assert.deepEqual((await decryptBackup(backup.json(), passphrase) as { interviews: Interview[] }).interviews[0]?.recap, generated.json().recap);
    assert.equal((await correct('I ignored stale responses by checking the request ID.')).statusCode, 200);
    assert.equal((await get()).json().recap, undefined);
    afterStart = async () => {
      assert.equal((await recap()).statusCode, 409, 'Concurrent requests cannot duplicate the model call');
      assert.equal((await correct('I discard results when a newer request ID exists.')).statusCode, 200);
    };
    assert.equal((await recap()).statusCode, 409, 'An edited transcript cannot receive feedback based on stale wording');
    afterStart = undefined;
    const regenerated = await recap();
    assert.equal(regenerated.statusCode, 200, regenerated.body);
    assert.equal(regenerated.json().recap.quote, 'I discard results when a newer request ID exists.');
  } finally { await app.close(); store.close(); }
});

test('first profile read is blank and does not create a preset vault record', async () => {
  const store = new VaultStore(':memory:', Buffer.alloc(32, 9));
  const app = await buildApp({ store, env: { NODE_ENV: 'test' }, staticRoot: false });
  try {
    const login = await app.inject({ method: 'POST', url: '/api/auth/local', payload: {} });
    const headers = { authorization: `Bearer ${login.json().accessToken}` };
    const profile = await app.inject({ url: '/api/profile', headers });
    assert.equal(profile.statusCode, 200);
    assert.equal(profile.json().name, '');
    assert.equal(profile.json().role, '');
    assert.equal(profile.json().weeklyHours, 0);
    assert.equal(profile.json().confirmed, false);
    assert.equal(store.get(login.json().user.id, 'profile', 'main'), undefined, 'Reading a new account must not persist a generated profile.');
    assert.equal((await app.inject({ url: '/api/learning-plan', headers })).json().weeklyMinutes, 0);
  } finally { await app.close(); store.close(); }
});

test('profile edits reject invalid required fields without changing the saved profile', async () => {
  const f = await fixture();
  try {
    const profile = (await f.app.inject({ url: '/api/profile', headers: f.headers })).json();
    for (const patch of [{ name: '' }, { name: '   ' }, { role: '' }, { role: '   ' }, { targetDate: '' }, { targetDate: '2027-02-30' }, { weeklyHours: 0 }, { weeklyHours: 41 }, { weeklyHours: 2.5 }]) {
      const response = await f.app.inject({ method: 'PUT', url: '/api/profile', headers: f.headers, payload: { ...profile, ...patch } });
      assert.equal(response.statusCode, 400, JSON.stringify(patch));
      assert.deepEqual((await f.app.inject({ url: '/api/profile', headers: f.headers })).json(), profile);
    }
    for (const weeklyHours of [1, 40]) {
      const saved = await f.app.inject({ method: 'PUT', url: '/api/profile', headers: f.headers, payload: { ...profile, name: ' QA Owner ', role: ' Senior Engineer ', weeklyHours } });
      assert.equal(saved.statusCode, 200);
      assert.equal(saved.json().name, 'QA Owner');
      assert.equal(saved.json().role, 'Senior Engineer');
      assert.equal(saved.json().weeklyHours, weeklyHours);
    }
  } finally { await f.close(); }
});

test('local sign out revokes the session and sign in reopens the same workspace', async () => {
  const f = await fixture();
  try {
    const profile = (await f.app.inject({ url: '/api/profile', headers: f.headers })).json();
    await f.app.inject({ method: 'PUT', url: '/api/profile', headers: f.headers, payload: { ...profile, name: 'QA Owner' } });
    assert.equal((await f.app.inject({ method: 'POST', url: '/api/auth/logout', headers: f.headers, payload: {} })).statusCode, 200);
    assert.equal((await f.app.inject({ url: '/api/profile', headers: f.headers })).statusCode, 401);
    const login = await f.app.inject({ method: 'POST', url: '/api/auth/local', payload: {} });
    assert.equal(login.statusCode, 200);
    assert.notEqual(`Bearer ${login.json().accessToken}`, f.headers.authorization);
    const restored = await f.app.inject({ url: '/api/profile', headers: { authorization: `Bearer ${login.json().accessToken}` } });
    assert.equal(restored.statusCode, 200);
    assert.equal(restored.json().name, 'QA Owner');
  } finally { await f.close(); }
});

test('profile suggestion source citations persist in the learning plan and idempotent coach replay', async () => {
  const store = new VaultStore(':memory:', Buffer.alloc(32, 4));
  const statement = 'I am targeting a backend engineer role.';
  const app = await buildApp({
    store, env: { NODE_ENV: 'test' }, staticRoot: false,
    coach: async () => ({ reply: 'I captured your current target for review.', profileSuggestions: { role: 'backend engineer role' }, profileSuggestionSources: { role: [statement] }, tasks: [], teachingAction: 'clarify', planDecision: 'keep', planReason: 'No queue change requested.' }),
  });
  try {
    const login = await app.inject({ method: 'POST', url: '/api/auth/local', payload: {} });
    const headers = { authorization: `Bearer ${login.json().accessToken}` };
    const current = (await app.inject({ url: '/api/profile', headers })).json();
    assert.equal((await app.inject({ method: 'PUT', url: '/api/profile', headers, payload: { ...current, name: 'Candidate', role: 'Backend Engineer', targetDate: '2027-04-01', weeklyHours: 5, confirmed: true } })).statusCode, 200);
    const payload = { provider: 'codex', message: statement, requestId: 'profile-citation-replay' };
    const first = await app.inject({ method: 'POST', url: '/api/coach', headers, payload });
    assert.equal(first.statusCode, 200, first.body);
    assert.deepEqual(first.json().profileSuggestionSources, { role: [statement] });
    const replay = await app.inject({ method: 'POST', url: '/api/coach', headers, payload });
    assert.deepEqual(replay.json().profileSuggestionSources, { role: [statement] });
    assert.deepEqual((await app.inject({ url: '/api/learning-plan', headers })).json().profileSuggestionSources, { role: [statement] });
    const confirmed = (await app.inject({ url: '/api/profile', headers })).json();
    await app.inject({ method: 'PUT', url: '/api/profile', headers, payload: { ...confirmed, confirmed: true } });
    assert.deepEqual((await app.inject({ url: '/api/learning-plan', headers })).json().profileSuggestionSources, {}, 'Confirming the profile clears stale review citations.');
  } finally { await app.close(); store.close(); }
});


test('API requires auth and rejects arbitrary origins and DNS rebinding hosts', async () => {
  const f = await fixture();
  try {
    assert.equal((await f.app.inject('/api/profile')).statusCode, 401);
    const encodedApi = await f.app.inject('/%61pi/profile');
    assert.equal(encodedApi.statusCode, 401, 'Encoded API prefixes must not bypass authentication.');
    assert.equal(encodedApi.headers['cache-control'], 'no-store', 'Encoded API paths must retain API cache policy.');
    assert.equal((await f.app.inject({ url: '/api/config', headers: { origin: 'https://evil.example' } })).statusCode, 403);
    assert.equal((await f.app.inject({ url: '/api/health', headers: { host: 'evil.example:4318' } })).statusCode, 403);
    assert.equal((await f.app.inject({ url: '/api/config', headers: { origin: 'http://localhost:4200' } })).statusCode, 200);
    assert.equal((await f.app.inject({ url: '/api/profile', headers: f.headers })).statusCode, 200);
    assert.equal((await f.app.inject('/api/curriculum')).statusCode, 401);
    assert.equal((await f.app.inject({ url: '/api/curriculum', headers: f.headers })).json().length, 40);
    assert.equal((await f.app.inject('/api/learning-plan')).statusCode, 401);
    const plan = (await f.app.inject({ url: '/api/learning-plan', headers: f.headers })).json();
    assert.equal(plan.completedInterviews, 0);
    assert.equal(plan.recommended.length, 0);
    assert.equal(plan.weeklyMinutes, 300);
  } finally { await f.close(); }
});

test('session creation requires confirmation and uses the generated opening with prior context', async () => {
  let calls = 0;
  const f = await fixture(async () => { calls++; return structuredClone(assessment); });
  try {
    const profile = (await f.app.inject({ url: '/api/profile', headers: f.headers })).json();
    await f.app.inject({ method: 'PUT', url: '/api/profile', headers: f.headers, payload: { ...profile, confirmed: false } });
    assert.equal((await f.app.inject({ method: 'POST', url: '/api/interviews', headers: f.headers, payload: newInterview })).statusCode, 409);
    await f.app.inject({ method: 'PUT', url: '/api/profile', headers: f.headers, payload: { ...profile, role: 'Senior Backend Engineer', stack: ['Node.js', 'SQL'], gaps: ['event-loop ordering'], goal: 'Explain backend execution ordering', confirmed: true } });
    const first = (await f.app.inject({ method: 'POST', url: '/api/interviews', headers: f.headers, payload: newInterview })).json();
    const second = (await f.app.inject({ method: 'POST', url: '/api/interviews', headers: f.headers, payload: newInterview })).json();
    assert.match(first.turns[0].question,/Senior Backend Engineer/);
    assert.match(second.turns[0].question,/Conversation 2/);
    assert.notEqual(first.turns[0].question, second.turns[0].question);
    assert.equal(calls, 0);
  } finally { await f.close(); }
});

test('interviewer actions preserve clarifications, evidence and deliberate stage settings across turns', async () => {
  let evaluations = 0;
  const f = await fixture(async input => {
    evaluations++;
    if (evaluations === 1) return {
      question: 'Would you like the question repeated or rephrased?', done: false, interviewerAction: 'clarify',
      assessment: { status: 'not_assessed', strengths: [], improvements: [], evidence: [], nextExercise: '', rubricVersion: 'interview-v1', reason: 'Clarification is not an answer to score.' },
    };
    if (evaluations === 2) return {
      question: 'What else would you like to know before answering?', done: false, interviewerAction: 'candidate_question',
      assessment: { status: 'not_assessed', strengths: [], improvements: [], evidence: [], nextExercise: '', rubricVersion: 'interview-v1', reason: 'A candidate question is not an answer to score.' },
    };
    const answer = input.turns.at(-1)!.answer!;
    return { question: 'A stricter latency budget is now required. What would you change?', done: false, interviewerAction: 'constraint_change',
      assessment: { ...structuredClone(assessment.assessment), evidence: [{ quote: answer, observation: 'Candidate named a mitigation and a validation measure.' }] } };
  });
  try {
    const settings = { stage: 'work_sample', persona: 'probing', pressure: 'timeboxed' };
    const created = await f.app.inject({ method: 'POST', url: '/api/interviews', headers: f.headers, payload: { ...newInterview, settings } });
    assert.equal(created.statusCode, 200, created.body);
    const firstTurn = await f.app.inject({ method: 'POST', url: `/api/interviews/${created.json().id}/turn`, headers: f.headers, payload: { answer: 'Please repeat the prompt.' } });
    assert.equal(firstTurn.statusCode, 200, firstTurn.body);
    assert.equal(firstTurn.json().interview.turns[0].assessment.status, 'not_assessed');
    assert.equal(firstTurn.json().interview.turns[1].interviewerAction, 'clarify');
    assert.equal(firstTurn.json().interview.settings.pressure, 'timeboxed');
    const candidateQuestion = await f.app.inject({ method: 'POST', url: `/api/interviews/${created.json().id}/turn`, headers: f.headers, payload: { answer: 'Could I ask how the latency budget is measured?' } });
    assert.equal(candidateQuestion.statusCode, 200, candidateQuestion.body);
    assert.equal(candidateQuestion.json().interview.turns[1].interviewerAction, 'candidate_question');
    assert.equal(candidateQuestion.json().interview.turns[1].assessment.status, 'not_assessed');
    assert.equal(candidateQuestion.json().interview.turns[1].assessment.score, undefined);
    const thirdTurn = await f.app.inject({ method: 'POST', url: `/api/interviews/${created.json().id}/turn`, headers: f.headers, payload: { answer: 'I would shed noncritical work and measure the p99 latency.' } });
    assert.equal(thirdTurn.statusCode, 200, thirdTurn.body);
    assert.equal(thirdTurn.json().interview.turns[2].interviewerAction, 'constraint_change');
    assert.equal(thirdTurn.json().interview.turns[0].answer, 'Please repeat the prompt.');
    assert.equal(thirdTurn.json().interview.turns[2].assessment.evidence[0].quote, 'I would shed noncritical work and measure the p99 latency.');
  } finally { await f.close(); }
});

for (const mode of ['learn', 'exam'] as const) {
  test(`${mode} conversational turns preserve history without consuming answer quota or creating evidence`, async () => {
    let calls = 0;
    const actions = ['repeat', 'wait', 'clarify', 'candidate_question'] as const;
    const f = await fixture(async input => {
      calls++;
      if (calls <= 24) return { question: 'Take your time. What would you like clarified?', done: false, interviewerAction: actions[(calls - 1) % actions.length], assessment: { status: 'not_assessed', strengths: [], improvements: [], evidence: [], nextExercise: '', rubricVersion: 'v1', reason: 'Conversational request.' } };
      return structuredClone(assessment);
    });
    try {
      const created = (await f.app.inject({ method: 'POST', url: '/api/interviews', headers: f.headers, payload: { ...newInterview, mode } })).json();
      let interview = created;
      for (let i = 0; i < 24; i++) {
        const turnId = interview.turns.at(-1).id;
        const payload = { answer: `Please clarify the prompt ${i}.`, turnId };
        const response = await f.app.inject({ method: 'POST', url: `/api/interviews/${created.id}/turn`, headers: f.headers, payload });
        assert.equal(response.statusCode, 200, response.body);
        interview = response.json().interview;
        assert.equal(interview.status, 'active', `Conversation ${i + 1} must not exhaust substantive answers.`);
        const replay = await f.app.inject({ method: 'POST', url: `/api/interviews/${created.id}/turn`, headers: f.headers, payload });
        assert.equal(replay.statusCode, 200);
        assert.equal(calls, i + 1, 'A keyed conversational replay must not call the provider again.');
      }
      assert.equal(interview.turns.length, 25);
      assert.equal(interview.turns[0].answer, 'Please clarify the prompt 0.');
      const evidence = (await f.app.inject({ url: '/api/learner-evidence', headers: f.headers })).json().backup;
      assert.equal(evidence.attempts.length, 0);
      assert.equal(evidence.observations.length, 0);
      for (let i = 0; i < 20; i++) {
        const response = await f.app.inject({ method: 'POST', url: `/api/interviews/${created.id}/turn`, headers: f.headers, payload: { answer: `I use switchMap to cancel work ${i}.`, turnId: interview.turns.at(-1).id } });
        assert.equal(response.statusCode, 200, response.body);
        interview = response.json().interview;
        assert.equal(interview.status, i === 19 ? 'completed' : 'active');
      }
      assert.equal(interview.turns.length, 44);
      // Longer conversational transcripts must remain portable through backup validation.
      const passphrase = 'conversation-backup-passphrase';
      const backup = await f.app.inject({ method: 'POST', url: '/api/export', headers: f.headers, payload: { passphrase } });
      assert.equal(backup.statusCode, 200, backup.body);
      const restored = await f.app.inject({ method: 'POST', url: '/api/import', headers: f.headers, payload: { passphrase, backup: backup.json() } });
      assert.equal(restored.statusCode, 200, restored.body);

      const finalEvidence = (await f.app.inject({ url: '/api/learner-evidence', headers: f.headers })).json().backup;
      assert.equal(finalEvidence.observations.length, 20);
      assert.equal(finalEvidence.attempts.length, 20);
      assert.ok(finalEvidence.attempts.every((item: any) => item.candidateResponse.includes('switchMap')));
    } finally { await f.close(); }
  });
}

test('timebox completion retains a conversational classification without learner evidence', async () => {
  const f = await fixture(async () => ({ question: 'Take a moment to think.', done: false, interviewerAction: 'wait', assessment: { status: 'not_assessed', strengths: [], improvements: [], evidence: [], nextExercise: '', rubricVersion: 'v1', reason: 'Thinking time requested.' } }));
  try {
    const created = (await f.app.inject({ method: 'POST', url: '/api/interviews', headers: f.headers, payload: { ...newInterview, durationMinutes: 5, settings: { stage: 'technical', persona: 'neutral', pressure: 'timeboxed' } } })).json();
    const response = await f.app.inject({ method: 'POST', url: `/api/interviews/${created.id}/turn`, headers: f.headers, payload: { answer: 'Give me a moment.', elapsedSeconds: 300 } });
    assert.equal(response.statusCode, 200, response.body);
    assert.equal(response.json().interview.status, 'completed');
    assert.equal(response.json().interview.turns[0].interviewerAction, 'wait');
    const evidence = (await f.app.inject({ url: '/api/learner-evidence', headers: f.headers })).json().backup;
    assert.equal(evidence.attempts.length, 0);
    assert.equal(evidence.observations.length, 0);
  } finally { await f.close(); }
});

test('a failed substantive answer after clarification stays retryable and remains evidence on completion', async () => {
  let calls = 0;
  const f = await fixture(async () => {
    calls++;
    if (calls === 1) return { question: 'Please explain your cancellation choice.', done: false, interviewerAction: 'clarify', assessment: { status: 'not_assessed', strengths: [], improvements: [], evidence: [], nextExercise: '', rubricVersion: 'v1', reason: 'Clarification requested.' } };
    if (calls === 2) throw new Error('Fixture failure');
    return { ...structuredClone(assessment), question: '', done: true, interviewerAction: 'finish' };
  });
  try {
    const created = (await f.app.inject({ method: 'POST', url: '/api/interviews', headers: f.headers, payload: newInterview })).json();
    const clarification = (await f.app.inject({ method: 'POST', url: `/api/interviews/${created.id}/turn`, headers: f.headers, payload: { answer: 'Please clarify.' } })).json().interview;
    const payload = { answer: 'I use switchMap for cancellation.', turnId: clarification.turns.at(-1).id };
    const failed = await f.app.inject({ method: 'POST', url: `/api/interviews/${created.id}/turn`, headers: f.headers, payload });
    assert.ok(failed.json().recoverableError);
    assert.equal(failed.json().interview.turns.at(-1).interviewerAction, undefined, 'A failed answer must not inherit the prior clarification classification.');
    const retried = await f.app.inject({ method: 'POST', url: `/api/interviews/${created.id}/turn`, headers: f.headers, payload });
    assert.equal(retried.json().interview.status, 'completed');
    const evidence = (await f.app.inject({ url: '/api/learner-evidence', headers: f.headers })).json().backup;
    assert.equal(evidence.attempts.length, 1);
    assert.equal(evidence.attempts[0].candidateResponse, payload.answer);
  } finally { await f.close(); }
});

test('skipping a question is saved as not knowing, never scored, and advances with a dynamic follow-up', async () => {
  const f=await fixture(async input=>{
    assert.equal(input.skippedTurn,true);
    assert.equal(input.turns.at(-1)?.answer,"I don't know the answer.");
    return {question:'Which part of this system would you investigate first, and why?',done:false,interviewerAction:'ask',assessment:{status:'not_assessed',strengths:[],improvements:[],evidence:[],nextExercise:'',rubricVersion:'interview-v1',reason:'A skipped answer is not evidence.'}};
  });
  try{
    const created=(await f.app.inject({method:'POST',url:'/api/interviews',headers:f.headers,payload:newInterview})).json();
    const response=await f.app.inject({method:'POST',url:`/api/interviews/${created.id}/turn`,headers:f.headers,payload:{answer:"I don't know the answer.",skip:true,turnId:created.turns[0].id}});
    assert.equal(response.statusCode,200,response.body);
    const turn=response.json().interview.turns[0];
    assert.equal(turn.skipped,true);
    assert.equal(turn.assessment.status,'not_assessed');
    assert.equal(turn.assessment.score,undefined);
    assert.equal(response.json().interview.turns[1].question,'Which part of this system would you investigate first, and why?');
    assert.equal((await f.app.inject({url:'/api/learner-evidence',headers:f.headers})).json().backup.attempts.length,0);
  }finally{await f.close();}
});

test('discarding an interview removes its saved session and associated interview evidence',async()=>{
 const f=await fixture();
 try{
  const created=(await f.app.inject({method:'POST',url:'/api/interviews',headers:f.headers,payload:newInterview})).json();
  const discarded=await f.app.inject({method:'POST',url:`/api/interviews/${created.id}/discard`,headers:f.headers,payload:{}});
  assert.equal(discarded.statusCode,200,discarded.body);
  assert.deepEqual((await f.app.inject({url:'/api/interviews',headers:f.headers})).json(),[]);
  assert.equal((await f.app.inject({method:'GET',url:`/api/interviews/${created.id}`,headers:f.headers})).statusCode,404);
  const second=(await f.app.inject({method:'POST',url:'/api/interviews',headers:f.headers,payload:newInterview})).json();
  const deleted=await f.app.inject({method:'DELETE',url:`/api/interviews/${second.id}`,headers:f.headers});
  assert.equal(deleted.statusCode,200,deleted.body);
  assert.deepEqual((await f.app.inject({url:'/api/interviews',headers:f.headers})).json(),[]);
 }finally{await f.close();}
});

test('work-sample interviews attach only an owner-owned saved revision to interviewer context', async () => {
  const owner=await fixture(),other=await fixture();
  try {
    const artifactPayload={taskId:'signals',kind:'code',content:{code:'function reconcile(key) { return key; }'}};
    const saved=await owner.app.inject({method:'POST',url:'/api/practice/artifacts',headers:owner.headers,payload:artifactPayload});
    assert.equal(saved.statusCode,200,saved.body);
    const settings={stage:'work_sample',persona:'probing',pressure:'timeboxed'};
    const inaccessible=await other.app.inject({method:'POST',url:'/api/interviews',headers:other.headers,payload:{...newInterview,settings,artifactId:saved.json().id}});
    assert.equal(inaccessible.statusCode,404,'Artifact IDs cannot be used across owners.');
    assert.equal((await other.app.inject({method:'POST',url:'/api/interviews',headers:other.headers,payload:{...newInterview,artifactId:saved.json().id}})).statusCode,400,'An artifact can only be attached in a work-sample discussion.');
    const created=await owner.app.inject({method:'POST',url:'/api/interviews',headers:owner.headers,payload:{...newInterview,settings,artifactId:saved.json().id}});
    assert.equal(created.statusCode,200,created.body);
    assert.equal(created.json().workSample.contentHash,saved.json().contentHash);
    assert.equal(owner.generatedInputs[0]?.workSample?.contentHash,saved.json().contentHash);
    const answered=await owner.app.inject({method:'POST',url:`/api/interviews/${created.json().id}/turn`,headers:owner.headers,payload:{answer:'I chose a stable key so retries can be reconciled.'}});
    assert.equal(answered.statusCode,200,answered.body);
    assert.equal(owner.generatedInputs.at(-1)?.workSample?.taskId,'signals');
    assert.equal(owner.generatedInputs.at(-1)?.workSample?.contentHash,saved.json().contentHash);
    assert.equal(answered.json().interview.workSample.contentHash,saved.json().contentHash,'The interview retains its attached revision as evidence.');
    await owner.app.inject({method:'POST',url:`/api/interviews/${created.json().id}/complete`,headers:owner.headers,payload:{}});
    const passphrase='separate portable work sample archive phrase';
    const backup=(await owner.app.inject({method:'POST',url:'/api/export',headers:owner.headers,payload:{passphrase}})).json();
    assert.equal((await other.app.inject({method:'POST',url:'/api/import',headers:other.headers,payload:{passphrase,backup}})).statusCode,200);
    const restored=(await other.app.inject({url:'/api/interviews',headers:other.headers})).json();
    assert.equal(restored[0].workSample.contentHash,saved.json().contentHash,'Portable encrypted restore retains the interview artifact snapshot.');
  } finally { await owner.close(); await other.close(); }
});

test('cancellation aborts the provider and a late result cannot overwrite the saved unassessed answer', async () => {
  let markStarted!: () => void;
  const started = new Promise<void>(resolve => { markStarted = resolve; });
  let finish!: (value: ModelResult) => void;
  let signal: AbortSignal | undefined;
  let calls = 0;
  const f = await fixture(async input => {
    if (++calls > 1) return structuredClone(assessment);
    signal = input.signal;
    markStarted();
    return new Promise<ModelResult>(resolve => { finish = resolve; });
  });
  try {
    const created = (await f.app.inject({ method: 'POST', url: '/api/interviews', headers: f.headers, payload: newInterview })).json();
    const pending = f.app.inject({ method: 'POST', url: `/api/interviews/${created.id}/turn`, headers: f.headers, payload: { answer: 'I used switchMap.' } }).then(response => response);
    await started;
    const cancel = await f.app.inject({ method: 'POST', url: `/api/interviews/${created.id}/cancel`, headers: f.headers });
    assert.equal(cancel.statusCode, 200);
    assert.equal(cancel.json().cancelled, true);
    assert.equal(signal?.aborted, true);
    assert.equal(cancel.json().interview.turns[0].answer, 'I used switchMap.');
    assert.equal(cancel.json().interview.turns[0].assessment.status, 'not_assessed');
    finish(structuredClone(assessment));
    const late = (await pending).json();
    assert.match(late.recoverableError, /cancelled/i);
    const saved = (await f.app.inject({ url: `/api/interviews/${created.id}`, headers: f.headers })).json();
    assert.equal(saved.turns.length, 1);
    assert.equal(saved.turns[0].assessment.score, undefined);
    const retry = (await f.app.inject({ method: 'POST', url: `/api/interviews/${created.id}/turn`, headers: f.headers, payload: { answer: 'I used switchMap.' } })).json();
    assert.equal(retry.interview.turns[0].assessment.score, 80);
    assert.equal((await f.app.inject({ method: 'POST', url: `/api/interviews/${created.id}/cancel`, headers: f.headers })).json().cancelled, false);
  } finally { await f.close(); }
});

test('a profile change during interview assessment preserves the answer without stale scoring or tasks', async () => {
  let entered!: () => void, finish!: (value: ModelResult) => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const pending = new Promise<ModelResult>(resolve => { finish = resolve; });
  const answer = 'I used switchMap to cancel stale requests.';
  const f = await fixture(async () => { entered(); return pending; });
  try {
    const created = await f.app.inject({ method: 'POST', url: '/api/interviews', headers: f.headers, payload: newInterview });
    const interview = created.json();
    const assessment = f.app.inject({ method: 'POST', url: `/api/interviews/${interview.id}/turn`, headers: f.headers, payload: { answer } });
    await started;
    const profile = (await f.app.inject({ url: '/api/profile', headers: f.headers })).json();
    assert.equal((await f.app.inject({ method: 'PUT', url: '/api/profile', headers: f.headers, payload: { ...profile, goal: 'Prepare for platform reliability interviews' } })).statusCode, 200);
    finish({ question: 'What would you test next?', done: false, assessment: { status:'assessed',score:80,confidence:'medium',strengths:['Names a cancellation boundary.'],improvements:[],evidence:[{quote:answer,observation:'Names a cancellation boundary.'}],nextExercise:'Test cancellation.',rubricVersion:'interview-v1' } });
    const response = await assessment;
    assert.equal(response.statusCode, 409);
    const saved = (await f.app.inject({ url: `/api/interviews/${interview.id}`, headers: f.headers })).json();
    assert.equal(saved.turns[0].answer, answer);
    assert.equal(saved.turns[0].assessment.status, 'not_assessed');
    assert.equal(saved.turns[0].assessment.score, undefined);
    assert.deepEqual((await f.app.inject({ url:'/api/tasks',headers:f.headers })).json(),[]);
  } finally { finish?.(structuredClone(assessment)); await f.close(); }
});

test('an interview started on an older profile saves its new answer without requesting stale assessment', async () => {
  let calls=0;
  const f=await fixture(async()=>{calls++;return structuredClone(assessment);});
  try {
    const created=await f.app.inject({method:'POST',url:'/api/interviews',headers:f.headers,payload:newInterview});
    const interview=created.json(),profile=(await f.app.inject({url:'/api/profile',headers:f.headers})).json();
    await f.app.inject({method:'PUT',url:'/api/profile',headers:f.headers,payload:{...profile,goal:'Prepare for platform reliability interviews'}});
    const response=await f.app.inject({method:'POST',url:`/api/interviews/${interview.id}/turn`,headers:f.headers,payload:{answer:'I reconciled the request by its stable key.'}});
    assert.equal(response.statusCode,409);
    assert.match(response.json().error,/saved without an assessment/);
    const saved=(await f.app.inject({url:`/api/interviews/${interview.id}`,headers:f.headers})).json();
    assert.equal(saved.turns[0].answer,'I reconciled the request by its stable key.');
    assert.equal(saved.turns[0].assessment.status,'not_assessed');
    assert.equal(calls,0,'Stale assessment generation is skipped.');
  } finally {await f.close();}
});

test('active exams withhold feedback on every response and defer exercises until completion', async () => {
  const f = await fixture();
  try {
    const created = (await f.app.inject({ method: 'POST', url: '/api/interviews', headers: f.headers, payload: { ...newInterview, mode: 'exam' } })).json();
    const turn = (await f.app.inject({ method: 'POST', url: `/api/interviews/${created.id}/turn`, headers: f.headers, payload: { answer: 'I used switchMap.' } })).json();
    assert.equal(turn.interview.turns[0].assessment, undefined);
    assert.equal(turn.interview.assessment, undefined);
    const detail = (await f.app.inject({ url: `/api/interviews/${created.id}`, headers: f.headers })).json();
    assert.equal(detail.turns[0].assessment, undefined);
    const list = (await f.app.inject({ url: '/api/interviews', headers: f.headers })).json();
    assert.equal(list[0].turns[0].assessment, undefined);
    const integrity = (await f.app.inject({ method: 'POST', url: `/api/interviews/${created.id}/integrity`, headers: f.headers, payload: { type: 'focus_lost' } })).json();
    assert.equal(integrity.turns[0].assessment, undefined);
    const cancelled = (await f.app.inject({ method: 'POST', url: `/api/interviews/${created.id}/cancel`, headers: f.headers })).json();
    assert.equal(cancelled.interview.turns[0].assessment, undefined);
    const progress = (await f.app.inject({ method: 'POST', url: `/api/interviews/${created.id}/save-progress`, headers: f.headers, payload: { elapsedSeconds: 91, draft: 'A private draft for the next question.' } })).json();
    assert.equal(progress.interview.draft, 'A private draft for the next question.');
    assert.equal(progress.interview.elapsedSeconds, 91);
    assert.equal(progress.interview.turns[0].assessment, undefined);
    assert.equal(progress.interview.assessment, undefined);
    assert.equal((await f.app.inject({ url: '/api/tasks', headers: f.headers })).json().length, 0);
    assert.equal((await f.app.inject({ url: '/api/learning-plan', headers: f.headers })).json().signals.length, 0);
    assert.equal((await f.app.inject({ method: 'POST', url: '/api/export', headers: f.headers, payload: { passphrase: 'a long backup passphrase' } })).statusCode, 409);
    const complete = (await f.app.inject({ method: 'POST', url: `/api/interviews/${created.id}/complete`, headers: f.headers })).json();
    assert.equal(complete.turns[0].assessment.score, 80);
    const completedEvidence=(await f.app.inject({url:'/api/learner-evidence',headers:f.headers})).json();
    assert.equal(completedEvidence.backup.attempts.length,1,'Manual exam completion releases its saved answer into shared learner evidence.');
    assert.equal(completedEvidence.backup.observations.length,1);
    assert.equal(completedEvidence.backup.observations[0].uncertainty,'low','Medium-confidence assessment cannot be recorded as certain mastery evidence.');
    const passphrase='exam evidence backup passphrase';
    const backup=(await f.app.inject({method:'POST',url:'/api/export',headers:f.headers,payload:{passphrase}})).json();
    const restored=await decryptBackup(backup,passphrase) as {learnerEvidence:{observations:unknown[];attempts:unknown[]}};
    assert.equal(restored.learnerEvidence.observations.length,1,'Manual completion evidence is retained in encrypted backup.');
    assert.equal(restored.learnerEvidence.attempts.length,1);
    const tasks = (await f.app.inject({ url: '/api/tasks', headers: f.headers })).json();
    assert.equal(tasks.length, 1);
    assert.equal(tasks[0].sessionId, created.id, 'New interview exercises lead the learning queue.');
    assert.ok(tasks.some((task: { sessionId?: string }) => task.sessionId === created.id));
    assert.equal((await f.app.inject({ url: '/api/learning-plan', headers: f.headers })).json().completedInterviews, 1);
  } finally { await f.close(); }
});

test('draft progress returns the persisted round for resume and never decreases elapsed time', async () => {
  const f = await fixture();
  try {
    const created = (await f.app.inject({ method: 'POST', url: '/api/interviews', headers: f.headers, payload: newInterview })).json();
    const url = `/api/interviews/${created.id}/save-progress`;
    const progress = await f.app.inject({ method: 'POST', url, headers: f.headers, payload: { elapsedSeconds: 120, draft: 'My explanation before pausing.' } });
    assert.equal(progress.statusCode, 200);
    assert.equal(progress.json().interview.id, created.id);
    assert.equal(progress.json().interview.draft, 'My explanation before pausing.');
    const later = (await f.app.inject({ method: 'POST', url, headers: f.headers, payload: { elapsedSeconds: 60, draft: 'Revised draft.' } })).json();
    assert.equal(later.interview.elapsedSeconds, 120);
    const resumed = (await f.app.inject({ url: `/api/interviews/${created.id}`, headers: f.headers })).json();
    assert.equal(resumed.draft, 'Revised draft.');
    await f.app.inject({ method: 'POST', url: `/api/interviews/${created.id}/complete`, headers: f.headers });
    assert.equal((await f.app.inject({ method: 'POST', url, headers: f.headers, payload: { elapsedSeconds: 130, draft: 'Too late.' } })).statusCode, 409);
  } finally { await f.close(); }
});

test('interviews persist evidence-based assessments and create the next exercise', async () => {
  const f = await fixture();
  try {
    const created = await f.app.inject({ method: 'POST', url: '/api/interviews', headers: f.headers, payload: newInterview });
    assert.equal(created.statusCode, 200);
    const interview = created.json();
    assert.equal(interview.turns.length, 1);
    assert.equal(interview.turns[0].assessment, undefined);
    const response = await f.app.inject({ method: 'POST', url: `/api/interviews/${interview.id}/turn`, headers: f.headers, payload: { answer: 'I used switchMap to cancel stale requests.' } });
    assert.equal(response.statusCode, 200);
    assert.equal(response.json().interview.turns[0].assessment.score, 80);
    assert.equal(response.json().interview.turns.length, 2);
    const tasks = await f.app.inject({ url: '/api/tasks', headers: f.headers });
    assert.equal(tasks.json().length, 1);
    assert.ok(tasks.json().some((task: { sessionId?: string }) => task.sessionId === interview.id));
    const evidence = (await f.app.inject({ url: '/api/learner-evidence', headers: f.headers })).json();
    assert.equal(evidence.backup.attempts.length, 1, 'Interview answers are recorded as durable attempts.');
    assert.equal(evidence.backup.observations.length, 1, 'Interview assessments feed the shared evidence model.');
    assert.equal(evidence.backup.observations[0].sourceIds.includes(interview.id), true);
    assert.equal(evidence.state.competencies[0].mastery, 'not-established', 'One interview item cannot establish retained competence.');
  } finally { await f.close(); }
});

test('provider failures preserve answers without scores and support retry', async () => {
  let calls = 0;
  const f = await fixture(async () => { if (++calls === 1) throw new Error('CLI unavailable'); return structuredClone(assessment); });
  try {
    const created = await f.app.inject({ method: 'POST', url: '/api/interviews', headers: f.headers, payload: newInterview });
    const url = `/api/interviews/${created.json().id}/turn`;
    const request = { method: 'POST' as const, url, headers: f.headers, payload: { answer: 'I used switchMap.' } };
    const failed = (await f.app.inject(request)).json();
    assert.ok(failed.recoverableError);
    assert.equal(failed.interview.turns[0].answer, 'I used switchMap.');
    assert.equal(failed.interview.turns[0].assessment.status, 'not_assessed');
    assert.equal(failed.interview.turns[0].assessment.score, undefined);
    const retry = (await f.app.inject(request)).json();
    assert.equal(retry.recoverableError, undefined);
    assert.equal(retry.interview.turns.length, 2);
  } finally { await f.close(); }
});

test('unsupported evidence is never promoted to an assessed score', async () => {
  const f = await fixture();
  try {
    const created = await f.app.inject({ method: 'POST', url: '/api/interviews', headers: f.headers, payload: newInterview });
    const failed = (await f.app.inject({ method: 'POST', url: `/api/interviews/${created.json().id}/turn`, headers: f.headers, payload: { answer: 'I do not know yet.' } })).json();
    assert.equal(failed.interview.turns[0].assessment.status, 'not_assessed');
    assert.equal(failed.interview.turns[0].assessment.score, undefined);
  } finally { await f.close(); }
});

test('backup import validates records and deletion removes stored user data', async () => {
  const f = await fixture();
  try {
    const passphrase = 'a long backup passphrase';
    const envelope = (await f.app.inject({ method: 'POST', url: '/api/export', headers: f.headers, payload: { passphrase } })).json();
    assert.equal(envelope.algorithm, 'AES-256-GCM');
    assert.equal(JSON.stringify(envelope).includes('resumeText'), false);
    const backup = await decryptBackup(envelope, passphrase) as { profile: { name: string } };
    backup.profile.name = 'Restored owner';
    const updated = await encryptBackup(backup, passphrase);
    assert.equal((await f.app.inject({ method: 'POST', url: '/api/import', headers: f.headers, payload: { passphrase, backup: updated } })).statusCode, 200);
    assert.equal((await f.app.inject({ url: '/api/profile', headers: f.headers })).json().name, 'Restored owner');
    assert.equal((await f.app.inject({ method: 'POST', url: '/api/import', headers: f.headers, payload: { passphrase: 'wrong passphrase', backup: updated } })).statusCode, 400);
    assert.equal((await f.app.inject({ method: 'POST', url: '/api/import', headers: f.headers, payload: { passphrase, backup: await encryptBackup({ version: 1, profile: {} }, passphrase) } })).statusCode, 400);
    assert.equal((await f.app.inject({ method: 'DELETE', url: '/api/data', headers: f.headers })).statusCode, 200);
    assert.deepEqual((await f.app.inject({ url: '/api/interviews', headers: f.headers })).json(), []);
    assert.notEqual((await f.app.inject({ url: '/api/profile', headers: f.headers })).json().name, 'Restored owner');
    assert.equal((await f.app.inject({ method: 'POST', url: '/api/interviews', headers: f.headers, payload: newInterview })).statusCode, 409);
  } finally { await f.close(); }
});

test('encrypted backup restores profile, completed interview, and tasks into a clean vault', async () => {
  const source = await fixture();
  const target = await fixture();
  try {
    const sourceProfile = (await source.app.inject({ url: '/api/profile', headers: source.headers })).json();
    await source.app.inject({ method: 'PUT', url: '/api/profile', headers: source.headers, payload: { ...sourceProfile, name: 'Backup Recovery Owner' } });
    const created = await source.app.inject({ method: 'POST', url: '/api/interviews', headers: source.headers, payload: newInterview });
    assert.equal(created.statusCode, 200);
    const answered = await source.app.inject({ method: 'POST', url: `/api/interviews/${created.json().id}/turn`, headers: source.headers, payload: { answer: 'I used switchMap to cancel the stale request.' } });
    assert.equal(answered.statusCode, 200);
    await source.app.inject({ method: 'POST', url: `/api/interviews/${created.json().id}/complete`, headers: source.headers, payload: {} });
    const sourceTasks = (await source.app.inject({ url: '/api/tasks', headers: source.headers })).json();
    await source.app.inject({ method: 'PUT', url: `/api/tasks/${sourceTasks[0].id}`, headers: source.headers, payload: { completed: true, answer: 'Verified recovery task.' } });

    const passphrase = 'separate production-like recovery phrase';
    const backup = (await source.app.inject({ method: 'POST', url: '/api/export', headers: source.headers, payload: { passphrase } })).json();
    assert.equal((await target.app.inject({ method: 'POST', url: '/api/import', headers: target.headers, payload: { passphrase, backup } })).statusCode, 200);
    assert.equal((await target.app.inject({ url: '/api/profile', headers: target.headers })).json().name, 'Backup Recovery Owner');
    const interviews = (await target.app.inject({ url: '/api/interviews', headers: target.headers })).json();
    assert.equal(interviews.length, 1);
    assert.equal(interviews[0].status, 'completed');
    assert.match(interviews[0].turns[0].answer, /switchMap/);
    const restoredTasks = (await target.app.inject({ url: '/api/tasks', headers: target.headers })).json();
    assert.equal(restoredTasks.find((task: { id: string }) => task.id === sourceTasks[0].id).answer, 'Verified recovery task.');
    assert.equal(restoredTasks.find((task: { id: string }) => task.id === sourceTasks[0].id).completed, true);
  } finally { await source.close(); await target.close(); }
});

test('resume extraction and task updates validate local input', async () => {
  const f = await fixture();
  try {
    const extracted = await f.app.inject({ method: 'POST', url: '/api/resume', headers: f.headers, payload: { name: 'resume.txt', base64: Buffer.from('Frontend engineer').toString('base64') } });
    assert.deepEqual(extracted.json(), { name: 'resume.txt', text: 'Frontend engineer' });
    assert.equal((await f.app.inject({ method: 'POST', url: '/api/resume', headers: f.headers, payload: { name: 'bad.exe', base64: 'YWJj' } })).statusCode, 400);
    const updated = await f.app.inject({ method: 'PUT', url: '/api/tasks/debounce', headers: f.headers, payload: { completed: true, answer: 'Tested cancellation', id: 'ignore-client-id' } });
    assert.equal(updated.json().id, 'debounce');
    assert.equal(updated.json().completed, true);
  } finally { await f.close(); }
});

test('later interviews receive bounded unresolved learner evidence from earlier answers', async () => {
  const f=await fixture();
  try {
    const first=(await f.app.inject({method:'POST',url:'/api/interviews',headers:f.headers,payload:newInterview})).json();
    const answer='I used switchMap to cancel stale requests.';
    const submitted=await f.app.inject({method:'POST',url:`/api/interviews/${first.id}/turn`,headers:f.headers,payload:{answer}});
    assert.equal(submitted.statusCode,200,submitted.body);
    await f.app.inject({method:'POST',url:`/api/interviews/${first.id}/complete`,headers:f.headers,payload:{}});
    const second=await f.app.inject({method:'POST',url:'/api/interviews',headers:f.headers,payload:newInterview});
    assert.equal(second.statusCode,200,second.body);
    const memory=f.generatedInputs.at(-1)?.learnerMemory;
    assert.ok(memory?.unresolved.some(item=>item.text==='Explain trade-offs'));
    assert.ok(memory?.observations.some(item=>item.quote==='switchMap'));
    assert.ok(memory?.context.estimatedCharacters<10_000,'Only bounded context is passed to the interviewer.');
    const history=f.generatedInputs.at(-1)!.recentHistory!;
    assert.equal(history[0]!.sessionId,first.id);
    assert.equal(history[0]!.answers![0]!.answer,answer);
    assert.equal(history[0]!.answers![0]!.assessed,true);
    const secondId=second.json().id;
    for(let i=0;i<2;i++){
      const followup=await f.app.inject({method:'POST',url:`/api/interviews/${secondId}/turn`,headers:f.headers,payload:{answer}});
      assert.equal(followup.statusCode,200,followup.body);
      assert.equal(f.generatedInputs.at(-1)!.recentHistory![0]!.sessionId,first.id,'History persists past the opening.');
      assert.ok(f.generatedInputs.at(-1)!.recentHistory!.every(item=>item.sessionId!==secondId));
    }
    const corrected='I cancelled the request using an abort signal.';
    const correction=await f.app.inject({method:'PUT',url:'/api/practice/corrections',headers:f.headers,payload:{interviewId:first.id,turnId:first.turns[0].id,text:corrected}});
    assert.equal(correction.statusCode,200,correction.body);
    await f.app.inject({method:'POST',url:`/api/interviews/${secondId}/turn`,headers:f.headers,payload:{answer}});
    const correctedHistory=f.generatedInputs.at(-1)!.recentHistory![0]!;
    assert.equal(correctedHistory.answers![0]!.answer,corrected);
    assert.equal(correctedHistory.answers![0]!.assessed,false,'Old assessment cannot validate corrected text.');
    assert.deepEqual(correctedHistory.improvements,[]);
  } finally { await f.close(); }
});

test('a saved workbench gap becomes an anchored later interview target and its answer links back', async () => {
  const f=await fixture(async input=>{
    const answer=input.turns.at(-1)?.answer??'The candidate has not provided an answer.';
    const dimensions=(input.assessmentContext?.rubric as {dimensions:{id:string}[]}).dimensions;
    return {question:'',done:true,assessment:{status:'assessed',score:45,confidence:'medium',strengths:[],improvements:['Explain the failure boundary.'],evidence:[{quote:answer.slice(0,80),observation:'The answer does not yet establish the failure boundary.'}],dimensionScores:dimensions.map(dimension=>({dimensionId:dimension.id,level:1 as const,evidence:[{quote:answer.slice(0,80),observation:'The answer does not yet establish the failure boundary.'}]})),nextExercise:'Explain and test the failure boundary.',rubricVersion:'diagnostic-v1'}};
  });
  try {
    const diagnostic=await f.app.inject({method:'POST',url:'/api/diagnostics',headers:f.headers,payload:{requestId:'cross-surface-gap'}});
    assert.equal(diagnostic.statusCode,200,diagnostic.body);
    const initial=diagnostic.json().checks[0],diagnosisAnswer='I would persist a retry key, but cannot explain the unknown-outcome boundary.';
    const failed=await f.app.inject({method:'POST',url:`/api/retrieval/${initial.id}/answer`,headers:f.headers,payload:{provider:'codex',answer:diagnosisAnswer,assistance:'none',transcriptionQuality:'clear'}});
    assert.equal(failed.statusCode,200,failed.body);
    const task=((await f.app.inject({url:'/api/tasks',headers:f.headers})).json() as any[]).find(item=>item.targetObservationId===failed.json().learnerObservationId);
    assert.ok(task,'A supported gap should produce the linked practice task.');
    const artifact=await f.app.inject({method:'POST',url:'/api/practice/artifacts',headers:f.headers,payload:{taskId:task.id,kind:'text',content:{text:diagnosisAnswer}}});
    assert.equal(artifact.statusCode,200,artifact.body);
    const review=await f.app.inject({method:'POST',url:`/api/practice/artifacts/${artifact.json().id}/review`,headers:f.headers,payload:{requestId:'workbench-gap-review',competencyId:failed.json().competencyId,assistance:'none'}});
    assert.equal(review.statusCode,200,review.body);
    const practice=await f.app.inject({method:'POST',url:`/api/retrieval/${review.json().id}/answer`,headers:f.headers,payload:{provider:'codex',answer:diagnosisAnswer,assistance:'none',transcriptionQuality:'clear'}});
    assert.equal(practice.statusCode,200,practice.body);
    assert.equal(practice.json().assessment.score,33);
    const targetObservationId=practice.json().learnerObservationId,targetAttemptId=practice.json().learnerAttemptId;
    const created=await f.app.inject({method:'POST',url:'/api/interviews',headers:f.headers,payload:{...newInterview,mode:'exam'}});
    assert.equal(created.statusCode,200,created.body);
    const target=created.json().learningTarget;
    assert.equal(target.observationId,targetObservationId,'The latest saved workbench gap, not an older diagnostic, becomes the target.');
    assert.equal(target.attemptId,targetAttemptId);
    assert.equal(target.competencyId,practice.json().competencyId);
    const openingContext=f.generatedInputs.at(-1)?.assessmentContext;
    assert.equal(openingContext?.purpose,'targeted-interview');
    assert.equal(openingContext?.competencyId,target.competencyId);
    assert.equal(openingContext?.assistance,'none');
    assert.equal('quote' in (openingContext??{}),false,'The target context carries the rubric, not a memorized answer or hint.');

    const interviewAnswer='I would persist the idempotency key before applying side effects, then reconcile the unknown outcome.';
    const submitted=await f.app.inject({method:'POST',url:`/api/interviews/${created.json().id}/turn`,headers:f.headers,payload:{answer:interviewAnswer}});
    assert.equal(submitted.statusCode,200,submitted.body);
    const followupContext=f.generatedInputs.at(-1)?.assessmentContext;
    assert.equal(followupContext?.purpose,'targeted-interview');
    assert.equal(followupContext?.competencyId,target.competencyId,'The target stays stable through the assessment.');
    const attempt=((await f.app.inject({url:'/api/learner-evidence',headers:f.headers})).json().backup.attempts as any[]).find(item=>item.sourceIds.includes(created.json().turns[0].id));
    assert.equal(attempt.targetObservationId,targetObservationId);
    assert.equal(attempt.retestOfAttemptId,targetAttemptId);
  } finally { await f.close(); }
});

test('stable question turn IDs make spoken retries idempotent across reconnects', async () => {
  let assessments=0;
  const f=await fixture(async()=>{assessments++;return structuredClone(assessment);});
  try {
    const created=(await f.app.inject({method:'POST',url:'/api/interviews',headers:f.headers,payload:newInterview})).json();
    const turnId=created.turns[0].id,answer='I used switchMap to prevent stale follow-ups.';
    const payload={answer,turnId,elapsedSeconds:12,audioStartedElapsedSeconds:7,audioEndedElapsedSeconds:10};
    const first=await f.app.inject({method:'POST',url:`/api/interviews/${created.id}/turn`,headers:f.headers,payload});
    assert.equal(first.statusCode,200,first.body);
    assert.equal(first.json().interview.turns.length,2);
    assert.equal(first.json().interview.turns[0].answerElapsedSeconds,12);
    assert.match(first.json().interview.turns[0].answeredAt,/^\d{4}-\d\d-\d\dT/);
    assert.equal(first.json().interview.turns[0].answerStartElapsedSeconds,7);
    assert.equal(first.json().interview.turns[0].answerEndElapsedSeconds,10);
    const spokenEvidence=(await f.app.inject({url:'/api/learner-evidence',headers:f.headers})).json();
    assert.equal(spokenEvidence.backup.observations[0].uncertainty,'high','Spoken transcripts stay uncertain without an explicit transcription-quality signal.');
    const receivedAt=first.json().interview.turns[0].answeredAt;
    assert.equal(assessments,1);
    const replay=await f.app.inject({method:'POST',url:`/api/interviews/${created.id}/turn`,headers:f.headers,payload});
    assert.equal(replay.statusCode,200,replay.body);
    assert.equal(replay.json().interview.turns.length,2,'Retrying the same turn must not append a second answer or question.');
    assert.equal(replay.json().interview.turns[0].answer,answer);
    assert.equal(replay.json().interview.turns[0].answeredAt,receivedAt);
    assert.equal(assessments,1,'A saved result is replayed without another provider call.');
    const stale=(await f.app.inject({method:'POST',url:`/api/interviews/${created.id}/turn`,headers:f.headers,payload:{answer:'wrong question',turnId:created.turns[0].id+'-bad'}}));
    assert.equal(stale.statusCode,409);
    const invalidSpan=await f.app.inject({method:'POST',url:`/api/interviews/${created.id}/turn`,headers:f.headers,payload:{answer:'Invalid time span test.',turnId:replay.json().interview.turns[1].id,elapsedSeconds:12,audioStartedElapsedSeconds:10,audioEndedElapsedSeconds:9}});
    assert.equal(invalidSpan.statusCode,400);
    const conflict=await f.app.inject({method:'POST',url:`/api/interviews/${created.id}/turn`,headers:f.headers,payload:{...payload,answer:'A different answer for the same question.'}});
    assert.equal(conflict.statusCode,409);
    assert.equal((await f.app.inject({url:`/api/interviews/${created.id}`,headers:f.headers})).json().turns.length,2);
  } finally { await f.close(); }
});
