import { unitIcon } from '../../../../shared/unit-icon';
import { Component, computed, signal, linkedSignal, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { ResourceHeader } from '../../../../shared/ui/resource-header/resource-header';
import { resourceState } from '../../../../core/api/resource-state';
import { Unit } from '../../../../core/api/current';
import { isRunning, validUnit } from '../../../../core/api/activity-api';
import { UnitDetail } from '../../components/unit-detail/unit-detail';
import { TestService } from '../../components/test-service/test-service';
import { environment } from '../../../../../environments/environment';

function key(unit: Unit) {
  return unit.scope + ':' + unit.name;
}
const filters = {
  Total: (_: Unit) => true,
  Running: isRunning,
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
  readonly table = signal(false);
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
  readonly restartDemo = computed(
    () => this.localMock && this.currentParams().get('demo') === 'restart',
  );
  private readonly target = this.params.get('unit') ?? '';
  private readonly targetScope = this.params.get('scope');
  readonly query = signal(validUnit(this.target) ? this.target : '');
  readonly scope = signal(
    this.targetScope === 'system' || this.targetScope === 'user' ? this.targetScope : 'all',
  );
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
    return (['Total', 'Running', 'Failed', 'Inactive'] as Filter[]).map((label) => ({
      label,
      count: units.reduce((count, unit) => count + Number(filters[label](unit)), 0),
    }));
  });
  readonly rows = computed(() => this.matching().filter(filters[this.filter()]));
  readonly displayed = computed(() => {
    const rows = this.rows(),
      chosen = this.opened();
    if (this.table()) return rows;
    const visible = rows.slice(0, this.limit());
    if (chosen && !visible.some((row) => key(row) === key(chosen))) visible.push(chosen);
    return visible;
  });
  readonly unavailable = computed(
    () =>
      validUnit(this.target) &&
      this.query() === this.target &&
      this.scope() === this.targetScope &&
      !this.units().some((u) => u.scope === this.targetScope && u.name === this.target),
  );
  inspectFailed(unit: Unit) {
    this.reset();
    this.opened.set(unit);
  }
  // Pin the chosen unit until it disappears, the stream changes or the user closes it.
  readonly opened = linkedSignal<{ rows: Unit[]; stream?: string }, Unit | null>({
    source: () => ({ rows: this.rows(), stream: this.state.sample()?.streamId }),
    computation: ({ rows, stream }, previous) => {
      if (stream && !previous?.source.stream && validUnit(this.target)) {
        return rows.find((u) => u.name === this.target && u.scope === this.targetScope) ?? null;
      }
      const unit = previous?.value;
      return unit && previous?.source.stream === stream && rows.some((u) => key(u) === key(unit))
        ? unit
        : null;
    },
  });
  reset() {
    this.limit.set(6);
    this.query.set('');
    this.filter.set('Total');
    this.scope.set('all');
  }
}
