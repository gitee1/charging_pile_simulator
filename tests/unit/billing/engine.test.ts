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

  it("handles zero duration, pause, midnight, multiple boundaries, and a large interval", () => {
    const periods = Array.from(
      { length: 48 },
      (_, index) => (index % 4) as PeriodValue,
    );
    const start = localTime(23, 29, 0);
    const engine = engineAt(start, { model: billingModel({ periods }) });

    engine.advance({ systemTimeMs: start, powerWatts: 60_000n, speed: 3600 });
    engine.advance({
      systemTimeMs: start + 60_000,
      powerWatts: 60_000n,
      speed: 3600,
      paused: true,
    });
    engine.advance({
      systemTimeMs: start + 3 * 60 * 60 * 1_000,
      powerWatts: 1n,
      speed: 1,
    });
    const snapshot = engine.snapshot();

    expect(snapshot.totalEnergy4).toBeGreaterThan(0n);
    expect(
      CATEGORIES.filter((key) => snapshot.buckets[key].energy4 > 0n).length,
    ).toBe(4);
    expect(snapshot.endTime.getDate()).not.toBe(snapshot.startTime.getDate());
    expectSerializedSums(snapshot);
  });

  it.each([
    [0n, 1, 0n],
    [60_000n, 1, 167n],
    [60_000n, 3600, 600_000n],
  ])(
    "handles power %s W and speed %i deterministically",
    (powerWatts, speed, expectedEnergy4) => {
      const start = localTime(12, 0);
      const engine = engineAt(start);
      engine.advance({ systemTimeMs: start + 1_000, powerWatts, speed });
      expect(engine.snapshot().totalEnergy4).toBe(expectedEnergy4);
    },
  );

  it.each([0, 100])(
    "preserves serialized sums at loss boundary %i percent",
    (lossPercent) => {
      const start = localTime(12, 0);
      const model = billingModel({
        lossPercent,
        rates: [0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n],
      });
      const engine = engineAt(start, { model, meterStart4: 50_000n });
      engine.advance({
        systemTimeMs: start + 1_000,
        powerWatts: 60_000n,
        speed: 1,
      });
      expectSerializedSums(engine.snapshot());
    },
  );

  it("rejects invalid speed and reverse time atomically without changing the snapshot", () => {
    const start = localTime(12, 0);
    const engine = engineAt(start);
    engine.advance({
      systemTimeMs: start + 1_000,
      powerWatts: 1_000n,
      speed: 1,
    });
    const before = engine.snapshot();

    expect(() =>
      engine.advance({
        systemTimeMs: start + 2_000,
        powerWatts: 1_000n,
        speed: 0,
      }),
    ).toThrowError(expect.objectContaining({ field: "speed", actual: 0 }));
    expect(() =>
      engine.advance({
        systemTimeMs: start + 500,
        powerWatts: 1_000n,
        speed: 1,
      }),
    ).toThrowError(
      expect.objectContaining({ field: "systemTimeMs", actual: start + 500 }),
    );
    expect(engine.snapshot()).toEqual(before);
  });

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
        speed: (next() % 3600) + 1,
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
