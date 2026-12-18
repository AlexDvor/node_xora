import { Injectable, signal } from '@angular/core';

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

  set(seconds: number) {
    if (!valid(seconds)) return;
    this.value.set(seconds);
    try {
      localStorage.setItem(key, String(seconds));
      this.persistent.set(true);
    } catch {
      this.persistent.set(false);
    }
  }
  private read() {
    try {
      const raw = localStorage.getItem(key);
      if (raw && valid(Number(raw))) return Number(raw);
    } catch {
      this.persistent.set(false);
    }
    return 5;
  }
}
