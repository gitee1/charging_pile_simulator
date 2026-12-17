import type { GunActionCommand } from '../../shared/runtime-commands'
import { GunActionCommandSchema } from '../../shared/runtime-commands'

export { GunActionCommandSchema }

type Result = { readonly accepted: boolean; readonly status: 'accepted' | 'rejected'; readonly reason?: string }
type Pile = {
  takeGun(gun: string): Promise<boolean>; returnGun(gun: string): Promise<boolean>
  plugIn(gun: string): Promise<boolean>; unplug(gun: string): Promise<boolean>
  localStart?(gun: string): Promise<boolean>
  setGear?(gun: string, gear: number): Promise<boolean>
  beginAuthorization(gun: string, method: 'card' | 'vin', credential: Buffer | string): Promise<boolean>
  localStop(gun: string): Promise<boolean>; emergencyStop(gun: string): Promise<boolean>
  resetEmergencyStop(gun: string): Promise<boolean>; setFault(gun: string, fault: string): Promise<boolean>
  clearFault(gun: string): Promise<boolean>; start(): Promise<void>; stop(): Promise<void>
}
type Runner = {
  nextStage(target: { pileId: string; gunId: string; pileType: 'AC' | 'DC' }): void
  injectFault(scope: unknown, fault: unknown): Promise<void>
}

export interface RuntimeCommandPorts {
  runtimeLookup: { getPile(pileCode: string): Pile | undefined }
  scenarioLookup: {
    getRunner(pileCode: string, gunCode: string): Runner | undefined
    getMetadata(pileCode: string, gunCode: string): { mode: 'MANUAL' | 'AUTO'; pileType: 'AC' | 'DC' } | undefined
  }
}

const disabled = (reason: string): Result => ({ accepted: false, status: 'rejected', reason })
const BMS_TIMEOUT_DURATION_MS = 1_000
const applied = (accepted: boolean): Result => accepted
  ? { accepted: true, status: 'accepted' }
  : disabled('当前状态不允许执行该操作')

export class RuntimeCommandService {
  constructor(private readonly ports: RuntimeCommandPorts) {}

  async execute(input: unknown): Promise<Result> {
    let command: GunActionCommand
    try { command = GunActionCommandSchema.parse(input) } catch { return disabled('命令格式无效') }
    try {
      const pile = this.ports.runtimeLookup.getPile(command.pileCode)
      if (!pile) return disabled('充电桩不存在')
      if (command.command === 'disconnect') { await pile.stop(); return applied(true) }
      if (command.command === 'recover') { await pile.start(); return applied(true) }
      if (command.command === 'restart') { await pile.stop(); await pile.start(); return applied(true) }
      const gun = 'gunCode' in command ? command.gunCode : ''
      if (command.command === 'take') return applied(await pile.takeGun(gun))
      if (command.command === 'return') return applied(await pile.returnGun(gun))
      if (command.command === 'plug') return applied(await pile.plugIn(gun))
      if (command.command === 'unplug') return applied(await pile.unplug(gun))
      if (command.command === 'local-start') {
        if (!pile.localStart) return disabled('汽车充电桩不支持本地启动，请使用刷卡启动或 VIN 启动')
        return applied(await pile.localStart(gun))
      }
      if (command.command === 'start') {
        const credential = command.method === 'card'
          ? Buffer.from(command.credential, 'hex')
          : command.credential
        return applied(await pile.beginAuthorization(gun, command.method, credential))
      }
      if (command.command === 'set-two-wheel-gear') {
        if (!pile.setGear) return disabled('仅两轮桩支持切换功率档位')
        return await pile.setGear(gun, command.gear) ? applied(true) : disabled('仅充电中的端口可切换功率档位')
      }
      if (command.command === 'local-stop') return applied(await pile.localStop(gun))
      if (command.command === 'emergency-stop') return applied(await pile.emergencyStop(gun))
      if (command.command === 'reset') return applied(await pile.resetEmergencyStop(gun))
      if (command.command === 'fault') return applied(await pile.setFault(gun, (command as Extract<GunActionCommand, { command: 'fault' }>).reason))
      if (command.command === 'clear-fault') return applied(await pile.clearFault(gun))
      const runner = this.ports.scenarioLookup.getRunner(command.pileCode, gun)
      if (!runner) return disabled('场景运行器不存在')
      const metadata = this.ports.scenarioLookup.getMetadata(command.pileCode, gun)
      if (!metadata) return disabled('场景目标信息不存在')
      const target = { pileId: command.pileCode, gunId: gun, pileType: metadata.pileType }
      if (command.command === 'BMS_READY') {
        if (target.pileType !== 'DC') return disabled('BMS 就绪仅支持直流桩')
        if (metadata.mode !== 'MANUAL') return disabled('BMS 就绪仅支持手动场景')
        runner.nextStage(target); return applied(true)
      }
      if (target.pileType !== 'DC') return disabled('BMS 异常仅支持直流桩')
      const abnormal = command as Extract<GunActionCommand, { command: 'BMS_ABNORMAL' }>
      await runner.injectFault({ kind: 'CURRENT_GUN', target }, abnormal.reason === 'BMS_TIMEOUT'
        ? { type: 'BMS_TIMEOUT', durationMs: BMS_TIMEOUT_DURATION_MS }
        : { type: 'CHARGING_ABORT', reason: 'bms-status-timeout' })
      return applied(true)
    } catch (error) {
      return disabled(userFacingRuntimeError(error))
    }
  }
}

function userFacingRuntimeError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error ?? '')
  return /[\u4e00-\u9fff]/.test(message) ? message : '运行控制失败，请稍后重试'
}
