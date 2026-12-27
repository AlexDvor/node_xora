import { computed, effect, inject, Injectable, signal, untracked } from '@angular/core';
import { dashboardTopic, type Sections } from '../api/current';
import { MonitorStream } from '../realtime/monitor-stream';
import {
  alertMetrics,
  type AlertMetric,
  type NotificationRules,
} from '../settings/notification-rules';
import { Preferences } from '../settings/preferences';
import { AccessSession } from '../access/access-session';
import { evaluateAlert, initialAlertState, interrupt, type AlertState } from './alert-evaluation';

interface MetricNotice {
  metric: AlertMetric;
  active: boolean;
  value: number;
  source: 'linux' | 'mock';
}

// Collector cadence for the existing Sample contract. WS can deliver less often.
const cadenceSeconds: Record<AlertMetric, number> = { cpu: 2, memory: 2, disks: 10 };
function gapLimit(metric: AlertMetric, deliverySeconds: number) {
  return 2000 * Math.max(cadenceSeconds[metric], deliverySeconds);
}

function percentage(sections: Sections, metric: AlertMetric) {
  switch (metric) {
    case 'cpu':
      return sections.cpu.data?.totalPercent ?? null;
    case 'memory':
      return sections.memory.data?.usedPercent ?? null;
    case 'disks': {
      const disk = sections.disks.data;
      return disk?.mountPoint === '/' ? disk.usedPercent : null;
    }
  }
}

@Injectable({ providedIn: 'root' })
export class ServerNotifications {
  private readonly preferences = inject(Preferences);
  private readonly stream = inject(MonitorStream);
  private readonly access = inject(AccessSession);
  private readonly enabled = computed(
    () =>
      this.access.allowed() &&
      alertMetrics.some((metric) => this.preferences.notificationRules()[metric]),
  );
  private readonly topicFailed = signal(false);
  private readonly states = signal<Record<AlertMetric, AlertState>>({
    cpu: initialAlertState,
    memory: initialAlertState,
    disks: initialAlertState,
  });
  private readonly messages = signal<MetricNotice[]>([]);
  private rules: NotificationRules = {};

  readonly latest = this.states.asReadonly();
  readonly notices = computed(() => (this.preferences.options().showAlerts ? this.messages() : []));
  readonly channel = computed(() => {
    if (!this.enabled()) return 'Off';
    if (!this.preferences.seconds()) return 'Paused';
    if (this.stream.status() === 'offline') return 'Offline';
    if (this.topicFailed()) return 'Unavailable';
    return this.stream.status() === 'connected' ? 'Live' : 'Waiting for stream';
  });

  constructor() {
    if (this.access.enabled) {
      effect(() => {
        if (this.access.allowed()) return;
        this.states.set({
          cpu: initialAlertState,
          memory: initialAlertState,
          disks: initialAlertState,
        });
        this.messages.set([]);
        this.topicFailed.set(false);
      });
    }
    effect(() => {
      const rules = this.preferences.notificationRules();
      untracked(() => this.applyRules(rules));
    });

    effect((onCleanup) => {
      if (!this.enabled()) return;
      this.topicFailed.set(false);

      const subscription = untracked(() =>
        this.stream.watch(dashboardTopic).subscribe((frame) => {
          if ('ack' in frame) {
            this.topicFailed.set(false);
            this.interruptAll('waiting');
          } else if ('error' in frame) {
            this.topicFailed.set(true);
            this.interruptAll('unavailable');
          } else {
            const seconds = this.preferences.seconds();
            if (seconds && this.stream.status() === 'connected') {
              this.topicFailed.set(false);
              this.accept(frame.sections, seconds);
            }
          }
        }),
      );
      onCleanup(() => subscription.unsubscribe());
    });

    effect((onCleanup) => {
      const seconds = this.preferences.seconds();
      if (!this.enabled() || !seconds) return;
      const timer = setInterval(() => {
        const now = performance.now();
        for (const metric of alertMetrics) {
          const state = this.states()[metric];
          if (state.reading && now - state.reading.received > gapLimit(metric, seconds)) {
            this.setState(metric, interrupt(state, 'unavailable'));
          }
        }
      }, seconds * 1000);
      onCleanup(() => clearInterval(timer));
    });

    effect(() => {
      const status = this.stream.status();
      const seconds = this.preferences.seconds();
      if (status !== 'connected' || !seconds) untracked(() => this.interruptAll('waiting'));
    });
  }

  dismiss(metric: AlertMetric) {
    this.messages.update((messages) => messages.filter((message) => message.metric !== metric));
  }

  private applyRules(rules: NotificationRules) {
    for (const metric of alertMetrics) {
      if (this.rules[metric] === rules[metric]) continue;
      this.setState(metric, initialAlertState);
      this.dismiss(metric);
    }
    this.rules = rules;
  }

  private accept(sections: Sections, seconds: number) {
    const received = performance.now();
    for (const metric of alertMetrics) {
      const rule = this.rules[metric];
      if (!rule) continue;

      const previous = this.states()[metric];
      const next = evaluateAlert(
        previous,
        rule,
        sections[metric],
        percentage(sections, metric),
        received,
        gapLimit(metric, seconds),
      );
      this.setState(metric, next);
      if (previous.active !== next.active && next.reading) {
        const { value, source } = next.reading;
        this.messages.update((messages) => [
          ...messages.filter((message) => message.metric !== metric),
          ...(next.active || this.preferences.options().notifyRecovery
            ? [{ metric, active: next.active, value, source }]
            : []),
        ]);
      }
    }
  }

  private interruptAll(status: 'waiting' | 'unavailable') {
    for (const metric of alertMetrics) {
      this.setState(metric, interrupt(this.states()[metric], status));
    }
  }

  private setState(metric: AlertMetric, state: AlertState) {
    this.states.update((current) =>
      current[metric] === state ? current : { ...current, [metric]: state },
    );
  }
}
