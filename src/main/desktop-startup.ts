export interface DesktopCloseable { close(): Promise<void> }
export interface DesktopDestroyable { destroy(): void }

export interface DesktopStartupOptions<
  Log extends DesktopCloseable,
  Composition extends DesktopCloseable,
  Service extends DesktopCloseable,
  Window extends DesktopDestroyable,
> {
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
    composition = await options.createComposition(log)
    service = await options.createService(log, composition)
    await options.initializeService(service, composition)
    window = options.createWindow(service, composition)
    dispose = options.prepareWindow(window, service, composition)
    await options.initializeWindow(window, service)
    return { composition, service, window, ...(dispose ? { dispose } : {}) }
  } catch (startupFailure) {
    const failures = [startupFailure]
    if (dispose) try { dispose() } catch (error) { failures.push(error) }
    if (window) try { window.destroy() } catch (error) { failures.push(error) }
    if (composition) try { await composition.close() } catch (error) { failures.push(error) }
    if (service) try { await service.close() } catch (error) { failures.push(error) }
    else if (log) try { await log.close() } catch (error) { failures.push(error) }
    try { options.quit() } catch (error) { failures.push(error) }
    if (failures.length === 1) throw startupFailure
    throw new AggregateError(failures, 'Desktop startup and rollback failed', { cause: startupFailure })
  }
}
