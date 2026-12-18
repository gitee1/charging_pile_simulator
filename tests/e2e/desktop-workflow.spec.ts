import { execFile } from 'node:child_process'
import { mkdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'

import { test, expect, launchElectron } from './fixtures/electron-app'
import { ConfigurationRepository } from '../../src/main/persistence/configuration-repository'
import { JsonPowerLossCheckpoints } from '../../src/main/persistence/power-loss-checkpoints'
import { JsonBillRetryRepository } from '../../src/main/persistence/bill-retry-repository'
import {
  billingModelVerifyResponseCodec,
  billingModelVerifyRequestCodec,
  bmsHandshakeCodec,
  bmsParametersCodec,
  createGunCode,
  createModelCode,
  createPileCode,
  MessageType,
  pileStartRequestCodec,
  platformStartResponseCodec,
  realtimeDataCodec,
  realtimeRequestCodec,
  remoteStartRequestCodec,
  remoteStartResponseCodec,
  remoteStopRequestCodec,
  remoteStopResponseCodec,
  transactionConfirmationCodec,
  transactionRecordCodec,
  workResponseCodec,
  workSettingCodec,
} from '../../src/core/protocol/messages'

const pile = (pileCode: string, pileType: 'AC' | 'DC', port: number) => ({
  pileCode, pileType, ratedPowerKw: pileType === 'AC' ? '7.000' : '120.000', gunCount: 2, protocolVersion: 16, programVersion: 'V1.0',
  networkType: 'SIM', simNumber: '', carrier: 'OTHER', host: '127.0.0.1', port, loginTimeout: 10, authTimeout: 30,
  heartbeatInterval: 10, idleRealtimeInterval: 300, chargingRealtimeInterval: 15, bmsInterval: 15, reconnectDelays: [1, 2, 5, 10, 30],
  disconnectPolicy: 'CONTINUE_LOCAL_CHARGING', unpluggedStartPolicy: 'V16_WAIT_60_SECONDS', billRetryPolicy: 'THIRTY_SECOND_THREE_RETRIES', defaultScenarioId: 'normal',
})

test('runs and settles AC card and DC VIN starts through the real Electron bridge', async ({ appPage, platform }) => {
  await expect(appPage.getByText('云快充桩模拟器')).toBeVisible()
  const configs = { ac: pile('10000000000001', 'AC', platform.port), dc: pile('10000000000002', 'DC', platform.port) }
  const created = await appPage.evaluate(async ({ ac, dc }) => {
    const api = window.ykc
    const createdAc = await api.pileCreate({ config: ac })
    const createdDc = await api.pileCreate({ config: dc })
    const started = await api.batchStart({ pileIds: [ac.pileCode, dc.pileCode] })
    return { createdAc, createdDc, started }
  }, configs)
  expect(created.createdAc.ok, JSON.stringify(created)).toBe(true)
  expect(created.createdDc.ok, JSON.stringify(created)).toBe(true)
  expect(created.started.ok, JSON.stringify(created)).toBe(true)
  for (const pileId of [configs.ac.pileCode, configs.dc.pileCode]) {
    const verify = await platform.server.waitForType(MessageType.BILLING_MODEL_VERIFY_REQUEST, (frame) => billingModelVerifyRequestCodec.decode(frame.body).pileCode === pileId, 5_000)
    platform.server.send(verify.socket, verify.sequence, MessageType.BILLING_MODEL_VERIFY_RESPONSE, billingModelVerifyResponseCodec.encode({ pileCode: createPileCode(pileId), modelCode: createModelCode('0001'), result: 0 }))
  }
  const defaults = await Promise.all(['ac-normal.json', 'dc-normal.json'].map(async (name) =>
    JSON.parse(await readFile(path.resolve('src/main/defaults', name), 'utf8')),
  ))
  const savedScenarios = await appPage.evaluate(async (scenarios) => Promise.all(scenarios.map((scenario) =>
    window.ykc.scenarioSave({ scenarioId: scenario.id, scenario }),
  )), defaults)
  expect(savedScenarios.every(({ ok }) => ok), JSON.stringify(savedScenarios)).toBe(true)
  const results = await appPage.evaluate(async ({ ac, dc, scenarioIds }) => {
    const acScenario = await window.ykc.scenarioApply({ pileId: ac.pileCode, gunId: '01', pileType: 'AC', scenarioId: scenarioIds.ac, scope: 'current-gun' })
    const dcScenario = await window.ykc.scenarioApply({ pileId: dc.pileCode, gunId: '01', pileType: 'DC', scenarioId: scenarioIds.dc, scope: 'current-gun' })
    const plugged = await window.ykc.plug({ pileId: ac.pileCode, gunId: '01' })
    const card = await window.ykc.startByCard({ pileId: ac.pileCode, gunId: '01', card: '0011223344556677' })
    const vinPlugged = await window.ykc.plug({ pileId: dc.pileCode, gunId: '01' })
    const vin = await window.ykc.startByVin({ pileId: dc.pileCode, gunId: '01', vin: 'LSV12345678901234' })
    return { acScenario, dcScenario, plugged, card, vinPlugged, vin }
  }, { ...configs, scenarioIds: { ac: defaults[0].id, dc: defaults[1].id } })
  expect(results.acScenario.ok, JSON.stringify(results.acScenario)).toBe(true)
  expect(results.dcScenario.ok, JSON.stringify(results.dcScenario)).toBe(true)
  for (const [operation, result] of Object.entries({ plugged: results.plugged, card: results.card, vinPlugged: results.vinPlugged, vin: results.vin })) {
    expect(result.ok && (result.value as { accepted?: boolean }).accepted, `${operation}: ${JSON.stringify(result)}`).toBe(true)
  }

  const starts = await Promise.all([
    platform.server.waitForType(MessageType.PILE_START_REQUEST, (frame) => pileStartRequestCodec.decode(frame.body).pileCode === configs.ac.pileCode, 5_000),
    platform.server.waitForType(MessageType.PILE_START_REQUEST, (frame) => pileStartRequestCodec.decode(frame.body).pileCode === configs.dc.pileCode, 5_000),
  ])
  starts.forEach((frame, index) => {
    const request = pileStartRequestCodec.decode(frame.body)
    platform.server.send(frame.socket, frame.sequence, MessageType.PLATFORM_START_RESPONSE, platformStartResponseCodec.encode({
      transactionId: Buffer.alloc(16, index + 1),
      pileCode: request.pileCode,
      gunCode: request.gunCode,
      logicalCard: `000000000000000${index + 1}` as never,
      balance: 10_000n,
      result: 1,
      failureReason: 1,
    }))
  })

  await Promise.all(starts.map((start) => platform.server.waitForType(MessageType.REALTIME_DATA, (frame) => {
    if (frame.socket !== start.socket) return false
    const realtime = realtimeDataCodec.decode(frame.body)
    return realtime.status === 3 && realtime.gunCode === '01'
  }, 5_000)))
  const dcSocket = platform.server.socketForPile(createPileCode(configs.dc.pileCode))
  await platform.server.waitForType(MessageType.BMS_HANDSHAKE, (frame) => {
    if (frame.socket !== dcSocket) return false
    const bms = bmsHandshakeCodec.decode(frame.body)
    return bms.pileCode === configs.dc.pileCode && bms.gunCode === '01' && bms.vin === 'LSV12345678901234'
  }, 5_000)
  await platform.server.waitForType(MessageType.BMS_PARAMETERS, (frame) => {
    if (frame.socket !== dcSocket) return false
    const bms = bmsParametersCodec.decode(frame.body)
    return bms.pileCode === configs.dc.pileCode && bms.gunCode === '01'
  }, 5_000)
  for (const config of [configs.ac, configs.dc]) {
    await expect.poll(async () => appPage.evaluate(async ({ pileId, gunId }) => {
      const result = await window.ykc.localStop({ pileId, gunId })
      return result.ok && (result.value as { accepted?: boolean }).accepted
    }, { pileId: config.pileCode, gunId: '01' }), { timeout: 5_000 }).toBe(true)
  }

  const bills = await Promise.all([configs.ac.pileCode, configs.dc.pileCode].map((pileCode) =>
    platform.server.waitForType(MessageType.TRANSACTION_RECORD, (frame) => transactionRecordCodec.decode(frame.body).pileCode === pileCode, 5_000),
  ))
  const orderIds = bills.map((frame, index) => {
    const bill = transactionRecordCodec.decode(frame.body)
    platform.server.send(frame.socket, 900 + index, MessageType.TRANSACTION_CONFIRMATION, transactionConfirmationCodec.encode({ transactionId: bill.transactionId, result: 0 }))
    return bill.transactionId.toString('hex')
  })
  await expect.poll(async () => appPage.evaluate(async (ids) => Promise.all(ids.map(async (orderId) => {
    const order = await window.ykc.orderQuery({ orderId })
    return order.ok ? (order.value as { status?: string }).status : `error:${order.error.code}`
  })), orderIds), { timeout: 5_000 }).toEqual(['confirmed', 'confirmed'])
})

test('guards window close and app quit while a pile is charging', async ({ appPage, electronApp, platform }) => {
  const pileCode = createPileCode('10000000000006')
  const gunCode = createGunCode('01')
  const transactionId = Buffer.alloc(16, 0x66)
  const started = await appPage.evaluate(async (config) => {
    const created = await window.ykc.pileCreate({ config })
    const run = await window.ykc.batchStart({ pileIds: [config.pileCode] })
    return { created, run }
  }, pile(pileCode, 'AC', platform.port))
  expect(started).toMatchObject({ created: { ok: true }, run: { ok: true } })

  const verify = await platform.server.waitForType(MessageType.BILLING_MODEL_VERIFY_REQUEST, undefined, 5_000)
  platform.server.send(verify.socket, verify.sequence, MessageType.BILLING_MODEL_VERIFY_RESPONSE, billingModelVerifyResponseCodec.encode({
    pileCode, modelCode: createModelCode('0001'), result: 0,
  }))
  const plugged = await appPage.evaluate(({ pileId, gunId }) => window.ykc.plug({ pileId, gunId }), { pileId: pileCode, gunId: gunCode })
  expect(plugged).toMatchObject({ ok: true, value: { accepted: true } })
  platform.server.send(verify.socket, 700, MessageType.REMOTE_START_REQUEST, remoteStartRequestCodec.encode({
    transactionId, pileCode, gunCode, logicalCard: '0000000000000001' as never, physicalCard: Buffer.alloc(8), balance: 10_000n,
  }))
  await platform.server.waitForType(MessageType.REALTIME_DATA, ({ body }) => {
    const realtime = realtimeDataCodec.decode(body)
    return realtime.status === 3 && realtime.transactionId.equals(transactionId)
  }, 5_000)

  const result = await electronApp.evaluate(async ({ app, BrowserWindow, dialog }) => {
    const window = BrowserWindow.getAllWindows()[0]!
    const prompts: { attached: boolean; options?: Electron.MessageBoxOptions }[] = []
    let respond!: (result: Electron.MessageBoxReturnValue) => void
    const pending = new Promise<Electron.MessageBoxReturnValue>((resolve) => { respond = resolve })
    dialog.showMessageBox = async (parent: Electron.BaseWindow | Electron.MessageBoxOptions, options?: Electron.MessageBoxOptions) => {
      prompts.push({ attached: parent === window, options })
      if (prompts.length === 1) return pending
      return { response: 1, checkboxChecked: false }
    }

    window.close()
    await new Promise<void>((resolve) => setImmediate(resolve))
    const shownOnWindowClose = prompts.length
    window.close()
    app.quit()
    await new Promise<void>((resolve) => setImmediate(resolve))
    respond({ response: 0, checkboxChecked: false })
    return { shownOnWindowClose, prompts }
  })
  expect(result.shownOnWindowClose).toBe(1)
  expect(result.prompts).toMatchObject([{
    attached: true,
    options: { message: '有 1 台设备正在充电', buttons: ['继续运行', '退出软件'], defaultId: 0, cancelId: 0 },
  }])
  const order = await appPage.evaluate((orderId) => window.ykc.orderQuery({ orderId }), transactionId.toString('hex'))
  expect(order).toMatchObject({ ok: true, value: { status: 'active' } })

  await Promise.all([
    electronApp.waitForEvent('close', { timeout: 8_000 }),
    electronApp.evaluate(({ app }) => { setImmediate(() => app.quit()) }),
  ])
})

for (const stateBeforeCrash of ['charging', 'awaiting confirmation'] as const) {
  test(`resends the same order after forcibly reopening Electron while ${stateBeforeCrash}`, async ({ appPage, electronApp, dataRoot, platform }) => {
    const pileCode = createPileCode('10000000000007')
    const gunCode = createGunCode('01')
    const transactionId = Buffer.alloc(16, 0x77)
    const orderId = transactionId.toString('hex')
    const started = await appPage.evaluate(async (config) => {
      const created = await window.ykc.pileCreate({ config })
      const run = await window.ykc.batchStart({ pileIds: [config.pileCode] })
      return { created, run }
    }, pile(pileCode, 'AC', platform.port))
    expect(started).toMatchObject({ created: { ok: true }, run: { ok: true } })

    const server = platform.server
    const verify = await server.waitForType(MessageType.BILLING_MODEL_VERIFY_REQUEST, undefined, 5_000)
    server.send(verify.socket, verify.sequence, MessageType.BILLING_MODEL_VERIFY_RESPONSE, billingModelVerifyResponseCodec.encode({
      pileCode, modelCode: createModelCode('0001'), result: 0,
    }))
    const plugged = await appPage.evaluate((location) => window.ykc.plug(location), { pileId: pileCode, gunId: gunCode })
    expect(plugged).toMatchObject({ ok: true, value: { accepted: true } })
    server.send(verify.socket, 700, MessageType.REMOTE_START_REQUEST, remoteStartRequestCodec.encode({
      transactionId, pileCode, gunCode, logicalCard: '0000000000000001' as never, physicalCard: Buffer.alloc(8), balance: 10_000n,
    }))
    await server.waitForType(MessageType.REALTIME_DATA, ({ body }) => {
      const realtime = realtimeDataCodec.decode(body)
      return realtime.status === 3 && realtime.transactionId.equals(transactionId)
    }, 5_000)

    const appDataRoot = path.join(dataRoot, 'data')
    const [entry] = await new ConfigurationRepository({ dataRoot: appDataRoot }).listWithOrderStorageKeys()
    const ordersRoot = path.join(appDataRoot, 'orders', entry.orderStorageKey)
    const checkpoints = new JsonPowerLossCheckpoints(ordersRoot)
    const lastCheckpoint = async () => (await checkpoints.load()).find(({ transactionKey }) => transactionKey === orderId)
    await expect.poll(async () => (await lastCheckpoint())?.bill.record.totalEnergyTenThousandths ?? 0n, { timeout: 8_000 }).toBeGreaterThan(0n)

    const billFrameForOrder = ({ body }: { body: Buffer }) => transactionRecordCodec.decode(body).transactionId.equals(transactionId)
    let expectedBill = (await lastCheckpoint())!.bill.record
    if (stateBeforeCrash === 'awaiting confirmation') {
      server.send(verify.socket, 701, MessageType.REMOTE_STOP_REQUEST, remoteStopRequestCodec.encode({ pileCode, gunCode }))
      const original = await server.waitForType(MessageType.TRANSACTION_RECORD, billFrameForOrder, 5_000)
      expectedBill = transactionRecordCodec.decode(original.body)
      expect(expectedBill.stopReason).toBe(0x40)
      await expect.poll(async () => {
        const repository = new JsonBillRetryRepository(ordersRoot)
        try {
          await repository.initialize()
          return repository.read(orderId)?.automaticAttempts
        } finally { await repository.close() }
      }).toBe(1)
    } else {
      expect(server.frames.some(({ type }) => type === MessageType.TRANSACTION_RECORD)).toBe(false)
    }

    const closed = electronApp.waitForEvent('close', { timeout: 8_000 })
    const pid = electronApp.process().pid
    if (!pid) throw new Error('The isolated test instance has no process ID')
    await Promise.all([closed, promisify(execFile)('taskkill.exe', ['/PID', String(pid), '/T', '/F'])])

    const reopened = await launchElectron(dataRoot)
    try {
      const page = await reopened.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      if (stateBeforeCrash === 'awaiting confirmation') {
        // Advance the reopened instance past the persisted 30-second retry deadline.
        await reopened.evaluate(() => {
          const now = Date.now.bind(Date)
          Date.now = () => now() + 30_000
        })
      } else {
        expectedBill = (await lastCheckpoint())!.bill.record
        expect(expectedBill.stopReason).toBe(0x83)
      }
      const restart = await page.evaluate((pileId) => window.ykc.batchStart({ pileIds: [pileId] }), pileCode)
      expect(restart).toMatchObject({ ok: true })
      const recovered = await page.evaluate((id) => window.ykc.orderQuery({ orderId: id }), orderId)
      expect(recovered).toMatchObject({ ok: true, value: { status: 'pending', orderId } })
      const resent = await server.waitForType(MessageType.TRANSACTION_RECORD, (frame) => frame.socket !== verify.socket && billFrameForOrder(frame), 5_000)
      expect(transactionRecordCodec.decode(resent.body)).toEqual(expectedBill)
      expect((await checkpoints.load())).toEqual([])

      server.send(resent.socket, 702, MessageType.TRANSACTION_CONFIRMATION, transactionConfirmationCodec.encode({ transactionId, result: 0 }))
      await expect.poll(() => page.evaluate((id) => window.ykc.orderQuery({ orderId: id }), orderId)).toMatchObject({
        ok: true, value: { status: 'confirmed', orderId },
      })
      const restartAgain = await page.evaluate((pileId) => window.ykc.pileRestart({ pileId }), pileCode)
      expect(restartAgain).toMatchObject({ ok: true })
      const relogin = await server.waitForType(MessageType.BILLING_MODEL_VERIFY_REQUEST, ({ socket }) => socket !== verify.socket && socket !== resent.socket, 5_000)
      expect(server.frames.some((frame) => frame.socket === relogin.socket && frame.type === MessageType.TRANSACTION_RECORD)).toBe(false)
    } finally {
      await reopened.close()
    }
  })
}

test('exposes platform, log and tool operations and rejects an unknown order', async ({ appPage }) => {
  const results = await appPage.evaluate(async () => {
    const api = window.ykc
    return {
      platform: await api.platformQuery({ pileId: '10000000000001' }),
      order: await api.orderQuery({ orderId: 'ORDER-01' }),
      logs: await api.logQuery({ pageSize: 20 }),
      retention: await api.retentionStatus({}),
      clock: await api.testClockOffsetUpdate({ offsetMs: 60_000 }),
    }
  })
  for (const [operation, result] of Object.entries(results).filter(([operation]) => operation !== 'order')) {
    expect(result.ok, `${operation}: ${JSON.stringify(result)}`).toBe(true)
  }
  expect(results.order).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } })
})

test('applies an accelerated scenario through the real Electron composition root', async ({ appPage, platformPort }) => {
  const pileCode = '10000000000003'
  const result = await appPage.evaluate(async ({ config }) => {
    const api = window.ykc
    const created = await api.pileCreate({ config })
    if (!created.ok) return { created }
    const started = await api.batchStart({ pileIds: [config.pileCode] })
    if (!started.ok) return { created, started }
    const accelerated = {
      id: 'e2e-ac-accelerated', name: 'E2E AC accelerated', pileType: 'AC', mode: 'AUTO', powerMode: 'POWER',
      powerKw: '7', voltageV: '220.0', currentA: '32.0', batteryCapacityKwh: '60', batteryTemperatureCelsius: 25,
      realtimeReportIntervalSeconds: 15, bms: null, initialSoc: 20, targetSoc: 80,
      speed: 60, endCondition: 'DURATION', endTarget: '1',
    }
    const saved = await api.scenarioSave({ scenarioId: accelerated.id, scenario: accelerated })
    if (!saved.ok) return { created, started, saved }
    const applied = await api.scenarioApply({
      pileId: config.pileCode,
      gunId: '01',
      pileType: 'AC',
      scenarioId: accelerated.id,
      scope: 'current-gun',
    })
    return { created, started, saved, accelerated, applied }
  }, { config: pile(pileCode, 'AC', platformPort) })

  expect(result.created.ok, JSON.stringify(result)).toBe(true)
  expect(result.started?.ok, JSON.stringify(result)).toBe(true)
  expect(result.saved?.ok, JSON.stringify(result)).toBe(true)
  expect(result.applied?.ok, JSON.stringify(result)).toBe(true)
})

test('queries protocol logs emitted by a real desktop pile runtime', async ({ appPage, platform }) => {
  const config = pile('10000000000004', 'AC', platform.port)
  const started = await appPage.evaluate(async (input) => {
    const created = await window.ykc.pileCreate({ config: input })
    if (!created.ok) return { created }
    return { created, started: await window.ykc.batchStart({ pileIds: [input.pileCode] }) }
  }, config)
  expect(started.created.ok, JSON.stringify(started)).toBe(true)
  expect(started.started?.ok, JSON.stringify(started)).toBe(true)
  await platform.server.waitForType(0x01, () => true, 5_000)

  await expect.poll(async () => appPage.evaluate(async (pileId) => {
    const result = await window.ykc.logQuery({ pileId, pageSize: 100 })
    if (!result.ok) return { error: result.error }
    return result.value
  }, config.pileCode), { timeout: 5_000 }).toMatchObject({
    items: expect.arrayContaining([expect.objectContaining({ pileId: config.pileCode, type: 0x01 })]),
  })
})

test('settles, confirms, filters and exports a non-zero remotely started order', async ({ appPage, electronApp, dataRoot, platform }, testInfo) => {
  const pileCode = createPileCode('10000000000005')
  const gunCode = createGunCode('01')
  const config = { ...pile(pileCode, 'AC', platform.port), displayName: '东区测试桩', gunDisplayNames: { [gunCode]: '一号枪' } }
  const started = await appPage.evaluate(async (input) => {
    const created = await window.ykc.pileCreate({ config: input })
    if (!created.ok) return { created }
    return { created, started: await window.ykc.batchStart({ pileIds: [input.pileCode] }) }
  }, config)
  expect(started.created.ok, JSON.stringify(started)).toBe(true)
  expect(started.started?.ok, JSON.stringify(started)).toBe(true)

  const scenarioResult = await appPage.evaluate(async ({ pileId, gunId }) => {
    const scenario = {
      id: 'e2e-remote-accelerated', name: 'E2E remote accelerated', pileType: 'AC', mode: 'AUTO', powerMode: 'POWER',
      powerKw: '7', voltageV: '220.0', currentA: '32.0', batteryCapacityKwh: '60', batteryTemperatureCelsius: 25,
      realtimeReportIntervalSeconds: 15, bms: null, initialSoc: 20, targetSoc: 100,
      speed: 60, endCondition: 'NONE', endTarget: '',
    }
    const saved = await window.ykc.scenarioSave({ scenarioId: scenario.id, scenario })
    if (!saved.ok) return { saved }
    return { saved, applied: await window.ykc.scenarioApply({ pileId, gunId, pileType: 'AC', scenarioId: scenario.id, scope: 'current-gun' }) }
  }, { pileId: pileCode, gunId: gunCode })
  expect(scenarioResult.saved.ok, JSON.stringify(scenarioResult)).toBe(true)
  expect(scenarioResult.applied?.ok, JSON.stringify(scenarioResult)).toBe(true)

  const wait = <T>(stage: string, operation: Promise<T>) => operation.catch((error: unknown) => {
    const types = platform.server.frames.map(({ type, sequence }) => `0x${type.toString(16)}:${sequence}`).join(',')
    throw new Error(`${stage} timed out; frames=${types}`, { cause: error })
  })
  const verify = await wait('billing verification request', platform.server.waitForType(MessageType.BILLING_MODEL_VERIFY_REQUEST, () => true, 5_000))
  platform.server.send(verify.socket, verify.sequence, MessageType.BILLING_MODEL_VERIFY_RESPONSE, billingModelVerifyResponseCodec.encode({
    pileCode,
    modelCode: createModelCode('0001'),
    result: 0,
  }))
  const plugged = await appPage.evaluate(async ({ pileId, gunId }) => window.ykc.plug({ pileId, gunId }), { pileId: pileCode, gunId: gunCode })
  expect(plugged.ok && (plugged.value as { accepted?: boolean }).accepted, JSON.stringify(plugged)).toBe(true)

  const socket = platform.server.socketForPile(pileCode)
  platform.server.send(socket, 650, MessageType.WORK_SETTING, workSettingCodec.encode({ pileCode, permission: 1, powerPercent: 50 }))
  const workResponse = await wait('work setting response', platform.server.waitForType(MessageType.WORK_RESPONSE, (frame) => frame.sequence === 650, 5_000))
  expect(workResponseCodec.decode(workResponse.body)).toMatchObject({ pileCode, result: 0 })
  const platformState = await appPage.evaluate(async (pileId) => window.ykc.platformQuery({ pileId }), pileCode)
  expect(platformState.ok, JSON.stringify(platformState)).toBe(true)
  expect((platformState as { value: { powerPercent?: number } }).value.powerPercent).toBe(50)

  platform.server.send(socket, 700, MessageType.REMOTE_START_REQUEST, remoteStartRequestCodec.encode({
    transactionId: Buffer.from('55555555555555555555555555555555', 'hex'),
    pileCode,
    gunCode,
    logicalCard: '0000000000000001' as never,
    physicalCard: Buffer.alloc(8, 0x11),
    balance: 10_000n,
  }))
  const response = await wait('remote start response', platform.server.waitForType(MessageType.REMOTE_START_RESPONSE, (frame) => frame.sequence === 700, 5_000))
  expect(remoteStartResponseCodec.decode(response.body)).toMatchObject({ result: 1, failureReason: 0 })
  await wait('charging realtime frame', platform.server.waitForType(MessageType.REALTIME_DATA, (frame) => {
    if (frame.socket !== socket) return false
    const realtime = realtimeDataCodec.decode(frame.body)
    return realtime.status === 3 && realtime.transactionId.equals(Buffer.from('55'.repeat(16), 'hex'))
  }, 5_000))

  const orderId = '55'.repeat(16)
  const physicalCardHex = '11'.repeat(8)
  await expect.poll(async () => appPage.evaluate(async (id) => {
    const order = await window.ykc.orderQuery({ orderId: id })
    return order.ok ? (order.value as { status?: string }).status : `error:${order.error.code}`
  }, orderId), { timeout: 5_000 }).toBe('active')

  let realtimeSequence = 800
  await expect.poll(async () => {
    const sequence = realtimeSequence++
    platform.server.send(socket, sequence, MessageType.REALTIME_REQUEST, realtimeRequestCodec.encode({ pileCode, gunCode }))
    const frame = await wait(`realtime response ${sequence}`, platform.server.waitForType(MessageType.REALTIME_DATA, (candidate) => candidate.sequence === sequence, 2_000))
    return Number(realtimeDataCodec.decode(frame.body).energyTenThousandths)
  }, { timeout: 10_000, intervals: [100, 200, 500] }).toBeGreaterThan(0)

  await appPage.getByLabel('暂停日志滚动').click()
  await expect(appPage.getByLabel('继续日志滚动')).toBeVisible()
  const backlogSequence = realtimeSequence++
  platform.server.send(socket, backlogSequence, MessageType.REALTIME_REQUEST, realtimeRequestCodec.encode({ pileCode, gunCode }))
  await wait(`paused realtime response ${backlogSequence}`, platform.server.waitForType(MessageType.REALTIME_DATA, (candidate) => candidate.sequence === backlogSequence, 2_000))
  const backlogBadge = appPage.locator('[data-slot="protocol-dock"] .el-badge__content')
  await expect(backlogBadge).toHaveText(/[1-9]\d*/, { timeout: 5_000 })
  await appPage.getByLabel('继续日志滚动').click()
  await expect(appPage.getByLabel('暂停日志滚动')).toBeVisible()
  await expect(backlogBadge).toBeHidden()

  platform.server.send(socket, 701, MessageType.REMOTE_STOP_REQUEST, remoteStopRequestCodec.encode({ pileCode, gunCode }))
  const stopResponse = await wait('remote stop response', platform.server.waitForType(MessageType.REMOTE_STOP_RESPONSE, (frame) => frame.sequence === 701, 5_000))
  expect(remoteStopResponseCodec.decode(stopResponse.body)).toMatchObject({ pileCode, gunCode, result: 1, failureReason: 0 })
  await expect.poll(async () => appPage.evaluate(async (id) => {
    const order = await window.ykc.orderQuery({ orderId: id })
    return order.ok ? (order.value as { status?: string }).status : `error:${order.error.code}:${order.error.message}`
  }, orderId), { timeout: 5_000 }).toBe('pending')
  const billFrame = await wait('transaction record', platform.server.waitForType(MessageType.TRANSACTION_RECORD, (frame) => {
    return transactionRecordCodec.decode(frame.body).transactionId.equals(Buffer.from(orderId, 'hex'))
  }, 5_000))
  const bill = transactionRecordCodec.decode(billFrame.body)
  expect(bill.totalEnergyTenThousandths).toBeGreaterThan(0n)

  await appPage.setViewportSize({ width: 960, height: 640 })
  await appPage.getByRole('link', { name: '订单中心', exact: true }).click()
  const orderRow = appPage.locator(`[data-order-id="${orderId}"]`)
  const table = appPage.getByRole('table', { name: '订单记录' })
  const search = appPage.getByRole('search', { name: '查询订单' })
  await expect(orderRow.locator('.order-id')).toHaveText(orderId)
  await expect(orderRow.getByText('待确认')).toBeVisible()
  await expect(orderRow.getByText('东区测试桩')).toBeVisible()
  await expect(orderRow.getByText('一号枪 01')).toBeVisible()
  await expect(orderRow.locator('time').first()).toHaveText(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/)
  await expect(orderRow.locator('time').last()).toHaveText(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/)
  await expect(orderRow.getByRole('button', { name: '补传' })).toBeEnabled()
  const hasHorizontalOverflow = await table.evaluate((element) => {
    const scrollArea = element.parentElement!
    const cell = element.querySelector<HTMLElement>('tbody th')!
    return scrollArea.scrollWidth > scrollArea.clientWidth + 1 || cell.scrollWidth > cell.clientWidth + 1
  })
  expect(hasHorizontalOverflow).toBe(false)

  const keywordInput = search.getByRole('textbox', { name: '订单号', exact: true })
  const pileInput = search.getByRole('textbox', { name: '桩', exact: true })
  const resendable = search.getByRole('checkbox', { name: '仅看可补传' })
  const resendableLabel = search.getByText('仅看可补传', { exact: true })
  await keywordInput.fill(orderId.slice(0, 8))
  await pileInput.fill('不存在的桩')
  await keywordInput.press('Enter')
  await expect(appPage.getByText('未找到符合条件的订单')).toBeVisible()
  await pileInput.fill('东区')
  await search.getByRole('textbox', { name: '枪口 / 端口' }).fill('1')
  await resendableLabel.click()
  await expect(resendable).toBeChecked()
  await search.getByRole('button', { name: '查询' }).click()
  await expect(orderRow).toBeVisible()

  const billsBeforeResend = platform.server.frames.filter(({ type }) => type === MessageType.TRANSACTION_RECORD).length
  await orderRow.getByRole('button', { name: '补传', exact: true }).click()
  await appPage.getByRole('button', { name: '确认补传', exact: true }).click()
  await expect.poll(() => platform.server.frames.filter(({ type }) => type === MessageType.TRANSACTION_RECORD).length, { timeout: 5_000 }).toBe(billsBeforeResend + 1)
  await expect(appPage.getByText('补传请求已发送。')).toBeVisible()

  platform.server.send(socket, 702, MessageType.TRANSACTION_CONFIRMATION, transactionConfirmationCodec.encode({ transactionId: Buffer.from(orderId, 'hex'), result: 0 }))
  await expect.poll(async () => appPage.evaluate(async (id) => {
    const order = await window.ykc.orderQuery({ orderId: id })
    return order.ok ? (order.value as { status?: string }).status : `error:${order.error.code}`
  }, orderId), { timeout: 5_000 }).toBe('confirmed')
  await appPage.getByRole('button', { name: '刷新', exact: true }).click()
  await expect(appPage.getByText('未找到符合条件的订单')).toBeVisible()
  await resendableLabel.click()
  await expect(resendable).not.toBeChecked()
  await keywordInput.press('Enter')
  await expect(orderRow.getByText('已确认', { exact: true })).toBeVisible()
  await expect(orderRow.getByRole('button', { name: '补传', exact: true })).toBeDisabled()
  await expect(orderRow.getByText('平台已确认，无需补传')).toBeVisible()
  await appPage.screenshot({ path: testInfo.outputPath('orders-with-record-960x640.png'), animations: 'disabled' })
  await appPage.setViewportSize({ width: 1440, height: 900 })
  await appPage.screenshot({ path: testInfo.outputPath('orders-with-record-1440x900.png'), animations: 'disabled' })
  const ineligible = await appPage.evaluate(async (id) => window.ykc.manualResend({ orderId: id }), orderId)
  expect(ineligible).toMatchObject({ ok: false, error: { code: 'ORDER_NOT_RESENDABLE' } })

  await expect.poll(async () => appPage.evaluate(async (targetPile) => {
    const result = await window.ykc.logQuery({ pileId: targetPile, type: 0x34, direction: 'in', pageSize: 100 })
    return result.ok ? result.value : result
  }, pileCode), { timeout: 5_000 }).toMatchObject({
    items: expect.arrayContaining([expect.objectContaining({
      pileId: pileCode,
      type: MessageType.REMOTE_START_REQUEST,
      direction: 'IN',
      hex: expect.stringContaining(physicalCardHex),
      sensitiveRanges: expect.arrayContaining([expect.objectContaining({ kind: 'CARD', length: 8 })]),
    })]),
  })

  const maskedDirectory = path.join(dataRoot, 'exports', 'masked')
  const unmaskedDirectory = path.join(dataRoot, 'exports', 'approved-unmasked')
  await Promise.all([mkdir(maskedDirectory, { recursive: true }), mkdir(unmaskedDirectory, { recursive: true })])
  await electronApp.evaluate(({ dialog }, destinations) => {
    const queue = [...destinations]
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [queue.shift() ?? ''] })
  }, [maskedDirectory, unmaskedDirectory])
  const exports = await appPage.evaluate(async () => ({
    masked: await window.ykc.logExport({ kind: 'logs', redactSensitive: true }),
    unmasked: await window.ykc.approvedBundleExport({ kind: 'approved-bundle', redactSensitive: false }),
  }))
  expect(exports.masked.ok, JSON.stringify(exports.masked)).toBe(true)
  expect(exports.unmasked.ok, JSON.stringify(exports.unmasked)).toBe(true)
  const [maskedFrames, unmaskedFrames] = await Promise.all([
    readFile(path.join(maskedDirectory, 'frames.txt'), 'utf8'),
    readFile(path.join(unmaskedDirectory, 'frames.txt'), 'utf8'),
  ])
  expect(maskedFrames).toContain('*'.repeat(16))
  expect(maskedFrames).not.toContain(physicalCardHex)
  expect(unmaskedFrames).toContain(physicalCardHex)
})
