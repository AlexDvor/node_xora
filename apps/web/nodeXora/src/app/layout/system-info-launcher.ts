import { Injectable } from '@angular/core';
import { Subject } from 'rxjs';

@Injectable({ providedIn: 'root' })
export class SystemInfoLauncher {
  private readonly requests = new Subject<void>();
  readonly requested = this.requests.asObservable();
  open() {
    this.requests.next();
  }
}
