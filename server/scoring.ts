import type { Assessment, AssessmentDimensionScore, Interview } from '../shared/types.js';
import { isConversationTurn, substantiveAnswerCount } from '../shared/interview-turns.js';

/** Summarize only comparable answers; never average unrelated interview items. */
export function summarizeInterview(interview:Interview):Assessment {
 const assessed=interview.turns.filter(turn=>turn.answer!==undefined&&!isConversationTurn(turn)&&turn.assessment?.status==='assessed'&&typeof turn.assessment.score==='number');
 const missing=substantiveAnswerCount(interview)-assessed.length;
 if(!assessed.length)return {status:'not_assessed',strengths:[],improvements:[],evidence:[],nextExercise:'',rubricVersion:'interview-v1',reason:'No answers have a supported assessment. Saved answers can still be reviewed manually.'};
 if(assessed.length===1){
  const only=assessed[0]!.assessment!;
  return {...only,reason:`One answer has a supported assessment. ${missing} saved answer${missing===1?' was':'s were'} not assessed. This is a coaching signal, not a hiring prediction.`};
 }
 const versions=new Set(assessed.map(turn=>turn.assessment!.rubricVersion));
 const dimensions=assessed.map(turn=>turn.assessment!.dimensionScores);
 const first=dimensions[0];
 const sameTarget=Boolean(interview.learningTarget&&versions.size===1&&versions.has('anchored-v1')&&first?.length);
 const comparable=sameTarget&&dimensions.every(items=>{
  if(!items||items.length!==first!.length)return false;
  return items.every((item,index)=>item.dimensionId===first![index]!.dimensionId&&item.label===first![index]!.label);
 });
 if(!comparable){
  return {status:'not_assessed',strengths:[],improvements:[],evidence:[],nextExercise:'',rubricVersion:'interview-v1',reason:`No single round score is shown because the ${assessed.length} assessed answers do not share one anchored competency rubric. Review each answer separately. ${missing} saved answer${missing===1?' was':'s were'} not assessed.`};
 }
 const combined:AssessmentDimensionScore[]=first!.map(dimension=>{
  const scores=dimensions.map(items=>items!.find(item=>item.dimensionId===dimension.dimensionId)!);
  const level=Math.round(scores.reduce((sum,item)=>sum+item.level,0)/scores.length) as 0|1|2|3;
  const evidence=[...new Map(scores.flatMap(item=>item.evidence).map(item=>[`${item.quote}\u0000${item.observation}`,item])).values()].slice(0,8);
  return {dimensionId:dimension.dimensionId,label:dimension.label,level,evidence};
 });
 const score=Math.round(combined.reduce((sum,item)=>sum+item.level,0)*100/(combined.length*3));
 const unique=(values:string[])=>[...new Set(values)].slice(0,8);
 const evidence=[...new Map(combined.flatMap(item=>item.evidence).map(item=>[`${item.quote}\u0000${item.observation}`,item])).values()].slice(-12);
 return {
  status:'assessed',score,confidence:assessed.every(turn=>turn.assessment!.confidence==='high')?'high':'medium',
  strengths:unique(assessed.flatMap(turn=>turn.assessment!.strengths)),
  improvements:unique(assessed.flatMap(turn=>turn.assessment!.improvements)),evidence,
  dimensionScores:combined,nextExercise:assessed.at(-1)!.assessment!.nextExercise,
  rubricVersion:'anchored-v1',
  reason:`Mean anchored dimension levels across ${assessed.length} answers in one targeted competency session. This within-session summary does not establish retention or a learning trend. ${missing} saved answer${missing===1?' was':'s were'} not assessed. Scores are coaching signals, not hiring predictions.`,
 };
}
