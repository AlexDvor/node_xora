import {
  afterNextRender,
  Component,
  computed,
  DestroyRef,
  effect,
  ElementRef,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { FileOperations, operationMessage } from './file-operations';
import type { PdfChange, PdfDocument, PdfPage } from './pdf-document';

export type PdfTarget = {
  name: string;
  path: string;
  version: string;
  location: 'workspace' | 'home';
  blob: Blob;
};

@Component({
  selector: 'app-file-pdf-editor',
  template: `
    <section class="panel pdf-editor" aria-labelledby="pdf-editor-title">
      <header class="row pdf-toolbar">
        <h2 #heading id="pdf-editor-title" tabindex="-1">{{ target().name }}</h2>
        <button type="button" class="end" [disabled]="saving()" (click)="close.emit()">
          Close editor
        </button>
        <button
          type="button"
          class="primary"
          [disabled]="!dirty() || saving() || applying()"
          (click)="save()"
        >
          {{ saving() ? 'Saving PDF…' : 'Save PDF' }}
        </button>
      </header>
      @if (error()) {
        <p class="amber" role="alert">{{ error() }}</p>
      }
      @if (page(); as current) {
        <div class="pdf-layout">
          <div class="pdf-page">
            <div class="row pdf-navigation" aria-label="PDF pages">
              <button type="button" [disabled]="pageIndex() === 0 || working()" (click)="go(-1)">
                Previous page
              </button>
              <span role="status">Page {{ pageIndex() + 1 }} of {{ current.count }}</span>
              <button
                type="button"
                [disabled]="pageIndex() + 1 >= current.count || working()"
                (click)="go(1)"
              >
                Next page
              </button>
            </div>
            <div class="pdf-sheet">
              <canvas
                #canvas
                [attr.aria-label]="'PDF page ' + (pageIndex() + 1)"
                role="img"
              ></canvas>
              @if (selected()?.bounds; as bounds) {
                <span
                  class="pdf-selection"
                  aria-hidden="true"
                  [style.left.%]="bounds.left"
                  [style.top.%]="bounds.top"
                  [style.width.%]="bounds.width"
                  [style.height.%]="bounds.height"
                ></span>
              }
            </div>
          </div>
          <aside class="pdf-inspector" aria-label="Edit page content">
            <label>
              Page object
              <select
                #object
                [value]="selection()"
                (change)="select(object.value)"
                [disabled]="working()"
              >
                <option value="">Select text or an image</option>
                @for (item of current.items; track item.index) {
                  <option [value]="item.index">
                    {{ item.kind === 'text' ? item.text : 'Image ' + (item.index + 1) }}
                  </option>
                }
              </select>
            </label>
            @if (!current.items.length) {
              <p>This page has no directly editable text or images.</p>
            }
            @if (selected(); as item) {
              @if (item.kind === 'text') {
                <label>
                  Replacement text
                  <input
                    #text
                    [value]="replacement()"
                    (input)="replacement.set(text.value)"
                    [disabled]="working()"
                  />
                </label>
                <button
                  type="button"
                  [disabled]="!replacement().trim() || replacement() === item.text || working()"
                  (click)="applyText(item.index)"
                >
                  Apply text
                </button>
              } @else {
                <label>
                  Replacement image
                  <input
                    #image
                    type="file"
                    accept="image/jpeg,image/png,image/webp,image/gif"
                    [disabled]="working()"
                    (change)="applyImage(item.index, image)"
                  />
                </label>
              }
            }
          </aside>
        </div>
      } @else if (!error()) {
        <p role="status">Loading PDF editor…</p>
      }
    </section>
  `,
  styles: `
    .pdf-editor h2 {
      overflow-wrap: anywhere;
      min-width: 0;
    }
    .pdf-toolbar,
    .pdf-navigation {
      flex-wrap: wrap;
      gap: 0.6rem;
    }
    .pdf-layout {
      display: grid;
      grid-template-columns: minmax(0, 1fr) minmax(12rem, 19rem);
      align-items: start;
      gap: 1rem;
      margin-block-start: 1rem;
    }
    .pdf-sheet {
      position: relative;
      width: fit-content;
      max-width: 100%;
      margin: 0.7rem auto 0;
    }
    canvas {
      display: block;
      max-width: 100%;
      height: auto;
    }
    .pdf-selection {
      position: absolute;
      outline: 2px solid var(--color-accent);
      pointer-events: none;
    }
    .pdf-inspector {
      display: grid;
      gap: 0.65rem;
      min-width: 0;
    }
    .pdf-inspector label {
      display: grid;
      gap: 0.35rem;
      min-width: 0;
    }
    .pdf-inspector :is(select, input) {
      width: 100%;
      min-width: 0;
    }
    .pdf-inspector button {
      justify-self: start;
    }
    @media (max-width: 900px) {
      .pdf-layout {
        grid-template-columns: minmax(0, 1fr);
      }
      .pdf-inspector {
        grid-row: 1;
      }
    }
  `,
})
export class FilePdfEditor {
  private readonly operations = inject(FileOperations);
  private readonly destroy = inject(DestroyRef);
  private readonly canvas = viewChild<ElementRef<HTMLCanvasElement>>('canvas');
  private readonly heading = viewChild<ElementRef<HTMLHeadingElement>>('heading');
  private sdk?: PdfDocument;
  private bytes?: Uint8Array<ArrayBuffer>;

  readonly target = input.required<PdfTarget>();
  readonly close = output();
  readonly saved = output();
  readonly dirtyChange = output<boolean>();
  readonly savingChange = output<boolean>();
  readonly page = signal<PdfPage | null>(null);
  readonly pageIndex = signal(0);
  readonly selection = signal('');
  readonly replacement = signal('');
  readonly error = signal('');
  readonly dirty = signal(false);
  readonly saving = signal(false);
  readonly applying = signal(false);
  readonly working = computed(() => this.saving() || this.applying());
  readonly selected = computed(() =>
    this.page()?.items.find((item) => String(item.index) === this.selection()),
  );

  constructor() {
    afterNextRender(() => this.heading()?.nativeElement.focus());
    effect(() => {
      const canvas = this.canvas()?.nativeElement;
      const page = this.page();
      if (!canvas || !page) return;
      canvas.width = page.width;
      canvas.height = page.height;
      canvas
        .getContext('2d')
        ?.putImageData(new ImageData(page.pixels, page.width, page.height), 0, 0);
    });
  }

  async ngOnInit() {
    try {
      const [sdk, buffer] = await Promise.all([
        import('./pdf-document').then((module) => module.openPdfium()),
        this.target().blob.arrayBuffer(),
      ]);
      if (this.destroy.destroyed) return;
      const bytes = new Uint8Array(buffer);
      this.page.set(sdk.render(bytes, 0));
      this.bytes = bytes;
      this.sdk = sdk;
    } catch (error) {
      this.report(error);
    }
  }

  select(value: string) {
    this.selection.set(value);
    this.replacement.set(this.selected()?.text ?? '');
    this.error.set('');
  }

  go(delta: number) {
    if (!this.sdk || !this.bytes || this.working()) return;
    try {
      const next = this.pageIndex() + delta;
      this.page.set(this.sdk.render(this.bytes, next));
      this.pageIndex.set(next);
      this.select('');
    } catch (error) {
      this.report(error);
    }
  }

  applyText(index: number) {
    if (this.working() || !this.replacement().trim()) return;
    this.apply({ kind: 'text', index, text: this.replacement() });
  }

  async applyImage(index: number, input: HTMLInputElement) {
    const file = input.files?.[0];
    input.value = '';
    if (!file || this.working()) return;
    if (
      !['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(file.type) ||
      file.size > 16 * 1024 * 1024
    ) {
      this.error.set('Select a JPEG, PNG, GIF or WebP image up to 16 MiB.');
      return;
    }
    this.applying.set(true);
    try {
      const bitmap = await createImageBitmap(file);
      try {
        if (this.destroy.destroyed) return;
        const scale = Math.min(1, 2000 / Math.max(bitmap.width, bitmap.height));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(bitmap.width * scale));
        canvas.height = Math.max(1, Math.round(bitmap.height * scale));
        const context = canvas.getContext('2d');
        if (!context) throw new Error('The image could not be decoded.');
        context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
        this.apply({
          kind: 'image',
          index,
          image: context.getImageData(0, 0, canvas.width, canvas.height),
        });
      } finally {
        bitmap.close();
      }
    } catch (error) {
      this.report(error);
    } finally {
      this.applying.set(false);
    }
  }

  private apply(change: PdfChange) {
    if (!this.sdk || !this.bytes) return;
    try {
      const updated = this.sdk.change(this.bytes, this.pageIndex(), change);
      this.page.set(this.sdk.render(updated, this.pageIndex()));
      this.bytes = updated;
      this.dirty.set(true);
      this.dirtyChange.emit(true);
      this.select(String(change.index));
    } catch (error) {
      this.report(error);
    }
  }

  async save() {
    if (!this.bytes || !this.dirty() || this.working()) return;
    const { path, location, version } = this.target();
    this.saving.set(true);
    this.savingChange.emit(true);
    this.error.set('');
    try {
      const file = new Blob([this.bytes], { type: 'application/pdf' });
      const result = await this.operations.replacePdf(
        location,
        path,
        version,
        file,
        crypto.randomUUID(),
      );
      if (result.status !== 'verified') {
        this.error.set(
          result.status === 'denied'
            ? operationMessage(result.code)
            : 'Result unknown. Check File activity.',
        );
        return;
      }
      this.dirtyChange.emit(false);
      this.saved.emit();
    } catch (error) {
      this.report(error);
    } finally {
      this.saving.set(false);
      this.savingChange.emit(false);
    }
  }

  private report(error: unknown) {
    this.error.set(
      error instanceof Error ? error.message : 'The PDF editor could not complete this action.',
    );
  }
}
