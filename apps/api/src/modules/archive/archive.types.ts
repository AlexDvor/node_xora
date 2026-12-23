export const minute = 60_000;
export const retention = 7 * 24 * 60 * minute;
export const pageMinutes = 360;
export interface ArchiveQuery {
  series: string;
  from: string;
  to: string;
}
export interface Range {
  series: string;
  from: number;
  to: number;
}
export interface Aggregate {
  series: string;
  minute: number;
  stream: string;
  sum: number;
  count: number;
  min: number;
  max: number;
  partial: boolean;
}
export interface ArchivePoint {
  time: number;
  streamId: string;
  count: number;
  min: number;
  max: number;
  mean: number;
  partial: boolean;
}
export type Command =
  { type: 'read'; range: Range } | { type: 'write'; rows: Aggregate[] } | { type: 'close' };
export interface Reply {
  id: number;
  points?: ArchivePoint[];
  failed?: boolean;
}
