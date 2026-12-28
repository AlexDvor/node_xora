import { HttpParams, HttpErrorResponse } from '@angular/common/http';
import { DatePipe } from '@angular/common';
import {
  Component,
  computed,
  effect,
  ElementRef,
  inject,
  linkedSignal,
  signal,
  viewChild,
} from '@angular/core';
import { toObservable, toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { catchError, map, of, startWith, switchMap } from 'rxjs';
import {
  count,
  flag,
  list,
  nullable,
  oneOf,
  shape,
  text,
  timestamp,
} from '../../core/api/decoders';
import { HttpApi } from '../../core/api/http-api';
import { Preferences } from '../../core/settings/preferences';
import { bytes } from '../../shared/format';

const entry = shape({
  name: text,
  kind: oneOf('folder', 'file'),
  size: nullable(count),
  modifiedAt: timestamp,
  preview: flag,
});
const listing = shape({ path: text, entries: list(entry), truncated: flag });
const preview = shape({
  path: text,
  name: text,
  size: count,
  modifiedAt: timestamp,
  content: text,
});
const loading = { data: null, error: '', loading: true };
function requestError(error: unknown) {
  if (error instanceof HttpErrorResponse) {
    if (error.status === 403) return 'This entry cannot be accessed from the workspace.';
    if (error.status === 404)
      return 'This entry is unavailable. It may have moved or been removed.';
    if (error.status === 409) return 'The file changed while opening it. Refresh and try again.';
    if (error.status === 413 || error.status === 415)
      return 'This file cannot be previewed as small UTF-8 text.';
  }
  return 'The workspace is temporarily unavailable.';
}

@Component({
  selector: 'app-files',
  imports: [DatePipe, RouterLink],
  templateUrl: './files.html',
  styleUrl: './files.scss',
})
export class Files {
  private readonly api = inject(HttpApi);
  private readonly params = toSignal(inject(ActivatedRoute).queryParamMap);
  readonly preferences = inject(Preferences);
  readonly path = computed(() => this.params()?.get('path') ?? '');
  readonly file = computed(() => this.params()?.get('file') ?? '');
  readonly crumbs = computed(() => {
    const parts = this.path().split('/').filter(Boolean);
    return parts.map((name, index) => ({ name, path: parts.slice(0, index + 1).join('/') }));
  });
  readonly parent = computed(() => this.crumbs().at(-2)?.path ?? '');
  private readonly revision = signal(0);
  readonly search = linkedSignal({ source: this.path, computation: () => '' });
  readonly grid = signal(false);
  readonly descending = signal(false);
  private readonly previewHeading = viewChild<ElementRef<HTMLHeadingElement>>('previewHeading');

  constructor() {
    effect(() => {
      if (!this.file()) return;
      this.previewHeading()?.nativeElement.focus({
        preventScroll: !window.matchMedia('(max-width: 900px)').matches,
      });
    });
  }

  private readonly folderResponse = toSignal(
    toObservable(computed(() => ({ path: this.path(), refresh: this.revision() }))).pipe(
      switchMap(({ path }) =>
        this.api.get('/files', listing, new HttpParams().set('path', path)).pipe(
          map((data) => {
            if (data.path !== path) throw new Error('Folder identity changed');
            return { path, data, error: '', loading: false };
          }),
          catchError((error: unknown) =>
            of({ path, data: null, error: requestError(error), loading: false }),
          ),
          startWith({ path, ...loading }),
        ),
      ),
    ),
  );
  readonly listing = computed(() => {
    const response = this.folderResponse();
    return response?.path === this.path() ? response : loading;
  });
  readonly entries = computed(() => {
    const items = this.listing().data?.entries ?? [];
    const query = this.search().trim().toLowerCase();
    const matches = items.filter((item) => item.name.toLowerCase().includes(query));
    if (!this.descending()) return matches;
    return [
      ...matches.filter((item) => item.kind === 'folder').reverse(),
      ...matches.filter((item) => item.kind === 'file').reverse(),
    ];
  });
  readonly selected = computed(() =>
    this.listing().data?.entries.find((item) => item.kind === 'file' && item.name === this.file()),
  );
  private readonly previewPath = computed(() => {
    const selection = this.selected();
    return selection?.preview ? this.child(selection.name) : null;
  });
  private readonly fileResponse = toSignal(
    toObservable(computed(() => ({ path: this.previewPath(), refresh: this.revision() }))).pipe(
      switchMap(({ path }) => {
        if (!path) return of(null);
        return this.api.get('/files/preview', preview, new HttpParams().set('path', path)).pipe(
          map((data) => {
            if (data.path !== path) throw new Error('File identity changed');
            return { path, data, error: '', loading: false };
          }),
          catchError((error: unknown) =>
            of({ path, data: null, error: requestError(error), loading: false }),
          ),
          startWith({ path, ...loading }),
        );
      }),
    ),
  );
  readonly reading = computed(() => {
    const response = this.fileResponse();
    const path = this.previewPath();
    return path ? (response?.path === path ? response : loading) : null;
  });

  size(value: number | null) {
    return bytes(value, this.preferences.options().decimalStorage);
  }
  refresh() {
    this.revision.update((value) => value + 1);
  }
  child(name: string) {
    return this.path() ? this.path() + '/' + name : name;
  }
}
