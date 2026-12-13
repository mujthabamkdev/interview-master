import { CommonModule } from '@angular/common';
import { ChangeDetectionStrategy, Component, Input, TemplateRef } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ModernSelectDirective } from './ui-controls';
import type { AppComponent } from './app.component';

@Component({
  selector: 'app-connections',
  standalone: true,
  imports: [CommonModule, FormsModule, ModernSelectDirective],
  changeDetection: ChangeDetectionStrategy.Eager,
  templateUrl: './connections.component.html',
  styleUrls: ['./connections.component.css', './button-theme.css'],
})
export class ConnectionsComponent {
  @Input({ required: true }) setup!: AppComponent;
  @Input({ required: true }) providerButtons!: TemplateRef<unknown>;

  async copyCommand(command: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(command);
      this.setup.notify('Command copied. Paste it into Terminal.');
    } catch {
      this.setup.notify('Select the command and copy it manually.');
    }
  }
}
