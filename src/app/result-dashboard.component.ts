import { CommonModule } from '@angular/common';
import { Component, EventEmitter, Input, Output } from '@angular/core';
import { reportVisualData, type ReportVisualSession } from '../../shared/report-visuals';

@Component({
  selector: 'app-result-dashboard',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './result-dashboard.component.html',
  styleUrl: './result-dashboard.component.css',
})
export class ResultDashboardComponent {
  data?: ReturnType<typeof reportVisualData>;
  @Input({ required: true }) set session(value: ReportVisualSession) {
    this.data = reportVisualData(value);
  }
  @Input() selectedTurnId?: string;
  @Output() answerSelected = new EventEmitter<string>();
}
