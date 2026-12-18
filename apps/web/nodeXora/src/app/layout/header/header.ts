import { Component, inject } from '@angular/core';
import { catchError, map, of } from 'rxjs';
import { ApiService } from '../../core/api/api-service/api-service';
import { toSignal } from '@angular/core/rxjs-interop';

type HealthState = 'checking' | 'ok' | 'error';

@Component({
  selector: 'app-header',
  standalone: true,
  templateUrl: './header.html',
  styleUrl: './header.scss',
})
export class Header {
  private readonly api = inject(ApiService);

  private readonly health$ = this.api.getHealth().pipe(
    map((response): HealthState => (response?.data?.status === 'ok' ? 'ok' : 'error')),
    catchError(() => of<HealthState>('error')),
  );

  protected readonly health = toSignal(this.health$, {
    initialValue: 'checking',
  });
}
