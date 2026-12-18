import { inject, Injectable } from '@angular/core';
import { HttpApi } from './http-api';

interface Host {
  hostname: string;
  os: { name: string | null; version: string | null };
  architecture: string;
  kernel: string;
  cpuModel: string | null;
  logicalCpuCount: number;
  source: 'linux' | 'mock';
}

@Injectable({ providedIn: 'root' })
export class SystemApi {
  private readonly api = inject(HttpApi);
  health() {
    return this.api.get<{ status: 'ok' }>('/health');
  }
  info() {
    return this.api.get<Host>('/system/info');
  }
}
