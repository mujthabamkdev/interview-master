import {buildDeliveryMetrics} from '../shared/delivery-metrics.js';
import {catalogExposuresSchema,registerCatalogExposureRoutes} from './question-exposure.js';
import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { VaultStore } from './store.js';
import { curriculum } from '../shared/curriculum.js';
import type { Interview, LearningTask, Profile } from '../shared/types.js';
import type { RecallCheck } from './diagnostics.js';
import { goalFingerprint } from './learner-identity.js';
import { targetReferenceSchema } from '../shared/target-packets.js';
import { resolvePacket, packetReference } from './target-packets.js';
import { companyProcessGuides, rolePacks, selectRolePacks } from './role-packs.js';
import { appendLearnerObservation, rebuildLearnerState } from './learner-evidence.js';

const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const bounded = (max: number) => z.string().trim().max(max);
const nodeSchema = z.object({ id: z.number().int().finite(), label: bounded(200).min(1), x: z.number().finite(), y: z.number().finite() }).strict();
const contentSchema = z.object({ code: z.string().max(30000).optional(), text: z.string().max(18000).optional(), nodes: z.array(nodeSchema).max(12).optional(), edges: z.array(z.object({ from: z.number().finite(), to: z.number().finite() }).strict()).max(100).optional(), note: bounded(4000).optional() }).strict();
const artifactInput = z.object({ taskId: bounded(120).min(1), kind: z.enum(['code','diagram','text']), content: contentSchema, idempotencyKey: bounded(100).optional() }).strict();
const checkSchema = z.object({ id: bounded(100), codeHash: bounded(64), testVersion: bounded(100), environment: z.enum(['browser-reported','restricted-container']), results: z.array(z.object({ name: bounded(300), passed: z.boolean() }).strict()).max(30), error: bounded(1000).optional(), at: bounded(80) }).strict();
function validArtifactContent(kind:'code'|'diagram'|'text',content:z.infer<typeof contentSchema>):boolean {
  if(kind==='code')return !!content.code?.trim()&&!content.text&&content.nodes===undefined&&content.edges===undefined;
  if(kind==='text')return !!content.text?.trim()&&!content.code&&content.nodes===undefined&&content.edges===undefined;
  const nodes=content.nodes??[],ids=new Set(nodes.map(node=>node.id));
  return !content.code&&!content.text&&nodes.length>0&&ids.size===nodes.length&&!content.edges?.some(edge=>!ids.has(edge.from)||!ids.has(edge.to));
}
const browserTestVersion = (taskId: string) => {
  const exercise = curriculum.find(item => item.id === taskId && item.tests);
  return exercise?.tests ? `browser-${createHash('sha256').update(exercise.tests).digest('hex').slice(0,20)}` : undefined;
};
export const browserTestVersions = (): Record<string,string> => Object.fromEntries(curriculum.flatMap(task => {
  const version = browserTestVersion(task.id);
  return version ? [[task.id,version]] : [];
}));
export function artifactCheckFreshness(taskId: string, check: {testVersion:string;environment:'browser-reported'|'restricted-container'}): 'current'|'stale'|'unverified' {
  if(check.environment==='restricted-container')return 'unverified';
  const version=browserTestVersion(taskId);
  return version && check.testVersion===version ? 'current' : 'stale';
}
const checkId = (artifactId: string, testVersion: string, environment: 'browser-reported'|'restricted-container', results: {name:string;passed:boolean}[], error?: string) => `check-${hash([artifactId,testVersion,environment,results,error]).slice(0,48)}`;
const artifactChecksMatch = (artifact: {id:string;taskId:string;kind:'code'|'diagram'|'text';contentHash:string}, checks: z.infer<typeof checkSchema>[]) => checks.every(check => {
  if (artifact.kind !== 'code' || check.codeHash !== artifact.contentHash || check.id !== checkId(artifact.id,check.testVersion,check.environment,check.results,check.error)) return false;
  // Historical checks retain integrity even when the curriculum suite changes.
  if (check.environment === 'browser-reported') return /^browser-[a-f0-9]{20}$/.test(check.testVersion);
  return (artifact.taskId === 'signals' || artifact.taskId === 'race') && /^angular-rxjs-v1:sha256:[a-f0-9]{64}$/.test(check.testVersion);
});
export const artifactSchema = z.object({ id: bounded(100), taskId: bounded(120), kind: z.enum(['code','diagram','text']), content: contentSchema, contentHash: bounded(64), revision: z.number().int().min(1), createdAt: bounded(80), checks: z.array(checkSchema).max(50) }).strict().superRefine((artifact, ctx) => {
  const contentHash=hash({kind:artifact.kind,content:artifact.content});
  if(!validArtifactContent(artifact.kind,artifact.content))ctx.addIssue({code:z.ZodIssueCode.custom,path:['content'],message:'Artifact content does not match its saved type or is empty.'});
  if(artifact.contentHash!==contentHash)ctx.addIssue({code:z.ZodIssueCode.custom,path:['contentHash'],message:'Artifact content hash does not match its saved content.'});
  if(artifact.id!==`artifact-${hash([artifact.taskId,contentHash]).slice(0,48)}`)ctx.addIssue({code:z.ZodIssueCode.custom,path:['id'],message:'Artifact id does not match its task and content.'});
  if(!artifactChecksMatch(artifact,artifact.checks))ctx.addIssue({code:z.ZodIssueCode.custom,path:['checks'],message:'Check evidence does not match this artifact revision and supported test version.'});
});
export type ArtifactRevision = z.infer<typeof artifactSchema>;
const supportedStoryCompetencies = new Set(rolePacks.flatMap(pack=>pack.competencies.map(competency=>competency.id)));
const storyInput = z.object({ id: bounded(100).optional(), title: bounded(200).min(1), situation: bounded(1500).min(1), task: bounded(1500).optional().default(''), action: bounded(2000).min(1), ownership: bounded(1000).min(1), tradeoffs: bounded(1500), outcome: bounded(1500).optional(), competencies: z.array(bounded(100).min(1)).min(1).max(8).refine(ids=>new Set(ids).size===ids.length&&ids.every(id=>supportedStoryCompetencies.has(id)),{message:'Story competencies must be unique supported competency IDs.'}), sourceQuote: bounded(8000).min(1), confirmed: z.boolean(), useInPractice: z.boolean().optional().default(false) }).strict();
const storyFacts = (story: Pick<z.infer<typeof storyInput>,'situation'|'task'|'action'|'ownership'|'tradeoffs'|'outcome'|'sourceQuote'>) => [story.situation,story.task,story.action,story.ownership,story.tradeoffs,story.outcome].every(value=>!value||story.sourceQuote.includes(value));
const missingOutcomePrompt='What outcome did you actually observe? It is fine to say it was not measured.';
const storySchema = storyInput.extend({ targetReference:targetReferenceSchema.optional(), id: bounded(100).min(1), updatedAt: bounded(80), missing: z.array(bounded(100)).max(5) }).superRefine((story,ctx)=>{
  if(!storyFacts(story))ctx.addIssue({code:z.ZodIssueCode.custom,path:['sourceQuote'],message:'Story facts must appear in the candidate source statement.'});
  const expectedMissing=story.outcome?.trim()?[]:[missingOutcomePrompt];
  if(JSON.stringify(story.missing)!==JSON.stringify(expectedMissing))ctx.addIssue({code:z.ZodIssueCode.custom,path:['missing'],message:'Missing-outcome prompts must match the saved outcome.'});
});
const deliverySchema = z.object({ id: bounded(100), interviewId: bounded(100), createdAt: bounded(80), methodVersion: z.literal('observable-delivery-v1'), suggestions: z.array(z.object({ turnId: bounded(100), quote: bounded(1000), observation: bounded(1000), drill: bounded(1000) })).max(8), note: bounded(2000) });
const outcomeInput = z.object({ idempotencyKey: bounded(100).min(1), competencyId: bounded(100).min(1), sessionId: bounded(100).optional(), phase: z.enum(['baseline','practice','novel-check','delayed-check','usefulness','withdrawal']), activeMinutes: z.number().finite().min(0).max(480), assistance: z.enum(['none','hint','worked-example','unknown']), itemId: bounded(100).optional(), score: z.number().finite().min(0).max(100).optional(), usefulness: z.number().int().min(1).max(5).optional(), rubricVersion: bounded(100).optional(), evaluator: bounded(200).optional(), note: bounded(1000).optional() }).strict();
const outcomeSchema = outcomeInput.extend({ id: bounded(100), recordedAt: bounded(80), source: z.literal('candidate-reported') });
function validateOutcomeReference(store: VaultStore, owner: string, input: z.infer<typeof outcomeInput>): void {
  if (input.sessionId === undefined) return;
  const interview = store.get<Interview>(owner, 'interviews', input.sessionId);
  const check = store.get<RecallCheck>(owner, 'recall-checks', input.sessionId);
  if (!interview && !check) throw Object.assign(new Error('Referenced assessment not found.'), { statusCode: 404 });
  const profile = store.get<Profile>(owner, 'profile', 'main');
  const candidates: { competencyId: string; itemId: string; score?: number; rubricVersion: string; evaluator?: string; assistance: string }[] = [];
  if (interview?.status === 'completed' && profile && goalFingerprint(interview.profileSnapshot) === goalFingerprint(profile)) {
    const corrections = store.list<z.infer<typeof correctionSchema>>(owner, 'corrections');
    for (const turn of interview.turns) {
      if (turn.assessment?.status !== 'assessed' || typeof turn.assessment.score !== 'number' || corrections.some(item => item.interviewId === interview.id && item.turnId === turn.id)) continue;
      candidates.push({ competencyId: interview.learningTarget?.competencyId ?? `round:${interview.round}`, itemId: `interview-item-${createHash('sha256').update(turn.question).digest('hex').slice(0,32)}`, score: turn.assessment.score, rubricVersion: turn.assessment.rubricVersion, evaluator: `${interview.provider}:${interview.model ?? 'unresolved-default'}`, assistance: interview.mode === 'exam' && interview.integrity.length === 0 ? 'none' : 'unknown' });
    }
  }
  if (check?.status === 'assessed' && check.assessment?.status === 'assessed' && typeof check.assessment.score === 'number' && profile && check.goalFingerprint === goalFingerprint(profile) && check.transcriptionQuality !== 'uncertain') {
    const superseded = store.list<{ supersedesObservationIds?: string[] }>(owner, 'learner-observations').some(item => check.learnerObservationId && item.supersedesObservationIds?.includes(check.learnerObservationId));
    if (!superseded) candidates.push({ competencyId: check.competencyId, itemId: check.itemId, score: check.assessment.score, rubricVersion: check.assessment.rubricVersion, evaluator: check.evaluator, assistance: check.assistance });
  }
  const matches = candidates.some(candidate => (['competencyId','itemId','score','rubricVersion','evaluator','assistance'] as const).every(field => input[field] === undefined || input[field] === candidate[field]));
  if (!matches) throw Object.assign(new Error('Outcome metadata must match one current supported assessment in the referenced session.'), { statusCode: 409 });
}
const consentSchema = z.object({ enabled: z.boolean(), updatedAt: bounded(80), purpose: z.literal('learning-outcomes-v1') });
const correctionSchema = z.object({ id: bounded(100), interviewId: bounded(100), turnId: bounded(100), text: bounded(18000), updatedAt: bounded(80), invalidatesAssessment: z.literal(true) });
export const practiceStateSchema = z.object({ catalogExposures:catalogExposuresSchema.default([]), artifacts: z.array(artifactSchema).max(2000), stories: z.array(storySchema).max(200), delivery: z.array(deliverySchema).max(1000), outcomes: z.array(outcomeSchema).max(10000), corrections: z.array(correctionSchema).max(2000), consent: consentSchema.optional() }).strict();
export type PracticeState = z.infer<typeof practiceStateSchema>;
const collections = { catalogExposures:'catalog-exposures', artifacts:'artifacts', stories:'stories', delivery:'delivery', outcomes:'outcomes', corrections:'corrections' } as const;
type SourceMeasurement = {
  id: string; sessionId: string; turnId?: string; sourceKind: 'interview'|'recall-check';
  purpose: 'interview'|'diagnostic'|'retrieval'|'practice'; at: string; competencyId: string; itemId: string;
  score: number; rubricVersion: string; evaluator?: string; assistance: 'none'|'hint'|'worked-example'|'unknown';
  exposure: 'unseen-bank-item'|'repeated-item'|'unknown'; delay: 'immediate'|'delayed'|'unknown'; actualDelaySeconds?: number;
};
function supportedCompetencies(profile: Profile): Set<string> {
  return new Set(selectRolePacks(profile).flatMap(pack=>pack.competencies.map(competency=>competency.id)));
}
function actualDelaySeconds(previousAt: string|undefined, currentAt: string|undefined): number|undefined {
  if(!previousAt||!currentAt)return undefined;
  const previous=Date.parse(previousAt),current=Date.parse(currentAt);
  if(!Number.isFinite(previous)||!Number.isFinite(current)||current<previous)return undefined;
  return Math.floor((current-previous)/1000);
}
function sourceMeasurements(store: VaultStore, owner: string): SourceMeasurement[] {
  const profile=store.get<Profile>(owner,'profile','main');
  if(!profile)return [];
  const supported=supportedCompetencies(profile), rows:SourceMeasurement[]=[];
  const corrections=store.list<z.infer<typeof correctionSchema>>(owner,'corrections');
  for(const interview of store.list<Interview>(owner,'interviews')){
    if(interview.status!=='completed'||goalFingerprint(interview.profileSnapshot)!==goalFingerprint(profile))continue;
    const competencyId=interview.learningTarget?.competencyId??`round:${interview.round}`;
    if(interview.learningTarget&&!supported.has(competencyId))continue;
    let previousElapsed:number|undefined;
    for(const turn of interview.turns){
      const assessment=turn.assessment;
      if(!turn.answer?.trim()||assessment?.status!=='assessed'||typeof assessment.score!=='number'||
        !assessment.evidence.some(item=>item.quote.length>=3&&turn.answer!.includes(item.quote))||
        corrections.some(item=>item.interviewId===interview.id&&item.turnId===turn.id)||
        turn.answerStartElapsedSeconds!==undefined||turn.answerEndElapsedSeconds!==undefined) {
        if(typeof turn.answerElapsedSeconds==='number')previousElapsed=turn.answerElapsedSeconds;
        continue;
      }
      const elapsed=typeof turn.answerElapsedSeconds==='number'?turn.answerElapsedSeconds:undefined;
      const interval=elapsed!==undefined&&previousElapsed!==undefined&&elapsed>=previousElapsed?Math.floor(elapsed-previousElapsed):undefined;
      rows.push({id:`interview:${interview.id}:${turn.id}`,sessionId:interview.id,turnId:turn.id,sourceKind:'interview',purpose:'interview',at:turn.answeredAt??turn.at,competencyId,itemId:`interview-item-${createHash('sha256').update(turn.question).digest('hex').slice(0,32)}`,score:assessment.score,rubricVersion:assessment.rubricVersion,evaluator:`${interview.provider}:${interview.model??'unresolved-default'}`,assistance:interview.mode==='exam'&&interview.integrity.length===0?'none':'unknown',exposure:'unknown',delay:interval===undefined?'unknown':interval>=86400?'delayed':'immediate',...(interval===undefined?{}:{actualDelaySeconds:interval})});
      if(elapsed!==undefined)previousElapsed=elapsed;
    }
  }
  const checks=store.list<RecallCheck>(owner,'recall-checks');
  for(const check of checks){
    if(check.status!=='assessed'||check.assessment?.status!=='assessed'||typeof check.assessment.score!=='number'||
      !supported.has(check.competencyId)||check.goalFingerprint!==goalFingerprint(profile)||check.transcriptionQuality==='uncertain')continue;
    const superseded=store.list<{supersedesObservationIds?:string[]}>(owner,'learner-observations').some(item=>Boolean(check.learnerObservationId&&item.supersedesObservationIds?.includes(check.learnerObservationId)));
    if(superseded)continue;
    const previous=check.previousCheckId?checks.find(item=>item.id===check.previousCheckId&&item.competencyId===check.competencyId&&item.goalFingerprint===check.goalFingerprint):undefined;
    const delaySeconds=actualDelaySeconds(previous?.attemptedAt,check.attemptedAt);
    rows.push({id:`recall-check:${check.id}`,sessionId:check.id,sourceKind:'recall-check',purpose:check.purpose,at:check.attemptedAt??check.createdAt,competencyId:check.competencyId,itemId:check.itemId,score:check.assessment.score,rubricVersion:check.assessment.rubricVersion,evaluator:check.evaluator,assistance:check.assistance,exposure:check.exposure,delay:delaySeconds===undefined?check.delay==='delayed'?'delayed':check.delay==='immediate'?'immediate':'unknown':delaySeconds>=86400?'delayed':'immediate',...(delaySeconds===undefined?{}:{actualDelaySeconds:delaySeconds})});
  }
  return rows.sort((a,b)=>a.at.localeCompare(b.at)||a.id.localeCompare(b.id));
}
export function exportPracticeState(store: VaultStore, owner: string): PracticeState {
  return practiceStateSchema.parse({ ...Object.fromEntries(Object.entries(collections).map(([field,kind]) => [field, store.list(owner,kind)])), consent: store.get(owner,'outcome-consent','main') });
}
export function importPracticeState(store: VaultStore, owner: string, raw: unknown): void {
  const incoming = practiceStateSchema.parse(raw);
  const merged=Object.fromEntries(Object.entries(collections).map(([field,kind])=>[field,[...new Map([...store.list<{id:string}>(owner,kind),...(incoming[field as keyof typeof collections]??[])].map(item=>[item.id,item])).values()]]));
  const state=practiceStateSchema.parse({...merged,consent:incoming.consent});
  for (const [field,kind] of Object.entries(collections)) for (const record of state[field as keyof typeof collections]) store.put(owner,kind,record.id,record);
  // Research consent must be given again after restore. Data remains exportable/deletable.
  if (state.consent) store.put(owner,'outcome-consent','main',{...state.consent,enabled:false,updatedAt:new Date().toISOString()});
}
export function createArtifactRevision(store: VaultStore, owner: string, raw: z.input<typeof artifactInput>): ArtifactRevision {
  const input = artifactInput.parse(raw);
  if(!validArtifactContent(input.kind,input.content))throw Object.assign(new Error(input.kind==='code'?'Provide code for this revision.':input.kind==='text'?'Provide an answer for this revision.':'A diagram needs saved nodes, and each edge must refer to unique saved nodes.'),{statusCode:400});
  const contentHash=hash({kind:input.kind,content:input.content}), id=`artifact-${hash([input.taskId,contentHash]).slice(0,48)}`;
  const existing=store.get<ArtifactRevision>(owner,'artifacts',id); if(existing) return existing;
  const previous=store.list<ArtifactRevision>(owner,'artifacts');
  if(previous.length>=2000)throw Object.assign(new Error('Artifact limit reached. Export or delete old practice data.'),{statusCode:409});
  const artifact:ArtifactRevision={id,taskId:input.taskId,kind:input.kind,content:input.content,contentHash,revision:Math.max(0,...previous.filter(item=>item.taskId===input.taskId&&item.kind===input.kind).map(item=>item.revision))+1,createdAt:new Date().toISOString(),checks:[]};
  return store.put(owner,'artifacts',id,artifact);
}
export function recordArtifactCheck(store: VaultStore, owner: string, artifactId: string, input: {testVersion:string;environment:'browser-reported'|'restricted-container';results:unknown[];error?:string}): ArtifactRevision {
  const artifact=store.get<ArtifactRevision>(owner,'artifacts',artifactId);
  if(!artifact)throw Object.assign(new Error('Artifact revision not found.'),{statusCode:404});
  if(artifact.kind!=='code')throw Object.assign(new Error('Execution checks can only attach to code revisions.'),{statusCode:400});
  if(input.environment==='browser-reported'&&input.testVersion!==browserTestVersion(artifact.taskId))throw Object.assign(new Error('Test version does not match the saved exercise.'),{statusCode:400});
  if(input.environment==='restricted-container'&&(!(artifact.taskId==='signals'||artifact.taskId==='race')||!/^angular-rxjs-v1:sha256:[a-f0-9]{64}$/.test(input.testVersion)))throw Object.assign(new Error('Container check does not match a supported local exercise runner.'),{statusCode:400});
  const results=input.results.slice(0,30).map(value=>{const item=value as Record<string,unknown>;return {name:String(item?.name??item?.message??item?.label??'Practice check').slice(0,300),passed:item?.passed===true};});
  const check=checkSchema.parse({...input,results,id:checkId(artifact.id,input.testVersion,input.environment,results,input.error),codeHash:artifact.contentHash,at:new Date().toISOString()});
  if(artifact.checks.some(item=>item.id===check.id))return artifact;
  return store.put(owner,'artifacts',artifact.id,{...artifact,checks:[...artifact.checks,check].slice(-50)});
}
function deliveryFor(interview: Interview, corrections: z.infer<typeof correctionSchema>[]) {
  const suggestions:z.infer<typeof deliverySchema>['suggestions']=[];
  for(const turn of interview.turns) {
    const corrected=corrections.find(item=>item.turnId===turn.id), answer=corrected?.text??turn.answer;
    if(!answer?.trim())continue;
    const beforeTurn=suggestions.length, words=answer.trim().split(/\s+/).length;
    const teamAction=answer.match(/\bwe\b/i);
    if(teamAction&&! /\bi\b/i.test(answer)) {
      const start=Math.max(0,teamAction.index!-240),end=Math.min(answer.length,teamAction.index!+360);
      suggestions.push({turnId:turn.id,quote:answer.slice(start,end),observation:'This answer describes team action using “we” without naming your own contribution. This is an optional structure observation, not a competence score.',drill:'Retell the same event using one sentence for the team result and one truthful sentence for your own action.'});
    }
    const quote=answer.slice(0,600);
    if(words>250)suggestions.push({turnId:turn.id,quote,observation:`This transcript answer contains approximately ${words} words. Length alone does not establish relevance, pace, or quality.`,drill:'Try a brief answer with context, your decision, and evidence; keep the longer version for follow-up questions.'});
    if(suggestions.length===beforeTurn)suggestions.push({turnId:turn.id,quote,observation:'Use this specific answer to review whether the listener can identify the situation, your decision, and the observed outcome. No delivery deficit is inferred.',drill:'Retell it aloud in your own words, then ask whether the main decision and its evidence are clear.'});
    if(suggestions.length>=8)break;
  }
  return deliverySchema.parse({id:`delivery-${hash([interview.id,interview.updatedAt,corrections]).slice(0,48)}`,interviewId:interview.id,createdAt:new Date().toISOString(),methodVersion:'observable-delivery-v1',suggestions:suggestions.slice(0,8),note:'Optional transcript structure coaching. Transcription may be inaccurate; corrections invalidate prior assessment for the corrected turn. Audio timing, interruptions, accent, emotion, honesty, personality, disability and camera use are not inferred or graded. No universal speaking-rate target is used.'});
}
export async function registerPracticeRoutes(app: FastifyInstance, store: VaultStore) {
  registerCatalogExposureRoutes(app,store);
  const sameTarget=(left:z.infer<typeof targetReferenceSchema>,right:z.infer<typeof targetReferenceSchema>)=>left.id===right.id&&left.version===right.version&&left.contentHash===right.contentHash;
  const practiceTarget=(owner:string,raw:unknown)=>{const {targetPacketId,expectedVersion}=z.object({targetPacketId:z.uuid().optional(),expectedVersion:z.coerce.number().int().positive().optional()}).parse(raw);if(Boolean(targetPacketId)!==Boolean(expectedVersion))throw Object.assign(new Error('Choose a target and its reviewed revision together.'),{statusCode:400});if(!targetPacketId)return undefined;const profile=store.get<Profile>(owner,'profile','main');if(!profile)throw Object.assign(new Error('Profile not found.'),{statusCode:404});return packetReference(resolvePacket(store,owner,targetPacketId,expectedVersion!,profile,'adaptive').snapshot);};
  const publicPacks=(packs:typeof rolePacks)=>packs.map(pack=>({...pack,competencies:pack.competencies.map(({questionItems,...competency})=>competency)}));
  app.get('/api/role-packs', async request => ({ packs:publicPacks(rolePacks), selected:publicPacks(selectRolePacks(store.get(request.ownerId,'profile','main'))), companyProcessGuides, note:'Original discussion prompts and rubrics. Linked sources ground lessons; they are not copied question banks. Only explicitly listed exercises have executable environments.' }));
  app.get('/api/practice',async request=>{const state=exportPracticeState(store,request.ownerId),target=practiceTarget(request.ownerId,request.query);return {...state,...(target?{stories:state.stories.filter(story=>!story.targetReference||sameTarget(story.targetReference,target)),targetReference:target}:{}),browserTestVersions:browserTestVersions()};});
  app.get('/api/practice/measurements',async request=>{
    if(!store.get<z.infer<typeof consentSchema>>(request.ownerId,'outcome-consent','main')?.enabled)throw Object.assign(new Error('Choose learning-outcome collection before viewing source-linked measurements.'),{statusCode:409});
    return {version:'source-measurements-v1',source:'owner-scoped-saved-assessments',studyEvidence:false,note:'These rows are source-linked assessment records, not validated learning outcomes or study evidence. Assistance remains visible; assisted or unassessed work does not establish independent ability.',rows:sourceMeasurements(store,request.ownerId)};
  });
  app.post('/api/practice/artifacts',async request=>{
    const input=artifactInput.parse(request.body);
    if(!store.get<LearningTask>(request.ownerId,'tasks',input.taskId)&&!curriculum.some(item=>item.id===input.taskId))throw Object.assign(new Error('Save or choose a known task before attaching a revision.'),{statusCode:404});
    return createArtifactRevision(store,request.ownerId,input);
  });
  app.post('/api/practice/artifacts/:id/checks',async request=>{
    const input=z.object({testVersion:bounded(100).min(1),results:z.array(z.object({name:bounded(300),passed:z.boolean()}).strict()).max(30),error:bounded(1000).optional()}).strict().parse(request.body);
    return recordArtifactCheck(store,request.ownerId,(request.params as {id:string}).id,{...input,environment:'browser-reported'});
  });
  app.put('/api/practice/stories',async request=>{
    const {targetPacketId,expectedVersion,...input}=storyInput.extend({targetPacketId:z.uuid().nullable().optional(),expectedVersion:z.number().int().positive().optional()}).parse(request.body),id=input.id??`story-${hash([input.title,input.situation]).slice(0,48)}`;
    const before=store.get<z.infer<typeof storySchema>>(request.ownerId,'stories',id);
    if(Boolean(targetPacketId)!==Boolean(expectedVersion))throw Object.assign(new Error('Choose a target and its reviewed revision together.'),{statusCode:400});
    const targetReference=targetPacketId?practiceTarget(request.ownerId,{targetPacketId,expectedVersion}):targetPacketId===null?undefined:before?.targetReference;
    if(!before&&store.list(request.ownerId,'stories').length>=200)throw Object.assign(new Error('Story limit reached.'),{statusCode:409});
    // Every factual field must be grounded in the candidate's reviewable original statement.
    if(!storyFacts(input))throw Object.assign(new Error('Include the exact factual fields in your source statement before confirming this story.'),{statusCode:400});
    const missing=input.outcome?.trim()?[]:[missingOutcomePrompt];
    return store.put(request.ownerId,'stories',id,{...input,id,missing,targetReference,updatedAt:new Date().toISOString()});
  });
  app.delete('/api/practice/stories/:id',async request=>{store.delete(request.ownerId,'stories',(request.params as {id:string}).id);return {ok:true};});
  app.get('/api/practice/stories/:id/prompts',async request=>{
    const story=store.get<z.infer<typeof storySchema>>(request.ownerId,'stories',(request.params as {id:string}).id);
    if(!story?.confirmed||!story.useInPractice)throw Object.assign(new Error('Confirm this story and opt in to practice use before rehearsal.'),{statusCode:409});
    const target=practiceTarget(request.ownerId,request.query);if(target&&story.targetReference&&!sameTarget(story.targetReference,target))throw Object.assign(new Error('This story belongs to a different target revision. Review its context before reuse.'),{statusCode:409});
    return {storyId:story.id,targetReference:story.targetReference,competencies:story.competencies,prompts:['Describe a decision you made under uncertainty.','Tell me about a trade-off you would reconsider today.','Describe a time your contribution changed a team outcome.'],followups:[`In “${story.title}”, what did you personally do and what did others own?`,...story.missing,'What would you change if the time or reliability constraint changed?'],note:'Recall the real event aloud. These are prompts, not a script or invented achievement.'};
  });
  const deliverySource = (owner: string, interviewId: string) => {
    const interview=store.get<Interview>(owner,'interviews',interviewId);
    if(!interview)throw Object.assign(new Error('Interview not found.'),{statusCode:404});
    if(interview.status!=='completed')throw Object.assign(new Error('Complete the interview before requesting delivery coaching.'),{statusCode:409});
    const corrections=store.list<z.infer<typeof correctionSchema>>(owner,'corrections').filter(item=>item.interviewId===interviewId);
    const sources=interview.turns.filter(turn=>turn.answer?.trim()).map(turn=>({turnId:turn.id,text:corrections.find(item=>item.turnId===turn.id)?.text??turn.answer!,correctionId:corrections.find(item=>item.turnId===turn.id)?.id}));
    if(!sources.length)throw Object.assign(new Error('No transcript answers are available to review.'),{statusCode:409});
    return {interview,corrections,sources,sourceHash:hash(sources)};
  };
  app.get('/api/practice/delivery/:interviewId/source',async request=>{
    const {interviewId}=z.object({interviewId:bounded(100).min(1)}).parse(request.params);
    const {sources,sourceHash}=deliverySource(request.ownerId,interviewId);
    return {interviewId,sources,sourceHash};
  });
  app.post('/api/practice/delivery',async request=>{
    const input=z.object({interviewId:bounded(100).min(1),sourceHash:z.string().regex(/^[a-f0-9]{64}$/),recognitionQuality:z.literal('adequate'),consent:z.literal(true)}).strict().parse(request.body);
    const {interview,corrections,sources,sourceHash}=deliverySource(request.ownerId,input.interviewId);
    if(input.sourceHash!==sourceHash)throw Object.assign(new Error('The transcript changed. Review and confirm the current transcript before requesting delivery coaching.'),{statusCode:409});
    const result=deliveryFor(interview,corrections);
    const metrics=buildDeliveryMetrics({consent:input.consent,transcript:sources.map(item=>item.text).join('\n'),sourceHash});
    // Timing has no trusted voiced spans in saved transcripts; never infer acoustics from elapsed call time.
    store.put(request.ownerId,'delivery',result.id,result);
    return {...result,metrics};
  });
  app.delete('/api/practice/delivery/:id',async request=>{const {id}=z.object({id:bounded(100).min(1)}).parse(request.params);store.delete(request.ownerId,'delivery',id);return {ok:true};});
  app.put('/api/practice/corrections',async request=>{
    const input=z.object({interviewId:bounded(100).min(1),turnId:bounded(100).min(1),text:bounded(18000).min(1)}).strict().parse(request.body),interview=store.get<Interview>(request.ownerId,'interviews',input.interviewId);
    if(!interview?.turns.some(turn=>turn.id===input.turnId&&turn.answer!==undefined))throw Object.assign(new Error('Submitted answer not found.'),{statusCode:404});
    if(interview.status!=='completed')throw Object.assign(new Error('Complete the interview before correcting its transcript.'),{statusCode:409});
    const correctionId=`correction-${hash([input.interviewId,input.turnId]).slice(0,48)}`;
    const priorEvidence=store.list<any>(request.ownerId,'learner-observations').filter(item=>item.sourceIds.includes(input.turnId)&&!item.sourceIds.includes(correctionId));
    for(const prior of priorEvidence) appendLearnerObservation(store,request.ownerId,{idempotencyKey:`transcript-correction:${correctionId}:${prior.id}:${hash(input.text).slice(0,16)}`,assessmentGroupId:prior.assessmentGroupId,identity:prior.identity,sourceKind:'candidate-answer',sourceIds:[input.interviewId,input.turnId,correctionId],candidateResponse:input.text,candidateQuote:'',assistance:prior.assistance,uncertainty:'high',evaluation:{status:'not-assessed',reason:'Transcript correction invalidated the prior assessment; reassess the corrected answer separately.'},supersedesObservationIds:[prior.id],at:new Date().toISOString()});
    rebuildLearnerState(store,request.ownerId);
    for(const delivery of store.list<z.infer<typeof deliverySchema>>(request.ownerId,'delivery'))if(delivery.interviewId===input.interviewId)store.delete(request.ownerId,'delivery',delivery.id);
    return store.put(request.ownerId,'corrections',correctionId,{...input,id:correctionId,updatedAt:new Date().toISOString(),invalidatesAssessment:true});
  });
  app.put('/api/practice/consent',async request=>{
    const {enabled}=z.object({enabled:z.boolean()}).strict().parse(request.body);
    return store.put(request.ownerId,'outcome-consent','main',{enabled,updatedAt:new Date().toISOString(),purpose:'learning-outcomes-v1'});
  });
  app.post('/api/practice/outcomes',async request=>{
    const input=outcomeInput.parse(request.body);
    if(!store.get<z.infer<typeof consentSchema>>(request.ownerId,'outcome-consent','main')?.enabled)throw Object.assign(new Error('Choose learning-outcome collection before recording an event.'),{statusCode:409});
    validateOutcomeReference(store,request.ownerId,input);
    const id=`outcome-${hash(input.idempotencyKey).slice(0,48)}`,existing=store.get<z.infer<typeof outcomeSchema>>(request.ownerId,'outcomes',id);
    if(existing){const {id:_id,recordedAt:_at,source:_source,...saved}=existing;if(JSON.stringify(saved)!==JSON.stringify(input))throw Object.assign(new Error('This event key was already used for different data.'),{statusCode:409});return existing;}
    if(store.list(request.ownerId,'outcomes').length>=10000)throw Object.assign(new Error('Outcome event limit reached.'),{statusCode:409});
    return store.put(request.ownerId,'outcomes',id,{...input,id,recordedAt:new Date().toISOString(),source:'candidate-reported'});
  });
  app.delete('/api/practice/outcomes',async request=>{store.transaction(()=>{for(const item of store.list<{id:string}>(request.ownerId,'outcomes'))store.delete(request.ownerId,'outcomes',item.id);store.delete(request.ownerId,'outcome-consent','main');});return {ok:true};});
}
