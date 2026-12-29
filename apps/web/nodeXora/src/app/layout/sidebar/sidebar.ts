import { ServerState } from '../../core/api/server-state';
import { Component, computed, ElementRef, inject, output, viewChild } from '@angular/core';
import { DatePipe } from '@angular/common';
import { RouterLink, RouterLinkActive } from '@angular/router';
import { navigation } from '../navigation';
import { bytes, uptime, quality } from '../../shared/format';
import { environment } from '../../../environments/environment';
import { AccessSession } from '../../core/access/access-session';

@Component({
  selector: 'app-sidebar',
  imports: [RouterLink, RouterLinkActive, DatePipe],
  templateUrl: './sidebar.html',
  styleUrl: './sidebar.scss',
  host: {
    '[class.protected-nav]': 'protectedAccess',
    '(window:resize)': 'revealActiveOnResize()',
  },
})
export class Sidebar {
  readonly showInfo = output<void>();
  protected readonly server = inject(ServerState);
  private readonly access = inject(AccessSession);
  protected readonly navigation = computed(() =>
    navigation.map((group) => ({
      ...group,
      pages: group.pages.filter((page) => this.access.canOpen(page.path)),
    })),
  );
  protected readonly protectedAccess = environment.protectedAccess;
  protected readonly bytes = bytes;
  protected readonly uptime = uptime;
  protected readonly quality = quality;
  private readonly menu = viewChild<ElementRef<HTMLElement>>('menu');

  protected revealActiveOnResize() {
    if (!this.protectedAccess) return;
    const active = this.menu()?.nativeElement.querySelector<HTMLAnchorElement>('a.active');
    if (active) this.revealActiveLink(true, active);
  }

  protected revealActiveLink(active: boolean, link: HTMLAnchorElement) {
    if (active && this.protectedAccess && window.matchMedia('(max-width: 720px)').matches) {
      link.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }
}
