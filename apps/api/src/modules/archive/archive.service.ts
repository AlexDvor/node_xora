import { Worker } from 'node:worker_threads';
import { AppError } from '../../common/errors/app-error.js';
import {
  minute,
  pageMinutes,
  retention,
  type ArchiveQuery,
  type Aggregate,
  type Command,
  type Reply,
} from './archive.types.js';
import type { HistoryPoint, MetricsCollector } from '../metrics/collector.service.js';

function unavailable() {
  return new AppError('ARCHIVE_UNAVAILABLE', 'Archive temporarily unavailable', 503);
}
// Five fixed series and up to 64 sensors from the shared collector.
const batchSize = 5 + 64;
export class ArchiveService {
  private readonly buckets = new Map<string, Aggregate>();
  private readonly pending = new Map<number, (reply: Reply) => void>();
  private worker?: Worker;
  private timer?: NodeJS.Timeout;
  private serial = 0;
  private readonly started = Math.floor(Date.now() / minute) * minute;
  constructor(
    private readonly file: string,
    private readonly warn: () => void,
  ) {}
  start(collector: MetricsCollector) {
    collector.on('historyPoint', (series: string, p: HistoryPoint) =>
      this.record(series, p, collector.streamId),
    );
    this.timer = setInterval(() => void this.flush().catch(this.warn), 5000);
    this.timer.unref();
  }
  record(series: string, p: HistoryPoint, stream: string) {
    if (
      !['cpu', 'memory', 'swap', 'rx', 'tx'].includes(series) &&
      !/^temperature:[^,\s]+$/.test(series)
    )
      return;
    if (series.length > 1024) return;
    const time = Math.floor(Date.parse(p.collectedAt) / minute) * minute;
    if (!Number.isFinite(time)) return;
    const key = time + ':' + series;
    let row = this.buckets.get(key);
    if (!row) {
      if (this.buckets.size >= 3 * batchSize) return;
      row = {
        series,
        minute: time,
        stream,
        count: 0,
        sum: 0,
        min: Infinity,
        max: -Infinity,
        partial: time === this.started,
      };
      this.buckets.set(key, row);
    }
    if (p.quality !== 'ok') row.partial = true;
    if (p.value === null || !Number.isFinite(p.value) || !['ok', 'partial'].includes(p.quality)) {
      row.partial = true;
      return;
    }
    row.count++;
    row.sum += p.value;
    row.min = Math.min(row.min, p.value);
    row.max = Math.max(row.max, p.value);
  }
  private connect() {
    const source = import.meta.url.endsWith('.ts') ? './archive.worker.ts' : './archive.worker.js';
    const worker = new Worker(new URL(source, import.meta.url), {
      workerData: { file: this.file, keep: retention },
      execArgv: [],
    });
    worker.on('message', (reply: Reply) => this.pending.get(reply.id)?.(reply));
    worker.on('error', this.warn);
    worker.on('exit', () => {
      if (this.worker !== worker) return;
      this.worker = undefined;
      for (const [id, finish] of this.pending) finish({ id, failed: true });
    });
    return worker;
  }
  private async send(command: Command) {
    if (command.type === 'read' && this.pending.size >= 8) throw unavailable();
    if (this.pending.size >= 12) throw unavailable();
    const worker = (this.worker ??= this.connect());
    const id = ++this.serial;
    return new Promise<Reply>((resolve, reject) => {
      const timeout = setTimeout(() => {
        // Never grow the worker queue if storage stops responding.
        void worker.terminate();
        finish({ id, failed: true });
      }, 3500);
      const finish = (reply: Reply) => {
        clearTimeout(timeout);
        this.pending.delete(id);
        if (reply.failed) reject(unavailable());
        else resolve(reply);
      };
      this.pending.set(id, finish);
      try {
        worker.postMessage({ id, command });
      } catch {
        finish({ id, failed: true });
      }
    });
  }
  private lastFlush = -1;
  async flush(final = false) {
    const now = Math.floor(Date.now() / minute) * minute;
    if (!final && now === this.lastFlush) return;
    this.lastFlush = now;
    const rows: Aggregate[] = [];
    for (const [key, row] of this.buckets) {
      if (!final && row.minute >= now) continue;
      this.buckets.delete(key);
      if (row.count) rows.push({ ...row, partial: row.partial || row.minute >= now });
    }
    for (let i = 0; i < Math.max(rows.length, 1); i += batchSize)
      await this.send({ type: 'write', rows: rows.slice(i, i + batchSize) });
  }
  async read(query: ArchiveQuery) {
    const from = Date.parse(query.from),
      to = Date.parse(query.to);
    if (
      !Number.isFinite(from) ||
      !Number.isFinite(to) ||
      from < 0 ||
      from % minute ||
      to % minute ||
      from >= to ||
      to - from > retention ||
      to > Date.now()
    )
      throw new AppError(
        'INVALID_ARCHIVE_RANGE',
        'Use closed minute boundaries up to seven days apart',
        400,
      );
    const end = Math.min(to, from + pageMinutes * minute);
    const result = await this.send({
      type: 'read',
      range: { series: query.series, from, to: end },
    }).catch(() => {
      throw unavailable();
    });
    return {
      series: query.series,
      from: new Date(from).toISOString(),
      to: new Date(end).toISOString(),
      nextFrom: end < to ? new Date(end).toISOString() : null,
      points: result.points ?? [],
    };
  }
  async close() {
    clearInterval(this.timer);
    try {
      await this.flush(true);
      await this.send({ type: 'close' });
    } catch {
      this.warn();
    } finally {
      await this.worker?.terminate();
    }
  }
}
