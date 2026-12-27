import { computed, Injectable, signal } from '@angular/core';
import {
  AlertMetric,
  AlertRule,
  alertMetrics,
  isAlertRule,
  NotificationRules,
} from './notification-rules';

export const accents = ['Violet', 'Ocean', 'Mint'] as const;
export const interfaceScales = [90, 100, 110] as const;
export const graphWindows = [1, 5, 15] as const;
export const pageSizes = [10, 25, 50] as const;
export const startPages = [
  'dashboard',
  'processes',
  'storage',
  'network',
  'services',
  'logs',
] as const;
const defaults = {
  accent: 'Violet' as (typeof accents)[number],
  compact: false,
  lastInterval: 5,
  disconnect: true,
  recovery: true,
  scale: 100 as (typeof interfaceScales)[number],
  startPage: 'dashboard' as (typeof startPages)[number],
  collapseSidebar: false,
  reduceMotion: false,
  learningHints: true,
  graphWindow: 15 as (typeof graphWindows)[number],
  sampleTime: true,
  pageSize: 10 as (typeof pageSizes)[number],
  clock24: true,
  utc: false,
  decimalStorage: false,
  showAlerts: true,
  notifyRecovery: true,
};
type Display = typeof defaults;
const displayKey = 'nodexora.display';
const key = 'nodexora.refreshSeconds';
const rulesKey = 'nodexora.notificationRules';
export const intervals = [2, 5, 10, 30] as const;
function valid(value: number) {
  return value === 0 || intervals.some((item) => item === value);
}

@Injectable({ providedIn: 'root' })
export class Preferences {
  readonly persistent = signal(true);
  readonly recovered = signal(false);
  private readonly value = signal(this.read());
  readonly seconds = this.value.asReadonly();

  private readonly display = signal(this.readDisplay());
  readonly options = this.display.asReadonly();
  readonly timeFormat = computed(() => (this.display().clock24 ? 'HH:mm:ss' : 'h:mm:ss a'));
  readonly dateTimeFormat = computed(() => 'MMM d, y, ' + this.timeFormat());
  readonly timeZone = computed(() => (this.display().utc ? 'UTC' : undefined));
  private readonly rules = signal(this.readRules());
  readonly notificationRules = this.rules.asReadonly();

  setNotificationRule(metric: AlertMetric, rule: AlertRule | null) {
    if (rule !== null && !isAlertRule(rule)) return;
    const saved = this.rules()[metric];
    if (
      rule === null
        ? !saved
        : saved?.threshold === rule.threshold &&
          saved.recovery === rule.recovery &&
          saved.seconds === rule.seconds
    )
      return;
    this.rules.update((current) => {
      const next = { ...current };
      if (rule) next[metric] = rule;
      else delete next[metric];
      return next;
    });
    this.save();
  }

  update(change: Partial<Display>) {
    this.display.update((old) => ({ ...old, ...change }));
    this.save();
  }
  reset() {
    this.display.set(defaults);
    this.rules.set({});
    this.set(5);
  }

  private readRules(): NotificationRules {
    let stored: string | null;
    try {
      stored = localStorage.getItem(rulesKey);
    } catch {
      this.persistent.set(false);
      return {};
    }

    if (stored === null) return {};
    try {
      const raw: unknown = JSON.parse(stored);
      if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
        const values = raw as Record<string, unknown>;
        const rules: NotificationRules = {};
        for (const metric of alertMetrics) {
          const value = values[metric];
          if (isAlertRule(value)) rules[metric] = value;
          else if (metric in values) this.recovered.set(true);
        }
        return rules;
      }
    } catch {
      // Bad JSON does not mean that browser storage is disabled.
    }
    this.recovered.set(true);
    return {};
  }
  private readDisplay(): Display {
    let stored: string | null;
    try {
      stored = localStorage.getItem(displayKey);
    } catch {
      this.persistent.set(false);
      return defaults;
    }
    if (stored === null) return defaults;
    try {
      const raw: unknown = JSON.parse(stored);
      if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
        const values = raw as Record<string, unknown>;
        const display = {
          accent: accents.find((a) => a === values['accent']) ?? defaults.accent,
          compact: values['compact'] === true,
          lastInterval:
            intervals.find((n) => n === values['lastInterval']) ?? defaults.lastInterval,
          disconnect: values['disconnect'] !== false,
          recovery: values['recovery'] !== false,
          scale: interfaceScales.find((n) => n === values['scale']) ?? defaults.scale,
          startPage: startPages.find((page) => page === values['startPage']) ?? defaults.startPage,
          collapseSidebar: values['collapseSidebar'] === true,
          reduceMotion: values['reduceMotion'] === true,
          learningHints: values['learningHints'] !== false,
          graphWindow:
            graphWindows.find((n) => n === values['graphWindow']) ?? defaults.graphWindow,
          sampleTime: values['sampleTime'] !== false,
          pageSize: pageSizes.find((n) => n === values['pageSize']) ?? defaults.pageSize,
          clock24: values['clock24'] !== false,
          utc: values['utc'] === true,
          decimalStorage: values['decimalStorage'] === true,
          showAlerts: values['showAlerts'] !== false,
          notifyRecovery: values['notifyRecovery'] !== false,
        };
        if (
          Object.entries(display).some(
            ([field, value]) => field in values && values[field] !== value,
          )
        )
          this.recovered.set(true);
        return display;
      }
    } catch {
      // Bad JSON does not mean that browser storage is disabled.
    }
    this.recovered.set(true);
    return defaults;
  }
  toggleUpdates() {
    const active = this.seconds();
    if (active) this.display.update((old) => ({ ...old, lastInterval: active }));
    this.set(active ? 0 : this.options().lastInterval);
  }
  set(seconds: number) {
    if (!valid(seconds)) return;
    this.value.set(seconds);
    if (seconds && seconds !== this.options().lastInterval)
      this.display.update((old) => ({ ...old, lastInterval: seconds }));
    this.save();
  }
  private save() {
    try {
      localStorage.setItem(key, String(this.seconds()));
      localStorage.setItem(displayKey, JSON.stringify(this.display()));
      localStorage.setItem(rulesKey, JSON.stringify(this.rules()));
      this.persistent.set(true);
      this.recovered.set(false);
    } catch {
      this.persistent.set(false);
    }
  }
  private read() {
    try {
      const raw = localStorage.getItem(key);
      if (raw !== null) {
        const seconds = Number(raw);
        if (String(seconds) === raw && valid(seconds)) return seconds;
        this.recovered.set(true);
      }
    } catch {
      this.persistent.set(false);
    }
    return 5;
  }
}
