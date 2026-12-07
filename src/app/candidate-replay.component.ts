import { CommonModule } from '@angular/common';
import { Component, ElementRef, EventEmitter, Input, OnChanges, OnDestroy, Output, ViewChild } from '@angular/core';
import { candidateReplayEntries, releaseReplayPlayer, replaySeekPosition, replayTime, replaySelectionForUpdate, type CandidateReplayRequest, type CandidateReplayClip, type CandidateReplayTurn } from './candidate-replay';

@Component({selector:'app-candidate-replay',standalone:true,imports:[CommonModule],templateUrl:'./candidate-replay.component.html',styleUrl:'./candidate-replay.component.css'})
export class CandidateReplayComponent implements OnChanges,OnDestroy {
 @Input() sessionId='';
 @Input() request:CandidateReplayRequest|null=null;
 private handledSequence=-1;
 @Input() clips:CandidateReplayClip[]=[];
 @Input() turns:CandidateReplayTurn[]=[];
 @Output() discard=new EventEmitter<void>();
 @ViewChild('player') player?:ElementRef<HTMLAudioElement>;
 entries:ReturnType<typeof candidateReplayEntries>=[];
 selectedUrl='';position=0;duration=0;
 state:'empty'|'loading'|'ready'|'playing'|'paused'|'buffering'|'error'='empty';
 message='';
 readonly time=replayTime;
 get selected(){return this.entries.find(entry=>entry.url===this.selectedUrl);}
 get selectedIndex(){return this.entries.findIndex(entry=>entry.url===this.selectedUrl);}
 get missingTurns(){return (this.turns??[]).filter(turn=>turn.answer?.trim()&&!this.entries.some(entry=>entry.turnId===turn.id));}
 get canPrevious(){return this.entries.slice(0,this.selectedIndex).some(entry=>entry.available);}
 get canNext(){return this.entries.slice(this.selectedIndex+1).some(entry=>entry.available);}
 get canSeek(){return this.duration>0&&this.state!=='loading'&&this.state!=='error'&&this.state!=='empty';}
 ngOnChanges():void{
  this.entries=candidateReplayEntries(this.clips??[],this.turns??[],this.sessionId);
  if(this.request){
   const match=replaySelectionForUpdate(this.entries,this.request,this.sessionId,this.handledSequence,this.selectedUrl);
   if(this.handledSequence===this.request.sequence&&this.selected?.url===match?.url&&match)return;
   this.handledSequence=this.request.sequence;this.clearPlayer();
   if(match)this.select(match.index);else{this.state='error';this.message='Media unavailable for this answer. Read the saved transcript; recording may have been off or deleted.';}
   return;
  }
  if(this.selected&&this.selected.available)return;
  this.clearPlayer();
  const first=this.entries.find(entry=>entry.available);
  if(first)this.select(first.index);else this.state='empty';
 }
 select(index:number):void{
  const entry=this.entries[index];if(!entry)return;
  this.clearPlayer();
  if(!entry.available){this.message='This clip is unavailable. You can still read the saved transcript.';this.state='error';return;}
  this.selectedUrl=entry.url;this.state='loading';
  const player=this.player?.nativeElement;if(player){player.setAttribute('src',entry.url);player.load();}
 }
 previous():void{const prior=this.entries.slice(0,this.selectedIndex).reverse().find(entry=>entry.available);if(prior)this.select(prior.index);}
 next():void{const next=this.entries.slice(this.selectedIndex+1).find(entry=>entry.available);if(next)this.select(next.index);}
 metadata(player:HTMLAudioElement):void{
  if(!this.isCurrent(player))return;
  // Browser-decoded duration, never the approximate capture duration, bounds seeking.
  this.duration=Number.isFinite(player.duration)&&player.duration>0?player.duration:0;
  if(this.state==='loading'||this.state==='buffering')this.state='ready';this.message=this.duration?'':'Exact clip duration is unavailable; use the native audio controls.';
 }
 update(player:HTMLAudioElement):void{if(this.isCurrent(player))this.position=Number.isFinite(player.currentTime)?player.currentTime:0;}
 playback(player:HTMLAudioElement,state:'playing'|'paused'|'buffering'):void{if(this.isCurrent(player))this.state=state;}
 seek(seconds:number):void{
  const player=this.player?.nativeElement;
  if(!player||!this.canSeek||!this.isCurrent(player))return;
  const position=replaySeekPosition(seconds,this.duration);if(position===null)return;
  try{player.currentTime=position;this.position=position;this.message='';}catch{this.message='Seeking is unavailable for this clip. Use the native audio controls.';}
 }
 failed(player:HTMLAudioElement):void{if(this.isCurrent(player)){this.state='error';this.message='This temporary clip could not be played. Your transcript remains available.';}}
 retry():void{const index=this.selectedIndex;if(index>=0)this.select(index);}
 discardAll():void{this.clearPlayer();this.discard.emit();}
 ngOnDestroy():void{this.clearPlayer();}
 private isCurrent(player:HTMLAudioElement):boolean{return !!this.selectedUrl&&(player.getAttribute('src')===this.selectedUrl||player.currentSrc===this.selectedUrl);}
 private clearPlayer():void{releaseReplayPlayer(this.player?.nativeElement);this.selectedUrl='';this.duration=0;this.position=0;this.message='';this.state='empty';}
}
