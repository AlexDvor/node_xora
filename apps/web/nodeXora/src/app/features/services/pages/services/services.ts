import { unitIcon } from '../../../../shared/unit-icon';
import { Component, computed, signal, linkedSignal, inject } from '@angular/core';
import { fromEvent, map } from 'rxjs';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { ResourceHeader } from '../../../../shared/ui/resource-header/resource-header';
import { resourceState } from '../../../../core/api/resource-state';
import { Unit } from '../../../../core/api/current';
import { isRunning, validUnit } from '../../../../core/api/activity-api';
import { UnitDetail } from '../../components/unit-detail/unit-detail';
import { TestService } from '../../components/test-service/test-service';
import { environment } from '../../../../../environments/environment';
import { AccessSession } from '../../../../core/access/access-session';

function key(unit: Unit) {
  return unit.scope + ':' + unit.name;
}
const filters = {
  Total: (_: Unit) => true,
  Active: (unit: Unit) => unit.activeState === 'active',
  Running: isRunning,
  Exited: (unit: Unit) => unit.activeState === 'active' && unit.subState === 'exited',
  'Active, not running': (unit: Unit) => unit.activeState === 'active' && !isRunning(unit),
  Failed: (unit: Unit) => unit.activeState === 'failed',
  Inactive: (unit: Unit) => unit.activeState === 'inactive',
  Other: (unit: Unit) =>
    unit.activeState !== 'inactive' &&
    unit.activeState !== 'active' &&
    unit.activeState !== 'failed',
};
type Filter = keyof typeof filters;
@Component({
  selector: 'app-services',
  imports: [ResourceHeader, UnitDetail, RouterLink, TestService],
  templateUrl: './services.html',
  styleUrl: './services.scss',
})
export class Services {
  readonly table = signal(true);
  readonly states = Object.keys(filters) as Filter[];
  private readonly router = inject(Router);
  private readonly compact = window.matchMedia('(max-width: 1150px)');
  readonly pageSize = toSignal(
    fromEvent<MediaQueryListEvent>(this.compact, 'change').pipe(map((e) => (e.matches ? 5 : 10))),
    { initialValue: this.compact.matches ? 5 : 10 },
  );
  readonly limit = signal(6);
  readonly state = resourceState('services');
  readonly key = key;
  readonly icon = unitIcon;
  readonly valid = validUnit;
  readonly running = isRunning;
  private readonly route = inject(ActivatedRoute);
  private readonly params = this.route.snapshot.queryParamMap;
  private readonly currentParams = toSignal(this.route.queryParamMap, {
    initialValue: this.params,
  });
  readonly localMock = environment.localRestartDemo;
  private readonly access = inject(AccessSession);
  protectedControl() {
    return environment.protectedAccess && this.access.allows('service-control');
  }
  readonly restartDemo = computed(
    () => this.localMock && this.currentParams().get('demo') === 'restart',
  );
  readonly target = computed(() => {
    const name = this.currentParams().get('unit') ?? '';
    const scope = this.currentParams().get('scope');
    return validUnit(name) && (scope === 'system' || scope === 'user') ? scope + ':' + name : null;
  });
  readonly query = signal('');
  readonly scope = signal('all');
  readonly filter = signal<Filter>('Total');
  readonly units = computed(() => this.state.sample()?.data?.units ?? []);
  readonly matching = computed(() => {
    const q = this.query().trim().toLowerCase(),
      scope = this.scope();
    return this.units().filter(
      (u) =>
        (scope === 'all' || u.scope === scope) &&
        (!q || u.name.toLowerCase().includes(q) || u.description.toLowerCase().includes(q)),
    );
  });
  readonly failed = computed(() => this.units().filter(filters.Failed));
  readonly cards = computed(() => {
    const units = this.matching();
    const count = (state: Filter) => units.filter(filters[state]).length;
    const running = count('Running'),
      exited = count('Exited'),
      active = count('Active');
    const other = active - running - exited;
    const transition = count('Other');
    return [
      {
        filter: 'Total',
        label: 'Loaded services',
        count: units.length,
        icon: 'layers',
        hint: transition ? transition + ' other states' : 'All matching units',
      },
      {
        filter: 'Active',
        label: 'Active',
        count: active,
        icon: 'activity',
        hint:
          running + ' running · ' + exited + ' exited' + (other ? ' · ' + other + ' other' : ''),
      },
      {
        filter: 'Inactive',
        label: 'Inactive',
        count: count('Inactive'),
        icon: 'square',
        hint: 'Stopped or not started',
      },
      {
        filter: 'Failed',
        label: 'Failed',
        count: count('Failed'),
        icon: 'triangle-alert',
        hint: 'Reported failures',
      },
    ] as const;
  });
  readonly rows = computed(() => this.matching().filter(filters[this.filter()]));
  readonly chosenIndex = computed(() =>
    this.rows().findIndex((unit) => key(unit) === this.target()),
  );
  private readonly paging = computed(() => ({
    target: this.target(),
    query: this.query(),
    scope: this.scope(),
    filter: this.filter(),
    size: this.pageSize(),
    length: this.rows().length,
    index: this.chosenIndex(),
  }));
  readonly page = linkedSignal<ReturnType<typeof this.paging>, number>({
    source: this.paging,
    computation: (next, previous) => {
      const last = previous?.source;
      if (
        next.index >= 0 &&
        (last?.target !== next.target ||
          last.size !== next.size ||
          last.index !== next.index ||
          last.query !== next.query ||
          last.scope !== next.scope ||
          last.filter !== next.filter)
      )
        return Math.floor(next.index / next.size);
      if (
        !last ||
        last.query !== next.query ||
        last.scope !== next.scope ||
        last.filter !== next.filter
      )
        return 0;
      return Math.min(
        Math.floor(((previous?.value ?? 0) * last.size) / next.size),
        Math.max(0, Math.ceil(next.length / next.size) - 1),
      );
    },
  });
  readonly start = computed(() => (this.table() ? this.page() * this.pageSize() : 0));
  readonly displayed = computed(() => {
    const rows = this.rows();
    if (this.table()) return rows.slice(this.start(), this.start() + this.pageSize());
    const visible = rows.slice(0, this.limit());
    const index = this.chosenIndex();
    if (index >= this.limit()) visible.push(rows[index]);
    return visible;
  });
  readonly invalidTarget = computed(() => this.currentParams().has('unit') && !this.target());
  readonly unavailable = computed(
    () => !!this.target() && !this.units().some((u) => key(u) === this.target()),
  );
  // Keep the detail request stable across snapshots, including reordered lists.
  readonly opened = computed(() => this.rows()[this.chosenIndex()] ?? null, {
    equal: (a, b) =>
      a === b ||
      (!!a &&
        !!b &&
        key(a) === key(b) &&
        a.activeState === b.activeState &&
        a.subState === b.subState &&
        a.description === b.description &&
        a.loadState === b.loadState),
  });
  select(unit: Unit | null) {
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams: { unit: unit?.name ?? null, scope: unit?.scope ?? null },
      queryParamsHandling: 'merge',
    });
  }
  inspectFailed(unit: Unit) {
    this.reset();
    this.select(unit);
  }
  close(explorer: HTMLElement, search: HTMLInputElement) {
    (explorer.querySelector<HTMLButtonElement>('article.chosen button') ?? search).focus();
    this.select(null);
  }
  reset() {
    this.limit.set(6);
    this.query.set('');
    this.filter.set('Total');
    this.scope.set('all');
  }
}
