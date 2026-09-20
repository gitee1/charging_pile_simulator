import { Buffer } from 'node:buffer'

import {
  TWO_WHEEL_MIN_LEN,
  TWO_WHEEL_SOP,
  decodeTwoWheelFrame,
  type DecodedTwoWheelFrame,
  type TwoWheelFrameError,
} from './two-wheel-frame'

export type TwoWheelStreamResult =
  | { readonly ok: true; readonly frame: DecodedTwoWheelFrame; readonly wire: Buffer }
  | { readonly ok: false; readonly error: TwoWheelFrameError; readonly candidate: Buffer }

export class TwoWheelStreamDecoder {
  private buffer = Buffer.alloc(0)

  push(chunk: Buffer): TwoWheelStreamResult[] {
    if (!Buffer.isBuffer(chunk) || chunk.length === 0) return []
    this.buffer = Buffer.concat([this.buffer, chunk])
    const results: TwoWheelStreamResult[] = []
    for (;;) {
      const sop = this.buffer.indexOf(TWO_WHEEL_SOP)
      if (sop < 0) {
        this.buffer = Buffer.alloc(0)
        break
      }
      if (sop > 0) this.buffer = this.buffer.subarray(sop)
      if (this.buffer.length < 2) break
      const total = this.buffer[1] + 2
      if (this.buffer[1] < TWO_WHEEL_MIN_LEN) {
        const candidate = Buffer.from(this.buffer.subarray(0, 2))
        this.buffer = this.buffer.subarray(1)
        try { decodeTwoWheelFrame(candidate) } catch (error) {
          results.push({ ok: false, error: error as TwoWheelFrameError, candidate })
        }
        continue
      }
      if (this.buffer.length < total) break
      const candidate = Buffer.from(this.buffer.subarray(0, total))
      this.buffer = this.buffer.subarray(total)
      try {
        const frame = decodeTwoWheelFrame(candidate)
        results.push({ ok: true, frame, wire: candidate })
      } catch (error) {
        results.push({ ok: false, error: error as TwoWheelFrameError, candidate })
      }
    }
    return results
  }

  reset(): void { this.buffer = Buffer.alloc(0) }
}
