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
    try {
      const raw = JSON.parse(localStorage.getItem(displayKey) ?? 'null');
      if (raw)
        return {
          accent: accents.find((a) => a === raw.accent) ?? defaults.accent,
          compact: raw.compact === true,
          lastInterval: intervals.find((value) => value === raw.lastInterval) ?? 5,
          disconnect: raw.disconnect !== false,
          recovery: raw.recovery !== false,
        };
    } catch {
      this.persistent.set(false);
    }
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
    } catch {
      this.persistent.set(false);
    }
  }
  private read() {
    try {
      const raw = localStorage.getItem(key);
      if (raw?.trim() && valid(Number(raw))) return Number(raw);
    } catch {
      this.persistent.set(false);
    }
    return 5;
  }
}
