import {
  base64ToUint8Array,
  bufferSourceToUint8Array,
  bytesToBase64,
  type DiscoveredPeripheral,
  type NormalizedDataFilter,
  type NormalizedManufacturerFilter,
  type NormalizedRequestDeviceOptions,
  type NormalizedScanFilter,
  type NormalizedServiceDataFilter,
} from './protocol'
import { normalizeCoreBluetoothUUID, PolyBLEBluetoothUUID, type BluetoothUUIDInput } from './uuid'

export interface WebBluetoothDataFilterInit {
  dataPrefix?: BufferSource
  mask?: BufferSource
}

export interface WebBluetoothManufacturerDataFilterInit extends WebBluetoothDataFilterInit {
  companyIdentifier: number
}

export interface WebBluetoothServiceDataFilterInit extends WebBluetoothDataFilterInit {
  service: BluetoothUUIDInput
}

export interface WebBluetoothLEScanFilterInit {
  services?: BluetoothUUIDInput[]
  name?: string
  namePrefix?: string
  manufacturerData?: WebBluetoothManufacturerDataFilterInit[]
  serviceData?: WebBluetoothServiceDataFilterInit[]
}

export interface WebBluetoothRequestDeviceOptions {
  filters?: WebBluetoothLEScanFilterInit[]
  exclusionFilters?: WebBluetoothLEScanFilterInit[]
  optionalServices?: BluetoothUUIDInput[]
  optionalManufacturerData?: number[]
  acceptAllDevices?: boolean
}

function normalizeDataFilter(init: WebBluetoothDataFilterInit): NormalizedDataFilter {
  const result: NormalizedDataFilter = {}
  let prefixBytes: Uint8Array | undefined
  let maskBytes: Uint8Array | undefined

  if (init.dataPrefix !== undefined) {
    prefixBytes = bufferSourceToUint8Array(init.dataPrefix)
    result.dataPrefix = bytesToBase64(prefixBytes)
  }
  if (init.mask !== undefined) {
    maskBytes = bufferSourceToUint8Array(init.mask)
    if (!prefixBytes) {
      throw new TypeError("Filter 'mask' cannot be provided without 'dataPrefix'.")
    }
    if (maskBytes.length !== prefixBytes.length) {
      throw new TypeError("Filter 'mask' must have the same length as 'dataPrefix'.")
    }
    result.mask = bytesToBase64(maskBytes)
  }
  return result
}

function normalizeScanFilter(filter: WebBluetoothLEScanFilterInit): NormalizedScanFilter {
  if (!filter || typeof filter !== 'object') {
    throw new TypeError('Each filter must be an object.')
  }

  const normalized: NormalizedScanFilter = {}
  let hasCriteria = false

  if (filter.services !== undefined) {
    if (!Array.isArray(filter.services) || filter.services.length === 0) {
      throw new TypeError("'services' filter member must be a non-empty array.")
    }
    normalized.services = filter.services.map((s) => PolyBLEBluetoothUUID.getService(s))
    hasCriteria = true
  }

  if (filter.name !== undefined) {
    normalized.name = String(filter.name)
    hasCriteria = true
  }

  if (filter.namePrefix !== undefined) {
    const prefix = String(filter.namePrefix)
    if (prefix.length === 0) {
      throw new TypeError("'namePrefix' filter member must be a non-empty string.")
    }
    normalized.namePrefix = prefix
    hasCriteria = true
  }

  if (filter.manufacturerData !== undefined) {
    if (!Array.isArray(filter.manufacturerData) || filter.manufacturerData.length === 0) {
      throw new TypeError("'manufacturerData' filter member must be a non-empty array.")
    }
    normalized.manufacturerData = filter.manufacturerData.map((entry): NormalizedManufacturerFilter => {
      if (
        typeof entry.companyIdentifier !== 'number' ||
        !Number.isInteger(entry.companyIdentifier) ||
        entry.companyIdentifier < 0 ||
        entry.companyIdentifier > 0xffff
      ) {
        throw new TypeError('Invalid companyIdentifier in manufacturerData filter.')
      }
      return {
        companyIdentifier: entry.companyIdentifier,
        ...normalizeDataFilter(entry),
      }
    })
    hasCriteria = true
  }

  if (filter.serviceData !== undefined) {
    if (!Array.isArray(filter.serviceData) || filter.serviceData.length === 0) {
      throw new TypeError("'serviceData' filter member must be a non-empty array.")
    }
    normalized.serviceData = filter.serviceData.map((entry): NormalizedServiceDataFilter => {
      const service = PolyBLEBluetoothUUID.getService(entry.service)
      return {
        service,
        ...normalizeDataFilter(entry),
      }
    })
    hasCriteria = true
  }

  if (!hasCriteria) {
    throw new TypeError('A filter must restrict the devices in some way.')
  }

  return normalized
}

export function normalizeRequestDeviceOptions(
  options?: WebBluetoothRequestDeviceOptions,
): NormalizedRequestDeviceOptions {
  if (!options || typeof options !== 'object') {
    throw new TypeError(
      "Failed to execute 'requestDevice' on 'Bluetooth': 1 argument required, but only 0 present.",
    )
  }

  const acceptAllDevices = Boolean(options.acceptAllDevices)
  const hasFilters = options.filters !== undefined
  const hasExclusions = options.exclusionFilters !== undefined

  if (acceptAllDevices && hasFilters) {
    throw new TypeError(
      "Failed to execute 'requestDevice' on 'Bluetooth': 'acceptAllDevices' cannot be used together with 'filters'.",
    )
  }
  if (!acceptAllDevices && !hasFilters) {
    throw new TypeError(
      "Failed to execute 'requestDevice' on 'Bluetooth': Either 'filters' should be present or 'acceptAllDevices' should be true, but not both.",
    )
  }
  if (acceptAllDevices && hasExclusions) {
    throw new TypeError(
      "Failed to execute 'requestDevice' on 'Bluetooth': 'exclusionFilters' cannot be used with 'acceptAllDevices'.",
    )
  }

  let filters: NormalizedScanFilter[] = []
  if (hasFilters) {
    if (!Array.isArray(options.filters) || options.filters.length === 0) {
      throw new TypeError(
        "Failed to execute 'requestDevice' on 'Bluetooth': 'filters' member must be non-empty to find any devices.",
      )
    }
    filters = options.filters.map(normalizeScanFilter)
  }

  let exclusionFilters: NormalizedScanFilter[] = []
  if (hasExclusions) {
    if (!Array.isArray(options.exclusionFilters) || options.exclusionFilters.length === 0) {
      throw new TypeError(
        "Failed to execute 'requestDevice' on 'Bluetooth': 'exclusionFilters' member must be non-empty.",
      )
    }
    exclusionFilters = options.exclusionFilters.map(normalizeScanFilter)
  }

  const optionalServices = (options.optionalServices ?? []).map((s) =>
    PolyBLEBluetoothUUID.getService(s),
  )

  const allowedSet = new Set<string>(optionalServices)
  for (const filter of filters) {
    for (const svc of filter.services ?? []) {
      allowedSet.add(svc)
    }
  }

  return {
    acceptAllDevices,
    filters,
    exclusionFilters,
    optionalServices,
    allowedServices: Array.from(allowedSet),
  }
}

function matchesDataPrefix(dataBase64: string, filter: NormalizedDataFilter): boolean {
  if (!filter.dataPrefix) return true
  const data = base64ToUint8Array(dataBase64)
  const prefix = base64ToUint8Array(filter.dataPrefix)
  if (data.length < prefix.length) return false
  const mask = filter.mask ? base64ToUint8Array(filter.mask) : null

  for (let i = 0; i < prefix.length; i++) {
    const m = mask ? mask[i] : 0xff
    if ((data[i] & m) !== (prefix[i] & m)) {
      return false
    }
  }
  return true
}

export function matchesSingleFilter(
  peripheral: DiscoveredPeripheral,
  filter: NormalizedScanFilter,
): boolean {
  const advertisedNames = [peripheral.name, peripheral.localName].filter(
    (v): v is string => typeof v === 'string' && v.length > 0,
  )

  if (filter.name !== undefined) {
    if (!advertisedNames.includes(filter.name)) return false
  }

  if (filter.namePrefix !== undefined) {
    if (!advertisedNames.some((n) => n.startsWith(filter.namePrefix!))) return false
  }

  if (filter.services !== undefined) {
    const advertised = new Set(peripheral.serviceUuids.map(normalizeCoreBluetoothUUID))
    for (const required of filter.services) {
      if (!advertised.has(required)) return false
    }
  }

  if (filter.manufacturerData !== undefined) {
    const mfg = peripheral.manufacturerData ?? []
    for (const req of filter.manufacturerData) {
      const matched = mfg.some(
        (entry) =>
          entry.companyIdentifier === req.companyIdentifier &&
          matchesDataPrefix(entry.dataBase64, req),
      )
      if (!matched) return false
    }
  }

  if (filter.serviceData !== undefined) {
    const svcData = peripheral.serviceData ?? {}
    const normalizedSvcData = new Map<string, string>()
    for (const [k, v] of Object.entries(svcData)) {
      normalizedSvcData.set(normalizeCoreBluetoothUUID(k), v)
    }
    for (const req of filter.serviceData) {
      const payload = normalizedSvcData.get(req.service)
      if (payload === undefined || !matchesDataPrefix(payload, req)) {
        return false
      }
    }
  }

  return true
}

export function matchesPeripheral(
  peripheral: DiscoveredPeripheral,
  options: NormalizedRequestDeviceOptions,
): boolean {
  if (!options.acceptAllDevices) {
    const matched = options.filters.some((f) => matchesSingleFilter(peripheral, f))
    if (!matched) return false
  }

  if (options.exclusionFilters.length > 0) {
    const excluded = options.exclusionFilters.some((f) => matchesSingleFilter(peripheral, f))
    if (excluded) return false
  }

  return true
}

/**
 * Extracts service UUIDs that can safely be passed to CoreBluetooth's
 * `scanForPeripherals(withServices:)`.
 * Returns `undefined` when scanning must remain broad (e.g. `acceptAllDevices`,
 * or any filter without a `services` constraint like `namePrefix`).
 */
export function extractHardwareScanServices(
  options: NormalizedRequestDeviceOptions,
): string[] | undefined {
  if (options.acceptAllDevices || options.filters.length === 0) {
    return undefined
  }
  const allHaveServices = options.filters.every(
    (f) => Array.isArray(f.services) && f.services.length > 0,
  )
  if (!allHaveServices) {
    return undefined
  }
  const union = new Set<string>()
  for (const f of options.filters) {
    for (const s of f.services ?? []) {
      union.add(s)
    }
  }
  return Array.from(union)
}
