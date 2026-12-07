import { hasReviewableAnswer } from '../../shared/interview-turns.js';
import type { InterviewerAction } from '../../shared/types.js';

/** History uses saved snapshots exclusively; active profile/packet state is deliberately absent. */
export type HistoryMode = 'text' | 'guided' | 'live' | 'unknown';
export type HistoryAssessment = 'assessed' | 'partial' | 'unassessed' | 'pending' | 'failed' | 'cancelled' | 'superseded';
export interface HistoryFilters { query:string; role:string; target:string; round:string; from:string; to:string; mode:string; assessment:string }
export interface HistorySession {
  title?:string; date?:string; createdAt?:string; round?:string; participationMode?:string; liveVoice?:boolean; textDrill?:unknown;
  profileSnapshot?:{role?:string;company?:string}; targetPacket?:{packet?:{name?:string}};
  assessment?:{status?:string}; postCallReview?:{status?:string};
  turns?:readonly {question:string;answer?:string;skipped?:boolean;interviewerAction?:InterviewerAction;assessment?:{status?:string}}[];
}
export const emptyHistoryFilters = ():HistoryFilters => ({query:'',role:'',target:'',round:'',from:'',to:'',mode:'',assessment:''});
const modes = ['text','guided','live','unknown'];
const assessments = ['assessed','partial','unassessed','pending','failed','cancelled','superseded'];
const bounded = (value:unknown, limit=300):string => typeof value === 'string' ? value.trim().slice(0,limit) : '';
function calendarDate(value:unknown):string {
  const text=bounded(value,80);
  if(!/^\d{4}-\d{2}-\d{2}$/.test(text))return '';
  const date=new Date(`${text}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0,10)===text ? text : '';
}
export function normalizeHistoryFilters(input:Partial<HistoryFilters>):HistoryFilters {
  const result:HistoryFilters={query:bounded(input.query,160),role:bounded(input.role),target:bounded(input.target,500),round:bounded(input.round,80),from:calendarDate(input.from),to:calendarDate(input.to),mode:modes.includes(input.mode || '')?input.mode!:'',assessment:assessments.includes(input.assessment || '')?input.assessment!:''};
  if(result.from && result.to && result.from>result.to){result.from='';result.to='';}
  return result;
}
export function historyMetadata(session:HistorySession):{role:string;company:string;label:string;target:string;round:string;date:string;mode:HistoryMode;assessment:HistoryAssessment} {
  const role=bounded(session.profileSnapshot?.role), company=bounded(session.profileSnapshot?.company),label=bounded(session.targetPacket?.packet?.name);
  const mode:HistoryMode=modes.includes(session.participationMode || '')?session.participationMode as HistoryMode:session.textDrill?'text':session.liveVoice===true?'live':session.liveVoice===false?'guided':'unknown';
  const review=session.postCallReview?.status;
  let assessment:HistoryAssessment='unassessed';
  if(['pending','failed','cancelled','superseded'].includes(review || ''))assessment=review as HistoryAssessment;
  else {
    const turns=(session.turns || []).filter(hasReviewableAnswer);
    const count=turns.filter(turn=>turn.assessment?.status==='assessed').length;
    if(count)assessment=count===turns.length?'assessed':'partial';
    else if(session.assessment?.status==='assessed')assessment='assessed';
  }
  return {role,company,label,target:[company,label].filter(Boolean).join(' · '),round:bounded(session.round,80),date:calendarDate(bounded(session.date || session.createdAt,80).slice(0,10)),mode,assessment};
}
export function filterInterviewHistory<T extends HistorySession>(sessions:readonly T[], input:Partial<HistoryFilters>):T[] {
  const filters=normalizeHistoryFilters(input), query=filters.query.toLowerCase();
  return sessions.filter(session=>{
    const meta=historyMetadata(session);
    return (!query || [session.title,meta.role,meta.company,meta.label,meta.round].join(' ').toLowerCase().includes(query)) &&
      (!filters.role || meta.role===filters.role) && (!filters.target || meta.target===filters.target) && (!filters.round || meta.round===filters.round) &&
      (!filters.from || Boolean(meta.date && meta.date>=filters.from)) && (!filters.to || Boolean(meta.date && meta.date<=filters.to)) &&
      (!filters.mode || meta.mode===filters.mode) && (!filters.assessment || meta.assessment===filters.assessment);
  });
}
const keys:Record<keyof HistoryFilters,string>={query:'hq',role:'hrole',target:'htarget',round:'hround',from:'hfrom',to:'hto',mode:'hmode',assessment:'hassessment'};
export function parseHistoryFilters(params:URLSearchParams):HistoryFilters {
  const input:Partial<HistoryFilters>={};
  for(const key of Object.keys(keys) as (keyof HistoryFilters)[])input[key]=params.get(keys[key]) || '';
  return normalizeHistoryFilters(input);
}
/** Returns a copy, preserving answer selection and other route parameters. */
export function writeHistoryFilters(params:URLSearchParams,input:Partial<HistoryFilters>):URLSearchParams {
  const result=new URLSearchParams(params), filters=normalizeHistoryFilters(input);
  for(const key of Object.keys(keys) as (keyof HistoryFilters)[]){result.delete(keys[key]);if(filters[key])result.set(keys[key],filters[key]);}
  return result;
}
