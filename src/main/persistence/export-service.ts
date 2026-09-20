import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { MessageType } from '../../core/protocol/messages'
import { SENSITIVE_FRAME_LAYOUTS, type SessionLog } from './session-log'

export interface ExportBundleOptions {
  readonly destination: string
  readonly config: unknown
  readonly orders: readonly unknown[]
  readonly redactSensitive: boolean
}

export class ExportService {
  constructor(private readonly sessionLog: SessionLog) {}

  async exportBundle(options: ExportBundleOptions): Promise<void> {
    const eventFiles = await this.sessionLog.listFiles('events')
    const frameFiles = await this.sessionLog.listFiles('frames')
    const release = this.sessionLog.leaseFiles([...eventFiles, ...frameFiles])
    try {
      const events = await this.sessionLog.readLines('events', eventFiles)
      const frames = await this.sessionLog.readLines('frames', frameFiles)
      await mkdir(options.destination, { recursive: true })
      const transform = options.redactSensitive ? redact : structuredClone
      await Promise.all([
        writeFile(path.join(options.destination, 'config.json'), `${JSON.stringify(transform(options.config), null, 2)}\n`),
        writeFile(path.join(options.destination, 'orders.json'), `${JSON.stringify(transform(options.orders), null, 2)}\n`),
        writeFile(path.join(options.destination, 'events.csv'), toCsv(transform(events) as Record<string, unknown>[])),
        writeFile(path.join(options.destination, 'frames.txt'), toFrames(frames, options.redactSensitive)),
      ])
    } finally { release() }
  }
}

function redact<T>(value: T): T {
  if (Array.isArray(value)) return value.map((item) => redact(item)) as T
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => {
      if (SENSITIVE_FIELDS.has(key.toLowerCase())) {
        if (typeof item === 'string')
          return [key, `${'*'.repeat(Math.max(0, item.length - 4))}${item.slice(-4)}`]
        return [key, '<redacted>']
      }
      return [key, redact(item)]
    })) as T
  }
  return value
}
const SENSITIVE_FIELDS = new Set([
  'card', 'cardnumber', 'logicalcard', 'physicalcard', 'vin', 'vehiclevin',
])
function csvCell(value: unknown): string {
  const text = typeof value === 'string' ? value : value === undefined ? '' : JSON.stringify(value)
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text
}
function toCsv(records: Record<string, unknown>[]): string {
  const headers = [...new Set(records.flatMap((record) => Object.keys(record)))]
  if (headers.length === 0) return ''
  return `${headers.map(csvCell).join(',')}\r\n${records.map((record) => headers.map((header) => csvCell(record[header])).join(',')).join('\r\n')}\r\n`
}
function toFrames(frames: Record<string, unknown>[], redactSensitive: boolean): string {
  return frames.map((frame) => {
    if (redactSensitive && (frame.type === null || frame.parseResult !== 'OK'))
      throw new Error('Unknown or malformed frame cannot be safely included in a masked export')
    if (redactSensitive) assertMaskedFrameLayout(frame)
    const type = Number(frame.type).toString(16).padStart(2, '0')
    const hex = redactSensitive ? redactFrameHex(String(frame.hex), frame.sensitiveRanges) : frame.hex
    return `${frame.timestamp} ${frame.direction} seq=${frame.sequence} type=0x${type} parse=${frame.parseResult} crc=${frame.crc} hex=${hex} protocol=${frame.protocolFamily ?? 'UNKNOWN'} version=${frame.protocolVersion ?? '--'}`
  }).join('\n') + (frames.length ? '\n' : '')
}

const SENSITIVE_FRAME_TYPES = new Set<number>([
  ...Object.keys(SENSITIVE_FRAME_LAYOUTS).map(Number),
])
const SAFE_FRAME_TYPES = new Set<number>(
  Object.values(MessageType).filter((type) => !SENSITIVE_FRAME_TYPES.has(type)),
)

function assertMaskedFrameLayout(frame: Record<string, unknown>): void {
  const type = Number(frame.type)
  if (SAFE_FRAME_TYPES.has(type)) return
  if (!SENSITIVE_FRAME_TYPES.has(type))
    throw new Error(`Unknown frame type 0x${type.toString(16)} is not in the masked export allowlist`)
  const layout = SENSITIVE_FRAME_LAYOUTS[type]
  const fullFrameLength = String(frame.hex).length / 2
  if (!layout || fullFrameLength < layout.minimumFullFrameLength)
    throw new Error(`Sensitive frame 0x${type.toString(16)} is truncated and cannot be safely masked`)
  if (!Array.isArray(frame.sensitiveRanges))
    throw new Error(`Sensitive frame 0x${type.toString(16)} lacks complete sensitive metadata`)
  const actual = frame.sensitiveRanges as Array<Record<string, unknown>>
  const complete = layout.requiredRanges.every((range) => actual.some((candidate) =>
    candidate.offset === range.offset && candidate.length === range.length && candidate.kind === range.kind))
  if (!complete)
    throw new Error(`Sensitive frame 0x${type.toString(16)} lacks complete sensitive metadata`)
}

function redactFrameHex(hex: string, ranges: unknown): string {
  if (!Array.isArray(ranges)) return hex
  const characters = [...hex]
  for (const candidate of ranges) {
    if (!candidate || typeof candidate !== 'object') continue
    const { offset, length } = candidate as { offset?: unknown; length?: unknown }
    if (!Number.isInteger(offset) || !Number.isInteger(length) || (offset as number) < 0 || (length as number) < 1) continue
    const start = (offset as number) * 2
    const end = Math.min(characters.length, start + (length as number) * 2)
    for (let index = start; index < end; index += 1) characters[index] = '*'
  }
  return characters.join('')
}
