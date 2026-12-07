import { CommonModule } from '@angular/common';
import { Component, Input } from '@angular/core';
import { reportVisualData, type ReportVisualSession } from '../../shared/report-visuals';

@Component({
  selector: 'app-round-report-visuals',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './round-report-visuals.component.html',
  styleUrl: './round-report-visuals.component.css',
})
export class RoundReportVisualsComponent {
  @Input({ required: true }) session!: ReportVisualSession;
  get data() { return reportVisualData(this.session); }
}
