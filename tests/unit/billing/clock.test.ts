import { describe, expect, it } from "vitest";

import {
  createLossPercent,
  createModelCode,
  createRawRate,
  type PeriodValue,
} from "../../../src/core/protocol/messages";
import { ProtocolClock } from "../../../src/core/billing/clock";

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
  it("uses enabled test offset before latest platform offset before the injected system clock", () => {
    let systemNow = 1_000;
    const clock = new ProtocolClock(() => systemNow);

    expect(clock.now().getTime()).toBe(1_000);
    clock.updatePlatformOffset(2_000);
    expect(clock.now().getTime()).toBe(3_000);
    clock.enableTestOffset(5_000);
    expect(clock.now().getTime()).toBe(6_000);

    systemNow = 2_000;
    clock.updatePlatformOffset(3_000);
    expect(clock.now().getTime()).toBe(7_000);
    clock.disableTestOffset();
    expect(clock.now().getTime()).toBe(5_000);
  });

  it.each([1.5, Number.NaN, Number.POSITIVE_INFINITY, 8_640_000_000_000_001])(
    "rejects invalid offset %s without replacing the current valid offset",
    (invalidOffset) => {
      const clock = new ProtocolClock(() => 10_000);
      clock.updatePlatformOffset(500);

      expect(() => clock.updatePlatformOffset(invalidOffset)).toThrowError(
        expect.objectContaining({
          field: "platformOffsetMs",
          actual: invalidOffset,
        }),
      );
      expect(clock.now().getTime()).toBe(10_500);
    },
  );

  it("rejects an injected invalid system time", () => {
    const clock = new ProtocolClock(() => Number.NaN);

    expect(() => clock.now()).toThrowError(
      expect.objectContaining({ field: "systemTimeMs", actual: Number.NaN }),
    );
  });
});

describe("frozen start attempt clock and model", () => {
  it("keeps the active attempt offset and owned model after platform and caller mutation", () => {
    let systemNow = 10_000;
    const periods = Array(48).fill(2) as PeriodValue[];
    const mutableModel = model(periods);
    const clock = new ProtocolClock(() => systemNow);
    clock.updatePlatformOffset(1_000);
    const attempt = clock.createStartAttempt(mutableModel);

    clock.updatePlatformOffset(9_000);
    periods[0] = 3;
    mutableModel.flatElectricityRate = createRawRate(999_999n);
    systemNow = 20_000;

    expect(attempt.now().getTime()).toBe(21_000);
    expect(attempt.model.periods[0]).toBe(2);
    expect(attempt.model.flatElectricityRate).toBe(80_000n);
    expect(Object.isFrozen(attempt.model)).toBe(true);
    expect(Object.isFrozen(attempt.model.periods)).toBe(true);

    const nextAttempt = clock.createStartAttempt(model());
    expect(nextAttempt.now().getTime()).toBe(29_000);
  });

  it("freezes the test offset when it is the effective offset", () => {
    const clock = new ProtocolClock(() => 1_000);
    clock.updatePlatformOffset(2_000);
    clock.enableTestOffset(7_000);
    const attempt = clock.createStartAttempt(model());

    clock.disableTestOffset();

    expect(attempt.now().getTime()).toBe(8_000);
    expect(clock.now().getTime()).toBe(3_000);
  });
});
