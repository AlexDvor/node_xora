import { Component, input } from '@angular/core';
export interface RouteBranch {
  device: string | null;
  gateway: string | null;
  weight: number | null;
  family: string;
  table: string;
}

@Component({
  selector: 'app-route-path',
  template: `
    @for (h of branches(); track $index) {
      <div class="path" [class.extended]="destination()">
        <div class="node">
          <svg class="icon" aria-hidden="true"><use href="ui/icons.svg#server" /></svg
          ><small>Server</small><b>{{ hostname() }}</b>
        </div>
        <span aria-hidden="true">→</span>
        <div class="node">
          <svg class="icon" aria-hidden="true"><use href="ui/icons.svg#network" /></svg
          ><small>Interface</small><b>{{ h.device ?? 'Unknown' }}</b>
        </div>
        <span aria-hidden="true">→</span>
        <div class="node">
          <svg class="icon" aria-hidden="true"><use href="ui/icons.svg#router" /></svg
          ><small>Gateway</small><b>{{ h.gateway ?? 'On-link' }}</b>
        </div>
        @if (destination()) {
          <span aria-hidden="true">→</span>
          <div class="node">
            <svg class="icon" aria-hidden="true"><use href="ui/icons.svg#git-branch" /></svg
            ><small>Destination</small><b>{{ destination() }}</b>
          </div>
        }
      </div>
      <small class="caption"
        >{{ h.family }} · Table {{ h.table }}
        @if (h.weight !== null) {
          · Weight {{ h.weight }}
        }
      </small>
    }
  `,
  styleUrl: './route-path.scss',
})
export class RoutePath {
  readonly hostname = input.required<string>();
  readonly branches = input.required<RouteBranch[]>();
  readonly destination = input<string>();
}
