import {
  afterRenderEffect,
  Component,
  computed,
  effect,
  ElementRef,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { DatePipe } from '@angular/common';
import { LogSummary } from '../../components/log-summary/log-summary';
import { ToggleSwitch } from '../../../../shared/ui/toggle-switch/toggle-switch';
import { JournalState, levels } from '../../journal-state';
import { LogEntry, journalLimit } from '../../../../core/api/logs-api';

@Component({
  selector: 'app-logs',
  imports: [DatePipe, LogSummary, ToggleSwitch],
  providers: [JournalState],
  templateUrl: './logs.html',
  styleUrl: './logs.scss',
})
export class Logs {
  readonly journal = inject(JournalState);
  readonly levels = levels;
  readonly limit = journalLimit;
  readonly auto = signal(true);
  readonly expanded = signal(false);
  readonly feedback = signal('');
  // Keep the inspected entry stable even after the rolling window evicts it.
  readonly selected = signal<LogEntry | null>(null);
  readonly cursor = computed(() => this.selected()?.cursor);
  readonly outside = computed(
    () => !!this.selected() && !this.journal.visible().some((e) => e.cursor === this.cursor()),
  );
  readonly latest = computed(() => this.journal.rows().at(-1)?.timestamp);
  private readonly list = viewChild<ElementRef<HTMLElement>>('list');
  constructor() {
    effect(() => {
      if (this.journal.error() && !this.journal.rows().length) this.clearSelection();
    });
    afterRenderEffect(() => {
      this.journal.visible();
      if (this.auto() && !this.journal.explorer()) this.jump();
    });
  }
  jump() {
    const list = this.list()?.nativeElement;
    if (list) list.scrollTop = list.scrollHeight;
  }
  onScroll(el: HTMLElement) {
    if (el.scrollTop + el.clientHeight < el.scrollHeight - 4) this.auto.set(false);
  }
  select(entry: LogEntry) {
    this.selected.set(entry);
    this.feedback.set('');
  }
  clearSelection() {
    this.selected.set(null);
    this.feedback.set('');
    this.expanded.set(false);
  }
  mode(explorer: boolean) {
    if (this.journal.explorer() === explorer) return;
    this.clearSelection();
    this.journal.switchMode(explorer);
  }
  filter(value: string) {
    this.journal.level.set(value);
    if (this.journal.explorer()) {
      this.clearSelection();
      this.journal.run();
    }
  }
  async copy(entry: LogEntry) {
    try {
      await navigator.clipboard.writeText(entry.message);
      if (this.selected() === entry) this.feedback.set('Copied');
    } catch {
      if (this.selected() === entry) this.feedback.set('Select the text to copy it manually.');
    }
  }
}
