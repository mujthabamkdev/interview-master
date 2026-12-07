import { z } from 'zod';
import { digest } from './p1-evaluation.js';
const id=z.string().trim().min(1).max(160);
const hash=z.string().regex(/^[a-f0-9]{64}$/);
const score=z.number().min(0).max(100);
const schema=z.object({
 version:z.literal('cr08-evidence-v1'),
 plan:z.object({registeredAt:z.iso.datetime(),rubricHash:hash,heldOutSetHash:hash,modelIdentityHash:hash,analysisHash:hash,
  subgroups:z.array(id).min(1).max(30),minPerSubgroup:z.number().int().min(2),minPerArm:z.number().int().min(2),
  agreementTolerance:z.number().min(0).max(100),minAgreement:z.number().min(0).max(1),minSupportRate:z.number().min(0).max(1),
  minUncertaintyAccuracy:z.number().min(0).max(1),maxAttrition:z.number().min(0).max(1),minLearningGain:z.number().min(0).max(100),
  delayedMinHours:z.number().positive(),delayedMaxHours:z.number().positive(),practiceMinutes:z.number().positive(),
 }).strict(),
 calibration:z.array(z.object({caseId:id,subgroup:id,responseHash:hash,modelIdentityHash:hash,rubricHash:hash,heldOutSetHash:hash,collectedAt:z.iso.datetime(),heldOut:z.boolean(),
  blinded:z.boolean(),humanReviewerIds:z.array(id).min(2).max(10),humanScores:z.array(score).min(2).max(10),modelScore:score,
  evidenceSupported:z.boolean(),shouldAbstain:z.boolean(),modelAbstained:z.boolean(),adjudicated:z.boolean(),
 }).strict()).max(10000),
 outcomes:z.array(z.object({participantId:id,arm:z.enum(['loop','generic-chat']),subgroup:id,collectedAt:z.iso.datetime(),consent:z.boolean(),withdrawn:z.boolean(),
  modelIdentityHash:hash,rubricHash:hash,practiceMinutes:z.number().nonnegative(),randomized:z.boolean(),baseline:score,
  immediate:score.nullable(),delayed:score.nullable(),delayedHours:z.number().nonnegative().nullable(),
  heldOut:z.boolean(),unassisted:z.boolean(),blindedHumanReview:z.boolean(),independentEvaluator:z.boolean(),
 }).strict()).max(10000),
}).strict();

/** Local supplied metadata only. Never reads the vault or invokes a provider. */
export function evaluateCR08(raw:unknown){
 let evidence:z.infer<typeof schema>;
 try{evidence=schema.parse(raw);}catch{throw new Error('Invalid CR08 evidence metadata. No private input is included in diagnostics.');}
 const {plan,calibration,outcomes}=evidence;
 const reasons:string[]=[];
 const unique=(values:string[])=>new Set(values).size===values.length;
 if(!unique(plan.subgroups)||plan.delayedMaxHours<plan.delayedMinHours)reasons.push('invalid-predeclared-plan');
 const registered=Date.parse(plan.registeredAt);
 if([...calibration,...outcomes].some(row=>Date.parse(row.collectedAt)<=registered))reasons.push('plan-not-registered-before-data');
 if(!unique(calibration.map(row=>row.caseId)))reasons.push('duplicate-calibration-case');
 if(!unique(outcomes.map(row=>row.participantId)))reasons.push('duplicate-participant');
 if(calibration.some(row=>row.modelIdentityHash!==plan.modelIdentityHash||row.rubricHash!==plan.rubricHash||row.heldOutSetHash!==plan.heldOutSetHash||!row.heldOut||!row.blinded||!unique(row.humanReviewerIds)||row.humanReviewerIds.length!==row.humanScores.length))reasons.push('invalid-blinded-held-out-ratings');
 const mean=(values:number[])=>values.reduce((sum,value)=>sum+value,0)/values.length;
 // Wilson lower bound: a point estimate alone never clears a proportion threshold.
 const lower=(successes:number,n:number)=>{if(!n)return 0;const z2=3.8416,p=successes/n;return (p+z2/(2*n)-1.96*Math.sqrt(p*(1-p)/n+z2/(4*n*n)))/(1+z2/n);};
 const calibrationGroups=plan.subgroups.map(group=>{
  const rows=calibration.filter(row=>row.subgroup===group),n=rows.length;
  const agrees=rows.filter(row=>Math.max(...row.humanScores)-Math.min(...row.humanScores)<=plan.agreementTolerance&&Math.abs(row.modelScore-mean(row.humanScores))<=plan.agreementTolerance).length;
  const unresolved=rows.some(row=>Math.max(...row.humanScores)-Math.min(...row.humanScores)>plan.agreementTolerance&&!row.adjudicated);
  const agreementLower=lower(agrees,n),supportLower=lower(rows.filter(row=>row.evidenceSupported).length,n),uncertaintyLower=lower(rows.filter(row=>row.shouldAbstain===row.modelAbstained).length,n);
  return {subgroup:group,n,agreementLower,supportLower,uncertaintyLower,pass:n>=plan.minPerSubgroup&&!unresolved&&agreementLower>=plan.minAgreement&&supportLower>=plan.minSupportRate&&uncertaintyLower>=plan.minUncertaintyAccuracy};
 });
 if(calibration.some(row=>!plan.subgroups.includes(row.subgroup)))reasons.push('undeclared-calibration-subgroup');
 const calibrationReady=!reasons.length&&calibrationGroups.every(group=>group.pass);
 if(!calibrationReady)reasons.push('calibration-requirements-not-met');
 if(outcomes.some(row=>!plan.subgroups.includes(row.subgroup)||!row.consent||row.withdrawn||!row.randomized||!row.heldOut||!row.unassisted||!row.blindedHumanReview||!row.independentEvaluator||row.modelIdentityHash!==plan.modelIdentityHash||row.rubricHash!==plan.rubricHash||row.practiceMinutes!==plan.practiceMinutes))reasons.push('invalid-independent-outcomes');
 const learningGroups=plan.subgroups.map(subgroup=>{
  const rows=outcomes.filter(row=>row.subgroup===subgroup);
  const phases=(['immediate','delayed'] as const).map(phase=>{
   const arms=(['loop','generic-chat'] as const).map(arm=>{
    const enrolled=rows.filter(row=>row.arm===arm),complete=enrolled.filter(row=>row[phase]!==null&&(phase!=='delayed'||row.delayedHours!==null&&row.delayedHours>=plan.delayedMinHours&&row.delayedHours<=plan.delayedMaxHours));
    return {enrolled:enrolled.length,values:complete.map(row=>row[phase]!-row.baseline),attrition:enrolled.length?1-complete.length/enrolled.length:1};
   });
   const a=arms[0]!,b=arms[1]!,n=a.values.length,m=b.values.length;
   // Distribution-free Hoeffding bound for gains in [-100,100]; deliberately conservative.
   const difference=n&&m?mean(a.values)-mean(b.values):null;
   const lowerGain=difference===null?null:difference-200*Math.sqrt(Math.log(40)/(2*n))-200*Math.sqrt(Math.log(40)/(2*m));
   return {phase,loopN:n,controlN:m,loopAttrition:a.attrition,controlAttrition:b.attrition,difference,lowerGain,pass:n>=plan.minPerArm&&m>=plan.minPerArm&&a.attrition<=plan.maxAttrition&&b.attrition<=plan.maxAttrition&&lowerGain!==null&&lowerGain>plan.minLearningGain};
  });return {subgroup,phases};
 });
 const learningReady=calibrationReady&&!reasons.length&&learningGroups.every(group=>group.phases.every(phase=>phase.pass));
 if(!learningReady)reasons.push('independent-immediate-delayed-benefit-not-established');
 return {version:'cr08-report-v1',planHash:digest(JSON.stringify(plan)),calibrationReady,learningReady,calibrationGroups,learningGroups,reasons:[...new Set(reasons)],claims:'withheld',provenanceVerified:false,note:'Operator-supplied metadata is unverified. Offline readiness never authorizes effectiveness claims, rollout, recruitment or provider spending. External human review of source records and protocol remains required.'};
}
