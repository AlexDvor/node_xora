import { Injectable, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { map } from 'rxjs';
import { environment } from '../../../environments/environment';

@Injectable({ providedIn: 'root' })
export class HttpApi {
  private readonly http = inject(HttpClient);
  get<T>(path: string) {
    return this.http
      .get<{ data: T }>(environment.apiBaseUrl + path, { timeout: environment.httpTimeoutMs })
      .pipe(map((response) => response.data));
  }
}
