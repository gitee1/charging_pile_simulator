import { isIP } from "node:net";

import { z } from "zod";

import { isScenarioSpeed } from "./scenario-speed";
import { MAX_CONFIGURED_PILES, PILE_FIELD_DESCRIPTORS, TWO_WHEEL_FIELD_DESCRIPTORS } from "./pile-fields";
import { isHttpQrCodeLink } from "../../shared/qr-code";
export { PILE_DEFAULTS, PILE_FIELD_DESCRIPTORS, TWO_WHEEL_FIELD_DESCRIPTORS, createDefaultPileConfig, createDefaultTwoWheelPileConfig, type PileBaseDefaults, type PileFieldDescriptor, type PileFieldKey, type ProtocolFamily, type V16PileInput, type TwoWheelPileInput } from "./pile-fields";

export { SCENARIO_SPEEDS, type ScenarioSpeed } from "./scenario-speed";

export class CsvFormatError extends Error {
  readonly row: number;
  readonly column: number;

  constructor(message: string, row = 1, column = 1, options?: ErrorOptions) {
    super(message, options);
    this.name = "CsvFormatError";
    this.row = row;
    this.column = column;
  }
}

export class ConfigurationImportError extends Error {
  readonly code: "INPUT_TOO_LARGE" | "INVALID_JSON";

  constructor(
    message: string,
    code: "INPUT_TOO_LARGE" | "INVALID_JSON",
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "ConfigurationImportError";
    this.code = code;
  }
}

export const MAX_CONFIGURATION_BYTES = 5 * 1024 * 1024;
export const MAX_CSV_BYTES = 5 * 1024 * 1024;
const MAX_CSV_ROWS = MAX_CONFIGURED_PILES + 1;
const MAX_CSV_CELL_BYTES = 64 * 1024;
const MAX_CONFIGURATION_ITEMS = 1000;

const integerRange = (minimum: number, maximum: number) => z.number().int().min(minimum).max(maximum);
const printableAscii = z.string().min(1).refine((text) => Buffer.byteLength(text, "ascii") <= 8 && /^[\x20-\x7e]+$/.test(text), "必须是 1 到 8 字节可打印 ASCII");
const qrCodeLink = z.string().trim().max(2048, "二维码链接最多 2048 个字符").refine((value) => value === "" || isHttpQrCodeLink(value), "二维码链接必须是有效的 HTTP/HTTPS 地址");
const qrCodeLinks = z.record(z.string(), qrCodeLink).default(() => ({})).superRefine((links, context) => {
  for (const key of Object.keys(links)) {
    if (!/^\d{2}$/.test(key)) context.addIssue({ code: "custom", path: [key], message: "二维码配置必须使用两位枪号" });
  }
});
const gunDisplayName = z.string().trim().max(40, "枪名称不能超过 40 个字符");
const gunDisplayNames = z.record(z.string(), gunDisplayName).default(() => ({})).superRefine((names, context) => {
  for (const key of Object.keys(names)) {
    if (!/^\d{2}$/.test(key)) context.addIssue({ code: "custom", path: [key], message: "枪名称配置必须使用两位枪号" });
  }
});

function validHost(host: string): boolean {
  if (isIP(host) !== 0) return true;
  const rooted = host.endsWith(".");
  const candidate = rooted ? host.slice(0, -1) : host;
  if (!candidate || candidate.endsWith(".") || candidate.length > 253) return false;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(candidate)) return isIP(candidate) === 4;
  return candidate.split(".").every((label) => label.length >= 1 && label.length <= 63 && /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/.test(label));
}

const commonPileShape = {
  displayName: z.string().trim().max(40).default(() => ""),
  gunQrCodeLinks: qrCodeLinks,
  gunDisplayNames,
  pileType: z.enum(["AC", "DC"]).default("DC"),
  networkType: z.enum(["SIM", "LAN", "WAN", "OTHER"]).default("SIM"),
  simNumber: z.string().regex(/^\d{0,20}$/).default(() => ""),
  carrier: z.enum(["MOBILE", "TELECOM", "UNICOM", "OTHER"]).default("OTHER"),
  host: z.string().refine(validHost, "必须是有效 IPv4、IPv6 或 DNS 主机名").default(() => "127.0.0.1"),
  port: integerRange(1, 65535).default(() => 9000),
  loginTimeout: integerRange(1, 60).default(() => 10),
  heartbeatInterval: integerRange(1, 300).default(() => 10),
  reconnectDelays: z.array(integerRange(1, 300)).min(1).max(10).default(() => [1, 2, 5, 10, 30]),
};

const v16PileInputSchema = z
  .object({
    ...commonPileShape,
    pileCode: z.string().regex(/^\d{14}$/),
    protocolFamily: z.literal("V16").optional(),
  ratedPowerKw: z.string().max(16).regex(/^\d{1,12}(?:\.\d{1,3})?$/).refine((value) => /[1-9]/.test(value), "额定功率必须大于 0"),
  gunCount: integerRange(1, 8).default(() => 2),
  protocolVersion: integerRange(10, 99).default(() => 16),
  programVersion: printableAscii.default(() => "V1.0"),
  authTimeout: integerRange(1, 120).default(() => 30),
  idleRealtimeInterval: integerRange(1, 3600).default(() => 300),
  chargingRealtimeInterval: integerRange(1, 300).default(() => 15),
  bmsInterval: integerRange(1, 300).default(() => 15),
  reconnectDelays: z.array(integerRange(1, 300)).min(1).max(10).default(() => [1, 2, 5, 10, 30]),
  disconnectPolicy: z.enum(["CONTINUE_LOCAL_CHARGING", "STOP_IMMEDIATELY"]).default("CONTINUE_LOCAL_CHARGING"),
  unpluggedStartPolicy: z.enum(["V16_WAIT_60_SECONDS", "STRICT_IMMEDIATE_FAILURE"]).default("V16_WAIT_60_SECONDS"),
  billRetryPolicy: z.enum(["THIRTY_SECOND_THREE_RETRIES", "FIVE_MINUTE_ONCE", "COMBINED_COMPATIBLE"]).default("THIRTY_SECOND_THREE_RETRIES"),
  defaultScenarioId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/).default(() => "normal"),
  nonstandardTest: z.boolean().optional(),
  })
  .strict()
  .superRefine((pile, context) => {
    if (pile.simNumber.length > 20) context.addIssue({ code: "custom", path: ["simNumber"], message: "SIM 卡号最多 20 位数字" });
  })
  .transform((pile) => ({
    ...pile,
    protocolFamily: "V16" as const,
    reconnectDelays: [...pile.reconnectDelays],
    nonstandardTest:
      pile.heartbeatInterval !== 10 ||
      pile.idleRealtimeInterval !== 300 ||
      pile.chargingRealtimeInterval !== 15 ||
      pile.bmsInterval !== 15,
  }));

const parameterArray = (minimum: number, maximum: number, length: number) => z.array(integerRange(minimum, maximum)).length(length);
const twoWheelPileInputSchema = z
  .object({
    ...commonPileShape,
    pileCode: z.string().regex(/^\d{16}$/),
    protocolFamily: z.literal("TWO_WHEEL"),
    portCount: integerRange(1, 8).default(() => 2),
    protocolVersion: integerRange(10, 99).default(() => 58),
    simNumber: z.string().regex(/^\d{20}$/),
    moduleId: z.string().regex(/^\d{16}$/),
    hardwareVersion: printableAscii,
    softwareId: printableAscii,
    softwareVersion: integerRange(0, 65535),
    signal: integerRange(0, 255),
    mode: integerRange(0, 2).default(() => 0),
    volume: integerRange(0, 8).default(() => 4),
    localCoinMinutes: integerRange(0, 999).default(() => 240),
    localCardMinutes: integerRange(0, 999).default(() => 240),
    cardFee: integerRange(0, 250).default(() => 10),
    cardRefund: integerRange(0, 1).default(() => 0),
    gearPower: parameterArray(0, 9990, 5).default(() => [1000, 2000, 3000, 4000, 5000]),
    stageRatio: parameterArray(1, 100, 5).default(() => [100, 100, 100, 100, 100]),
    fullStop: integerRange(0, 1).default(() => 1),
    floatPower: integerRange(10, 500).default(() => 100),
    floatSeconds: integerRange(120, 10800).default(() => 1800),
    deductionSeconds: integerRange(5, 3600).default(() => 300),
    password: integerRange(0, 65535).default(() => 8888),
    temperatureProtection: z.union([integerRange(50, 100), z.literal(0xff)]).default(() => 0xff),
    extendedGearPower: parameterArray(0, 9990, 3).default(() => [1000, 1000, 1000]),
    extendedStageRatio: parameterArray(1, 100, 3).default(() => [100, 100, 100]),
  })
  .strict()
  .superRefine((pile, context) => {
    if (pile.stageRatio[0] !== 100) context.addIssue({ code: "custom", path: ["stageRatio", 0], message: "第一档分档比例必须是 100" });
    for (let index = 1; index < pile.gearPower.length; index += 1) {
      if (pile.gearPower[index] <= pile.gearPower[index - 1]) context.addIssue({ code: "custom", path: ["gearPower", index], message: "高档位功率必须大于低档位" });
    }
  })
  .transform((pile) => ({
    ...pile,
    reconnectDelays: [...pile.reconnectDelays],
    gearPower: [...pile.gearPower],
    stageRatio: [...pile.stageRatio],
    extendedGearPower: [...pile.extendedGearPower],
    extendedStageRatio: [...pile.extendedStageRatio],
  }));

const pileInputSchema = z.union([twoWheelPileInputSchema, v16PileInputSchema]);

export type PileInput = z.input<typeof pileInputSchema>;

export const pileConfigSchema = pileInputSchema;

export const pileListSchema = z
  .array(pileConfigSchema)
  .max(MAX_CONFIGURED_PILES)
  .superRefine((piles, context) => {
    const seen = new Set<string>();
    piles.forEach((pile, index) => {
      if (seen.has(pile.pileCode))
        context.addIssue({
          code: "custom",
          path: [index, "pileCode"],
          message: "桩号重复",
        });
      seen.add(pile.pileCode);
    });
  });

const identifier = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/);
const decimalText = (fractionDigits: number, integerDigits = 12) =>
  z
    .string()
    .max(integerDigits + fractionDigits + 1)
    .regex(
      new RegExp(`^\\d{1,${integerDigits}}(?:\\.\\d{1,${fractionDigits}})?$`),
    );
const protocolUintText = (maximum: bigint, maximumLength: number) =>
  z.string().superRefine((text, context) => {
    if (text.length > maximumLength) {
      context.addIssue({
        code: "custom",
        message: `最多 ${maximumLength} 位数字`,
      });
      return;
    }
    if (!/^\d+$/.test(text)) {
      context.addIssue({ code: "custom", message: "必须是十进制数字" });
      return;
    }
    if (BigInt(text) > maximum)
      context.addIssue({ code: "custom", message: "超出协议整数范围" });
  });
const protocolSignedText = (
  minimum: bigint,
  maximum: bigint,
  maximumLength: number,
) =>
  z.string().superRefine((text, context) => {
    if (text.length > maximumLength) {
      context.addIssue({
        code: "custom",
        message: `最多 ${maximumLength} 个字符`,
      });
      return;
    }
    if (!/^-?\d+$/.test(text) || /^-0+$/.test(text)) {
      context.addIssue({
        code: "custom",
        message: "必须是规范有符号十进制整数",
      });
      return;
    }
    const value = BigInt(text);
    if (value < minimum || value > maximum)
      context.addIssue({ code: "custom", message: "超出协议整数范围" });
  });
const fixedHex = (bytes: number) =>
  z.string().regex(new RegExp(`^[0-9a-fA-F]{${bytes * 2}}$`));
const bmsHandshakeSchema = z
  .object({
    bmsProtocolVersion: fixedHex(3),
    batteryType: z.union([
      z.literal(1),
      z.literal(2),
      z.literal(3),
      z.literal(4),
      z.literal(5),
      z.literal(6),
      z.literal(7),
      z.literal(8),
      z.literal(255),
    ]),
    ratedCapacityTenthsAh: protocolUintText(65535n, 5),
    ratedTotalVoltageTenths: protocolUintText(65535n, 5),
    manufacturer: z.string().regex(/^[\x20-\x7e]{0,4}$/),
    batteryPackSerial: fixedHex(4),
    manufactureYear: integerRange(1985, 2235),
    manufactureMonth: integerRange(1, 12),
    manufactureDay: integerRange(1, 31),
    chargeCount: protocolUintText(0xffffffn, 8),
    property: z.union([z.literal(0), z.literal(1)]),
    vin: z.string().regex(/^[\x20-\x7e]{17}$/),
    softwareVersion: fixedHex(8),
  })
  .strict()
  .superRefine((value, context) => {
    const date = new Date(
      Date.UTC(
        value.manufactureYear,
        value.manufactureMonth - 1,
        value.manufactureDay,
      ),
    );
    if (
      date.getUTCFullYear() !== value.manufactureYear ||
      date.getUTCMonth() !== value.manufactureMonth - 1 ||
      date.getUTCDate() !== value.manufactureDay
    )
      context.addIssue({
        code: "custom",
        path: ["manufactureDay"],
        message: "生产日期无效",
      });
  });
const bmsParametersSchema = z
  .object({
    maxCellVoltageHundredths: protocolUintText(2400n, 4),
    maxChargeCurrentTenths: protocolSignedText(-4000n, 61535n, 6),
    nominalEnergyTenths: protocolUintText(10000n, 5),
    maxTotalVoltageTenths: protocolUintText(65535n, 5),
    maxTemperatureCelsius: integerRange(-50, 200),
    socTenthsPercent: protocolUintText(1000n, 4),
    currentBatteryVoltageRaw: protocolUintText(65535n, 5),
  })
  .strict();
const bmsDemandSchema = z
  .object({
    requestedVoltageTenths: protocolUintText(65535n, 5),
    requestedCurrentTenths: protocolSignedText(-4000n, 61535n, 6),
    chargingMode: z.union([z.literal(1), z.literal(2)]),
  })
  .strict();
const bmsScenarioSchema = z
  .object({
    bmsReportIntervalSeconds: integerRange(1, 300),
    handshake: bmsHandshakeSchema,
    parameters: bmsParametersSchema,
    demand: bmsDemandSchema,
  })
  .strict();
export const scenarioSpeedSchema = z.number().refine(
  isScenarioSpeed,
  "仅支持 1、10、60、3600 倍速",
);

export const scenarioSchema = z
  .object({
    id: identifier,
    name: z.string().min(1).max(80),
    pileType: z.enum(["AC", "DC", "BOTH"]),
    mode: z.enum(["AUTO", "MANUAL"]),
    powerMode: z.enum(["POWER", "VOLTAGE_CURRENT"]),
    powerKw: decimalText(3),
    voltageV: decimalText(1),
    currentA: decimalText(1),
    batteryCapacityKwh: decimalText(4),
    batteryTemperatureCelsius: integerRange(-50, 200),
    realtimeReportIntervalSeconds: integerRange(1, 300),
    bms: bmsScenarioSchema.nullable(),
    initialSoc: integerRange(0, 100),
    targetSoc: integerRange(0, 100),
    speed: scenarioSpeedSchema,
    endCondition: z.enum(["NONE", "SOC", "ENERGY", "AMOUNT", "DURATION"]),
    endTarget: z.string(),
  })
  .strict()
  .superRefine((scenario, context) => {
    const invalid = (message: string) =>
      context.addIssue({ code: "custom", path: ["endTarget"], message });
    if (
      scenario.pileType === "AC" ? scenario.bms !== null : scenario.bms === null
    ) {
      context.addIssue({
        code: "custom",
        path: ["bms"],
        message: "交流场景必须为 null，直流或混合场景必须提供完整 BMS 参数",
      });
    }
    if (scenario.endCondition === "NONE" && scenario.endTarget !== "")
      invalid("无结束条件时目标必须为空");
    if (scenario.endCondition === "SOC") {
      if (
        scenario.endTarget.length > 3 ||
        !/^\d+$/.test(scenario.endTarget) ||
        BigInt(scenario.endTarget) > 100n ||
        BigInt(scenario.endTarget) !== BigInt(scenario.targetSoc) ||
        scenario.initialSoc > scenario.targetSoc
      )
        invalid("SOC 目标必须等于 targetSoc 且在 0 到 100 之间");
    }
    if (scenario.endCondition === "DURATION") {
      if (
        scenario.endTarget.length > 16 ||
        !/^\d+$/.test(scenario.endTarget) ||
        BigInt(scenario.endTarget) < 1n ||
        BigInt(scenario.endTarget) > BigInt(Number.MAX_SAFE_INTEGER)
      )
        invalid("时长必须是正整数秒");
    }
    if (
      scenario.endCondition === "ENERGY" ||
      scenario.endCondition === "AMOUNT"
    ) {
      if (
        scenario.endTarget.length > 17 ||
        !/^\d{1,12}(?:\.\d{1,4})?$/.test(scenario.endTarget) ||
        !/[1-9]/.test(scenario.endTarget)
      )
        invalid("目标必须是最多四位小数的正数");
    }
  });

const uint32Text = protocolUintText(0xffff_ffffn, 10);
export const RATE_FIELDS = [
  "sharpElectricityRate",
  "sharpServiceRate",
  "peakElectricityRate",
  "peakServiceRate",
  "flatElectricityRate",
  "flatServiceRate",
  "valleyElectricityRate",
  "valleyServiceRate",
] as const;
export const rateSettingSchema = z
  .object({
    modelCode: z.string().regex(/^\d{4}$/),
    sharpElectricityRate: uint32Text,
    sharpServiceRate: uint32Text,
    peakElectricityRate: uint32Text,
    peakServiceRate: uint32Text,
    flatElectricityRate: uint32Text,
    flatServiceRate: uint32Text,
    valleyElectricityRate: uint32Text,
    valleyServiceRate: uint32Text,
    lossPercent: integerRange(0, 100),
    periods: z.array(integerRange(0, 3)).length(48),
  })
  .strict();

export const configurationSchema = z
  .object({
    schemaVersion: z.literal(1),
    piles: pileListSchema,
    scenarios: z.array(scenarioSchema).max(MAX_CONFIGURATION_ITEMS),
    rateSettings: z.array(rateSettingSchema).max(MAX_CONFIGURATION_ITEMS),
  })
  .strict();
export type PileConfig = z.output<typeof pileConfigSchema>;
export type Scenario = z.output<typeof scenarioSchema>;
export type RateSetting = z.output<typeof rateSettingSchema>;
export type Configuration = z.output<typeof configurationSchema>;

export function exportConfigurationJson(value: Configuration): string {
  return JSON.stringify(configurationSchema.parse(value), null, 2);
}

export function importConfigurationJson(value: string): Configuration {
  if (Buffer.byteLength(value, "utf8") > MAX_CONFIGURATION_BYTES)
    throw new ConfigurationImportError(
      "配置 JSON 超过 5 MiB 限制",
      "INPUT_TOO_LARGE",
    );
  try {
    return configurationSchema.parse(JSON.parse(value));
  } catch (error) {
    throw new ConfigurationImportError(
      "配置 JSON 解析或校验失败",
      "INVALID_JSON",
      {
        cause: error,
      },
    );
  }
}

const CSV_HEADERS = PILE_FIELD_DESCRIPTORS.map((field) => field.key);
const TWO_WHEEL_CSV_HEADERS = [
  "protocolFamily",
  ...TWO_WHEEL_FIELD_DESCRIPTORS.map((field) => field.key),
] as const;
const NUMERIC_FIELDS = new Set([
  "gunCount",
  "protocolVersion",
  "port",
  "loginTimeout",
  "authTimeout",
  "heartbeatInterval",
  "idleRealtimeInterval",
  "chargingRealtimeInterval",
  "bmsInterval",
  "softwareVersion",
  "signal",
  "portCount",
  "mode",
  "volume",
  "localCoinMinutes",
  "localCardMinutes",
  "cardFee",
  "cardRefund",
  "fullStop",
  "floatPower",
  "floatSeconds",
  "deductionSeconds",
  "password",
  "temperatureProtection",
]);
const ARRAY_FIELDS = new Set(["reconnectDelays", "gearPower", "stageRatio", "extendedGearPower", "extendedStageRatio"]);
const FORMULA_PREFIX = /^[=+\-@]/;

function csvCell(value: string): string {
  const protectedValue =
    FORMULA_PREFIX.test(value) || value.startsWith("'") ? `'${value}` : value;
  return /[",\r\n]/.test(protectedValue)
    ? `"${protectedValue.replaceAll('"', '""')}"`
    : protectedValue;
}

function parseCsv(text: string): string[][] {
  if (Buffer.byteLength(text, "utf8") > MAX_CSV_BYTES)
    throw new CsvFormatError("CSV 超过 5 MiB 限制", 1, 1);
  if (text === "") throw new CsvFormatError("CSV 不能为空", 1, 1);
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let state: "unquoted" | "quoted" | "afterQuote" = "unquoted";
  const error = (message: string) => {
    throw new CsvFormatError(message, rows.length + 1, row.length + 1);
  };
  const finishField = () => {
    if (Buffer.byteLength(cell, "utf8") > MAX_CSV_CELL_BYTES)
      error("CSV 单元格超过 64 KiB 限制");
    row.push(cell);
    cell = "";
    state = "unquoted";
  };
  const finishRecord = () => {
    finishField();
    if (row.length === 1 && row[0] === "") error("不允许空记录");
    if (rows.length + 1 > MAX_CSV_ROWS)
      throw new CsvFormatError(
        `CSV 最多包含 1 行表头和 ${MAX_CONFIGURED_PILES} 行数据`,
        rows.length + 1,
        1,
      );
    rows.push(row);
    row = [];
  };
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (state === "quoted") {
      if (character === '"' && text[index + 1] === '"') {
        cell += '"';
        index += 1;
      } else if (character === '"') state = "afterQuote";
      else cell += character;
      continue;
    }
    if (state === "afterQuote" && character !== "," && character !== "\r")
      error("结束引号后只能是逗号、CRLF 或文件结尾");
    if (character === '"') {
      if (state === "unquoted" && cell === "") state = "quoted";
      else error("未加引号字段中不能出现双引号");
    } else if (character === ",") finishField();
    else if (character === "\r") {
      if (text[index + 1] !== "\n") error("CR 必须与 LF 成对");
      finishRecord();
      index += 1;
      if (index === text.length - 1) return rows;
    } else if (character === "\n") error("LF 必须由 CR 引导");
    else {
      if (state === "afterQuote") error("结束引号后存在非法字符");
      cell += character;
    }
  }
  if (state === "quoted") error("CSV 引号未闭合");
  finishRecord();
  return rows;
}

export function exportPilesCsv(value: readonly PileConfig[]): string {
  const piles = pileListSchema.parse(value);
  const hasTwoWheel = piles.some((pile) => pile.protocolFamily === "TWO_WHEEL");
  if (hasTwoWheel && piles.some((pile) => pile.protocolFamily !== "TWO_WHEEL"))
    throw new CsvFormatError("汽车协议和两轮协议不能混合导出到同一个 CSV", 1, 1);
  const headers = hasTwoWheel ? TWO_WHEEL_CSV_HEADERS : CSV_HEADERS;
  const rows = piles.map((pile) =>
    headers.map((header) => {
      const fieldValue = header === "protocolFamily"
        ? pile.protocolFamily
        : (pile as unknown as Record<string, unknown>)[header];
      return csvCell(
        fieldValue === undefined
          ? ""
          : Array.isArray(fieldValue)
          ? JSON.stringify(fieldValue)
          : String(fieldValue),
      );
    }).join(","),
  );
  return [headers.join(","), ...rows].join("\r\n");
}

export function importPilesCsv(value: string): PileConfig[] {
  const rows = parseCsv(value);
  const headers = rows.shift();
  const expectedHeaders = headers && headers.length === TWO_WHEEL_CSV_HEADERS.length && headers.every((header, index) => header === TWO_WHEEL_CSV_HEADERS[index])
    ? TWO_WHEEL_CSV_HEADERS
    : headers && headers.length === CSV_HEADERS.length && headers.every((header, index) => header === CSV_HEADERS[index])
      ? CSV_HEADERS
      : undefined;
  if (!headers || !expectedHeaders) {
    const referenceHeaders = headers?.includes("protocolFamily") ? TWO_WHEEL_CSV_HEADERS : CSV_HEADERS;
    const headerMismatch = headers
      ? referenceHeaders.findIndex((header, index) => headers[index] !== header)
      : 0;
    const column =
      headerMismatch >= 0
        ? headerMismatch + 1
        : Math.min(headers?.length ?? 0, referenceHeaders.length) + 1;
    const cause = new Error("CSV 表头字段集合或顺序不匹配");
    throw new CsvFormatError(
      "CSV 表头必须与桩配置字段完全一致，且不能缺失、重复或包含未知字段",
      1,
      column,
      { cause },
    );
  }
  const piles = rows.map((row, rowIndex) => {
    const csvRow = rowIndex + 2;
    if (row.length !== expectedHeaders.length) {
      const column =
        row.length < expectedHeaders.length ? row.length + 1 : expectedHeaders.length + 1;
      const cause = new Error(
        `期望 ${expectedHeaders.length} 列，实际 ${row.length} 列`,
      );
      throw new CsvFormatError("CSV 数据列数与表头不一致", csvRow, column, {
        cause,
      });
    }
    const result: Record<string, unknown> = {};
    expectedHeaders.forEach((header, index) => {
      let content = row[index];
      if (
        content.startsWith("''") ||
        (content.startsWith("'") && FORMULA_PREFIX.test(content.slice(1)))
      )
        content = content.slice(1);
      try {
        if (ARRAY_FIELDS.has(header)) result[header] = JSON.parse(content);
        else if (NUMERIC_FIELDS.has(header)) {
          if (!/^\d+$/.test(content))
            throw new TypeError("数值列必须是非负十进制整数");
          const numeric = Number(content);
          if (!Number.isSafeInteger(numeric))
            throw new RangeError("数值列超出安全整数范围");
          result[header] = numeric;
        } else result[header] = content;
      } catch (error) {
        throw new CsvFormatError(
          `CSV 字段 ${header} 转换失败`,
          csvRow,
          index + 1,
          { cause: error },
        );
      }
    });
    const parsed = pileConfigSchema.safeParse(result);
    if (!parsed.success) {
      const field = parsed.error.issues[0]?.path[0];
      const column =
        typeof field === "string" ? Math.max(1, (Array.from(expectedHeaders) as readonly string[]).indexOf(field) + 1) : 1;
      throw new CsvFormatError("CSV 行配置校验失败", csvRow, column, {
        cause: parsed.error,
      });
    }
    return parsed.data;
  });
  const parsed = pileListSchema.safeParse(piles);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const row = typeof issue?.path[0] === "number" ? issue.path[0] + 2 : 2;
    const field = issue?.path[1];
    const column =
      typeof field === "string" ? Math.max(1, (Array.from(expectedHeaders) as readonly string[]).indexOf(field) + 1) : 1;
    throw new CsvFormatError("CSV 桩配置集合校验失败", row, column, {
      cause: parsed.error,
    });
  }
  return parsed.data;
}
