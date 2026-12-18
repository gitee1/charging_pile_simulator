import { describe, expect, it } from "vitest";

import {
  createLossPercent,
  createModelCode,
  createRawRate,
  type PeriodValue,
  type RawRate,
} from "../../../src/core/protocol/messages";
import { ProtocolClock } from "../../../src/core/billing/clock";
import {
  BillingEngine,
  calculateOutput,
  parsePowerKilowatts,
  parseTenths,
  type BillingModel,
} from "../../../src/core/billing/engine";
import {
  SCENARIO_SPEEDS,
  isScenarioSpeed,
} from "../../../src/core/domain/scenario-speed";

const CATEGORIES = ["sharp", "peak", "flat", "valley"] as const;

function localTime(
  hour: number,
  minute: number,
  second = 0,
  millisecond = 0,
): number {
  return new Date(2026, 0, 2, hour, minute, second, millisecond).getTime();
}

function billingModel(
  options: {
    periods?: PeriodValue[];
    rates?: readonly [
      bigint,
      bigint,
      bigint,
      bigint,
      bigint,
      bigint,
      bigint,
      bigint,
    ];
    lossPercent?: number;
  } = {},
): BillingModel {
  const rates = options.rates ?? [0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n];
  const raw = (value: bigint): RawRate => createRawRate(value);
  return {
    modelCode: createModelCode("0001"),
    sharpElectricityRate: raw(rates[0]),
    sharpServiceRate: raw(rates[1]),
    peakElectricityRate: raw(rates[2]),
    peakServiceRate: raw(rates[3]),
    flatElectricityRate: raw(rates[4]),
    flatServiceRate: raw(rates[5]),
    valleyElectricityRate: raw(rates[6]),
    valleyServiceRate: raw(rates[7]),
    lossPercent: createLossPercent(options.lossPercent ?? 0),
    periods: options.periods ?? (Array(48).fill(2) as PeriodValue[]),
  };
}

function engineAt(
  startSystemTimeMs: number,
  options: {
    model?: BillingModel;
    offsetMs?: number;
    meterStart4?: bigint;
    batteryCapacityWh?: bigint;
    initialSocPercent?: number;
  } = {},
): BillingEngine {
  const clock = new ProtocolClock(() => startSystemTimeMs);
  if (options.offsetMs !== undefined)
    clock.updatePlatformOffset(options.offsetMs);
  return new BillingEngine({
    attempt: clock.createStartAttempt(options.model ?? billingModel()),
    startSystemTimeMs,
    meterStart4: options.meterStart4 ?? 0n,
    batteryCapacityWh: options.batteryCapacityWh ?? 100_000n,
    initialSocPercent: options.initialSocPercent ?? 0,
  });
}

function expectSerializedSums(
  snapshot: ReturnType<BillingEngine["snapshot"]>,
): void {
  expect(
    CATEGORIES.reduce((sum, key) => sum + snapshot.buckets[key].energy4, 0n),
  ).toBe(snapshot.totalEnergy4);
  expect(
    CATEGORIES.reduce(
      (sum, key) => sum + snapshot.buckets[key].lossEnergy4,
      0n,
    ),
  ).toBe(snapshot.totalLossEnergy4);
  expect(
    CATEGORIES.reduce((sum, key) => sum + snapshot.buckets[key].amount4, 0n),
  ).toBe(snapshot.totalAmount4);
  expect(snapshot.meterEnd4).toBe(snapshot.meterStart4 + snapshot.totalEnergy4);
}

function createEngineFromAttempt(
  attempt: ConstructorParameters<typeof BillingEngine>[0]["attempt"],
  startSystemTimeMs: number,
): BillingEngine {
  return new BillingEngine({
    attempt,
    startSystemTimeMs,
    meterStart4: 0n,
    batteryCapacityWh: 100_000n,
    initialSocPercent: 0,
  });
}

function dirtyModel(overrides: Record<string, unknown>): BillingModel {
  return { ...billingModel(), ...overrides } as BillingModel;
}

describe("billing model runtime validation", () => {
  it("rejects an invalid model code at both start-attempt and engine boundaries", () => {
    const start = localTime(9, 0);
    const clock = new ProtocolClock(() => start);
    const invalid = dirtyModel({ modelCode: "12x4" });

    expect(() =>
      Reflect.apply(clock.createStartAttempt, clock, [invalid]),
    ).toThrowError(
      expect.objectContaining({ field: "modelCode", actual: "12x4" }),
    );

    const validAttempt = clock.createStartAttempt(billingModel());
    const bypassedAttempt = { ...validAttempt, model: invalid };
    expect(() => createEngineFromAttempt(bypassedAttempt, start)).toThrowError(
      expect.objectContaining({ field: "modelCode", actual: "12x4" }),
    );
  });

  it.each([
    "sharpElectricityRate",
    "sharpServiceRate",
    "peakElectricityRate",
    "peakServiceRate",
    "flatElectricityRate",
    "flatServiceRate",
    "valleyElectricityRate",
    "valleyServiceRate",
  ] as const)("rejects out-of-uint32 model rate field %s", (field) => {
    const start = localTime(9, 0);
    const clock = new ProtocolClock(() => start);
    const actual = 0x1_0000_0000n;
    const invalid = dirtyModel({ [field]: actual });

    expect(() =>
      Reflect.apply(clock.createStartAttempt, clock, [invalid]),
    ).toThrowError(expect.objectContaining({ field, actual }));

    const bypassedAttempt = {
      ...clock.createStartAttempt(billingModel()),
      model: invalid,
    };
    expect(() => createEngineFromAttempt(bypassedAttempt, start)).toThrowError(
      expect.objectContaining({ field, actual }),
    );
  });

  it.each([
    [
      "loss above maximum",
      dirtyModel({ lossPercent: 101 }),
      "lossPercent",
      101,
    ],
    [
      "invalid period category",
      dirtyModel({ periods: [...Array<PeriodValue>(47).fill(2), 4] }),
      "periods",
      expect.any(Array),
    ],
  ])(
    "rejects %s before creating an attempt or engine",
    (_name, invalid, field, actual) => {
      const start = localTime(9, 0);
      const clock = new ProtocolClock(() => start);
      expect(() =>
        Reflect.apply(clock.createStartAttempt, clock, [invalid]),
      ).toThrowError(expect.objectContaining({ field, actual }));

      const bypassedAttempt = {
        ...clock.createStartAttempt(billingModel()),
        model: invalid,
      };
      expect(() =>
        createEngineFromAttempt(bypassedAttempt, start),
      ).toThrowError(expect.objectContaining({ field, actual }));
    },
  );

  it.each([
    ["null model", null, "model", null],
    [
      "missing periods",
      dirtyModel({ periods: undefined }),
      "periods",
      undefined,
    ],
  ])(
    "rejects incomplete runtime input: %s",
    (_name, invalid, field, actual) => {
      const start = localTime(9, 0);
      const clock = new ProtocolClock(() => start);
      expect(() =>
        Reflect.apply(clock.createStartAttempt, clock, [invalid]),
      ).toThrowError(expect.objectContaining({ field, actual }));

      const bypassedAttempt = {
        ...clock.createStartAttempt(billingModel()),
        model: invalid,
      };
      expect(() =>
        Reflect.apply(createEngineFromAttempt, undefined, [
          bypassedAttempt,
          start,
        ]),
      ).toThrowError(expect.objectContaining({ field, actual }));
    },
  );

  it("does not mutate clock or caller model when start-attempt validation fails", () => {
    const start = localTime(9, 0);
    const clock = new ProtocolClock(() => start);
    clock.updatePlatformOffset(1_000);
    const periods = Array<PeriodValue>(48).fill(2);
    const invalid = dirtyModel({ periods });
    periods[17] = 4 as PeriodValue;

    expect(() =>
      Reflect.apply(clock.createStartAttempt, clock, [invalid]),
    ).toThrowError(expect.objectContaining({ field: "periods" }));
    expect(clock.now().getTime()).toBe(start + 1_000);
    expect(invalid.periods).toBe(periods);
    expect(invalid.periods[17]).toBe(4);
  });

  it("accepts a complete model built through the protocol factories", () => {
    const start = localTime(9, 0);
    expect(() => engineAt(start, { model: billingModel() })).not.toThrow();
  });
});

describe("billing input and output fixed-point conversion", () => {
  it("parses power kW and voltage/current tenths without Number decimal conversion", () => {
    expect(parsePowerKilowatts("70")).toBe(70_000n);
    expect(parsePowerKilowatts("70.001")).toBe(70_001n);
    expect(parseTenths("750.0", "outputVoltage")).toBe(7_500n);
    expect(parseTenths("80", "outputCurrent")).toBe(800n);
    expect(() => parsePowerKilowatts("1.0001")).toThrowError(
      expect.objectContaining({ field: "powerKw", actual: "1.0001" }),
    );
    expect(() => parseTenths("80.01", "outputCurrent")).toThrowError(
      expect.objectContaining({ field: "outputCurrent", actual: "80.01" }),
    );
  });

  it("converts 750.0 V times 80.0 A to exactly 60000 W", () => {
    const output = calculateOutput({
      mode: { kind: "voltage-current", voltage: "750.0", current: "80.0" },
      ratedPowerWatts: 100_000n,
      powerLimitPercent: 100,
    });

    expect(output.scenePowerWatts).toBe(60_000n);
    expect(output.actualPowerWatts).toBe(60_000n);
    expect(output.outputVoltageTenths).toBe(7_500n);
    expect(output.outputCurrentTenths).toBe(800n);
  });

  it("half-up limits rated 72345 W at 83 percent and reports 80.1 A", () => {
    const output = calculateOutput({
      mode: { kind: "power", kilowatts: "70.000", outputVoltage: "750.0" },
      ratedPowerWatts: 72_345n,
      powerLimitPercent: 83,
    });

    expect(output.limitedPowerWatts).toBe(60_046n);
    expect(output.actualPowerWatts).toBe(60_046n);
    expect(output.outputCurrentTenths).toBe(801n);
  });

  it.each([
    [
      { kind: "power", kilowatts: "1", outputVoltage: "0" } as const,
      "outputVoltage",
    ],
    [
      { kind: "voltage-current", voltage: "0", current: "1" } as const,
      "voltage",
    ],
  ])("rejects an invalid active mode field atomically", (mode, field) => {
    expect(() =>
      calculateOutput({
        mode,
        ratedPowerWatts: 10_000n,
        powerLimitPercent: 100,
      }),
    ).toThrowError(expect.objectContaining({ field }));
  });
});

describe("billing amount limits", () => {
  it("stops accrual within the first tariff slice and keeps rounded loss energy affordable", () => {
    const periods = Array(48).fill(2) as PeriodValue[];
    periods[18] = 0;
    const model = billingModel({
      periods,
      rates: [1_500_000n, 200_000n, 0n, 0n, 0n, 0n, 0n, 0n],
      lossPercent: 5,
    });
    const start = localTime(9, 29, 59);
    const engine = engineAt(start, { model, meterStart4: 75n });
    const input = { powerWatts: 2_000n, speed: 3600, amountLimit4: 200_000n };

    engine.advance({ ...input, systemTimeMs: start + 2_000 });
    expect(engine.reachedAmountLimit4).toBe(200_000n);
    const snapshot = engine.snapshot();
    expect(snapshot).toMatchObject({
      totalEnergy4: 11_204n,
      totalLossEnergy4: 11_764n,
      totalAmount4: 199_996n,
      meterEnd4: 11_279n,
    });
    expect(snapshot.buckets.flat.energy4).toBe(0n);
    const { lossEnergy4, price5 } = snapshot.buckets.sharp;
    expect(lossEnergy4 * price5).toBeLessThanOrEqual(200_000n * 100_000n);

    engine.advance({ ...input, systemTimeMs: start + 3_000 });
    expect(engine.snapshot().buckets).toEqual(snapshot.buckets);
  });
});

describe("billing fixed vectors", () => {
  it("serializes exact half energy directly to energy4=1", () => {
    const start = localTime(9, 0);
    const engine = engineAt(start);

    engine.advance({ systemTimeMs: start + 1_000, powerWatts: 180n, speed: 1 });

    expect(engine.snapshot().totalEnergy4).toBe(1n);
  });

  it("applies speed only to metering and serializes energy4=1667 amount4=2833", () => {
    const start = localTime(9, 0);
    const model = billingModel({
      rates: [0n, 0n, 0n, 0n, 130_000n, 40_000n, 0n, 0n],
    });
    const engine = engineAt(start, { model });

    engine.advance({
      systemTimeMs: start + 1_000,
      powerWatts: 60_000n,
      speed: 10,
    });
    const snapshot = engine.snapshot();

    expect(snapshot.totalEnergy4).toBe(1_667n);
    expect(snapshot.totalAmount4).toBe(2_833n);
    expect(snapshot.endTime.getTime()).toBe(start + 1_000);
  });

  it("computes 5 percent loss and both rate components without intermediate rounding", () => {
    const start = localTime(9, 0);
    const model = billingModel({
      rates: [0n, 0n, 0n, 0n, 80_000n, 40_000n, 0n, 0n],
      lossPercent: 5,
    });
    const engine = engineAt(start, { model });

    engine.advance({
      systemTimeMs: start + 60_000,
      powerWatts: 60_000n,
      speed: 1,
    });
    const snapshot = engine.snapshot();

    expect(snapshot.totalEnergy4).toBe(10_000n);
    expect(snapshot.totalLossEnergy4).toBe(10_500n);
    expect(snapshot.totalAmount4).toBe(12_600n);
  });

  it("splits [09:29:59.500,09:30:00.500) across tariff buckets", () => {
    const periods = Array(48).fill(2) as PeriodValue[];
    periods[18] = 0;
    periods[19] = 1;
    const model = billingModel({
      periods,
      rates: [150_000n, 0n, 120_000n, 0n, 0n, 0n, 0n, 0n],
    });
    const start = localTime(9, 29, 59, 500);
    const engine = engineAt(start, { model });

    engine.advance({
      systemTimeMs: start + 1_000,
      powerWatts: 60_000n,
      speed: 1,
    });
    const snapshot = engine.snapshot();

    expect([
      snapshot.buckets.sharp.energy4,
      snapshot.buckets.peak.energy4,
    ]).toEqual([83n, 83n]);
    expect([
      snapshot.buckets.sharp.amount4,
      snapshot.buckets.peak.amount4,
    ]).toEqual([125n, 100n]);
    expect(snapshot.totalEnergy4).toBe(166n);
    expect(snapshot.totalAmount4).toBe(225n);
  });
});

describe("interval, clock, and state invariants", () => {
  it.each([
    Number.NaN,
    Infinity,
    1.5,
    "10",
  ])("rejects non-contract scenario speed %s", (speed) => {
    expect(isScenarioSpeed(speed)).toBe(false);
  });

  it.each(SCENARIO_SPEEDS)("accepts shared scenario speed %i", (speed) => {
    const start = localTime(12, 0);
    const engine = engineAt(start);
    expect(() =>
      engine.advance({
        systemTimeMs: start + 1_000,
        powerWatts: 1_000n,
        speed,
      }),
    ).not.toThrow();
  });

  it.each([2, 59, 3601])("rejects unsupported scenario speed %i", (speed) => {
    const start = localTime(12, 0);
    const engine = engineAt(start);
    expect(() =>
      engine.advance({
        systemTimeMs: start + 1_000,
        powerWatts: 1_000n,
        speed,
      }),
    ).toThrowError(expect.objectContaining({ field: "speed", actual: speed }));
  });

  it("owns only the frozen attempt fields needed for later billing", () => {
    const periods = Array<PeriodValue>(48).fill(2);
    periods[18] = 0;
    periods[19] = 1;
    const mutableModel = billingModel({
      periods,
      rates: [150_000n, 0n, 120_000n, 0n, 0n, 0n, 10_000n, 0n],
    });
    const start = localTime(9, 29, 59, 500);
    const attempt = {
      offsetMs: 0,
      model: mutableModel,
      now: () => new Date(start),
      toOrderTime: (systemTimeMs: number) => new Date(systemTimeMs),
      extra: {} as { self?: unknown },
    };
    attempt.extra.self = attempt.extra;
    const engine = createEngineFromAttempt(attempt, start);

    attempt.offsetMs = 60 * 60 * 1_000;
    attempt.toOrderTime = (systemTimeMs) =>
      new Date(systemTimeMs + attempt.offsetMs);
    periods[18] = 3;
    periods[19] = 3;
    mutableModel.sharpElectricityRate = createRawRate(1n);
    mutableModel.peakElectricityRate = createRawRate(1n);

    engine.advance({
      systemTimeMs: start + 1_000,
      powerWatts: 60_000n,
      speed: 1,
    });
    const snapshot = engine.snapshot();

    expect(snapshot.startTime.getTime()).toBe(start);
    expect(snapshot.endTime.getTime()).toBe(start + 1_000);
    expect(snapshot.buckets.sharp.energy4).toBe(83n);
    expect(snapshot.buckets.peak.energy4).toBe(83n);
    expect(snapshot.buckets.valley.energy4).toBe(0n);
    expect(snapshot.buckets.sharp.amount4).toBe(125n);
    expect(snapshot.buckets.peak.amount4).toBe(100n);
  });

  it.each([1999, 2100])(
    "rejects a forged attempt that produces non-CP56 order year %i",
    (year) => {
      const start = new Date(2026, 0, 1).getTime();
      const forgedAttempt = {
        offsetMs: 0,
        model: billingModel(),
        now: () => new Date(year, 0, 1),
        toOrderTime: () => new Date(year, 0, 1),
      };

      expect(() => createEngineFromAttempt(forgedAttempt, start)).toThrowError(
        expect.objectContaining({ field: "orderTime" }),
      );
    },
  );

  it("keeps active billing on its frozen offset and applies a platform change to the next attempt", () => {
    const periods = Array(48).fill(3) as PeriodValue[];
    periods[18] = 0;
    periods[19] = 1;
    const model = billingModel({
      periods,
      rates: [100_000n, 0n, 200_000n, 0n, 0n, 0n, 0n, 0n],
    });
    const systemStart = localTime(8, 29, 59, 500);
    const clock = new ProtocolClock(() => systemStart);
    clock.updatePlatformOffset(60 * 60 * 1_000);
    const first = new BillingEngine({
      attempt: clock.createStartAttempt(model),
      startSystemTimeMs: systemStart,
      meterStart4: 0n,
      batteryCapacityWh: 100_000n,
      initialSocPercent: 0,
    });

    clock.updatePlatformOffset(2 * 60 * 60 * 1_000);
    first.advance({
      systemTimeMs: systemStart + 1_000,
      powerWatts: 60_000n,
      speed: 1,
    });
    expect(first.snapshot().buckets.sharp.energy4).toBe(83n);
    expect(first.snapshot().buckets.peak.energy4).toBe(83n);

    const second = new BillingEngine({
      attempt: clock.createStartAttempt(model),
      startSystemTimeMs: systemStart,
      meterStart4: 0n,
      batteryCapacityWh: 100_000n,
      initialSocPercent: 0,
    });
    second.advance({
      systemTimeMs: systemStart + 1_000,
      powerWatts: 60_000n,
      speed: 1,
    });
    expect(second.snapshot().startTime.getHours()).toBe(10);
    expect(second.snapshot().buckets.valley.energy4).toBe(167n);
  });

  it("leaves every snapshot value unchanged for a zero-duration advance", () => {
    const start = localTime(9, 0);
    const engine = engineAt(start, {
      meterStart4: 123n,
      initialSocPercent: 42,
    });
    const before = engine.snapshot();

    engine.advance({
      systemTimeMs: start,
      powerWatts: 60_000n,
      speed: 3600,
    });

    expect(engine.snapshot()).toEqual(before);
  });

  it("advances paused protocol time without metering and only meters the next active interval", () => {
    const start = localTime(9, 0);
    const model = billingModel({
      rates: [0n, 0n, 0n, 0n, 100_000n, 0n, 0n, 0n],
      lossPercent: 5,
    });
    const engine = engineAt(start, { model, initialSocPercent: 20 });

    engine.advance({
      systemTimeMs: start + 1_000,
      powerWatts: 60_000n,
      speed: 10,
      paused: true,
    });
    const paused = engine.snapshot();
    expect(paused.endTime.getTime()).toBe(start + 1_000);
    expect(paused.totalEnergy4).toBe(0n);
    expect(paused.totalLossEnergy4).toBe(0n);
    expect(paused.totalAmount4).toBe(0n);
    expect(paused.socPercent).toBe(20);

    engine.advance({
      systemTimeMs: start + 2_000,
      powerWatts: 60_000n,
      speed: 1,
    });
    const active = engine.snapshot();
    expect(active.endTime.getTime()).toBe(start + 2_000);
    expect(active.totalEnergy4).toBe(167n);
    expect(active.totalLossEnergy4).toBe(175n);
    expect(active.totalAmount4).toBe(175n);
  });

  it("splits a hand-calculated midnight interval at every half-hour boundary", () => {
    const periods = Array<PeriodValue>(48).fill(0);
    periods[46] = 0;
    periods[47] = 1;
    periods[0] = 2;
    periods[1] = 3;
    const start = localTime(23, 29, 59, 500);
    const engine = engineAt(start, { model: billingModel({ periods }) });

    engine.advance({
      systemTimeMs: start + 60 * 60 * 1_000 + 1_000,
      powerWatts: 3_600n,
      speed: 1,
    });
    const snapshot = engine.snapshot();

    expect(snapshot.buckets.sharp.energy4).toBe(5n);
    expect(snapshot.buckets.peak.energy4).toBe(18_000n);
    expect(snapshot.buckets.flat.energy4).toBe(18_000n);
    expect(snapshot.buckets.valley.energy4).toBe(5n);
    expect(snapshot.totalEnergy4).toBe(36_010n);
    expect(snapshot.endTime.getDate()).not.toBe(snapshot.startTime.getDate());
  });

  it("keeps all metering values unchanged at zero power while protocol time advances", () => {
    const start = localTime(12, 0);
    const engine = engineAt(start, { initialSocPercent: 30 });
    engine.advance({
      systemTimeMs: start + 1_000,
      powerWatts: 0n,
      speed: 3600,
    });
    const snapshot = engine.snapshot();
    expect(snapshot.endTime.getTime()).toBe(start + 1_000);
    expect(snapshot.totalEnergy4).toBe(0n);
    expect(snapshot.totalLossEnergy4).toBe(0n);
    expect(snapshot.totalAmount4).toBe(0n);
    expect(snapshot.socPercent).toBe(30);
  });

  it("meters speed 3600 as an exact 3600-fold ratio to speed 1", () => {
    const start = localTime(12, 0);
    const speedOne = engineAt(start);
    const speedMaximum = engineAt(start);
    speedOne.advance({
      systemTimeMs: start + 1_000,
      powerWatts: 3_600n,
      speed: 1,
    });
    speedMaximum.advance({
      systemTimeMs: start + 1_000,
      powerWatts: 3_600n,
      speed: 3600,
    });
    expect(speedOne.snapshot().totalEnergy4).toBe(10n);
    expect(speedMaximum.snapshot().totalEnergy4).toBe(36_000n);
  });

  it("serializes zero amount for every bucket when all rates are zero", () => {
    const start = localTime(12, 0);
    const engine = engineAt(start);
    engine.advance({
      systemTimeMs: start + 1_000,
      powerWatts: 60_000n,
      speed: 1,
    });
    const snapshot = engine.snapshot();
    expect(CATEGORIES.map((key) => snapshot.buckets[key].amount4)).toEqual([
      0n,
      0n,
      0n,
      0n,
    ]);
    expect(snapshot.totalAmount4).toBe(0n);
  });

  it("makes each serialized loss energy equal raw energy at zero loss", () => {
    const periods = Array.from(
      { length: 48 },
      (_, index) => (index % 4) as PeriodValue,
    );
    const start = localTime(0, 0);
    const engine = engineAt(start, {
      model: billingModel({ periods, lossPercent: 0 }),
    });
    engine.advance({
      systemTimeMs: start + 2 * 60 * 60 * 1_000,
      powerWatts: 3_600n,
      speed: 1,
    });
    const snapshot = engine.snapshot();
    for (const key of CATEGORIES) {
      expect(snapshot.buckets[key].lossEnergy4).toBe(
        snapshot.buckets[key].energy4,
      );
    }
  });

  it("serializes exactly twice the raw energy at 100 percent loss", () => {
    const start = localTime(12, 0);
    const engine = engineAt(start, {
      model: billingModel({ lossPercent: 100 }),
    });
    engine.advance({
      systemTimeMs: start + 60_000,
      powerWatts: 60_000n,
      speed: 1,
    });
    const snapshot = engine.snapshot();
    expect(snapshot.buckets.flat.energy4).toBe(10_000n);
    expect(snapshot.buckets.flat.lossEnergy4).toBe(20_000n);
    expect(snapshot.totalLossEnergy4).toBe(20_000n);
  });

  it.each([
    [
      "speed above maximum",
      { systemTimeOffset: 2_000, powerWatts: 1_000n, speed: 3601 },
    ],
    ["negative power", { systemTimeOffset: 2_000, powerWatts: -1n, speed: 1 }],
    ["reverse time", { systemTimeOffset: 500, powerWatts: 1_000n, speed: 1 }],
    [
      "non-boolean paused",
      { systemTimeOffset: 2_000, powerWatts: 1_000n, speed: 1, paused: 1 },
    ],
  ])(
    "rejects %s atomically without advancing the last time",
    (_name, invalid) => {
      const start = localTime(12, 0);
      const engine = engineAt(start);
      engine.advance({
        systemTimeMs: start + 1_000,
        powerWatts: 1_000n,
        speed: 1,
      });
      const before = engine.snapshot();

      expect(() =>
        Reflect.apply(engine.advance, engine, [
          {
            systemTimeMs: start + invalid.systemTimeOffset,
            powerWatts: invalid.powerWatts,
            speed: invalid.speed,
            ...("paused" in invalid ? { paused: invalid.paused } : {}),
          },
        ]),
      ).toThrowError(
        expect.objectContaining({
          category: "billing",
          code: "INVALID_FIELD",
        }),
      );
      expect(engine.snapshot()).toEqual(before);
    },
  );

  it("keeps SOC and order time monotonic for deterministic generated nonnegative inputs", () => {
    let seed = 0x1234_5678;
    const next = (): number => {
      seed = (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0;
      return seed;
    };
    const start = localTime(1, 0);
    const initialSoc = next() % 101;
    const engine = engineAt(start, {
      batteryCapacityWh: 10_000n,
      initialSocPercent: initialSoc,
    });
    let previous = engine.snapshot();
    let systemTimeMs = start;

    for (let index = 0; index < 100; index += 1) {
      systemTimeMs += next() % 50_000;
      engine.advance({
        systemTimeMs,
        powerWatts: BigInt(next() % 100_001),
        speed: SCENARIO_SPEEDS[next() % SCENARIO_SPEEDS.length],
        paused: next() % 5 === 0,
      });
      const current = engine.snapshot();
      expect(current.socPercent).toBeGreaterThanOrEqual(previous.socPercent);
      expect(current.socPercent).toBeLessThanOrEqual(100);
      expect(current.endTime.getTime()).toBeGreaterThanOrEqual(
        previous.endTime.getTime(),
      );
      expect(current.totalEnergy4).toBeGreaterThanOrEqual(
        previous.totalEnergy4,
      );
      expectSerializedSums(current);
      previous = current;
    }
  });

  it("rejects invalid battery capacity and SOC boundaries", () => {
    const start = localTime(1, 0);
    expect(() => engineAt(start, { batteryCapacityWh: 0n })).toThrowError(
      expect.objectContaining({ field: "batteryCapacityWh", actual: 0n }),
    );
    expect(() => engineAt(start, { initialSocPercent: 101 })).toThrowError(
      expect.objectContaining({ field: "initialSocPercent", actual: 101 }),
    );
  });
});
