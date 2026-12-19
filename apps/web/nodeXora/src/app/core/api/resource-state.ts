import { DestroyRef, Injectable, inject, signal } from '@angular/core';
import { Subject, switchMap, catchError, of, startWith, map } from 'rxjs';
import { HttpApi, readFailure } from './http-api';
import { endpoints, Readings, Topic, readingGuard } from './current';
import { Sample } from './resources';
import { MonitorStream } from '../realtime/monitor-stream';
import { Preferences } from '../settings/preferences';

type SnapshotRevision = {
  streamId: string;
  sequence: number;
  sections: Record<string, Sample<unknown>>;
};

type Reading = Sample<unknown> | SnapshotRevision;
export function shouldReplace(last: Reading | null, next: Reading): boolean {
  if (!last || next.streamId !== last.streamId) return true;
  if (next.sequence !== last.sequence) return next.sequence > last.sequence;
  if ('sections' in next) {
    if (!('sections' in last)) return true;
    return Object.keys(next.sections).some((key) =>
      shouldReplace(last.sections[key] ?? null, next.sections[key]),
    );
  }
  return 'sections' in last || next.quality !== last.quality || next.reason !== last.reason;
}

function openResource<K extends Topic>(
  topic: K,
  api: HttpApi,
  stream: MonitorStream,
  preferences: Preferences,
) {
  const sample = signal<Readings[K] | null>(null);
  const failed = signal<string | null>(null);
  const reload = new Subject<void>();
  let revision = 0;
  let acknowledged: string | undefined;

  function accept(value: Readings[K]) {
    const last = sample();
    if (last?.streamId === value.streamId && value.sequence < last.sequence) return;
    if ('sections' in value || shouldReplace(last, value)) sample.set(value);
    stream.lastUpdate.set({
      source: 'sections' in value ? value.sections.info.source : value.source,
      at: Date.now(),
    });
    failed.set(null);
  }

  const requests = reload
    .pipe(
      startWith(undefined),
      switchMap(() => {
        const baseline = revision;
        return api.get(endpoints[topic], readingGuard(topic)).pipe(
          map((value) => ({ value, baseline, error: null })),
          catchError((error: unknown) => of({ value: null, baseline, error: readFailure(error) })),
        );
      }),
    )
    .subscribe(({ value, baseline, error }) => {
      if (revision !== baseline) return;
      if (!value) return failed.set(error);
      if (
        preferences.seconds() &&
        stream.status() !== 'offline' &&
        acknowledged &&
        value.streamId !== acknowledged
      )
        return;
      accept(value);
    });

  const live = stream.watch(topic).subscribe((event) => {
    if ('ack' in event) {
      acknowledged = event.ack;
      const last = sample();
      if (last && last.streamId !== acknowledged) {
        revision++;
        sample.set(null);
        failed.set(null);
      }
      return;
    }
    if ('error' in event) {
      revision++;
      failed.set(event.error);
      return;
    }
    revision++;
    accept(event);
  });

  return {
    consumers: 0,
    state: {
      sample: sample.asReadonly(),
      failed: failed.asReadonly(),
      refresh: () => reload.next(),
      seconds: preferences.seconds,
      status: stream.status,
    },
    close() {
      requests.unsubscribe();
      live.unsubscribe();
      reload.complete();
    },
  };
}

@Injectable({ providedIn: 'root' })
class ResourceRegistry {
  private readonly api = inject(HttpApi);
  private readonly stream = inject(MonitorStream);
  private readonly preferences = inject(Preferences);
  // Current topics each map to one fixed GET without query parameters.
  private readonly active = new Map<Topic, ReturnType<typeof openResource>>();

  acquire<K extends Topic>(topic: K, owner: DestroyRef) {
    let entry = this.active.get(topic) as ReturnType<typeof openResource<K>> | undefined;
    if (!entry) {
      entry = openResource(topic, this.api, this.stream, this.preferences);
      this.active.set(topic, entry);
    }
    entry.consumers++;
    owner.onDestroy(() => {
      if (--entry.consumers) return;
      this.active.delete(topic);
      entry.close();
    });
    return entry.state;
  }
}

export function resourceState<K extends Topic>(topic: K) {
  return inject(ResourceRegistry).acquire(topic, inject(DestroyRef));
}
