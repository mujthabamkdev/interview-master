import {CommonModule} from '@angular/common';
import {ChangeDetectionStrategy, Component, EventEmitter, Input, OnChanges, OnInit, Output, SimpleChanges} from '@angular/core';
import {FormsModule} from '@angular/forms';
import type {CandidateReflection, FeedbackPacket, FeedbackState} from '../../shared/feedback-contract';
import type {PanelLoop} from '../../shared/panel-contract';
import {ModernSelectDirective} from './ui-controls';

export type ExpansionArea = 'interviews' | 'learning' | 'report' | 'diagnostics';

@Component({
  changeDetection: ChangeDetectionStrategy.Eager,
  selector: 'app-expansion',
  standalone: true,
  imports: [CommonModule, FormsModule, ModernSelectDirective],
  template: `
<section class="expansion" [attr.data-area]="area" [attr.aria-labelledby]="titleId">
  <header class="expansion-header">
    <div><h2 [id]="titleId">{{areaTitle}}</h2><p>{{areaDescription}}</p></div>
    <button type="button" (click)="refresh()" [disabled]="busy">Refresh saved work</button>
  </header>
  <p role="status" aria-live="polite">{{message}}</p>

  <details *ngIf="area === 'interviews'" open>
    <summary>Panel rehearsal</summary>
    <p>Chain completed interviews into one rehearsal. Each handoff keeps the original evidence. Choose a stage to prepare its interview, then attach the completed session.</p>
    <p class="source-note">Practice evidence only. Fatigue and timing reflections are your reports, not inferred traits. Real candidate usefulness and media acceptance remain unverified.</p>
    <label>Panel title <input [(ngModel)]="panelTitle" maxlength="120"></label>
    <button type="button" (click)="act('/api/panels',{title:panelTitle,stages:['screen','behavioral','technical','work_sample']})" [disabled]="busy || !panelTitle.trim()">Create four-stage rehearsal</button>
    <p *ngIf="!panels.length" class="source-note">Create a rehearsal to collect screening, behavioral, technical and work sample handoffs.</p>
    <article *ngFor="let panel of panels" class="saved-work">
      <h3>{{panel.title}} — {{panel.status === 'completed' ? 'Completed' : 'In progress'}}</h3>
      <p>Completed {{panel.completedStages.length}} / {{panel.stages.length}} stages</p>
      <ol class="stage-list">
        <li *ngFor="let stage of panel.stages; let index = index" [class.stage-complete]="index < panel.completedStages.length">
          <strong>{{stageName(stage)}}</strong>
          <span>{{index < panel.completedStages.length ? 'Completed' : index === panel.completedStages.length ? 'Next stage' : 'Upcoming'}}</span>
        </li>
      </ol>
      <div *ngIf="panel.status !== 'completed'">
        <button type="button" [disabled]="busy" (click)="prepare.emit(panel.stages[panel.completedStages.length])">Prepare {{stageName(panel.stages[panel.completedStages.length])}}</button>
        <label>Completed session <select [(ngModel)]="panelSession"><option value="">Choose a session</option><option *ngFor="let session of sessions" [value]="session.id">{{session.title}} — {{session.date}}</option></select></label>
        <label>Fatigue (your report, 0–10) <input type="number" min="0" max="10" [(ngModel)]="fatigue"></label>
        <label>Time management reflection <input [(ngModel)]="timeManagement" maxlength="1000"></label>
        <button type="button" [disabled]="busy || !panelSession || !timeManagement.trim() || !validFatigue" (click)="act('/api/panels/'+panel.id+'/advance',{sessionId:panelSession,fatigue:fatigue,timeManagement:timeManagement})">Save handoff</button>
      </div>
      <section *ngFor="let handoff of panel.handoffs" class="handoff">
        <h4>{{stageName(handoff.stage)}} handoff</h4>
        <p class="source-note">Source: {{sourceTitle(handoff.sessionId)}}</p>
        <dl class="evidence-facts">
          <div><dt>Fatigue, reported by you</dt><dd>{{handoff.fatigue}} / 10</dd></div>
          <div><dt>Your time management reflection</dt><dd>{{handoff.timeManagement}}</dd></div>
          <div><dt>Next stage</dt><dd>{{handoff.nextStage ? stageName(handoff.nextStage) : 'Rehearsal complete'}}</dd></div>
        </dl>
        <div *ngFor="let evidence of handoff.evidence" class="evidence-row">
          <p class="source-note">{{sourceQuestion(evidence.sessionId, evidence.turnId)}}</p>
          <blockquote>{{evidence.quote}}</blockquote><p>{{evidence.observation}}</p>
          <p *ngIf="evidence.dimensionId" class="source-note">{{dimensionName(evidence.dimensionId)}}<span *ngIf="evidence.level !== undefined">: observed rubric level {{evidence.level}}</span></p>
        </div>
        <p *ngIf="!handoff.evidence.length" class="limitations">No matching assessed quotes are available for this stage. This is not evidence of a skill gap.</p>
      </section>
      <section *ngIf="panel.debrief as debrief" class="panel-debrief">
        <h4>Cross-stage debrief</h4>
        <div *ngFor="let pattern of debrief.patterns" class="evidence-row">
          <strong>{{dimensionName(pattern.dimensionId)}}</strong><p>Observed in {{pattern.sessionIds.length}} stages. Rubric levels recorded: {{pattern.levels.join(', ')}}.</p>
          <p class="source-note">Sources: {{sourceTitles(pattern.sessionIds)}}</p>
        </div>
        <p *ngIf="!debrief.patterns.length">There is not enough matching rubric evidence to describe a cross-stage pattern.</p>
        <ul *ngIf="debrief.issues.length"><li *ngFor="let issue of debrief.issues">{{issue}}</li></ul>
        <p class="limitations">{{debrief.limitations}}</p>
      </section>
    </article>
  </details>

  <ng-container *ngIf="area === 'learning'">
    <details>
      <summary>English communication rehearsal</summary>
      <p class="limitations">{{communication?.coverage?.unsupported}}</p>
      <dl *ngFor="let language of communication?.coverage?.languages" class="evidence-facts">
        <div><dt>{{language.name}} transcription</dt><dd>{{language.recognition}}</dd></div>
        <div><dt>Read-aloud availability</dt><dd>{{language.tts}}</dd></div>
        <div><dt>Review limits</dt><dd>{{language.evaluation}}</dd></div>
      </dl>
      <label>Answered turn <select aria-label="Answered turn" [(ngModel)]="communicationSource" (ngModelChange)="resetCommunicationDraft()"><option value="">Choose a completed answer</option><option *ngFor="let source of answeredTurns" [value]="source.key">{{sourceTitle(source.interviewId)}} — {{source.question}}</option></select></label>
      <div *ngIf="selectedAnswer as source" class="evidence-row"><p class="source-note">Original transcript from {{sourceTitle(source.interviewId)}}</p><blockquote>{{source.answer}}</blockquote></div>
      <label>Reviewed transcript <textarea [(ngModel)]="correctedTranscript" maxlength="18000" rows="4"></textarea></label>
      <label>Technical vocabulary and code-switch notes <textarea [(ngModel)]="vocabulary" maxlength="2000" rows="2"></textarea></label>
      <label>Your communication comfort <select [(ngModel)]="clarity"><option value="unsure">Unsure</option><option value="needs-practice">Needs practice</option><option value="comfortable">Comfortable</option></select></label>
      <button type="button" [disabled]="busy || !selectedAnswer || !correctedTranscript.trim()" (click)="saveCommunication()">Save my language review</button>
      <p>This review is separate from the assessed transcript and technical score. Use the report correction control to invalidate an inaccurate assessment. Your comfort report does not change mastery.</p>
      <p *ngIf="!communication?.reviews?.length" class="source-note">Choose a completed answer above to save your first communication review.</p>
      <article *ngFor="let review of communication?.reviews" class="saved-work">
        <h3>English review</h3><p class="source-note">Candidate-reviewed · {{review.at | date:'medium'}} · {{sourceTitle(review.interviewId)}}</p>
        <p>{{sourceQuestion(review.interviewId, review.turnId)}}</p><blockquote>{{review.correctedTranscript}}</blockquote>
        <dl class="evidence-facts"><div><dt>Your communication comfort</dt><dd>{{comfortName(review.clarity)}}</dd></div><div><dt>Your vocabulary and code-switch notes</dt><dd>{{review.vocabulary || 'None recorded.'}}</dd></div></dl>
        <button type="button" [disabled]="busy" (click)="act('/api/communication/'+review.id,undefined,'DELETE')">Delete review</button>
      </article>
    </details>
    <details>
      <summary>After your real interview</summary>
      <p>Write your own reflection. Omit employer secrets, exact confidential questions and recordings. This memory stays separate from confirmed profile facts and mastery.</p>
      <label>Unexpected topics <textarea [(ngModel)]="unexpectedTopics" maxlength="3000" rows="3"></textarea></label>
      <label>Difficult moments <textarea [(ngModel)]="difficultMoments" maxlength="3000" rows="3"></textarea></label>
      <label>My next goal <textarea [(ngModel)]="goals" maxlength="2000" rows="3"></textarea></label>
      <label class="consent"><input type="checkbox" [(ngModel)]="reflectionConsent"> I consent to saving this reflection in my encrypted vault.</label>
      <button type="button" [disabled]="busy || !reflectionConsent || !goals.trim()" (click)="saveReflection()">{{editingReflection ? 'Save correction' : 'Save reflection'}}</button>
      <button type="button" *ngIf="editingReflection" [disabled]="busy" (click)="newReflection()">Cancel correction</button>
      <p *ngIf="!feedback.reflections.length" class="source-note">No real-interview reflections saved. Add one when you have a goal you want to practise.</p>
      <article *ngFor="let reflection of feedback.reflections" class="saved-work">
        <h3>Your interview reflection</h3><p class="source-note">Candidate-authored · Updated {{reflection.updatedAt | date:'medium'}}</p>
        <dl class="evidence-facts"><div><dt>Unexpected topics</dt><dd>{{reflection.unexpectedTopics || 'None recorded.'}}</dd></div><div><dt>Difficult moments</dt><dd>{{reflection.difficultMoments || 'None recorded.'}}</dd></div></dl>
        <p>Goal: {{reflection.goals}}</p>
        <button type="button" [disabled]="busy" (click)="editReflection(reflection)">Correct memory</button>
        <button type="button" [disabled]="busy" (click)="deleteReflection(reflection.id)">Delete memory</button>
        <button type="button" [disabled]="busy" (click)="act('/api/feedback/reflections/'+reflection.id+'/propose',{})">Propose practice from my goal</button>
        <section *ngIf="reflection.proposal as proposal" class="evidence-row">
          <h4>{{proposal.title}}</h4><p>{{proposal.instruction}}</p><p class="source-note">{{proposal.status === 'accepted' ? 'Added to your practice tasks.' : 'Proposed from your stated goal. Review before accepting.'}} This is practice, not evidence of mastery.</p>
          <button type="button" [disabled]="busy" *ngIf="proposal.status !== 'accepted'" (click)="act('/api/feedback/reflections/'+reflection.id+'/accept',{consent:true})">Accept this practice proposal</button>
        </section>
      </article>
      <p class="source-note">Correcting a reflection clears its previous proposal. Deleting its memory keeps any practice task you already accepted. Saved reflections and language reviews are included in encrypted export under Settings, Data &amp; privacy.</p>
    </details>
  </ng-container>

  <details *ngIf="area === 'report'">
    <summary>Selected material for coach or peer review</summary>
    <p>Create a local review packet from selected answers. Nothing is sent or made public. Revoking removes its local content; copies you manually disclose cannot be recalled.</p>
    <p *ngIf="interviewId" class="source-note">Packets shown here belong to {{sourceTitle(interviewId)}}. Choose the report and answer explicitly below.</p>
    <label>Report <select aria-label="Report" [(ngModel)]="packetSource" (ngModelChange)="resetPacketAnswer()"><option value="">Choose a completed report</option><option *ngFor="let session of reportSessions" [value]="session.id">{{session.title}} — {{session.date}}</option></select></label>
    <label>Answer to include <select aria-label="Answer to include" [(ngModel)]="packetTurn" (ngModelChange)="packetConsent = false" [disabled]="!packetSource"><option value="">Choose one answer</option><option *ngFor="let source of packetAnswers" [value]="source.id">{{source.question}}</option></select></label>
    <div *ngIf="selectedPacketAnswer as source" class="evidence-row"><h3>Selected answer preview</h3><p>{{source.question}}</p><blockquote>{{source.answer}}</blockquote><p class="source-note">The packet saves the reviewed transcript when a report correction exists.</p></div>
    <label class="consent"><input type="checkbox" [(ngModel)]="packetConsent"> I consent to creating this selected local packet.</label>
    <button type="button" [disabled]="busy || !packetConsent || !selectedPacketAnswer" (click)="savePacket()">Create selected packet</button>
    <p *ngIf="!reportPackets.length" class="source-note">No local review packets for this report. Creating one does not send it to a reviewer.</p>
    <article *ngFor="let packet of reportPackets" class="saved-work">
      <h3>Review packet — {{packet.status}}</h3><p class="source-note">Created {{packet.createdAt | date:'medium'}} · {{packet.kind === 'report' ? sourceTitle(packet.sourceId) : 'Selected work sample revision'}}</p>
      <ng-container *ngIf="packet.snapshot as snapshot">
        <h4>{{snapshot.title}}</h4>
        <div *ngFor="let item of snapshot.items" class="evidence-row"><strong>{{item.question}}</strong><blockquote>{{item.answer}}</blockquote></div>
        <div *ngIf="snapshot.artifact as artifact" class="evidence-row"><strong>{{dimensionName(artifact.kind)}} work sample · Revision {{artifact.revision}}</strong><pre class="artifact-content">{{artifactPreview(packet)}}</pre></div>
      </ng-container>
      <p *ngIf="packet.status === 'revoked'" class="limitations">The packet's local content and imported comments have been cleared. Manually disclosed copies cannot be recalled.</p>
      <button type="button" [disabled]="busy" *ngIf="packet.status === 'local'" (click)="act('/api/feedback/packets/'+packet.id+'/revoke',{})">Revoke and clear packet</button>
      <button type="button" [disabled]="busy" (click)="act('/api/feedback/packets/'+packet.id,undefined,'DELETE')">Delete packet</button>
      <div *ngIf="packet.status === 'local'">
        <h4>Add feedback you obtained yourself</h4><p>Attribute the reviewer and explain how you obtained this comment. Imported feedback is separate from the app's technical assessment.</p>
        <label>Reviewer attribution <input [(ngModel)]="reviewer" maxlength="120"></label>
        <label>How feedback was obtained <input [(ngModel)]="disclosure" maxlength="500"></label>
        <label>Dimension <select [(ngModel)]="dimension"><option value="correctness">Correctness</option><option value="reasoning">Reasoning</option><option value="communication">Communication</option><option value="tradeoffs">Tradeoffs</option></select></label>
        <label>Imported comment <textarea [(ngModel)]="comment" maxlength="4000" rows="3"></textarea></label>
        <button type="button" [disabled]="busy || !reviewer.trim() || !disclosure.trim() || !comment.trim()" (click)="act('/api/feedback/packets/'+packet.id+'/comments',{consent:true,source:reviewer,disclosure:disclosure,dimension:dimension,comment:comment})">Save attributed feedback with consent</button>
      </div>
      <div *ngFor="let entry of packet.comments" class="evidence-row">
        <strong>{{dimensionName(entry.dimension)}}</strong><p>{{entry.comment}}</p><p class="source-note">Reviewer: {{entry.source}} · {{entry.createdAt | date:'medium'}}</p><p>How feedback was obtained: {{entry.disclosure}}</p>
        <p *ngIf="entry.reported" class="limitations">Flagged by you as inappropriate.</p>
        <button type="button" [disabled]="busy || entry.reported" (click)="act('/api/feedback/packets/'+packet.id+'/comments/'+entry.id+'/report',{reason:'Candidate flagged this comment as inappropriate.'})">Flag inappropriate feedback</button>
      </div>
    </article>
  </details>

  <details *ngIf="area === 'diagnostics'" open>
    <summary>Service quality</summary>
    <p>Redacted process-local measurements. No raw answers, media or provider errors are recorded here. Restart clears these counters; provider version and remaining quota remain unverified.</p>
    <ng-container *ngIf="operations">
      <dl class="evidence-facts">
        <div><dt>Active operations</dt><dd>{{operations.active}}</dd></div><div><dt>Failed assessments</dt><dd>{{operations.events?.failedAssessments}}</dd></div><div><dt>Plan changes</dt><dd>{{operations.events?.planChanges}}</dd></div><div><dt>Media failures</dt><dd>{{operations.events?.mediaFailures}}</dd></div>
      </dl>
      <p class="limitations">{{operations.capacity}}</p><p>{{operations.usage}}</p><p>{{operations.quality}}</p>
      <ul *ngIf="operations.alerts?.length"><li *ngFor="let alert of operations.alerts">{{dimensionName(alert)}}</li></ul>
      <p *ngIf="!operations.buckets?.length" class="source-note">No operations recorded in this process.</p>
      <article *ngFor="let bucket of operations.buckets" class="evidence-row">
        <h3>{{dimensionName(bucket.stage)}} · {{dimensionName(bucket.provider)}}</h3>
        <dl class="evidence-facts"><div><dt>Requests / succeeded / failed</dt><dd>{{bucket.requests}} / {{bucket.succeeded}} / {{bucket.failed}}</dd></div><div><dt>Timed out / cancelled / rejected</dt><dd>{{bucket.timedOut}} / {{bucket.cancelled}} / {{bucket.rejected}}</dd></div><div><dt>Longest recorded operation</dt><dd>{{bucket.maxLatencyMs}} ms</dd></div><div><dt>Reported input / output tokens</dt><dd>{{bucket.inputTokens}} / {{bucket.outputTokens}}</dd></div><div><dt>Operations with unknown or partial usage</dt><dd>{{bucket.usageUnknown}}</dd></div></dl>
      </article>
      <details class="technical-details"><summary>Advanced diagnostic data</summary><pre>{{operations | json}}</pre></details>
    </ng-container>
  </details>
</section>`,
  styles: [`
    :host{display:block;min-width:0}.expansion{margin:24px 0;padding:clamp(16px,3vw,24px);border:1px solid #dbe4dc;border-radius:16px;background:#fff;color:#20332a;min-width:0}.expansion-header{display:flex;align-items:flex-start;justify-content:space-between;gap:16px}.expansion-header h2{margin:0;font-size:22px}.expansion-header p{margin:8px 0}.expansion-header button{flex-shrink:0}details{padding:16px 0;border-bottom:1px solid #dbe4dc}details:last-child{border-bottom:0}summary{cursor:pointer;font-weight:600;min-height:44px;display:list-item;align-content:center}label{display:block;margin:16px 0;font-weight:500}input,select,textarea{display:block;box-sizing:border-box;max-width:100%;width:100%;min-height:44px;margin-top:6px;padding:10px 12px;border:1px solid #9bab9f;border-radius:8px;background:#fff;color:inherit;font:inherit}textarea{resize:vertical}.consent{display:flex;align-items:flex-start;gap:10px;line-height:1.5}input[type=checkbox]{display:inline;flex:0 0 auto;width:20px;min-height:20px;margin:2px 0}button{min-height:44px;padding:10px 14px;margin:4px 8px 4px 0;border:1px solid #9bab9f;border-radius:8px;background:#fff;color:#315f47;cursor:pointer;font:inherit;font-weight:600}button:disabled{cursor:default;opacity:.55}button:focus-visible,input:focus-visible,select:focus-visible,textarea:focus-visible,summary:focus-visible{outline:3px solid #315f47;outline-offset:3px}p,li,dd{line-height:1.6}p{max-width:78ch}h3{font-size:18px}h4{font-size:16px}.saved-work{padding:20px 0;border-top:1px solid #dbe4dc;margin-top:16px}.handoff,.panel-debrief{margin-top:20px}.source-note{font-size:14px;color:#526057}.limitations{padding:12px 16px;border-left:3px solid #9bab9f;background:#f5f7f9}.evidence-row{margin:16px 0;padding:0 0 0 16px;border-left:3px solid #b4cfbc;overflow-wrap:anywhere}.evidence-row p{margin:8px 0}blockquote{margin:12px 0;white-space:pre-wrap;overflow-wrap:anywhere;line-height:1.6}.evidence-facts{margin:16px 0}.evidence-facts>div{display:grid;grid-template-columns:minmax(120px,1fr) minmax(0,2fr);gap:12px;padding:10px 0;border-bottom:1px solid #e8eee9}dt{font-weight:600;line-height:1.6}dd{margin:0;white-space:pre-wrap;overflow-wrap:anywhere}.stage-list{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px;padding:0;list-style:none;counter-reset:stage}.stage-list li{padding:10px 12px;background:#f5f7f9;border-radius:8px;counter-increment:stage}.stage-list strong:before{content:counter(stage) '. '}.stage-list span{display:block;font-size:14px;color:#526057}.stage-list .stage-complete{background:#e7f0e9}pre{white-space:pre-wrap;overflow-wrap:anywhere;max-height:360px;overflow:auto;line-height:1.5}.technical-details{margin-top:16px}.artifact-content{font:inherit}ul{padding-left:24px}@media(max-width:600px){.expansion-header{display:block}.expansion-header button{margin-top:8px}.stage-list{grid-template-columns:repeat(2,minmax(0,1fr))}.evidence-facts>div{grid-template-columns:1fr;gap:4px}.expansion{border-radius:12px}.evidence-row{padding-left:12px}}
  `]
})
export class ExpansionComponent implements OnInit, OnChanges {
  private static nextId = 0;
  readonly titleId = 'expansion-title-' + ExpansionComponent.nextId++;
  @Input() token = '';
  @Input() api = '';
  @Input() sessions: any[] = [];
  @Input() area: ExpansionArea = 'learning';
  @Input() interviewId?: string;
  @Output() prepare = new EventEmitter<string>();
  @Output() changed = new EventEmitter<void>();

  busy = false; message = ''; panels: PanelLoop[] = []; feedback: FeedbackState = {packets: [], reflections: []}; communication: any; operations: any;
  panelTitle = 'My panel rehearsal'; panelSession = ''; fatigue = 0; timeManagement = '';
  communicationSource = ''; correctedTranscript = ''; vocabulary = ''; clarity = 'unsure';
  packetSource = ''; packetTurn = ''; packetConsent = false; reviewer = ''; disclosure = ''; dimension = 'reasoning'; comment = '';
  unexpectedTopics = ''; difficultMoments = ''; goals = ''; reflectionConsent = false; editingReflection = '';

  get areaTitle() { return {interviews: 'Panel practice', learning: 'Communication and reflection', report: 'Review this report with someone', diagnostics: 'Advanced diagnostics'}[this.area]; }
  get areaDescription() { return {interviews: 'Prepare each stage, then review its source evidence and your handoff notes.', learning: 'Review your communication or turn your own interview reflection into a practice goal.', report: 'Choose exactly what goes into a local packet before you disclose any material yourself.', diagnostics: 'Inspect redacted service measurements and their limits.'}[this.area]; }
  get answeredTurns() { return this.sessions.flatMap(session => (session.turns || []).filter((turn: any) => turn.answer).map((turn: any) => ({...turn, interviewId: session.id, key: session.id + ':' + turn.id}))); }
  get selectedAnswer() { return this.answeredTurns.find(turn => turn.key === this.communicationSource); }
  get reportSessions() { return this.sessions.filter(session => !this.interviewId || session.id === this.interviewId); }
  get packetAnswers() { return (this.reportSessions.find(item => item.id === this.packetSource)?.turns || []).filter((turn: any) => turn.answer); }
  get selectedPacketAnswer() { return this.packetAnswers.find((turn: any) => turn.id === this.packetTurn); }
  get reportPackets() { return this.feedback.packets.filter(packet => !this.interviewId || (packet.kind === 'report' && packet.sourceId === this.interviewId)); }
  get validFatigue() { return Number.isInteger(this.fatigue) && this.fatigue >= 0 && this.fatigue <= 10; }

  ngOnInit() { void this.refresh(); }
  ngOnChanges(changes: SimpleChanges) {
    if (changes['area'] || changes['interviewId']) { this.packetSource = ''; this.resetPacketAnswer(); this.reviewer = ''; this.disclosure = ''; this.comment = ''; }
  }
  stageName(stage: string) { return ({screen: 'Screening', behavioral: 'Behavioral', technical: 'Technical', work_sample: 'Work sample'} as Record<string, string>)[stage] || stage; }
  dimensionName(value: string) { const text = value.replace(/[_.-]+/g, ' '); return text.charAt(0).toUpperCase() + text.slice(1); }
  comfortName(value: string) { return ({unsure: 'Unsure', 'needs-practice': 'Needs practice', comfortable: 'Comfortable'} as Record<string, string>)[value] || value; }
  sourceTitle(id: string) { const session = this.sessions.find(item => item.id === id); return session ? session.title + (session.date ? ' — ' + session.date : '') : 'Source interview is not available in this view'; }
  sourceTitles(ids: string[]) { return ids.map(id => this.sourceTitle(id)).join('; '); }
  sourceQuestion(interviewId: string, turnId: string) { return this.sessions.find(item => item.id === interviewId)?.turns?.find((turn: any) => turn.id === turnId)?.question || 'Source answer is not available in this view.'; }
  resetCommunicationDraft() { this.correctedTranscript = ''; this.vocabulary = ''; this.clarity = 'unsure'; }
  resetPacketAnswer() { this.packetTurn = ''; this.packetConsent = false; }
  artifactPreview(packet: FeedbackPacket) {
    const artifact = packet.snapshot?.artifact;
    if (!artifact) return '';
    try {
      const content = JSON.parse(artifact.content);
      if (typeof content?.code === 'string') return content.code;
      if (typeof content?.text === 'string') return content.text;
      if (Array.isArray(content?.nodes)) return [content.note, ...content.nodes.map((node: any) => node.label), 'Connections: ' + (content.edges?.length || 0)].filter(Boolean).join('\n');
    } catch { return artifact.content; }
    return 'Selected ' + artifact.kind + ' revision. Open the work sample to inspect its content.';
  }

  async request(path: string, body?: unknown, method = 'GET') {
    const response = await fetch(this.api + path, {method, headers: {Authorization: 'Bearer ' + this.token, ...(body === undefined ? {} : {'Content-Type': 'application/json'})}, ...(body === undefined ? {} : {body: JSON.stringify(body)})});
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Request failed.');
    return result;
  }
  async refresh() {
    if (this.busy) return;
    this.busy = true; const token = this.token;
    try {
      const results = await Promise.all(['/api/panels', '/api/feedback', '/api/communication', '/api/operations'].map(path => this.request(path)));
      if (this.token !== token) return;
      this.panels = results[0].loops; this.feedback = results[1]; this.communication = results[2]; this.operations = results[3]; this.message = 'Saved work refreshed.';
    } catch (error) { this.message = (error as Error).message; } finally { this.busy = false; }
  }
  async act(path: string, body?: unknown, method = 'POST') {
    if (this.busy) return false;
    this.busy = true;
    try { await this.request(path, body, method); this.changed.emit(); this.busy = false; await this.refresh(); return true; }
    catch (error) { this.message = (error as Error).message; return false; } finally { this.busy = false; }
  }
  saveCommunication() { const source = this.selectedAnswer; if (source && this.correctedTranscript.trim()) void this.act('/api/communication', {consent: true, interviewId: source.interviewId, turnId: source.id, language: 'en', correctedTranscript: this.correctedTranscript, vocabulary: this.vocabulary, clarity: this.clarity}); }
  async savePacket() {
    if (!this.packetConsent || !this.selectedPacketAnswer) return;
    const saved = await this.act('/api/feedback/packets', {consent: true, kind: 'report', sourceId: this.packetSource, turnIds: [this.packetTurn]});
    if (saved) this.packetConsent = false;
  }
  async saveReflection() {
    if (!this.reflectionConsent || !this.goals.trim()) return;
    const saved = await this.act('/api/feedback/reflections' + (this.editingReflection ? '/' + this.editingReflection : ''), {consent: true, unexpectedTopics: this.unexpectedTopics, difficultMoments: this.difficultMoments, goals: this.goals}, this.editingReflection ? 'PUT' : 'POST');
    if (saved) this.newReflection();
  }
  newReflection() { this.editingReflection = ''; this.unexpectedTopics = ''; this.difficultMoments = ''; this.goals = ''; this.reflectionConsent = false; }
  async deleteReflection(id: string) { const deleted = await this.act('/api/feedback/reflections/' + id, undefined, 'DELETE'); if (deleted && this.editingReflection === id) this.newReflection(); }
  editReflection(item: CandidateReflection) { this.editingReflection = item.id; this.unexpectedTopics = item.unexpectedTopics; this.difficultMoments = item.difficultMoments; this.goals = item.goals; this.reflectionConsent = false; }
}
