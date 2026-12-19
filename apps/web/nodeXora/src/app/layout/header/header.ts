import { DatePipe } from '@angular/common';
import { MonitorStream } from '../../core/realtime/monitor-stream';
import { Component, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ServerState } from '../../core/api/server-state';
@Component({
  selector: 'app-header',
  imports: [RouterLink, DatePipe],
  templateUrl: './header.html',
  styleUrl: './header.scss',
})
export class Header {
  protected readonly server = inject(ServerState);
  readonly stream = inject(MonitorStream);
  protected readonly health = this.server.health;
}
