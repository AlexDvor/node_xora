import { DatePipe } from '@angular/common';
import { Component, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ServerState } from '../../core/api/server-state';
import { endpoints, dashboardTopic, isCurrent } from '../../core/api/current';
import { HttpApi, readFailure } from '../../core/api/http-api';
import { MonitorStream } from '../../core/realtime/monitor-stream';
import { bytes, uptime, quality } from '../../shared/format';

@Component({
  selector: 'app-system-info',
  imports: [DatePipe],
  templateUrl: './system-info.html',
  styleUrl: './system-info.scss',
})
export class SystemInfo {
  protected readonly server = inject(ServerState);
  protected readonly stream = inject(MonitorStream);
  protected readonly message = signal('');
  protected readonly bytes = bytes;
  protected readonly uptime = uptime;
  protected readonly quality = quality;
  constructor() {
    if (this.server.monitoring()) return;
    this.message.set('Reading metrics…');
    inject(HttpApi)
      .get(endpoints[dashboardTopic], isCurrent)
      .pipe(takeUntilDestroyed())
      .subscribe({
        next: (current) => {
          this.server.remember(current);
          this.message.set('');
        },
        error: (error: unknown) => this.message.set(readFailure(error)),
      });
  }
}
