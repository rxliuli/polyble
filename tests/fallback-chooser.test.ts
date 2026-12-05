import { describe, expect, it, vi } from 'vitest'
import { FallbackChooserController } from '@/lib/fallback-chooser'

describe('FallbackChooserController', () => {
  it('mounts closed shadow DOM host cleanly and forwards cancel/close lifecycle', () => {
    const onSelect = vi.fn()
    const onCancel = vi.fn()
    const onRescan = vi.fn()

    // Patch showModal/close if happy-dom does not implement HTMLDialogElement methods fully
    if (typeof HTMLDialogElement !== 'undefined' && !HTMLDialogElement.prototype.showModal) {
      HTMLDialogElement.prototype.showModal = function () {
        this.setAttribute('open', '')
      }
      HTMLDialogElement.prototype.close = function (val?: string) {
        if (val !== undefined) this.returnValue = val
        this.removeAttribute('open')
        this.dispatchEvent(new Event('close'))
      }
    }

    const chooser = new FallbackChooserController({ onSelect, onCancel, onRescan })
    chooser.open(
      {
        requestId: 'req-1',
        origin: 'https://example.com',
        scanning: true,
        filterSummary: '0x0D03',
        filteredOutCount: 0,
        filteredOutExamples: [],
        devices: [
          {
            id: 'dev-1',
            name: 'EDIFIER XS3',
            rssi: -50,
            serviceUuids: ['00000d03-0000-1000-8000-00805f9b34fb'],
          },
        ],
      },
      'poweredOn',
    )

    const host = document.querySelector('[data-polyble-chooser="true"]')
    expect(host).not.toBeNull()
    // Closed shadow root must not be accessible from page JS
    expect(host?.shadowRoot).toBeNull()

    chooser.close('req-1')
    expect(document.querySelector('[data-polyble-chooser="true"]')).toBeNull()
    expect(onCancel).not.toHaveBeenCalled()
  })
})
