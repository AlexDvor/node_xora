import { Component, computed, signal, linkedSignal } from '@angular/core';
import { ResourceHeader } from '../../../../shared/ui/resource-header/resource-header';
import { resourceState } from '../../../../core/api/resource-state';
import { Unit } from '../../../../core/api/current';
import { isRunning, validUnit } from '../../../../core/api/activity-api';
import { UnitDetail } from '../../components/unit-detail/unit-detail';

function key(unit: Unit) {
  return unit.scope + ':' + unit.name;
}
const filters = {
  All: (_: Unit) => true,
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
  imports: [ResourceHeader, UnitDetail],
  templateUrl: './services.html',
  styleUrl: './services.scss',
})
export class Services {
  readonly state = resourceState('services');
  readonly key = key;
  readonly valid = validUnit;
  readonly running = isRunning;
  readonly query = signal('');
  readonly scope = signal('all');
  readonly filter = signal<Filter>('All');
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
  readonly cards = computed(() => {
    const units = this.matching();
    return (Object.keys(filters) as Filter[])
      .map((label) => ({
        label,
        count: units.reduce((count, unit) => count + Number(filters[label](unit)), 0),
      }))
      .filter((card) => card.label !== 'Other' || card.count > 0 || this.filter() === 'Other');
  });
  readonly rows = computed(() => this.matching().filter(filters[this.filter()]));
  // Pin the chosen unit until it disappears, the stream changes or the user closes it.
  readonly opened = linkedSignal<{ rows: Unit[]; stream?: string }, Unit | null>({
    source: () => ({ rows: this.rows(), stream: this.state.sample()?.streamId }),
    computation: ({ rows, stream }, previous) => {
      const unit = previous?.value;
      return unit && previous?.source.stream === stream && rows.some((u) => key(u) === key(unit))
        ? unit
        : null;
    },
  });
  reset() {
    this.query.set('');
    this.filter.set('All');
    this.scope.set('all');
  }
}
