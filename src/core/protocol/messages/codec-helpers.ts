import { Buffer } from 'node:buffer'

import { decodeBcd, encodeBcd } from '../bytes'
import {
  assertBodyLength,
  assertEnum,
  decodeField,
  type MessageCodec,
} from '../message-types'

export function decodeBcdField<T>(
  body: Buffer,
  offset: number,
  bytes: number,
  field: string,
  construct: (value: string) => T,
): T {
  return decodeField(field, () =>
    construct(decodeBcd(body.subarray(offset, offset + bytes))),
  )
}

export function encodeBcdField(
  value: string,
  bytes: number,
  field: string,
): Buffer {
  return decodeField(field, () => encodeBcd(value, bytes))
}

export function enumValue<T extends number>(
  value: number,
  accepted: readonly T[],
  field: string,
): T {
  assertEnum(value, accepted, field)
  return value as T
}

export function exactBodyCodec<T>(
  type: number,
  length: number,
  operations: {
    decode(body: Buffer): T
    encode(message: T): Buffer
  },
): MessageCodec<T> {
  return {
    type,
    decode(body) {
      assertBodyLength(body, length)
      return operations.decode(body)
    },
    encode(message) {
      return decodeField('message', () => {
        const body = operations.encode(message)
        assertBodyLength(body, length)
        return body
      })
    },
  }
}
