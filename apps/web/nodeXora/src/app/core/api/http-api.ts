import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpErrorResponse, HttpParams } from '@angular/common/http';
import { map, tap } from 'rxjs';
import { environment } from '../../../environments/environment';
import { decodeEnvelope } from './decoders';
import { AccessSession } from '../access/access-session';

export function readFailure(error: unknown): string {
  if (!(error instanceof HttpErrorResponse))
    return 'The response did not match the expected format.';
  switch (error.status) {
    case 0:
      return error.error?.name === 'TimeoutError'
        ? 'The request timed out.'
        : 'Check your network connection.';
    case 400:
      return 'Check the request parameters.';
    case 409:
      return 'The snapshot changed. Reload the list from the beginning.';
    case 503:
      return 'The data source is temporarily unavailable.';
    default:
      return 'Check the server and try again.';
  }
}

@Injectable({ providedIn: 'root' })
export class HttpApi {
  private readonly http = inject(HttpClient);
  private readonly access = inject(AccessSession);
  private readonly sessionFailure = tap({
    error: (error: unknown) => {
      if (error instanceof HttpErrorResponse && error.status === 401) this.access.expire();
    },
  });
  get<T>(path: string, guard: (value: unknown) => value is T, params?: HttpParams) {
    return this.http
      .get<unknown>(environment.apiBaseUrl + path, { params, timeout: environment.httpTimeoutMs })
      .pipe(
        this.sessionFailure,
        map((response) => decodeEnvelope(response, guard)),
      );
  }

  download(path: string, params: HttpParams) {
    return this.http
      .get(environment.apiBaseUrl + path, { params, responseType: 'blob', timeout: 120_000 })
      .pipe(
        this.sessionFailure,
        map((value) => {
          if (!(value instanceof Blob)) throw new Error('Invalid download response');
          return value;
        }),
      );
  }

  post<T>(
    path: string,
    guard: (value: unknown) => value is T,
    body: object = {},
    options: { headers?: Record<string, string>; timeout?: number } = {},
  ) {
    return this.http
      .post<unknown>(environment.apiBaseUrl + path, body, {
        timeout: environment.httpTimeoutMs,
        ...options,
      })
      .pipe(
        this.sessionFailure,
        map((response) => decodeEnvelope(response, guard)),
      );
  }
}
