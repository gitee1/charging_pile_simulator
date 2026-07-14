import { Buffer } from 'node:buffer'

import { decodeFrame, FrameValidationError, type DecodedFrame } from './frame'

const FRAME_START = 0x68
const MIN_DATA_LENGTH = 4
const MAX_DATA_LENGTH = 200
const FRAME_OVERHEAD = 4

// A valid candidate is decoded at 204 bytes, so retained incomplete input is at most 203 bytes.
export const MAX_RETAINED_BYTES = MAX_DATA_LENGTH + FRAME_OVERHEAD - 1

export interface DecodedFrameResult {
  ok: true
  frame: DecodedFrame
  wire: Buffer
}

export interface InvalidFrameResult {
  ok: false
  error: FrameValidationError
  discarded: Buffer
}

export type FrameStreamResult = DecodedFrameResult | InvalidFrameResult

function invalid(code: 'BAD_START' | 'DATA_LENGTH', message: string, discarded: Buffer): InvalidFrameResult {
  return {
    ok: false,
    error: new FrameValidationError(code, message),
    discarded,
  }
}

export class FrameStreamDecoder {
  private pending = Buffer.alloc(0)

  get bufferedBytes(): number {
    return this.pending.length
  }

  push(chunk: Buffer): FrameStreamResult[] {
    if (chunk.length === 0) {
      return []
    }

    this.pending = Buffer.concat([this.pending, chunk])
    const results: FrameStreamResult[] = []

    while (this.pending.length > 0) {
      const startIndex = this.pending.indexOf(FRAME_START)
      if (startIndex === -1) {
        results.push(invalid('BAD_START', 'Discarded bytes before a frame start', this.pending))
        this.pending = Buffer.alloc(0)
        break
      }
      if (startIndex > 0) {
        results.push(
          invalid(
            'BAD_START',
            'Discarded bytes before a frame start',
            this.pending.subarray(0, startIndex),
          ),
        )
        this.pending = this.pending.subarray(startIndex)
      }
      if (this.pending.length < 2) {
        break
      }

      const dataLength = this.pending[1]
      if (dataLength < MIN_DATA_LENGTH || dataLength > MAX_DATA_LENGTH) {
        results.push(
          invalid('DATA_LENGTH', 'Discarded a frame start with an invalid data length', this.pending.subarray(0, 2)),
        )
        this.pending = this.pending.subarray(1)
        continue
      }

      const totalLength = dataLength + FRAME_OVERHEAD
      if (this.pending.length < totalLength) {
        break
      }

      const wire = Buffer.from(this.pending.subarray(0, totalLength))
      try {
        results.push({ ok: true, frame: decodeFrame(wire), wire })
        this.pending = this.pending.subarray(totalLength)
      } catch (error) {
        if (!(error instanceof FrameValidationError)) {
          throw error
        }
        results.push({ ok: false, error, discarded: wire })
        this.pending = this.pending.subarray(1)
      }
    }

    return results
  }
}
