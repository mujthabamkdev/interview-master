import Fastify, { type FastifyInstance } from 'fastify';
import fastifyStatic from '@fastify/static';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z, ZodError } from 'zod';
import { VaultStore, loadVaultKey, encryptBackup, decryptBackup } from './store.js';
import { configureAuth, configureLocalBoundary, isRemoteDeployment, type VerifiedSupabaseIdentity } from './auth.js';
import { generateTurn, getProviderStatuses, checkProvider, ProviderError } from './providers.js';
import { defaultProfile, rounds } from '../shared/seed.js';
import { curriculum } from '../shared/curriculum.js';
import { registerLabRoutes } from './labs.js';
import { registerNativeLabRoutes } from './native-labs.js';
import { registerSpeechRoutes } from './speech.js';
import { buildLearningPlan } from './learning.js';
import { summarizeInterview } from './scoring.js';
import { parseResumePdf } from './pdf.js';
import type { Assessment, Interview, LearningTask, ModelResult, Profile, RoundType } from '../shared/types.js';

const text = (max: number) => z.string().max(max);
const providerSchema = z.enum(['codex', 'claude', 'opencode', 'antigravity']);
const roundSchema = z.enum(['project', 'technical', 'coding', 'writing', 'design', 'behavioral', 'hr']);
const profileSchema = z.object({ name: text(160), role: text(300), experience: text(1000), employer: text(300), location: text(300).optional(), stack: z.array(text(120)).max(40), markets: z.array(text(120)).max(20), goal: text(3000), targetDate: text(30), weeklyHours: z.number().min(0).max(80), gaps: z.array(text(500)).max(30), projects: z.array(text(1000)).max(30), confirmed: z.boolean(), company: text(200).optional(), companyType: z.enum(['mnc','startup','product','bank']).optional(), jobDescription: text(12000).optional(), resumeText: text(60000).optional(), resumeName: text(200).optional() });
// Validate edits without invalidating older snapshots or portable archives.
const profileUpdateSchema = profileSchema.extend({ name: text(160).trim().min(1), role: text(300).trim().min(1), targetDate: z.iso.date(), weeklyHours: z.number().int().min(1).max(40) });
const assessmentSchema = z.object({ status: z.enum(['assessed', 'not_assessed']), score: z.number().min(0).max(100).optional(), confidence: z.enum(['low', 'medium', 'high']).optional(), strengths: z.array(text(1500)).max(10), improvements: z.array(text(1500)).max(10), evidence: z.array(z.object({ quote: text(2000), observation: text(1500) })).max(12), nextExercise: text(4000), rubricVersion: text(80), reason: text(3000).optional() }).superRefine((value, context) => {
  if (value.status === 'not_assessed' && value.score !== undefined) context.addIssue({ code: 'custom', message: 'Unassessed answers cannot have a score.' });
  if (value.status === 'assessed' && value.score === undefined) context.addIssue({ code: 'custom', message: 'An assessed answer needs a score.' });
});
const integritySchema = z.object({ type: text(80).min(1), at: text(80).optional(), detail: text(1000).optional() });
const turnSchema = z.object({ id: text(100).min(1), question: text(6000), answer: text(18000).optional(), at: text(80), assessment: assessmentSchema.optional() });
const interviewSchema = z.object({ id: text(100).min(1), provider: providerSchema, model: text(200).optional(), round: roundSchema, mode: z.enum(['learn', 'exam']), durationMinutes: z.number().int().min(5).max(120), createdAt: text(80), updatedAt: text(80), status: z.enum(['active', 'completed']), elapsedSeconds: z.number().int().min(0).max(43200).optional(), draft: text(18000).optional(), turns: z.array(turnSchema).min(1).max(21), integrity: z.array(z.object({ type: text(80), at: text(80), detail: text(1000).optional() })).max(1000), profileSnapshot: profileSchema, assessment: assessmentSchema.optional() });
const taskSchema = z.object({ id: text(120).min(1), title: text(300), skill: text(300), instruction: text(4000), sourceUrl: z.string().url().max(2000).refine(value => /^https?:\/\//.test(value)).optional(), durationMinutes: z.number().int().min(1).max(240), completed: z.boolean(), dueAt: text(80), sessionId: text(100).optional(), answer: text(18000).optional() });
const archiveSchema = z.object({ version: z.literal(1), profile: profileSchema, interviews: z.array(interviewSchema).max(10000), tasks: z.array(taskSchema).max(50000) });
const passphraseSchema = z.string().min(12).max(1024);
const encryptedBackupSchema = z.object({ version: z.literal(1), algorithm: z.literal('AES-256-GCM'), kdf: z.literal('scrypt'), salt: text(64), iv: text(64), tag: text(64), ciphertext: text(8 * 1024 * 1024) });
const notAssessed = (reason: string): Assessment => ({ status: 'not_assessed', strengths: [], improvements: [], evidence: [], nextExercise: '', rubricVersion: 'v1', reason });
type GenerateInput = Parameters<typeof generateTurn>[0];
export interface AppOptions { store?: VaultStore; env?: NodeJS.ProcessEnv; generate?: (input: GenerateInput) => Promise<ModelResult>; providerStatuses?: typeof getProviderStatuses; providerCheck?: typeof checkProvider; verifySupabaseToken?: (token: string) => Promise<VerifiedSupabaseIdentity | undefined>; staticRoot?: string | false }

function openingQuestion(profile: Profile, round: RoundType, history: Interview[]): string {
  const candidates = curriculum.filter(exercise => exercise.round === round);
  if (!candidates.length) return rounds[round].question;
  const words = new Set([profile.role, profile.goal, ...profile.stack, ...profile.gaps].join(' ').toLowerCase().split(/[^a-z]+/).filter(word => word.length > 3));
  const years = Number.parseFloat(profile.experience);
  const senior = years >= 6 || /senior|lead|principal/i.test(profile.role);
  const questions = history.flatMap(session => session.turns.map(turn => turn.question));
  const ranked = candidates.map((exercise, index) => {
    const haystack = `${exercise.title} ${exercise.skill} ${exercise.prompt}`.toLowerCase();
    const relevance = [...words].reduce((score, word) => score + (haystack.includes(word) ? 1 : 0), 0) + (exercise.difficulty === (senior ? 'Senior' : 'Foundation') ? 2 : 0);
    return { exercise, index, relevance, seen: questions.some(question => question.includes(exercise.prompt)) };
  }).sort((a, b) => Number(a.seen) - Number(b.seen) || b.relevance - a.relevance || a.index - b.index);
  const unseen = ranked.find(item => !item.seen);
  const selected = unseen ?? ranked[history.filter(session => session.round === round).length % ranked.length]!;
  return `${selected.exercise.prompt}\n\nDeliverable: ${selected.exercise.deliverable}`;
}

/** Feedback is retained in the vault but withheld from an unfinished exam. */
function visibleInterview(interview: Interview): Interview {
  if (interview.mode !== 'exam' || interview.status !== 'active') return interview;
  const visible = structuredClone(interview);
  delete visible.assessment;
  visible.turns.forEach(turn => { if (turn.assessment?.status === 'assessed') delete turn.assessment; });
  return visible;
}

export async function buildApp(options: AppOptions = {}): Promise<FastifyInstance> {
  const env = options.env ?? process.env;
  const store = options.store ?? new VaultStore(resolve(env.INTERVIEW_DATA_DIR || '.data', 'vault.sqlite'), loadVaultKey(env));
  const app = Fastify({ logger: env.NODE_ENV !== 'test', bodyLimit: 8 * 1024 * 1024 });
  configureLocalBoundary(app, env);
  configureAuth(app, store, env, options.verifySupabaseToken);
  await registerLabRoutes(app);
  await registerNativeLabRoutes(app);
  await registerSpeechRoutes(app);
  if (!options.store) app.addHook('onClose', async () => store.close());
  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof ZodError) return reply.code(400).send({ error: 'Invalid request.', issues: error.issues.map(issue => ({ path: issue.path.join('.'), message: issue.message })) });
    const failure = error as Error & { statusCode?: number };
    const status = failure.statusCode && failure.statusCode >= 400 && failure.statusCode < 500 ? failure.statusCode : 500;
    if (status === 500) app.log.error({ err: error }, 'Companion request failed');
    return reply.code(status).send({ error: status === 500 ? 'The local companion could not complete this request.' : failure.message });
  });
  const profileFor = (owner: string) => store.get<Profile>(owner, 'profile', 'main') ?? store.put(owner, 'profile', 'main', structuredClone(defaultProfile));
  const tasksFor = (owner: string) => {
    const marker = store.get<boolean>(owner, 'meta', 'tasksInitialized');
    if (!marker) store.transaction(() => { curriculum.forEach((exercise, index) => {
      const task: LearningTask = { id: exercise.id, title: exercise.title, skill: exercise.skill, instruction: `${exercise.prompt}\n\nDeliverable: ${exercise.deliverable}`, sourceUrl: exercise.sourceUrl, durationMinutes: exercise.minutes, completed: false, dueAt: new Date(Date.now() + Math.floor(index / 5) * 7 * 86400000).toISOString() };
      store.put(owner, 'tasks', task.id, task);
    }); store.put(owner, 'meta', 'tasksInitialized', true); });
    return store.list<LearningTask>(owner, 'tasks');
  };
  const getInterview = (owner: string, id: string) => store.get<Interview>(owner, 'interviews', id);
  const busy = new Set<string>();
  const controllers = new Map<string, AbortController>();
  app.addHook('preClose', async () => { controllers.forEach(controller => controller.abort()); });
  const exerciseTasks = (owner: string, interview: Interview) => {
    const assessed = interview.turns.filter(turn => turn.assessment?.status === 'assessed' && turn.assessment.nextExercise.trim());
    if (!assessed.length || (interview.mode === 'exam' && interview.status === 'active')) return;
    tasksFor(owner);
    assessed.forEach(turn => {
      const id = `exercise-${turn.id}`;
      if (store.get(owner, 'tasks', id)) return;
      const task: LearningTask = { id, title: `${rounds[interview.round].title}: next exercise`, skill: rounds[interview.round].skills[0]!, instruction: turn.assessment!.nextExercise, durationMinutes: 20, completed: false, dueAt: new Date().toISOString(), sessionId: interview.id };
      store.put(owner, 'tasks', id, task);
    });
  };
  const visibleTasks = (owner: string) => tasksFor(owner).filter(task => {
    const session = task.sessionId ? getInterview(owner, task.sessionId) : undefined;
    return !session || session.mode !== 'exam' || session.status === 'completed';
  }).sort((a, b) => Number(Boolean(b.sessionId)) - Number(Boolean(a.sessionId)) || a.dueAt.localeCompare(b.dueAt));
  app.addHook('onRequest', async (request, reply) => {
    if (request.ownerId && busy.has(`${request.ownerId}:import`) && !['GET', 'HEAD'].includes(request.method)) return reply.code(409).send({ error: 'Wait for the backup import to finish.' });
  });
  app.get('/api/health', async () => ({ ok: true, storage: 'AES-256-GCM / SQLite', host: isRemoteDeployment(env) ? 'remote' : 'loopback', deployment: isRemoteDeployment(env) ? 'remote' : 'local' }));
  app.get('/api/profile', async request => profileFor(request.ownerId));
  app.put('/api/profile', async request => store.put(request.ownerId, 'profile', 'main', profileUpdateSchema.parse(request.body)));
  app.get('/api/learning-plan', async request => buildLearningPlan(profileFor(request.ownerId), store.list<Interview>(request.ownerId, 'interviews'), visibleTasks(request.ownerId)));
  app.get('/api/providers', async () => (options.providerStatuses ?? getProviderStatuses)());
  app.post('/api/providers/:id/check', async request => (options.providerCheck ?? checkProvider)(providerSchema.parse((request.params as { id: string }).id)));
  app.get('/api/interviews', async request => store.list<Interview>(request.ownerId, 'interviews').sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(visibleInterview));
  app.post('/api/interviews', async request => {
    const input = z.object({ provider: providerSchema, model: text(200).optional(), round: roundSchema, mode: z.enum(['learn', 'exam']), durationMinutes: z.number().int().min(5).max(120) }).parse(request.body);
    const profile = profileFor(request.ownerId);
    if (!profile.confirmed) throw Object.assign(new Error('Confirm your profile before starting an interview.'), { statusCode: 409 });
    const at = new Date().toISOString();
    const question = openingQuestion(profile, input.round, store.list<Interview>(request.ownerId, 'interviews'));
    const interview: Interview = { id: randomUUID(), ...input, createdAt: at, updatedAt: at, status: 'active', elapsedSeconds: 0, draft: '', turns: [{ id: randomUUID(), question, at }], integrity: [], profileSnapshot: profile };
    return store.put(request.ownerId, 'interviews', interview.id, interview);
  });
  app.get('/api/interviews/:id', async (request, reply) => {
    const interview = getInterview(request.ownerId, (request.params as { id: string }).id);
    return interview ? visibleInterview(interview) : reply.code(404).send({ error: 'Interview not found.' });
  });
  app.post('/api/interviews/:id/turn', async (request, reply) => {
    const { answer, elapsedSeconds } = z.object({ answer: z.string().trim().min(1).max(18000), elapsedSeconds: z.number().int().min(0).max(43200).optional() }).parse(request.body);
    const { id } = request.params as { id: string };
    const lock = `${request.ownerId}:${id}`;
    if (busy.has(lock)) return reply.code(409).send({ error: 'This answer is already being assessed.' });
    const interview = getInterview(request.ownerId, id);
    if (!interview) return reply.code(404).send({ error: 'Interview not found.' });
    if (interview.status !== 'active') return reply.code(409).send({ error: 'This interview is complete.' });
    const turn = interview.turns.at(-1)!;
    if (turn.answer && (turn.assessment?.status !== 'not_assessed' || turn.answer !== answer)) return reply.code(409).send({ error: 'Retry the same saved answer, or complete this interview.' });
    if (!turn.answer && interview.turns.filter(t => t.answer !== undefined).length >= 20) return reply.code(409).send({ error: 'This interview reached the 20-answer limit. Complete it and begin another.' });
    if (JSON.stringify(interview.turns).length + answer.length > 100000) return reply.code(413).send({ error: 'This interview reached its context limit. Complete it and begin another.' });
    busy.add(lock);
    turn.answer = answer;
    interview.draft = '';
    if (elapsedSeconds !== undefined) interview.elapsedSeconds = Math.max(interview.elapsedSeconds??0, elapsedSeconds);
    turn.assessment = notAssessed('Assessment is pending.');
    interview.updatedAt = new Date().toISOString();
    store.put(request.ownerId, 'interviews', id, interview);
    const controller = new AbortController();
    controllers.set(lock, controller);
    const timeout = setTimeout(() => controller.abort(), 120000);
    try {
      const raw = await (options.generate ?? generateTurn)({ provider: interview.provider, model: interview.model, profile: interview.profileSnapshot, round: interview.round, mode: interview.mode, turns: interview.turns, signal: controller.signal });
      if (controller.signal.aborted) throw new ProviderError('CANCELLED', 'Assessment cancelled.');
      const result = z.object({ question: text(6000), assessment: assessmentSchema, done: z.boolean() }).parse(raw);
      if (result.assessment.status !== 'assessed') throw new Error('The provider did not assess this answer.');
      if (result.assessment.evidence.some(item => !item.quote || !answer.includes(item.quote))) throw new Error('Assessment evidence did not match the saved answer.');
      turn.assessment = result.assessment;
      interview.assessment = result.assessment;
      interview.integrity = getInterview(request.ownerId, id)?.integrity ?? interview.integrity;
      const answered = interview.turns.filter(t => t.answer !== undefined).length;
      if (result.done || answered >= 20 || !result.question.trim()) interview.status = 'completed';
      else interview.turns.push({ id: randomUUID(), question: result.question, at: new Date().toISOString() });
      interview.updatedAt = new Date().toISOString();
      if (interview.status === 'completed') interview.assessment = summarizeInterview(interview);
      store.put(request.ownerId, 'interviews', id, interview);
      exerciseTasks(request.ownerId, interview);
      return { interview: visibleInterview(interview) };
    } catch (error) {
      const message = controller.signal.aborted ? 'Assessment cancelled. Your answer is saved; retry the same answer when ready.' : error instanceof ProviderError ? `${error.message} Your answer is saved; retry the same answer after resolving this issue.` : 'Your answer is saved. The selected CLI could not return a valid assessment. Check the provider and retry the same answer.';
      turn.assessment = notAssessed(message);
      interview.integrity = getInterview(request.ownerId, id)?.integrity ?? interview.integrity;
      interview.updatedAt = new Date().toISOString();
      store.put(request.ownerId, 'interviews', id, interview);
      return { interview: visibleInterview(interview), recoverableError: message };
    } finally { clearTimeout(timeout); busy.delete(lock); controllers.delete(lock); }
  });
  app.post('/api/interviews/:id/cancel', async (request, reply) => {
    const { id } = request.params as { id: string };
    const interview = getInterview(request.ownerId, id);
    if (!interview) return reply.code(404).send({ error: 'Interview not found.' });
    const controller = controllers.get(`${request.ownerId}:${id}`);
    if (controller) {
      controller.abort();
      const turn = interview.turns.at(-1);
      if (turn?.answer !== undefined) turn.assessment = notAssessed('Assessment cancelled. Your answer is saved; retry the same answer when ready.');
      interview.updatedAt = new Date().toISOString();
      store.put(request.ownerId, 'interviews', id, interview);
    }
    return { interview: visibleInterview(interview), cancelled: Boolean(controller) };
  });
  app.post('/api/interviews/:id/save-progress',async(request,reply)=>{
    const {id}=request.params as {id:string};
    if(busy.has(`${request.ownerId}:${id}`))return reply.code(409).send({error:'Wait for the current assessment before saving a draft.'});
    const input=z.object({elapsedSeconds:z.number().int().min(0).max(43200),draft:text(18000)}).parse(request.body);
    const interview=getInterview(request.ownerId,id);if(!interview)return reply.code(404).send({error:'Interview not found.'});
    if(interview.status!=='active')return reply.code(409).send({error:'This interview is complete.'});
    interview.elapsedSeconds=Math.max(interview.elapsedSeconds??0,input.elapsedSeconds);interview.draft=input.draft;interview.updatedAt=new Date().toISOString();
    store.put(request.ownerId,'interviews',id,interview);return {ok:true,interview:visibleInterview(interview)};
  });
  app.post('/api/interviews/:id/complete', async (request, reply) => {
    const { id } = request.params as { id: string };
    if (busy.has(`${request.ownerId}:${id}`)) return reply.code(409).send({ error: 'Wait for the current assessment to finish.' });
    const interview = getInterview(request.ownerId, id);
    if (!interview) return reply.code(404).send({ error: 'Interview not found.' });
    const progress=z.object({elapsedSeconds:z.number().int().min(0).max(43200).optional()}).parse(request.body??{});
    if(progress.elapsedSeconds!==undefined)interview.elapsedSeconds=Math.max(interview.elapsedSeconds??0,progress.elapsedSeconds);
    interview.status = 'completed'; interview.updatedAt = new Date().toISOString();
    interview.assessment = summarizeInterview(interview);
    store.put(request.ownerId, 'interviews', id, interview);
    exerciseTasks(request.ownerId, interview);
    return interview;
  });
  app.post('/api/interviews/:id/integrity', async (request, reply) => {
    const input = integritySchema.parse(request.body);
    const { id } = request.params as { id: string };
    const interview = getInterview(request.ownerId, id);
    if (!interview) return reply.code(404).send({ error: 'Interview not found.' });
    if (interview.integrity.length >= 1000) return reply.code(409).send({ error: 'Integrity event limit reached.' });
    interview.integrity.push({ ...input, at: new Date().toISOString() });
    interview.updatedAt = new Date().toISOString();
    store.put(request.ownerId, 'interviews', id, interview);
    return visibleInterview(interview);
  });
  app.get('/api/tasks', async request => visibleTasks(request.ownerId));
  app.put('/api/tasks/:id', async (request, reply) => {
    const { id } = request.params as { id: string };
    tasksFor(request.ownerId);
    const task = store.get<LearningTask>(request.ownerId, 'tasks', id);
    if (!task) return reply.code(404).send({ error: 'Task not found.' });
    const session = task.sessionId ? getInterview(request.ownerId, task.sessionId) : undefined;
    if (session?.mode === 'exam' && session.status === 'active') return reply.code(409).send({ error: 'Exam exercises are available after completion.' });
    const changes = z.object({ completed: z.boolean().optional(), answer: text(18000).optional(), dueAt: text(80).optional() }).parse(request.body);
    return store.put(request.ownerId, 'tasks', id, { ...task, ...changes });
  });
  app.post('/api/export', async (request, reply) => {
    const { passphrase } = z.object({ passphrase: passphraseSchema }).parse(request.body);
    if (store.list<Interview>(request.ownerId, 'interviews').some(interview => interview.mode === 'exam' && interview.status === 'active')) return reply.code(409).send({ error: 'Complete active exams before exporting feedback.' });
    reply.header('Content-Disposition', 'attachment; filename="interview-master-backup.encrypted.json"');
    const archive = { version: 1 as const, exportedAt: new Date().toISOString(), profile: profileFor(request.ownerId), interviews: store.list<Interview>(request.ownerId, 'interviews'), tasks: tasksFor(request.ownerId) };
    archiveSchema.parse(archive);
    const backup = await encryptBackup(archive, passphrase);
    if (Buffer.byteLength(JSON.stringify({passphrase,backup}), 'utf8') > 8 * 1024 * 1024) return reply.code(413).send({error:'This vault exceeds the 8 MB portable backup limit. Back up the encrypted .data directory and its vault key separately.'});
    return backup;
  });
  app.post('/api/import', async (request, reply) => {
    if ([...busy].some(key => key.startsWith(`${request.ownerId}:`))) return reply.code(409).send({ error: 'Wait for ongoing assessments before importing.' });
    const input = z.object({ passphrase: passphraseSchema, backup: encryptedBackupSchema }).parse(request.body);
    const lock = `${request.ownerId}:import`;
    busy.add(lock);
    try {
      let decrypted: unknown;
      try { decrypted = await decryptBackup(input.backup, input.passphrase); }
      catch { return reply.code(400).send({ error: 'Backup could not be decrypted. Check the passphrase and file integrity.' }); }
      const archive = archiveSchema.parse(decrypted);
      store.transaction(() => { store.put(request.ownerId, 'profile', 'main', archive.profile); archive.interviews.forEach(item => store.put(request.ownerId, 'interviews', item.id, item)); archive.tasks.forEach(item => store.put(request.ownerId, 'tasks', item.id, item)); store.put(request.ownerId, 'meta', 'tasksInitialized', true); });
      return { ok: true, interviews: archive.interviews.length, tasks: archive.tasks.length };
    } finally { busy.delete(lock); }
  });
  app.delete('/api/data', async (request, reply) => {
    if ([...busy].some(key => key.startsWith(`${request.ownerId}:`))) return reply.code(409).send({ error: 'Wait for ongoing assessments before deleting data.' });
    store.deleteOwner(request.ownerId); return { ok: true };
  });
  app.post('/api/resume', async request => {
    const { name, base64 } = z.object({ name: text(200).min(1), base64: z.string().min(1).max(7 * 1024 * 1024) }).parse(request.body);
    if (!/^[A-Za-z\d+/]*={0,2}$/.test(base64)) throw Object.assign(new Error('Invalid base64 resume.'), { statusCode: 400 });
    const data = Buffer.from(base64, 'base64');
    if (data.length > 5 * 1024 * 1024) throw Object.assign(new Error('Resume files must be at most 5 MB.'), { statusCode: 413 });
    let extracted: string;
    if (name.toLowerCase().endsWith('.txt')) extracted = data.toString('utf8');
    else if (name.toLowerCase().endsWith('.pdf') && data.subarray(0, 5).toString() === '%PDF-') {
      extracted = await parseResumePdf(data);
    } else throw Object.assign(new Error('Upload a PDF or UTF-8 text resume.'), { statusCode: 400 });
    if (!extracted.trim()) throw Object.assign(new Error('No readable text was found. Use a text-based PDF or paste your resume.'), { statusCode: 400 });
    return { name, text: extracted.slice(0, 60000) };
  });
  const staticRoot = options.staticRoot === false ? undefined : options.staticRoot ?? resolve('dist/web/browser');
  if (staticRoot && existsSync(staticRoot)) {
    await app.register(fastifyStatic, { root: staticRoot });
    app.setNotFoundHandler((request, reply) => request.url.startsWith('/api/') ? reply.code(404).send({ error: 'API route not found.' }) : reply.sendFile('index.html'));
  }
  return app;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (existsSync('.env')) process.loadEnvFile('.env');
  const port = z.coerce.number().int().min(1024).max(65535).parse(process.env.PORT || '4317');
  const app = await buildApp();
  const remote = isRemoteDeployment(process.env);
  await app.listen({ host: remote ? (process.env.HOST || '0.0.0.0') : '127.0.0.1', port });
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => void app.close());
}
