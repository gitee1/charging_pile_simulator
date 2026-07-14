import { Buffer } from 'node:buffer'

function assertIntegerWidth(bytes: number): void {
  if (!Number.isInteger(bytes) || bytes < 1 || bytes > 8) {
    throw new RangeError('Field width must be an integer from 1 to 8 bytes')
  }
}

function assertFieldWidth(bytes: number): void {
  if (!Number.isSafeInteger(bytes) || bytes < 1) {
    throw new RangeError('Field width must be a positive integer')
  }
}

export function encodeBcd(value: string, bytes: number): Buffer {
  assertFieldWidth(bytes)
  if (value.length !== bytes * 2 || !/^\d+$/.test(value)) {
    throw new TypeError(`BCD value must contain exactly ${bytes * 2} digits`)
  }

  const result = Buffer.alloc(bytes)
  for (let index = 0; index < bytes; index += 1) {
    const high = Number(value[index * 2])
    const low = Number(value[index * 2 + 1])
    result[index] = (high << 4) | low
  }
  return result
}

export function decodeBcd(buffer: Buffer): string {
  let result = ''
  for (const byte of buffer) {
    const high = byte >> 4
    const low = byte & 0x0f
    if (high > 9 || low > 9) {
      throw new RangeError('BCD buffer contains an invalid nibble')
    }
    result += `${high}${low}`
  }
  return result
}

export function readUIntLE(buffer: Buffer, offset: number, bytes: number): bigint {
  assertIntegerWidth(bytes)
  if (!Number.isInteger(offset) || offset < 0 || offset + bytes > buffer.length) {
    throw new RangeError('Integer field is outside the buffer')
  }

  let value = 0n
  for (let index = 0; index < bytes; index += 1) {
    value |= BigInt(buffer[offset + index]) << BigInt(index * 8)
  }
  return value
}

export function writeUIntLE(value: bigint, bytes: number): Buffer {
  assertIntegerWidth(bytes)
  const limit = 1n << BigInt(bytes * 8)
  if (value < 0n || value >= limit) {
    throw new RangeError(`Value does not fit in ${bytes} bytes`)
  }

  const result = Buffer.alloc(bytes)
  for (let index = 0; index < bytes; index += 1) {
    result[index] = Number((value >> BigInt(index * 8)) & 0xffn)
  }
  return result
}

export function encodeAscii(value: string, bytes: number): Buffer {
  assertFieldWidth(bytes)
  if (value.length > bytes) {
    throw new RangeError(`ASCII value exceeds ${bytes} bytes`)
  }
  for (const character of value) {
    const code = character.charCodeAt(0)
    if (code < 0x20 || code > 0x7e) {
      throw new TypeError('ASCII value must contain only printable characters')
    }
  }

  const result = Buffer.alloc(bytes)
  result.write(value, 0, 'ascii')
  return result
}

export function decodeAscii(buffer: Buffer): string {
  let contentLength = buffer.length
  while (contentLength > 0 && buffer[contentLength - 1] === 0) {
    contentLength -= 1
  }

  for (let index = 0; index < contentLength; index += 1) {
    const byte = buffer[index]
    if (byte < 0x20 || byte > 0x7e) {
      throw new TypeError('ASCII buffer contains invalid data or padding')
    }
  }
  return buffer.subarray(0, contentLength).toString('ascii')
}

function weekday(date: Date): number {
  return date.getDay() === 0 ? 7 : date.getDay()
}

export function encodeCp56Time2a(date: Date): Buffer {
  const year = date.getFullYear()
  if (Number.isNaN(date.getTime()) || year < 2000 || year > 2099) {
    throw new RangeError('CP56Time2a date must be valid and between 2000 and 2099')
  }

  const result = Buffer.alloc(7)
  result.writeUInt16LE(date.getSeconds() * 1000 + date.getMilliseconds(), 0)
  result[2] = date.getMinutes()
  // Date has no explicit protocol SU metadata, so encoding intentionally leaves SU clear.
  result[3] = date.getHours()
  result[4] = (weekday(date) << 5) | date.getDate()
  result[5] = date.getMonth() + 1
  result[6] = year - 2000
  return result
}

export function decodeCp56Time2a(buffer: Buffer): Date {
  if (buffer.length !== 7) {
    throw new RangeError('CP56Time2a value must be exactly 7 bytes')
  }

  const millisecondsWithinMinute = buffer.readUInt16LE(0)
  const minute = buffer[2]
  const hourByte = buffer[3]
  const hour = hourByte & 0x1f
  const day = buffer[4] & 0x1f
  const encodedWeekday = buffer[4] >> 5
  const month = buffer[5] & 0x0f
  const year = buffer[6] & 0x7f

  if ((minute & 0xc0) !== 0 || minute > 59) {
    throw new RangeError('CP56Time2a minute contains reserved bits or is out of range')
  }
  if ((hourByte & 0x60) !== 0 || hour > 23) {
    throw new RangeError('CP56Time2a hour contains reserved bits or is out of range')
  }
  if ((buffer[5] & 0xf0) !== 0 || month < 1 || month > 12) {
    throw new RangeError('CP56Time2a month contains reserved bits or is out of range')
  }
  if ((buffer[6] & 0x80) !== 0 || encodedWeekday < 1 || encodedWeekday > 7 || day < 1) {
    throw new RangeError('CP56Time2a date contains reserved bits or is out of range')
  }
  if (millisecondsWithinMinute > 59_999) {
    throw new RangeError('CP56Time2a milliseconds are out of range')
  }

  const second = Math.floor(millisecondsWithinMinute / 1000)
  const millisecond = millisecondsWithinMinute % 1000
  const result = new Date(2000 + year, month - 1, day, hour, minute, second, millisecond)
  if (
    result.getFullYear() !== 2000 + year ||
    result.getMonth() !== month - 1 ||
    result.getDate() !== day ||
    result.getHours() !== hour ||
    result.getMinutes() !== minute ||
    result.getSeconds() !== second ||
    result.getMilliseconds() !== millisecond ||
    weekday(result) !== encodedWeekday
  ) {
    throw new RangeError('CP56Time2a value is not a valid local date')
  }
  return result
}
