import { ref } from 'vue'

export type DrawerRequest = { readonly kind: 'scenario' | 'fault'; readonly target: string }
export function createDrawersStore() {
  const current = ref<DrawerRequest | null>(null)
  return { get current() { return current.value }, openScenario(target: string) { current.value = { kind: 'scenario', target } }, openFault(target: string) { current.value = { kind: 'fault', target } }, close() { current.value = null } }
}
export type DrawersStore = ReturnType<typeof createDrawersStore>
export const drawersStore = createDrawersStore()
