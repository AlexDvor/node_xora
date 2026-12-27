import { Component, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { RouteContext } from './route-navigation';

@Component({
  selector: 'app-network-tabs',
  imports: [RouterLink],
  template: ` <div class="tabs row" role="group" aria-label="Network views">
    @for (tab of tabs; track tab.id) {
      <button
        [attr.aria-pressed]="active() === tab.id"
        [routerLink]="tab.id === 'routing' ? '/routes' : '/network'"
        [queryParams]="
          tab.id === 'routing'
            ? { family: context().family }
            : { view: tab.id === 'overview' ? null : tab.id }
        "
        [info]="context()"
      >
        {{ tab.label }}
      </button>
    }
  </div>`,
  styles: `
    :host {
      display: block;
      min-width: 0;
    }
    .tabs {
      width: fit-content;
      max-width: 100%;
      flex-wrap: wrap;
    }
    @media (max-width: 620px) {
      .tabs {
        display: grid;
        width: 100%;
        grid-template-columns: repeat(2, minmax(0, 1fr));
      }
      button {
        min-height: 38px;
        padding: 0.4em;
      }
      .tabs button:last-child {
        grid-column: 1/-1;
      }
    }
  `,
})
export class NetworkTabs {
  readonly active = input.required<string>();
  readonly context = input.required<RouteContext>();
  readonly tabs = ['Overview', 'Interfaces', 'Ports', 'Connections', 'Routing'].map((label) => ({
    label,
    id: label.toLowerCase(),
  }));
}
