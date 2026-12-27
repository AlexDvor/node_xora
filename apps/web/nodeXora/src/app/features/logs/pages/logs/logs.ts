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
import { RouterLink } from '@angular/router';
import { LogEntry, journalLimit } from '../../../../core/api/logs-api';

export function journalActivity(entries: LogEntry[]) {
  if (!entries.length) return null;
  const times = entries.map((e) => Date.parse(e.timestamp));
  const start = Math.min(...times),
    end = Math.max(...times);
  const bins = Array.from({ length: 24 }, () => ({ errors: 0, warnings: 0 }));
  let errors = 0,
    warnings = 0;
  entries.forEach((entry, index) => {
    const bin = bins[Math.floor(((times[index] - start) * bins.length) / (end - start + 1))];
    if (entry.priority === 4) {
      bin.warnings++;
      warnings++;
    }
    if (entry.priority !== null && entry.priority <= 3) {
      bin.errors++;
      errors++;
    }
  });
  const peak = Math.max(1, ...bins.map((bin) => bin.errors + bin.warnings));
  return { start, end, bins, peak, errors, warnings };
}
@Component({
  selector: 'app-logs',
  imports: [RouterLink, DatePipe, LogSummary, ToggleSwitch],
  providers: [JournalState],
  templateUrl: './logs.html',
  styleUrl: './logs.scss',
})
export class Logs {
  readonly journal = inject(JournalState);
  readonly levels = levels;
  readonly limit = journalLimit;
  readonly auto = this.journal.following;
  readonly timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  readonly activity = computed(() => journalActivity(this.journal.visible()));
  readonly origin = signal<{ entry: LogEntry; restore: () => void } | null>(null);
  around(entry: LogEntry) {
    this.origin.set({ entry, restore: this.journal.saveView() });
    this.journal.around(entry.timestamp);
  }
  returnToEntry() {
    const row = this.origin();
    if (row) {
      row.restore();
      this.select(row.entry);
    }
    this.origin.set(null);
  }
  readonly expanded = signal(false);
  readonly feedback = signal('');
  // Keep the inspected entry stable even after the rolling window evicts it.
  readonly selected = signal<LogEntry | null>(this.journal.initialEntry);
  readonly cursor = computed(() => this.selected()?.cursor);
  readonly outside = computed(
    () => !!this.selected() && !this.journal.visible().some((e) => e.cursor === this.cursor()),
  );
  readonly latest = computed(() => this.journal.rows().at(-1)?.timestamp);
  private readonly list = viewChild<ElementRef<HTMLElement>>('list');
  constructor() {
    effect(() => {
      if (this.auto()) this.journal.pending.set(0);
    });
    effect(() => {
      if (this.journal.error() && !this.journal.rows().length) {
        this.clearSelection();
        if (this.journal.denied()) this.origin.set(null);
      }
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
    this.origin.set(null);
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
