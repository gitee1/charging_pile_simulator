import { computed, reactive } from 'vue'

export interface Snapshot { readonly revision: number; readonly piles: readonly { readonly id: string }[] }
type Result<T> = { ok: true; value: T } | { ok: false; error: { message: string } }
type EmptyRequest = Record<string, never>
type RendererApi = { bootstrap(request: EmptyRequest): Promise<Result<unknown>>; getSnapshot(request: EmptyRequest): Promise<Result<unknown>>; subscribe(request: EmptyRequest, callback?: (snapshot: unknown) => void): Promise<Result<{ subscriptionId: string }>>; unsubscribe(request: { subscriptionId: string }): Promise<unknown> }

export function createAppStore(api: RendererApi = window.ykc as unknown as RendererApi) {
  const state = reactive<{ snapshot: Snapshot; selectedPileId: string | null; subscriptionId: string | null }>({ snapshot: { revision: 0, piles: [] }, selectedPileId: null, subscriptionId: null })
  let stopRequested = false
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
    async start() {
      stopRequested = false
      if (state.subscriptionId) return state.subscriptionId
      const bootstrap = await api.bootstrap({}); if (bootstrap.ok) { const value = bootstrap.value as { snapshot?: Snapshot }; mergeSnapshot(value.snapshot ?? value as unknown as Snapshot) }
      const initial = await api.getSnapshot({}); if (initial.ok) mergeSnapshot(initial.value as Snapshot)
      const result = await api.subscribe({}, (snapshot) => mergeSnapshot(snapshot as Snapshot))
      if (result.ok) { state.subscriptionId = result.value.subscriptionId; if (stopRequested) { const id = state.subscriptionId; state.subscriptionId = null; await api.unsubscribe({ subscriptionId: id }) } }
      return state.subscriptionId
    },
    async stop() { stopRequested = true; if (state.subscriptionId) { const id = state.subscriptionId; state.subscriptionId = null; await api.unsubscribe({ subscriptionId: id }) } },
    isSubscribed: computed(() => state.subscriptionId !== null),
  }
}

export type AppStore = ReturnType<typeof createAppStore>
