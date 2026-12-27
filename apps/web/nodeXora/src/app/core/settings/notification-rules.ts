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
  return invalidRuleField(value as Partial<AlertRule>) === null;
}

export function invalidRuleField({ threshold, recovery, seconds }: Partial<AlertRule>) {
  if (typeof threshold !== 'number' || !(threshold > 0 && threshold <= 100)) return 'threshold';
  if (typeof recovery !== 'number' || !(recovery >= 0 && recovery < threshold)) return 'recovery';
  if (
    typeof seconds !== 'number' ||
    !Number.isInteger(seconds) ||
    seconds <= 0 ||
    !Number.isSafeInteger(seconds * 1000)
  )
    return 'seconds';
  return null;
}
