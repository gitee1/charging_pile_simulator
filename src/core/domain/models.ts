import { isIP } from "node:net";

import { z } from "zod";

import { isScenarioSpeed } from "./scenario-speed";
import { pileConfigSchema, pileListSchema } from "./pile-fields";

export { SCENARIO_SPEEDS, type ScenarioSpeed } from "./scenario-speed";
export { PILE_DEFAULTS, PILE_FIELD_DESCRIPTORS, createDefaultPileConfig, pileConfigSchema, pileInputSchema, pileListSchema, type PileBaseDefaults, type PileFieldDescriptor, type PileFieldKey, type PileInput } from "./pile-fields";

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
const MAX_CSV_ROWS = 1001;
const MAX_CSV_CELL_BYTES = 64 * 1024;
const MAX_CONFIGURATION_ITEMS = 1000;

type FieldControl =
  | "text"
  | "number"
  | "decimal"
  | "select"
  | "number-list";
interface PileFieldMetadata<K extends string = string> {
  readonly key: K;
  readonly label: string;
  readonly control: FieldControl;
  readonly defaultValue?: unknown;
  readonly range?: readonly [number, number];
  readonly options?: readonly string[];
  readonly fractionDigits?: number;
  readonly defaultByPileType?: Readonly<Record<"AC" | "DC", string>>;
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

interface PileFieldDefinition<
  K extends string = string,
  S extends z.ZodType = z.ZodType,
> extends PileFieldMetadata<K> {
  schema: S;
  defaultFactory?: () => unknown;
}
function customField<const K extends string, S extends z.ZodType>(
  key: K,
  label: string,
  control: FieldControl,
  schema: S,
  metadata: Pick<
    PileFieldMetadata,
    "range" | "fractionDigits" | "defaultByPileType"
  > = {},
  defaultFactory?: () => unknown,
): PileFieldDefinition<K, S> {
  return {
    key,
    label,
    control,
    ...metadata,
    schema,
    defaultFactory,
  };
}
function numberField<const K extends string>(
  key: K,
  label: string,
  minimum: number,
  maximum: number,
  defaultValue: number,
) {
  return customField(
    key,
    label,
    "number",
    integerRange(minimum, maximum).default(() => defaultValue),
    { range: [minimum, maximum] },
    () => defaultValue,
  );
}
function enumField<
  const K extends string,
  const O extends readonly [string, ...string[]],
>(key: K, label: string, options: O, defaultValue: O[number]) {
  const schema = z.enum(options).default(() => defaultValue);
  return {
    key,
    label,
    control: "select" as const,
    options,
    schema,
    defaultFactory: () => defaultValue,
  } satisfies PileFieldDefinition<K, typeof schema>;
}

const PILE_FIELD_DEFINITIONS = [
  customField("pileCode", "桩号", "text", z.string().regex(/^\d{14}$/)),
  enumField("pileType", "桩类型", ["AC", "DC"], "DC"),
  customField(
    "ratedPowerKw",
    "额定功率(kW)",
    "decimal",
    z
      .string()
      .max(16)
      .regex(/^\d{1,12}(?:\.\d{1,3})?$/)
      .refine((value) => /[1-9]/.test(value), "额定功率必须大于 0"),
    {
      fractionDigits: 3,
      defaultByPileType: { AC: "7", DC: "120" },
    },
  ),
  numberField("gunCount", "枪数量", 1, 8, 2),
  numberField("protocolVersion", "协议版本", 10, 99, 16),
  customField(
    "programVersion",
    "程序版本",
    "text",
    printableAscii.default(() => "V1.0"),
    { range: [1, 8] },
    () => "V1.0",
  ),
  enumField("networkType", "网络类型", ["SIM", "LAN", "WAN", "OTHER"], "SIM"),
  customField(
    "simNumber",
    "SIM卡号",
    "text",
    z
      .string()
      .regex(/^\d{0,20}$/)
      .default(() => ""),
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
    z
      .string()
      .refine(validHost, "必须是有效 IPv4、IPv6 或 DNS 主机名")
      .default(() => "127.0.0.1"),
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
    z
      .array(integerRange(1, 300))
      .min(1)
      .max(10)
      .default(() => [1, 2, 5, 10, 30]),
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
    z
      .string()
      .regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/)
      .default(() => "normal"),
    {},
    () => "normal",
  ),
] as const satisfies readonly PileFieldDefinition[];

type LegacyPileFieldKey = (typeof PILE_FIELD_DEFINITIONS)[number]["key"];
type LegacyPileFieldDescriptor = Readonly<PileFieldMetadata<LegacyPileFieldKey>>;

type SchemasFromDefinitions<D extends readonly PileFieldDefinition[]> = {
  [F in D[number] as F["key"]]: F["schema"];
};

function schemasFromDefinitions<const D extends readonly PileFieldDefinition[]>(
  definitions: D,
): SchemasFromDefinitions<D> {
  return Object.fromEntries(
    definitions.map((field) => [field.key, field.schema]),
  ) as SchemasFromDefinitions<D>;
}

const pileShape = schemasFromDefinitions(PILE_FIELD_DEFINITIONS);
const legacyPileInputSchema = z
  .object({ ...pileShape, nonstandardTest: z.boolean().optional() })
  .strict();

type LegacyPileInput = z.input<typeof legacyPileInputSchema>;

type PileBaseDefaultKey =
  | "pileType"
  | "gunCount"
  | "protocolVersion"
  | "programVersion"
  | "networkType"
  | "simNumber"
  | "carrier"
  | "host"
  | "port"
  | "loginTimeout"
  | "authTimeout"
  | "heartbeatInterval"
  | "idleRealtimeInterval"
  | "chargingRealtimeInterval"
  | "bmsInterval"
  | "reconnectDelays"
  | "disconnectPolicy"
  | "unpluggedStartPolicy"
  | "billRetryPolicy"
  | "defaultScenarioId";

type LegacyPileBaseDefaults = Readonly<
  Required<Pick<LegacyPileInput, PileBaseDefaultKey>>
>;

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const nested of Object.values(value)) deepFreeze(nested);
    Object.freeze(value);
  }
  return value;
}

function immutableDefault(factory: () => unknown): unknown {
  return deepFreeze(factory());
}

function defaultSnapshot(): LegacyPileBaseDefaults {
  return Object.fromEntries(
    PILE_FIELD_DEFINITIONS.flatMap((field) =>
      field.defaultFactory ? [[field.key, field.defaultFactory()]] : [],
    ),
  ) as LegacyPileBaseDefaults;
}

const LEGACY_PILE_DEFAULTS: LegacyPileBaseDefaults = deepFreeze(defaultSnapshot());
const LEGACY_PILE_FIELD_DESCRIPTORS = Object.freeze(
  PILE_FIELD_DEFINITIONS.map((field) => {
    const descriptor: LegacyPileFieldDescriptor = {
      key: field.key,
      label: field.label,
      control: field.control,
      ...("range" in field && field.range
        ? { range: Object.freeze([...field.range]) }
        : {}),
      ...("options" in field && field.options
        ? { options: Object.freeze([...field.options]) }
        : {}),
      ...("fractionDigits" in field && field.fractionDigits !== undefined
        ? { fractionDigits: field.fractionDigits }
        : {}),
      ...("defaultByPileType" in field && field.defaultByPileType
        ? { defaultByPileType: deepFreeze({ ...field.defaultByPileType }) }
        : {}),
    };
    if (field.defaultFactory)
      Object.defineProperty(descriptor, "defaultValue", {
        enumerable: true,
        get: () => immutableDefault(field.defaultFactory!),
      });
    return Object.freeze(descriptor);
  }),
) satisfies readonly LegacyPileFieldDescriptor[];
function createLegacyDefaultPileConfig(
  pileType: "AC" | "DC",
): Readonly<Omit<LegacyPileInput, "pileCode">> {
  const ratedPower = PILE_FIELD_DEFINITIONS.find(
    (field) => field.key === "ratedPowerKw",
  );
  if (
    !ratedPower ||
    !("defaultByPileType" in ratedPower) ||
    !ratedPower.defaultByPileType
  )
    throw new Error("Rated power defaults are not configured");
  return deepFreeze({
    ...defaultSnapshot(),
    pileType,
    ratedPowerKw: ratedPower.defaultByPileType[pileType],
  });
}

const legacyPileConfigSchema = legacyPileInputSchema.transform((pile) => ({
  ...pile,
  reconnectDelays: [...pile.reconnectDelays],
  nonstandardTest:
    pile.heartbeatInterval !== 10 ||
    pile.idleRealtimeInterval !== 300 ||
    pile.chargingRealtimeInterval !== 15 ||
    pile.bmsInterval !== 15,
}));

const legacyPileListSchema = z
  .array(legacyPileConfigSchema)
  .max(MAX_CONFIGURATION_ITEMS)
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

void LEGACY_PILE_DEFAULTS;
void LEGACY_PILE_FIELD_DESCRIPTORS;
void createLegacyDefaultPileConfig;
void legacyPileListSchema;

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
    piles: pileListSchema.max(MAX_CONFIGURATION_ITEMS),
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

const CSV_HEADERS = PILE_FIELD_DEFINITIONS.map((field) => field.key);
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
        "CSV 最多包含 1 行表头和 1000 行数据",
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
  const rows = piles.map((pile) =>
    CSV_HEADERS.map((header) => {
      const fieldValue = pile[header];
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
  const headerMismatch = headers
    ? CSV_HEADERS.findIndex((header, index) => headers[index] !== header)
    : 0;
  if (
    !headers ||
    headers.length !== CSV_HEADERS.length ||
    headerMismatch >= 0
  ) {
    const column =
      headerMismatch >= 0
        ? headerMismatch + 1
        : Math.min(headers?.length ?? 0, CSV_HEADERS.length) + 1;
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
    if (row.length !== headers.length) {
      const column =
        row.length < headers.length ? row.length + 1 : headers.length + 1;
      const cause = new Error(
        `期望 ${headers.length} 列，实际 ${row.length} 列`,
      );
      throw new CsvFormatError("CSV 数据列数与表头不一致", csvRow, column, {
        cause,
      });
    }
    const result: Record<string, unknown> = {};
    headers.forEach((header, index) => {
      let content = row[index];
      if (
        content.startsWith("''") ||
        (content.startsWith("'") && FORMULA_PREFIX.test(content.slice(1)))
      )
        content = content.slice(1);
      try {
        if (header === "reconnectDelays") result[header] = JSON.parse(content);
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
        typeof field === "string" ? Math.max(1, headers.indexOf(field) + 1) : 1;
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
      typeof field === "string" ? Math.max(1, headers.indexOf(field) + 1) : 1;
    throw new CsvFormatError("CSV 桩配置集合校验失败", row, column, {
      cause: parsed.error,
    });
  }
  return parsed.data;
}
