import { z } from 'zod'

const pileCode = z.string().regex(/^\d{14}$/, '桩编号必须是14位数字')
const gunCode = z.string().regex(/^\d{2}$/, '枪编号必须是2位数字')
const credential = z.string().trim().min(1).max(64)
const base = { pileCode, gunCode }

export const GunActionCommandSchema = z.discriminatedUnion('command', [
  z.object({ ...base, command: z.enum(['take', 'return', 'plug', 'unplug']) }).strict(),
  z.object({ ...base, command: z.literal('start'), method: z.enum(['card', 'vin']), credential }).strict(),
  z.object({ ...base, command: z.enum(['local-stop', 'emergency-stop', 'reset', 'clear-fault']) }).strict(),
  z.object({ ...base, command: z.literal('fault'), reason: z.enum(['device-fault', 'module-fault', 'temperature', 'electronic-lock']) }).strict(),
  z.object({ pileCode, command: z.enum(['disconnect', 'recover', 'restart']) }).strict(),
  z.object({ ...base, command: z.literal('BMS_READY') }).strict(),
  z.object({ ...base, command: z.literal('BMS_ABNORMAL'), reason: z.enum(['BMS_TIMEOUT', 'CHARGING_ABORT']) }).strict(),
])

export type GunActionCommand = z.infer<typeof GunActionCommandSchema>
