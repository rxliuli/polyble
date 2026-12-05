import { describe, expect, it } from 'vitest'
import {
  canonicalUUID,
  formatUuidForDisplay,
  normalizeCoreBluetoothUUID,
  PolyBLEBluetoothUUID,
} from '@/lib/uuid'

describe('PolyBLEBluetoothUUID', () => {
  it('canonicalizes 16-bit and 32-bit integer aliases', () => {
    expect(canonicalUUID(0x180f)).toBe('0000180f-0000-1000-8000-00805f9b34fb')
    expect(canonicalUUID(0x3800)).toBe('00003800-0000-1000-8000-00805f9b34fb')
    expect(canonicalUUID(0x12345678)).toBe('12345678-0000-1000-8000-00805f9b34fb')
    expect(PolyBLEBluetoothUUID.canonicalUUID(0)).toBe('00000000-0000-1000-8000-00805f9b34fb')
  })

  it('rejects out-of-range or non-integer aliases', () => {
    expect(() => canonicalUUID(-1)).toThrow(TypeError)
    expect(() => canonicalUUID(0x1_0000_0000)).toThrow(TypeError)
    expect(() => canonicalUUID(1.5)).toThrow(TypeError)
  })

  it('resolves standard service, characteristic, and descriptor names', () => {
    expect(PolyBLEBluetoothUUID.getService('battery_service')).toBe(
      '0000180f-0000-1000-8000-00805f9b34fb',
    )
    expect(PolyBLEBluetoothUUID.getService('heart_rate')).toBe(
      '0000180d-0000-1000-8000-00805f9b34fb',
    )
    expect(PolyBLEBluetoothUUID.getCharacteristic('battery_level')).toBe(
      '00002a19-0000-1000-8000-00805f9b34fb',
    )
    expect(PolyBLEBluetoothUUID.getCharacteristic('heart_rate_measurement')).toBe(
      '00002a37-0000-1000-8000-00805f9b34fb',
    )
    expect(
      PolyBLEBluetoothUUID.getDescriptor('gatt.client_characteristic_configuration'),
    ).toBe('00002902-0000-1000-8000-00805f9b34fb')
  })

  it('accepts full lowercase 128-bit UUIDs and rejects uppercase or invalid names', () => {
    const edifier = '48093801-1a48-11e9-ab14-d663bd873d93'
    expect(PolyBLEBluetoothUUID.getService(edifier)).toBe(edifier)
    expect(() => PolyBLEBluetoothUUID.getService(edifier.toUpperCase())).toThrow(TypeError)
    expect(() => PolyBLEBluetoothUUID.getService('180f')).toThrow(TypeError)
    expect(() => PolyBLEBluetoothUUID.getService('nonexistent_service')).toThrow(TypeError)
  })

  it('normalizes CoreBluetooth 4-char, 8-char, and uppercase UUIDs', () => {
    expect(normalizeCoreBluetoothUUID('180F')).toBe('0000180f-0000-1000-8000-00805f9b34fb')
    expect(normalizeCoreBluetoothUUID('00003800')).toBe('00003800-0000-1000-8000-00805f9b34fb')
    expect(normalizeCoreBluetoothUUID('48093801-1A48-11E9-AB14-D663BD873D93')).toBe(
      '48093801-1a48-11e9-ab14-d663bd873d93',
    )
  })

  it('formats UUIDs cleanly for picker display', () => {
    expect(formatUuidForDisplay('0000180f-0000-1000-8000-00805f9b34fb')).toBe('battery service')
    expect(formatUuidForDisplay('00003800-0000-1000-8000-00805f9b34fb')).toBe('0x3800')
    expect(formatUuidForDisplay('48093801-1a48-11e9-ab14-d663bd873d93')).toBe('48093801…')
  })
})
