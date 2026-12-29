import {
  afterNextRender,
  Component,
  ElementRef,
  inject,
  Injector,
  signal,
  viewChild,
} from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { AccessSession } from '../../../../core/access/access-session';

@Component({
  selector: 'app-owner-account',
  imports: [ReactiveFormsModule],
  templateUrl: './owner-account.html',
  styleUrl: './owner-account.scss',
})
export class OwnerAccount {
  readonly access = inject(AccessSession);
  readonly changePassword = signal(false);
  private readonly builder = inject(FormBuilder).nonNullable;
  private readonly injector = inject(Injector);
  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');
  private readonly currentField = viewChild<ElementRef<HTMLInputElement>>('current');

  readonly form = this.builder.group({
    account: ['', [Validators.required, Validators.pattern(/^[a-z][a-z0-9_-]{0,31}$/)]],
    current: ['', [Validators.required, Validators.maxLength(128)]],
    password: this.builder.control({ value: '', disabled: true }, [
      Validators.required,
      Validators.minLength(15),
      Validators.maxLength(128),
    ]),
    confirmation: this.builder.control({ value: '', disabled: true }, [Validators.required]),
  });

  open() {
    this.form.reset({ account: this.access.session()?.account ?? '' });
    this.setPasswordChange(false);
    this.access.ownerError.set('');
    this.dialog().nativeElement.showModal();
  }

  close(event?: Event) {
    event?.preventDefault();
    if (!this.access.busy()) this.dialog().nativeElement.close();
  }

  clear() {
    this.form.reset();
    this.setPasswordChange(false);
    this.access.ownerError.set('');
  }

  setPasswordChange(value: boolean) {
    this.changePassword.set(value);
    const { password, confirmation } = this.form.controls;
    for (const control of [password, confirmation]) {
      if (value) control.enable();
      else control.reset({ value: '', disabled: true });
    }
  }

  passwordsDiffer() {
    const { password, confirmation } = this.form.controls;
    return this.changePassword() && !!confirmation.value && confirmation.value !== password.value;
  }

  canSave() {
    const changed = this.form.controls.account.value !== this.access.session()?.account;
    return (
      !this.access.busy() &&
      this.form.valid &&
      !this.passwordsDiffer() &&
      (changed || this.changePassword())
    );
  }

  async save() {
    if (!this.canSave()) return;
    const { account, current, password } = this.form.getRawValue();
    const saved = await this.access.changeOwner(
      account,
      current,
      this.changePassword() ? password : undefined,
    );
    if (saved) this.clear();
    else {
      this.form.controls.current.reset();
      afterNextRender(
        () => {
          if (this.dialog().nativeElement.open) this.currentField()?.nativeElement.focus();
        },
        { injector: this.injector },
      );
    }
  }
}
