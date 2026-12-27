import { Component, inject, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { RouterLink } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { LogsApi, LogPage } from '../../../../core/api/logs-api';
import { readFailure } from '../../../../core/api/http-api';

@Component({
  selector: 'app-service-journal',
  imports: [RouterLink, DatePipe],
  template: `
    <div class="row panel-title">
      <h3>Recent Service Logs</h3>
      <a class="end purple" routerLink="/logs">View Logs →</a>
    </div>
    @if (page(); as data) {
      <small>{{ data.scope }}</small>
      @if (data.hasMore) {
        <p>Newer entries available in Logs.</p>
      }
      @if (data.gaps) {
        <p class="amber">{{ data.gaps }}</p>
      }
      @for (entry of data.entries.slice(-3); track entry.cursor) {
        <div class="list-item">
          <small>{{ entry.timestamp | date: 'medium' }}</small>
          <div>{{ entry.message }}</div>
          <a class="purple" routerLink="/logs" [info]="{ journalEntry: entry }"
            >View surrounding events →</a
          >
        </div>
      } @empty {
        <p>No recent entries.</p>
      }
    } @else if (error()) {
      <p role="alert" class="amber">{{ error() }}</p>
    } @else {
      <p role="status">Loading journal…</p>
    }
  `,
  styles: `
    :host {
      display: block;
      margin-top: 1em;
    }
    .row {
      flex-wrap: wrap;
    }
    .list-item div {
      max-height: 6em;
      overflow: auto;
      white-space: pre-wrap;
    }
  `,
})
export class ServiceJournal {
  readonly page = signal<LogPage | null>(null);
  readonly error = signal('');
  constructor() {
    inject(LogsApi)
      .read({}, 3)
      .pipe(takeUntilDestroyed())
      .subscribe({
        next: (page) => this.page.set(page),
        error: (error: unknown) => this.error.set(readFailure(error)),
      });
  }
}
