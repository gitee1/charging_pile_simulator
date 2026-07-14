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
    bodyHex:
      '55031412782305000139300000a05b0000078700006eb20000d5dd00003209010035340100b45b010005000102030001020300010203000102030001020300010203000102030001020300010203000102030001020300010203',
  },
  realtimeRequest: {
    type: 0x12,
    bodyHex: '5503141278230501',
  },
  realtimeData: {
    type: 0x13,
    bodyHex:
      '112233445566778899001122334455665503141278230501030001010941011e0102030405060708427d2c012d004e61bc0015ec6501d2760f020002',
  },
  bmsHandshake: {
    type: 0x15,
    bodyHex:
      '11223344556677889900112233445566550314127823050101000103d2042e16594b43310102030427070e03020101004c444331323334353637383941424344450102030405060708',
  },
  bmsParameters: {
    type: 0x17,
    bodyHex:
      '1122334455667788990011223344556655031412782305016009ce0a10274c1daf6b030019401fd007ac0d1810',
  },
  bmsChargingEnd: {
    type: 0x19,
    bodyHex:
      '112233445566778899001122334455665503141278230501584101c8011e7358021027efcdab89',
  },
  bmsError: {
    type: 0x1b,
    bodyHex: '1122334455667788990011223344556655031412782305010100010000000000',
  },
  bmsStop: {
    type: 0x1d,
    bodyHex: '11223344556677889900112233445566550314127823050101000801',
  },
  chargerStop: {
    type: 0x21,
    bodyHex: '11223344556677889900112233445566550314127823050104000108',
  },
  bmsDemand: {
    type: 0x23,
    bodyHex:
      '1122334455667788990011223344556655031412782305016419ce0a023219f00a60f96358020019b80b2c01',
  },
  bmsInformation: {
    type: 0x25,
    bodyHex: '112233445566778899001122334455665503141278230501fffa7f00006619',
  },
  pileStartRequest: {
    type: 0x31,
    bodyHex:
      '5503141278230501030000000000d14b0a5400000000000000000000000000000000454443424139383736353433323143444c',
  },
  platformStartResponse: {
    type: 0x32,
    bodyHex:
      '5503141278230501201806191444468055031412782305010000001000000573a0860100010b',
  },
  remoteStartResponse: {
    type: 0x33,
    bodyHex: '5503141278230501201806191444468055031412782305010100',
  },
  remoteStartRequest: {
    type: 0x34,
    bodyHex:
      '550314127823050120180619144446805503141278230501000000100000057300000000d14b0a54a0860100',
  },
  remoteStopResponse: {
    type: 0x35,
    bodyHex: '55031412782305010100',
  },
  remoteStopRequest: {
    type: 0x36,
    bodyHex: '5503141278230501',
  },
  transactionRecord: {
    type: 0x3b,
    bodyHex:
      '55031412782305012018061910262392550314127823050198b70e1130031440e20f12300314a1860100122700001327000014270000410d0300224e0000234e0000244e0000e1930400327500003375000034750000811a0600429c0000439c0000449c000005040302010e0d0c0b0a55c3000056c3000057c300004c4443313233343536373839414243444505000010133003144500000000d14b0a54',
  },
  transactionConfirmation: {
    type: 0x40,
    bodyHex: '5503141278230501201806191026239201',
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
    bodyHex:
      '55031412782305000139300000a05b0000078700006eb20000d5dd00003209010035340100b45b010005000102030001020300010203000102030001020300010203000102030001020300010203000102030001020300010203',
  },
  billingModelSettingResponse: {
    type: 0x57,
    bodyHex: `${SAMPLE_PILE_CODE}01`,
  },
} as const

type BodyOnlySample =
  | 'realtimeRequest'
  | 'realtimeData'
  | 'bmsHandshake'
  | 'bmsParameters'
  | 'bmsChargingEnd'
  | 'bmsError'
  | 'bmsStop'
  | 'chargerStop'
  | 'bmsDemand'
  | 'bmsInformation'
  | 'pileStartRequest'
  | 'platformStartResponse'
  | 'remoteStartResponse'
  | 'remoteStartRequest'
  | 'remoteStopResponse'
  | 'remoteStopRequest'
  | 'transactionRecord'
  | 'transactionConfirmation'

export const EXACT_SAMPLE_FRAMES: Record<
  Exclude<keyof typeof PROTOCOL_SAMPLES, BodyOnlySample>,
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
