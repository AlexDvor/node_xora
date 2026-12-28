import { DatePipe, TitleCasePipe } from '@angular/common';
import { Component, computed, inject, signal } from '@angular/core';
import { toObservable, toSignal } from '@angular/core/rxjs-interop';
import { catchError, map, merge, of, startWith, switchMap, timer } from 'rxjs';
import { list, nullable, oneOf, shape, text, timestamp } from '../../../../core/api/decoders';
import { HttpApi } from '../../../../core/api/http-api';

const rule = shape({
  to: text,
  from: text,
  action: oneOf('ALLOW', 'DENY', 'REJECT', 'LIMIT'),
  direction: oneOf('IN', 'OUT', 'FWD'),
});
const report = shape({
  state: oneOf('active', 'disabled', 'unavailable', 'denied', 'stale'),
  source: oneOf('ufw'),
  collectedAt: nullable(timestamp),
  defaults: nullable(shape({ incoming: text, outgoing: text, routed: text })),
  rules: list(rule),
});

@Component({
  selector: 'app-firewall-policy',
  imports: [DatePipe, TitleCasePipe],
  templateUrl: './firewall-policy.html',
  styleUrl: './firewall-policy.scss',
})
export class FirewallPolicy {
  private readonly api = inject(HttpApi);
  private readonly revision = signal(0);
  readonly directions = [
    { key: 'IN', label: 'Inbound' },
    { key: 'OUT', label: 'Outbound' },
    { key: 'FWD', label: 'Routed' },
  ] as const;
  readonly direction = signal<(typeof this.directions)[number]['key']>('IN');
  readonly query = signal('');
  readonly snapshot = toSignal(
    merge(toObservable(this.revision), timer(60_000, 60_000)).pipe(
      switchMap(() =>
        this.api.get('/firewall/status', report).pipe(
          map((data) => ({ data, loading: false })),
          catchError(() => of({ data: null, loading: false })),
        ),
      ),
      startWith({ data: null, loading: true }),
    ),
    { requireSync: true },
  );
  readonly rules = computed(() => {
    const query = this.query().trim().toLowerCase();
    return (this.snapshot().data?.rules ?? [])
      .filter((rule) => rule.direction === this.direction())
      .map((rule, index) => ({ ...rule, order: index + 1 }))
      .filter((rule) => `${rule.to} ${rule.from}`.toLowerCase().includes(query));
  });

  refresh() {
    this.revision.update((value) => value + 1);
  }
}
