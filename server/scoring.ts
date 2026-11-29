import type { Assessment, Interview } from '../shared/types.js';
/** Summarize only assessed answers; do not turn unavailable assessments into zeroes. */
export function summarizeInterview(interview:Interview):Assessment {
 const assessments=interview.turns.map(t=>t.assessment).filter((a):a is Assessment=>a?.status==='assessed'&&typeof a.score==='number');
 if(!assessments.length)return {status:'not_assessed',strengths:[],improvements:[],evidence:[],nextExercise:'',rubricVersion:'interview-v1',reason:'No answers have a supported assessment. Saved answers can still be reviewed manually.'};
 const unique=(values:string[])=>[...new Set(values)].slice(0,6);
 return {status:'assessed',score:Math.round(assessments.reduce((sum,a)=>sum+a.score!,0)/assessments.length),confidence:assessments.every(a=>a.confidence==='high')?'high':'medium',strengths:unique(assessments.flatMap(a=>a.strengths)),improvements:unique(assessments.flatMap(a=>a.improvements)),evidence:assessments.flatMap(a=>a.evidence).slice(-8),nextExercise:assessments.at(-1)!.nextExercise,rubricVersion:assessments.at(-1)!.rubricVersion,reason:`Mean of ${assessments.length} assessed answer${assessments.length===1?'':'s'}. ${interview.turns.filter(t=>t.answer!==undefined).length-assessments.length} saved answers were not assessed. Scores are coaching signals, not hiring predictions.`};
}
