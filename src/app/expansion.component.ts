import { hasInterviewFeedback } from '../../shared/interview-feedback';
import {CommonModule} from '@angular/common';
import {ChangeDetectionStrategy, Component, EventEmitter, Input, OnChanges, OnInit, Output, SimpleChanges} from '@angular/core';
import {FormsModule} from '@angular/forms';
import type {CandidateReflection, FeedbackPacket, FeedbackState} from '../../shared/feedback-contract';
import type {PanelLoop} from '../../shared/panel-contract';

export type LearningTool = 'overview' | 'shared' | 'communication' | 'reflection';
export type ExpansionArea = 'interviews' | 'learning' | 'report' | 'diagnostics';

@Component({
  changeDetection: ChangeDetectionStrategy.Eager,
  selector: 'app-expansion',
  standalone: true,
  imports: [CommonModule, FormsModule],
  template: `
<section class="expansion" [attr.data-area]="area" [attr.aria-labelledby]="titleId">
  <header class="expansion-header">
    <div><h2 [id]="titleId">{{areaTitle}}</h2></div>
    <button type="button" (click)="refresh()" [disabled]="busy">Refresh</button>
  </header>
  <p role="status" aria-live="polite">{{message}}</p>

  <section *ngIf="area === 'interviews'" class="tool-section">

    <p>Practise four interview stages. Prepare each stage, then attach its completed session.</p>
    <p class="source-note">Practice evidence only; fatigue and timing are self-reported. Candidate usefulness and media acceptance are unverified.</p>
    <label>Panel title <input [(ngModel)]="panelTitle" maxlength="120"></label>
    <button type="button" (click)="act('/api/panels',{title:panelTitle,stages:['screen','behavioral','technical','work_sample']})" [disabled]="busy || !panelTitle.trim()">Create four-stage rehearsal</button>
    <p *ngIf="!panels.length" class="source-note">No panel rehearsals yet.</p>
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
        <button type="button" [disabled]="busy" (click)="prepare.emit({panelId:panel.id,stage:panel.stages[panel.completedStages.length],sessionId:panel.activeSessionId})">{{panel.activeSessionId ? (isCompletedSession(panel.activeSessionId) ? 'Open completed' : 'Resume') : 'Prepare'}} {{stageName(panel.stages[panel.completedStages.length])}}</button>
        <p *ngIf="panel.activeSessionId" class="source-note">Stage session: {{panel.activeSessionId}}. Open it before saving the handoff.</p>
        <div class="selector-block" role="group" aria-label="Completed session">
          <span class="selector-label">Completed session</span>
          <div class="select-card-list" *ngIf="sessions.length; else noPanelSessions">
            <button type="button" class="select-card-btn" *ngFor="let session of sessions" (click)="panelSession = session.id" [attr.aria-pressed]="panelSession === session.id">
              <span class="select-card-main"><strong>{{session.title}}</strong><small>{{session.date}}</small></span>
              <span class="tile-check" aria-hidden="true">{{ panelSession === session.id ? '✓' : '' }}</span>
            </button>
          </div>
          <ng-template #noPanelSessions><p class="source-note">No completed sessions yet.</p></ng-template>
        </div>
        <div class="selector-block" role="group" aria-label="Fatigue (your report, 0–10)">
          <span class="selector-label">Fatigue (your report, 0–10)</span>
          <div class="fatigue-scale">
            <button type="button" class="fatigue-pill" *ngFor="let level of fatigueLevels" (click)="fatigue = level" [attr.aria-pressed]="fatigue === level">{{ level }}</button>
          </div>
        </div>
        <label>Time management reflection <input [(ngModel)]="timeManagement" maxlength="1000"></label>
        <button type="button" [disabled]="busy || !panelSession || !timeManagement.trim() || !validFatigue" (click)="act('/api/panels/'+panel.id+'/advance',{sessionId:panelSession,fatigue:fatigue,timeManagement:timeManagement})">Save handoff</button>
      </div>
      <details *ngFor="let handoff of panel.handoffs" class="handoff">
        <summary>{{stageName(handoff.stage)}} handoff</summary>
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
      </details>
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
  </section>

  <ng-container *ngIf="area === 'learning'">
    <nav *ngIf="!learningTool" class="tool-nav" aria-label="Learning tools">
      <button type="button" *ngFor="let tool of learningTools" [attr.aria-current]="activeLearningTool === tool.id ? 'page' : null" (click)="selectedLearningTool = tool.id">{{tool.label}}</button>
    </nav>
    <section *ngIf="activeLearningTool === 'overview'" class="tool-section toolkit-overview">
      <section class="toolkit-coach-bridge" aria-labelledby="toolkit-coach-heading">
        <div><h3 id="toolkit-coach-heading">Your practice is already teaching the AI</h3><p>Interview answers and assessed work shape follow-up questions and your next practice. Tell the tutor when something changes or you want a different focus.</p></div>
        <button type="button" (click)="openTutor.emit()">Update with the AI tutor</button>
      </section>

      <section class="toolkit-snapshot" aria-label="Interview toolkit progress">
        <article><span>Practice rounds</span><strong>{{sessions.length}}</strong><small>{{assessedSessionCount}} with an assessment</small></article>
        <article><span>Story examples</span><strong>{{stories.length}}</strong><small>Saved from your experience</small></article>
        <article><span>Communication notes</span><strong>{{communication?.reviews?.length || 0}}</strong><small>Answers you chose to review</small></article>
        <article><span>Interview reflections</span><strong>{{feedback.reflections.length}}</strong><small>Notes from real interviews</small></article>
      </section>

      <div class="toolkit-insight-grid">
        <section class="toolkit-chart" aria-labelledby="activity-chart-heading">
          <div class="toolkit-section-heading"><h3 id="activity-chart-heading">Interview activity</h3><span>Last 7 days</span></div>
          <ul class="toolkit-activity-bars">
            <li *ngFor="let day of weekActivity"><span>{{day.label}}</span><span class="toolkit-bar-track"><span [style.width.%]="activityWidth(day.count)"></span></span><strong>{{day.count}}</strong></li>
          </ul>
          <p class="toolkit-note">Completed rounds by day. Activity shows when you practised; it does not measure skill.</p>
        </section>

        <section class="toolkit-signals" aria-labelledby="evidence-chart-heading">
          <div class="toolkit-section-heading"><h3 id="evidence-chart-heading">Assessed answers</h3><span>{{learningPlan?.signals?.length || 0}} comparable prompts</span></div>
          <article *ngFor="let signal of learningPlan?.signals" class="toolkit-signal-row">
            <div><strong>{{signal.skill}}</strong><span>Latest {{signal.latestScore}} / 100 · {{signal.independentAttempts}} independent answers</span></div>
            <div class="toolkit-score-track" role="meter" [attr.aria-label]="'Latest assessed response for ' + signal.skill" aria-valuemin="0" aria-valuemax="100" [attr.aria-valuenow]="signal.latestScore"><span [style.width.%]="signal.latestScore"></span></div>
            <small>{{signal.trend === 'insufficient_evidence' ? 'More comparable evidence needed' : signal.trend === 'improving' ? 'Improving across comparable sessions' : signal.trend === 'needs_review' ? 'Worth reviewing' : 'Steady across comparable sessions'}}</small>
          </article>
          <p *ngIf="!learningPlan?.signals?.length" class="toolkit-note">There is not enough comparable independent evidence to show a trend yet. Keep practising; the AI will adapt its follow-ups from your answers.</p>
          <p class="toolkit-note" *ngIf="learningPlan?.signals?.length">A trend appears only when the same prompt, experience level, model and rubric can be compared across independent sessions. These are coaching signals, not a hiring prediction.</p>
        </section>
      </div>

      <section class="toolkit-area-list" aria-labelledby="area-progress-heading">
        <div class="toolkit-section-heading"><h3 id="area-progress-heading">Other toolkit areas</h3><span>Saved activity</span></div>
        <div><span>Panel rehearsals</span><strong>{{panels.length}} created · {{completedPanelCount}} completed</strong></div>
        <div><span>Review packets</span><strong>{{feedback.packets.length}} saved for your review</strong></div>
        <p class="toolkit-note">Stories, communication notes and reflections are optional context, not skill scores. Ask the AI tutor to help update your focus instead of filling out a form.</p>
      </section>
    </section>
    <section *ngIf="activeLearningTool === 'shared'" class="tool-section">

      <p>Review requires an authorized, signed-in workspace account. A reference alone grants no access.</p>
      <button type="button" [disabled]="busy" (click)="loadReviewerCode()">Show my reviewer code</button>
      <label *ngIf="reviewerCode">My reviewer code <input readonly [value]="reviewerCode"></label>
      <label>Review reference <textarea [(ngModel)]="reviewReference" (ngModelChange)="clearRecipientReview()" maxlength="2000" rows="2"></textarea></label>
      <button type="button" [disabled]="busy || !reviewReference.trim()" (click)="loadRecipientReview()">Load selected material</button>
      <section *ngIf="recipientReview as review" class="saved-work">
        <h3>{{review.snapshot.title}}</h3><p>Access expires {{review.expiresAt | date:'medium'}}. Review only this selected material; comments are separate from technical assessment and mastery.</p>
        <div *ngFor="let item of review.snapshot.items" class="evidence-row"><strong>{{item.question}}</strong><blockquote>{{item.answer}}</blockquote></div>
        <pre *ngIf="review.snapshot.artifact as artifact">{{artifact.content}}</pre>
        <label>Reviewer display name <input [(ngModel)]="reviewDisplayName" maxlength="120"></label>
        <div class="selector-block" role="group" aria-label="Review dimension">
          <span class="selector-label">Review dimension</span>
          <div class="pill-choice-group">
            <button type="button" class="pill-choice" *ngFor="let dim of dimensionOptions" (click)="reviewDimension = dim.value" [attr.aria-pressed]="reviewDimension === dim.value">{{ dim.label }}</button>
          </div>
        </div>
        <label>Rubric comment <textarea [(ngModel)]="reviewComment" maxlength="4000" rows="3"></textarea></label>
        <label>Exact quote supporting your comment <textarea [(ngModel)]="reviewQuote" maxlength="2000" rows="2"></textarea></label>
        <p class="source-note">Quote only the selected answer or artifact. Leave blank for an opinion without quoted evidence.</p>
        <label class="consent"><input type="checkbox" [(ngModel)]="reviewConsent"> I consent to saving this attributed comment for the packet owner.</label>
        <button type="button" [disabled]="busy || !reviewConsent || !reviewDisplayName.trim() || !reviewComment.trim()" (click)="submitReviewerComment()">Submit rubric comment</button>
        <div *ngFor="let entry of review.comments" class="evidence-row"><strong>{{dimensionName(entry.dimension)}}</strong><p>{{entry.comment}}</p><p class="source-note">{{entry.displayName || entry.source}} · {{entry.createdAt | date:'medium'}}</p></div>
      </section>
    </section>
    <section *ngIf="activeLearningTool === 'communication'" class="tool-section">

      <p class="limitations">{{communication?.coverage?.unsupported}}</p>
      <details><summary>Language support</summary>
      <dl *ngFor="let language of communication?.coverage?.languages" class="evidence-facts">
        <div><dt>{{language.name}} transcription</dt><dd>{{language.recognition}}</dd></div>
        <div><dt>Read-aloud availability</dt><dd>{{language.tts}}</dd></div>
        <div><dt>Review limits</dt><dd>{{language.evaluation}}</dd></div>
      </dl>
      </details>
      <div class="selector-block" role="group" aria-label="Answered turn">
        <span class="selector-label">Answered turn</span>
        <div class="select-card-list" *ngIf="answeredTurns.length; else noAnsweredTurns">
          <button type="button" class="select-card-btn" *ngFor="let source of answeredTurns" (click)="communicationSource = source.key; resetCommunicationDraft()" [attr.aria-pressed]="communicationSource === source.key">
            <span class="select-card-main"><strong>{{source.question}}</strong><small>{{sourceTitle(source.interviewId)}}</small></span>
            <span class="tile-check" aria-hidden="true">{{ communicationSource === source.key ? '✓' : '' }}</span>
          </button>
        </div>
        <ng-template #noAnsweredTurns><p class="source-note">Complete an interview answer to review it here.</p></ng-template>
      </div>
      <div *ngIf="selectedAnswer as source" class="evidence-row"><p class="source-note">Original transcript from {{sourceTitle(source.interviewId)}}</p><blockquote>{{source.answer}}</blockquote></div>
      <label>Reviewed transcript <textarea [(ngModel)]="correctedTranscript" maxlength="18000" rows="4"></textarea></label>
      <label>Technical vocabulary and code-switch notes <textarea [(ngModel)]="vocabulary" maxlength="2000" rows="2"></textarea></label>
      <div class="selector-block" role="group" aria-label="Your communication comfort">
        <span class="selector-label">Your communication comfort</span>
        <div class="pill-choice-group">
          <button type="button" class="pill-choice" *ngFor="let opt of comfortOptions" (click)="clarity = opt.value" [attr.aria-pressed]="clarity === opt.value">{{ opt.label }}</button>
        </div>
      </div>
      <label class="consent"><input type="checkbox" [(ngModel)]="deliverySelected"> Add my own delivery note</label>
      <ng-container *ngIf="deliverySelected">
        <p>{{communication?.coverage?.delivery}}</p>
        <label class="consent"><input type="checkbox" [(ngModel)]="recognitionAdequate"> I reviewed the transcript and its recognition is adequate for this note.</label>
        <div class="selector-block" role="group" aria-label="Delivery focus">
          <span class="selector-label">Delivery focus</span>
          <div class="pill-choice-group">
            <button type="button" class="pill-choice" *ngFor="let opt of deliveryKindOptions" (click)="deliveryKind = opt.value" [attr.aria-pressed]="deliveryKind === opt.value">{{ opt.label }}</button>
          </div>
        </div>
        <label>Exact transcript quote <textarea [(ngModel)]="deliveryQuote" maxlength="2000" rows="2"></textarea></label>
        <label>My actionable note <textarea [(ngModel)]="deliveryNote" maxlength="2000" rows="2"></textarea></label>
      </ng-container>
      <button type="button" [disabled]="busy || !selectedAnswer || !correctedTranscript.trim()" (click)="saveCommunication()">Save my language review</button>
      <p>This review does not change assessment or mastery. To invalidate an inaccurate assessment, use the report correction control.</p>
      <p *ngIf="!communication?.reviews?.length" class="source-note">No communication reviews yet.</p>
      <article *ngFor="let review of communication?.reviews" class="saved-work">
        <h3>English review</h3><p class="source-note">Candidate-reviewed · {{review.at | date:'medium'}} · {{sourceTitle(review.interviewId)}}</p>
        <p>{{sourceQuestion(review.interviewId, review.turnId)}}</p><blockquote>{{review.correctedTranscript}}</blockquote>
        <dl class="evidence-facts"><div><dt>Your communication comfort</dt><dd>{{comfortName(review.clarity)}}</dd></div><div><dt>Your vocabulary and code-switch notes</dt><dd>{{review.vocabulary || 'None recorded.'}}</dd></div></dl>
        <div *ngFor="let cue of review.deliveryReview?.cues" class="evidence-row"><blockquote>{{cue.quote}}</blockquote><p>{{cue.note}}</p><p class="source-note">Your delivery note · Audio timing unavailable · Does not change competence scores.</p></div>
        <button class="destructive" type="button" [disabled]="busy" (click)="act('/api/communication/'+review.id,undefined,'DELETE')">Delete review</button>
      </article>
    </section>
    <section *ngIf="activeLearningTool === 'reflection'" class="tool-section">

      <p>Omit employer secrets, confidential questions and recordings. Reflections do not change confirmed profile facts or mastery.</p>
      <label>Unexpected topics <textarea [(ngModel)]="unexpectedTopics" maxlength="3000" rows="3"></textarea></label>
      <label>Difficult moments <textarea [(ngModel)]="difficultMoments" maxlength="3000" rows="3"></textarea></label>
      <label>My next goal <textarea [(ngModel)]="goals" maxlength="2000" rows="3"></textarea></label>
      <label class="consent"><input type="checkbox" [(ngModel)]="reflectionConsent"> I consent to saving this reflection in my encrypted vault.</label>
      <button type="button" [disabled]="busy || !reflectionConsent || !goals.trim()" (click)="saveReflection()">{{editingReflection ? 'Save correction' : 'Save reflection'}}</button>
      <button type="button" *ngIf="editingReflection" [disabled]="busy" (click)="newReflection()">Cancel correction</button>
      <p *ngIf="!feedback.reflections.length" class="source-note">No interview reflections yet.</p>
      <article *ngFor="let reflection of feedback.reflections" class="saved-work">
        <h3>Your interview reflection</h3><p class="source-note">Candidate-authored · Updated {{reflection.updatedAt | date:'medium'}}</p>
        <dl class="evidence-facts"><div><dt>Unexpected topics</dt><dd>{{reflection.unexpectedTopics || 'None recorded.'}}</dd></div><div><dt>Difficult moments</dt><dd>{{reflection.difficultMoments || 'None recorded.'}}</dd></div></dl>
        <p>Goal: {{reflection.goals}}</p>
        <button type="button" [disabled]="busy" (click)="reviewProfileGoal(reflection)">Review profile goal change</button>
        <section *ngIf="goalReview?.id === reflection.id" class="evidence-row">
          <h4>Confirm profile goal replacement</h4><p>Replace only your profile goal with this reflection’s exact wording. Saving a reflection or proposal alone does not change your profile.</p>
          <dl class="evidence-facts"><div><dt>Current profile goal</dt><dd>{{goalReview?.expectedGoal}}</dd></div><div><dt>Proposed profile goal</dt><dd>{{goalReview?.proposedGoal}}</dd></div></dl>
          <button type="button" [disabled]="busy" (click)="applyProfileGoal()">Replace my profile goal</button><button type="button" [disabled]="busy" (click)="goalReview = undefined">Cancel goal change</button>
        </section>
        <button type="button" [disabled]="busy" (click)="editReflection(reflection)">Correct memory</button>
        <button class="destructive" type="button" [disabled]="busy" (click)="deleteReflection(reflection.id)">Delete memory</button>
        <button type="button" [disabled]="busy" (click)="act('/api/feedback/reflections/'+reflection.id+'/propose',{})">Propose practice from my goal</button>
        <section *ngIf="reflection.proposal as proposal" class="evidence-row">
          <h4>{{proposal.title}}</h4><p>{{proposal.instruction}}</p><p class="source-note">{{proposal.status === 'accepted' ? 'Added to your practice tasks.' : 'Proposed from your stated goal. Review before accepting.'}} This is practice, not evidence of mastery.</p>
          <button type="button" [disabled]="busy" *ngIf="proposal.status !== 'accepted'" (click)="act('/api/feedback/reflections/'+reflection.id+'/accept',{consent:true})">Accept this practice proposal</button>
        </section>
      </article>
      <p class="source-note">Corrections clear previous proposals; deleting a reflection keeps accepted practice tasks. Export reflections and language reviews in Settings → Data &amp; privacy.</p>
    </section>
  </ng-container>

  <section *ngIf="area === 'report'" class="tool-section">
    <p>Create a private packet from one answer, then grant reviewer access. Nothing is public. Revoking clears packet content, but cannot recall manually shared copies.</p>
    <p *ngIf="interviewId" class="source-note">Showing packets for {{sourceTitle(interviewId)}}.</p>
    <div class="selector-block" role="group" aria-label="Report">
      <span class="selector-label">Report</span>
      <div class="select-card-list" *ngIf="reportSessions.length; else noPacketReports">
        <button type="button" class="select-card-btn" *ngFor="let session of reportSessions" (click)="packetSource = session.id; resetPacketAnswer()" [attr.aria-pressed]="packetSource === session.id">
          <span class="select-card-main"><strong>{{session.title}}</strong><small>{{session.date}}</small></span>
          <span class="tile-check" aria-hidden="true">{{ packetSource === session.id ? '✓' : '' }}</span>
        </button>
      </div>
      <ng-template #noPacketReports><p class="source-note">No completed reports yet.</p></ng-template>
    </div>
    <div class="selector-block" *ngIf="packetSource" role="group" aria-label="Answer to include">
      <span class="selector-label">Answer to include</span>
      <div class="select-card-list" *ngIf="packetAnswers.length; else noPacketAnswers">
        <button type="button" class="select-card-btn" *ngFor="let source of packetAnswers" (click)="packetTurn = source.id; packetConsent = false; packetExcerpt = ''" [attr.aria-pressed]="packetTurn === source.id">
          <span class="select-card-main"><strong>{{source.question}}</strong><small>{{source.answer?.slice(0, 90)}}</small></span>
          <span class="tile-check" aria-hidden="true">{{ packetTurn === source.id ? '✓' : '' }}</span>
        </button>
      </div>
      <ng-template #noPacketAnswers><p class="source-note">No submitted answers in this report.</p></ng-template>
    </div>
    <div *ngIf="selectedPacketAnswer as source" class="evidence-row"><h3>Answer preview</h3><p>{{source.question}}</p><blockquote>{{source.answer}}</blockquote><p class="source-note">The packet saves the reviewed transcript when a report correction exists.</p></div>
    <label>Share only this exact excerpt (optional)<textarea [(ngModel)]="packetExcerpt" (ngModelChange)="packetConsent = false" maxlength="18000" rows="3"></textarea></label>
    <p class="source-note">Leave blank to include the full selected answer. An excerpt must appear exactly in the reviewed answer above.</p>
    <label class="consent"><input type="checkbox" [(ngModel)]="packetConsent"> I consent to creating this selected local packet.</label>
    <button type="button" [disabled]="busy || !packetConsent || !selectedPacketAnswer" (click)="savePacket()">Create selected packet</button>
    <p *ngIf="!reportPackets.length" class="source-note">No packets yet. Creating one does not send it.</p>
    <article *ngFor="let packet of reportPackets" class="saved-work">
      <h3>Review packet — {{packet.status}}</h3><p class="source-note">Created {{packet.createdAt | date:'medium'}} · {{packet.kind === 'report' ? sourceTitle(packet.sourceId) : 'Selected work sample revision'}}</p>
      <ng-container *ngIf="packet.snapshot as snapshot">
        <h4>{{snapshot.title}}</h4>
        <div *ngFor="let item of snapshot.items" class="evidence-row"><strong>{{item.question}}</strong><blockquote>{{item.answer}}</blockquote></div>
        <div *ngIf="snapshot.artifact as artifact" class="evidence-row"><strong>{{dimensionName(artifact.kind)}} work sample · Revision {{artifact.revision}}</strong><pre class="artifact-content">{{artifactPreview(packet)}}</pre></div>
      </ng-container>
      <p *ngIf="packet.status === 'revoked'" class="limitations">The packet's local content and imported comments have been cleared. Manually disclosed copies cannot be recalled.</p>
      <button class="destructive" type="button" [disabled]="busy" *ngIf="packet.status === 'local'" (click)="act('/api/feedback/packets/'+packet.id+'/revoke',{})">Revoke and clear packet</button>
      <button class="destructive" type="button" [disabled]="busy" (click)="act('/api/feedback/packets/'+packet.id,undefined,'DELETE')">Delete packet</button>
      <div *ngIf="packet.status === 'local'">
        <nav class="tool-nav" aria-label="Packet tools">
          <button type="button" [attr.aria-current]="packetTool[packet.id] !== 'import' ? 'page' : null" (click)="packetTool[packet.id] = 'access'">Reviewer access</button>
          <button type="button" [attr.aria-current]="packetTool[packet.id] === 'import' ? 'page' : null" (click)="packetTool[packet.id] = 'import'">Add feedback received elsewhere</button>
        </nav>
        <section *ngIf="packetTool[packet.id] !== 'import'" class="packet-tool">
        <h4>Reviewer access</h4>
        <p>Only an authorized, signed-in workspace account can access this packet. Enter their code and consent below. The reference contains identifiers only and grants no access by itself.</p>
        <label>Recipient reviewer code <input [(ngModel)]="grantForm(packet.id).reviewerCode" (ngModelChange)="grantForm(packet.id).consent = false" maxlength="64"></label>
        <label>Access duration in hours <input type="number" min="1" max="168" [(ngModel)]="grantForm(packet.id).hours" (ngModelChange)="grantForm(packet.id).consent = false"></label>
        <label class="consent"><input type="checkbox" [(ngModel)]="grantForm(packet.id).consent"> I consent to this reviewer accessing this selected packet until expiry.</label>
        <button type="button" [disabled]="busy || !grantForm(packet.id).consent || !grantForm(packet.id).reviewerCode.trim() || !validGrantHours(packet.id)" (click)="createReviewerGrant(packet.id)">Grant reviewer access</button>
        <button type="button" [disabled]="busy" (click)="loadReviewerGrants(packet.id)">Show reviewer access</button>
        <div *ngFor="let grant of packetGrants[packet.id]" class="evidence-row">
          <p>Reviewer {{grant.reviewerCode}} · Expires {{grant.expiresAt | date:'medium'}}{{grant.revokedAt ? ' · Revoked' : ''}}</p>
          <label *ngIf="!grant.revokedAt">Review reference <textarea readonly [value]="grant.reference" rows="2"></textarea></label>
          <button class="destructive" type="button" [disabled]="busy || !!grant.revokedAt" (click)="revokeReviewerGrant(packet.id, grant.id)">Revoke reviewer access</button>
        </div>
        </section>
        <section *ngIf="packetTool[packet.id] === 'import'" class="packet-tool">
        <h4>Add feedback received elsewhere</h4><p>Name the reviewer and how you received their comment. Imported feedback does not change technical assessment.</p>
        <label>Reviewer attribution <input [(ngModel)]="reviewer" maxlength="120"></label>
        <label>How feedback was obtained <input [(ngModel)]="disclosure" maxlength="500"></label>
        <div class="selector-block" role="group" aria-label="Dimension">
          <span class="selector-label">Dimension</span>
          <div class="pill-choice-group">
            <button type="button" class="pill-choice" *ngFor="let dim of dimensionOptions" (click)="dimension = dim.value" [attr.aria-pressed]="dimension === dim.value">{{ dim.label }}</button>
          </div>
        </div>
        <label>Imported comment <textarea [(ngModel)]="comment" maxlength="4000" rows="3"></textarea></label>
        <button type="button" [disabled]="busy || !reviewer.trim() || !disclosure.trim() || !comment.trim()" (click)="act('/api/feedback/packets/'+packet.id+'/comments',{consent:true,source:reviewer,disclosure:disclosure,dimension:dimension,comment:comment})">Save attributed feedback with consent</button>
        </section>
      </div>
      <div *ngFor="let entry of packet.comments" class="evidence-row">
        <strong>{{dimensionName(entry.dimension)}}</strong><p>{{entry.comment}}</p><p class="source-note">Reviewer: {{entry.source}} · {{entry.createdAt | date:'medium'}}</p><p>How feedback was obtained: {{entry.disclosure}}</p>
        <blockquote *ngIf="entry.evidence">{{entry.evidence.quote}}</blockquote>
        <p *ngIf="entry.candidateFeedback" class="source-note">Your feedback: {{entry.candidateFeedback.usefulness}}{{entry.candidateFeedback.disputed ? ' · Disputed' : ''}} {{entry.candidateFeedback.reason || ''}}</p>
        <div class="tool-nav"><button type="button" [disabled]="busy" (click)="rateFeedback(packet.id,entry.id,'useful',undefined)">Useful</button><button type="button" [disabled]="busy" (click)="rateFeedback(packet.id,entry.id,'not-useful',undefined)">Not useful</button><button type="button" [disabled]="busy" (click)="rateFeedback(packet.id,entry.id,undefined,!entry.candidateFeedback?.disputed)">{{entry.candidateFeedback?.disputed ? 'Clear dispute' : 'Dispute feedback'}}</button></div>
        <p *ngIf="entry.reported" class="limitations">Flagged by you as inappropriate.</p>
        <button type="button" [disabled]="busy || entry.reported" (click)="act('/api/feedback/packets/'+packet.id+'/comments/'+entry.id+'/report',{reason:'Candidate flagged this comment as inappropriate.'})">Flag inappropriate feedback</button>
      </div>
    </article>
  </section>

  <section *ngIf="area === 'diagnostics'" class="tool-section">
    <h3>Service quality</h3>
    <p>Redacted counters reset on restart. No raw answers, media or provider errors are recorded. Provider version and remaining quota are unverified.</p>
    <ng-container *ngIf="operations">
      <dl class="evidence-facts">
        <div><dt>Active operations</dt><dd>{{operations.active}}</dd></div><div><dt>Failed assessments</dt><dd>{{operations.events?.failedAssessments}}</dd></div><div><dt>Plan changes</dt><dd>{{operations.events?.planChanges}}</dd></div><div><dt>Media failures</dt><dd>{{operations.events?.mediaFailures}}</dd></div>
      </dl>
      <p class="limitations">{{operations.capacity}}</p><p>{{operations.usage}}</p><p>{{operations.quality}}</p>
      <ul *ngIf="operations.alerts?.length"><li *ngFor="let alert of operations.alerts">{{dimensionName(alert)}}</li></ul>
      <p *ngIf="!operations.buckets?.length" class="source-note">No operations recorded in this process.</p>
      <section *ngFor="let bucket of operations.buckets" class="evidence-row">
        <h4>{{dimensionName(bucket.stage)}} · {{dimensionName(bucket.provider)}}</h4>
        <dl class="evidence-facts"><div><dt>Requests / succeeded / failed</dt><dd>{{bucket.requests}} / {{bucket.succeeded}} / {{bucket.failed}}</dd></div><div><dt>Timed out / cancelled / rejected</dt><dd>{{bucket.timedOut}} / {{bucket.cancelled}} / {{bucket.rejected}}</dd></div><div><dt>Longest recorded operation</dt><dd>{{bucket.maxLatencyMs}} ms</dd></div><div><dt>Reported input / output tokens</dt><dd>{{bucket.inputTokens}} / {{bucket.outputTokens}}</dd></div><div><dt>Operations with unknown or partial usage</dt><dd>{{bucket.usageUnknown}}</dd></div></dl>
      </section>
      <details class="technical-details"><summary>Advanced diagnostic data</summary><pre>{{operations | json}}</pre></details>
    </ng-container>
  </section>
</section>`,
  styles: [`
    :host{display:block;min-width:0}.expansion{margin:24px 0;padding:clamp(16px,3vw,24px);border:1.5px solid var(--border,#dce2ee);border-radius:18px;background:#fff;color:var(--ink,#131b2e);min-width:0}.expansion-header{display:flex;align-items:flex-start;justify-content:space-between;gap:16px}.expansion-header h2{margin:0;font-size:22px}.expansion-header p{margin:8px 0}.expansion>p[role=status]{font-size:14px;color:var(--secondary,#4d5870)}.expansion-header button{flex-shrink:0}details{padding:16px 0;border-bottom:1px solid var(--border,#dce2ee)}details:last-child{border-bottom:0}summary{cursor:pointer;font-weight:650;min-height:44px;display:flex;align-items:center;justify-content:space-between;gap:16px;list-style:none}summary::-webkit-details-marker{display:none}summary::after{content:'';flex:0 0 7px;width:7px;height:7px;margin-right:4px;border-right:2px solid var(--secondary,#4d5870);border-bottom:2px solid var(--secondary,#4d5870);transform:rotate(45deg)}details[open]>summary::after{transform:rotate(225deg)}.tool-nav{display:flex;flex-wrap:wrap;gap:8px;margin:20px 0;padding-bottom:16px;border-bottom:1px solid var(--border,#dce2ee)}.tool-nav button{margin:0;color:var(--secondary,#4d5870);font-size:14px}.tool-nav button[aria-current=page]{background:var(--accent-soft,#e9f0ff);border-color:var(--accent-border,#3b6ce8);color:var(--accent-ink,#1c44ae)}.tool-section>h3{margin-top:20px}.packet-tool{padding:4px 0 12px}label{display:block;margin:16px 0;font-weight:550}input,select,textarea{display:block;box-sizing:border-box;max-width:100%;width:100%;min-height:44px;margin-top:6px;padding:10px 12px;border:1.5px solid var(--border,#dce2ee);border-radius:10px;background:#fff;color:inherit;font:inherit}textarea{resize:vertical}.consent{display:flex;align-items:flex-start;gap:10px;line-height:1.5}input[type=checkbox]{display:inline;flex:0 0 auto;width:20px;min-height:20px;margin:2px 0}button{min-height:44px;padding:10px 14px;margin:4px 8px 4px 0;border:1.5px solid var(--border,#dce2ee);border-radius:11px;background:#fff;color:var(--accent-ink,#1c44ae);cursor:pointer;font:inherit;font-weight:600}button:disabled{cursor:not-allowed;opacity:.55}button:focus-visible,input:focus-visible,select:focus-visible,textarea:focus-visible,summary:focus-visible{outline:3px solid var(--accent-ink,#1c44ae);outline-offset:3px}p,li,dd{line-height:1.6}p{max-width:78ch}h3{font-size:18px}h4{font-size:16px}.saved-work{padding:20px 0;border-top:1px solid var(--border,#dce2ee);margin-top:16px}.handoff,.panel-debrief{margin-top:20px}.source-note{font-size:14px;color:var(--secondary,#4d5870)}.limitations{padding:12px 16px;border-left:3px solid var(--border,#dce2ee);background:var(--surface-soft,#eef2f8);border-radius:0 10px 10px 0}.evidence-row{margin:16px 0;padding:0 0 0 16px;border-left:3px solid var(--accent-border,#3b6ce8);overflow-wrap:anywhere}.evidence-row p{margin:8px 0}blockquote{margin:12px 0;white-space:pre-wrap;overflow-wrap:anywhere;line-height:1.6}.evidence-facts{margin:16px 0}.evidence-facts>div{display:grid;grid-template-columns:minmax(120px,1fr) minmax(0,2fr);gap:12px;padding:10px 0;border-bottom:1px solid var(--border,#dce2ee)}dt{font-weight:650;line-height:1.6}dd{margin:0;white-space:pre-wrap;overflow-wrap:anywhere}.stage-list{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px;padding:0;list-style:none;counter-reset:stage}.stage-list li{padding:12px;background:var(--surface-soft,#eef2f8);border:1px solid var(--border,#dce2ee);border-radius:12px;counter-increment:stage}.stage-list strong:before{content:counter(stage) '. '}.stage-list span{display:block;font-size:14px;color:var(--secondary,#4d5870)}.stage-list .stage-complete{background:var(--signal-mint-soft,#e3f6f0);border-color:rgb(12 111 86 / 28%)}.stage-list .stage-complete span{color:var(--signal-mint,#0c6f56);font-weight:600}pre{white-space:pre-wrap;overflow-wrap:anywhere;max-height:360px;overflow:auto;line-height:1.5}.technical-details{margin-top:16px}.artifact-content{font:inherit}ul{padding-left:24px}
    .toolkit-overview{display:grid;gap:16px}.toolkit-coach-bridge{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:14px;padding:18px;border:1.5px solid var(--accent-border,#3b6ce8);border-radius:14px;background:var(--accent-soft,#e9f0ff)}.toolkit-coach-bridge p{margin:4px 0 0;color:var(--secondary,#4d5870);font-size:15px}.toolkit-snapshot{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:12px}.toolkit-snapshot article{display:grid;gap:4px;padding:14px 16px;border:1px solid var(--border,#dce2ee);border-radius:12px;background:var(--surface-soft,#eef2f8)}.toolkit-snapshot span,.toolkit-snapshot small{font-size:14px;color:var(--secondary,#4d5870)}.toolkit-snapshot strong{font-size:26px;font-weight:700;color:var(--ink,#131b2e)}.toolkit-insight-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:14px}.toolkit-chart,.toolkit-signals,.toolkit-area-list{display:grid;gap:12px;padding:18px;border:1px solid var(--border,#dce2ee);border-radius:14px;background:var(--surface-soft,#eef2f8)}.toolkit-section-heading{display:flex;align-items:center;justify-content:space-between;gap:10px}.toolkit-section-heading span{font-size:14px;color:var(--secondary,#4d5870)}.toolkit-activity-bars{list-style:none;padding:0;margin:0;display:grid;gap:8px}.toolkit-activity-bars li{display:grid;grid-template-columns:46px minmax(0,1fr) 28px;align-items:center;gap:10px;font-size:14px}.toolkit-bar-track,.toolkit-score-track{height:8px;border-radius:999px;background:var(--border,#dce2ee);overflow:hidden}.toolkit-bar-track>span,.toolkit-score-track>span{display:block;height:100%;border-radius:inherit;background:var(--accent,#2557d6)}.toolkit-signal-row{display:grid;gap:6px;padding:10px 0;border-top:1px solid var(--border,#dce2ee)}.toolkit-signal-row:first-of-type{border-top:0;padding-top:0}.toolkit-signal-row small,.toolkit-note{font-size:14px;color:var(--secondary,#4d5870)}.toolkit-area-list>div{display:flex;justify-content:space-between;gap:10px;font-size:15px}
    .selector-block{display:grid;gap:8px;margin:16px 0}.selector-label{font-weight:650;font-size:15px;color:var(--ink,#131b2e)}.pill-choice-group{display:flex;flex-wrap:wrap;gap:8px}.pill-choice{margin:0;min-height:44px;padding:9px 14px;border:1.5px solid var(--border,#dce2ee);border-radius:11px;background:#fff;color:var(--ink,#131b2e);font-size:15px;font-weight:600}.pill-choice:hover:not(:disabled){background:var(--surface-soft,#eef2f8);border-color:#9bb0db}.pill-choice[aria-pressed=true]{background:var(--accent-soft,#e9f0ff);border-color:var(--accent-border,#3b6ce8);color:var(--accent-ink,#1c44ae)}.select-card-list{display:grid;gap:8px;max-height:240px;overflow-y:auto}.select-card-btn{margin:0;display:flex;align-items:center;justify-content:space-between;gap:12px;width:100%;min-height:48px;padding:10px 14px;text-align:left;color:var(--ink,#131b2e)}.select-card-btn:hover:not(:disabled){background:var(--surface-soft,#eef2f8)}.select-card-btn[aria-pressed=true]{background:var(--accent-soft,#e9f0ff);border-color:var(--accent-border,#3b6ce8);color:var(--accent-ink,#1c44ae)}.select-card-main{display:grid;gap:2px;min-width:0}.select-card-main strong{font-size:15px}.select-card-main small{font-size:14px;color:var(--secondary,#4d5870);font-weight:450;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.tile-check{display:grid;place-items:center;width:22px;height:22px;border-radius:50%;border:1.5px solid var(--border,#dce2ee);background:#fff;color:transparent;font-size:14px;flex-shrink:0}.select-card-btn[aria-pressed=true] .tile-check{background:var(--accent,#2557d6);border-color:var(--accent,#2557d6);color:#fff}.fatigue-scale{display:flex;flex-wrap:wrap;gap:6px}.fatigue-pill{margin:0;min-width:44px;min-height:44px;padding:8px;border-radius:10px;text-align:center;color:var(--ink,#131b2e);font-variant-numeric:tabular-nums}.fatigue-pill[aria-pressed=true]{background:var(--accent-soft,#e9f0ff);border-color:var(--accent-border,#3b6ce8);color:var(--accent-ink,#1c44ae)}
    @media(max-width:600px){.expansion-header{gap:8px}.expansion-header>div{min-width:0}.expansion-header h2{font-size:20px}.expansion-header button{margin:0;padding:8px 12px;font-size:14px}.stage-list{grid-template-columns:repeat(2,minmax(0,1fr))}.evidence-facts>div{grid-template-columns:1fr;gap:4px}.expansion{border-radius:14px}.evidence-row{padding-left:12px}}
  `]
})
export class ExpansionComponent implements OnInit, OnChanges {
  private static nextId = 0;
  private workspaceGeneration = 0;
  readonly titleId = 'expansion-title-' + ExpansionComponent.nextId++;
  @Input() token = '';
  @Input() api = '';
  @Input() sessions: any[] = [];
  @Input() area: ExpansionArea = 'learning';
  @Input() interviewId?: string;
  @Input() learningTool?: LearningTool;
  @Input() learningPlan?: any;
  @Input() stories: any[] = [];
  selectedLearningTool: LearningTool = 'communication';
  readonly fatigueLevels = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  readonly dimensionOptions = [
    { value: 'correctness', label: 'Correctness' },
    { value: 'reasoning', label: 'Reasoning' },
    { value: 'communication', label: 'Communication' },
    { value: 'tradeoffs', label: 'Tradeoffs' }
  ];
  readonly comfortOptions = [
    { value: 'unsure', label: 'Unsure' },
    { value: 'needs-practice', label: 'Needs practice' },
    { value: 'comfortable', label: 'Comfortable' }
  ];
  readonly deliveryKindOptions = [
    { value: 'organization', label: 'Answer organization' },
    { value: 'self-reported-interruption', label: 'My reported interruption' },
    { value: 'playback-request', label: 'Passage I want to revisit' }
  ];
  readonly learningTools: {id: LearningTool; label: string}[] = [
    {id: 'overview', label: 'Progress overview'},
    {id: 'communication', label: 'English communication rehearsal'},
    {id: 'reflection', label: 'After your real interview'},
    {id: 'shared', label: 'Review shared material'}
  ];
  packetTool: Record<string, 'access' | 'import'> = {};
  get activeLearningTool() { return this.learningTool ?? this.selectedLearningTool; }
  @Output() prepare = new EventEmitter<{panelId:string;stage:string;sessionId?:string}>();
  @Output() openTutor = new EventEmitter<void>();
  @Output() changed = new EventEmitter<void>();

  busy = false; message = ''; panels: PanelLoop[] = []; feedback: FeedbackState = {packets: [], reflections: []}; communication: any; operations: any;
  goalReview?:{id:string;expectedGoal:string;proposedGoal:string;reflectionUpdatedAt:string};
  reviewerCode='';reviewReference='';recipientReview:any;private recipientPath='';
  reviewDisplayName='';reviewDimension='reasoning';reviewComment='';reviewQuote='';reviewConsent=false;private commentRequestId='';private commentRequestBody='';
  grantForms:Record<string,{reviewerCode:string;hours:number;consent:boolean}>={};packetGrants:Record<string,any[]>={};
  grantForm(id:string){return this.grantForms[id]??= {reviewerCode:'',hours:24,consent:false};}
  validGrantHours(id:string){const hours=this.grantForm(id).hours;return Number.isInteger(hours)&&hours>=1&&hours<=168;}
  panelTitle = 'My panel rehearsal'; panelSession = ''; fatigue = 0; timeManagement = '';
  communicationSource = ''; correctedTranscript = ''; vocabulary = ''; clarity = 'unsure';
  deliverySelected=false;recognitionAdequate=false;deliveryKind='organization';deliveryQuote='';deliveryNote='';packetExcerpt='';
  packetSource = ''; packetTurn = ''; packetConsent = false; reviewer = ''; disclosure = ''; dimension = 'reasoning'; comment = '';
  unexpectedTopics = ''; difficultMoments = ''; goals = ''; reflectionConsent = false; editingReflection = '';

  get areaTitle() { return this.area === 'learning' ? this.learningTools.find(tool => tool.id === this.activeLearningTool)!.label : {interviews: 'Panel rehearsal', report: 'Coach or peer review', diagnostics: 'Advanced diagnostics'}[this.area]; }
  get areaDescription() { return {interviews: 'Prepare each stage, then review its source evidence and your handoff notes.', learning: 'Review your communication or turn your own interview reflection into a practice goal.', report: 'Choose exactly what goes into a local packet before you disclose any material yourself.', diagnostics: 'Inspect redacted service measurements and their limits.'}[this.area]; }
  get answeredTurns() { return this.sessions.flatMap(session => (session.turns || []).filter((turn: any) => turn.answer).map((turn: any) => ({...turn, interviewId: session.id, key: session.id + ':' + turn.id}))); }
  get selectedAnswer() { return this.answeredTurns.find(turn => turn.key === this.communicationSource); }
  get reportSessions() { return this.sessions.filter(session => !this.interviewId || session.id === this.interviewId); }
  get packetAnswers() { return (this.reportSessions.find(item => item.id === this.packetSource)?.turns || []).filter((turn: any) => turn.answer); }
  get selectedPacketAnswer() { return this.packetAnswers.find((turn: any) => turn.id === this.packetTurn); }
  get reportPackets() { return this.feedback.packets.filter(packet => !this.interviewId || (packet.kind === 'report' && packet.sourceId === this.interviewId)); }
  get validFatigue() { return Number.isInteger(this.fatigue) && this.fatigue >= 0 && this.fatigue <= 10; }
  get assessedSessionCount() { return this.sessions.filter(hasInterviewFeedback).length; }
  get completedPanelCount() { return this.panels.filter(panel => panel.status === 'completed').length; }
  get weekActivity() {
    const today = new Date();
    const days = Array.from({length: 7}, (_, index) => {
      const date = new Date(today.getFullYear(), today.getMonth(), today.getDate() - (6 - index));
      const key = this.localDateKey(date);
      return {label: date.toLocaleDateString(undefined, {weekday: 'short'}), count: this.sessions.filter(session => this.localDateKey(new Date(session.date)) === key).length};
    });
    return days;
  }
  private localDateKey(date: Date) { return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`; }
  activityWidth(count: number) { const highest = Math.max(1, ...this.weekActivity.map(day => day.count)); return count ? Math.max(8, count / highest * 100) : 0; }

  ngOnInit() { void this.refresh(); }
  ngOnChanges(changes: SimpleChanges) {
    if(changes['token']){
      const generation=++this.workspaceGeneration;
      this.busy=false;this.message='';this.panels=[];this.feedback={packets:[],reflections:[]};this.communication=undefined;this.operations=undefined;
      this.goalReview=undefined;this.reviewerCode='';this.reviewReference='';this.clearRecipientReview();this.reviewDisplayName='';this.reviewComment='';this.reviewDimension='reasoning';this.grantForms={};this.packetGrants={};this.packetTool={};
      this.communicationSource='';this.resetCommunicationDraft();this.deliveryKind='organization';this.packetSource='';this.resetPacketAnswer();this.reviewer='';this.disclosure='';this.comment='';this.newReflection();
      this.panelTitle='My panel rehearsal';this.panelSession='';this.fatigue=0;this.timeManagement='';
      if(!changes['sessions'])this.sessions=[];if(!changes['learningPlan'])this.learningPlan=undefined;if(!changes['stories'])this.stories=[];
      if(this.token)void Promise.resolve().then(()=>{if(generation===this.workspaceGeneration)return this.refresh();});
    }
    if (changes['area'] || changes['interviewId']) { this.packetSource = ''; this.resetPacketAnswer(); this.reviewer = ''; this.disclosure = ''; this.comment = ''; }
  }
  isCompletedSession(id:string){return this.sessions.some(session=>session.id===id);}
  stageName(stage: string) { return ({screen: 'Screening', behavioral: 'Behavioral', technical: 'Technical', work_sample: 'Work sample'} as Record<string, string>)[stage] || stage; }
  dimensionName(value: string) { const text = value.replace(/[_.-]+/g, ' '); return text.charAt(0).toUpperCase() + text.slice(1); }
  comfortName(value: string) { return ({unsure: 'Unsure', 'needs-practice': 'Needs practice', comfortable: 'Comfortable'} as Record<string, string>)[value] || value; }
  sourceTitle(id: string) { const session = this.sessions.find(item => item.id === id); return session ? session.title + (session.date ? ' — ' + session.date : '') : 'Source interview is not available in this view'; }
  sourceTitles(ids: string[]) { return ids.map(id => this.sourceTitle(id)).join('; '); }
  sourceQuestion(interviewId: string, turnId: string) { return this.sessions.find(item => item.id === interviewId)?.turns?.find((turn: any) => turn.id === turnId)?.question || 'Source answer is not available in this view.'; }
  resetCommunicationDraft() { this.correctedTranscript = ''; this.vocabulary = ''; this.clarity = 'unsure';this.deliverySelected=false;this.recognitionAdequate=false;this.deliveryQuote='';this.deliveryNote=''; }
  resetPacketAnswer() { this.packetTurn = ''; this.packetConsent = false;this.packetExcerpt=''; }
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
    const token=this.token,generation=this.workspaceGeneration;
    const response = await fetch(this.api + path, {method, headers: {Authorization: 'Bearer ' + this.token, ...(body === undefined ? {} : {'Content-Type': 'application/json'})}, ...(body === undefined ? {} : {body: JSON.stringify(body)})});
    const result = await response.json();
    if(token!==this.token||generation!==this.workspaceGeneration)throw new Error('Workspace changed. This response was discarded.');
    if (!response.ok) throw Object.assign(new Error(result.error || 'Request failed.'),{status:response.status});
    return result;
  }
  async refresh() {
    if (this.busy || !this.token) return;
    this.busy = true; const token = this.token,generation=this.workspaceGeneration;
    try {
      const results = await Promise.all(['/api/panels', '/api/feedback', '/api/communication', '/api/operations'].map(path => this.request(path)));
      if (this.token !== token||generation!==this.workspaceGeneration) return;
      this.panels = results[0].loops; this.feedback = results[1]; this.communication = results[2]; this.operations = results[3]; this.message = 'Saved work refreshed.';
    } catch (error) { if(generation!==this.workspaceGeneration)return false;this.message = (error as Error).message; } finally { if(generation===this.workspaceGeneration)this.busy = false; }
  }
  async act(path: string, body?: unknown, method = 'POST') {
    if (this.busy) return false;
    this.busy = true;const generation=this.workspaceGeneration;
    try { await this.request(path, body, method); this.changed.emit(); if(generation!==this.workspaceGeneration)return false;this.busy = false; await this.refresh(); return generation===this.workspaceGeneration; }
    catch (error) { if(generation!==this.workspaceGeneration)return false;this.message = (error as Error).message; return false; } finally { if(generation===this.workspaceGeneration)this.busy = false; }
  }
  async reviewProfileGoal(reflection:CandidateReflection){
    if(this.busy)return;this.busy=true;const generation=this.workspaceGeneration;this.goalReview=undefined;
    try{const profile=await this.request('/api/profile');this.goalReview={id:reflection.id,expectedGoal:profile.goal,proposedGoal:reflection.goals,reflectionUpdatedAt:reflection.updatedAt};this.message='Review the current and proposed goals before confirming.';}
    catch(error){if(generation!==this.workspaceGeneration)return;this.message=(error as Error).message;}finally{if(generation===this.workspaceGeneration)this.busy=false;}
  }
  async applyProfileGoal(){const review=this.goalReview;if(!review)return;const saved=await this.act('/api/feedback/reflections/'+encodeURIComponent(review.id)+'/apply-goal',{consent:true,expectedGoal:review.expectedGoal,reflectionUpdatedAt:review.reflectionUpdatedAt,reflectionGoal:review.proposedGoal});if(saved){this.goalReview=undefined;this.message='Profile goal replaced with your reflection wording.';}}
  async loadReviewerCode(){if(this.busy)return;this.busy=true;const generation=this.workspaceGeneration;try{this.reviewerCode=(await this.request('/api/feedback/reviewer-code')).code;this.message='Share this code with the packet owner to request access.';}catch(error){if(generation!==this.workspaceGeneration)return;this.message=(error as Error).message;}finally{if(generation===this.workspaceGeneration)this.busy=false;}}
  async loadReviewerGrants(packetId:string){if(this.busy)return;this.busy=true;const generation=this.workspaceGeneration;try{const result=await this.request('/api/feedback/packets/'+encodeURIComponent(packetId)+'/grants');this.packetGrants[packetId]=result.grants;}catch(error){if(generation!==this.workspaceGeneration)return;this.message=(error as Error).message;}finally{if(generation===this.workspaceGeneration)this.busy=false;}}
  async createReviewerGrant(packetId:string){
    const form=this.grantForm(packetId);if(this.busy||!form.consent||!this.validGrantHours(packetId)||!form.reviewerCode.trim())return;this.busy=true;const generation=this.workspaceGeneration;
    try{const grant=await this.request('/api/feedback/packets/'+encodeURIComponent(packetId)+'/grants',{consent:true,reviewerCode:form.reviewerCode.trim(),expiresInHours:form.hours},'POST');this.packetGrants[packetId]=[...(this.packetGrants[packetId]||[]).filter(item=>item.id!==grant.id),grant];form.consent=false;this.message='Reviewer access granted. The reference contains identifiers only; the recipient must sign in.';}
    catch(error){if(generation!==this.workspaceGeneration)return;this.message=(error as Error).message;}finally{if(generation===this.workspaceGeneration)this.busy=false;}
  }
  async revokeReviewerGrant(packetId:string,grantId:string){if(this.busy)return;this.busy=true;const generation=this.workspaceGeneration;try{await this.request('/api/feedback/packets/'+encodeURIComponent(packetId)+'/grants/'+encodeURIComponent(grantId),undefined,'DELETE');this.packetGrants[packetId]=(this.packetGrants[packetId]||[]).map(item=>item.id===grantId?{...item,revokedAt:new Date().toISOString()}:item);this.message='Reviewer access revoked.';}catch(error){if(generation!==this.workspaceGeneration)return;this.message=(error as Error).message;}finally{if(generation===this.workspaceGeneration)this.busy=false;}}
  clearRecipientReview(){this.recipientReview=undefined;this.recipientPath='';this.reviewConsent=false;this.reviewQuote='';this.commentRequestId='';this.commentRequestBody='';}
  private decodedReviewPath(){
    const reference=this.reviewReference.trim();if(!/^[A-Za-z0-9_-]{1,2000}$/.test(reference))throw new Error('Enter a valid review reference.');
    let value:any;try{value=JSON.parse(atob(reference.replace(/-/g,'+').replace(/_/g,'/')));}catch{throw new Error('The review reference could not be read.');}
    if(value?.v!==1||Object.keys(value).sort().join(',')!=='grant,issuer,packet,v'||!['issuer','packet','grant'].every(key=>typeof value[key]==='string'&&/^[A-Za-z0-9_-]{1,100}$/.test(value[key])))throw new Error('The review reference is invalid.');
    return '/api/feedback/review/'+[value.issuer,value.packet,value.grant].map(encodeURIComponent).join('/');
  }
  async loadRecipientReview(){if(this.busy)return;this.busy=true;const generation=this.workspaceGeneration;this.recipientReview=undefined;const reference=this.reviewReference;try{const path=this.decodedReviewPath();const result=await this.request(path);if(reference!==this.reviewReference)return;this.recipientPath=path;this.recipientReview=result;this.reviewConsent=false;this.message='Selected material loaded for authenticated review.';}catch(error){if(generation!==this.workspaceGeneration)return;this.message=(error as Error).message;}finally{if(generation===this.workspaceGeneration)this.busy=false;}}
  async submitReviewerComment(){
    if(this.busy||!this.recipientReview||!this.recipientPath||!this.reviewConsent||!this.reviewDisplayName.trim()||!this.reviewComment.trim())return;
    this.busy=true;const generation=this.workspaceGeneration;const path=this.recipientPath,reference=this.reviewReference;
    const body={consent:true,dimension:this.reviewDimension,comment:this.reviewComment.trim(),displayName:this.reviewDisplayName.trim(),...(this.reviewQuote.trim()?{evidence:{quote:this.reviewQuote.trim()}}:{})};
    const fingerprint=JSON.stringify([path,body]);if(fingerprint!==this.commentRequestBody){this.commentRequestBody=fingerprint;this.commentRequestId=crypto.randomUUID();}
    try{await this.request(path+'/comments',{...body,requestId:this.commentRequestId},'POST');if(reference!==this.reviewReference)return;this.reviewComment='';this.reviewConsent=false;this.commentRequestId='';this.commentRequestBody='';const updated=await this.request(path);if(reference!==this.reviewReference)return;this.recipientReview=updated;this.message='Attributed rubric comment saved.';}
    catch(error){if(generation!==this.workspaceGeneration)return;if([401,403,404].includes((error as Error & {status?:number}).status??0))this.clearRecipientReview();this.message=(error as Error).message;}finally{if(generation===this.workspaceGeneration)this.busy=false;}
  }
  saveCommunication() { const source = this.selectedAnswer; if(this.deliverySelected&&(!this.recognitionAdequate||!this.deliveryQuote.trim()||!this.correctedTranscript.includes(this.deliveryQuote.trim())||!this.deliveryNote.trim())){this.message='Review recognition and provide an exact transcript quote and actionable note.';return;} if (source && this.correctedTranscript.trim()) void this.act('/api/communication', {consent: true, interviewId: source.interviewId, turnId: source.id, language: 'en', correctedTranscript: this.correctedTranscript, vocabulary: this.vocabulary, clarity: this.clarity,...(this.deliverySelected?{deliveryReview:{recognitionQuality:'adequate',cues:[{kind:this.deliveryKind,quote:this.deliveryQuote.trim(),note:this.deliveryNote.trim()}]}}:{})}); }
  rateFeedback(packetId:string,commentId:string,usefulness:string|undefined,disputed:boolean|undefined){const prior=this.feedback.packets.find(packet=>packet.id===packetId)?.comments.find(comment=>comment.id===commentId)?.candidateFeedback;void this.act('/api/feedback/packets/'+packetId+'/comments/'+commentId+'/feedback',{usefulness:usefulness??prior?.usefulness??'unsure',disputed:disputed??prior?.disputed??false,...(prior?.reason?{reason:prior.reason}:{})},'PUT');}
  async savePacket() {
    if (!this.packetConsent || !this.selectedPacketAnswer) return;
    const saved = await this.act('/api/feedback/packets', {consent: true, kind: 'report', sourceId: this.packetSource, turnIds: [this.packetTurn],...(this.packetExcerpt.trim()?{excerpts:[{turnId:this.packetTurn,quote:this.packetExcerpt.trim()}]}:{})});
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
