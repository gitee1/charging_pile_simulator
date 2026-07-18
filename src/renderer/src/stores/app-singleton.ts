import { createAppStore, type AppStore } from './app'
let instance: AppStore | undefined
export function getAppStore(): AppStore | undefined {
  if (!instance && typeof window !== 'undefined' && window.ykc) instance = createAppStore()
  return instance
}
