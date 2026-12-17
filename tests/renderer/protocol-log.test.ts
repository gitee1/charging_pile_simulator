import { mount } from '@vue/test-utils'
import ElementPlus from 'element-plus'
import { describe, expect, it, vi } from 'vitest'

import ProtocolDock from '../../src/renderer/src/components/ProtocolDock.vue'
import ProtocolLogTable from '../../src/renderer/src/components/ProtocolLogTable.vue'
import ProtocolLogView from '../../src/renderer/src/views/ProtocolLogView.vue'
import { createLogsStore } from '../../src/renderer/src/stores/logs'

const success = (operation: string, value: unknown) => ({ contractVersion: 'v1', operation, ok: true as const, value })
const frame = (index: number) => ({ timestamp: 1_790_000_000_000 + index, pileId: '12345678901234', gunId: '01', direction: index % 2 ? 'IN' : 'OUT', protocolFamily: 'V16', protocolVersion: 16, sequence: index, type: 0x31, parseResult: 'OK', crc: 'VALID', hex: `6804${index.toString(16).padStart(4, '0')}`, summary: '启动鉴权 0011223344556677 LSV12345678901234' })

describe('protocol log views', () => {
  it('queries every filter with cursor paging and keeps a bounded page window', async () => {
    const logQuery = vi.fn()
      .mockResolvedValueOnce(success('logQuery', { items: Array.from({ length: 120 }, (_, index) => frame(index)), nextCursor: 'next-1', malformed: [], rolledFileCount: 3 }))
      .mockResolvedValueOnce(success('logQuery', { items: Array.from({ length: 120 }, (_, index) => frame(index + 120)), nextCursor: 'next-2', malformed: [], rolledFileCount: 3 }))
    const store = createLogsStore({ logQuery } as never, 150)
    store.setFilters({ pileId: '12345678901234', gunId: '01', type: 0x31, direction: 'in', error: false, from: 100, to: 200, keyword: '鉴权' })
    await store.refresh(); await store.loadMore()
    expect(logQuery).toHaveBeenNthCalledWith(1, { pageSize: 100, pileId: '12345678901234', gunId: '01', type: 0x31, direction: 'in', error: false, from: 100, to: 200, keyword: '鉴权' })
    expect(logQuery).toHaveBeenNthCalledWith(2, expect.objectContaining({ cursor: 'next-1', pageSize: 100 }))
    expect(store.entries).toHaveLength(150)
    expect(store.nextCursor).toBe('next-2')
    expect(store.rolledFileCount).toBe(3)
  })

  it('keeps filtered results stable while the dock displays new and resumed logs', async () => {
    const logQuery = vi.fn(async () => success('logQuery', { items: [frame(1)] }))
    const store = createLogsStore({ logQuery } as never)
    await store.refresh({ type: 0x31 })

    store.pushLive({ ...frame(2), type: 0x03 })
    expect(store.entries.map((entry) => entry.type)).toEqual([0x31])
    expect(store.dockEntry?.type).toBe(0x03)

    store.pause()
    store.pushLive({ ...frame(3), type: 0x04 })
    expect(store.dockEntry?.type).toBe(0x03)
    await store.resume()
    expect(store.dockEntry?.type).toBe(0x04)
    expect(logQuery).toHaveBeenLastCalledWith({ pageSize: 100, type: 0x31 })

    await store.refresh({})
    store.pushLive({ ...frame(4), type: 0x07 })
    expect(store.entries[0].type).toBe(0x07)
  })

  it('pauses rendering while counting backlog and refreshes on resume', async () => {
    const logQuery = vi.fn(async () => success('logQuery', { items: [frame(1)], malformed: [], rolledFileCount: 1 }))
    const store = createLogsStore({ logQuery } as never)
    await store.refresh(); store.pause(); store.pushLive(frame(2)); store.pushLive(frame(3))
    expect(store.entries).toHaveLength(1)
    expect(store.backlogCount).toBe(2)
    await store.resume()
    expect(store.backlogCount).toBe(0)
    expect(logQuery).toHaveBeenCalledTimes(2)
  })

  it('subscribes to live log payloads for dock backlog rendering', async () => {
    let callback: ((event: unknown) => void) | undefined
    const api = {
      logQuery: vi.fn(async () => success('logQuery', { items: [frame(1)], malformed: [], rolledFileCount: 1 })),
      subscribe: vi.fn(async (_request: unknown, live?: (event: unknown) => void) => { callback = live; return success('subscribe', { subscriptionId: 'logs-live' }) }),
      unsubscribe: vi.fn(async () => success('unsubscribe', {})),
    }
    const store = createLogsStore(api as never)
    await store.startLive()
    store.pause()
    callback?.({ log: frame(2) })
    expect(store.backlogCount).toBe(1)
    await store.resume()
    expect(store.backlogCount).toBe(0)
    await store.stopLive()
    expect(api.unsubscribe).toHaveBeenCalledWith({ subscriptionId: 'logs-live' })
  })

  it('renders parsed fields, full HEX and CRC while masking normal summaries', () => {
    const store = createLogsStore({} as never, 200); store.replaceEntries(Array.from({ length: 230 }, (_, index) => frame(index)))
    const table = mount(ProtocolLogTable, { props: { store }, global: { plugins: [ElementPlus] } })
    expect(table.findAll('[data-log-row]')).toHaveLength(200)
    for (const text of ['0x31', '国标 V1.6', '版本 16', 'VALID', '6804', '启动鉴权']) expect(table.text()).toContain(text)
    expect(table.text()).toContain('2026-09-21 22:13:20')
    expect(table.text()).not.toContain('1790000000000')
    expect(table.text()).not.toContain('0011223344556677')
    expect(table.text()).not.toContain('LSV12345678901234')
  })

  it('provides all filters, full-screen view and persistent dock controls', () => {
    const store = createLogsStore({} as never)
    const view = mount(ProtocolLogView, { props: { store }, global: { plugins: [ElementPlus] } })
    for (const field of ['pileId', 'gunId', 'type', 'direction', 'error', 'from', 'to', 'keyword']) expect(view.find(`[data-log-filter="${field}"]`).exists(), field).toBe(true)
    expect(view.find('[data-fullscreen-log]').exists()).toBe(true)
    const dock = mount(ProtocolDock, { props: { store }, global: { plugins: [ElementPlus] } })
    expect(dock.text()).toContain('协议日志')
    expect(dock.find('.el-empty').exists()).toBe(false)
    expect(dock.find('[data-compact-empty]').exists()).toBe(true)
    expect(dock.find('[aria-label="暂停日志滚动"]').exists()).toBe(true)
    expect(dock.find('[aria-label="打开完整协议日志"]').exists()).toBe(true)
  })

  it('keeps the compact dock to one visible log row so entries do not overflow upward', () => {
    const store = createLogsStore({} as never)
    store.replaceEntries([frame(1), frame(2), frame(3)])
    const dock = mount(ProtocolDock, { props: { store }, global: { plugins: [ElementPlus] } })
    expect(dock.findAll('[data-log-row]')).toHaveLength(1)
    expect(dock.text()).toContain('0x31')
  })

  it('loads recent entries when the persistent dock first mounts', async () => {
    const logQuery = vi.fn(async () => success('logQuery', { items: [frame(1)], malformed: [], rolledFileCount: 1 }))
    const store = createLogsStore({ logQuery } as never)
    mount(ProtocolDock, { props: { store }, global: { plugins: [ElementPlus] } })
    await vi.waitFor(() => expect(logQuery).toHaveBeenCalledWith({ pageSize: 100 }))
  })
})
