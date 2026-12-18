import { Component, inject } from '@angular/core';
import { Preferences, intervals } from '../../../../core/settings/preferences';
import { ServerState } from '../../../../core/api/server-state';
@Component({ selector: 'app-settings', templateUrl: './settings.html' })
export class SettingsPage {
  readonly preferences = inject(Preferences);
  readonly options = [0, ...intervals];
  readonly server = inject(ServerState);
}
