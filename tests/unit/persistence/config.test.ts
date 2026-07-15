import { describe, expect, it } from "vitest";

import {
  PILE_DEFAULTS,
  PILE_FIELD_DESCRIPTORS,
  configurationSchema,
  exportConfigurationJson,
  exportPilesCsv,
  importConfigurationJson,
  importPilesCsv,
  pileConfigSchema,
  pileListSchema,
  rateSettingSchema,
  scenarioSchema,
} from "../../../src/core/domain/models";

const validPile = () => ({
  pileCode: "00123456789012",
  pileType: "DC" as const,
  gunCount: 2,
  protocolVersion: 16,
  programVersion: "V1.6",
  networkType: "SIM" as const,
  simNumber: "000123456789",
  carrier: "MOBILE" as const,
  host: "platform.example.com",
  port: 9000,
  loginTimeout: 10,
  authTimeout: 30,
  heartbeatInterval: 10,
  idleRealtimeInterval: 300,
  chargingRealtimeInterval: 15,
  bmsInterval: 15,
  reconnectDelays: [1, 2, 5, 10, 30],
  disconnectPolicy: "CONTINUE_LOCAL_CHARGING" as const,
  unpluggedStartPolicy: "V16_WAIT_60_SECONDS" as const,
  billRetryPolicy: "THIRTY_SECOND_THREE_RETRIES" as const,
  defaultScenarioId: "normal-dc",
});

const validScenario = () => ({
  id: "normal-dc",
  name: "直流正常充电",
  pileType: "DC" as const,
  mode: "AUTO" as const,
  powerMode: "POWER" as const,
  powerKw: "060.000",
  voltageV: "750.0",
  currentA: "080.0",
  batteryCapacityKwh: "100.00",
  initialSoc: 20,
  targetSoc: 90,
  speed: 10,
  endCondition: "SOC" as const,
  endTarget: "090",
});

const validRate = () => ({
  modelCode: "0012",
  sharpElectricityRate: "000130000",
  sharpServiceRate: "000040000",
  peakElectricityRate: "120000",
  peakServiceRate: "40000",
  flatElectricityRate: "80000",
  flatServiceRate: "30000",
  valleyElectricityRate: "50000",
  valleyServiceRate: "20000",
  lossPercent: 5,
  periods: Array.from({ length: 48 }, (_, index) => index % 4),
});

describe("pile configuration schema", () => {
  it("preserves protocol-native text and derives the standard marker", () => {
    const parsed = pileConfigSchema.parse(validPile());
    expect(parsed).toMatchObject({
      pileCode: "00123456789012",
      simNumber: "000123456789",
      nonstandardTest: false,
    });
  });

  it.each([
    "1234567890123",
    "123456789012345",
    "1234567890123456",
    "1234567890123A",
  ])("rejects invalid pile code %s", (pileCode) => {
    expect(() =>
      pileConfigSchema.parse({ ...validPile(), pileCode }),
    ).toThrow();
  });

  it("rejects duplicate pile codes with a structured field path", () => {
    const duplicate = { ...validPile() };
    expect(
      pileListSchema.safeParse([validPile(), duplicate]).error?.issues,
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: [1, "pileCode"] }),
      ]),
    );
  });

  it.each([
    ["pileType", "BOTH"],
    ["gunCount", 0],
    ["gunCount", 9],
    ["protocolVersion", 9],
    ["protocolVersion", 100],
    ["protocolVersion", 16.1],
    ["programVersion", ""],
    ["programVersion", "123456789"],
    ["programVersion", "版本1"],
    ["programVersion", "A\n"],
    ["networkType", "WIFI"],
    ["simNumber", "123A"],
    ["simNumber", "1".repeat(21)],
    ["carrier", "UNKNOWN"],
    ["port", 0],
    ["port", 65536],
    ["loginTimeout", 0],
    ["loginTimeout", 61],
    ["authTimeout", 0],
    ["authTimeout", 121],
  ])("rejects %s=%s", (field, value) => {
    expect(() =>
      pileConfigSchema.parse({ ...validPile(), [field]: value }),
    ).toThrow();
  });

  it.each([
    ["127.0.0.1", true],
    ["2001:db8::1", true],
    ["localhost", true],
    ["a-b.example", true],
    ["", false],
    ["http://host", false],
    ["host:9000", false],
    ["bad..host", false],
    ["-bad.example", false],
  ])("validates endpoint host %s", (host, accepted) => {
    expect(pileConfigSchema.safeParse({ ...validPile(), host }).success).toBe(
      accepted,
    );
  });

  it.each([
    ["heartbeatInterval", 0],
    ["heartbeatInterval", 301],
    ["idleRealtimeInterval", 0],
    ["idleRealtimeInterval", 3601],
    ["chargingRealtimeInterval", 0],
    ["chargingRealtimeInterval", 301],
    ["bmsInterval", 0],
    ["bmsInterval", 301],
  ])("rejects invalid report interval %s=%s", (field, value) => {
    expect(() =>
      pileConfigSchema.parse({ ...validPile(), [field]: value }),
    ).toThrow();
  });

  it("derives nonstandardTest and ignores a forged input marker", () => {
    expect(
      pileConfigSchema.parse({ ...validPile(), nonstandardTest: true })
        .nonstandardTest,
    ).toBe(false);
    expect(
      pileConfigSchema.parse({
        ...validPile(),
        heartbeatInterval: 11,
        nonstandardTest: false,
      }).nonstandardTest,
    ).toBe(true);
  });

  it("rejects runtime socket state from persisted pile configuration", () => {
    expect(() =>
      pileConfigSchema.parse({ ...validPile(), socket: { connected: true } }),
    ).toThrow();
  });

  it.each([[[]], [[0]], [[301]], [[1.5]], [Array(11).fill(1)]])(
    "rejects reconnect delays %j",
    (reconnectDelays) => {
      expect(() =>
        pileConfigSchema.parse({ ...validPile(), reconnectDelays }),
      ).toThrow();
    },
  );

  it("applies defaults from descriptors and owns reconnect arrays", () => {
    const input = {
      ...validPile(),
      protocolVersion: undefined,
      reconnectDelays: undefined,
    };
    const first = pileConfigSchema.parse(input);
    const second = pileConfigSchema.parse(input);
    expect(first.protocolVersion).toBe(PILE_DEFAULTS.protocolVersion);
    expect(first.reconnectDelays).toEqual(PILE_DEFAULTS.reconnectDelays);
    expect(first.reconnectDelays).not.toBe(second.reconnectDelays);
    expect(
      PILE_FIELD_DESCRIPTORS.find((field) => field.key === "protocolVersion")
        ?.defaultValue,
    ).toBe(PILE_DEFAULTS.protocolVersion);
    expect(PILE_FIELD_DESCRIPTORS.map((field) => field.key)).not.toContain(
      "nonstandardTest",
    );
  });

  it.each([
    ["disconnectPolicy", "LATER"],
    ["unpluggedStartPolicy", "WAIT"],
    ["billRetryPolicy", "FOREVER"],
    ["defaultScenarioId", ""],
    ["defaultScenarioId", "../escape"],
  ])("rejects invalid policy field %s", (field, value) => {
    expect(() =>
      pileConfigSchema.parse({ ...validPile(), [field]: value }),
    ).toThrow();
  });
});

describe("scenario and rate settings", () => {
  it("keeps strict decimal text unchanged and contains no runtime state", () => {
    const scenario = scenarioSchema.parse(validScenario());
    expect(scenario.powerKw).toBe("060.000");
    expect(scenario).not.toHaveProperty("socket");
    expect(scenario).not.toHaveProperty("timer");
  });

  it("rejects runtime timer and socket state from serializable models", () => {
    expect(() =>
      scenarioSchema.parse({ ...validScenario(), timer: "runtime-only" }),
    ).toThrow();
    expect(() =>
      rateSettingSchema.parse({ ...validRate(), socket: "runtime-only" }),
    ).toThrow();
  });

  it("requires a protocol-native target only for an active end condition", () => {
    expect(
      scenarioSchema.parse({
        ...validScenario(),
        endCondition: "NONE",
        endTarget: "",
      }).endTarget,
    ).toBe("");
    expect(() =>
      scenarioSchema.parse({ ...validScenario(), endTarget: "" }),
    ).toThrow();
    expect(() =>
      scenarioSchema.parse({
        ...validScenario(),
        endCondition: "NONE",
        endTarget: "90",
      }),
    ).toThrow();
  });

  it.each([
    ["id", ""],
    ["pileType", "UNKNOWN"],
    ["mode", "SCRIPT"],
    ["powerMode", "WATTS"],
    ["powerKw", " 60"],
    ["voltageV", "1e3"],
    ["currentA", "-1"],
    ["batteryCapacityKwh", ".5"],
    ["initialSoc", -1],
    ["targetSoc", 101],
    ["speed", 0],
    ["speed", 3601],
    ["endCondition", "TIME"],
  ])("rejects invalid scenario %s=%s", (field, value) => {
    expect(() =>
      scenarioSchema.parse({ ...validScenario(), [field]: value }),
    ).toThrow();
  });

  it("validates uint32 rates with bigint while preserving leading zeroes", () => {
    const parsed = rateSettingSchema.parse(validRate());
    expect(parsed.sharpElectricityRate).toBe("000130000");
    expect(() =>
      rateSettingSchema.parse({
        ...validRate(),
        peakElectricityRate: "4294967296",
      }),
    ).toThrow();
    expect(() =>
      rateSettingSchema.parse({ ...validRate(), peakElectricityRate: "1e5" }),
    ).toThrow();
  });

  it.each([
    { modelCode: "012" },
    { modelCode: "12345" },
    { lossPercent: -1 },
    { lossPercent: 101 },
    { periods: Array(47).fill(0) },
    { periods: [...Array(47).fill(0), 4] },
  ])("rejects invalid rate settings %j", (change) => {
    expect(() =>
      rateSettingSchema.parse({ ...validRate(), ...change }),
    ).toThrow();
  });
});

describe("configuration import and export", () => {
  const config = () => ({
    schemaVersion: 1 as const,
    piles: [validPile()],
    scenarios: [validScenario()],
    rateSettings: [validRate()],
  });

  it("round trips every JSON field without converting protocol integers to numbers", () => {
    const parsed = configurationSchema.parse(config());
    expect(importConfigurationJson(exportConfigurationJson(parsed))).toEqual(
      parsed,
    );
    expect(exportConfigurationJson(parsed)).toContain('"000130000"');
  });

  it("round trips every pile CSV field including arrays, commas, quotes and formula-like text", () => {
    const pile = {
      ...validPile(),
      programVersion: '=V,1"',
      reconnectDelays: [1, 300],
    };
    const csv = exportPilesCsv([pileConfigSchema.parse(pile)]);
    expect(csv).toContain("'=V,1\"");
    expect(importPilesCsv(csv)).toEqual([pileConfigSchema.parse(pile)]);
  });

  it("rejects CSV missing, duplicate, unknown headers and duplicate pile codes", () => {
    const csv = exportPilesCsv([pileConfigSchema.parse(validPile())]);
    const lines = csv.split("\r\n");
    expect(() =>
      importPilesCsv(`${lines[0].replace("pileCode,", "")}\r\n${lines[1]}`),
    ).toThrow();
    expect(() =>
      importPilesCsv(`${lines[0]},pileCode\r\n${lines[1]},00123456789012`),
    ).toThrow();
    expect(() =>
      importPilesCsv(`${lines[0]},unknown\r\n${lines[1]},x`),
    ).toThrow();
    expect(() => importPilesCsv(`${csv}\r\n${lines[1]}`)).toThrowError(
      expect.objectContaining({ name: "ZodError" }),
    );
  });
});
