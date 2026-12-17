import { computed, reactive } from 'vue'

export interface Snapshot { readonly revision: number; readonly piles: readonly ({ readonly id: string; readonly [key: string]: unknown })[] }
type Result<T> = { ok: true; value: T } | { ok: false; error: { message: string } }
type EmptyRequest = Record<string, never>
type RendererApi = { bootstrap(request: EmptyRequest): Promise<Result<unknown>>; getSnapshot(request: EmptyRequest): Promise<Result<unknown>>; subscribe(request: EmptyRequest, callback?: (event: unknown) => void): Promise<Result<{ subscriptionId: string }>>; unsubscribe(request: { subscriptionId: string }): Promise<unknown> }

export function createAppStore(api: RendererApi = window.ykc as unknown as RendererApi) {
  const state = reactive<{ snapshot: Snapshot; selectedPileId: string | null; subscriptionId: string | null }>({ snapshot: { revision: 0, piles: [] }, selectedPileId: null, subscriptionId: null })
  let generation = 0
  let startFlight: { generation: number; promise: Promise<string | null> } | null = null
  const mergeSnapshot = (snapshot: Snapshot) => {
    if (snapshot.revision <= state.snapshot.revision) return false
    const selected = state.selectedPileId
    state.snapshot = { revision: snapshot.revision, piles: snapshot.piles.map((pile) => ({ ...pile })) }
    state.selectedPileId = selected && snapshot.piles.some((pile) => pile.id === selected) ? selected : snapshot.piles[0]?.id ?? null
    return true
  }
  const handleSubscriptionEvent = (event: unknown) => {
    const snapshot = event && typeof event === 'object' && 'snapshot' in event ? (event as { snapshot: unknown }).snapshot : event
    if (snapshot && typeof snapshot === 'object' && 'revision' in snapshot) mergeSnapshot(snapshot as Snapshot)
  }
  return {
    get revision() { return state.snapshot.revision },
    get selectedPileId() { return state.selectedPileId },
    get piles() { return state.snapshot.piles.map((pile) => ({ ...pile })) },
    mergeSnapshot,
    selectPile(id: string | null) { state.selectedPileId = id },
    async start() {
      if (state.subscriptionId) return state.subscriptionId
      if (startFlight) return startFlight.promise
      const currentGeneration = ++generation
      const promise = (async () => {
        const bootstrap = await api.bootstrap({}); if (generation === currentGeneration && bootstrap.ok) { const value = bootstrap.value as { snapshot?: Snapshot }; mergeSnapshot(value.snapshot ?? value as unknown as Snapshot) }
        const initial = await api.getSnapshot({}); if (generation === currentGeneration && initial.ok) mergeSnapshot(initial.value as Snapshot)
        const result = await api.subscribe({}, (event) => { if (generation === currentGeneration) handleSubscriptionEvent(event) })
        if (!result.ok) return null
        const id = result.value.subscriptionId
        if (generation !== currentGeneration) { await api.unsubscribe({ subscriptionId: id }); return null }
        state.subscriptionId = id
        return id
      })()
      startFlight = { generation: currentGeneration, promise }
      try { return await promise } finally { if (startFlight?.generation === currentGeneration) startFlight = null }
    },
    async stop() { generation++; startFlight = null; if (state.subscriptionId) { const id = state.subscriptionId; state.subscriptionId = null; await api.unsubscribe({ subscriptionId: id }) } },
    isSubscribed: computed(() => state.subscriptionId !== null),
  }
}

export type AppStore = ReturnType<typeof createAppStore>
