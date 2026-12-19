import { keyedRows } from './keyed-rows';
import type { Resources } from '../core/api/resources';
export function routeRows(routes: Resources['routing.routes']['routes']) {
  return keyedRows(routes, (r) => [
    r.family,
    r.table,
    r.destination,
    r.gateway,
    r.interface,
    r.protocol,
    r.metric,
    r.multipath,
  ]).map((r) => ({
    ...r,
    multipath: keyedRows(r.multipath, (h) => [h.interface, h.gateway, h.weight]),
  }));
}
export function isDefault(destination: string) {
  return ['default', '0.0.0.0/0', '::/0'].includes(destination);
}
