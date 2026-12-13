import { CommonModule } from '@angular/common';
import { ChangeDetectionStrategy, Component, ElementRef, EventEmitter, Output, ViewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { GUEST_ANSWER_LIMIT, GUEST_EXPERIENCE_LEVELS, GUEST_QUESTIONS, guestCoverage, validGuestAnswer, validGuestDetails, type GuestDetails } from '../../shared/guest-practice';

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
    this.answers[this.questionIndex] = this.draft.trim();
    this.draft = '';
    this.error = '';
    if (this.questionIndex === this.questions.length - 1) this.stage = 'review';
    else this.questionIndex++;
    this.focusHeading();
  }
  restart(): void {
    this.clear();
    this.focusHeading();
  }
  leave(): void {
    this.clear();
    this.exit.emit();
  }
  private clear(): void {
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
