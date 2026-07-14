import { writeUIntLE } from '../../src/core/protocol/bytes'

export const SAMPLE_PILE_CODE = '55031412782305'
export const SAMPLE_GUN_CODE = '01'
export const SAMPLE_MODEL_CODE = '0001'

export const DISTINCT_RATES = {
  sharpElectricityRate: 12_345n,
  sharpServiceRate: 23_456n,
  peakElectricityRate: 34_567n,
  peakServiceRate: 45_678n,
  flatElectricityRate: 56_789n,
  flatServiceRate: 67_890n,
  valleyElectricityRate: 78_901n,
  valleyServiceRate: 89_012n,
} as const

export const MIXED_PERIODS = Array.from({ length: 48 }, (_, index) => index % 4)

const modelRatesHex = Object.values(DISTINCT_RATES)
  .map((value) => writeUIntLE(value, 4).toString('hex'))
  .join('')
const periodsHex = Buffer.from(MIXED_PERIODS).toString('hex')

export const PROTOCOL_SAMPLES = {
  loginRequest: {
    type: 0x01,
    bodyHex: `${SAMPLE_PILE_CODE}000210594b432d30310000008986001234567890123400`,
  },
  loginResponse: {
    type: 0x02,
    bodyHex: `${SAMPLE_PILE_CODE}00`,
    frameHex: '680c000000025503141278230500da4c',
  },
  heartbeatRequest: {
    type: 0x03,
    bodyHex: `${SAMPLE_PILE_CODE}${SAMPLE_GUN_CODE}00`,
  },
  heartbeatResponse: {
    type: 0x04,
    bodyHex: `${SAMPLE_PILE_CODE}${SAMPLE_GUN_CODE}00`,
  },
  billingModelVerifyRequest: {
    type: 0x05,
    bodyHex: `${SAMPLE_PILE_CODE}${SAMPLE_MODEL_CODE}`,
  },
  billingModelVerifyResponse: {
    type: 0x06,
    bodyHex: `${SAMPLE_PILE_CODE}${SAMPLE_MODEL_CODE}00`,
  },
  billingModelRequest: {
    type: 0x09,
    bodyHex: SAMPLE_PILE_CODE,
  },
  billingModelResponse: {
    type: 0x0a,
    bodyHex: `${SAMPLE_PILE_CODE}${SAMPLE_MODEL_CODE}${modelRatesHex}05${periodsHex}`,
  },
  pileBalanceResponse: {
    type: 0x41,
    bodyHex: `${SAMPLE_PILE_CODE}0123456789abcdef02`,
  },
  platformBalanceUpdate: {
    type: 0x42,
    bodyHex: `${SAMPLE_PILE_CODE}${SAMPLE_GUN_CODE}0123456789abcdef01286bee`,
  },
  workSetting: {
    type: 0x52,
    bodyHex: `${SAMPLE_PILE_CODE}0064`,
  },
  workResponse: {
    type: 0x51,
    bodyHex: `${SAMPLE_PILE_CODE}01`,
  },
  timeSetting: {
    type: 0x56,
    bodyHex: `${SAMPLE_PILE_CODE}98b70e11300314`,
  },
  timeResponse: {
    type: 0x55,
    bodyHex: `${SAMPLE_PILE_CODE}98b70e11300314`,
  },
  billingModelSetting: {
    type: 0x58,
    bodyHex: `${SAMPLE_PILE_CODE}${SAMPLE_MODEL_CODE}${modelRatesHex}05${periodsHex}`,
  },
  billingModelSettingResponse: {
    type: 0x57,
    bodyHex: `${SAMPLE_PILE_CODE}01`,
  },
} as const

export const EXACT_SAMPLE_FRAMES: Record<
  keyof typeof PROTOCOL_SAMPLES,
  string
> = {
  loginRequest:
    '68220000000155031412782305000210594b432d30310000008986001234567890123400f8ce',
  loginResponse: '680c000000025503141278230500da4c',
  heartbeatRequest: '680d000000035503141278230501009dce',
  heartbeatResponse: '680d000000045503141278230501002c14',
  billingModelVerifyRequest: '680d00000005550314127823050001bd81',
  billingModelVerifyResponse: '680e00000006550314127823050001004e35',
  billingModelRequest: '680b0000000955031412782305afe9',
  billingModelResponse:
    '685e0000000a55031412782305000139300000a05b0000078700006eb20000d5dd00003209010035340100b45b01000500010203000102030001020300010203000102030001020300010203000102030001020300010203000102030001020398d3',
  pileBalanceResponse: '681400000041550314127823050123456789abcdef023378',
  platformBalanceUpdate:
    '68180000004255031412782305010123456789abcdef01286bee0041',
  workSetting: '680d00000052550314127823050064cf31',
  workResponse: '680c000000515503141278230501f37f',
  timeSetting: '6812000000565503141278230598b70e113003143888',
  timeResponse: '6812000000555503141278230598b70e113003147b89',
  billingModelSetting:
    '685e0000005855031412782305000139300000a05b0000078700006eb20000d5dd00003209010035340100b45b0100050001020300010203000102030001020300010203000102030001020300010203000102030001020300010203000102037336',
  billingModelSettingResponse: '680c000000575503141278230501d8df',
}
