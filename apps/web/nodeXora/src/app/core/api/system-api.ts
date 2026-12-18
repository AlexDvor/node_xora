import { inject, Injectable } from '@angular/core';
import { HttpApi } from './http-api';

import { isHealth, isHost } from './decoders';
export interface Host {
  hostname: string;
  os: { id: string | null; name: string | null; version: string | null };
  collectedAt: string;
  physicalCoreCount: number | null;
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
    return this.api.get('/health', isHealth);
  }
  info() {
    return this.api.get('/system/info', isHost);
  }
}
