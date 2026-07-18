import { computed, reactive } from 'vue'

export interface Snapshot { readonly revision: number; readonly piles: readonly { readonly id: string }[] }
export interface AppSubscription { subscribe(): Promise<{ subscriptionId: string }>; unsubscribe(id: string): Promise<unknown> }

export function createAppStore(api: AppSubscription) {
  const state = reactive<{ snapshot: Snapshot; selectedPileId: string | null; subscriptionId: string | null }>({ snapshot: { revision: 0, piles: [] }, selectedPileId: null, subscriptionId: null })
  const mergeSnapshot = (snapshot: Snapshot) => {
    if (snapshot.revision <= state.snapshot.revision) return false
    const selected = state.selectedPileId
    state.snapshot = { revision: snapshot.revision, piles: snapshot.piles.map((pile) => ({ ...pile })) }
    state.selectedPileId = selected && snapshot.piles.some((pile) => pile.id === selected) ? selected : snapshot.piles[0]?.id ?? null
    return true
  }
  return {
    get revision() { return state.snapshot.revision },
    get selectedPileId() { return state.selectedPileId },
    get piles() { return state.snapshot.piles.map((pile) => ({ ...pile })) },
    mergeSnapshot,
    selectPile(id: string | null) { state.selectedPileId = id },
    async start() { if (!state.subscriptionId) state.subscriptionId = (await api.subscribe()).subscriptionId; return state.subscriptionId },
    async stop() { if (state.subscriptionId) { const id = state.subscriptionId; state.subscriptionId = null; await api.unsubscribe(id) } },
    isSubscribed: computed(() => state.subscriptionId !== null),
  }
}

export type AppStore = ReturnType<typeof createAppStore>
