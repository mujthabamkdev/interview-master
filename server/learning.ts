import { normalizeTimeZone, localDateKey, addCalendarDays, calendarWeekday, isCalendarDate } from '../shared/practice-time.js';
import { resolvedIdentity } from './learner-evidence.js';
import { goalFingerprint as profileGoalFingerprint } from './learner-identity.js';
import { selectRolePacks } from './role-packs.js';
import type { LearnerMemory, Interview, LearningTask, Profile } from '../shared/types.js';
import type { TargetReference } from '../shared/target-packets.js';
import type { LearnerEvidenceBackup } from '../shared/evidence-contract.js';
export interface SkillSignal {skill:string; attempts:number; independentAttempts:number; latestScore:number|null; trend:'insufficient_evidence'|'improving'|'plateau'|'needs_review'; evidence:string[];next:string}
export function buildLearningPlan(profile:Profile,interviews:Interview[],tasks:LearningTask[],now=new Date(),targetReference?:TargetReference) {
 const completed=interviews.filter(s=>s.status==='completed');
 const independent=completed.filter(s=>s.mode==='exam'&&s.integrity.length===0);
 const observed=new Map<string,{score:number;at:string;independent:boolean;quote:string;provider:string;rubric:string;sessionId:string;skill:string;itemId:string;question:string}[]>();
 const roundSkill:Record<string,string>={project:'Project deep dive',technical:'Technical reasoning',coding:'Coding',writing:'Technical writing',design:'System design',behavioral:'Behavioral',hr:'HR'};
 const seenItems=new Set<string>(),seenQuestions=new Set<string>();
 for(const session of [...completed].sort((a,b)=>a.createdAt.localeCompare(b.createdAt)))for(const turn of session.turns){
  const assessment=turn.assessment;
  if(profileGoalFingerprint(session.profileSnapshot)!==profileGoalFingerprint(profile))continue;
  const title=roundSkill[session.round]??session.round;
  const target=turn.assessmentTarget,evaluator=turn.assessmentEvaluator;
  const question=turn.question.trim().replace(/\s+/g,' ');
  const key=JSON.stringify(target?[target.competencyId,target.difficultyId]:[session.round,question,session.profileSnapshot.experience.trim().toLowerCase()]);
  const itemId=target?.itemId??question;
  const itemKey=JSON.stringify([target?.competencyId,itemId]);
  const novel=target?.exposure==='novel'&&!seenItems.has(itemKey)&&!seenQuestions.has(question);
  seenItems.add(itemKey);seenQuestions.add(question);
  if(assessment?.status!=='assessed'||assessment.score===undefined)continue;
  const quote=assessment.evidence.find(evidence=>evidence.quote.trim().length>=3&&turn.answer?.includes(evidence.quote))?.quote;
  if(!quote)continue;
  // Match durable evidence: spoken transcripts remain high uncertainty; only
  // a high-confidence text assessment has uncertainty 'none'.
  const certain=turn.answerStartElapsedSeconds===undefined&&turn.answerEndElapsedSeconds===undefined&&assessment.confidence==='high';
  const observations=observed.get(key)??[];
  observations.push({score:assessment.score,at:turn.at,independent:certain&&session.mode==='exam'&&session.integrity.length===0&&target?.assistance==='none'&&novel&&resolvedIdentity(evaluator?.evaluator)&&resolvedIdentity(evaluator?.modelVersion)&&resolvedIdentity(assessment.rubricVersion),quote,provider:JSON.stringify(evaluator),rubric:assessment.rubricVersion,sessionId:session.id,skill:target?target.competencyId:`${title}: ${question.slice(0,100)}`,itemId,question});
  observed.set(key,observations);
 }
 const signals:SkillSignal[]=[];
 for(const values of observed.values()){
  values.sort((a,b)=>a.at.localeCompare(b.at));
  const last=values.at(-1)!;
  const perSession=new Map<string,typeof values[number]>();
  for(const item of values)if(!perSession.has(item.sessionId)||item.at>=perSession.get(item.sessionId)!.at)perSession.set(item.sessionId,item);
  const independentValues=[...perSession.values()].filter(item=>item.independent);
  // Compare only independent answers assessed under the same rubric and resolved evaluator/model.
  const comparable=independentValues.filter(v=>v.provider===last.provider&&v.rubric===last.rubric);
  let trend:SkillSignal['trend']='insufficient_evidence';
  if(comparable.length>=3){const recent=comparable.slice(-3);const delta=recent[2]!.score-recent[0]!.score;trend=delta>8?'improving':delta < -8?'needs_review':'plateau';}
  signals.push({skill:last.skill,attempts:perSession.size,independentAttempts:independentValues.length,latestScore:last.score,trend,evidence:values.map(v=>v.quote).filter(Boolean).slice(-2),next:trend==='plateau'?'Change approach: work through a prerequisite, explain it aloud, then try a new problem.':'Practice a related task, then reassess independently on a different problem.'});
 }
 const outstanding=tasks.filter(t=>!t.completed).sort((a,b)=>Number(Boolean(a.prerequisiteIds?.length))-Number(Boolean(b.prerequisiteIds?.length))||Number(Boolean(b.sessionId))-Number(Boolean(a.sessionId))||a.dueAt.localeCompare(b.dueAt));
 const minutes=Math.max(0,Math.round(profile.weeklyHours*60)),daily=profile.dailyMinutes??Math.min(240,minutes),days=new Set(profile.studyDays??[0,1,2,3,4,5,6]);
 const schedulingTimezone=normalizeTimeZone(profile.timeZone),today=localDateKey(now,schedulingTimezone);
 const target=isCalendarDate(profile.targetDate)?profile.targetDate:undefined;
 const slots:{date:string;remaining:number}[]=[];for(let offset=0;offset<7;offset++){const date=addCalendarDays(today,offset);if(days.has(calendarWeekday(date))&&(!target||date<=target))slots.push({date,remaining:daily});}
 let remaining=minutes;const scheduled:LearningTask[]=[],calendar:{taskId:string;title:string;date:string;minutes:number}[]=[],reasons=new Map<string,string>();
 for(const task of outstanding){
  if(task.planState==='deferred'){reasons.set(task.id,task.planReason||'You deferred this assignment; the saved work is retained.');continue;}
  const prerequisites=(task.prerequisiteIds??[]).filter(id=>!tasks.some(item=>item.id===id&&item.completed));
  if(prerequisites.length){reasons.set(task.id,'Complete the prerequisite task before this harder drill. Completion orders work; it does not certify competence.');continue;}
  if(scheduled.length>=5){reasons.set(task.id,'Retained in backlog so the next-action set stays small.');continue;}
  const slot=slots.find(day=>day.remaining>=task.durationMinutes);
  if(task.durationMinutes>remaining||!slot){reasons.set(task.id,target&&target<today?'Interview date has passed. Update your target date to schedule more work.':'Retained in backlog; no remaining study day fits this full estimate before the interview within your daily and weekly limits.');continue;}
  slot.remaining-=task.durationMinutes;remaining-=task.durationMinutes;scheduled.push(task);calendar.push({taskId:task.id,title:task.title,date:slot.date,minutes:task.durationMinutes});reasons.set(task.id,'Fits your current study days, daily/weekly budget and interview date.');
 }
 const backlog=outstanding.filter(task=>!scheduled.some(entry=>entry.id===task.id));
 return {
  ...(targetReference?{targetReference}:{}),generatedAt:now.toISOString(),weeklyMinutes:minutes,completedInterviews:completed.length,independentInterviews:independent.length,
  signals,outstanding,backlog,calendar,schedulingTimezone,recommended:[],scheduledMinutes:scheduled.reduce((sum,task)=>sum+task.durationMinutes,0),
  decisions:outstanding.map(task=>({taskId:task.id,action:scheduled.some(entry=>entry.id===task.id)?'keep':'defer',reason:reasons.get(task.id)!})),
  schedule:scheduled.map(task=>({title:task.title,count:1,minutesEach:task.durationMinutes})),
  note:'Coaching signals are not hiring predictions. A trend requires three novel, source-supported, certain items for the same competency and difficulty, resolved evaluator/model and rubric across distinct independent exam sessions. Repeated exposure, unresolved identities and round-level similarity do not establish improvement or retention. Sparse evidence is insufficient evidence.'
 };
}

/** Derived resolution of one source gap; never task completion or competency mastery. */
export function linkedRetestState(evidence:LearnerEvidenceBackup, targetObservationId:string, correctionAttemptId?:string): {status:'resolved'|'open';correctionAttemptId:string;retestAttemptId?:string}|undefined {
 const superseded=new Set(evidence.observations.flatMap(item=>item.supersedesObservationIds??[]));
 const target=evidence.observations.find(item=>item.id===targetObservationId&&!superseded.has(item.id)&&item.sourceKind==='candidate-answer'&&item.evaluation.status==='assessed');
 if(!target?.attemptId||target.evaluation.status!=='assessed')return;
 const supportedObservation=(attempt:LearnerEvidenceBackup['attempts'][number])=>evidence.observations.some(item=>!superseded.has(item.id)&&item.attemptId===attempt.id&&item.sourceKind==='candidate-answer'&&item.evaluation.status==='assessed'&&item.candidateResponse===attempt.candidateResponse&&item.candidateQuote===attempt.candidateQuote&&item.assessmentGroupId===attempt.assessmentGroupId&&item.assistance===attempt.assistance&&item.exposure===attempt.exposure&&item.uncertainty===attempt.uncertainty&&item.candidateQuote.trim().length>=3&&item.candidateResponse.includes(item.candidateQuote)&&JSON.stringify(item.evaluation)===JSON.stringify(attempt.evaluation)&&JSON.stringify(item.identity)===JSON.stringify(attempt.identity)&&item.sourceIds.length===attempt.sourceIds.length&&item.sourceIds.every(id=>attempt.sourceIds.includes(id)));
 const compatible=(attempt:LearnerEvidenceBackup['attempts'][number])=>attempt.identity.competencyId===target.identity.competencyId&&attempt.identity.difficultyId===target.identity.difficultyId;
 const correction=(correctionAttemptId?evidence.attempts.find(item=>item.id===correctionAttemptId&&compatible(item)&&supportedObservation(item)):undefined)??evidence.attempts.filter(item=>item.targetObservationId===target.id&&item.remediationType!=='retest'&&compatible(item)&&supportedObservation(item)).sort((a,b)=>b.at.localeCompare(a.at))[0]??evidence.attempts.find(item=>item.id===target.attemptId);
 if(!correction)return;
 const eligible=evidence.attempts.filter(item=>item.targetObservationId===target.id&&item.retestOfAttemptId===correction.id&&item.remediationType==='retest'&&compatible(item)&&item.identity.itemId!==target.identity.itemId&&item.identity.itemId!==correction.identity.itemId&&item.assessmentGroupId!==target.assessmentGroupId&&item.assessmentGroupId!==correction.assessmentGroupId&&item.sourceKind==='candidate-answer'&&item.exposure==='novel'&&item.assistance==='none'&&item.uncertainty==='none'&&item.at>=correction.at&&supportedObservation(item)&&item.evaluation.status==='assessed'&&correction.evaluation.status==='assessed'&&item.evaluation.rubricVersion===correction.evaluation.rubricVersion&&item.evaluation.rubricVersion===target.evaluation.rubricVersion&&item.evaluation.evaluator===correction.evaluation.evaluator&&item.evaluation.modelVersion===correction.evaluation.modelVersion&&[item.evaluation.evaluator,item.evaluation.modelVersion,item.evaluation.rubricVersion].every(resolvedIdentity)).sort((a,b)=>b.at.localeCompare(a.at));
 const latest=eligible[0];
 return {status:latest?.evaluation.status==='assessed'&&latest.evaluation.outcome==='demonstrated'?'resolved':'open',correctionAttemptId:correction.id,...(latest?{retestAttemptId:latest.id}:{})};
}

/** Rebuilt from source records on every request; assistant claims never become evidence. */
export function buildLearnerMemory(profile: Profile, interviews: Interview[], limit = 16, checks: {id:string;competencyId:string;goalFingerprint:string;answer?:string;assessment?:Interview['assessment'];status:string;assistance:string;transcriptionQuality:string;attemptedAt?:string;createdAt?:string;targetObservationId?:string;evaluator?:string;supersedes?:string;purpose?:string;artifactId?:string;artifactTaskId?:string;artifactKind?:string;artifactRevision?:number;learnerObservationId?:string;learnerAttemptId?:string}[] = [], durableEvidence?: LearnerEvidenceBackup, tasks: Pick<LearningTask,'targetObservationId'|'targetAttemptId'|'competencyId'>[] = []): LearnerMemory {
 const goalFingerprint=profileGoalFingerprint(profile);
 const observations: LearnerMemory['observations'] = [];
 const unresolved: LearnerMemory['unresolved'] = [];
 const supersededObservations=new Set(durableEvidence?.observations.flatMap(item=>item.supersedesObservationIds??[])??[]);
 for (const session of interviews.filter(item=>item.status==='completed'&&profileGoalFingerprint(item.profileSnapshot)===goalFingerprint)) for (const turn of session.turns) {
  const assessment=turn.assessment;
  if(!turn.answer || assessment?.status!=='assessed')continue;
  for(const [index,evidence] of assessment.evidence.entries()) {
   if(evidence.quote.length<3 || !turn.answer.includes(evidence.quote))continue;
   const id=`${session.id}:${turn.id}:${index}`;
   const competencyId=turn.assessmentTarget?.competencyId??session.learningTarget?.competencyId??session.textDrill?.competencyId??`round:${session.round}`;
   const durable=durableEvidence?.observations.find(item=>!supersededObservations.has(item.id)&&item.sourceKind==='candidate-answer'&&item.evaluation.status==='assessed'&&item.identity.competencyId===competencyId&&item.sourceIds.includes(session.id)&&item.sourceIds.includes(turn.id)&&item.candidateResponse===turn.answer&&item.candidateQuote===evidence.quote);
   const attempt=durable?.attemptId?durableEvidence?.attempts.find(item=>item.id===durable.attemptId&&item.sourceKind==='candidate-answer'&&item.sourceIds.includes(session.id)&&item.sourceIds.includes(turn.id)&&item.candidateResponse===turn.answer&&item.candidateQuote===evidence.quote&&item.identity.competencyId===durable.identity.competencyId&&item.identity.itemId===durable.identity.itemId&&item.identity.difficultyId===durable.identity.difficultyId):undefined;
   observations.push({id,source:{sessionId:session.id,turnId:turn.id,...(durable&&attempt?{observationId:durable.id,attemptId:attempt.id}:{})},competencyId,quote:evidence.quote.slice(0,1000),observation:evidence.observation.slice(0,600),at:turn.at,assisted:session.mode!=='exam'||session.integrity.length>0,uncertainty:assessment.confidence==='high'?'medium':'high',rubricVersion:assessment.rubricVersion,evaluator:turn.assessmentEvaluator?`${turn.assessmentEvaluator.evaluator}:${turn.assessmentEvaluator.modelVersion}`:'unresolved'});
   for(const [number,text] of assessment.improvements.entries()) unresolved.push({id:`${id}:gap:${number}`,sourceId:id,competencyId,text:text.slice(0,600)});
  }
 }
 const superseded=new Set(checks.map(check=>check.supersedes).filter(Boolean));
 const latestPractice=new Map<string,typeof checks[number]>();
 for(const check of checks.filter(item=>item.goalFingerprint===goalFingerprint&&item.purpose==='practice')){
  const key=JSON.stringify([check.artifactTaskId,check.artifactKind,check.competencyId]),prior=latestPractice.get(key);
  if(!prior||(check.artifactRevision??0)>(prior.artifactRevision??0)||check.artifactRevision===prior.artifactRevision&&(check.attemptedAt??'')>(prior.attemptedAt??''))latestPractice.set(key,check);
 }
 const allowed=new Set(selectRolePacks(profile).flatMap(pack=>pack.competencies.map(competency=>competency.id)));
 for(const check of checks) {
  if(check.goalFingerprint!==goalFingerprint||check.status!=='assessed'||check.transcriptionQuality==='uncertain'||!check.answer||check.assessment?.status!=='assessed'||!allowed.has(check.competencyId)||superseded.has(check.id))continue;
  const durable=check.learnerObservationId?durableEvidence?.observations.find(item=>item.id===check.learnerObservationId):undefined;
  if(durableEvidence&&check.learnerObservationId&&(!durable||supersededObservations.has(durable.id)||durable.sourceKind!=='candidate-answer'||durable.evaluation.status!=='assessed'||durable.candidateResponse!==check.answer||!durable.sourceIds.includes(check.id)))continue;
  if(check.purpose==='practice'&&latestPractice.get(JSON.stringify([check.artifactTaskId,check.artifactKind,check.competencyId]))?.id!==check.id)continue;
  for(const [index,evidence]of check.assessment.evidence.entries()) {
   if(evidence.quote.length<3||!check.answer.includes(evidence.quote))continue;
   const id=`${check.id}:${index}`;
   observations.push({id,source:{sessionId:'recall-checks',turnId:check.id,checkId:check.id,...(check.artifactId?{artifactId:check.artifactId,taskId:check.artifactTaskId}:{}),...(durable?{observationId:durable.id,attemptId:durable.attemptId}:{})},competencyId:check.competencyId,quote:evidence.quote.slice(0,1000),observation:evidence.observation.slice(0,600),at:check.attemptedAt??'',assisted:check.assistance!=='none',uncertainty:check.assessment.confidence==='high'?'medium':'high',rubricVersion:check.assessment.rubricVersion,evaluator:check.evaluator??'unresolved'});
   for(const[number,text]of check.assessment.improvements.entries())unresolved.push({id:`${id}:gap:${number}`,sourceId:id,competencyId:check.competencyId,text:text.slice(0,600)});
  }
 }
 if(durableEvidence)for(const observation of observations){
  const corrections=checks.filter(check=>check.goalFingerprint===goalFingerprint&&check.purpose==='practice'&&check.status==='assessed'&&check.targetObservationId===observation.source.observationId&&check.learnerAttemptId);
  const latestCorrection=corrections.filter(check=>!corrections.some(other=>other.artifactKind===check.artifactKind&&(other.artifactRevision??0)>(check.artifactRevision??0))).sort((a,b)=>(b.createdAt??b.attemptedAt??'').localeCompare(a.createdAt??a.attemptedAt??''))[0];
  // Task source selection uses saved artifact chronology, unlike review creation.
  // A later review of older work must not replace that canonical correction.
  const canonicalTask=tasks.find(task=>task.targetObservationId===observation.source.observationId&&task.competencyId===observation.competencyId&&task.targetAttemptId);
  const state=observation.source.observationId?linkedRetestState(durableEvidence,observation.source.observationId,canonicalTask?.targetAttemptId??latestCorrection?.learnerAttemptId):undefined;
  if(state){observation.retest=state;if(state.status==='resolved')for(let index=unresolved.length-1;index>=0;index--)if(unresolved[index]!.sourceId===observation.id)unresolved.splice(index,1);}
 }
 const useful=new Set(unresolved.map(item=>item.sourceId));
 const competencies=selectRolePacks(profile).flatMap(pack=>pack.competencies);
 const unresolvedCompetencies=new Set(unresolved.map(item=>item.competencyId));
 // Prioritize an evidenced prerequisite gap over the harder gap it blocks.
 // The graph supplies relevance, never new observations or mastery claims.
 const prerequisitePriority=new Map<string,number>();
 for(const target of unresolvedCompetencies){
  const visited=new Set<string>([target]);
  const visit=(id:string)=>{for(const prerequisite of competencies.find(item=>item.id===id)?.prerequisites??[]){if(visited.has(prerequisite))continue;visited.add(prerequisite);if(unresolvedCompetencies.has(prerequisite))prerequisitePriority.set(prerequisite,(prerequisitePriority.get(prerequisite)??0)+1);visit(prerequisite);}};
  visit(target);
 }
 observations.sort((a,b)=>Number(useful.has(b.id))-Number(useful.has(a.id))||(prerequisitePriority.get(b.competencyId)??0)-(prerequisitePriority.get(a.competencyId)??0)||b.at.localeCompare(a.at));
 const chosen=observations.slice(0,Math.max(0,Math.min(limit,24))),ids=new Set(chosen.map(item=>item.id));
 const memory: LearnerMemory={version:'learner-context-v1',goalFingerprint,observations:chosen,unresolved:unresolved.filter(item=>ids.has(item.sourceId)).slice(0,24),context:{maxObservations:24,omitted:Math.max(0,observations.length-chosen.length),estimatedCharacters:0}};
 const measure=()=>{let serialized=JSON.stringify(memory);while(memory.context.estimatedCharacters!==serialized.length){memory.context.estimatedCharacters=serialized.length;serialized=JSON.stringify(memory);}return Buffer.byteLength(serialized,'utf8');};
 while(measure()>32_000&&memory.observations.length){memory.observations.pop();const retained=new Set(memory.observations.map(item=>item.id));memory.unresolved=memory.unresolved.filter(item=>retained.has(item.sourceId));memory.context.omitted=observations.length-memory.observations.length;}
 return memory;
}
