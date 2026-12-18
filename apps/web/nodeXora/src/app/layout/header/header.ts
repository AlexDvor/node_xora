import { Component, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ServerState } from '../../core/api/server-state';
@Component({
  selector: 'app-header',
  imports: [RouterLink],
  templateUrl: './header.html',
  styleUrl: './header.scss',
})
export class Header {
  protected readonly server = inject(ServerState);
  protected readonly health = this.server.health;
}
