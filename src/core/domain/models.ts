import { isIP } from "node:net";

import { z } from "zod";

export class CsvFormatError extends Error {
  readonly row: number;
  readonly column: number;

  constructor(message: string, row = 1, column = 1) {
    super(message);
    this.name = "CsvFormatError";
    this.row = row;
    this.column = column;
  }
}

type FieldControl = "text" | "number" | "select" | "number-list";
interface PileFieldDescriptor {
  key: string;
  label: string;
  control: FieldControl;
  defaultValue?: unknown;
  range?: readonly [number, number];
  options?: readonly string[];
}

const integerRange = (minimum: number, maximum: number) =>
  z.number().int().min(minimum).max(maximum);
const printableAscii = z
  .string()
  .min(1)
  .refine(
    (text) =>
      Buffer.byteLength(text, "ascii") <= 8 && /^[\x20-\x7e]+$/.test(text),
    "必须是 1 到 8 字节可打印 ASCII",
  );

function validHost(host: string): boolean {
  if (isIP(host) !== 0) return true;
  const rooted = host.endsWith(".");
  const candidate = rooted ? host.slice(0, -1) : host;
  if (!candidate || candidate.endsWith(".") || candidate.length > 253)
    return false;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(candidate)) return isIP(candidate) === 4;
  return candidate
    .split(".")
    .every(
      (label) =>
        label.length >= 1 &&
        label.length <= 63 &&
        /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/.test(label),
    );
}

interface PileFieldDefinition extends PileFieldDescriptor {
  schema: z.ZodType;
  defaultFactory?: () => unknown;
}
function customField(
  key: string,
  label: string,
  control: FieldControl,
  schema: z.ZodType,
  metadata: Pick<PileFieldDescriptor, "range"> = {},
  defaultFactory?: () => unknown,
): PileFieldDefinition {
  return {
    key,
    label,
    control,
    ...metadata,
    schema: defaultFactory ? schema.default(defaultFactory) : schema,
    defaultFactory,
  };
}
function numberField(
  key: string,
  label: string,
  minimum: number,
  maximum: number,
  defaultValue: number,
): PileFieldDefinition {
  return customField(
    key,
    label,
    "number",
    integerRange(minimum, maximum),
    { range: [minimum, maximum] },
    () => defaultValue,
  );
}
function enumField(
  key: string,
  label: string,
  options: readonly [string, ...string[]],
  defaultValue: string,
): PileFieldDefinition {
  return {
    key,
    label,
    control: "select",
    options,
    schema: z.enum(options).default(() => defaultValue),
    defaultFactory: () => defaultValue,
  };
}

const PILE_FIELD_DEFINITIONS: readonly PileFieldDefinition[] = [
  customField("pileCode", "桩号", "text", z.string().regex(/^\d{14}$/)),
  enumField("pileType", "桩类型", ["AC", "DC"], "DC"),
  numberField("gunCount", "枪数量", 1, 8, 2),
  numberField("protocolVersion", "协议版本", 10, 99, 16),
  customField(
    "programVersion",
    "程序版本",
    "text",
    printableAscii,
    { range: [1, 8] },
    () => "V1.0",
  ),
  enumField("networkType", "网络类型", ["SIM", "LAN", "WAN", "OTHER"], "SIM"),
  customField(
    "simNumber",
    "SIM卡号",
    "text",
    z.string().regex(/^\d{0,20}$/),
    { range: [0, 20] },
    () => "",
  ),
  enumField(
    "carrier",
    "运营商",
    ["MOBILE", "TELECOM", "UNICOM", "OTHER"],
    "OTHER",
  ),
  customField(
    "host",
    "平台主机",
    "text",
    z.string().refine(validHost, "必须是有效 IPv4、IPv6 或 DNS 主机名"),
    {},
    () => "127.0.0.1",
  ),
  numberField("port", "平台端口", 1, 65535, 9000),
  numberField("loginTimeout", "登录应答超时", 1, 60, 10),
  numberField("authTimeout", "鉴权应答超时", 1, 120, 30),
  numberField("heartbeatInterval", "心跳周期", 1, 300, 10),
  numberField("idleRealtimeInterval", "空闲实时数据周期", 1, 3600, 300),
  numberField("chargingRealtimeInterval", "充电实时数据周期", 1, 300, 15),
  numberField("bmsInterval", "BMS数据周期", 1, 300, 15),
  customField(
    "reconnectDelays",
    "重连退避",
    "number-list",
    z.array(integerRange(1, 300)).min(1).max(10),
    { range: [1, 300] },
    () => [1, 2, 5, 10, 30],
  ),
  enumField(
    "disconnectPolicy",
    "充电断网策略",
    ["CONTINUE_LOCAL_CHARGING", "STOP_IMMEDIATELY"],
    "CONTINUE_LOCAL_CHARGING",
  ),
  enumField(
    "unpluggedStartPolicy",
    "未插枪启动策略",
    ["V16_WAIT_60_SECONDS", "STRICT_IMMEDIATE_FAILURE"],
    "V16_WAIT_60_SECONDS",
  ),
  enumField(
    "billRetryPolicy",
    "账单重试策略",
    ["THIRTY_SECOND_THREE_RETRIES", "FIVE_MINUTE_ONCE", "COMBINED_COMPATIBLE"],
    "THIRTY_SECOND_THREE_RETRIES",
  ),
  customField(
    "defaultScenarioId",
    "默认充电场景",
    "text",
    z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/),
    {},
    () => "normal",
  ),
];

function defaultObject(): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const field of PILE_FIELD_DEFINITIONS)
    if (field.defaultFactory)
      Object.defineProperty(result, field.key, {
        enumerable: true,
        get: field.defaultFactory,
      });
  return result;
}
export const PILE_DEFAULTS = defaultObject() as {
  protocolVersion: number;
  reconnectDelays: number[];
  [key: string]: unknown;
};
export const PILE_FIELD_DESCRIPTORS: readonly PileFieldDescriptor[] =
  PILE_FIELD_DEFINITIONS.map((field) => {
    const descriptor: PileFieldDescriptor = {
      key: field.key,
      label: field.label,
      control: field.control,
      ...(field.range ? { range: field.range } : {}),
      ...(field.options ? { options: field.options } : {}),
    };
    if (field.defaultFactory)
      Object.defineProperty(descriptor, "defaultValue", {
        enumerable: true,
        get: field.defaultFactory,
      });
    return descriptor;
  });
export const DEFAULT_PILE_CONFIG = defaultObject();

interface PileInput {
  pileCode: string;
  pileType: "AC" | "DC";
  gunCount: number;
  protocolVersion: number;
  programVersion: string;
  networkType: "SIM" | "LAN" | "WAN" | "OTHER";
  simNumber: string;
  carrier: "MOBILE" | "TELECOM" | "UNICOM" | "OTHER";
  host: string;
  port: number;
  loginTimeout: number;
  authTimeout: number;
  heartbeatInterval: number;
  idleRealtimeInterval: number;
  chargingRealtimeInterval: number;
  bmsInterval: number;
  reconnectDelays: number[];
  disconnectPolicy: "CONTINUE_LOCAL_CHARGING" | "STOP_IMMEDIATELY";
  unpluggedStartPolicy: "V16_WAIT_60_SECONDS" | "STRICT_IMMEDIATE_FAILURE";
  billRetryPolicy:
    "THIRTY_SECOND_THREE_RETRIES" | "FIVE_MINUTE_ONCE" | "COMBINED_COMPATIBLE";
  defaultScenarioId: string;
  nonstandardTest?: boolean;
}
const pileShape = Object.fromEntries(
  PILE_FIELD_DEFINITIONS.map((field) => [field.key, field.schema]),
);
const pileInputSchema = z
  .object({ ...pileShape, nonstandardTest: z.boolean().optional() })
  .strict() as unknown as z.ZodType<PileInput>;

export const pileConfigSchema = pileInputSchema.transform((pile) => ({
  ...pile,
  reconnectDelays: [...pile.reconnectDelays],
  nonstandardTest:
    pile.heartbeatInterval !== 10 ||
    pile.idleRealtimeInterval !== 300 ||
    pile.chargingRealtimeInterval !== 15 ||
    pile.bmsInterval !== 15,
}));

export const pileListSchema = z
  .array(pileConfigSchema)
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
const decimalText = z.string().regex(/^\d+(?:\.\d+)?$/);
const protocolUintText = (maximum: bigint) =>
  z
    .string()
    .regex(/^\d+$/)
    .refine((text) => BigInt(text) <= maximum);
const protocolSignedText = (minimum: bigint, maximum: bigint) =>
  z
    .string()
    .regex(/^-?\d+$/)
    .refine(
      (text) =>
        !/^-0+$/.test(text) &&
        BigInt(text) >= minimum &&
        BigInt(text) <= maximum,
    );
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
    ratedCapacityTenthsAh: protocolUintText(65535n),
    ratedTotalVoltageTenths: protocolUintText(65535n),
    manufacturer: z.string().regex(/^[\x20-\x7e]{0,4}$/),
    batteryPackSerial: fixedHex(4),
    manufactureYear: integerRange(1985, 2235),
    manufactureMonth: integerRange(1, 12),
    manufactureDay: integerRange(1, 31),
    chargeCount: protocolUintText(0xffffffn),
    property: z.union([z.literal(0), z.literal(1)]),
    vin: z
      .string()
      .refine(
        (text) =>
          text === "" || (text.length === 17 && /^[\x20-\x7e]+$/.test(text)),
      ),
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
    maxCellVoltageHundredths: protocolUintText(2400n),
    maxChargeCurrentTenths: protocolSignedText(-4000n, 61535n),
    nominalEnergyTenths: protocolUintText(10000n),
    maxTotalVoltageTenths: protocolUintText(65535n),
    maxTemperatureCelsius: integerRange(-50, 200),
    socTenthsPercent: protocolUintText(1000n),
    currentBatteryVoltageRaw: protocolUintText(65535n),
  })
  .strict();
const bmsDemandSchema = z
  .object({
    requestedVoltageTenths: protocolUintText(65535n),
    requestedCurrentTenths: protocolSignedText(-4000n, 61535n),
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
export const scenarioSchema = z
  .object({
    id: identifier,
    name: z.string().min(1).max(80),
    pileType: z.enum(["AC", "DC", "BOTH"]),
    mode: z.enum(["AUTO", "MANUAL"]),
    powerMode: z.enum(["POWER", "VOLTAGE_CURRENT"]),
    powerKw: decimalText,
    voltageV: decimalText,
    currentA: decimalText,
    batteryCapacityKwh: decimalText,
    batteryTemperatureCelsius: integerRange(-50, 200),
    realtimeReportIntervalSeconds: integerRange(1, 300),
    bms: bmsScenarioSchema.nullable(),
    initialSoc: integerRange(0, 100),
    targetSoc: integerRange(0, 100),
    speed: integerRange(1, 3600),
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
        !/^\d+$/.test(scenario.endTarget) ||
        BigInt(scenario.endTarget) > 100n ||
        BigInt(scenario.endTarget) !== BigInt(scenario.targetSoc) ||
        scenario.initialSoc > scenario.targetSoc
      )
        invalid("SOC 目标必须等于 targetSoc 且在 0 到 100 之间");
    }
    if (scenario.endCondition === "DURATION") {
      if (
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
        !/^\d+(?:\.\d{1,4})?$/.test(scenario.endTarget) ||
        !/[1-9]/.test(scenario.endTarget)
      )
        invalid("目标必须是最多四位小数的正数");
    }
  });

const uint32Text = z
  .string()
  .regex(/^\d+$/)
  .refine((text) => BigInt(text) <= 0xffff_ffffn, "必须在 uint32 范围内");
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
    scenarios: z.array(scenarioSchema),
    rateSettings: z.array(rateSettingSchema),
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
  return configurationSchema.parse(JSON.parse(value));
}

const CSV_HEADERS = PILE_FIELD_DESCRIPTORS.map((field) => field.key);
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
]);
const FORMULA_PREFIX = /^[=+\-@]/;

function csvCell(value: string): string {
  const protectedValue =
    FORMULA_PREFIX.test(value) || value.startsWith("'") ? `'${value}` : value;
  return /[",\r\n]/.test(protectedValue)
    ? `"${protectedValue.replaceAll('"', '""')}"`
    : protectedValue;
}

function parseCsv(text: string): string[][] {
  if (text === "") throw new CsvFormatError("CSV 不能为空", 1, 1);
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let state: "unquoted" | "quoted" | "afterQuote" = "unquoted";
  const error = (message: string) => {
    throw new CsvFormatError(message, rows.length + 1, row.length + 1);
  };
  const finishField = () => {
    row.push(cell);
    cell = "";
    state = "unquoted";
  };
  const finishRecord = () => {
    finishField();
    if (row.length === 1 && row[0] === "") error("不允许空记录");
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
  const rows = piles.map((pile) =>
    CSV_HEADERS.map((header) => {
      const fieldValue = pile[header as keyof PileConfig];
      return csvCell(
        Array.isArray(fieldValue)
          ? JSON.stringify(fieldValue)
          : String(fieldValue),
      );
    }).join(","),
  );
  return [CSV_HEADERS.join(","), ...rows].join("\r\n");
}

export function importPilesCsv(value: string): PileConfig[] {
  const rows = parseCsv(value);
  const headers = rows.shift();
  if (
    !headers ||
    headers.length !== CSV_HEADERS.length ||
    headers.some((header, index) => header !== CSV_HEADERS[index])
  ) {
    throw new Error(
      "CSV 表头必须与桩配置字段完全一致，且不能缺失、重复或包含未知字段",
    );
  }
  const piles = rows
    .filter((row) => !(row.length === 1 && row[0] === ""))
    .map((row) => {
      if (row.length !== headers.length)
        throw new Error("CSV 数据列数与表头不一致");
      const result: Record<string, unknown> = {};
      headers.forEach((header, index) => {
        let content = row[index];
        if (
          content.startsWith("''") ||
          (content.startsWith("'") && FORMULA_PREFIX.test(content.slice(1)))
        )
          content = content.slice(1);
        result[header] =
          header === "reconnectDelays"
            ? JSON.parse(content)
            : NUMERIC_FIELDS.has(header)
              ? Number(content)
              : content;
      });
      return result;
    });
  return pileListSchema.parse(piles);
}
