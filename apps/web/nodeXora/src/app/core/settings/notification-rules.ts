export const metricLabels = { cpu: 'CPU', memory: 'RAM', disks: 'Root filesystem (/)' } as const;
export type AlertMetric = keyof typeof metricLabels;
export const alertMetrics = Object.keys(metricLabels) as AlertMetric[];

export interface AlertRule {
  threshold: number;
  recovery: number;
  seconds: number;
}

export type NotificationRules = Partial<Record<AlertMetric, AlertRule>>;

export function isAlertRule(value: unknown): value is AlertRule {
  if (!value || typeof value !== 'object') return false;
  const { threshold, recovery, seconds } = value as Partial<AlertRule>;
  return (
    typeof threshold === 'number' &&
    threshold > 0 &&
    threshold <= 100 &&
    typeof recovery === 'number' &&
    recovery >= 0 &&
    recovery < threshold &&
    typeof seconds === 'number' &&
    Number.isInteger(seconds) &&
    seconds > 0 &&
    Number.isSafeInteger(seconds * 1000)
  );
}
