import { createServer, type Server, type Socket } from 'node:net'

import { encodeFrame, type DecodedFrame } from '../../src/core/protocol/frame'
import {
  heartbeatResponseCodec,
  loginResponseCodec,
  type GunCode,
  type PileCode,
} from '../../src/core/protocol/messages'
import { FrameStreamDecoder } from '../../src/core/protocol/stream-decoder'

export interface ReceivedFrame extends DecodedFrame {
  readonly socket: Socket
}

interface FrameWaiter {
  readonly resolve: () => void
  readonly reject: (error: Error) => void
  readonly timer: ReturnType<typeof setTimeout>
}

export class FakePlatform {
  private readonly server: Server
  private readonly sockets = new Set<Socket>()
  readonly frames: ReceivedFrame[] = []
  readonly rawChunks: Buffer[] = []
  autoLogin = true
  autoHeartbeat = true
  loginResult: 0 | 1 = 0
  private readonly waiters = new Set<FrameWaiter>()

  get connectionCount(): number {
    return this.sockets.size
  }

  constructor() {
    this.server = createServer((socket) => {
      this.sockets.add(socket)
      const decoder = new FrameStreamDecoder()
      socket.on('error', () => undefined)
      socket.on('close', () => this.sockets.delete(socket))
      socket.on('data', (chunk) => {
        this.rawChunks.push(Buffer.from(chunk))
        for (const result of decoder.push(chunk)) {
          if (!result.ok) continue
          const received = { ...result.frame, socket }
          this.frames.push(received)
          this.handle(received)
          for (const waiter of this.waiters) {
            clearTimeout(waiter.timer)
            waiter.resolve()
          }
          this.waiters.clear()
        }
      })
    })
  }

  async listen(): Promise<number> {
    await new Promise<void>((resolve, reject) => {
      this.server.once('error', reject)
      this.server.listen(0, '127.0.0.1', () => resolve())
    })
    const address = this.server.address()
    if (!address || typeof address === 'string') throw new Error('No TCP address')
    return address.port
  }

  async waitForFrames(count: number, timeoutMs = 1_000): Promise<readonly ReceivedFrame[]> {
    const deadline = Date.now() + timeoutMs
    while (this.frames.length < count) {
      const remaining = deadline - Date.now()
      if (remaining <= 0) throw new Error(`Timed out waiting for ${count} frames`)
      await new Promise<void>((resolve, reject) => {
        const waiter: FrameWaiter = {
          resolve,
          reject,
          timer: setTimeout(() => {
            this.waiters.delete(waiter)
            reject(new Error('frame timeout'))
          }, remaining),
        }
        this.waiters.add(waiter)
      })
    }
    return this.frames
  }

  async waitForType(
    type: number,
    predicate: (frame: ReceivedFrame) => boolean = () => true,
    timeoutMs = 1_000,
  ): Promise<ReceivedFrame> {
    const deadline = Date.now() + timeoutMs
    while (true) {
      const frame = this.frames.find((candidate) => candidate.type === type && predicate(candidate))
      if (frame) return frame
      const remaining = deadline - Date.now()
      if (remaining <= 0) throw new Error(`Timed out waiting for frame type 0x${type.toString(16)}`)
      await this.waitForFrames(this.frames.length + 1, remaining)
    }
  }

  socketForPile(pileCode: PileCode): Socket {
    const login = this.frames.find(({ type, body }) =>
      type === 0x01 && body.subarray(0, 7).toString('hex') === pileCode)
    if (!login) throw new Error(`No connection for pile ${pileCode}`)
    return login.socket
  }

  async waitForConnections(count: number, timeoutMs = 1_000): Promise<void> {
    const deadline = Date.now() + timeoutMs
    while (this.sockets.size < count) {
      const remaining = deadline - Date.now()
      if (remaining <= 0) throw new Error(`Timed out waiting for ${count} connections`)
      await new Promise((resolve) => setTimeout(resolve, Math.min(remaining, 5)))
    }
  }

  send(socket: Socket, sequence: number, type: number, body: Buffer): void {
    socket.write(encodeFrame({ sequence, encryption: 0, type, body }))
  }

  sendRaw(socket: Socket, wire: Buffer): void {
    socket.write(wire)
  }

  drop(socket: Socket): void {
    socket.destroy()
  }

  async close(): Promise<void> {
    for (const waiter of this.waiters) {
      clearTimeout(waiter.timer)
      waiter.reject(new Error('Fake platform closed'))
    }
    this.waiters.clear()
    const sockets = [...this.sockets]
    const closed = sockets.map((socket) => socket.closed
      ? Promise.resolve()
      : new Promise<void>((resolve) => socket.once('close', resolve)))
    for (const socket of sockets) {
      socket.end()
      socket.destroy()
    }
    await Promise.all(closed)
    if (!this.server.listening) return
    await new Promise<void>((resolve, reject) => this.server.close((error) => {
      if (error) reject(error)
      else resolve()
    }))
  }

  private handle(frame: ReceivedFrame): void {
    if (frame.type === 0x01 && this.autoLogin) {
      const pileCode = frame.body.subarray(0, 7).toString('hex') as PileCode
      this.send(
        frame.socket,
        frame.sequence,
        0x02,
        loginResponseCodec.encode({ pileCode, result: this.loginResult }),
      )
    }
    if (frame.type === 0x03 && this.autoHeartbeat) {
      const pileCode = frame.body.subarray(0, 7).toString('hex') as PileCode
      const gunCode = frame.body.subarray(7, 8).toString('hex') as GunCode
      this.send(
        frame.socket,
        frame.sequence,
        0x04,
        heartbeatResponseCodec.encode({ pileCode, gunCode, response: 0 }),
      )
    }
  }
}
