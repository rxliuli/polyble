import { describe, expect, it } from 'vitest'
import {
  extractHardwareScanServices,
  matchesPeripheral,
  normalizeRequestDeviceOptions,
} from '@/lib/filters'
import { bytesToBase64, type DiscoveredPeripheral } from '@/lib/protocol'

describe('normalizeRequestDeviceOptions', () => {
  it('enforces W3C mutual exclusion and non-empty rules', () => {
    expect(() => normalizeRequestDeviceOptions(undefined)).toThrow(TypeError)
    expect(() => normalizeRequestDeviceOptions({})).toThrow(TypeError)
    expect(() =>
      normalizeRequestDeviceOptions({ acceptAllDevices: true, filters: [{ name: 'A' }] }),
    ).toThrow(TypeError)
    expect(() => normalizeRequestDeviceOptions({ filters: [] })).toThrow(TypeError)
    expect(() => normalizeRequestDeviceOptions({ filters: [{}] })).toThrow(TypeError)
    expect(() => normalizeRequestDeviceOptions({ filters: [{ namePrefix: '' }] })).toThrow(
      TypeError,
    )
    expect(() =>
      normalizeRequestDeviceOptions({
        acceptAllDevices: true,
        exclusionFilters: [{ name: 'Bad' }],
      }),
    ).toThrow(TypeError)
    expect(() =>
      normalizeRequestDeviceOptions({
        filters: [
          {
            manufacturerData: [
              {
                companyIdentifier: 0x004c,
                dataPrefix: new Uint8Array([1, 2]),
                mask: new Uint8Array([0xff]),
              },
            ],
          },
        ],
      }),
    ).toThrow(TypeError)
  })

  it('normalizes filters and computes union of allowedServices', () => {
    const normalized = normalizeRequestDeviceOptions({
      filters: [{ namePrefix: 'EDIFIER' }, { services: [0x3800, 'battery_service'] }],
      optionalServices: ['48093801-1a48-11e9-ab14-d663bd873d93', 0x0d03],
    })

    expect(normalized.acceptAllDevices).toBe(false)
    expect(normalized.allowedServices).toContain('00003800-0000-1000-8000-00805f9b34fb')
    expect(normalized.allowedServices).toContain('0000180f-0000-1000-8000-00805f9b34fb')
    expect(normalized.allowedServices).toContain('48093801-1a48-11e9-ab14-d663bd873d93')
    expect(normalized.allowedServices).toContain('00000d03-0000-1000-8000-00805f9b34fb')
    // Because one filter uses namePrefix without services, hardware scan must stay broad
    expect(extractHardwareScanServices(normalized)).toBeUndefined()
  })

  it('extracts hardware scan services when every filter specifies services', () => {
    const normalized = normalizeRequestDeviceOptions({
      filters: [{ services: [0x3800] }, { services: ['heart_rate'] }],
    })
    expect(extractHardwareScanServices(normalized)).toEqual([
      '00003800-0000-1000-8000-00805f9b34fb',
      '0000180d-0000-1000-8000-00805f9b34fb',
    ])
  })
})

describe('matchesPeripheral', () => {
  const edifierHeadset: DiscoveredPeripheral = {
    id: 'AA-BB-CC',
    name: 'EDIFIER W820NB',
    rssi: -52,
    serviceUuids: ['3800'],
    manufacturerData: [
      {
        companyIdentifier: 0x058e,
        dataBase64: bytesToBase64(new Uint8Array([0xaa, 0x12, 0x34])),
      },
    ],
    serviceData: {
      '180F': bytesToBase64(new Uint8Array([0x5a])),
    },
  }

  it('matches namePrefix, exact name, services, manufacturerData, and serviceData', () => {
    const byPrefix = normalizeRequestDeviceOptions({ filters: [{ namePrefix: 'EDIFIER' }] })
    expect(matchesPeripheral(edifierHeadset, byPrefix)).toBe(true)

    const byService = normalizeRequestDeviceOptions({ filters: [{ services: [0x3800] }] })
    expect(matchesPeripheral(edifierHeadset, byService)).toBe(true)

    const byMfgMask = normalizeRequestDeviceOptions({
      filters: [
        {
          manufacturerData: [
            {
              companyIdentifier: 0x058e,
              dataPrefix: new Uint8Array([0xaa, 0x10]),
              mask: new Uint8Array([0xff, 0xf0]),
            },
          ],
        },
      ],
    })
    expect(matchesPeripheral(edifierHeadset, byMfgMask)).toBe(true)

    const byServiceData = normalizeRequestDeviceOptions({
      filters: [
        {
          serviceData: [
            {
              service: 'battery_service',
              dataPrefix: new Uint8Array([0x5a]),
            },
          ],
        },
      ],
    })
    expect(matchesPeripheral(edifierHeadset, byServiceData)).toBe(true)
  })

  it('applies exclusionFilters cleanly', () => {
    const opts = normalizeRequestDeviceOptions({
      filters: [{ namePrefix: 'EDIFIER' }],
      exclusionFilters: [{ name: 'EDIFIER W820NB' }],
    })
    expect(matchesPeripheral(edifierHeadset, opts)).toBe(false)
  })
})
