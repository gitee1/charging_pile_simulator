import { describe, expect, it, vi } from 'vitest'

import { DesktopStartupCanceledError, startDesktop, stopDesktop } from '../../../src/main/desktop-startup'

describe('desktop staged startup', () => {
  it('shuts down transferred desktop resources once in ownership order', async () => {
    const calls: string[] = []
    const dispose = vi.fn(() => { calls.push('dispose') })
    const window = { destroy: vi.fn(() => { calls.push('window.destroy') }) }
    const composition = { close: vi.fn(async () => { calls.push('composition.close') }) }
    const service = { close: vi.fn(async () => { calls.push('service.close/log') }) }
    const quit = vi.fn(() => { calls.push('quit') })

    await stopDesktop({ dispose, window, composition, service, quit })

    expect(calls).toEqual(['dispose', 'window.destroy', 'composition.close', 'service.close/log', 'quit'])
    for (const cleanup of [dispose, window.destroy, composition.close, service.close, quit]) {
      expect(cleanup).toHaveBeenCalledOnce()
    }
  })

  it('cancels and settles a pending window initialization before the final quit', async () => {
    const calls: string[] = []
    const controller = new AbortController()
    let initializationStarted!: () => void
    const started = new Promise<void>((resolve) => { initializationStarted = resolve })
    let finishInitialization!: () => void
    const initializationGate = new Promise<void>((resolve) => { finishInitialization = resolve })
    const startup = startDesktop({
      signal: controller.signal,
      openSessionLog: async () => ({ close: async () => { calls.push('log.close') } }),
      createComposition: () => ({ close: async () => { calls.push('composition.close') } }),
      createService: async () => ({ close: async () => { calls.push('service.close/log') } }),
      initializeService: async () => undefined,
      createWindow: () => ({ destroy: () => { calls.push('window.destroy') } }),
      prepareWindow: () => () => { calls.push('dispose') },
      initializeWindow: async () => { initializationStarted(); await initializationGate },
      quit: () => { throw new Error('startup must not quit during external cancellation') },
    })
    await started

    await stopDesktop({
      cancelStartup: () => controller.abort(new DesktopStartupCanceledError()),
      startupFlight: startup,
      quit: () => { calls.push('quit') },
    })

    await expect(startup).rejects.toBeInstanceOf(DesktopStartupCanceledError)
    expect(calls).toEqual(['dispose', 'window.destroy', 'composition.close', 'service.close/log', 'quit'])
    finishInitialization()
  })

  it.each([
    ['composition', 'createComposition'],
    ['service', 'createService'],
    ['service initialization', 'initializeService'],
    ['window creation', 'createWindow'],
    ['window preparation', 'prepareWindow'],
    ['window initialization', 'initializeWindow'],
  ] as const)('rolls back owned resources and quits after %s failure', async (_name, failingStage) => {
    const calls: string[] = []
    const log = { close: vi.fn(async () => { calls.push('log.close') }) }
    const composition = { close: vi.fn(async () => { calls.push('composition.close') }) }
    const service = { close: vi.fn(async () => { calls.push('service.close') }) }
    const window = { destroy: vi.fn(() => { calls.push('window.destroy') }) }
    const dispose = vi.fn(() => { calls.push('dispose') })
    const fail = (stage: string) => { if (failingStage === stage) throw new Error(`${stage} failed`) }

    await expect(startDesktop({
      openSessionLog: async () => { calls.push('log.open'); return log },
      createComposition: () => { fail('createComposition'); calls.push('composition.create'); return composition },
      createService: async () => { fail('createService'); calls.push('service.create'); return service },
      initializeService: async () => { fail('initializeService'); calls.push('service.initialize') },
      createWindow: () => { fail('createWindow'); calls.push('window.create'); return window },
      prepareWindow: () => { fail('prepareWindow'); calls.push('window.prepare'); return dispose },
      initializeWindow: async () => { fail('initializeWindow'); calls.push('window.initialize') },
      quit: () => { calls.push('quit') },
    })).rejects.toThrow(`${failingStage} failed`)

    expect(calls.at(-1)).toBe('quit')
    if (['prepareWindow', 'initializeWindow'].includes(failingStage)) expect(calls).toContain('window.destroy')
    if (['initializeService', 'createWindow', 'prepareWindow', 'initializeWindow'].includes(failingStage)) {
      expect(calls.indexOf('composition.close')).toBeLessThan(calls.indexOf('service.close'))
      expect(log.close).not.toHaveBeenCalled()
    } else {
      expect(log.close).toHaveBeenCalledOnce()
    }
  })

  it('attempts every rollback step and surfaces startup plus cleanup failures', async () => {
    const quit = vi.fn()
    const startupFailure = new Error('window load failed')
    const result = startDesktop({
      openSessionLog: async () => ({ close: async () => undefined }),
      createComposition: () => ({ close: async () => { throw new Error('composition close failed') } }),
      createService: async () => ({ close: async () => { throw new Error('service close failed') } }),
      initializeService: async () => undefined,
      createWindow: () => ({ destroy: () => { throw new Error('window destroy failed') } }),
      prepareWindow: () => () => { throw new Error('dispose failed') },
      initializeWindow: async () => { throw startupFailure },
      quit,
    })

    await expect(result).rejects.toSatisfy((error: unknown) => {
      if (!(error instanceof AggregateError)) return false
      const text = error.errors.map(String).join('\n')
      return [startupFailure.message, 'dispose failed', 'window destroy failed', 'composition close failed', 'service close failed']
        .every((message) => text.includes(message))
    })
    expect(quit).toHaveBeenCalledOnce()
  })
})
