import { Buffer } from 'node:buffer'

export function crc16Modbus(payload: Buffer): Buffer {
  let crc = 0xffff
  for (const byte of payload) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc & 1) !== 0 ? (crc >>> 1) ^ 0xa001 : crc >>> 1
    }
  }

  const result = Buffer.alloc(2)
  result.writeUInt16LE(crc, 0)
  return result
}
