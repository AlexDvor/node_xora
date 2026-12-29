import { NgTemplateOutlet } from '@angular/common';
import { HttpParams } from '@angular/common/http';
import { Component, effect, HostListener, inject, input, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { HttpApi } from '../../core/api/http-api';
import { flag, list, oneOf, shape, text } from '../../core/api/decoders';

const folderListing = shape({
  entries: list(
    shape({
      name: text,
      kind: oneOf('folder', 'file'),
      blocked: (value): value is boolean | undefined => value === undefined || flag(value),
    }),
  ),
});
type State = { status: 'loading' | 'ready' | 'error'; children: string[] };

@Component({
  selector: 'app-folder-tree',
  imports: [NgTemplateOutlet, RouterLink],
  template: `
    <details class="folder-tree" [open]="desktop()" (toggle)="toggleRoot($event)">
      <summary>
        <svg class="icon" aria-hidden="true"><use href="ui/icons.svg#folder" /></svg>
        Folders
      </summary>
      <ng-container *ngTemplateOutlet="branches; context: { $implicit: '' }" />
    </details>
    <ng-template #branches let-parent>
      @if (states()[parent]; as state) {
        @switch (state.status) {
          @case ('loading') {
            <p role="status">Loading folders…</p>
          }
          @case ('error') {
            <button type="button" (click)="expand(parent)">Retry</button>
          }
          @case ('ready') {
            <ul>
              @for (child of state.children; track child) {
                <li>
                  @let folder = parent ? parent + '/' + child : child;
                  <div class="row">
                    <button
                      type="button"
                      [attr.aria-label]="'Toggle ' + child"
                      [attr.aria-expanded]="opened().includes(folder)"
                      (click)="toggle(folder)"
                    >
                      {{ opened().includes(folder) ? '▾' : '›' }}
                    </button>
                    <a
                      class="row"
                      routerLink="/files"
                      [queryParams]="{
                        path: folder,
                        location: location() === 'workspace' ? null : location(),
                      }"
                      [attr.aria-current]="folder === path() ? 'page' : null"
                    >
                      <svg class="icon amber" aria-hidden="true">
                        <use href="ui/icons.svg#folder" />
                      </svg>
                      <span>{{ child }}</span>
                    </a>
                  </div>
                  @if (opened().includes(folder)) {
                    <ng-container *ngTemplateOutlet="branches; context: { $implicit: folder }" />
                  }
                </li>
              } @empty {
                @if (parent) {
                  <li>No subfolders.</li>
                }
              }
            </ul>
          }
        }
      }
    </ng-template>
  `,
  styles: `
    summary {
      cursor: pointer;
      padding-block: 0.9rem;
      font-weight: 650;
      font-size: 1.05rem;
      white-space: nowrap;
    }
    summary .icon {
      margin-inline: 0.35rem;
      color: var(--color-accent);
    }
    .folder-tree {
      min-width: 0;
    }
    ul {
      list-style: none;
      padding-inline-start: 0.9rem;
      margin-block: 0.2rem;
    }
    .folder-tree > ul {
      padding-inline-start: 0;
    }
    a {
      overflow-wrap: anywhere;
      min-width: 0;
    }
    a .icon {
      flex: none;
    }
    .row {
      gap: 0.4rem;
    }
    [aria-current] {
      color: var(--color-accent);
      font-weight: 700;
      border-radius: var(--radius-control);
      background: color-mix(in srgb, var(--color-accent) 15%, transparent);
      padding: 0.3rem 0.45rem;
    }
    button {
      flex: none;
      min-width: 27px;
      min-height: 32px;
      padding: 0.2rem;
      border-color: transparent;
      background: transparent;
    }
  `,
})
export class FolderTree {
  private readonly api = inject(HttpApi);
  readonly path = input.required<string>();
  readonly location = input.required<string>();
  readonly revision = input.required<number>();
  readonly opened = signal<string[]>([]);
  readonly states = signal<Record<string, State>>({});
  readonly desktop = signal(typeof window !== 'undefined' && window.innerWidth > 720);
  private readonly rootOpen = signal(false);

  @HostListener('window:resize')
  onResize() {
    this.desktop.set(window.innerWidth > 720);
  }

  constructor() {
    effect(() => {
      this.location();
      this.opened.set([]);
    });
    effect(() => {
      this.revision();
      this.location();
      const path = untracked(this.path);
      this.states.set({});
      untracked(() => {
        if (this.rootOpen()) {
          void this.expand('');
          for (const folder of this.opened()) void this.expand(folder);
          this.reveal(path);
        }
      });
    });
    effect(() => {
      const path = this.path();
      if (this.rootOpen()) untracked(() => this.reveal(path));
    });
  }

  toggleRoot(event: Event) {
    this.rootOpen.set((event.target as HTMLDetailsElement).open);
    if (this.rootOpen() && !this.states()['']) void this.expand('');
  }

  private reveal(path: string) {
    const parts = path.split('/').filter(Boolean);
    for (let index = 1; index < parts.length; index++) {
      const folder = parts.slice(0, index).join('/');
      if (!this.opened().includes(folder)) this.opened.update((current) => [...current, folder]);
      if (!this.states()[folder]) void this.expand(folder);
    }
  }

  toggle(folder: string) {
    if (this.opened().includes(folder))
      this.opened.update((current) => current.filter((value) => value !== folder));
    else {
      this.opened.update((current) => [...current, folder]);
      if (!this.states()[folder]) void this.expand(folder);
    }
  }

  async expand(folder: string) {
    const loading: State = { status: 'loading', children: [] };
    this.states.update((current) => ({ ...current, [folder]: loading }));
    let result: State;
    try {
      let params = new HttpParams().set('path', folder);
      if (this.location() !== 'workspace') params = params.set('location', this.location());
      const { entries } = await firstValueFrom(this.api.get('/files', folderListing, params));
      result = {
        status: 'ready',
        children: entries
          .filter((item) => item.kind === 'folder' && !item.blocked)
          .map((item) => item.name),
      };
    } catch {
      result = { status: 'error', children: [] };
    }
    this.states.update((current) =>
      current[folder] === loading ? { ...current, [folder]: result } : current,
    );
  }
}
