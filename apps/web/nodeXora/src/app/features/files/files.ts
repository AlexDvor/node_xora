import { HttpParams, HttpErrorResponse } from '@angular/common/http';
import { DatePipe, NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectorRef,
  Component,
  computed,
  effect,
  ElementRef,
  HostListener,
  inject,
  linkedSignal,
  signal,
  viewChild,
} from '@angular/core';
import { toObservable, toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { catchError, firstValueFrom, map, of, startWith, switchMap } from 'rxjs';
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
import { AccessSession } from '../../core/access/access-session';
import { Preferences } from '../../core/settings/preferences';
import { bytes } from '../../shared/format';
import { FolderTree } from './folder-tree';
import { FileMediaPreview, isFileMedia, type FileMedia } from './file-media-preview';
import { FilePdfEditor, type PdfTarget } from './file-pdf-editor';
import {
  FileOperations,
  operationMessage,
  type Action,
  type Change,
  type Limits,
  type Operation,
  type TrashEntry,
} from './file-operations';

const entry = shape({
  name: text,
  kind: oneOf('folder', 'file'),
  size: nullable(count),
  modifiedAt: timestamp,
  preview: flag,
  version: text,
  owner: (value): value is string | undefined => value === undefined || text(value),
  groupId: (value): value is number | undefined => value === undefined || count(value),
  mode: (value): value is number | undefined => value === undefined || count(value),
  blocked: (value): value is boolean | undefined => value === undefined || flag(value),
  media: (value): value is FileMedia | undefined => value === undefined || isFileMedia(value),
  canChangeMode: (value): value is boolean | undefined => value === undefined || flag(value),
});
const listing = shape({ path: text, entries: list(entry), truncated: flag, next: nullable(text) });
const locations = shape({
  devices: nullable(
    list(
      shape({
        device: text,
        type: text,
        size: nullable(count),
        filesystem: nullable(text),
        mountPath: nullable(text),
        target: nullable(text),
      }),
    ),
  ),
});
const preview = shape({
  path: text,
  name: text,
  size: count,
  modifiedAt: timestamp,
  content: text,
  version: text,
  editable: (value): value is boolean | undefined => value === undefined || flag(value),
});
const loading = { data: null, error: '', loading: true };
function requestError(error: unknown) {
  if (error instanceof HttpErrorResponse) {
    if (error.status === 403) return 'This entry cannot be accessed from this location.';
    if (error.status === 404)
      return 'This entry is unavailable. It may have moved or been removed.';
    if (error.status === 409) return 'The entry changed. Refresh and try again.';
    if (error.status === 413 || error.status === 415)
      return 'This file cannot be previewed as small UTF-8 text.';
  }
  return 'This location is temporarily unavailable.';
}

type Choice = { name: string; version: string };
type Folder = { path: string; location: string };

function sameFolder(first: Folder | undefined, second: Folder) {
  return first?.path === second.path && first.location === second.location;
}

type Transfer = {
  id: string;
  name: string;
  path: string;
  direction: 'Upload' | 'Download';
  size: number | null;
  status: string;
};
type Dialog = {
  title: string;
  action: Action | 'upload' | 'permissions' | 'ownership';
  items: Choice[];
  folder: string;
  trashId?: string;
  deleteReview?: { path: string; entries: number; size: number; manifest: string };
  permission?: {
    location: 'home' | 'workspace' | 'system';
    previous: number;
    owner: string;
    group: number | null;
  };
};

@Component({
  selector: 'app-files',
  imports: [DatePipe, NgTemplateOutlet, RouterLink, FolderTree, FileMediaPreview, FilePdfEditor],
  templateUrl: './files.html',
  styleUrls: [
    './file-explorer.scss',
    './files.scss',
    './file-details.scss',
    './file-locations.scss',
  ],
})
export class Files {
  private readonly api = inject(HttpApi);
  readonly access = inject(AccessSession);
  private readonly router = inject(Router);
  private readonly changeDetector = inject(ChangeDetectorRef);
  private readonly params = toSignal(inject(ActivatedRoute).queryParamMap);
  readonly preferences = inject(Preferences);
  readonly operations = inject(FileOperations);
  readonly path = computed(() => this.params()?.get('path') ?? '');
  readonly location = computed(() => this.params()?.get('location') ?? 'workspace');
  readonly writable = computed(
    () => this.location() === 'workspace' && this.access.allows('file-writes'),
  );
  readonly newMode = signal(0);
  readonly permissionGroups = [
    { name: 'Owner', shift: 6 },
    { name: 'Group', shift: 3 },
    { name: 'Others', shift: 0 },
  ];
  readonly permissionBits = [
    { name: 'Read', value: 4 },
    { name: 'Write', value: 2 },
    { name: 'Execute', value: 1 },
  ];
  readonly folder = computed(() => ({ path: this.path(), location: this.location() }));
  readonly file = computed(() => this.params()?.get('file') ?? '');
  readonly view = computed(() => this.params()?.get('view') ?? 'explorer');
  readonly history = signal({ paths: [{ path: '', location: 'workspace' }], index: 0 });
  readonly crumbs = computed(() => {
    const parts = this.path().split('/').filter(Boolean);
    return parts.map((name, index) => ({ name, path: parts.slice(0, index + 1).join('/') }));
  });
  readonly parent = computed(() => this.crumbs().at(-2)?.path ?? '');
  readonly revision = signal(0);
  readonly deviceInventory = toSignal(
    toObservable(this.revision).pipe(
      switchMap(() =>
        this.api.get('/files/locations', locations).pipe(
          map(({ devices }) => devices),
          catchError(() => of(null)),
        ),
      ),
    ),
  );
  readonly locationLabel = computed(() => {
    const location = this.location();
    if (location === 'workspace') return 'Workspace';
    if (location === 'home') return 'Home';
    if (location === 'system') return 'Debian /';
    return this.deviceInventory()?.find((disk) => disk.target === location)?.mountPath ?? 'Disk';
  });
  readonly pages = linkedSignal({
    source: this.folder,
    computation: () => [null] as (string | null)[],
  });
  private readonly cursor = computed(() => this.pages().at(-1) ?? null);
  readonly search = linkedSignal({ source: this.folder, computation: () => '' });
  readonly grid = signal(false);
  readonly descending = signal(false);
  readonly checked = linkedSignal({ source: this.folder, computation: () => [] as string[] });
  readonly clipboard = signal<{ action: 'copy' | 'move'; source: string; items: Choice[] } | null>(
    null,
  );
  readonly editor = signal<(Folder & { content: string; version: string }) | null>(null);
  readonly systemEditor = computed(
    () =>
      this.location() === 'system' &&
      (this.access.owner() ||
        this.access.allows('website-write') ||
        this.access.allows('file-writes')),
  );
  readonly rootUnlocking = signal(false);
  readonly rootAccessError = signal('');
  readonly rootAccessUntil = signal('');
  readonly rootActions = computed(
    () => this.location() === 'system' && this.access.owner() && !!this.rootAccessUntil(),
  );
  readonly newUid = signal('');
  readonly newGid = signal('');
  private readonly rootDialog =
    viewChild.required<ElementRef<HTMLDialogElement>>('rootAccessDialog');
  readonly activeEditor = computed(() => {
    const editor = this.editor();
    return editor?.location === this.location() && (this.writable() || this.systemEditor())
      ? editor
      : null;
  });
  readonly pdfEditor = signal<PdfTarget | null>(null);
  readonly pdfDirty = signal(false);
  readonly pdfSaving = signal(false);
  readonly draft = signal('');
  readonly undoDraft = signal<string[]>([]);
  readonly redoDraft = signal<string[]>([]);
  readonly editingMode = signal<'editor' | 'diff'>('editor');
  readonly findOpen = signal(false);
  readonly find = signal('');
  readonly replacement = signal('');
  readonly transfers = signal<Transfer[]>([]);
  readonly transferSearch = signal('');
  readonly transferSelected = signal<string | null>(null);
  readonly dirty = computed(() => !!this.editor() && this.editor()?.content !== this.draft());
  readonly firstDifference = computed(() => {
    if (!this.dirty()) return null;
    const original = this.editor()?.content.split('\n') ?? [];
    const draft = this.draft().split('\n');
    let line = 0;
    while (line < original.length && line < draft.length && original[line] === draft[line]) line++;
    return { previous: original[line], updated: draft[line] };
  });
  readonly dialog = signal<Dialog | null>(null);
  readonly destination = signal('');
  readonly uploads = signal<{ file: File; name: string; selected: boolean }[]>([]);
  readonly limits = signal<Limits | null>(null);
  readonly limitsSaving = signal(false);
  readonly running = signal(false);
  readonly cancelling = signal(false);
  private uploadController?: AbortController;
  readonly error = signal('');
  readonly notifications = signal<{ name: string; message: string; failed: boolean }[]>([]);
  readonly visibleNotifications = computed(() =>
    this.view() === 'transfers'
      ? this.notifications().filter((item) => item.failed)
      : this.notifications(),
  );
  readonly draftBytes = computed(() => new TextEncoder().encode(this.draft()).length);
  private readonly modal = viewChild.required<ElementRef<HTMLDialogElement>>('operationDialog');
  private readonly previewHeading = viewChild<ElementRef<HTMLHeadingElement>>('previewHeading');

  constructor() {
    effect((cleanup) => {
      const expiresAt = this.rootAccessUntil();
      if (!expiresAt) return;
      const timer = window.setTimeout(
        () => {
          this.rootAccessUntil.set('');
          this.refresh();
        },
        Math.max(0, Date.parse(expiresAt) - Date.now()),
      );
      cleanup(() => window.clearTimeout(timer));
    });
    effect(() => {
      const folder = this.folder();
      this.history.update((current) => {
        if (sameFolder(current.paths[current.index], folder)) return current;
        if (sameFolder(current.paths[current.index - 1], folder))
          return { ...current, index: current.index - 1 };
        if (sameFolder(current.paths[current.index + 1], folder))
          return { ...current, index: current.index + 1 };
        const paths = [...current.paths.slice(0, current.index + 1), folder].slice(-50);
        return { paths, index: paths.length - 1 };
      });
    });
    effect(() => {
      if (this.view() === 'settings') void this.loadLimits();
    });
    effect(() => {
      if (!this.file()) return;
      this.previewHeading()?.nativeElement.focus({
        preventScroll: !window.matchMedia('(max-width: 900px)').matches,
      });
    });
  }

  private readonly folderResponse = toSignal(
    toObservable(
      computed(() => ({ ...this.folder(), cursor: this.cursor(), refresh: this.revision() })),
    ).pipe(
      switchMap(({ path, cursor, location }) => {
        let query = new HttpParams().set('path', path);
        if (location !== 'workspace') query = query.set('location', location);
        if (cursor) query = query.set('cursor', cursor);
        return this.api.get('/files', listing, query).pipe(
          map((data) => {
            if (data.path !== path) throw new Error('Folder identity changed');
            return { path, location, cursor, data, error: '', loading: false };
          }),
          catchError((error: unknown) =>
            of({ path, location, cursor, data: null, error: requestError(error), loading: false }),
          ),
          startWith({ path, location, cursor, ...loading }),
        );
      }),
    ),
  );
  readonly listing = computed(() => {
    const response = this.folderResponse();
    return response && sameFolder(response, this.folder()) && response.cursor === this.cursor()
      ? response
      : loading;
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
  readonly pdfEditable = computed(() => {
    const item = this.selected();
    const location = this.location();
    return (
      item?.media === 'application/pdf' &&
      this.access.allows('file-writes') &&
      item.size !== null &&
      item.size <= 16 * 1024 * 1024 &&
      !!((item.mode ?? 0) & 0o200) &&
      (location === 'workspace' ||
        (location === 'home' && this.path().split('/')[0] !== 'nodexora'))
    );
  });
  readonly selection = computed(() => {
    const checked = this.checked();
    if (checked.length) return this.entries().filter((entry) => checked.includes(entry.name));
    const selected = this.selected();
    return selected ? [selected] : [];
  });
  readonly auxiliary = toSignal(
    toObservable(
      computed(() => ({
        view: this.view(),
        refresh: this.revision(),
        system: this.location() === 'system',
      })),
    ).pipe(
      switchMap(({ view, system }) => {
        if (view === 'trash')
          return (system ? this.operations.systemTrash() : this.operations.trash()).pipe(
            map(({ entries }) => ({ trash: entries, activity: [] as Operation[], error: '' })),
            catchError(() =>
              of({
                trash: [] as TrashEntry[],
                activity: [] as Operation[],
                error: system
                  ? 'Unlock system files to open the Debian Recycle Bin.'
                  : 'Recycle Bin unavailable.',
              }),
            ),
          );
        if (view === 'activity' || view === 'transfers')
          return this.operations.activity().pipe(
            map(({ entries }) => ({ trash: [] as TrashEntry[], activity: entries, error: '' })),
            catchError(() =>
              of({
                trash: [] as TrashEntry[],
                activity: [] as Operation[],
                error: 'File activity unavailable.',
              }),
            ),
          );
        return of(null);
      }),
    ),
  );
  readonly visibleTransfers = computed(() => {
    const current = this.transfers();
    const history: Transfer[] = (this.auxiliary()?.activity ?? [])
      .filter(
        (record) => record.action === 'upload' && !current.some((item) => item.id === record.id),
      )
      .map((record) => ({
        id: record.id,
        name: (record.destination ?? record.path).split('/').at(-1) ?? record.path,
        path: record.destination ?? record.path,
        direction: 'Upload',
        size: null,
        status:
          record.status === 'verified'
            ? 'Completed'
            : record.status === 'denied'
              ? 'Failed'
              : 'Result unknown',
      }));
    const query = this.transferSearch().trim().toLowerCase();
    return [...current, ...history].filter((item) => item.name.toLowerCase().includes(query));
  });
  readonly activeTransfer = computed(
    () =>
      this.visibleTransfers().find((item) => item.id === this.transferSelected()) ??
      this.visibleTransfers()[0],
  );
  private readonly previewPath = computed(() => {
    const selection = this.selected();
    return selection?.preview ? this.child(selection.name) : null;
  });
  private readonly fileResponse = toSignal(
    toObservable(
      computed(() => ({
        path: this.previewPath(),
        location: this.location(),
        refresh: this.revision(),
      })),
    ).pipe(
      switchMap(({ path, location }) => {
        if (!path) return of(null);
        let query = new HttpParams().set('path', path);
        if (location !== 'workspace') query = query.set('location', location);
        return this.api.get('/files/preview', preview, query).pipe(
          map((data) => {
            if (data.path !== path) throw new Error('File identity changed');
            return { path, location, data, error: '', loading: false };
          }),
          catchError((error: unknown) =>
            of({ path, location, data: null, error: requestError(error), loading: false }),
          ),
          startWith({ path, location, ...loading }),
        );
      }),
    ),
  );
  readonly reading = computed(() => {
    const response = this.fileResponse();
    const path = this.previewPath();
    return path
      ? sameFolder(response ?? undefined, { path, location: this.location() })
        ? response
        : loading
      : null;
  });
  readonly textEditable = computed(() => {
    const preview = this.reading()?.data;
    return !!preview && (this.writable() || (this.systemEditor() && preview.editable === true));
  });

  link(path = '', file?: string, view?: string) {
    return this.folderLink({ path, location: this.location() }, file, view);
  }

  private folderLink(folder: Folder, file?: string, view?: string) {
    return {
      path: folder.path || null,
      location: folder.location === 'workspace' ? null : folder.location,
      file: file || null,
      view: view || null,
    };
  }

  size(value: number | null) {
    return bytes(value, this.preferences.options().decimalStorage);
  }
  refresh() {
    this.pages.set([null]);
    this.revision.update((value) => value + 1);
  }

  openRootAccess() {
    this.rootAccessError.set('');
    this.rootDialog().nativeElement.showModal();
  }

  async unlockRootAccess(field: HTMLInputElement) {
    if (this.rootUnlocking() || !this.access.owner()) return;
    this.rootUnlocking.set(true);
    this.rootAccessError.set('');
    try {
      const { expiresAt } = await firstValueFrom(
        this.api.post('/files/system-access', shape({ expiresAt: timestamp }), {
          passphrase: field.value,
        }),
      );
      this.rootAccessUntil.set(expiresAt);
      this.rootDialog().nativeElement.close();
      this.refresh();
    } catch (error) {
      const code = error instanceof HttpErrorResponse ? error.error?.error?.code : null;
      this.rootAccessError.set(
        code === 'ROOT_ACCESS_DENIED'
          ? 'The Owner passphrase was not accepted.'
          : code === 'ROOT_ACCESS_LIMIT'
            ? 'Too many attempts. Wait a minute before trying again.'
            : 'The Debian system editor is unavailable.',
      );
    } finally {
      field.value = '';
      this.rootUnlocking.set(false);
    }
  }

  nextPage() {
    const cursor = this.listing().data?.next;
    if (!cursor) return;
    this.checked.set([]);
    this.pages.update((current) => [...current, cursor]);
  }

  previousPage() {
    if (this.pages().length < 2) return;
    this.checked.set([]);
    this.pages.update((current) => current.slice(0, -1));
  }
  child(name: string) {
    return this.path() ? this.path() + '/' + name : name;
  }

  async goHistory(delta: number) {
    const current = this.history();
    const index = current.index + delta;
    const folder = current.paths[index];
    if (!folder) return;
    this.history.set({ ...current, index });
    if (!(await this.router.navigate(['/files'], { queryParams: this.folderLink(folder) })))
      this.history.set(current);
  }

  permissions(mode: number | undefined) {
    if (mode === undefined) return '—';
    const bits = ['r', 'w', 'x', 'r', 'w', 'x', 'r', 'w', 'x'];
    return bits
      .map((label, index) => {
        const set = (mode & (1 << (8 - index))) !== 0;
        if (label === 'x' && (mode & (1 << (11 - Math.floor(index / 3)))) !== 0) {
          const special = index === 8 ? 't' : 's';
          return set ? special : special.toUpperCase();
        }
        return set ? label : '-';
      })
      .join('');
  }

  modeLabel(mode: number | undefined) {
    return mode === undefined
      ? '—'
      : mode.toString(8).padStart(3, '0') + ' · ' + this.permissions(mode);
  }

  async download(name: string) {
    const system = this.rootActions();
    const version = system ? this.entries().find((item) => item.name === name)?.version : undefined;
    if (!this.writable() && !version) return;
    const path = this.child(name);
    const id = crypto.randomUUID();
    this.transfers.update((items) => [
      { id, name, path, direction: 'Download', size: null, status: 'Receiving' },
      ...items,
    ]);
    try {
      const file = version
        ? await this.operations.downloadSystem(path, version)
        : await this.operations.download(path);
      this.updateTransfer(id, { size: file.size, status: 'Received by browser' });
      const url = URL.createObjectURL(file);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = name;
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) {
      this.updateTransfer(id, { status: 'Failed' });
      this.error.set(
        error instanceof HttpErrorResponse && error.status === 413
          ? 'This file exceeds the transfer limit in File settings.'
          : 'Download failed. Check Transfers and try again.',
      );
    }
  }

  private updateTransfer(id: string, value: Partial<Transfer>) {
    this.transfers.update((items) =>
      items.map((item) => (item.id === id ? { ...item, ...value } : item)),
    );
  }

  toggle(name: string) {
    this.checked.update((current) =>
      current.includes(name) ? current.filter((value) => value !== name) : [...current, name],
    );
  }

  keyboard(event: KeyboardEvent) {
    if (!this.writable()) return;
    if (event.ctrlKey || event.metaKey) {
      const key = event.key.toLowerCase();
      if (key === 'v' && this.clipboard()) {
        event.preventDefault();
        this.paste();
      }
      if ((key === 'x' || key === 'c') && this.selection().length) {
        event.preventDefault();
        this.copyToClipboard(key === 'x' ? 'move' : 'copy');
      }
      return;
    }
    if (event.key === 'Delete' && this.selection().length) {
      event.preventDefault();
      this.editAction('trash');
    } else if (event.key === 'F2' && this.selection().length === 1) {
      event.preventDefault();
      this.editAction('rename');
    }
  }

  @HostListener('window:beforeunload', ['$event'])
  beforeUnload(event: BeforeUnloadEvent) {
    if (this.dirty() || this.pdfDirty() || this.pdfSaving()) event.preventDefault();
  }

  canLeave() {
    return (
      !this.pdfSaving() &&
      ((!this.dirty() && !this.pdfDirty()) || window.confirm('Discard unsaved file changes?'))
    );
  }

  confirmNavigation() {
    if (!this.canLeave()) return false;
    this.resetPdf();
    return true;
  }

  navigate(event: MouseEvent) {
    if (!this.canLeave()) {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    this.editor.set(null);
    this.resetPdf();
  }

  openPdf(blob: Blob) {
    const selected = this.selected();
    const location = this.location();
    if (!selected || !this.pdfEditable() || (location !== 'workspace' && location !== 'home'))
      return;
    this.pdfEditor.set({
      name: selected.name,
      path: this.child(selected.name),
      version: selected.version,
      location,
      blob,
    });
  }

  closePdf() {
    if (this.canLeave()) this.resetPdf();
  }

  pdfSaved() {
    this.resetPdf();
    this.refresh();
  }

  private resetPdf() {
    this.pdfEditor.set(null);
    this.pdfDirty.set(false);
    this.pdfSaving.set(false);
  }

  edit() {
    if (!this.textEditable()) return;
    const file = this.reading()?.data;
    if (!file || !this.canLeave()) return;
    this.editor.set({ ...file, location: this.location() });
    this.draft.set(file.content);
    this.undoDraft.set([]);
    this.redoDraft.set([]);
    this.editingMode.set('editor');
    this.findOpen.set(false);
    this.error.set('');
  }

  setDraft(value: string) {
    if (value === this.draft()) return;
    this.undoDraft.update((items) => [...items.slice(-24), this.draft()]);
    this.redoDraft.set([]);
    this.draft.set(value);
  }

  stepDraft(undo: boolean) {
    const from = undo ? this.undoDraft : this.redoDraft;
    const to = undo ? this.redoDraft : this.undoDraft;
    const value = from().at(-1);
    if (value === undefined) return;
    to.update((items) => [...items, this.draft()]);
    from.update((items) => items.slice(0, -1));
    this.draft.set(value);
  }

  findNext(field: HTMLTextAreaElement) {
    const query = this.find();
    if (!query) return;
    const index = this.draft().indexOf(query, field.selectionEnd);
    const match = index === -1 ? this.draft().indexOf(query) : index;
    if (match < 0) return;
    field.focus();
    field.setSelectionRange(match, match + query.length);
  }

  replaceMatches() {
    const query = this.find();
    if (query) this.setDraft(this.draft().replaceAll(query, () => this.replacement()));
  }

  discard() {
    if (!this.canLeave()) return;
    this.editor.set(null);
    this.error.set('');
  }

  private openDialog(dialog: Dialog, destination = '') {
    this.destination.set(destination);
    this.error.set('');
    this.dialog.set(dialog);
    // The browser chooses the initial focus when showModal opens.
    this.changeDetector.detectChanges();
    this.modal().nativeElement.showModal();
  }

  async editAction(action: 'mkdir' | 'create' | 'rename' | 'trash' | 'copy' | 'move') {
    const system = this.rootActions();
    if (!this.writable() && !system) return;
    const items = this.selection();
    let deleteReview: Dialog['deleteReview'];
    if (system && action === 'trash') {
      if (items.length !== 1) return;
      try {
        deleteReview = await this.operations.deleteSystemReview(
          this.child(items[0].name),
          items[0].version,
        );
      } catch {
        this.error.set(
          'The Debian delete preview is unavailable. Unlock system files or refresh the entry.',
        );
        return;
      }
    }
    this.openDialog(
      {
        action,
        items: [...items],
        folder: this.path(),
        deleteReview,
        title: {
          mkdir: 'New folder',
          create: 'New text file',
          rename: 'Rename',
          trash: 'Move to Recycle Bin',
          copy: 'Copy items',
          move: 'Move items',
        }[action],
      },
      action === 'rename' ? (items[0]?.name ?? '') : '',
    );
  }

  openPermissions(
    item: Choice & { mode?: number; canChangeMode?: boolean; owner?: string; groupId?: number },
  ) {
    const location = this.location();
    if (
      (location !== 'workspace' &&
        location !== 'home' &&
        !(location === 'system' && this.rootActions())) ||
      !item.canChangeMode ||
      item.mode === undefined ||
      !this.access.allows('file-permissions')
    )
      return;
    this.newMode.set(item.mode & 0o777);
    this.openDialog({
      action: 'permissions',
      title: 'Apply permissions',
      items: [item],
      folder: this.path(),
      permission: {
        location,
        previous: item.mode,
        owner: item.owner ?? '—',
        group: item.groupId ?? null,
      },
    });
  }

  openOwnership(item: Choice) {
    if (!this.rootActions()) return;
    this.newUid.set('');
    this.newGid.set('');
    this.openDialog({
      action: 'ownership',
      title: 'Apply ownership',
      items: [item],
      folder: this.path(),
    });
  }

  hasPermission(shift: number, bit: number) {
    return (this.newMode() & (bit << shift)) !== 0;
  }

  setPermission(shift: number, bit: number, value: boolean) {
    const mask = bit << shift;
    this.newMode.update((mode) => (value ? mode | mask : mode & ~mask));
  }

  copyToClipboard(action: 'copy' | 'move') {
    if (!this.writable()) return;
    this.clipboard.set({ action, source: this.path(), items: [...this.selection()] });
  }

  paste() {
    if (!this.writable()) return;
    const clip = this.clipboard();
    if (!clip?.items.length) return;
    this.openDialog(
      {
        title: clip.action === 'copy' ? 'Copy items' : 'Move items',
        action: clip.action,
        folder: clip.source,
        items: clip.items,
      },
      this.path(),
    );
  }

  chooseFiles(input: HTMLInputElement) {
    this.queueFiles(Array.from(input.files ?? []));
    input.value = '';
  }

  drop(event: DragEvent) {
    event.preventDefault();
    if (!this.running()) this.queueFiles(Array.from(event.dataTransfer?.files ?? []));
  }

  private queueFiles(files: File[]) {
    if (!this.writable() || !files.length) return;
    this.uploads.set(files.map((file) => ({ file, name: file.name, selected: true })));
    this.openDialog({ title: 'Upload files', action: 'upload', items: [], folder: this.path() });
  }

  updateUpload(index: number, patch: { name?: string; selected?: boolean }) {
    this.uploads.update((items) =>
      items.map((item, row) => (row === index ? { ...item, ...patch } : item)),
    );
  }

  private async loadLimits() {
    try {
      this.limits.set(await this.operations.limits());
    } catch {
      this.error.set('File Manager settings are unavailable.');
    }
  }

  setLimit(key: keyof Limits, value: number) {
    this.limits.update((current) => current && { ...current, [key]: value });
  }

  validLimits() {
    const value = this.limits();
    return (
      !!value &&
      Number.isInteger(value.transferMiB) &&
      value.transferMiB >= 1 &&
      value.transferMiB <= 64 &&
      Number.isInteger(value.recoveryMiB) &&
      value.recoveryMiB >= 8 &&
      value.recoveryMiB <= 512
    );
  }

  async saveLimits() {
    if (!this.access.allows('file-writes')) return;
    const value = this.limits();
    if (!value || !this.validLimits() || this.limitsSaving()) return;
    this.limitsSaving.set(true);
    this.error.set('');
    try {
      this.limits.set(await this.operations.saveLimits(value));
      this.notifications.set([{ name: 'File Manager settings', message: 'Saved', failed: false }]);
    } catch {
      this.error.set('Could not save the limits. Reload settings before trying again.');
    } finally {
      this.limitsSaving.set(false);
    }
  }

  restore(entry: TrashEntry) {
    if (!this.rootActions() && !this.access.allows('file-writes')) return;
    this.openDialog(
      {
        title: 'Restore from Recycle Bin',
        action: 'restore',
        items: [],
        folder: '',
        trashId: entry.id,
      },
      entry.path,
    );
  }

  purge(entry: TrashEntry) {
    if (!this.rootActions()) return;
    this.openDialog({
      action: 'purge',
      title: 'Permanently delete',
      items: [],
      folder: entry.path,
      trashId: entry.id,
    });
  }

  closeDialog() {
    if (this.running()) return;
    this.modal().nativeElement.close();
    this.dialog.set(null);
    this.uploads.set([]);
  }

  cancelUpload() {
    this.cancelling.set(true);
    this.uploadController?.abort();
  }

  save() {
    const editor = this.activeEditor();
    if (!editor || !this.dirty()) return;
    this.openDialog({ title: 'Review & save', action: 'save', items: [], folder: editor.path });
  }

  useCurrentVersion() {
    const latest = this.reading()?.data;
    const current = this.editor();
    if (
      latest?.path === current?.path &&
      latest &&
      current &&
      window.confirm('Use the current file as the new base and keep your draft?')
    )
      this.editor.set({ ...latest, location: current.location });
  }

  saveDraftAs() {
    if (!this.writable()) return;
    this.openDialog({ title: 'Save draft as', action: 'create', items: [], folder: this.path() });
  }

  private join(folder: string, name: string) {
    return folder ? folder + '/' + name : name;
  }

  private changes(dialog: Dialog): Change[] {
    const value = this.destination();
    const { action, items, folder } = dialog;
    if (action === 'upload' || action === 'permissions' || action === 'ownership') return [];
    if (action === 'create' || action === 'mkdir')
      return [
        {
          action,
          path: this.join(folder, value),
          ...(action === 'create' && this.editor() ? { content: this.draft() } : {}),
        },
      ];
    if (action === 'restore' && dialog.trashId)
      return [{ action, path: dialog.trashId, destination: value }];
    if (action === 'purge' && dialog.trashId) return [{ action, path: dialog.trashId }];
    if (action === 'save') {
      const current = this.editor();
      return current
        ? [{ action, path: current.path, content: this.draft(), version: current.version }]
        : [];
    }
    return items.map(({ name, version }) => ({
      action,
      path: this.join(folder, name),
      version,
      destination:
        action === 'rename'
          ? this.join(folder, value)
          : action === 'move' || action === 'copy'
            ? this.join(value, name)
            : undefined,
    }));
  }

  canConfirm() {
    const action = this.dialog()?.action;
    const name = this.destination();
    if (action === 'create' || action === 'mkdir' || action === 'rename')
      return !!name.trim() && !name.startsWith('.') && !/[\\/]/.test(name);
    if (action === 'restore') return !!name.trim();
    if (action === 'purge') return name === 'DELETE';
    if (action === 'upload') {
      const selected = this.uploads().filter((item) => item.selected);
      return (
        !!selected.length &&
        selected.every(
          (item) => !!item.name.trim() && !item.name.startsWith('.') && !/[\\/]/.test(item.name),
        )
      );
    }
    if (action === 'save') return this.dirty() && this.draftBytes() <= 65536;
    if (action === 'ownership')
      return [this.newUid(), this.newGid()].every(
        (value) => /^\d+$/.test(value) && Number(value) < 4294967295,
      );
    if (action === 'permissions') {
      const previous = this.dialog()?.permission?.previous;
      return previous !== undefined && (previous & 0o777) !== this.newMode();
    }
    return true;
  }

  async confirm() {
    const dialog = this.dialog();
    if (
      !dialog ||
      (dialog.action === 'permissions'
        ? !this.access.allows('file-permissions')
        : dialog.action === 'restore'
          ? !this.access.allows('file-writes')
          : dialog.action === 'save'
            ? !this.activeEditor()
            : !this.writable() && !this.rootActions()) ||
      this.running() ||
      !this.canConfirm()
    )
      return;
    this.running.set(true);
    this.error.set('');
    this.notifications.set([]);
    let failed = false;
    const report = async (name: string, run: () => Promise<Operation>) => {
      let verified = false;
      let message: string;
      try {
        const result = await run();
        verified = result.status === 'verified';
        message = verified
          ? 'Completed'
          : result.status === 'denied'
            ? operationMessage(result.code)
            : 'Result unknown. Check File activity.';
      } catch (error) {
        message = error instanceof Error ? error.message : 'Operation unavailable.';
      }
      failed ||= !verified;
      this.notifications.update((list) => [...list, { name, message, failed: !verified }]);
      return verified;
    };
    try {
      if (dialog.permission) {
        const [item] = dialog.items;
        const path = this.join(dialog.folder, item.name);
        const { location } = dialog.permission;
        await report(path, () =>
          location === 'system'
            ? this.operations.applySystem(
                { action: 'permissions', path, version: item.version, mode: this.newMode() },
                crypto.randomUUID(),
              )
            : this.operations.setPermissions(
                location,
                path,
                item.version,
                this.newMode(),
                crypto.randomUUID(),
              ),
        );
      } else if (dialog.action === 'ownership') {
        const [item] = dialog.items;
        const path = this.join(dialog.folder, item.name);
        await report(path, () =>
          this.operations.applySystem(
            {
              action: 'ownership',
              path,
              version: item.version,
              uid: Number(this.newUid()),
              gid: Number(this.newGid()),
            },
            crypto.randomUUID(),
          ),
        );
      } else if (dialog.action === 'upload') {
        const controller = new AbortController();
        this.uploadController = controller;
        for (const item of this.uploads().filter((entry) => entry.selected)) {
          if (controller.signal.aborted) break;
          const path = this.join(dialog.folder, item.name);
          const id = crypto.randomUUID();
          this.transfers.update((items) => [
            {
              id,
              name: item.name,
              path,
              direction: 'Upload',
              size: item.file.size,
              status: 'Sending',
            },
            ...items,
          ]);
          await report(path, async () => {
            const result = await this.operations.upload(path, item.file, id, controller.signal);
            this.updateTransfer(id, {
              status:
                result.status === 'verified'
                  ? 'Completed'
                  : result.status === 'denied'
                    ? 'Failed'
                    : 'Result unknown',
            });
            return result;
          });
          if (this.transfers().find((item) => item.id === id)?.status === 'Sending')
            this.updateTransfer(id, { status: 'Result unknown' });
        }
      } else {
        for (const change of this.changes(dialog)) {
          const editor = this.activeEditor();
          const ok = await report(change.path, () =>
            change.action === 'save' && editor?.location === 'system'
              ? this.operations.saveSystemText(
                  editor.path,
                  editor.version,
                  this.draft(),
                  crypto.randomUUID(),
                )
              : this.rootActions()
                ? this.operations.applySystem(
                    {
                      ...change,
                      manifest: dialog.deleteReview?.manifest,
                      confirmation: dialog.action === 'purge' ? this.destination() : undefined,
                    },
                    crypto.randomUUID(),
                  )
                : this.operations.apply(change, crypto.randomUUID()),
          );
          if (ok && (change.action === 'save' || change.action === 'create')) this.editor.set(null);
        }
      }
      if (!failed) {
        if (dialog.action === 'move') this.clipboard.set(null);
        this.checked.set([]);
      }
      this.refresh();
    } finally {
      this.uploadController = undefined;
      this.cancelling.set(false);
      this.running.set(false);
      this.closeDialog();
    }
  }

  async acknowledge(operation: Operation) {
    if (!this.access.allows('file-writes')) return;
    if (
      !window.confirm(
        'Confirm that you checked the actual source and destination. This will not retry the operation.',
      )
    )
      return;
    try {
      await this.operations.acknowledge(operation.id);
      this.refresh();
    } catch {
      this.error.set('The operation could not be marked as checked.');
    }
  }
}
