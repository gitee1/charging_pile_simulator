import { describe, expect, it } from "vitest";

import {
  createLossPercent,
  createModelCode,
  createRawRate,
  type PeriodValue,
} from "../../../src/core/protocol/messages";
import { ProtocolClock } from "../../../src/core/billing/clock";
import {
  BillingEngine,
  type BillingModel,
} from "../../../src/core/billing/engine";

function model(periods: PeriodValue[]): BillingModel {
  return {
    modelCode: createModelCode("0001"),
    sharpElectricityRate: createRawRate(0n),
    sharpServiceRate: createRawRate(0n),
    peakElectricityRate: createRawRate(0n),
    peakServiceRate: createRawRate(0n),
    flatElectricityRate: createRawRate(0n),
    flatServiceRate: createRawRate(0n),
    valleyElectricityRate: createRawRate(0n),
    valleyServiceRate: createRawRate(0n),
    lossPercent: createLossPercent(0),
    periods,
  };
}

function engine(start: number, periods: PeriodValue[]): BillingEngine {
  const clock = new ProtocolClock(() => start);
  return new BillingEngine({
    attempt: clock.createStartAttempt(model(periods)),
    startSystemTimeMs: start,
    meterStart4: 0n,
    batteryCapacityWh: 100_000n,
    initialSocPercent: 0,
  });
}

function inTimezone<T>(timezone: string, run: () => T): T {
  const previous = process.env.TZ;
  try {
    process.env.TZ = timezone;
    return run();
  } finally {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  }
}

describe("billing local civil-time boundaries", () => {
  it("splits the New York repeated fallback hour at every local half hour", () => {
    inTimezone("America/New_York", () => {
      const periods = Array<PeriodValue>(48).fill(3);
      periods[2] = 1;
      periods[3] = 0;
      periods[4] = 2;
      const start = Date.parse("2026-11-01T01:30:00-04:00");
      const repeatedHour = Date.parse("2026-11-01T01:00:00-05:00");
      const startLocal = new Date(start);
      const repeatedLocal = new Date(repeatedHour);
      expect([
        startLocal.getHours(),
        startLocal.getMinutes(),
        startLocal.getTimezoneOffset(),
      ]).toEqual([1, 30, 240]);
      expect([
        repeatedLocal.getHours(),
        repeatedLocal.getMinutes(),
        repeatedLocal.getTimezoneOffset(),
      ]).toEqual([1, 0, 300]);
      const billing = engine(start, periods);

      billing.advance({
        systemTimeMs: Date.parse("2026-11-01T02:30:00-05:00"),
        powerWatts: 3_600n,
        speed: 1,
      });
      const snapshot = billing.snapshot();

      expect(snapshot.buckets.sharp.energy4).toBe(36_000n);
      expect(snapshot.buckets.peak.energy4).toBe(18_000n);
      expect(snapshot.buckets.flat.energy4).toBe(18_000n);
      expect(snapshot.buckets.valley.energy4).toBe(0n);
      expect(snapshot.totalEnergy4).toBe(72_000n);
    });
  });

  it("does not invent New York spring-forward 02 periods", () => {
    inTimezone("America/New_York", () => {
      const periods = Array<PeriodValue>(48).fill(3);
      periods[3] = 0;
      periods[4] = 1;
      periods[5] = 1;
      periods[6] = 2;
      const start = Date.parse("2026-03-08T01:30:00-05:00");
      const end = Date.parse("2026-03-08T03:30:00-04:00");
      expect(new Date(start).getTimezoneOffset()).toBe(300);
      expect(new Date(end).getTimezoneOffset()).toBe(240);
      const billing = engine(start, periods);

      billing.advance({
        systemTimeMs: end,
        powerWatts: 3_600n,
        speed: 1,
      });
      const snapshot = billing.snapshot();

      expect(snapshot.buckets.sharp.energy4).toBe(18_000n);
      expect(snapshot.buckets.peak.energy4).toBe(0n);
      expect(snapshot.buckets.flat.energy4).toBe(18_000n);
      expect(snapshot.totalEnergy4).toBe(36_000n);
    });
  });

  it("keeps an ordinary Shanghai half-hour split exact", () => {
    inTimezone("Asia/Shanghai", () => {
      const periods = Array<PeriodValue>(48).fill(3);
      periods[18] = 0;
      periods[19] = 1;
      const start = new Date(2026, 0, 2, 9, 29, 59, 500).getTime();
      expect(new Date(start).getTimezoneOffset()).toBe(-480);
      const billing = engine(start, periods);

      billing.advance({
        systemTimeMs: start + 1_000,
        powerWatts: 60_000n,
        speed: 1,
      });
      const snapshot = billing.snapshot();

      expect(snapshot.buckets.sharp.energy4).toBe(83n);
      expect(snapshot.buckets.peak.energy4).toBe(83n);
      expect(snapshot.totalEnergy4).toBe(166n);
    });
  });
});
