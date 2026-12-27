import {
  afterNextRender,
  Component,
  computed,
  DestroyRef,
  ElementRef,
  inject,
  Injector,
  input,
  signal,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import {
  serviceActions,
  TestServiceApi,
  type ServiceAction,
  type TestServicePreview,
} from './test-service-api';
import { TestServiceState } from './test-service-state';
import { environment } from '../../../../../environments/environment';

@Component({
  selector: 'app-test-service',
  imports: [RouterLink],
  templateUrl: './test-service.html',
  styleUrl: './test-service.scss',
})
export class TestService {
  private readonly api = inject(TestServiceApi);
  private readonly destroy = inject(DestroyRef);
  private readonly injector = inject(Injector);
  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');
  private readonly primary = viewChild<ElementRef<HTMLButtonElement>>('primary');
  private readonly cancelButton = viewChild.required<ElementRef<HTMLButtonElement>>('cancelButton');
  private trigger?: HTMLButtonElement;
  readonly compact = input(false);
  readonly protectedControl = environment.protectedAccess;
  readonly state = inject(TestServiceState);
  readonly preview = signal<TestServicePreview | null>(null);
  readonly preparing = signal(false);
  readonly previewError = signal('');
  readonly actions = serviceActions;
  readonly primaryAction = computed(() =>
    this.state.snapshot()?.state.active === false ? 'start' : 'restart',
  );
  readonly labels = { start: 'Start', stop: 'Stop', restart: 'Restart' } as const;
  readonly quickStatus = computed(() => {
    if (this.state.busy() === 'confirm') return 'In progress';
    if (this.state.awaiting()) return 'Outcome unknown';
    if (this.state.error() || this.previewError()) return 'Check status';

    switch (this.state.snapshot()?.result?.status) {
      case 'verified':
        return 'Verified';
      case 'pending':
        return 'In progress';
      case 'unknown':
        return 'Outcome unknown';
      default:
        return '';
    }
  });
  readonly auditId = computed(() => this.state.awaiting()?.id ?? this.state.snapshot()?.result?.id);

  constructor() {
    this.state.refresh();
  }

  refresh(reconcile = false) {
    this.previewError.set('');
    this.state.refresh(reconcile);
  }

  canRun(action: ServiceAction) {
    return !this.preparing() && this.state.canRun(action);
  }

  open(action: ServiceAction, trigger: HTMLButtonElement) {
    if (!this.canRun(action)) return;
    this.trigger = trigger;
    this.previewError.set('');
    this.preparing.set(true);
    this.api
      .preview(action)
      .pipe(takeUntilDestroyed(this.destroy))
      .subscribe({
        next: (preview) => {
          this.preview.set(preview);
          this.preparing.set(false);
          this.dialog().nativeElement.showModal();
          this.cancelButton().nativeElement.focus();
        },
        error: () => {
          this.preparing.set(false);
          this.previewError.set('Action preview is unavailable.');
        },
      });
  }

  confirm() {
    const preview = this.preview();
    if (!preview) return;
    this.state
      .confirm(preview)
      ?.pipe(takeUntilDestroyed(this.destroy))
      .subscribe(() => this.closeDialog());
  }

  close(event?: Event) {
    event?.preventDefault();
    if (this.state.busy() === 'confirm') {
      return;
    }
    this.closeDialog();
  }

  private closeDialog() {
    this.preview.set(null);
    this.dialog().nativeElement.close();
    const previous = this.trigger;
    this.trigger = undefined;
    afterNextRender(
      () => {
        if (this.dialog().nativeElement.open) return;
        const target = previous?.isConnected ? previous : this.primary()?.nativeElement;
        target?.focus({ preventScroll: true });
      },
      { injector: this.injector },
    );
  }
}
