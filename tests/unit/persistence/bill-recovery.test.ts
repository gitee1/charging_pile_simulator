import { Buffer } from "node:buffer";

import { describe, expect, it } from "vitest";

import type { BillingModel } from "../../../src/core/billing/model";
import {
  advanceBillRetry,
  createBillRetryState,
  type BillRetryState,
} from "../../../src/core/domain/bill-retry";
import type { BillRecord } from "../../../src/core/domain/gun-machine";
import {
  createGunCode,
  createLossPercent,
  createModelCode,
  createPileCode,
  createRawRate,
  MessageType,
} from "../../../src/core/protocol/messages";
import {
  RecoveryCoordinator,
  type ActiveGunRecovery,
  type RecoveryDependencies,
  type RecoveryMessage,
} from "../../../src/main/network/recovery";

const BASE = Date.parse("2026-07-16T12:00:00.000Z");
const PILE = createPileCode("00123456789012");
const GUN = createGunCode("01");
const MODEL: BillingModel = {
  modelCode: createModelCode("0001"),
  sharpElectricityRate: createRawRate(1n),
  sharpServiceRate: createRawRate(2n),
  peakElectricityRate: createRawRate(3n),
  peakServiceRate: createRawRate(4n),
  flatElectricityRate: createRawRate(5n),
  flatServiceRate: createRawRate(6n),
  valleyElectricityRate: createRawRate(7n),
  valleyServiceRate: createRawRate(8n),
  lossPercent: createLossPercent(0),
  periods: Array.from({ length: 48 }, () => 0 as const),
};

function record(createdAt: number, suffix: number): BillRecord {
  const transactionId = Buffer.from(
    `202607161200000000000000000000${suffix.toString().padStart(2, "0")}`,
    "hex",
  );
  const bucket = {
    priceHundredThousandths: 0n,
    energyTenThousandths: 0n,
    lossEnergyTenThousandths: 0n,
    amountTenThousandths: 0n,
  };
  return {
    createdAt,
    clockOffsetMs: 0,
    model: MODEL,
    record: {
      transactionId,
      pileCode: PILE,
      gunCode: GUN,
      startTime: new Date(createdAt),
      endTime: new Date(createdAt),
      sharp: bucket,
      peak: bucket,
      flat: bucket,
      valley: bucket,
      meterStartTenThousandths: 0n,
      meterEndTenThousandths: 0n,
      totalEnergyTenThousandths: 0n,
      totalLossEnergyTenThousandths: 0n,
      totalAmountTenThousandths: 0n,
      vin: "",
      transactionType: 1,
      transactionTime: new Date(createdAt),
      stopReason: 0x40,
      physicalCard: Buffer.alloc(8),
    },
  };
}

const typedMessage = <T extends RecoveryMessage["type"]>(
  type: T,
): Extract<RecoveryMessage, { type: T }> =>
  ({ type, body: {} }) as Extract<RecoveryMessage, { type: T }>;

function fixture(
  options: {
    bills?: BillRetryState[];
    guns?: ActiveGunRecovery[];
    failAtWrite?: number;
    beforeWrite?: (message: RecoveryMessage, count: number) => void;
  } = {},
) {
  const states = new Map(
    (options.bills ?? []).map((state) => [state.transactionKey, state]),
  );
  const writes: number[] = [];
  const writtenTransactions: string[] = [];
  const timers: number[] = [];
  const events: string[] = [];
  let writeCount = 0;
  const dependencies: RecoveryDependencies = {
    now: () => BASE + 400_000,
    listPendingBills: () => [...states.values()],
    readBill: (key) => states.get(key),
    persistBill: async (state) => {
      states.set(state.transactionKey, state);
      events.push(`persist:${state.transactionKey}`);
    },
    restoreBillTimer: (effect) => {
      timers.push(effect.dueAt);
      events.push("timer");
    },
    listActiveGuns: () => options.guns ?? [],
    messages: {
      realtime: () => typedMessage(MessageType.REALTIME_DATA),
      dcDemand: () => typedMessage(MessageType.BMS_DEMAND),
      dcInformation: () => typedMessage(MessageType.BMS_INFORMATION),
      rateVerification: () =>
        typedMessage(MessageType.BILLING_MODEL_VERIFY_REQUEST),
    },
    write: async (message) => {
      writeCount += 1;
      options.beforeWrite?.(message, writeCount);
      if (writeCount === options.failAtWrite)
        throw new Error("socket write failed");
      writes.push(message.type);
      if (message.type === MessageType.TRANSACTION_RECORD) {
        writtenTransactions.push(message.body.transactionId.toString("hex"));
      }
      events.push(`write:${message.type.toString(16)}`);
    },
    resumePeriodicTimers: () => {
      events.push("periodic");
    },
  };
  return { dependencies, states, writes, writtenTransactions, timers, events };
}

describe("login recovery coordinator", () => {
  it("checks bills by createdAt, sends each due pending bill once, restores future timers, and skips exhausted bills", async () => {
    const dueLate = createBillRetryState(
      record(BASE + 2_000, 2),
      "THIRTY_SECOND_THREE_RETRIES",
    );
    const dueEarly = createBillRetryState(
      record(BASE + 1_000, 1),
      "THIRTY_SECOND_THREE_RETRIES",
    );
    const future = createBillRetryState(record(BASE + 500_000, 3), "COMBINED");
    let exhausted = createBillRetryState(
      record(BASE + 3_000, 4),
      "FIVE_MINUTE_ONE_RETRY",
    );
    exhausted = {
      ...exhausted,
      status: "exhausted",
      nextRetryAt: undefined,
      automaticAttempts: 2,
    };
    const f = fixture({ bills: [dueLate, exhausted, future, dueEarly] });
    const result = await new RecoveryCoordinator(f.dependencies).recover();

    expect(result).toEqual({ completed: true });
    expect(f.writes).toEqual([
      MessageType.TRANSACTION_RECORD,
      MessageType.TRANSACTION_RECORD,
      MessageType.BILLING_MODEL_VERIFY_REQUEST,
    ]);
    expect(f.writtenTransactions).toEqual([
      dueEarly.transactionKey,
      dueLate.transactionKey,
    ]);
    expect(f.timers).toEqual([
      BASE + 430_000,
      BASE + 430_000,
      future.nextRetryAt,
    ]);
  });

  it("rechecks pending state immediately before a queued write so an early 0x40 removes it", async () => {
    const first = createBillRetryState(record(BASE, 1), "COMBINED");
    const second = createBillRetryState(record(BASE + 1, 2), "COMBINED");
    const f = fixture({
      bills: [first, second],
      beforeWrite: (message, count) => {
        if (message.type === MessageType.TRANSACTION_RECORD && count === 1)
          f.states.set(second.transactionKey, {
            ...second,
            status: "confirmed",
            nextRetryAt: undefined,
          });
      },
    });
    await new RecoveryCoordinator(f.dependencies).recover();
    expect(f.writes).toEqual([
      MessageType.TRANSACTION_RECORD,
      MessageType.BILLING_MODEL_VERIFY_REQUEST,
    ]);
  });

  it("does not overwrite a confirmation received while the current socket write is completing", async () => {
    const pending = createBillRetryState(record(BASE, 1), "COMBINED");
    const f = fixture({
      bills: [pending],
      beforeWrite: (message) => {
        if (message.type === MessageType.TRANSACTION_RECORD) {
          f.states.set(
            pending.transactionKey,
            advanceBillRetry(pending, {
              type: "confirmation",
              now: BASE + 400_001,
              result: 1,
            }).state,
          );
        }
      },
    });
    await new RecoveryCoordinator(f.dependencies).recover();
    expect(f.states.get(pending.transactionKey)).toMatchObject({
      status: "confirmed",
      automaticAttempts: 0,
      nextRetryAt: undefined,
    });
  });

  it("orders realtime recovery as AC 0x13, DC 0x13/0x23/0x25, then 0x05 and periodic timers", async () => {
    const guns: ActiveGunRecovery[] = [
      { id: "ac-01", pileType: "AC" },
      { id: "dc-01", pileType: "DC" },
    ];
    const f = fixture({ guns });
    await new RecoveryCoordinator(f.dependencies).recover();
    expect(f.writes).toEqual([0x13, 0x13, 0x23, 0x25, 0x05]);
    expect(f.events.at(-1)).toBe("periodic");
  });

  it("gates every stage on write completion and resumes from the unfinished active message after reconnect", async () => {
    const guns: ActiveGunRecovery[] = [{ id: "dc-01", pileType: "DC" }];
    const f = fixture({ guns, failAtWrite: 2 });
    const coordinator = new RecoveryCoordinator(f.dependencies);
    expect(await coordinator.recover()).toMatchObject({
      completed: false,
      stage: "active-guns",
      error: expect.any(Error),
    });
    expect(f.writes).toEqual([0x13]);
    expect(f.events).not.toContain("periodic");

    f.dependencies.write = async (message) => {
      f.writes.push(message.type);
    };
    expect(await coordinator.recover()).toEqual({ completed: true });
    expect(f.writes).toEqual([0x13, 0x23, 0x25, 0x05]);
  });

  it("does not consume a bill attempt or run later stages when its socket write fails", async () => {
    const pending = createBillRetryState(record(BASE, 1), "COMBINED");
    const f = fixture({
      bills: [pending],
      guns: [{ id: "ac-01", pileType: "AC" }],
      failAtWrite: 1,
    });
    const coordinator = new RecoveryCoordinator(f.dependencies);
    expect(await coordinator.recover()).toMatchObject({
      completed: false,
      stage: "bills",
    });
    expect(f.states.get(pending.transactionKey)?.automaticAttempts).toBe(0);
    expect(f.writes).toEqual([]);
  });

  it("pauses after persistence failure even though the socket write completed", async () => {
    const pending = createBillRetryState(record(BASE, 1), "COMBINED");
    const f = fixture({ bills: [pending] });
    f.dependencies.persistBill = async () => {
      throw new Error("disk full");
    };
    const result = await new RecoveryCoordinator(f.dependencies).recover();
    expect(result).toMatchObject({
      completed: false,
      stage: "bills",
      error: expect.any(Error),
    });
    expect(f.writes).toEqual([0x3b]);
    expect(f.events).not.toContain("periodic");
  });

  it("cancels cleanly without running subsequent stages", async () => {
    const controller = new AbortController();
    const f = fixture({
      guns: [{ id: "dc-01", pileType: "DC" }],
      beforeWrite: (_message, count) => {
        if (count === 1) controller.abort();
      },
    });
    const result = await new RecoveryCoordinator(f.dependencies).recover(
      controller.signal,
    );
    expect(result).toEqual({
      completed: false,
      stage: "active-guns",
      cancelled: true,
    });
    expect(f.writes).toEqual([0x13]);
    expect(f.events).not.toContain("periodic");
  });

  it("does not wait for asynchronous 0x40 before entering realtime recovery", async () => {
    const pending = createBillRetryState(record(BASE, 1), "COMBINED");
    const f = fixture({
      bills: [pending],
      guns: [{ id: "ac-01", pileType: "AC" }],
    });
    await new RecoveryCoordinator(f.dependencies).recover();
    expect(f.writes).toEqual([0x3b, 0x13, 0x05]);
  });
});
