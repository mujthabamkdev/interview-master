import { Component, EventEmitter, Input, Output, ChangeDetectorRef, inject, type OnChanges, type OnDestroy } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type { ResumeBase, ResumeProposal } from '../../shared/resume-revisions';
interface SourceLine { start:number; end:number; text:string; number:number }
@Component({ selector:'app-resume-editor', standalone:true, imports:[FormsModule], templateUrl:'./resume-editor.component.html', styleUrl:'./resume-editor.component.css' })
export class ResumeEditorComponent implements OnChanges, OnDestroy {
  @Input() packet:any;
  @Input() profile:any;
  @Input() request!:(path:string,init?:RequestInit)=>Promise<any>;
  @Output() attached = new EventEmitter<ResumeProposal>();
  bases:ResumeBase[]=[];
  proposals:ResumeProposal[]=[];
  baseId=''; lines:SourceLine[]=[]; selected:SourceLine[]=[];
  reviewed:Record<string,boolean>={}; busy=false; error=''; message='';
  private generation=0; private destroyed=false; private context='';
  private readonly cd=inject(ChangeDetectorRef);
  ngOnChanges() {
    const context=JSON.stringify([this.packet?.id,this.packet?.version,this.profile]);
    if(context===this.context)return;
    this.context=context;this.generation++;this.busy=false;this.error='';this.message='';this.bases=[];this.proposals=[];this.baseId='';this.lines=[];this.selected=[];this.reviewed={};
  }
  ngOnDestroy(){this.destroyed=true;this.generation++;}
  get base(){return this.bases.find(item=>item.id===this.baseId);}
  get currentProposals(){return this.proposals.filter(item=>item.targetPacketId===this.packet?.id);}
  get preview(){return this.selected.map(line=>line.text).join('\n');}
  private async perform(work:(generation:number)=>Promise<void>){
    if(this.busy||this.destroyed)return;
    const generation=this.generation;this.busy=true;this.error='';this.message='';
    try{await work(generation);}catch(error){if(this.valid(generation))this.error=error instanceof Error?error.message:String(error);}
    finally{if(this.valid(generation)){this.busy=false;this.cd.markForCheck();}}
  }
  private valid(generation:number){return !this.destroyed&&generation===this.generation;}
  private json(body:unknown):RequestInit{return {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)};}
  private async load(generation:number){const state=await this.request('/api/resume-revisions');if(!this.valid(generation))return;this.bases=state.bases;this.proposals=state.proposals;if(this.baseId&&!this.base)this.chooseBase('');}
  refresh(){return this.perform(g=>this.load(g));}
  saveBase(){return this.perform(async g=>{
    const text=this.profile?.resumeText;
    if(!this.profile?.confirmed||!text?.trim())throw new Error('Confirm a profile with reviewed résumé text first.');
    const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text));
    if(!this.valid(g))return;
    const expectedSourceHash=Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,'0')).join('');
    const base=await this.request('/api/resume-revisions/bases',this.json({expectedSourceHash}));
    if(!this.valid(g))return;await this.load(g);if(this.valid(g)){this.chooseBase(base.id);this.message='Immutable base saved.';}
  });}
  chooseBase(id:string){this.baseId=id;this.selected=[];this.lines=[];const text=this.base?.text??'';let offset=0;let number=0;
    for(const raw of text.split('\n')){number++;const end=offset+raw.length; if(raw.trim())this.lines.push({start:offset,end,text:raw,number});offset=end+1;}
  }
  isSelected(line:SourceLine){return this.selected.some(item=>item.start===line.start);}
  toggle(line:SourceLine){if(this.busy)return;if(this.isSelected(line))this.selected=this.selected.filter(item=>item.start!==line.start);else if(this.selected.length<100)this.selected=[...this.selected,line];}
  move(index:number,delta:number){if(this.busy)return;const next=index+delta;if(next<0||next>=this.selected.length)return;const selected=[...this.selected];[selected[index],selected[next]]=[selected[next]!,selected[index]!];this.selected=selected;}
  createProposal(){return this.perform(async g=>{
    if(!this.packet?.id||this.packet.archivedAt||!this.base||!this.selected.length)throw new Error('Choose source lines for a saved, active target packet.');
    const proposal=await this.request('/api/resume-revisions/proposals',this.json({baseId:this.baseId,targetPacketId:this.packet.id,expectedVersion:this.packet.version,segments:this.selected.map(({start,end})=>({start,end}))}));
    if(!this.valid(g))return;this.proposals=[...this.proposals,proposal];this.message='Proposal saved. Compare it with the original before approving.';
  });}
  original(proposal:ResumeProposal){return this.bases.find(item=>item.id===proposal.baseId)?.text??'Original base unavailable.';}
  decide(item:ResumeProposal,action:'approve'|'reject'){return this.perform(async g=>{
    if(action==='approve'&&!this.reviewed[item.id])throw new Error('Review the original and proposed text first.');
    const result=await this.request(`/api/resume-revisions/proposals/${item.id}/${action}`,this.json(action==='approve'?{consent:true}:{}));
    if(!this.valid(g))return;this.proposals=this.proposals.map(saved=>saved.id===item.id?result:saved);this.reviewed[item.id]=false;
  });}
  attach(item:ResumeProposal){if(!this.busy&&item.status==='approved'&&item.targetPacketId===this.packet?.id&&!this.packet?.archivedAt)this.attached.emit(item);}
  download(item:ResumeProposal){if(this.busy||item.status!=='approved')return;const url=URL.createObjectURL(new Blob([item.text],{type:'text/plain;charset=utf-8'}));const link=document.createElement('a');link.href=url;link.download=`resume-${item.id}.txt`;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
  remove(kind:'bases'|'proposals',id:string){return this.perform(async g=>{await this.request(`/api/resume-revisions/${kind}/${id}`,{method:'DELETE'});if(!this.valid(g))return;await this.load(g);if(this.valid(g))this.message='Library item deleted.';});}
}
