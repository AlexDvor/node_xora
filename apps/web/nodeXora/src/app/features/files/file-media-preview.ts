import { HttpErrorResponse, HttpParams } from '@angular/common/http';
import {
  Component,
  computed,
  DestroyRef,
  inject,
  input,
  linkedSignal,
  output,
  signal,
} from '@angular/core';
import { toObservable, toSignal } from '@angular/core/rxjs-interop';
import { catchError, firstValueFrom, Observable, of, switchMap } from 'rxjs';
import { environment } from '../../../environments/environment';
import { oneOf } from '../../core/api/decoders';
import { HttpApi } from '../../core/api/http-api';

const mediaTypes = [
  'image/jpeg',
  'image/png',
  'image/gif',
  'image/webp',
  'application/pdf',
] as const;
export const isFileMedia = oneOf(...mediaTypes);
export type FileMedia = (typeof mediaTypes)[number];

@Component({
  selector: 'app-file-media-preview',
  template: `
    @if (media() === 'application/pdf') {
      <a class="open-media purple" [href]="pdfUrl()" target="_blank" rel="noopener noreferrer">
        Open PDF in new tab ↗
      </a>
      @if (editablePdf()) {
        <button type="button" class="edit-pdf" [disabled]="openingEditor()" (click)="openEditor()">
          {{ openingEditor() ? 'Opening PDF editor…' : 'Edit PDF' }}
        </button>
      }
      @if (editorError()) {
        <p class="amber" role="alert">{{ editorError() }}</p>
      }
    } @else if (preview()?.error; as issue) {
      <p class="amber" role="alert">{{ issue }}</p>
    } @else if (preview()?.url; as url) {
      @if (imageFailed()) {
        <p class="amber" role="alert">This image could not be displayed.</p>
      } @else {
        <a
          class="open-media"
          [href]="url"
          target="_blank"
          rel="noopener noreferrer"
          [attr.aria-label]="'Open ' + name() + ' in new tab'"
        >
          <img [src]="url" [alt]="name()" (error)="imageFailed.set(true)" />
        </a>
      }
    } @else {
      <p role="status">Loading preview…</p>
    }
  `,
  styles: `
    .open-media {
      display: block;
      margin-block-start: 0.8rem;
    }

    img {
      display: block;
      max-inline-size: 100%;
      max-block-size: 28rem;
      object-fit: contain;
      border-radius: var(--radius-control);
    }

    .edit-pdf {
      margin-block-start: 0.6rem;
    }
  `,
})
export class FileMediaPreview {
  private readonly api = inject(HttpApi);
  private readonly destroy = inject(DestroyRef);
  readonly path = input.required<string>();
  readonly location = input.required<string>();
  readonly name = input.required<string>();
  readonly media = input.required<FileMedia>();
  readonly revision = input.required<number>();
  readonly editablePdf = input(false);
  readonly editPdf = output<Blob>();
  readonly openingEditor = signal(false);

  private readonly params = computed(() =>
    new HttpParams().set('path', this.path()).set('location', this.location()),
  );
  readonly pdfUrl = computed(() => environment.apiBaseUrl + '/files/pdf?' + this.params());
  private readonly request = computed(() => ({
    params: this.params(),
    type: this.media(),
    revision: this.revision(),
  }));
  readonly imageFailed = linkedSignal({ source: this.request, computation: () => false });
  readonly editorError = linkedSignal({ source: this.request, computation: () => '' });
  private readonly result = toSignal(
    toObservable(this.request).pipe(
      switchMap((request) => {
        if (request.type === 'application/pdf') return of(null);
        return this.api.download('/files/media', request.params).pipe(
          switchMap((blob) => {
            if (blob.type !== request.type) throw new Error('Unexpected preview format');
            return new Observable<{
              request: typeof request;
              url: string;
              error: string;
            }>((subscriber) => {
              const url = URL.createObjectURL(blob);
              subscriber.next({ request, url, error: '' });
              return () => URL.revokeObjectURL(url);
            });
          }),
          catchError((error: unknown) =>
            of({
              request,
              url: '',
              error:
                error instanceof HttpErrorResponse && error.status === 413
                  ? 'This file exceeds the 16 MiB preview limit.'
                  : 'This image could not be opened.',
            }),
          ),
        );
      }),
    ),
  );
  readonly preview = computed(() => {
    const result = this.result();
    return result?.request === this.request() ? result : null;
  });

  async openEditor() {
    if (!this.editablePdf() || this.openingEditor()) return;
    const request = this.request();
    this.openingEditor.set(true);
    this.editorError.set('');
    try {
      const blob = await firstValueFrom(this.api.download('/files/media', request.params));
      if (blob.type !== 'application/pdf') throw new Error('Unexpected preview format');
      if (!this.destroy.destroyed && this.request() === request) this.editPdf.emit(blob);
    } catch (error) {
      if (!this.destroy.destroyed && this.request() === request)
        this.editorError.set(
          error instanceof HttpErrorResponse && error.status === 413
            ? 'This PDF exceeds the 16 MiB editor limit.'
            : 'This PDF could not be loaded for editing.',
        );
    } finally {
      this.openingEditor.set(false);
    }
  }
}
