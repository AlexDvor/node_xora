import { DestroyRef, Injectable, inject, afterRenderEffect, ElementRef } from '@angular/core';
import { NavigationEnd, NavigationStart, Router } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';

export interface RouteContext {
  routeKey?: string;
  device?: string;
  family?: string;
  table?: string;
  via?: string;
  search?: string;
  protocol?: string;
  minutes?: number;
}

// Keep destinations and searches out of URLs and persistent browser storage.
@Injectable({ providedIn: 'root' })
class RouteVisits {
  private readonly visits = new Map<number, RouteContext>();
  private restored?: number;
  constructor() {
    inject(Router)
      .events.pipe(takeUntilDestroyed())
      .subscribe((event) => {
        if (event instanceof NavigationStart) this.restored = event.restoredState?.navigationId;
      });
  }
  read() {
    return this.restored === undefined ? undefined : this.visits.get(this.restored);
  }
  save(id: number, context: RouteContext) {
    this.visits.set(id, context);
    if (this.visits.size > 24) this.visits.delete(this.visits.keys().next().value!);
  }
}

export function routeVisit(
  snapshot: () => RouteContext,
  list: () => ElementRef<HTMLElement> | undefined,
  selected: () => unknown,
) {
  const router = inject(Router);
  const visits = inject(RouteVisits);
  const nav = router.currentNavigation();
  const restored = nav?.trigger === 'popstate' ? visits.read() : undefined;
  if (nav) {
    // Switching Network views changes the history entry without recreating the page.
    let entry = nav.id;
    router.events.pipe(takeUntilDestroyed()).subscribe((event) => {
      if (event instanceof NavigationEnd) entry = event.id;
    });
    inject(DestroyRef).onDestroy(() => visits.save(entry, snapshot()));
  }
  const context = restored ?? (nav?.extras.info as RouteContext | undefined);
  let pending = !!context?.routeKey;
  afterRenderEffect(() => {
    if (!pending || !selected()) return;
    const container = list()?.nativeElement;
    const control = container?.querySelector<HTMLElement>('[aria-pressed=true]');
    if (!container || !control) return;
    pending = false;
    container.scrollTop = control.offsetTop - (container.querySelector('thead')?.offsetHeight ?? 0);
    if (restored) control.focus();
  });
  return context;
}
