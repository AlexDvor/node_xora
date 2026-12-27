import { DatePipe } from '@angular/common';
import {
  Component,
  ChangeDetectorRef,
  ElementRef,
  computed,
  inject,
  linkedSignal,
  signal,
  viewChild,
  viewChildren,
} from '@angular/core';
import { RouterLink, Router } from '@angular/router';
import { MonitorStream } from '../../core/realtime/monitor-stream';
import { ServerState } from '../../core/api/server-state';
import { pages } from '../navigation';
import { SystemInfo } from './system-info';
import { SystemInfoLauncher } from '../system-info-launcher';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Preferences } from '../../core/settings/preferences';

@Component({
  selector: 'app-header',
  imports: [RouterLink, DatePipe, SystemInfo],
  templateUrl: './header.html',
  styleUrl: './header.scss',
  host: { '(document:keydown)': 'shortcut($event)' },
})
export class Header {
  constructor() {
    inject(SystemInfoLauncher)
      .requested.pipe(takeUntilDestroyed())
      .subscribe(() => this.openInfo());
  }
  protected readonly server = inject(ServerState);
  protected readonly preferences = inject(Preferences);
  protected readonly collapsed = linkedSignal(() => this.preferences.options().collapseSidebar);
  protected readonly stream = inject(MonitorStream);
  private readonly router = inject(Router);
  private readonly changes = inject(ChangeDetectorRef);
  protected readonly query = signal('');
  protected readonly results = computed(() =>
    pages.filter((page) => page.name.toLowerCase().includes(this.query().trim().toLowerCase())),
  );
  protected readonly showingInfo = signal(false);
  private readonly info = viewChild.required<ElementRef<HTMLDialogElement>>('info');

  openInfo() {
    this.showingInfo.set(true);
    this.info().nativeElement.showModal();
  }
  private readonly search = viewChild.required<ElementRef<HTMLDialogElement>>('search');
  private readonly input = viewChild.required<ElementRef<HTMLInputElement>>('field');
  private readonly matches = viewChildren<ElementRef<HTMLAnchorElement>>('match');

  protected shortcut(event: KeyboardEvent) {
    if (!(event.ctrlKey || event.metaKey) || event.altKey || event.code !== 'KeyK') return;
    event.preventDefault();
    // Keep an active review or an unfinished search intact.
    if (this.search().nativeElement.ownerDocument.querySelector('dialog[open]')) return;
    this.openSearch();
  }

  protected openSearch() {
    this.search().nativeElement.showModal();
    this.clearSearch();
  }

  protected clearSearch() {
    this.query.set('');
    const field = this.input().nativeElement;
    field.value = '';
    field.focus();
  }

  protected navigate(event: KeyboardEvent) {
    if (event.isComposing) return;
    if (event.key === 'Enter' && event.target === this.input().nativeElement) {
      event.preventDefault();
      if (this.results().length) {
        this.search().nativeElement.close();
        void this.router.navigateByUrl(this.results()[0].path);
      }
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      // Flush pending filtering before moving focus. An immediate Enter must use the new link.
      if (event.target === this.input().nativeElement) this.changes.detectChanges();
      const links = this.matches();
      if (!links.length || !this.search().nativeElement.open) return;
      const current = links.findIndex((link) => link.nativeElement === event.target);
      const next =
        event.key === 'ArrowDown' ? current + 1 : current <= 0 ? links.length - 1 : current - 1;
      links[next % links.length].nativeElement.focus();
    }
  }
}
