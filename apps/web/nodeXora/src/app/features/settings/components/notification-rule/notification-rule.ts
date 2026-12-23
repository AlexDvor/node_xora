import { DatePipe, DecimalPipe } from '@angular/common';
import { Component, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { form, FormField } from '@angular/forms/signals';
import { ServerNotifications } from '../../../../core/notifications/server-notifications';
import {
  AlertMetric,
  isAlertRule,
  metricLabels,
} from '../../../../core/settings/notification-rules';
import { Preferences } from '../../../../core/settings/preferences';

const stateLabels = {
  waiting: 'Waiting for a fresh reading',
  unavailable: 'Reading unavailable',
  normal: 'Normal',
  pending: 'Confirming high usage',
  active: 'High usage',
};

function numberValue(value: string) {
  const text = value.trim();
  return /^\d+(?:\.\d+)?$/.test(text) ? Number(text) : NaN;
}

@Component({
  selector: 'app-notification-rule',
  imports: [DatePipe, DecimalPipe, FormField],
  templateUrl: './notification-rule.html',
  styleUrl: './notification-rule.scss',
})
export class NotificationRule {
  readonly metric = input.required<AlertMetric>();
  private readonly preferences = inject(Preferences);
  private readonly notifications = inject(ServerNotifications);
  readonly label = computed(() => metricLabels[this.metric()]);
  readonly saved = computed(() => this.preferences.notificationRules()[this.metric()]);
  readonly state = computed(() => this.notifications.latest()[this.metric()]);
  readonly channel = this.notifications.channel;
  readonly status = computed(() => {
    if (!this.saved()) return 'Off';
    const channel = this.channel();
    if (channel !== 'Live') return channel;
    return stateLabels[this.state().status];
  });

  private readonly draft = linkedSignal(() => {
    const rule = this.saved();
    return {
      threshold: rule ? String(rule.threshold) : '',
      recovery: rule ? String(rule.recovery) : '',
      seconds: rule ? String(rule.seconds) : '',
    };
  });
  readonly fields = form(this.draft);
  readonly invalid = signal(false);

  save(event: Event) {
    event.preventDefault();
    const { threshold, recovery, seconds } = this.draft();
    const rule = {
      threshold: numberValue(threshold),
      recovery: numberValue(recovery),
      seconds: numberValue(seconds),
    };
    if (!isAlertRule(rule)) {
      this.invalid.set(true);
      return;
    }

    this.invalid.set(false);
    this.preferences.setNotificationRule(this.metric(), rule);
  }

  disable() {
    this.invalid.set(false);
    this.preferences.setNotificationRule(this.metric(), null);
  }
}
