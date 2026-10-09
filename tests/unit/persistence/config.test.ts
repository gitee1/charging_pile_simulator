import { Buffer } from "node:buffer";

import { describe, expect, expectTypeOf, it } from "vitest";

import {
  bmsDemandCodec,
  bmsHandshakeCodec,
  bmsParametersCodec,
} from "../../../src/core/protocol/messages/realtime";
import {
  createGunCode,
  createPileCode,
} from "../../../src/core/protocol/message-types";

import {
  CsvFormatError,
  PILE_DEFAULTS,
  PILE_FIELD_DESCRIPTORS,
  SCENARIO_SPEEDS,
  configurationSchema,
  createDefaultPileConfig,
  exportConfigurationJson,
  exportPilesCsv,
  importConfigurationJson,
  importPilesCsv,
  pileConfigSchema,
  pileListSchema,
  rateSettingSchema,
  scenarioSpeedSchema,
  scenarioSchema,
} from "../../../src/core/domain/models";
import type { PileConfig, PileInput, V16PileInput } from "../../../src/core/domain/models";

function asV16Pile(pile: PileConfig): Extract<PileConfig, { protocolFamily: "V16" }> {
  if (pile.protocolFamily !== "V16") throw new Error("expected V1.6 pile")
  return pile
}

type DescriptorKey = (typeof PILE_FIELD_DESCRIPTORS)[number]["key"];
const descriptorKeyProof = "pileCode" satisfies DescriptorKey;
void descriptorKeyProof;
// @ts-expect-error nonstandardTest is derived and is not a persisted descriptor key
const invalidDescriptorKey = "nonstandardTest" satisfies DescriptorKey;
void invalidDescriptorKey;

const validPile = () => ({
  pileCode: "00123456789012",
  displayName: "",
  pileType: "DC" as const,
  ratedPowerKw: "120.000",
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

const typedPile = validPile() satisfies PileInput;
void typedPile;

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
  batteryTemperatureCelsius: 25,
  realtimeReportIntervalSeconds: 15,
  bms: {
    bmsReportIntervalSeconds: 15,
    handshake: {
      bmsProtocolVersion: "010600",
      batteryType: 1,
      ratedCapacityTenthsAh: "1000",
      ratedTotalVoltageTenths: "7500",
      manufacturer: "YKC",
      batteryPackSerial: "01020304",
      manufactureYear: 2026,
      manufactureMonth: 7,
      manufactureDay: 15,
      chargeCount: "000123",
      property: 0,
      vin: "LTEST123456789012",
      softwareVersion: "0102030405060708",
    },
    parameters: {
      maxCellVoltageHundredths: "2400",
      maxChargeCurrentTenths: "-1234",
      nominalEnergyTenths: "10000",
      maxTotalVoltageTenths: "7500",
      maxTemperatureCelsius: 200,
      socTenthsPercent: "0900",
      currentBatteryVoltageRaw: "7500",
    },
    demand: {
      requestedVoltageTenths: "7000",
      requestedCurrentTenths: "-4000",
      chargingMode: 1,
    },
  },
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
  it("preserves positive rated power text with at most three decimals", () => {
    expect(
      asV16Pile(pileConfigSchema.parse({ ...validPile(), ratedPowerKw: "007.500" }))
        .ratedPowerKw,
    ).toBe("007.500");
    for (const ratedPowerKw of ["0", "0.000", "-1", ".5", "1.0000"]) {
      expect(
        pileConfigSchema.safeParse({ ...validPile(), ratedPowerKw }).success,
      ).toBe(false);
    }
  });

  it("exposes renderer metadata and pile-type-specific rated power defaults", () => {
    const descriptor = PILE_FIELD_DESCRIPTORS.find(
      (field) => field.key === "ratedPowerKw",
    );
    expect(descriptor).toMatchObject({
      control: "decimal",
      fractionDigits: 3,
      defaultByPileType: { AC: "7", DC: "120" },
    });
    const firstAc = createDefaultPileConfig("AC");
    const secondAc = createDefaultPileConfig("AC");
    expectTypeOf(firstAc).toEqualTypeOf<
      Readonly<Omit<V16PileInput, "pileCode">>
    >();
    expect(firstAc).toMatchObject({
      pileType: "AC",
      ratedPowerKw: "7",
    });
    expect(createDefaultPileConfig("DC")).toMatchObject({
      pileType: "DC",
      ratedPowerKw: "120",
    });
    expect(firstAc.reconnectDelays).not.toBe(secondAc.reconnectDelays);
    expect(Object.isFrozen(firstAc)).toBe(true);
    expect(Object.isFrozen(firstAc.reconnectDelays)).toBe(true);
    expect(() => firstAc.reconnectDelays?.push(99)).toThrow(TypeError);
    expect(Reflect.set(firstAc, "pileType", "DC")).toBe(false);
    expect(secondAc.reconnectDelays).toEqual([1, 2, 5, 10, 30]);
  });

  it("does not silently add rated power to legacy imported data", () => {
    const legacyPile = { ...validPile() };
    Reflect.deleteProperty(legacyPile, "ratedPowerKw");
    expect(pileConfigSchema.safeParse(legacyPile).success).toBe(false);
    expect(() =>
      importConfigurationJson(
        JSON.stringify({
          schemaVersion: 1,
          piles: [legacyPile],
          scenarios: [validScenario()],
          rateSettings: [validRate()],
        }),
      ),
    ).toThrowError(expect.objectContaining({ code: "INVALID_JSON" }));
  });

  it("preserves protocol-native text and derives the standard marker", () => {
    const parsed = asV16Pile(pileConfigSchema.parse(validPile()));
    expect(parsed).toMatchObject({
      pileCode: "00123456789012",
      simNumber: "000123456789",
      nonstandardTest: false,
    });
  });

  it("validates per-gun QR links and defaults them to an empty mapping", () => {
    expect(pileConfigSchema.parse(validPile()).gunQrCodeLinks).toEqual({});
    expect(
      pileConfigSchema.parse({
        ...validPile(),
        gunQrCodeLinks: { "01": "  https://example.com/charge/01  " },
      }).gunQrCodeLinks,
    ).toEqual({ "01": "https://example.com/charge/01" });
    for (const link of ["javascript:alert(1)", "ftp://example.com/charge/01", "not-a-url", "https://"]) {
      expect(
        pileConfigSchema.safeParse({
          ...validPile(),
          gunQrCodeLinks: { "01": link },
        }).success,
      ).toBe(false);
    }
    expect(
      pileConfigSchema.safeParse({
        ...validPile(),
        gunQrCodeLinks: { "1": "https://example.com/charge/01" },
      }).success,
    ).toBe(false);
    expect(
      pileConfigSchema.safeParse({
        ...validPile(),
        gunQrCodeLinks: { "01": `https://example.com/${"x".repeat(2048)}` },
      }).success,
    ).toBe(false);
  });

  it("validates per-gun display names and defaults them to an empty mapping", () => {
    expect(pileConfigSchema.parse(validPile()).gunDisplayNames).toEqual({})
    expect(
      pileConfigSchema.parse({
        ...validPile(),
        gunDisplayNames: { "01": "  一号枪  " },
      }).gunDisplayNames,
    ).toEqual({ "01": "一号枪" })
    expect(
      pileConfigSchema.safeParse({
        ...validPile(),
        gunDisplayNames: { "1": "一号枪" },
      }).success,
    ).toBe(false)
    expect(
      pileConfigSchema.safeParse({
        ...validPile(),
        gunDisplayNames: { "01": "一".repeat(41) },
      }).success,
    ).toBe(false)
  })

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
    [":", false],
    [":::", false],
    ["1::2::3", false],
    ["localhost", true],
    ["a-b.example", true],
    ["station.123", true],
    ["station.example.", true],
    ["127.0.0.1.", true],
    ["999.999.999.999", false],
    ["", false],
    ["http://host", false],
    ["host:9000", false],
    ["bad..host", false],
    ["bad.example..", false],
    ["-bad.example", false],
    ["测试.example", false],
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
    const standard = asV16Pile(pileConfigSchema.parse({ ...validPile(), nonstandardTest: true }));
    expect(
      standard.nonstandardTest,
    ).toBe(false);
    const nonstandard = asV16Pile(pileConfigSchema.parse({
      ...validPile(),
      heartbeatInterval: 11,
      nonstandardTest: false,
    }));
    expect(
      nonstandard.nonstandardTest,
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

  it("keeps canonical descriptor keys, numeric ranges and options aligned with Zod", () => {
    const base = validPile() as Record<string, unknown>;
    expect(PILE_FIELD_DESCRIPTORS.map(({ key }) => key)).toEqual(
      Object.keys(validPile()),
    );
    for (const descriptor of PILE_FIELD_DESCRIPTORS) {
      if (descriptor.control === "number" && descriptor.range) {
        const [minimum, maximum] = descriptor.range;
        expect(
          pileConfigSchema.safeParse({ ...base, [descriptor.key]: minimum })
            .success,
        ).toBe(true);
        expect(
          pileConfigSchema.safeParse({ ...base, [descriptor.key]: maximum })
            .success,
        ).toBe(true);
        expect(
          pileConfigSchema.safeParse({ ...base, [descriptor.key]: minimum - 1 })
            .success,
        ).toBe(false);
        expect(
          pileConfigSchema.safeParse({ ...base, [descriptor.key]: maximum + 1 })
            .success,
        ).toBe(false);
      }
      if (descriptor.options) {
        for (const option of descriptor.options) {
          expect(
            pileConfigSchema.safeParse({ ...base, [descriptor.key]: option })
              .success,
          ).toBe(true);
        }
      }
    }
  });

  it("deep-freezes exported descriptors and defaults without affecting schema or CSV", () => {
    const headerBefore = exportPilesCsv([
      pileConfigSchema.parse(validPile()),
    ]).split("\r\n")[0];
    const protocol = PILE_FIELD_DESCRIPTORS.find(
      ({ key }) => key === "protocolVersion",
    );
    const descriptorDefault = PILE_FIELD_DESCRIPTORS.find(
      ({ key }) => key === "reconnectDelays",
    )?.defaultValue as readonly number[];
    expect(() =>
      Reflect.apply(Array.prototype.push, PILE_FIELD_DESCRIPTORS, [{}]),
    ).toThrow(TypeError);
    expect(Reflect.set(protocol?.range ?? [], "0", -1)).toBe(false);
    expect(protocol?.range?.[0]).toBe(10);
    expect(() =>
      Reflect.apply(Array.prototype.push, descriptorDefault, [99]),
    ).toThrow(TypeError);
    expect(Object.isFrozen(PILE_DEFAULTS)).toBe(true);
    expect(Object.isFrozen(PILE_DEFAULTS.reconnectDelays)).toBe(true);
    const first = pileConfigSchema.parse({
      ...validPile(),
      reconnectDelays: undefined,
    });
    first.reconnectDelays.push(99);
    expect(
      pileConfigSchema.parse({ ...validPile(), reconnectDelays: undefined })
        .reconnectDelays,
    ).toEqual([1, 2, 5, 10, 30]);
    expect(
      exportPilesCsv([pileConfigSchema.parse(validPile())]).split("\r\n")[0],
    ).toBe(headerBefore);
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
  it("exports one four-value scenario speed contract", () => {
    expect(SCENARIO_SPEEDS).toEqual([1, 10, 60, 3600]);
    for (const speed of SCENARIO_SPEEDS) {
      expect(scenarioSpeedSchema.parse(speed)).toBe(speed);
      expect(
        scenarioSchema.safeParse({ ...validScenario(), speed }).success,
      ).toBe(true);
    }
    for (const speed of [2, 59, 3601, Number.NaN, Infinity, 1.5, "10"]) {
      expect(scenarioSpeedSchema.safeParse(speed).success).toBe(false);
      expect(
        scenarioSchema.safeParse({ ...validScenario(), speed }).success,
      ).toBe(false);
    }
  });

  it("keeps strict decimal text unchanged and contains no runtime state", () => {
    const scenario = scenarioSchema.parse(validScenario());
    expect(scenario.powerKw).toBe("060.000");
    expect(scenario).not.toHaveProperty("socket");
    expect(scenario).not.toHaveProperty("timer");
  });

  it.each([
    ["powerKw", "1", true],
    ["powerKw", "1.000", true],
    ["powerKw", "1.0000", false],
    ["voltageV", "750.0", true],
    ["voltageV", "750.01", false],
    ["currentA", "80.0", true],
    ["currentA", "80.01", false],
    ["batteryCapacityKwh", "100.0000", true],
    ["batteryCapacityKwh", "100.00000", false],
  ])("enforces persisted decimal precision %s=%s", (field, value, accepted) => {
    expect(
      scenarioSchema.safeParse({ ...validScenario(), [field]: value }).success,
    ).toBe(accepted);
  });

  it("rejects oversized numeric text before protocol conversion", () => {
    const digits = "9".repeat(100_000);
    expect(
      scenarioSchema.safeParse({
        ...validScenario(),
        bms: {
          ...validScenario().bms,
          parameters: {
            ...validScenario().bms.parameters,
            maxTotalVoltageTenths: digits,
          },
        },
      }).success,
    ).toBe(false);
    expect(
      rateSettingSchema.safeParse({
        ...validRate(),
        peakElectricityRate: digits,
      }).success,
    ).toBe(false);
    expect(
      scenarioSchema.safeParse({
        ...validScenario(),
        endCondition: "DURATION",
        endTarget: digits,
      }).success,
    ).toBe(false);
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
    ["SOC", "999"],
    ["SOC", "89"],
    ["DURATION", "0"],
    ["DURATION", "1.5"],
    ["ENERGY", "0"],
    ["ENERGY", "1.00001"],
    ["AMOUNT", "000.0000"],
    ["AMOUNT", "1e2"],
  ])("rejects invalid %s end target %s", (endCondition, endTarget) => {
    expect(() =>
      scenarioSchema.parse({ ...validScenario(), endCondition, endTarget }),
    ).toThrow();
  });

  it.each([
    ["SOC", "090"],
    ["DURATION", "00060"],
    ["ENERGY", "0001.2500"],
    ["AMOUNT", "0000.0001"],
  ])("preserves valid %s end target %s", (endCondition, endTarget) => {
    expect(
      scenarioSchema.parse({ ...validScenario(), endCondition, endTarget })
        .endTarget,
    ).toBe(endTarget);
  });

  it("validates complete BMS settings by pile type and protocol ranges", () => {
    expect(
      scenarioSchema.parse({ ...validScenario(), pileType: "AC", bms: null })
        .bms,
    ).toBeNull();
    expect(() =>
      scenarioSchema.parse({ ...validScenario(), pileType: "AC" }),
    ).toThrow();
    expect(() =>
      scenarioSchema.parse({ ...validScenario(), pileType: "DC", bms: null }),
    ).toThrow();
    expect(
      scenarioSchema.parse({ ...validScenario(), pileType: "BOTH" }).bms,
    ).not.toBeNull();
    expect(
      scenarioSchema.safeParse({
        ...validScenario(),
        batteryTemperatureCelsius: -50,
      }).success,
    ).toBe(true);
    expect(
      scenarioSchema.safeParse({
        ...validScenario(),
        batteryTemperatureCelsius: 200,
      }).success,
    ).toBe(true);
    expect(
      scenarioSchema.safeParse({
        ...validScenario(),
        batteryTemperatureCelsius: 201,
      }).success,
    ).toBe(false);
    expect(
      scenarioSchema.safeParse({
        ...validScenario(),
        realtimeReportIntervalSeconds: 301,
      }).success,
    ).toBe(false);
    expect(
      scenarioSchema.safeParse({
        ...validScenario(),
        bms: {
          ...validScenario().bms,
          parameters: {
            ...validScenario().bms.parameters,
            maxTotalVoltageTenths: "65536",
          },
        },
      }).success,
    ).toBe(false);
    expect(
      scenarioSchema.safeParse({
        ...validScenario(),
        bms: {
          ...validScenario().bms,
          demand: {
            ...validScenario().bms.demand,
            requestedCurrentTenths: "61536",
          },
        },
      }).success,
    ).toBe(false);
  });

  it("maps persisted signed BMS currents directly into Task 4 codecs", () => {
    const bms = scenarioSchema.parse(validScenario()).bms;
    if (!bms) throw new Error("expected DC BMS settings");
    const identity = {
      transactionId: Buffer.alloc(16),
      pileCode: createPileCode("00123456789012"),
      gunCode: createGunCode("01"),
    };
    const parameterBody = bmsParametersCodec.encode({
      ...identity,
      maxCellVoltageHundredths: Number(bms.parameters.maxCellVoltageHundredths),
      maxChargeCurrentTenths: Number(bms.parameters.maxChargeCurrentTenths),
      nominalEnergyTenths: Number(bms.parameters.nominalEnergyTenths),
      maxTotalVoltageTenths: Number(bms.parameters.maxTotalVoltageTenths),
      maxTemperatureCelsius: bms.parameters.maxTemperatureCelsius,
      socTenthsPercent: Number(bms.parameters.socTenthsPercent),
      currentBatteryVoltageRaw: Number(bms.parameters.currentBatteryVoltageRaw),
      chargerMaxOutputVoltageTenths: 0,
      chargerMinOutputVoltageTenths: 0,
      chargerMaxOutputCurrentTenths: 0,
      chargerMinOutputCurrentTenths: 0,
    });
    expect(
      bmsParametersCodec.decode(parameterBody).maxChargeCurrentTenths,
    ).toBe(-1234);
    const demandBody = bmsDemandCodec.encode({
      ...identity,
      requestedVoltageTenths: Number(bms.demand.requestedVoltageTenths),
      requestedCurrentTenths: Number(bms.demand.requestedCurrentTenths),
      chargingMode: bms.demand.chargingMode,
      measuredVoltageTenths: 0,
      measuredCurrentTenths: 0,
      maxCellVoltageHundredths: 0,
      maxCellVoltageGroup: 0,
      socPercent: 0,
      remainingMinutes: 0,
      chargerOutputVoltageTenths: 0,
      chargerOutputCurrentTenths: 0,
      chargedMinutes: 0,
    });
    expect(bmsDemandCodec.decode(demandBody).requestedCurrentTenths).toBe(
      -4000,
    );
  });

  it("preserves mixed-case fixed-width BMS hex text", () => {
    const handshake = {
      ...validScenario().bms.handshake,
      bmsProtocolVersion: "AaBbCc",
      batteryPackSerial: "A1b2C3d4",
      softwareVersion: "AaBbCcDdEeFf0011",
    };
    const parsed = scenarioSchema.parse({
      ...validScenario(),
      bms: { ...validScenario().bms, handshake },
    });
    expect(parsed.bms?.handshake).toMatchObject(handshake);
  });

  it.each([
    "",
    "A".repeat(16),
    "A".repeat(18),
    `${"A".repeat(16)}中`,
    `${"A".repeat(16)}\0`,
  ])("rejects an unencodable BMS handshake VIN %j", (vin) => {
    expect(
      scenarioSchema.safeParse({
        ...validScenario(),
        bms: {
          ...validScenario().bms,
          handshake: { ...validScenario().bms.handshake, vin },
        },
      }).success,
    ).toBe(false);
  });

  it("maps the complete persisted handshake into the Task 4 codec", () => {
    const bms = scenarioSchema.parse(validScenario()).bms;
    if (!bms) throw new Error("expected DC BMS settings");
    const persisted = bms.handshake;
    const bmsProtocolVersion = Buffer.from(persisted.bmsProtocolVersion, "hex");
    const batteryPackSerial = Buffer.from(persisted.batteryPackSerial, "hex");
    const softwareVersion = Buffer.from(persisted.softwareVersion, "hex");
    const body = bmsHandshakeCodec.encode({
      transactionId: Buffer.alloc(16),
      pileCode: createPileCode("00123456789012"),
      gunCode: createGunCode("01"),
      bmsProtocolVersion,
      batteryType: persisted.batteryType,
      ratedCapacityTenthsAh: Number(persisted.ratedCapacityTenthsAh),
      ratedTotalVoltageTenths: Number(persisted.ratedTotalVoltageTenths),
      manufacturer: persisted.manufacturer,
      batteryPackSerial,
      manufactureYear: persisted.manufactureYear,
      manufactureMonth: persisted.manufactureMonth,
      manufactureDay: persisted.manufactureDay,
      chargeCount: BigInt(persisted.chargeCount),
      property: persisted.property,
      vin: persisted.vin,
      softwareVersion,
    });
    const decoded = bmsHandshakeCodec.decode(body);
    expect(decoded).toMatchObject({
      batteryType: persisted.batteryType,
      ratedCapacityTenthsAh: Number(persisted.ratedCapacityTenthsAh),
      ratedTotalVoltageTenths: Number(persisted.ratedTotalVoltageTenths),
      manufacturer: persisted.manufacturer,
      manufactureYear: persisted.manufactureYear,
      manufactureMonth: persisted.manufactureMonth,
      manufactureDay: persisted.manufactureDay,
      chargeCount: BigInt(persisted.chargeCount),
      property: persisted.property,
      vin: persisted.vin,
    });
    expect(decoded.bmsProtocolVersion).toEqual(bmsProtocolVersion);
    expect(decoded.batteryPackSerial).toEqual(batteryPackSerial);
    expect(decoded.softwareVersion).toEqual(softwareVersion);
    expect(decoded.bmsProtocolVersion).not.toBe(bmsProtocolVersion);
    expect(decoded.batteryPackSerial).not.toBe(batteryPackSerial);
    expect(decoded.softwareVersion).not.toBe(softwareVersion);
  });

  it.each(["-4000", "61535"])("accepts signed current boundary %s", (value) => {
    expect(
      scenarioSchema.safeParse({
        ...validScenario(),
        bms: {
          ...validScenario().bms,
          demand: {
            ...validScenario().bms.demand,
            requestedCurrentTenths: value,
          },
        },
      }).success,
    ).toBe(true);
  });

  it.each(["-4001", "61536", "+1", "-0"])(
    "rejects signed current %s",
    (value) => {
      expect(
        scenarioSchema.safeParse({
          ...validScenario(),
          bms: {
            ...validScenario().bms,
            demand: {
              ...validScenario().bms.demand,
              requestedCurrentTenths: value,
            },
          },
        }).success,
      ).toBe(false);
    },
  );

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
    expect(exportConfigurationJson(parsed)).toContain(
      '"ratedPowerKw": "120.000"',
    );
  });

  it("rejects JSON input over five MiB before parsing", () => {
    expect(() =>
      importConfigurationJson(" ".repeat(5 * 1024 * 1024 + 1)),
    ).toThrowError(
      expect.objectContaining({ name: "ConfigurationImportError" }),
    );
  });

  it("limits every configuration envelope array to 1000 items", () => {
    const parsed = configurationSchema.parse(config());
    expect(
      configurationSchema.safeParse({
        ...parsed,
        piles: Array.from({ length: 1001 }, () => validPile()),
      }).success,
    ).toBe(false);
    expect(
      configurationSchema.safeParse({
        ...parsed,
        scenarios: Array.from({ length: 1001 }, () => validScenario()),
      }).success,
    ).toBe(false);
    expect(
      configurationSchema.safeParse({
        ...parsed,
        rateSettings: Array.from({ length: 1001 }, () => validRate()),
      }).success,
    ).toBe(false);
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
    expect(asV16Pile(importPilesCsv(csv)[0]!)).toMatchObject({ ratedPowerKw: "120.000" });
  });

  it.each(["'=V1", "'abc", "''=x", "+V1", "-V1", "@V1"])(
    "reversibly protects CSV cell prefix %s",
    (programVersion) => {
      const pile = pileConfigSchema.parse({ ...validPile(), programVersion });
      expect(asV16Pile(importPilesCsv(exportPilesCsv([pile]))[0]!).programVersion).toBe(
        programVersion,
      );
    },
  );

  it.each([
    'a"b',
    '"a"x',
    "a\rb",
    "\r\nheader",
    "header\r\n\r\nrow",
    "header\r\nrow\r\n\r\n",
  ])("rejects malformed RFC4180 input with row and column: %j", (csv) => {
    expect(() => importPilesCsv(csv)).toThrowError(
      expect.objectContaining({
        name: "CsvFormatError",
        row: expect.any(Number),
        column: expect.any(Number),
      }),
    );
  });

  it("allows quoted CRLF to reach header validation", () => {
    expect(() => importPilesCsv('"header\r\ncontinued"')).toThrowError(
      expect.objectContaining({
        name: "CsvFormatError",
        row: 1,
        column: 1,
        cause: expect.anything(),
      }),
    );
  });

  it("rejects an empty file, allows one terminal CRLF, and parses a quoted empty field", () => {
    expect(() => importPilesCsv("")).toThrow(CsvFormatError);
    const pile = pileConfigSchema.parse({ ...validPile(), simNumber: "" });
    const csv = exportPilesCsv([pile]);
    expect(importPilesCsv(`${csv}\r\n`)).toEqual([pile]);
    expect(importPilesCsv(csv.replace("SIM,,MOBILE", 'SIM,"",MOBILE'))).toEqual(
      [pile],
    );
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
      expect.objectContaining({
        name: "CsvFormatError",
        row: 3,
        column: 1,
        cause: expect.anything(),
      }),
    );
  });

  it("rejects oversized CSV files, cells, and row counts with coordinates", () => {
    expect(() => importPilesCsv("x".repeat(5 * 1024 * 1024 + 1))).toThrowError(
      expect.objectContaining({ name: "CsvFormatError", row: 1, column: 1 }),
    );
    expect(() => importPilesCsv(`"${"x".repeat(64 * 1024 + 1)}"`)).toThrowError(
      expect.objectContaining({ name: "CsvFormatError", row: 1, column: 1 }),
    );
    expect(() =>
      importPilesCsv(Array.from({ length: 1002 }, () => "x").join("\r\n")),
    ).toThrowError(
      expect.objectContaining({ name: "CsvFormatError", row: 1002 }),
    );
  });

  it("wraps every CSV semantic failure with row, column, and cause", () => {
    const csv = exportPilesCsv([
      pileConfigSchema.parse({ ...validPile(), reconnectDelays: [1] }),
    ]);
    const [header, row] = csv.split("\r\n");
    const headers = header.split(",");
    const cells = row.split(",");
    const reconnectColumn = headers.indexOf("reconnectDelays") + 1;
    const portColumn = headers.indexOf("port") + 1;
    const pileCodeColumn = headers.indexOf("pileCode") + 1;
    const assertions: Array<[string, number, number]> = [
      [`wrong,${headers.slice(1).join(",")}\r\n${row}`, 1, 1],
      [`${header}\r\n${cells.slice(0, -1).join(",")}`, 2, cells.length],
      [
        `${header}\r\n${cells
          .map((cell, index) =>
            index === reconnectColumn - 1 ? "not-json" : cell,
          )
          .join(",")}`,
        2,
        reconnectColumn,
      ],
      [
        `${header}\r\n${cells
          .map((cell, index) => (index === portColumn - 1 ? "abc" : cell))
          .join(",")}`,
        2,
        portColumn,
      ],
      [
        `${header}\r\n${cells
          .map((cell, index) => (index === pileCodeColumn - 1 ? "bad" : cell))
          .join(",")}`,
        2,
        pileCodeColumn,
      ],
    ];
    for (const [input, rowNumber, column] of assertions) {
      try {
        importPilesCsv(input);
        throw new Error("expected CSV failure");
      } catch (error) {
        expect(error).toBeInstanceOf(CsvFormatError);
        expect(error).toMatchObject({
          row: rowNumber,
          column,
          cause: expect.anything(),
        });
      }
    }
  });

  it("reports the first missing or extra CSV column exactly", () => {
    const csv = exportPilesCsv([
      pileConfigSchema.parse({ ...validPile(), reconnectDelays: [1] }),
    ]);
    const [header, row] = csv.split("\r\n");
    const cells = row.split(",");
    expect(() =>
      importPilesCsv(`${header}\r\n${cells.slice(0, -1).join(",")}`),
    ).toThrowError(
      expect.objectContaining({
        name: "CsvFormatError",
        row: 2,
        column: cells.length,
      }),
    );
    expect(() => importPilesCsv(`${header}\r\n${row},extra`)).toThrowError(
      expect.objectContaining({
        name: "CsvFormatError",
        row: 2,
        column: cells.length + 1,
      }),
    );
  });
});
