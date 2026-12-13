import { CommonModule } from '@angular/common';
import { Component, EventEmitter, Input, Output } from '@angular/core';
import { reportVisualData, type ReportRetryComparison, type ReportVisualSession } from '../../shared/report-visuals';

@Component({
  selector: 'app-round-report-visuals',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './round-report-visuals.component.html',
  styleUrl: './round-report-visuals.component.css',
})
export class RoundReportVisualsComponent {
  data?: ReturnType<typeof reportVisualData>;
  @Input({ required: true }) set session(value: ReportVisualSession) {
    this.data = reportVisualData(value);
  }
  @Input() selectedTurnId?: string;
  @Input() retryComparison?: ReportRetryComparison;
  @Output() answerSelected = new EventEmitter<string>();
}
