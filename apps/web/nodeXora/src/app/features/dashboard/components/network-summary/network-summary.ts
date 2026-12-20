import { Component, input, computed, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { Sections } from '../../../../core/api/current';
import { quality } from '../../../../shared/format';

@Component({
  selector: 'app-network-summary',
  host: { class: 'panel' },
  imports: [RouterLink],
  templateUrl: './network-summary.html',
  styleUrl: './network-summary.scss',
})
export class NetworkSummary {
  readonly network = input.required<Sections['network']>();
  readonly quality = quality;
  readonly name = computed(() => {
    const data = this.network().data;
    return (
      data?.interfaces.find((i) => i.id === data.currentAddress?.interfaceId)?.name ??
      'Unknown interface'
    );
  });
  readonly result = signal<{ address: string; message: string } | null>(null);
  async copy(address: string) {
    try {
      await navigator.clipboard.writeText(address);
      this.result.set({ address, message: 'Address copied' });
    } catch {
      this.result.set({
        address,
        message: 'Clipboard unavailable. Select the address to copy it.',
      });
    }
  }
}
