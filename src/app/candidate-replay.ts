export interface CandidateReplayClip {url:string;sessionId:string;turnId:string;bytes:number;durationMs:number}
export interface CandidateReplayRequest {sessionId:string;turnId:string;sequence:number}
export interface CandidateReplayTurn {id:string;question:string;answer?:string}
export interface CandidateReplayEntry extends CandidateReplayClip {index:number;part:number;question:string;answer:string;available:boolean}
/** Only existing tab-local media is playable; never load a provider/remote URL. */
export function candidateReplayEntries(clips:readonly CandidateReplayClip[],turns:readonly CandidateReplayTurn[]=[],sessionId:string=''):CandidateReplayEntry[]{
 const parts=new Map<string,number>();
 return clips.filter(clip=>!!sessionId&&clip.sessionId===sessionId&&turns.some(turn=>!!turn.id&&turn.id===clip.turnId)).map((clip,index)=>{
  const part=(parts.get(clip.turnId)??0)+1;parts.set(clip.turnId,part);
  const turn=turns.find(turn=>turn.id===clip.turnId);
  return {...clip,index,part,question:turn?.question||'Question unavailable',answer:turn?.answer||'',available:clip.url.startsWith('blob:')&&clip.url.length>5&&Number.isFinite(clip.durationMs)&&clip.durationMs>0&&Number.isFinite(clip.bytes)&&clip.bytes>0};
 });
}
export function replaySeekPosition(seconds:number,duration:number):number|null{
 if(!Number.isFinite(seconds)||!Number.isFinite(duration)||duration<=0)return null;
 return Math.max(0,Math.min(seconds,duration));
}
export function replayTime(seconds:number):string{
 if(!Number.isFinite(seconds)||seconds<0)return 'Unavailable';
 const whole=Math.floor(seconds);return `${Math.floor(whole/60)}:${String(whole%60).padStart(2,'0')}`;
}
/** Source ownership stays with the parent; never revoke a URL here. */
export function releaseReplayPlayer(player:{pause():void;removeAttribute(name:string):void;load():void}|undefined):void{
 if(!player)return;
 try{player.pause();}catch{}
 try{player.removeAttribute('src');player.load();}catch{}
}

/** Explicit evidence never falls back to another turn or session. */
export function requestedReplayEntry(entries:readonly CandidateReplayEntry[],request:CandidateReplayRequest,sessionId:string):CandidateReplayEntry|undefined{
 return request.sessionId===sessionId&&!!request.turnId?entries.find(entry=>entry.sessionId===request.sessionId&&entry.turnId===request.turnId&&entry.available):undefined;
}

/** Input refreshes preserve a valid manual selection; a new evidence click resets it. */
export function replaySelectionForUpdate(entries:readonly CandidateReplayEntry[],request:CandidateReplayRequest,sessionId:string,handledSequence:number,selectedUrl:string):CandidateReplayEntry|undefined{
 if(request.sessionId!==sessionId)return undefined;
 if(handledSequence===request.sequence){
  const selected=entries.find(entry=>entry.url===selectedUrl&&entry.available&&entry.sessionId===sessionId);
  if(selected)return selected;
 }
 return requestedReplayEntry(entries,request,sessionId);
}
