import { Component, inject, viewChild, type ElementRef } from '@angular/core';
import { AccessSession } from '../../../../core/access/access-session';

@Component({
  selector: 'app-sign-in',
  templateUrl: './sign-in.html',
  styleUrl: './sign-in.scss',
})
export class SignIn {
  readonly access = inject(AccessSession);
  private readonly passwordField = viewChild.required<ElementRef<HTMLInputElement>>('password');

  async submit(event: SubmitEvent, account: string) {
    event.preventDefault();
    const field = this.passwordField().nativeElement;
    const password = field.value;
    field.value = '';
    if (!(await this.access.signIn(account.trim(), password))) field.focus();
  }
}
