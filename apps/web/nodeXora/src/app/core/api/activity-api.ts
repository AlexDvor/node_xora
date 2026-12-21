import { Injectable, inject } from '@angular/core';
import { HttpParams } from '@angular/common/http';
import { HttpApi } from './http-api';
import { Unit, serviceUnit, processPage } from './current';

export type Sort = 'cpuPercent' | 'rssBytes' | 'name' | 'pid';
export interface ProcessQuery {
  sort: Sort;
  direction: 'asc' | 'desc';
  search: string;
  uid: string;
  cursor?: string;
}
export function isRunning(unit: Unit) {
  return unit.activeState === 'active' && unit.subState === 'running';
}
export function validUnit(name: string) {
  return name.length <= 256 && /^[A-Za-z0-9_.@:-]+\.service$/.test(name);
}

@Injectable({ providedIn: 'root' })
export class ActivityApi {
  private readonly api = inject(HttpApi);
  processes({ sort, direction, uid, search, cursor }: ProcessQuery) {
    let params = new HttpParams({ fromObject: { sort, direction, limit: 25 } });
    if (search) params = params.set('search', search);
    if (uid) params = params.set('uid', uid);
    if (cursor) params = params.set('cursor', cursor);
    return this.api.get('/processes', processPage, params);
  }
  detail({ name, scope }: Pick<Unit, 'name' | 'scope'>) {
    if (!validUnit(name)) throw new Error('Unsupported service name');
    return this.api.get(
      '/services/' + encodeURIComponent(name),
      (v): v is Unit => serviceUnit(v) && v.name === name && v.scope === scope,
      new HttpParams({ fromObject: { scope } }),
    );
  }
}
