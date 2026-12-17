import { z } from 'zod'
import { TWO_WHEEL_STANDARD_GEAR_COUNT } from '../core/domain/pile-fields'

const pileCode = z.string().regex(/^(?:\d{14}|\d{16})$/, '桩编号必须是14位或16位数字')
const gunCode = z.string().regex(/^\d{2}$/, '枪编号必须是2位数字')
const base = { pileCode, gunCode }

const startCommand = z.object({
  ...base,
  command: z.literal('start'),
  method: z.enum(['card', 'vin']),
  credential: z.string(),
}).strict().superRefine(({ method, credential }, context) => {
  const valid = method === 'card'
    ? /^(?:[0-9A-Fa-f]{8}|[0-9A-Fa-f]{16})$/.test(credential)
    : /^[\x20-\x7e]{17}$/.test(credential)
  if (!valid) context.addIssue({
    code: 'custom',
    path: ['credential'],
    message: method === 'card'
      ? 'card must be 8 or 16 HEX characters'
      : 'vin must be 17 printable ASCII characters',
  })
})

export const GunActionCommandSchema = z.discriminatedUnion('command', [
  z.object({ ...base, command: z.enum(['take', 'return', 'plug', 'unplug']) }).strict(),
  startCommand,
  z.object({ ...base, command: z.enum(['local-start', 'local-stop', 'emergency-stop', 'reset', 'clear-fault']) }).strict(),
  z.object({ ...base, command: z.literal('set-two-wheel-gear'), gear: z.number().int().min(1).max(TWO_WHEEL_STANDARD_GEAR_COUNT) }).strict(),
  z.object({ ...base, command: z.literal('fault'), reason: z.enum(['device-fault', 'module-fault', 'temperature', 'electronic-lock']) }).strict(),
  z.object({ pileCode, command: z.enum(['disconnect', 'recover', 'restart']) }).strict(),
  z.object({ ...base, command: z.literal('BMS_READY') }).strict(),
  z.object({ ...base, command: z.literal('BMS_ABNORMAL'), reason: z.enum(['BMS_TIMEOUT', 'CHARGING_ABORT']) }).strict(),
])

export type GunActionCommand = z.infer<typeof GunActionCommandSchema>
