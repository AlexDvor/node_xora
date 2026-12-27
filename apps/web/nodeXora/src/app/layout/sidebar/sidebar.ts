import { ServerState } from '../../core/api/server-state';
import { Component, inject, output } from '@angular/core';
import { DatePipe } from '@angular/common';
import { RouterLink, RouterLinkActive } from '@angular/router';
import { navigation } from '../navigation';
import { bytes, uptime, quality } from '../../shared/format';

@Component({
  selector: 'app-sidebar',
  imports: [RouterLink, RouterLinkActive, DatePipe],
  templateUrl: './sidebar.html',
  styleUrl: './sidebar.scss',
})
export class Sidebar {
  readonly showInfo = output<void>();
  protected readonly server = inject(ServerState);
  protected readonly navigation = navigation;
  protected readonly bytes = bytes;
  protected readonly uptime = uptime;
  protected readonly quality = quality;
}
