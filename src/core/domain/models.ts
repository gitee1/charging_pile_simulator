import { isIP } from "node:net";

import { z } from "zod";

export const PILE_DEFAULTS = {
  pileType: "DC",
  gunCount: 2,
  protocolVersion: 16,
  programVersion: "V1.0",
  networkType: "SIM",
  simNumber: "",
  carrier: "OTHER",
  host: "127.0.0.1",
  port: 9000,
  loginTimeout: 10,
  authTimeout: 30,
  heartbeatInterval: 10,
  idleRealtimeInterval: 300,
  chargingRealtimeInterval: 15,
  bmsInterval: 15,
  reconnectDelays: [1, 2, 5, 10, 30],
  disconnectPolicy: "CONTINUE_LOCAL_CHARGING",
  unpluggedStartPolicy: "V16_WAIT_60_SECONDS",
  billRetryPolicy: "THIRTY_SECOND_THREE_RETRIES",
  defaultScenarioId: "normal",
} as const;

type FieldControl = "text" | "number" | "select" | "number-list";
interface PileFieldDescriptor {
  key: string;
  label: string;
  control: FieldControl;
  defaultValue?: unknown;
  range?: readonly [number, number];
  options?: readonly string[];
}

export const PILE_FIELD_DESCRIPTORS = [
  { key: "pileCode", label: "桩号", control: "text" },
  {
    key: "pileType",
    label: "桩类型",
    control: "select",
    defaultValue: PILE_DEFAULTS.pileType,
    options: ["AC", "DC"],
  },
  {
    key: "gunCount",
    label: "枪数量",
    control: "number",
    defaultValue: PILE_DEFAULTS.gunCount,
    range: [1, 8],
  },
  {
    key: "protocolVersion",
    label: "协议版本",
    control: "number",
    defaultValue: PILE_DEFAULTS.protocolVersion,
    range: [10, 99],
  },
  {
    key: "programVersion",
    label: "程序版本",
    control: "text",
    defaultValue: PILE_DEFAULTS.programVersion,
    range: [1, 8],
  },
  {
    key: "networkType",
    label: "网络类型",
    control: "select",
    defaultValue: PILE_DEFAULTS.networkType,
    options: ["SIM", "LAN", "WAN", "OTHER"],
  },
  {
    key: "simNumber",
    label: "SIM卡号",
    control: "text",
    defaultValue: PILE_DEFAULTS.simNumber,
    range: [0, 20],
  },
  {
    key: "carrier",
    label: "运营商",
    control: "select",
    defaultValue: PILE_DEFAULTS.carrier,
    options: ["MOBILE", "TELECOM", "UNICOM", "OTHER"],
  },
  {
    key: "host",
    label: "平台主机",
    control: "text",
    defaultValue: PILE_DEFAULTS.host,
  },
  {
    key: "port",
    label: "平台端口",
    control: "number",
    defaultValue: PILE_DEFAULTS.port,
    range: [1, 65535],
  },
  {
    key: "loginTimeout",
    label: "登录应答超时",
    control: "number",
    defaultValue: PILE_DEFAULTS.loginTimeout,
    range: [1, 60],
  },
  {
    key: "authTimeout",
    label: "鉴权应答超时",
    control: "number",
    defaultValue: PILE_DEFAULTS.authTimeout,
    range: [1, 120],
  },
  {
    key: "heartbeatInterval",
    label: "心跳周期",
    control: "number",
    defaultValue: PILE_DEFAULTS.heartbeatInterval,
    range: [1, 300],
  },
  {
    key: "idleRealtimeInterval",
    label: "空闲实时数据周期",
    control: "number",
    defaultValue: PILE_DEFAULTS.idleRealtimeInterval,
    range: [1, 3600],
  },
  {
    key: "chargingRealtimeInterval",
    label: "充电实时数据周期",
    control: "number",
    defaultValue: PILE_DEFAULTS.chargingRealtimeInterval,
    range: [1, 300],
  },
  {
    key: "bmsInterval",
    label: "BMS数据周期",
    control: "number",
    defaultValue: PILE_DEFAULTS.bmsInterval,
    range: [1, 300],
  },
  {
    key: "reconnectDelays",
    label: "重连退避",
    control: "number-list",
    defaultValue: PILE_DEFAULTS.reconnectDelays,
    range: [1, 300],
  },
  {
    key: "disconnectPolicy",
    label: "充电断网策略",
    control: "select",
    defaultValue: PILE_DEFAULTS.disconnectPolicy,
    options: ["CONTINUE_LOCAL_CHARGING", "STOP_IMMEDIATELY"],
  },
  {
    key: "unpluggedStartPolicy",
    label: "未插枪启动策略",
    control: "select",
    defaultValue: PILE_DEFAULTS.unpluggedStartPolicy,
    options: ["V16_WAIT_60_SECONDS", "STRICT_IMMEDIATE_FAILURE"],
  },
  {
    key: "billRetryPolicy",
    label: "账单重试策略",
    control: "select",
    defaultValue: PILE_DEFAULTS.billRetryPolicy,
    options: [
      "THIRTY_SECOND_THREE_RETRIES",
      "FIVE_MINUTE_ONCE",
      "COMBINED_COMPATIBLE",
    ],
  },
  {
    key: "defaultScenarioId",
    label: "默认充电场景",
    control: "text",
    defaultValue: PILE_DEFAULTS.defaultScenarioId,
  },
] as const satisfies readonly PileFieldDescriptor[];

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
  if (host.length === 0 || host.length > 253) return false;
  return host
    .split(".")
    .every(
      (label) =>
        label.length >= 1 &&
        label.length <= 63 &&
        /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/.test(label),
    );
}

const reconnectSchema = z.array(integerRange(1, 300)).min(1).max(10);
const pileInputSchema = z
  .object({
    pileCode: z.string().regex(/^\d{14}$/),
    pileType: z.enum(["AC", "DC"]).default(PILE_DEFAULTS.pileType),
    gunCount: integerRange(1, 8).default(PILE_DEFAULTS.gunCount),
    protocolVersion: integerRange(10, 99).default(
      PILE_DEFAULTS.protocolVersion,
    ),
    programVersion: printableAscii.default(PILE_DEFAULTS.programVersion),
    networkType: z
      .enum(["SIM", "LAN", "WAN", "OTHER"])
      .default(PILE_DEFAULTS.networkType),
    simNumber: z
      .string()
      .regex(/^\d{0,20}$/)
      .default(PILE_DEFAULTS.simNumber),
    carrier: z
      .enum(["MOBILE", "TELECOM", "UNICOM", "OTHER"])
      .default(PILE_DEFAULTS.carrier),
    host: z
      .string()
      .refine(validHost, "必须是有效 IPv4、IPv6 或 DNS 主机名")
      .default(PILE_DEFAULTS.host),
    port: integerRange(1, 65535).default(PILE_DEFAULTS.port),
    loginTimeout: integerRange(1, 60).default(PILE_DEFAULTS.loginTimeout),
    authTimeout: integerRange(1, 120).default(PILE_DEFAULTS.authTimeout),
    heartbeatInterval: integerRange(1, 300).default(
      PILE_DEFAULTS.heartbeatInterval,
    ),
    idleRealtimeInterval: integerRange(1, 3600).default(
      PILE_DEFAULTS.idleRealtimeInterval,
    ),
    chargingRealtimeInterval: integerRange(1, 300).default(
      PILE_DEFAULTS.chargingRealtimeInterval,
    ),
    bmsInterval: integerRange(1, 300).default(PILE_DEFAULTS.bmsInterval),
    reconnectDelays: reconnectSchema.default([
      ...PILE_DEFAULTS.reconnectDelays,
    ]),
    disconnectPolicy: z
      .enum(["CONTINUE_LOCAL_CHARGING", "STOP_IMMEDIATELY"])
      .default(PILE_DEFAULTS.disconnectPolicy),
    unpluggedStartPolicy: z
      .enum(["V16_WAIT_60_SECONDS", "STRICT_IMMEDIATE_FAILURE"])
      .default(PILE_DEFAULTS.unpluggedStartPolicy),
    billRetryPolicy: z
      .enum([
        "THIRTY_SECOND_THREE_RETRIES",
        "FIVE_MINUTE_ONCE",
        "COMBINED_COMPATIBLE",
      ])
      .default(PILE_DEFAULTS.billRetryPolicy),
    defaultScenarioId: z
      .string()
      .regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/)
      .default(PILE_DEFAULTS.defaultScenarioId),
    nonstandardTest: z.boolean().optional(),
  })
  .strict();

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
    initialSoc: integerRange(0, 100),
    targetSoc: integerRange(0, 100),
    speed: integerRange(1, 3600),
    endCondition: z.enum(["NONE", "SOC", "ENERGY", "AMOUNT", "DURATION"]),
    endTarget: z.string(),
  })
  .strict()
  .superRefine((scenario, context) => {
    const hasTarget = decimalText.safeParse(scenario.endTarget).success;
    if (
      scenario.endCondition === "NONE" ? scenario.endTarget !== "" : !hasTarget
    ) {
      context.addIssue({
        code: "custom",
        path: ["endTarget"],
        message:
          scenario.endCondition === "NONE"
            ? "无结束条件时目标必须为空"
            : "结束目标必须是非负十进制文本",
      });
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
const FORMULA_PREFIX = /^[=+\-@\t\r]/;

function csvCell(value: string): string {
  const protectedValue = FORMULA_PREFIX.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(protectedValue)
    ? `"${protectedValue.replaceAll('"', '""')}"`
    : protectedValue;
}

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (quoted) {
      if (character === '"' && text[index + 1] === '"') {
        cell += '"';
        index += 1;
      } else if (character === '"') quoted = false;
      else cell += character;
    } else if (character === '"' && cell.length === 0) quoted = true;
    else if (character === ",") {
      row.push(cell);
      cell = "";
    } else if (character === "\r" && text[index + 1] === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
      index += 1;
    } else if (character === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += character;
  }
  if (quoted) throw new Error("CSV 引号未闭合");
  row.push(cell);
  rows.push(row);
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
        if (content.startsWith("'") && FORMULA_PREFIX.test(content.slice(1)))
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
