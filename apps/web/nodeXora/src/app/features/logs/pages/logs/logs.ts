import {
  afterRenderEffect,
  Component,
  computed,
  ElementRef,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { DatePipe } from '@angular/common';
import { RouterLink } from '@angular/router';
import { JournalState, levels } from '../../journal-state';
import { LogEntry, journalLimit } from '../../../../core/api/logs-api';

@Component({
  selector: 'app-logs',
  imports: [DatePipe, RouterLink],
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
  readonly cursor = signal('');
  readonly selected = computed(() => this.journal.rows().find((e) => e.cursor === this.cursor()));
  readonly latest = computed(() => this.journal.rows().at(-1)?.timestamp);
  readonly errors = computed(() =>
    this.journal
      .rows()
      .filter((e) => e.priority !== null && e.priority <= 3)
      .slice(-4)
      .reverse(),
  );
  readonly counts = computed(() => {
    const counts = Array<number>(9).fill(0);
    for (const entry of this.journal.rows()) counts[entry.priority ?? 8]++;
    return counts;
  });
  private readonly list = viewChild<ElementRef<HTMLElement>>('list');
  constructor() {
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
    this.cursor.set(entry.cursor);
    this.feedback.set('');
  }
  mode(explorer: boolean) {
    if (this.journal.explorer() === explorer) return;
    this.cursor.set('');
    this.expanded.set(false);
    this.journal.switchMode(explorer);
  }
  filter(value: string) {
    this.journal.level.set(value);
    if (this.journal.explorer()) {
      this.cursor.set('');
      this.journal.run();
    }
  }
  async copy(entry: LogEntry) {
    try {
      await navigator.clipboard.writeText(entry.message);
      this.feedback.set('Copied');
    } catch {
      this.feedback.set('Select the text to copy it manually.');
    }
  }
}
