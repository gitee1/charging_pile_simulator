import { IPC_OPERATION_CHANNELS } from './channels'
import { errorResult, parseRequest, type Operation } from '../../shared/ipc-contract'

export interface IpcMainLike {
  handle(channel: string, listener: (event: unknown, request: unknown) => unknown): void
  removeHandler(channel: string): void
}
export interface AppServicePort { execute(operation: Operation, request: unknown): Promise<unknown> }

export function registerIpcHandlers(ipcMain: IpcMainLike, service: AppServicePort): () => void {
  const registered: string[] = []
  for (const operation of Object.keys(IPC_OPERATION_CHANNELS) as Operation[]) {
    const channel = IPC_OPERATION_CHANNELS[operation]
    ipcMain.handle(channel, async (_event, input) => {
      const parsed = parseRequest(operation, input)
      if (!parsed.ok) return parsed
      try { return await service.execute(operation, parsed.value) }
      catch (error) {
        const source = error instanceof Error ? error : new Error(String(error))
        const code = typeof error === 'object' && error && 'code' in error && typeof error.code === 'string' ? error.code : 'OPERATION_FAILED'
        const details = typeof error === 'object' && error && 'details' in error ? (error as { details?: unknown }).details : undefined
        return errorResult(operation, code, '操作失败', { diagnostic: source.message, ...(details && typeof details === 'object' ? details : {}) })
      }
    })
    registered.push(channel)
  }
  return () => { for (const channel of registered) ipcMain.removeHandler(channel) }
}
