import { Component, DestroyRef, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ApiService } from '../../core/api/api-service/api-service';

type HealthState = 'idle' | 'checking' | 'ok' | 'error';

@Component({
  selector: 'app-header',
  standalone: true,
  templateUrl: './header.html',
  styleUrl: './header.scss',
})
export class Header {
  private readonly api = inject(ApiService);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly health = signal<HealthState>('idle');

  protected checkHealth(): void {
    if (this.health() === 'checking') return;

    this.health.set('checking');

    const health$ = this.api.getHealth();

    health$.pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: (response) => {
        this.health.set(response?.data?.status === 'ok' ? 'ok' : 'error');
      },
      error: () => {
        this.health.set('error');
      },
      complete: () => {
        this.health.set('idle');
      },
    });
  }
}
