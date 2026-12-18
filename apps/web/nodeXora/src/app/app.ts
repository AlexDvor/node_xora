import { Component, inject } from '@angular/core';
import { AppShell } from './layout/app-shell/app-shell';
import { RouterOutlet } from '@angular/router';
import { HttpClient } from '@angular/common/http';
import { environment } from '../environments/environment';
@Component({
  selector: 'app-root',
  standalone: true,
  imports: [AppShell, RouterOutlet],
  templateUrl: './app.html',
  styleUrl: './app.scss',
})
export class App {
  http = inject(HttpClient);

  constructor() {
    console.log('HttpClient:', this.http);
    console.log('Environment:', environment);
    console.log('API URL:', environment.apiBaseUrl);
    console.log('Health URL:', `${environment.apiBaseUrl}/health`);
  }
}
