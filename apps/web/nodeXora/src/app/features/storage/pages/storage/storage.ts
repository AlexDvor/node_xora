import { Component } from '@angular/core';
import { ResourceHeader } from '../../../../shared/ui/resource-header/resource-header';
import { resourceState } from '../../../../core/api/resource-state';
@Component({ selector: 'app-storage', imports: [ResourceHeader], templateUrl: './storage.html' })
export class StoragePage {
  readonly state = resourceState('system.disks');
  size(bytes: number) {
    return (bytes / 1024 ** 3).toLocaleString('en', { maximumFractionDigits: 2 }) + ' GiB';
  }
}
