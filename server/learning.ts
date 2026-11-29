import { curriculum } from '../shared/curriculum.js';
import type { Interview, LearningTask, Profile } from '../shared/types.js';
export interface SkillSignal {skill:string; attempts:number; independentAttempts:number; latestScore:number|null; trend:'insufficient_evidence'|'improving'|'plateau'|'needs_review'; evidence:string[];next:string}
export function buildLearningPlan(profile:Profile,interviews:Interview[],tasks:LearningTask[]) {
 const completed=interviews.filter(s=>s.status==='completed');
 const independent=completed.filter(s=>s.mode==='exam'&&s.integrity.length===0);
 const observed=new Map<string,{score:number;at:string;independent:boolean;quote:string;provider:string;rubric:string}[]>();
 const roundSkill:Record<string,string>={project:'Project deep dive',technical:'Angular / RxJS',coding:'JavaScript',writing:'Technical writing',design:'System design',behavioral:'Behavioral',hr:'HR'};
 for(const session of completed)for(const turn of session.turns){
  const assessment=turn.assessment;
  if(assessment?.status!=='assessed'||assessment.score===undefined)continue;
  const skill=roundSkill[session.round]??session.round;
  const observations=observed.get(skill)??[];
  observations.push({score:assessment.score,at:turn.at,independent:session.mode==='exam'&&session.integrity.length===0,quote:assessment.evidence[0]?.quote??'',provider:session.provider+':'+(session.model??'default'),rubric:assessment.rubricVersion});
  observed.set(skill,observations);
 }
 const signals:SkillSignal[]=[];
 for(const [skill,values]of observed){
  values.sort((a,b)=>a.at.localeCompare(b.at));
  const last=values.at(-1)!;
  // Compare only independent answers assessed under the same rubric and model selection.
  const comparable=values.filter(v=>v.independent&&v.provider===last.provider&&v.rubric===last.rubric);
  let trend:SkillSignal['trend']='insufficient_evidence';
  if(comparable.length>=3){const recent=comparable.slice(-3);const delta=recent[2]!.score-recent[0]!.score;trend=delta>8?'improving':delta < -8?'needs_review':'plateau';}
  signals.push({skill,attempts:values.length,independentAttempts:values.filter(v=>v.independent).length,latestScore:last.score,trend,evidence:values.map(v=>v.quote).filter(Boolean).slice(-2),next:trend==='plateau'?'Change approach: work through a prerequisite, explain it aloud, then try a new problem.':'Practice a related task, then reassess independently on a different problem.'});
 }
 const outstanding=tasks.filter(t=>!t.completed).sort((a,b)=>Number(Boolean(b.sessionId))-Number(Boolean(a.sessionId))||a.dueAt.localeCompare(b.dueAt));
 const gapWords=profile.gaps.flatMap(g=>g.toLowerCase().split(/[^a-z]+/)).filter(w=>w.length>3);
 const completedIds=new Set(tasks.filter(t=>t.completed).map(t=>t.id.replace(/^curriculum-/,'')));
 const ranked=curriculum.filter(e=>!completedIds.has(e.id)).map(exercise=>{
  let priority=0;const hay=(exercise.skill+' '+exercise.prompt).toLowerCase();
  for(const word of gapWords)if(hay.includes(word))priority+=2;
  const signal=signals.find(s=>s.skill===exercise.skill);
  if(signal?.latestScore!==null&&signal?.latestScore!==undefined)priority+=(100-signal.latestScore)/20;
  if(signal?.trend==='plateau'&&exercise.difficulty==='Foundation')priority+=8;
  if(signal?.trend==='needs_review')priority+=4;
  return{exercise,priority};
 }).sort((a,b)=>b.priority-a.priority);
 const minutes=Math.max(30,Math.round(profile.weeklyHours*60));
 const drillCount=minutes>=120?5:2;
 const drillMinutes=minutes>=120?15:5;
 const learningCount=minutes>=120?3:1;
 const practiceMinutes=Math.max(5,Math.min(45,Math.floor((minutes-drillCount*drillMinutes)*0.6/learningCount)));
 const interviewMinutes=Math.max(5,minutes-drillCount*drillMinutes-learningCount*practiceMinutes);
 return {
  generatedAt:new Date().toISOString(),weeklyMinutes:minutes,completedInterviews:completed.length,independentInterviews:independent.length,
  signals,outstanding:outstanding.slice(0,5),recommended:ranked.slice(0,3).map(x=>x.exercise),
  schedule:[{title:'Daily recall drills',count:drillCount,minutesEach:drillMinutes},{title:'Focused learning',count:learningCount,minutesEach:practiceMinutes},{title:'Interview and debrief',count:1,minutesEach:interviewMinutes}],
  note:'Coaching signals are not hiring predictions. Trend comparisons exclude assisted or interrupted exams and require three comparable observations; they do not establish mastery.'
 };
}
