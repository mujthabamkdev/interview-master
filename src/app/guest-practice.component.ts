import { CommonModule } from '@angular/common';
import { ChangeDetectionStrategy, Component, ElementRef, EventEmitter, Output, ViewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { GUEST_ANSWER_LIMIT, GUEST_EXPERIENCE_LEVELS, GUEST_QUESTIONS, guestCoverage, guestAnswerExport, validGuestAnswer, validGuestDetails, type GuestDetails } from '../../shared/guest-practice';

@Component({
  selector: 'app-guest-practice',
  standalone: true,
  imports: [CommonModule, FormsModule],
  changeDetection: ChangeDetectionStrategy.Eager,
  templateUrl: './guest-practice.component.html',
  styleUrls: ['./guest-practice.component.css', './button-theme.css'],
})
export class GuestPracticeComponent {
  @Output() exit = new EventEmitter<void>();
  @ViewChild('stepHeading') stepHeading?: ElementRef<HTMLElement>;
  readonly questions = GUEST_QUESTIONS;
  readonly experienceLevels = GUEST_EXPERIENCE_LEVELS;
  readonly experienceIcons: Record<string, string> = {
    'Student / new graduate': 'M12 3 2 8l10 5 10-5-10-5Zm-6 7.5V16c0 1.7 2.7 3 6 3s6-1.3 6-3v-5.5',
    'Early career (0–2 years)': 'M12 20v-8m0 0c-3 0-5-2-5-5 3 0 5 2 5 5Zm0 0c3 0 5-2 5-5-3 0-5 2-5 5Z',
    'Experienced (3–7 years)': 'M12 2 3 7l9 5 9-5-9-5ZM3 12l9 5 9-5M3 17l9 5 9-5',
    'Senior (8+ years)': 'm12 2 2.9 6 6.6.9-4.8 4.6 1.2 6.5L12 17l-5.9 3 1.2-6.5L2.5 8.9 9.1 8 12 2Z',
  };
  readonly answerLimit = GUEST_ANSWER_LIMIT;
  details: GuestDetails = { name: '', role: '', experience: '' };
  selfReviewChecks = [false, false, false];
  stage: 'details' | 'interview' | 'review' = 'details';
  questionIndex = 0;
  answers: string[] = [];
  draft = '';
  error = '';
  pendingAction: 'exit' | 'restart' | null = null;
  exportStatus = '';
  copying = false;
  showExport = false;
  private downloadUrl: string | null = null;
  private copyVersion = 0;
  get exportText() { return guestAnswerExport(this.answers, this.draft, this.stage === 'interview' ? this.questionIndex : -1); }
  get hasWork() { return !!(this.details.name || this.details.role || this.details.experience || this.draft || this.answers.some(answer => answer.length)); }
  get question() { return this.questions[this.questionIndex]; }
  get coverage() { return guestCoverage(this.answers); }
  get canAnswer() { return validGuestAnswer(this.draft); }

  start(): void {
    if (!validGuestDetails(this.details)) {
      this.error = 'Enter a name, a target role of 2–100 characters and your experience level.';
      return;
    }
    this.details = { ...this.details, name: this.details.name.trim(), role: this.details.role.trim() };
    this.stage = 'interview';
    this.error = '';
    this.focusHeading();
  }
  submitAnswer(): void {
    if (this.stage !== 'interview' || !this.canAnswer) {
      this.error = `Write an answer of 1–${this.answerLimit} characters before continuing.`;
      return;
    }
    this.answers[this.questionIndex] = this.draft;
    this.draft = '';
    this.error = '';
    if (this.questionIndex === this.questions.length - 1) this.stage = 'review';
    else this.questionIndex++;
    this.focusHeading();
  }
  restart(): void { this.requestAction('restart'); }
  leave(): void { this.requestAction('exit'); }
  private requestAction(action: 'exit' | 'restart'): void {
    if (this.hasWork) { this.pendingAction = action; this.focusHeading(); }
    else this.finishAction(action);
  }
  cancelAction(): void { this.pendingAction = null; this.focusHeading(); }
  confirmClear(): void {
    if (this.pendingAction) this.finishAction(this.pendingAction);
  }
  private finishAction(action: 'exit' | 'restart'): void {
    this.clear();
    if (action === 'exit') this.exit.emit();
    else this.focusHeading();
  }
  async copyAnswers(): Promise<void> {
    if (this.copying) return;
    const version = ++this.copyVersion;
    this.copying = true;
    this.showExport = true;
    this.exportStatus = '';
    try {
      await navigator.clipboard.writeText(this.exportText);
      if (version === this.copyVersion) this.exportStatus = 'Answers copied. Your work remains here until you confirm clearing it.';
    } catch {
      if (version === this.copyVersion) this.exportStatus = 'Clipboard unavailable. Select the text below to copy manually, or download a text file. Your work is still here.';
    } finally {
      if (version === this.copyVersion) this.copying = false;
    }
  }
  downloadAnswers(): void {
    this.showExport = true;
    this.revokeDownload();
    const anchor = document.createElement('a');
    try {
      this.downloadUrl = URL.createObjectURL(new Blob([this.exportText], { type: 'text/plain;charset=utf-8' }));
      anchor.href = this.downloadUrl;
      anchor.download = 'guest-practice-answers.txt';
      document.body.append(anchor);
      anchor.click();
      this.exportStatus = 'Text file download requested. Check your downloads before clearing your work.';
    } catch {
      this.exportStatus = 'Download unavailable. Select the text below to copy manually. Your work is still here.';
      this.revokeDownload();
    } finally { anchor.remove(); }
  }
  private revokeDownload(): void {
    if (this.downloadUrl) URL.revokeObjectURL(this.downloadUrl);
    this.downloadUrl = null;
  }
  ngOnDestroy(): void { this.clear(); }
  private clear(): void {
    this.copyVersion++;
    this.copying = false;
    this.revokeDownload();
    this.pendingAction = null;
    this.showExport = false;
    this.exportStatus = '';
    this.details = { name: '', role: '', experience: '' };
    this.answers = [];
    this.draft = '';
    this.questionIndex = 0;
    this.stage = 'details';
    this.error = '';
    this.selfReviewChecks = [false, false, false];
  }
  private focusHeading(): void {
    setTimeout(() => this.stepHeading?.nativeElement.focus(), 0);
  }
}
