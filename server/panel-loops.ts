import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { panelContextSchema, panelRecordSchema, panelStagesSchema, panelStateSchema, type PanelRecord, type PanelLoop, type PanelEvidence, type PanelStage } from '../shared/panel-contract.js';
import type { Interview, Profile } from '../shared/types.js';
import type { VaultStore } from './store.js';
import { selectRolePacks } from '../shared/role-packs.js';
export { panelStateSchema } from '../shared/panel-contract.js';
const fail=(message:string,statusCode=409):never=>{throw Object.assign(new Error(message),{statusCode});};
const contextFor=(profile:Profile)=>panelContextSchema.parse({role:profile.role,goal:profile.goal,company:profile.company??null});
const sameContext=(left:NonNullable<PanelRecord['context']>,right:NonNullable<PanelRecord['context']>)=>left.role===right.role&&left.goal===right.goal&&left.company===right.company;
const requiredPanel=(store:VaultStore,owner:string,id:string):PanelRecord=>{
  const panel=store.get<PanelRecord>(owner,'panels',id);
  return panel?panelRecordSchema.parse(panel):fail('Panel not found.',404);
};

function stageFor(session: Interview): PanelStage | undefined {
  return session.settings?.stage ?? session.interviewerSettings?.stage ?? (session.round === 'hr' ? 'screen' : session.round === 'behavioral' ? 'behavioral' : session.round === 'technical' ? 'technical' : ['coding','writing','design'].includes(session.round) ? 'work_sample' : undefined);
}
function sources(store: VaultStore, owner: string, panel: PanelRecord): Interview[] {
  let context = panel.context;
  return panel.completedStages.map((item, index) => {
    const session = store.get<Interview>(owner, 'interviews', item.sessionId);
    if (!session || session.status !== 'completed' || stageFor(session) !== panel.stages[index]) throw Object.assign(new Error('Panel stages must reference your completed interviews in the selected order.'), { statusCode: 400 });
    const currentContext = contextFor(session.profileSnapshot);
    if (context !== undefined && !sameContext(context,currentContext)) throw Object.assign(new Error('Panel interviews must share the same role, goal and company context.'), { statusCode: 400 });
    context = currentContext;
    return session;
  });
}

function boundSession(store:VaultStore,owner:string,panel:PanelRecord):Interview|undefined{
  if(!panel.activeSessionId)return undefined;
  const interview=store.get<Interview & {panelId?:string}>(owner,'interviews',panel.activeSessionId);
  if(!interview || interview.panelId!==panel.id || stageFor(interview)!==panel.stages[panel.completedStages.length] || !panel.context || !sameContext(panel.context,contextFor(interview.profileSnapshot)))fail('The bound panel interview is unavailable. Restore its matching interview before continuing.');
  return interview;
}

/** The caller derives round/settings from stage and reuses existingSession before generating. */
export function preparePanelInterview(store:VaultStore,owner:string,panelId:string,profile:Profile):{stage:PanelStage;existingSession?:Interview;handoffContext:string}{
  const panel=requiredPanel(store,owner,panelId),sessions=sources(store,owner,panel);
  const stage=panel.stages[panel.completedStages.length];
  if(!stage)fail('This panel is already completed.');
  const context=panel.context??(sessions[0]?contextFor(sessions[0].profileSnapshot):undefined);
  if(context&&!sameContext(context,contextFor(profile)))fail('Your role, goal or company changed. Restore the panel context or start a new panel.');
  const view=panelView(store,owner,panel);
  // Do not pass prior answers, questions, free-text reflections or evaluator prose into an exam.
  // Dimension names are included only when backed by current, uncorrected answer evidence.
  const previousStages=view.handoffs.map((handoff,index)=>{
    const session=sessions[index]!;
    const dimensions=new Set(selectRolePacks(session.profileSnapshot).flatMap(pack=>pack.competencies).filter(competency=>!session.learningTarget||competency.id===session.learningTarget.competencyId).flatMap(competency=>competency.rubric.dimensions.map(dimension=>dimension.id)));
    return {stage:handoff.stage,supportedDimensions:[...new Set(handoff.evidence.flatMap(item=>item.dimensionId&&dimensions.has(item.dimensionId)?[item.dimensionId]:[]))].slice(0,12),candidateReportedFatigue:handoff.fatigue,timeManagementReflectionRecorded:true,plannedMinutes:session.durationMinutes,elapsedSeconds:session.elapsedSeconds??null};
  });
  return {stage:stage!,existingSession:boundSession(store,owner,panel),handoffContext:JSON.stringify({purpose:'Panel continuity only. Prior-stage topics and candidate self-reports are not evidence for the next answer, hiring probability or independent mastery. Do not reveal previous solutions or infer traits.',nextStage:stage,previousStages}).slice(0,6000)};
}

/** Atomically persist a validated opening and its panel binding; never overwrite a resumed draft. */
export function bindPanelInterview(store:VaultStore,owner:string,panelId:string,interview:Interview & {panelId?:string}):void{
  store.transaction(()=>{
    const panel=requiredPanel(store,owner,panelId);
    const prepared=preparePanelInterview(store,owner,panelId,interview.profileSnapshot);
    if(interview.panelId!==undefined&&interview.panelId!==panelId)fail('The interview belongs to a different panel.');
    if(prepared.existingSession){if(prepared.existingSession.id===interview.id)return;fail('This panel stage already has an interview. Resume it before continuing.');}
    if(interview.status!=='active'||stageFor(interview)!==prepared.stage||interview.settings?.pressure!=='timeboxed')fail('The opening no longer matches the expected timeboxed panel stage.');
    if(store.get(owner,'interviews',interview.id)||store.list<PanelRecord>(owner,'panels').some(item=>item.activeSessionId===interview.id||item.completedStages.some(stage=>stage.sessionId===interview.id)))fail('This interview is already linked or saved.');
    const context=panel.context??contextFor(interview.profileSnapshot);
    const updated=panelRecordSchema.parse({...panel,context,activeSessionId:interview.id});
    store.put(owner,'interviews',interview.id,{...interview,panelId});
    store.put(owner,'panels',panelId,updated);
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
  // Existing progress/bindings win over an older backup. New bindings survive only with a
  // matching owner interview already restored by the archive importer.
  const current=exportPanelState(store,owner);
  const additions=incoming.loops.filter(panel=>!current.loops.some(item=>item.id===panel.id)).map(panel=>{
    if(!panel.activeSessionId)return panel;
    try{boundSession(store,owner,panel);return panel;}catch{const {activeSessionId:_active,...rest}=panel;return rest;}
  });
  const merged = panelStateSchema.parse({ loops: [...current.loops,...additions] });
  for (const panel of merged.loops) sources(store, owner, panel);
  for (const panel of additions) store.put(owner, 'panels', panel.id, panel);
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
    if((panel.activeSessionId&&panel.activeSessionId!==input.sessionId)||(panel.context&&!panel.activeSessionId))return reply.code(409).send({error:'Complete the interview bound to this panel stage before advancing.'});
    if(panel.activeSessionId){try{boundSession(store,request.ownerId,panel);}catch{return reply.code(409).send({error:'The bound panel interview is unavailable.'});}}
    const {activeSessionId:_active,...record}=panel;
    const updated = panelRecordSchema.parse({ ...record, completedStages: [...panel.completedStages, { ...input, linkedAt: new Date().toISOString() }] });
    try { sources(store, request.ownerId, updated); } catch { return reply.code(409).send({ error: 'Complete an interview for the expected stage before advancing.' }); }
    store.put(request.ownerId, 'panels', id, updated);
    return panelView(store, request.ownerId, updated);
  });
}
