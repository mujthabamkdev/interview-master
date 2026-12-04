import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { panelRecordSchema, panelStagesSchema, panelStateSchema, type PanelRecord, type PanelLoop, type PanelEvidence, type PanelStage } from '../shared/panel-contract.js';
import type { Interview } from '../shared/types.js';
import type { VaultStore } from './store.js';
export { panelStateSchema } from '../shared/panel-contract.js';

function stageFor(session: Interview): PanelStage | undefined {
  return session.settings?.stage ?? session.interviewerSettings?.stage ?? (session.round === 'hr' ? 'screen' : session.round === 'behavioral' ? 'behavioral' : session.round === 'technical' ? 'technical' : ['coding','writing','design'].includes(session.round) ? 'work_sample' : undefined);
}
function sources(store: VaultStore, owner: string, panel: PanelRecord): Interview[] {
  let context: string | undefined;
  return panel.completedStages.map((item, index) => {
    const session = store.get<Interview>(owner, 'interviews', item.sessionId);
    if (!session || session.status !== 'completed' || stageFor(session) !== panel.stages[index]) throw Object.assign(new Error('Panel stages must reference your completed interviews in the selected order.'), { statusCode: 400 });
    const currentContext = JSON.stringify([session.profileSnapshot.role, session.profileSnapshot.goal, session.profileSnapshot.company ?? null]);
    if (context !== undefined && context !== currentContext) throw Object.assign(new Error('Panel interviews must share the same role, goal and company context.'), { statusCode: 400 });
    context = currentContext;
    return session;
  });
}
function evidenceFor(session: Interview): PanelEvidence[] {
  const evidence: PanelEvidence[] = [];
  for (const turn of session.turns) {
    if (!turn.answer?.trim() || turn.assessment?.status !== 'assessed') continue;
    for (const item of turn.assessment.evidence) {
      if (item.quote.trim() && turn.answer.includes(item.quote)) evidence.push({ sessionId: session.id, turnId: turn.id, quote: item.quote, observation: item.observation });
    }
    for (const dimension of turn.assessment.dimensionScores ?? []) for (const item of dimension.evidence) {
      if (item.quote.trim() && turn.answer.includes(item.quote)) evidence.push({ sessionId: session.id, turnId: turn.id, quote: item.quote, observation: item.observation, dimensionId: dimension.dimensionId, level: dimension.level });
    }
  }
  return evidence.slice(0, 100);
}
export function panelView(store: VaultStore, owner: string, panel: PanelRecord): PanelLoop {
  const sessions = sources(store, owner, panel);
  const correctedTurns = store.list<{interviewId:string;turnId:string;invalidatesAssessment:boolean}>(owner, 'corrections').filter(item => item.invalidatesAssessment);
  const handoffs = sessions.map((session, index) => ({ stage: panel.stages[index]!, sessionId: session.id, evidence: evidenceFor({...session,turns:session.turns.filter(turn => !correctedTurns.some(item => item.interviewId === session.id && item.turnId === turn.id))}), fatigue: panel.completedStages[index]!.fatigue, timeManagement: panel.completedStages[index]!.timeManagement, ...(panel.stages[index + 1] ? { nextStage: panel.stages[index + 1] } : {}) }));
  const complete = sessions.length === panel.stages.length;
  const evidence = handoffs.flatMap(item => item.evidence);
  const dimensions = [...new Set(evidence.flatMap(item => item.dimensionId ? [item.dimensionId] : []))];
  const patterns = dimensions.flatMap(dimensionId => {
    const matching = evidence.filter(item => item.dimensionId === dimensionId);
    const sessionIds = [...new Set(matching.map(item => item.sessionId))];
    return sessionIds.length >= 2 ? [{ dimensionId, sessionIds, levels: matching.map(item => item.level!) }] : [];
  });
  return { ...panel, status: complete ? 'completed' : 'active', handoffs, ...(complete ? { debrief: { evidence, patterns, issues: handoffs.flatMap((handoff, index) => [...(handoff.fatigue >= 7 ? [`${handoff.stage}: candidate reported high fatigue (${handoff.fatigue}/10).`] : []), ...((sessions[index]!.elapsedSeconds ?? 0) > sessions[index]!.durationMinutes * 60 ? [`${handoff.stage}: recorded elapsed time exceeded the planned ${sessions[index]!.durationMinutes} minutes.`] : [])]), reflections: handoffs.map(({stage,fatigue,timeManagement}) => ({stage,fatigue,timeManagement})), limitations: 'Practice evidence only; repeated rubric dimensions show cross-stage observations, not hiring probability. Fatigue and time management are candidate reports, not inferred traits. Missing or unmatched evidence is omitted. Real candidate and media acceptance remain unverified.' } } : {}) };
}
export function exportPanelState(store: VaultStore, owner: string) { return panelStateSchema.parse({ loops: store.list(owner, 'panels') }); }
export function importPanelState(store: VaultStore, owner: string, raw: unknown): void {
  const incoming = panelStateSchema.parse(raw);
  const merged = panelStateSchema.parse({ loops: [...new Map([...exportPanelState(store, owner).loops, ...incoming.loops].map(item => [item.id, item])).values()] });
  for (const panel of merged.loops) sources(store, owner, panel);
  for (const panel of incoming.loops) store.put(owner, 'panels', panel.id, panel);
}
export async function registerPanelRoutes(app: FastifyInstance, store: VaultStore) {
  app.get('/api/panels', async request => ({ loops: exportPanelState(store, request.ownerId).loops.map(panel => panelView(store, request.ownerId, panel)) }));
  app.get('/api/panels/:id', async (request, reply) => {
    const { id } = z.object({ id: z.string().min(1).max(100) }).parse(request.params);
    const panel = store.get<PanelRecord>(request.ownerId, 'panels', id);
    return panel ? panelView(store, request.ownerId, panel) : reply.code(404).send({ error: 'Panel not found.' });
  });
  app.post('/api/panels', async (request, reply) => {
    const input = z.object({ title: z.string().trim().min(1).max(160), stages: panelStagesSchema }).strict().parse(request.body);
    if (store.list(request.ownerId, 'panels').length >= 200) return reply.code(409).send({ error: 'Panel limit reached.' });
    const panel = panelRecordSchema.parse({ ...input, id: randomUUID(), createdAt: new Date().toISOString(), completedStages: [] });
    store.put(request.ownerId, 'panels', panel.id, panel);
    return panelView(store, request.ownerId, panel);
  });
  app.post('/api/panels/:id/advance', async (request, reply) => {
    const { id } = z.object({ id: z.string().min(1).max(100) }).parse(request.params);
    const input = z.object({ sessionId: z.string().trim().min(1).max(100), fatigue: z.number().int().min(0).max(10), timeManagement: z.string().trim().min(1).max(2000) }).strict().parse(request.body);
    const panel = store.get<PanelRecord>(request.ownerId, 'panels', id);
    if (!panel) return reply.code(404).send({ error: 'Panel not found.' });
    if (panel.completedStages.length === panel.stages.length || panel.completedStages.some(item => item.sessionId === input.sessionId)) return reply.code(409).send({ error: 'This panel stage is already completed.' });
    const updated = panelRecordSchema.parse({ ...panel, completedStages: [...panel.completedStages, { ...input, linkedAt: new Date().toISOString() }] });
    try { sources(store, request.ownerId, updated); } catch { return reply.code(409).send({ error: 'Complete an interview for the expected stage before advancing.' }); }
    store.put(request.ownerId, 'panels', id, updated);
    return panelView(store, request.ownerId, updated);
  });
}
