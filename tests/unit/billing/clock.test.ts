import { describe, expect, it } from "vitest";

import {
  createLossPercent,
  createModelCode,
  createRawRate,
  type PeriodValue,
} from "../../../src/core/protocol/messages";
import { ProtocolClock, validateCombinedClockOffset } from "../../../src/core/billing/clock";

const BASE_TIME = new Date(2026, 0, 1).getTime();

function model(periods: PeriodValue[] = Array(48).fill(2) as PeriodValue[]) {
  return {
    modelCode: createModelCode("0001"),
    sharpElectricityRate: createRawRate(150_000n),
    sharpServiceRate: createRawRate(0n),
    peakElectricityRate: createRawRate(120_000n),
    peakServiceRate: createRawRate(0n),
    flatElectricityRate: createRawRate(80_000n),
    flatServiceRate: createRawRate(40_000n),
    valleyElectricityRate: createRawRate(30_000n),
    valleyServiceRate: createRawRate(20_000n),
    lossPercent: createLossPercent(5),
    periods,
  };
}

describe("ProtocolClock effective offset priority", () => {
  it("rejects a combined offset that overflows the safe integer range", () => {
    expect(() => validateCombinedClockOffset(BASE_TIME, Number.MAX_SAFE_INTEGER - 1, 2)).toThrowError(
      expect.objectContaining({ field: "combinedClockOffsetMs" }),
    );
  });

  it.each([1999, 2100])("rejects a combined clock outside CP56 year %i", (year) => {
    const effective = new Date(year, 0, 1).getTime();
    expect(() => validateCombinedClockOffset(BASE_TIME, effective - BASE_TIME, 0)).toThrowError(
      expect.objectContaining({ field: "effectiveTime", actual: effective }),
    );
  });

  it("uses enabled test offset before latest platform offset before the injected system clock", () => {
    let systemNow = BASE_TIME;
    const clock = new ProtocolClock(() => systemNow);

    expect(clock.now().getTime()).toBe(BASE_TIME);
    clock.updatePlatformOffset(2_000);
    expect(clock.now().getTime()).toBe(BASE_TIME + 2_000);
    clock.enableTestOffset(5_000);
    expect(clock.now().getTime()).toBe(BASE_TIME + 5_000);

    systemNow = BASE_TIME + 1_000;
    clock.updatePlatformOffset(3_000);
    expect(clock.now().getTime()).toBe(BASE_TIME + 6_000);
    clock.disableTestOffset();
    expect(clock.now().getTime()).toBe(BASE_TIME + 4_000);
  });

  it.each([1.5, Number.NaN, Number.POSITIVE_INFINITY, 8_640_000_000_000_001])(
    "rejects invalid offset %s without replacing the current valid offset",
    (invalidOffset) => {
      const clock = new ProtocolClock(() => BASE_TIME);
      clock.updatePlatformOffset(500);

      expect(() => clock.updatePlatformOffset(invalidOffset)).toThrowError(
        expect.objectContaining({
          field: "platformOffsetMs",
          actual: invalidOffset,
        }),
      );
      expect(clock.now().getTime()).toBe(BASE_TIME + 500);
    },
  );

  it("rejects an injected invalid system time", () => {
    const clock = new ProtocolClock(() => Number.NaN);

    expect(() => clock.now()).toThrowError(
      expect.objectContaining({ field: "systemTimeMs", actual: Number.NaN }),
    );
  });

  it.each([
    [1999, false],
    [2000, true],
    [2099, true],
    [2100, false],
  ])("enforces CP56 serializable civil year %i", (year, accepted) => {
    const systemTimeMs = new Date(year, 0, 1).getTime();
    const clock = new ProtocolClock(() => systemTimeMs);

    if (accepted) {
      expect(clock.now().getFullYear()).toBe(year);
    } else {
      expect(() => clock.now()).toThrowError(
        expect.objectContaining({
          field: "effectiveTime",
          actual: systemTimeMs,
        }),
      );
    }
  });

  it("rejects a hidden invalid platform offset atomically while test offset is enabled", () => {
    const systemTimeMs = new Date(2026, 0, 1).getTime();
    const invalidPlatformOffset = new Date(2100, 0, 1).getTime() - systemTimeMs;
    const clock = new ProtocolClock(() => systemTimeMs);
    clock.updatePlatformOffset(1_000);
    clock.enableTestOffset(2_000);
    const activeAttempt = clock.createStartAttempt(model());

    expect(() =>
      clock.updatePlatformOffset(invalidPlatformOffset),
    ).toThrowError(expect.objectContaining({ field: "effectiveTime" }));
    expect(clock.now().getTime()).toBe(systemTimeMs + 2_000);
    expect(activeAttempt.now().getTime()).toBe(systemTimeMs + 2_000);
    clock.disableTestOffset();
    expect(clock.now().getTime()).toBe(systemTimeMs + 1_000);
  });

  it("revalidates the current civil year when each start attempt is created", () => {
    let systemTimeMs = new Date(2099, 11, 31, 23, 59, 59).getTime();
    const clock = new ProtocolClock(() => systemTimeMs);
    expect(() => clock.createStartAttempt(model())).not.toThrow();

    systemTimeMs = new Date(2100, 0, 1).getTime();
    expect(() => clock.createStartAttempt(model())).toThrowError(
      expect.objectContaining({ field: "effectiveTime", actual: systemTimeMs }),
    );
  });
});

describe("frozen start attempt clock and model", () => {
  it("keeps the active attempt offset and owned model after platform and caller mutation", () => {
    let systemNow = BASE_TIME;
    const periods = Array(48).fill(2) as PeriodValue[];
    const mutableModel = model(periods);
    const clock = new ProtocolClock(() => systemNow);
    clock.updatePlatformOffset(1_000);
    const attempt = clock.createStartAttempt(mutableModel);

    clock.updatePlatformOffset(9_000);
    periods[0] = 3;
    mutableModel.flatElectricityRate = createRawRate(999_999n);
    systemNow = BASE_TIME + 10_000;

    expect(attempt.now().getTime()).toBe(BASE_TIME + 11_000);
    expect(attempt.model.periods[0]).toBe(2);
    expect(attempt.model.flatElectricityRate).toBe(80_000n);
    expect(Object.isFrozen(attempt.model)).toBe(true);
    expect(Object.isFrozen(attempt.model.periods)).toBe(true);

    const nextAttempt = clock.createStartAttempt(model());
    expect(nextAttempt.now().getTime()).toBe(BASE_TIME + 19_000);
  });

  it("freezes the test offset when it is the effective offset", () => {
    const clock = new ProtocolClock(() => BASE_TIME);
    clock.updatePlatformOffset(2_000);
    clock.enableTestOffset(7_000);
    const attempt = clock.createStartAttempt(model());

    clock.disableTestOffset();

    expect(attempt.now().getTime()).toBe(BASE_TIME + 7_000);
    expect(clock.now().getTime()).toBe(BASE_TIME + 2_000);
  });
});
