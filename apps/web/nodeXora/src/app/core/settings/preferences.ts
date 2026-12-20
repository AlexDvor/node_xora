import { Injectable, signal } from '@angular/core';

export const accents = ['Violet', 'Ocean', 'Mint'] as const;
const defaults = {
  accent: 'Violet' as (typeof accents)[number],
  compact: false,
  lastInterval: 5,
  disconnect: true,
  recovery: true,
};
type Display = typeof defaults;
const displayKey = 'nodexora.display';
const key = 'nodexora.refreshSeconds';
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
  update(change: Partial<Display>) {
    this.display.update((old) => ({ ...old, ...change }));
    this.save();
  }
  reset() {
    this.display.set(defaults);
    this.set(5);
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
