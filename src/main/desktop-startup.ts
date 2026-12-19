export interface DesktopCloseable { close(): Promise<void> }
export interface DesktopDestroyable { destroy(): void }

export class DesktopStartupCanceledError extends Error {
  constructor() { super('Desktop startup canceled'); this.name = 'DesktopStartupCanceledError' }
}

export interface DesktopStartupOptions<
  Log extends DesktopCloseable,
  Composition extends DesktopCloseable,
  Service extends DesktopCloseable,
  Window extends DesktopDestroyable,
> {
  readonly signal?: AbortSignal
  readonly openSessionLog: () => Promise<Log>
  readonly createComposition: (log: Log) => Composition | Promise<Composition>
  readonly createService: (log: Log, composition: Composition) => Promise<Service>
  readonly initializeService: (service: Service, composition: Composition) => Promise<void>
  readonly createWindow: (service: Service, composition: Composition) => Window
  readonly prepareWindow: (window: Window, service: Service, composition: Composition) => (() => void) | undefined
  readonly initializeWindow: (window: Window, service: Service) => Promise<void>
  readonly quit: () => void
}

export interface DesktopStartupResult<Composition, Service, Window> {
  readonly composition: Composition
  readonly service: Service
  readonly window: Window
  readonly dispose?: () => void
}

export async function startDesktop<
  Log extends DesktopCloseable,
  Composition extends DesktopCloseable,
  Service extends DesktopCloseable,
  Window extends DesktopDestroyable,
>(options: DesktopStartupOptions<Log, Composition, Service, Window>): Promise<DesktopStartupResult<Composition, Service, Window>> {
  let log: Log | undefined
  let composition: Composition | undefined
  let service: Service | undefined
  let window: Window | undefined
  let dispose: (() => void) | undefined
  try {
    log = await options.openSessionLog()
    throwIfStartupCanceled(options.signal)
    composition = await options.createComposition(log)
    throwIfStartupCanceled(options.signal)
    service = await options.createService(log, composition)
    throwIfStartupCanceled(options.signal)
    await options.initializeService(service, composition)
    throwIfStartupCanceled(options.signal)
    window = options.createWindow(service, composition)
    throwIfStartupCanceled(options.signal)
    dispose = options.prepareWindow(window, service, composition)
    throwIfStartupCanceled(options.signal)
    await waitForWindowInitialization(options.initializeWindow(window, service), options.signal)
    return { composition, service, window, ...(dispose ? { dispose } : {}) }
  } catch (startupFailure) {
    const failures = [startupFailure]
    if (dispose) try { dispose() } catch (error) { failures.push(error) }
    if (window) try { window.destroy() } catch (error) { failures.push(error) }
    if (composition) try { await composition.close() } catch (error) { failures.push(error) }
    if (service) try { await service.close() } catch (error) { failures.push(error) }
    else if (log) try { await log.close() } catch (error) { failures.push(error) }
    if (!(startupFailure instanceof DesktopStartupCanceledError)) {
      try { options.quit() } catch (error) { failures.push(error) }
    }
    if (failures.length === 1) throw startupFailure
    throw new AggregateError(failures, 'Desktop startup and rollback failed', { cause: startupFailure })
  }
}

export interface DesktopShutdownOptions<
  Window extends DesktopDestroyable,
  Composition extends DesktopCloseable,
  Service extends DesktopCloseable,
> {
  readonly cancelStartup?: () => void
  readonly startupFlight?: Promise<unknown>
  readonly dispose?: () => void
  readonly window?: Window
  readonly composition?: Composition
  readonly service?: Service
  readonly quit?: () => void
}

export async function stopDesktop<
  Window extends DesktopDestroyable,
  Composition extends DesktopCloseable,
  Service extends DesktopCloseable,
>(
  options: DesktopShutdownOptions<Window, Composition, Service>,
): Promise<void> {
  const failures: unknown[] = []
  try { options.cancelStartup?.() } catch (error) { failures.push(error) }
  if (options.startupFlight) await Promise.allSettled([options.startupFlight])
  if (options.dispose) try { options.dispose() } catch (error) { failures.push(error) }
  if (options.window) try { options.window.destroy() } catch (error) { failures.push(error) }
  if (options.composition) try { await options.composition.close() } catch (error) { failures.push(error) }
  if (options.service) try { await options.service.close() } catch (error) { failures.push(error) }
  try { options.quit?.() } catch (error) { failures.push(error) }
  if (failures.length === 1) throw failures[0]
  if (failures.length > 1) throw new AggregateError(failures, 'Desktop shutdown failed')
}

function throwIfStartupCanceled(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw cancellationError(signal)
}

async function waitForWindowInitialization(operation: Promise<void>, signal: AbortSignal | undefined): Promise<void> {
  if (!signal) return operation
  throwIfStartupCanceled(signal)
  let onAbort!: () => void
  const canceled = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(cancellationError(signal))
    signal.addEventListener('abort', onAbort, { once: true })
    if (signal.aborted) onAbort()
  })
  try { await Promise.race([operation, canceled]) } finally { signal.removeEventListener('abort', onAbort) }
}

function cancellationError(signal: AbortSignal): DesktopStartupCanceledError {
  return signal.reason instanceof DesktopStartupCanceledError ? signal.reason : new DesktopStartupCanceledError()
}
