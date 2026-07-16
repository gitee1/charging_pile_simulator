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
    model: { ...MODEL, periods: [...MODEL.periods] },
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

interface PersistedParts {
  readonly root: Record<string, unknown>;
  readonly bill: Record<string, unknown>;
  readonly model: Record<string, unknown>;
  readonly retry: Record<string, unknown>;
}

function persistedParts(value: unknown): PersistedParts {
  const root = value as Record<string, unknown>;
  const bill = root.bill as Record<string, unknown>;
  return {
    root,
    bill,
    model: bill.model as Record<string, unknown>,
    retry: root.retry as Record<string, unknown>,
  };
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
      expect(state.lastAutomaticSentAt).toBe(BASE + offset);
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

  it("bounds a long write failure reason while retaining its mode and truncation diagnosis", () => {
    const reason = `socket:${"x".repeat(2_048)}`;
    const failed = advanceBillRetry(
      createBillRetryState(bill(), "THIRTY_SECOND_THREE_RETRIES"),
      {
        type: "writeFailed",
        now: BASE + 100,
        mode: "automatic",
        reason,
      },
    );
    const retained = failed.state.events.at(-1);

    expect(retained?.detail).toHaveLength(1_024);
    expect(retained?.detail).toMatch(/^automatic:socket:x+/u);
    expect(retained?.detail).toMatch(/\.\.\.\[truncated\]$/u);
    expect(
      deserializeBillRetryState(
        JSON.parse(JSON.stringify(serializeBillRetryState(failed.state))) as unknown,
      ),
    ).toEqual(failed.state);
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
      result: 0,
    });
    expect(confirmed.state).toMatchObject({
      status: "confirmed",
      confirmation: { result: 0, at: BASE + 1_000 },
      nextRetryAt: undefined,
    });
    expect(confirmed.effects.map((effect) => effect.type)).toEqual([
      "cancel",
      "persist",
      "event",
    ]);
    expect(confirmed.effects.at(-1)).toMatchObject({
      event: { kind: "bill-confirmed" },
    });
  });

  it("retains an invalid confirmation as terminal failure instead of resending an invalid bill", () => {
    const pending = automaticWrite(
      createBillRetryState(bill(), "COMBINED"),
      BASE,
    );
    const rejected = advanceBillRetry(pending, {
      type: "confirmation",
      now: BASE + 1_000,
      result: 1,
    });
    expect(rejected.state).toMatchObject({
      status: "rejected",
      confirmation: { result: 1, at: BASE + 1_000 },
      nextRetryAt: undefined,
    });
    expect(rejected.effects.at(-1)).toMatchObject({
      event: { kind: "bill-rejected" },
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
      result: 0,
    }).state;
    const duplicate = advanceBillRetry(completed, {
      type: "confirmation",
      now: BASE + 2_000,
      result: 0,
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
    ).toMatchObject({
      event: { kind: "duplicate-confirmation", detail: "result:0" },
    });
  });

  it("counts a manual resend only after its socket write succeeds", () => {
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
      manualAttempts: 0,
      status: "exhausted",
      nextRetryAt: undefined,
    });
    expect(manual.state.events.at(-1)).toMatchObject({
      kind: "manual-bill-resend",
      at: BASE + 400_000,
    });
    expect(manual.effects.map((effect) => effect.type)).toEqual([
      "send",
      "event",
    ]);

    const written = advanceBillRetry(manual.state, {
      type: "writeSucceeded",
      now: BASE + 400_001,
      mode: "manual",
    });
    expect(written.state.manualAttempts).toBe(1);
    expect(written.effects.map((effect) => effect.type)).toEqual([
      "persist",
      "event",
    ]);
  });

  it("keeps automatic scheduling on the latest automatic write when completions arrive out of order", () => {
    const initial = createBillRetryState(bill(), "COMBINED");
    const later = advanceBillRetry(initial, {
      type: "writeSucceeded",
      now: BASE + 20_000,
      mode: "automatic",
    }).state;
    const rebased = advanceBillRetry(later, {
      type: "writeSucceeded",
      now: BASE + 10_000,
      mode: "automatic",
    }).state;
    expect(rebased).toMatchObject({
      automaticAttempts: 2,
      firstSentAt: BASE + 10_000,
      lastAutomaticSentAt: BASE + 20_000,
      lastSentAt: BASE + 20_000,
      nextRetryAt: BASE + 50_000,
    });
  });

  it("does not let a later manual write advance the automatic retry schedule", () => {
    const automatic = automaticWrite(
      createBillRetryState(bill(), "COMBINED"),
      BASE,
    );
    const manual = advanceBillRetry(automatic, {
      type: "writeSucceeded",
      now: BASE + 45_000,
      mode: "manual",
    }).state;
    expect(manual).toMatchObject({
      automaticAttempts: 1,
      manualAttempts: 1,
      firstSentAt: BASE,
      lastAutomaticSentAt: BASE,
      lastSentAt: BASE + 45_000,
      nextRetryAt: BASE + 30_000,
    });
    expect(deserializeBillRetryState(serializeBillRetryState(manual))).toEqual(
      manual,
    );
  });

  it("rejects an unknown runtime event without changing the source state", () => {
    const initial = createBillRetryState(bill(), "COMBINED");
    const snapshot = serializeBillRetryState(initial);
    expect(() =>
      advanceBillRetry(initial, { type: "corrupt-event" } as never),
    ).toThrow(/unknown bill retry event/i);
    expect(serializeBillRetryState(initial)).toEqual(snapshot);
  });

  it("rejects manual attempt overflow before producing an unsafe state", () => {
    const initial = createBillRetryState(bill(), "COMBINED");
    const saturated: BillRetryState = {
      ...initial,
      manualAttempts: Number.MAX_SAFE_INTEGER,
      lastSentAt: BASE,
    };
    expect(() =>
      advanceBillRetry(saturated, {
        type: "writeSucceeded",
        now: BASE + 1,
        mode: "manual",
      }),
    ).toThrow(/manualAttempts/i);
    expect(saturated.manualAttempts).toBe(Number.MAX_SAFE_INTEGER);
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
    [
      "duplicate confirmation",
      { type: "confirmation", now: BASE + 20_001, result: 0 } as const,
      "duplicate-confirmation",
    ],
    [
      "manual resend",
      { type: "manualResend", now: BASE + 20_001 } as const,
      "manual-bill-resend",
    ],
    [
      "write failure",
      {
        type: "writeFailed",
        now: BASE + 20_001,
        mode: "manual",
        reason: "socket closed",
      } as const,
      "bill-write-failed",
    ],
  ])(
    "keeps the latest 10000 events after %s and isolates the emitted event",
    (_name, input, expectedKind) => {
      const confirmed = advanceBillRetry(
        createBillRetryState(bill(), "COMBINED"),
        { type: "confirmation", now: BASE + 1, result: 0 },
      ).state;
      let state: BillRetryState = {
        ...confirmed,
        events: Array.from({ length: 10_000 }, (_, index) => ({
          kind: `seed-${index}`,
          at: BASE + index + 1,
        })),
      };

      for (let index = 0; index < 3; index += 1) {
        const transition = advanceBillRetry(state, {
          ...input,
          now: input.now + index,
        });
        const latest = transition.state.events.at(-1);
        const emitted = transition.effects.find(
          (effect) => effect.type === "event",
        );

        expect(transition.state.events).toHaveLength(10_000);
        expect(transition.state.events[0]?.kind).toBe(`seed-${index + 1}`);
        expect(latest?.kind).toBe(expectedKind);
        expect(emitted).toMatchObject({ type: "event", event: latest });
        if (emitted?.type !== "event" || latest === undefined)
          throw new Error("missing emitted business event");
        expect(emitted.event).not.toBe(latest);
        (emitted.event as { kind: string }).kind = "mutated-effect";
        expect(transition.state.events.at(-1)?.kind).toBe(expectedKind);
        state = transition.state;
      }

      expect(
        deserializeBillRetryState(
          JSON.parse(JSON.stringify(serializeBillRetryState(state))) as unknown,
        ),
      ).toEqual(state);
    },
  );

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

  it("deeply isolates transition state from every persist effect in both directions", () => {
    const pending = automaticWrite(
      createBillRetryState(bill(), "COMBINED"),
      BASE,
    );
    const confirmed = advanceBillRetry(pending, {
      type: "confirmation",
      now: BASE + 1,
      result: 0,
    }).state;
    const transition = advanceBillRetry(confirmed, {
      type: "confirmation",
      now: BASE + 2,
      result: 0,
    });
    const persist = transition.effects.find(
      (effect) => effect.type === "persist",
    );
    expect(persist?.type).toBe("persist");
    if (persist?.type !== "persist") throw new Error("missing persist effect");
    expect(persist.state).not.toBe(transition.state);
    expect(persist.state.bill.record.transactionId).not.toBe(
      transition.state.bill.record.transactionId,
    );
    expect(persist.state.bill.model.periods).not.toBe(
      transition.state.bill.model.periods,
    );
    expect(persist.state.events).not.toBe(transition.state.events);
    expect(persist.state.events[0]).not.toBe(transition.state.events[0]);
    expect(persist.state.confirmation).not.toBe(transition.state.confirmation);

    persist.state.bill.record.transactionId.fill(0);
    (persist.state.bill as { model: BillingModel }).model = {
      ...persist.state.bill.model,
      periods: [3, ...persist.state.bill.model.periods.slice(1)],
    };
    (persist.state.events[0] as { kind: string }).kind = "mutated-effect";
    (persist.state.confirmation as { at: number }).at = BASE + 99;
    expect(transition.state.bill.record.transactionId).toEqual(TRANSACTION);
    expect(transition.state.bill.model.periods[0]).toBe(0);
    expect(transition.state.events[0]?.kind).toBe(
      "automatic-bill-write-succeeded",
    );
    expect(transition.state.confirmation?.at).toBe(BASE + 1);

    transition.state.bill.record.transactionId.fill(1);
    (transition.state.bill as { model: BillingModel }).model = {
      ...transition.state.bill.model,
      periods: [
        transition.state.bill.model.periods[0],
        2,
        ...transition.state.bill.model.periods.slice(2),
      ],
    };
    (transition.state.events[1] as { kind: string }).kind = "mutated-state";
    (transition.state.confirmation as { at: number }).at = BASE + 100;
    expect(
      persist.state.bill.record.transactionId.equals(Buffer.alloc(16)),
    ).toBe(true);
    expect(persist.state.bill.model.periods[1]).toBe(1);
    expect(persist.state.events[1]?.kind).toBe("bill-confirmed");
    expect(persist.state.confirmation?.at).toBe(BASE + 99);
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

  const corruptions: readonly [string, (parts: PersistedParts) => void][] = [
    ["unknown strategy", ({ retry }) => (retry.strategy = "FOREVER")],
    ["unknown status", ({ retry }) => (retry.status = "sending")],
    ["fractional attempt", ({ retry }) => (retry.automaticAttempts = 0.5)],
    ["negative manual attempt", ({ retry }) => (retry.manualAttempts = -1)],
    [
      "attempt above strategy limit",
      ({ retry }) => (retry.automaticAttempts = 6),
    ],
    [
      "non-finite time",
      ({ bill: serializedBill }) =>
        (serializedBill.createdAt = Number.POSITIVE_INFINITY),
    ],
    ["invalid event", ({ retry }) => (retry.events = [{ kind: 7, at: BASE }])],
    [
      "invalid confirmation",
      ({ retry }) => (retry.confirmation = { result: 2, at: BASE }),
    ],
    [
      "odd transaction hex",
      ({ bill: serializedBill }) => (serializedBill.transactionBodyHex = "0"),
    ],
    [
      "non-hex transaction body",
      ({ bill: serializedBill }) =>
        (serializedBill.transactionBodyHex = "gg".repeat(158)),
    ],
    [
      "truncated transaction body",
      ({ bill: serializedBill }) =>
        (serializedBill.transactionBodyHex = "00".repeat(157)),
    ],
    ["invalid period count", ({ model }) => (model.periods as unknown[]).pop()],
    ["numeric model code", ({ model }) => (model.modelCode = 1234)],
    ["string loss percent", ({ model }) => (model.lossPercent = "5")],
    ["non-finite retry time", ({ retry }) => (retry.nextRetryAt = Number.NaN)],
    ["first sent without attempt", ({ retry }) => (retry.firstSentAt = BASE)],
    [
      "pending with confirmation",
      ({ retry }) => (retry.confirmation = { result: 0, at: BASE }),
    ],
    [
      "confirmed without confirmation",
      ({ retry }) => {
        retry.status = "confirmed";
        retry.nextRetryAt = undefined;
      },
    ],
    [
      "exhausted below limit",
      ({ retry }) => {
        retry.status = "exhausted";
        retry.nextRetryAt = undefined;
      },
    ],
  ];

  it.each(corruptions)(
    "rejects corrupted persisted state: %s",
    (_name, corrupt) => {
      const serialized: unknown = serializeBillRetryState(
        createBillRetryState(bill(), "COMBINED"),
      );
      corrupt(persistedParts(serialized));
      expect(() => deserializeBillRetryState(serialized)).toThrow();
    },
  );

  it.each([
    [
      "manual attempt without any successful send time",
      ({ retry }: PersistedParts) => {
        retry.automaticAttempts = 0;
        retry.manualAttempts = 1;
        delete retry.firstSentAt;
        delete retry.lastAutomaticSentAt;
        delete retry.lastSentAt;
        retry.nextRetryAt = BASE;
      },
    ],
    [
      "unsafe manual attempt count",
      ({ retry }: PersistedParts) => {
        retry.manualAttempts = Number.MAX_VALUE;
      },
    ],
    [
      "missing last automatic send time",
      ({ retry }: PersistedParts) => {
        delete retry.lastAutomaticSentAt;
      },
    ],
    [
      "first automatic send after last automatic send",
      ({ retry }: PersistedParts) => {
        retry.firstSentAt = BASE + 1;
        retry.lastAutomaticSentAt = BASE;
      },
    ],
    [
      "automatic send before bill creation",
      ({ retry }: PersistedParts) => {
        retry.firstSentAt = BASE - 1;
        retry.lastAutomaticSentAt = BASE - 1;
        retry.lastSentAt = BASE - 1;
        retry.nextRetryAt = BASE + 29_999;
      },
    ],
    [
      "pending retry not derived from last automatic send",
      ({ retry }: PersistedParts) => {
        retry.nextRetryAt = BASE + 30_001;
      },
    ],
    [
      "unsafe persisted timestamp",
      ({ retry }: PersistedParts) => {
        retry.lastSentAt = Number.MAX_VALUE;
      },
    ],
  ] as const)("rejects invalid persisted timeline: %s", (_name, corrupt) => {
    const automatic = automaticWrite(
      createBillRetryState(bill(), "COMBINED"),
      BASE,
    );
    const serialized: unknown = serializeBillRetryState(automatic);
    corrupt(persistedParts(serialized));
    expect(() => deserializeBillRetryState(serialized)).toThrow();
  });

  it("round-trips every terminal status accepted by the reducer", () => {
    const initial = createBillRetryState(bill(), "FIVE_MINUTE_ONE_RETRY");
    const sent = automaticWrite(initial, BASE);
    const exhausted = automaticWrite(sent, BASE + 300_000);
    const confirmed = advanceBillRetry(sent, {
      type: "confirmation",
      now: BASE + 1,
      result: 0,
    }).state;
    const rejected = advanceBillRetry(sent, {
      type: "confirmation",
      now: BASE + 1,
      result: 1,
    }).state;
    for (const state of [exhausted, confirmed, rejected]) {
      expect(deserializeBillRetryState(serializeBillRetryState(state))).toEqual(
        state,
      );
    }
  });

  it.each(["initial", "pending", "exhausted", "terminal"] as const)(
    "enforces the %s timeline invariant at the persistence boundary",
    (kind) => {
      const initial = createBillRetryState(bill(), "FIVE_MINUTE_ONE_RETRY");
      const pending = automaticWrite(initial, BASE);
      const state =
        kind === "initial"
          ? initial
          : kind === "pending"
            ? pending
            : kind === "exhausted"
              ? automaticWrite(pending, BASE + 300_000)
              : advanceBillRetry(pending, {
                  type: "confirmation",
                  now: BASE + 1,
                  result: 0,
                }).state;
      const serialized: unknown = serializeBillRetryState(state);
      const { retry } = persistedParts(serialized);
      if (kind === "initial") retry.nextRetryAt = BASE + 1;
      else if (kind === "pending") retry.nextRetryAt = BASE + 300_001;
      else if (kind === "exhausted") delete retry.lastAutomaticSentAt;
      else retry.lastSentAt = BASE - 1;
      expect(() => deserializeBillRetryState(serialized)).toThrow();
    },
  );

  it.each([
    [
      "too many events",
      ({ retry }: PersistedParts) => {
        retry.events = Array.from({ length: 10_001 }, () => ({
          kind: "event",
          at: BASE,
        }));
      },
    ],
    [
      "oversized event kind",
      ({ retry }: PersistedParts) => {
        retry.events = [{ kind: "k".repeat(129), at: BASE }];
      },
    ],
    [
      "oversized event detail",
      ({ retry }: PersistedParts) => {
        retry.events = [{ kind: "event", at: BASE, detail: "d".repeat(1_025) }];
      },
    ],
    [
      "oversized decimal rate",
      ({ model }: PersistedParts) => {
        model.rates = ["1".repeat(11), ...Array.from({ length: 7 }, () => "0")];
      },
    ],
  ] as const)("rejects bounded parser input: %s", (_name, corrupt) => {
    const serialized: unknown = serializeBillRetryState(
      createBillRetryState(bill(), "COMBINED"),
    );
    corrupt(persistedParts(serialized));
    expect(() => deserializeBillRetryState(serialized)).toThrow();
  });
});
