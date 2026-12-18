import { inject, Service } from '@angular/core';
import { Observable } from 'rxjs';
import { environment } from '../../../../environments/environment';
import { HttpClient } from '@angular/common/http';

interface HealthResponse {
  data: {
    status: 'ok';
  };
}

@Service()
export class HealthApiService {
  private readonly httpClient: HttpClient = inject(HttpClient);
  private readonly baseUrl = environment.apiBaseUrl;

  getHealth(): Observable<HealthResponse> {
    return this.httpClient.get<HealthResponse>(`${this.baseUrl}/health`);
  }
}
