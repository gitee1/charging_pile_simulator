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
  candidate?: Buffer
  discarded: Buffer
}

export type FrameStreamResult = DecodedFrameResult | InvalidFrameResult

function invalid(
  code: 'BAD_START' | 'DATA_LENGTH',
  message: string,
  discarded: Buffer,
  candidate?: Buffer,
): InvalidFrameResult {
  const result: InvalidFrameResult = {
    ok: false,
    error: new FrameValidationError(code, message),
    discarded: Buffer.from(discarded),
  }
  if (candidate !== undefined) {
    result.candidate = Buffer.from(candidate)
  }
  return result
}

export class FrameStreamDecoder {
  private pending = Buffer.alloc(0)

  private discardUntilNextStart(): Buffer {
    const nextStart = this.pending.indexOf(FRAME_START, 1)
    const discardLength = nextStart === -1 ? this.pending.length : nextStart
    const discarded = Buffer.from(this.pending.subarray(0, discardLength))
    this.pending = this.pending.subarray(discardLength)
    return discarded
  }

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
        const candidate = Buffer.from(this.pending.subarray(0, 2))
        const discarded = this.discardUntilNextStart()
        results.push(
          invalid(
            'DATA_LENGTH',
            'Discarded a frame start with an invalid data length',
            discarded,
            candidate,
          ),
        )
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
        results.push({
          ok: false,
          error,
          candidate: wire,
          discarded: this.discardUntilNextStart(),
        })
      }
    }

    return results
  }
}
