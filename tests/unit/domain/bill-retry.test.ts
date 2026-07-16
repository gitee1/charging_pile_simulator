import { Buffer } from "node:buffer";

import { describe, expect, it } from "vitest";

import type { BillingModel } from "../../../src/core/billing/model";
import type { BillRecord } from "../../../src/core/domain/gun-machine";
import {
  advanceBillRetry,
  createBillRetryState,
  deserializeBillRetryState,
  serializeBillRetryState,
  type BillRetryState,
  type BillRetryStrategy,
} from "../../../src/core/domain/bill-retry";
import {
  createGunCode,
  createLossPercent,
  createModelCode,
  createPileCode,
  createRawRate,
  MessageType,
  type PeriodValue,
} from "../../../src/core/protocol/messages";

const BASE = Date.parse("2026-07-16T12:00:00.000Z");
const TRANSACTION = Buffer.from("20260716120000000000000000000001", "hex");
const MODEL: BillingModel = {
  modelCode: createModelCode("0001"),
  sharpElectricityRate: createRawRate(100_001n),
  sharpServiceRate: createRawRate(20_001n),
  peakElectricityRate: createRawRate(100_002n),
  peakServiceRate: createRawRate(20_002n),
  flatElectricityRate: createRawRate(100_003n),
  flatServiceRate: createRawRate(20_003n),
  valleyElectricityRate: createRawRate(100_004n),
  valleyServiceRate: createRawRate(20_004n),
  lossPercent: createLossPercent(5),
  periods: Array.from(
    { length: 48 },
    (_, index) => (index % 4) as 0 | 1 | 2 | 3,
  ),
};

function bill(createdAt = BASE): BillRecord {
  const bucket = {
    priceHundredThousandths: 100_000n,
    energyTenThousandths: 25_000n,
    lossEnergyTenThousandths: 26_250n,
    amountTenThousandths: 30_000n,
  };
  return {
    createdAt,
    clockOffsetMs: 8 * 60 * 60 * 1_000,
    model: MODEL,
    record: {
      transactionId: Buffer.from(TRANSACTION),
      pileCode: createPileCode("00123456789012"),
      gunCode: createGunCode("01"),
      startTime: new Date(createdAt - 60_000),
      endTime: new Date(createdAt),
      sharp: bucket,
      peak: {
        ...bucket,
        energyTenThousandths: 0n,
        lossEnergyTenThousandths: 0n,
        amountTenThousandths: 0n,
      },
      flat: {
        ...bucket,
        energyTenThousandths: 0n,
        lossEnergyTenThousandths: 0n,
        amountTenThousandths: 0n,
      },
      valley: {
        ...bucket,
        energyTenThousandths: 0n,
        lossEnergyTenThousandths: 0n,
        amountTenThousandths: 0n,
      },
      meterStartTenThousandths: 10_000n,
      meterEndTenThousandths: 35_000n,
      totalEnergyTenThousandths: 25_000n,
      totalLossEnergyTenThousandths: 26_250n,
      totalAmountTenThousandths: 30_000n,
      vin: "LDC123456789ABCDE",
      transactionType: 1,
      transactionTime: new Date(createdAt),
      stopReason: 0x40,
      physicalCard: Buffer.from("0102030405060708", "hex"),
    },
  };
}

function automaticWrite(state: BillRetryState, now: number): BillRetryState {
  const due = advanceBillRetry(state, { type: "automaticSendDue", now });
  expect(due.effects).toContainEqual(
    expect.objectContaining({
      type: "send",
      message: {
        type: MessageType.TRANSACTION_RECORD,
        body: expect.any(Object),
      },
    }),
  );
  return advanceBillRetry(due.state, {
    type: "writeSucceeded",
    now,
    mode: "automatic",
  }).state;
}

describe.each([
  ["THIRTY_SECOND_THREE_RETRIES", [0, 30_000, 60_000, 90_000]],
  ["FIVE_MINUTE_ONE_RETRY", [0, 300_000]],
  ["COMBINED", [0, 30_000, 60_000, 90_000, 300_000]],
] as const)("bill retry policy %s", (strategy, offsets) => {
  it("freezes the strategy and consumes one opportunity only after each successful automatic write", () => {
    let state = createBillRetryState(bill(), strategy);
    expect(state).toMatchObject({
      strategy,
      automaticAttempts: 0,
      nextRetryAt: BASE,
      firstSendDeadlineAt: BASE + 30_000,
      status: "pending",
    });

    for (const [index, offset] of offsets.entries()) {
      state = automaticWrite(state, BASE + offset);
      expect(state.automaticAttempts).toBe(index + 1);
      expect(state.firstSentAt).toBe(BASE);
      expect(state.lastSentAt).toBe(BASE + offset);
    }

    expect(state.status).toBe("exhausted");
    expect(state.nextRetryAt).toBeUndefined();
    expect(
      advanceBillRetry(state, {
        type: "automaticSendDue",
        now: BASE + 1_000_000,
      }).effects.some((effect) => effect.type === "send"),
    ).toBe(false);
  });
});

describe("bill retry write and confirmation semantics", () => {
  it("does not consume an opportunity on a failed write and retries once on reconnect", () => {
    const initial = createBillRetryState(bill(), "THIRTY_SECOND_THREE_RETRIES");
    const failed = advanceBillRetry(initial, {
      type: "writeFailed",
      now: BASE + 100,
      mode: "automatic",
      reason: "ECONNRESET",
    });
    expect(failed.state).toMatchObject({
      automaticAttempts: 0,
      nextRetryAt: BASE,
      lastWriteFailureAt: BASE + 100,
    });
    expect(failed.effects.some((effect) => effect.type === "persist")).toBe(
      true,
    );
    expect(
      advanceBillRetry(failed.state, {
        type: "automaticSendDue",
        now: BASE + 1_000,
      }).effects.filter((effect) => effect.type === "send"),
    ).toHaveLength(1);
  });

  it("implements the 30-second restart timeline without burst catch-up", () => {
    let state = createBillRetryState(bill(), "THIRTY_SECOND_THREE_RETRIES");
    state = automaticWrite(state, BASE);
    state = automaticWrite(state, BASE + 30_000);
    expect(state.nextRetryAt).toBe(BASE + 60_000);

    state = automaticWrite(state, BASE + 80_000);
    expect(state).toMatchObject({
      automaticAttempts: 3,
      nextRetryAt: BASE + 110_000,
    });
    expect(
      advanceBillRetry(state, {
        type: "automaticSendDue",
        now: BASE + 80_000,
      }).effects.some((effect) => effect.type === "send"),
    ).toBe(false);
  });

  it("implements the delayed five-minute and combined restart timelines", () => {
    let five = automaticWrite(
      createBillRetryState(bill(), "FIVE_MINUTE_ONE_RETRY"),
      BASE,
    );
    five = automaticWrite(five, BASE + 400_000);
    expect(five).toMatchObject({
      automaticAttempts: 2,
      status: "exhausted",
      nextRetryAt: undefined,
    });

    let combined = automaticWrite(
      createBillRetryState(bill(), "COMBINED"),
      BASE,
    );
    combined = automaticWrite(combined, BASE + 30_000);
    combined = automaticWrite(combined, BASE + 80_000);
    expect(combined.nextRetryAt).toBe(BASE + 110_000);
    combined = automaticWrite(combined, BASE + 110_000);
    expect(combined.nextRetryAt).toBe(BASE + 320_000);
    combined = automaticWrite(combined, BASE + 320_000);
    expect(combined.status).toBe("exhausted");
  });

  it("completes and cancels immediately on success confirmation", () => {
    const pending = automaticWrite(
      createBillRetryState(bill(), "COMBINED"),
      BASE,
    );
    const confirmed = advanceBillRetry(pending, {
      type: "confirmation",
      now: BASE + 1_000,
      result: 1,
    });
    expect(confirmed.state).toMatchObject({
      status: "confirmed",
      confirmation: { result: 1, at: BASE + 1_000 },
      nextRetryAt: undefined,
    });
    expect(confirmed.effects.map((effect) => effect.type)).toEqual([
      "cancel",
      "persist",
      "event",
    ]);
  });

  it("retains an invalid confirmation as terminal failure instead of resending an invalid bill", () => {
    const pending = automaticWrite(
      createBillRetryState(bill(), "COMBINED"),
      BASE,
    );
    const rejected = advanceBillRetry(pending, {
      type: "confirmation",
      now: BASE + 1_000,
      result: 0,
    });
    expect(rejected.state).toMatchObject({
      status: "rejected",
      confirmation: { result: 0, at: BASE + 1_000 },
      nextRetryAt: undefined,
    });
    expect(
      advanceBillRetry(rejected.state, {
        type: "automaticSendDue",
        now: BASE + 1_000_000,
      }).effects.some((effect) => effect.type === "send"),
    ).toBe(false);
  });

  it("records duplicate success without rebuilding retries or changing the completed order", () => {
    const pending = automaticWrite(
      createBillRetryState(bill(), "COMBINED"),
      BASE,
    );
    const completed = advanceBillRetry(pending, {
      type: "confirmation",
      now: BASE + 1_000,
      result: 1,
    }).state;
    const duplicate = advanceBillRetry(completed, {
      type: "confirmation",
      now: BASE + 2_000,
      result: 1,
    });
    expect(duplicate.state).toMatchObject({
      status: "confirmed",
      automaticAttempts: 1,
      nextRetryAt: undefined,
      confirmation: completed.confirmation,
    });
    expect(duplicate.state.bill).toEqual(completed.bill);
    expect(duplicate.effects.map((effect) => effect.type)).toEqual([
      "persist",
      "event",
    ]);
    expect(
      duplicate.effects.find((effect) => effect.type === "event"),
    ).toMatchObject({ event: { kind: "duplicate-confirmation" } });
  });

  it("records manual resend without consuming or rebuilding automatic attempts", () => {
    const exhausted = automaticWrite(
      automaticWrite(
        createBillRetryState(bill(), "FIVE_MINUTE_ONE_RETRY"),
        BASE,
      ),
      BASE + 300_000,
    );
    const manual = advanceBillRetry(exhausted, {
      type: "manualResend",
      now: BASE + 400_000,
    });
    expect(manual.state).toMatchObject({
      automaticAttempts: 2,
      manualAttempts: 1,
      status: "exhausted",
      nextRetryAt: undefined,
    });
    expect(manual.effects.map((effect) => effect.type)).toEqual([
      "send",
      "persist",
      "event",
    ]);
  });

  it("restores only a future timer and exposes automatic exhaustion as a retained event", () => {
    const pending = automaticWrite(
      createBillRetryState(bill(), "THIRTY_SECOND_THREE_RETRIES"),
      BASE,
    );
    const restored = advanceBillRetry(pending, {
      type: "restore",
      now: BASE + 10_000,
    });
    expect(restored.effects).toEqual([
      {
        type: "schedule",
        transactionKey: pending.transactionKey,
        dueAt: BASE + 30_000,
      },
    ]);

    let exhausted = pending;
    exhausted = automaticWrite(exhausted, BASE + 30_000);
    exhausted = automaticWrite(exhausted, BASE + 60_000);
    const final = advanceBillRetry(exhausted, {
      type: "writeSucceeded",
      now: BASE + 90_000,
      mode: "automatic",
    });
    expect(final.state.status).toBe("exhausted");
    expect(
      final.effects.find((effect) => effect.type === "event"),
    ).toMatchObject({ event: { kind: "automatic-exhausted" } });
  });
});

describe("bill retry persistence boundary", () => {
  it.each([
    "THIRTY_SECOND_THREE_RETRIES",
    "FIVE_MINUTE_ONE_RETRY",
    "COMBINED",
  ] satisfies BillRetryStrategy[])(
    "round-trips %s through JSON without BigInt",
    (strategy) => {
      const state = automaticWrite(
        createBillRetryState(bill(), strategy),
        BASE,
      );
      const serialized = serializeBillRetryState(state);
      const json = JSON.stringify(serialized);
      expect(json).not.toContain("[object Object]");
      const restored = deserializeBillRetryState(JSON.parse(json) as unknown);
      expect(restored).toEqual(state);
      expect(restored.bill.record.transactionId).not.toBe(
        state.bill.record.transactionId,
      );
    },
  );

  it("owns the bill buffers and frozen model at creation", () => {
    const mutable = bill();
    const state = createBillRetryState(mutable, "COMBINED");
    mutable.record.transactionId.fill(0);
    (mutable.model.periods as PeriodValue[])[0] = 3;
    expect(state.bill.record.transactionId).toEqual(TRANSACTION);
    expect(state.bill.model.periods[0]).toBe(0);
  });

  it("stores one authoritative transaction key and rejects a mismatched persisted key", () => {
    const serialized = serializeBillRetryState(
      createBillRetryState(bill(), "COMBINED"),
    );
    expect(serialized.retry).not.toHaveProperty("transactionKey");
    expect(() =>
      deserializeBillRetryState({
        ...serialized,
        transactionKey: "00".repeat(16),
      }),
    ).toThrow(/Transaction key/u);
  });
});
