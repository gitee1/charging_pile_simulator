import { Buffer } from "node:buffer";

import { describe, expect, expectTypeOf, it } from "vitest";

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
  type RecoveryMessageProvider,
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
    persistBill: async (state, expected) => {
      if (states.get(state.transactionKey) !== expected) return false;
      states.set(state.transactionKey, state);
      events.push(`persist:${state.transactionKey}`);
      return true;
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
  it("narrows rate verification to message 0x05 at compile time", () => {
    expectTypeOf<
      RecoveryMessageProvider["rateVerification"]
    >().returns.toMatchTypeOf<
      Extract<
        RecoveryMessage,
        { type: typeof MessageType.BILLING_MODEL_VERIFY_REQUEST }
      >
    >();
  });

  it("runs one physical recovery flight for concurrent callers", async () => {
    const pending = createBillRetryState(record(BASE, 1), "COMBINED");
    const f = fixture({
      bills: [pending],
      guns: [{ id: "dc-01", pileType: "DC" }],
    });
    let enterWrite!: () => void;
    let releaseWrite!: () => void;
    const entered = new Promise<void>((resolve) => (enterWrite = resolve));
    const gate = new Promise<void>((resolve) => (releaseWrite = resolve));
    let firstWrite = true;
    f.dependencies.write = async (message) => {
      if (firstWrite) {
        firstWrite = false;
        enterWrite();
        await gate;
      }
      f.writes.push(message.type);
    };
    const coordinator = new RecoveryCoordinator(f.dependencies);
    const first = coordinator.recover();
    await entered;
    const second = coordinator.recover();
    const sameFlight = second === first;
    releaseWrite();
    expect(await Promise.all([first, second])).toEqual([
      { completed: true },
      { completed: true },
    ]);
    expect(sameFlight).toBe(true);
    expect(f.writes).toEqual([0x3b, 0x13, 0x23, 0x25, 0x05]);
    expect(f.events.filter((entry) => entry === "periodic")).toHaveLength(1);
  });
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
              result: 0,
            }).state,
          );
        }
      },
    });
    await new RecoveryCoordinator(f.dependencies).recover();
    expect(f.states.get(pending.transactionKey)).toMatchObject({
      status: "confirmed",
      automaticAttempts: 1,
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

  it("keeps frozen gun identities when the live list is reordered", async () => {
    const guns: ActiveGunRecovery[] = [
      { id: "a", pileType: "AC" },
      { id: "b", pileType: "AC" },
      { id: "c", pileType: "AC" },
    ];
    const attempts: string[] = [];
    const f = fixture({ guns, failAtWrite: 2 });
    f.dependencies.messages.realtime = (gun) =>
      ({
        ...typedMessage(MessageType.REALTIME_DATA),
        body: { recoveryGunId: gun.id },
      }) as unknown as ReturnType<
        RecoveryDependencies["messages"]["realtime"]
      >;
    const originalWrite = f.dependencies.write;
    f.dependencies.write = async (message, signal) => {
      if (message.type === MessageType.REALTIME_DATA)
        attempts.push(
          (message.body as unknown as { recoveryGunId: string }).recoveryGunId,
        );
      await originalWrite(message, signal);
    };
    const coordinator = new RecoveryCoordinator(f.dependencies);
    expect(await coordinator.recover()).toMatchObject({
      completed: false,
      stage: "active-guns",
    });
    guns.splice(0, guns.length, guns[2], guns[1], guns[0]);
    f.dependencies.write = async (message) => {
      if (message.type === MessageType.REALTIME_DATA)
        attempts.push(
          (message.body as unknown as { recoveryGunId: string }).recoveryGunId,
        );
    };
    expect(await coordinator.recover()).toEqual({ completed: true });
    expect(attempts).toEqual(["a", "b", "b", "c"]);
  });

  it("skips a removed gun without skipping the next frozen identity", async () => {
    const guns: ActiveGunRecovery[] = [
      { id: "a", pileType: "AC" },
      { id: "b", pileType: "AC" },
      { id: "c", pileType: "AC" },
    ];
    const attempts: string[] = [];
    const f = fixture({ guns, failAtWrite: 2 });
    f.dependencies.messages.realtime = (gun) =>
      ({
        ...typedMessage(MessageType.REALTIME_DATA),
        body: { recoveryGunId: gun.id },
      }) as unknown as ReturnType<
        RecoveryDependencies["messages"]["realtime"]
      >;
    const originalWrite = f.dependencies.write;
    f.dependencies.write = async (message, signal) => {
      if (message.type === MessageType.REALTIME_DATA)
        attempts.push(
          (message.body as unknown as { recoveryGunId: string }).recoveryGunId,
        );
      await originalWrite(message, signal);
    };
    const coordinator = new RecoveryCoordinator(f.dependencies);
    await coordinator.recover();
    guns.splice(0, guns.length, guns[2], guns[0]);
    f.dependencies.write = async (message) => {
      if (message.type === MessageType.REALTIME_DATA)
        attempts.push(
          (message.body as unknown as { recoveryGunId: string }).recoveryGunId,
        );
    };
    expect(await coordinator.recover()).toEqual({ completed: true });
    expect(attempts).toEqual(["a", "b", "c"]);
  });

  it("drops unfinished DC-only messages when the same gun becomes AC", async () => {
    const guns: ActiveGunRecovery[] = [{ id: "gun", pileType: "DC" }];
    const f = fixture({ guns, failAtWrite: 2 });
    const coordinator = new RecoveryCoordinator(f.dependencies);
    await coordinator.recover();
    guns[0] = { id: "gun", pileType: "AC" };
    f.dependencies.write = async (message) => {
      f.writes.push(message.type);
    };
    expect(await coordinator.recover()).toEqual({ completed: true });
    expect(f.writes).toEqual([0x13, 0x05]);
  });

  it("adds current DC messages when an unfinished AC gun becomes DC", async () => {
    const guns: ActiveGunRecovery[] = [{ id: "gun", pileType: "AC" }];
    const f = fixture({ guns, failAtWrite: 1 });
    const coordinator = new RecoveryCoordinator(f.dependencies);
    await coordinator.recover();
    guns[0] = { id: "gun", pileType: "DC" };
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

    f.dependencies.persistBill = async (state, expected) => {
      if (f.states.get(state.transactionKey) !== expected) return false;
      f.states.set(state.transactionKey, state);
      return true;
    };
    expect(await new RecoveryCoordinator(f.dependencies).recover()).toEqual({
      completed: true,
    });
    expect(f.writes.filter((type) => type === 0x3b)).toHaveLength(2);
  });

  it("does not resend after a successful write when persistence is retried by the same coordinator", async () => {
    const pending = createBillRetryState(record(BASE, 1), "COMBINED");
    const f = fixture({ bills: [pending] });
    let persistCalls = 0;
    f.dependencies.persistBill = async (state, expected) => {
      persistCalls += 1;
      if (persistCalls === 1) throw new Error("disk full");
      if (f.states.get(state.transactionKey) !== expected) return false;
      f.states.set(state.transactionKey, state);
      return true;
    };
    const coordinator = new RecoveryCoordinator(f.dependencies);
    expect(await coordinator.recover()).toMatchObject({
      completed: false,
      stage: "bills",
    });
    expect(await coordinator.recover()).toEqual({ completed: true });
    expect(f.writes.filter((type) => type === 0x3b)).toHaveLength(1);
    expect(f.states.get(pending.transactionKey)?.automaticAttempts).toBe(1);
  });

  it("uses compare-and-set persistence so a success arriving during persist wins", async () => {
    const pending = createBillRetryState(record(BASE, 1), "COMBINED");
    const f = fixture({ bills: [pending] });
    let enterPersist!: () => void;
    let releasePersist!: () => void;
    const entered = new Promise<void>((resolve) => (enterPersist = resolve));
    const gate = new Promise<void>((resolve) => (releasePersist = resolve));
    f.dependencies.persistBill = async (state, expected) => {
      enterPersist();
      await gate;
      if (f.states.get(state.transactionKey) !== expected) return false;
      f.states.set(state.transactionKey, state);
      return true;
    };
    const recovery = new RecoveryCoordinator(f.dependencies).recover();
    await entered;
    f.states.set(
      pending.transactionKey,
      advanceBillRetry(pending, {
        type: "confirmation",
        now: BASE + 400_001,
        result: 0,
      }).state,
    );
    releasePersist();
    expect(await recovery).toEqual({ completed: true });
    expect(f.states.get(pending.transactionKey)).toMatchObject({
      status: "confirmed",
      automaticAttempts: 1,
    });
    expect(f.writes.filter((type) => type === 0x3b)).toHaveLength(1);
  });

  it("rebases a completed write onto a concurrent pending update without resending", async () => {
    const pending = createBillRetryState(record(BASE, 1), "COMBINED");
    const f = fixture({ bills: [pending] });
    let enterPersist!: () => void;
    let releasePersist!: () => void;
    const entered = new Promise<void>((resolve) => (enterPersist = resolve));
    const gate = new Promise<void>((resolve) => (releasePersist = resolve));
    let persistCalls = 0;
    f.dependencies.persistBill = async (state, expected) => {
      persistCalls += 1;
      if (persistCalls === 1) {
        enterPersist();
        await gate;
      }
      if (f.states.get(state.transactionKey) !== expected) return false;
      f.states.set(state.transactionKey, state);
      return true;
    };
    const recovery = new RecoveryCoordinator(f.dependencies).recover();
    await entered;
    f.states.set(pending.transactionKey, {
      ...pending,
      events: [...pending.events, { kind: "concurrent-audit", at: BASE + 1 }],
    });
    releasePersist();
    expect(await recovery).toEqual({ completed: true });
    expect(f.states.get(pending.transactionKey)).toMatchObject({
      status: "pending",
      automaticAttempts: 1,
    });
    expect(f.states.get(pending.transactionKey)?.events).toEqual(
      expect.arrayContaining([{ kind: "concurrent-audit", at: BASE + 1 }]),
    );
    expect(f.writes.filter((type) => type === 0x3b)).toHaveLength(1);
    expect(persistCalls).toBe(2);
  });

  it("stops a persistent CAS conflict after a bounded number of attempts", async () => {
    const pending = createBillRetryState(record(BASE, 1), "COMBINED");
    const f = fixture({ bills: [pending] });
    let persistCalls = 0;
    f.dependencies.persistBill = async () => {
      persistCalls += 1;
      if (persistCalls > 20) throw new Error("test escape from busy loop");
      f.states.set(pending.transactionKey, {
        ...pending,
        events: [
          ...pending.events,
          { kind: `conflict-${persistCalls}`, at: BASE + persistCalls },
        ],
      });
      return false;
    };
    const result = await new RecoveryCoordinator(f.dependencies).recover();
    expect(result).toMatchObject({
      completed: false,
      stage: "bills",
      error: expect.objectContaining({
        message: expect.stringMatching(/CAS conflict limit/i),
      }),
    });
    expect(persistCalls).toBeLessThanOrEqual(20);
    expect(f.writes.filter((type) => type === 0x3b)).toHaveLength(1);
  });

  it("observes abort between bill CAS conflicts without another persistence attempt", async () => {
    const pending = createBillRetryState(record(BASE, 1), "COMBINED");
    const controller = new AbortController();
    const f = fixture({ bills: [pending] });
    let persistCalls = 0;
    f.dependencies.persistBill = async () => {
      persistCalls += 1;
      controller.abort();
      return false;
    };
    expect(
      await new RecoveryCoordinator(f.dependencies).recover(controller.signal),
    ).toEqual({ completed: false, stage: "bills", cancelled: true });
    expect(persistCalls).toBe(1);
  });

  it("rebases an earlier automatic write without moving back a later manual send time", async () => {
    const pending = createBillRetryState(record(BASE, 1), "COMBINED");
    const f = fixture({ bills: [pending] });
    let firstPersist = true;
    f.dependencies.persistBill = async (state, expected) => {
      if (firstPersist) {
        firstPersist = false;
        const manualRequested = advanceBillRetry(pending, {
          type: "manualResend",
          now: BASE + 500_000,
        }).state;
        f.states.set(
          pending.transactionKey,
          advanceBillRetry(manualRequested, {
            type: "writeSucceeded",
            now: BASE + 500_000,
            mode: "manual",
          }).state,
        );
        return false;
      }
      if (f.states.get(state.transactionKey) !== expected) return false;
      f.states.set(state.transactionKey, state);
      return true;
    };
    await new RecoveryCoordinator(f.dependencies).recover();
    expect(f.states.get(pending.transactionKey)).toMatchObject({
      automaticAttempts: 1,
      manualAttempts: 1,
      lastAutomaticSentAt: BASE + 400_000,
      lastSentAt: BASE + 500_000,
      nextRetryAt: BASE + 430_000,
    });
    expect(f.writes.filter((type) => type === 0x3b)).toHaveLength(1);
  });

  it("counts two concurrent automatic writes once each and keeps the later schedule", async () => {
    const pending = createBillRetryState(record(BASE, 1), "COMBINED");
    const f = fixture({ bills: [pending] });
    let firstPersist = true;
    f.dependencies.persistBill = async (state, expected) => {
      if (firstPersist) {
        firstPersist = false;
        f.states.set(
          pending.transactionKey,
          advanceBillRetry(pending, {
            type: "writeSucceeded",
            now: BASE + 500_000,
            mode: "automatic",
          }).state,
        );
        return false;
      }
      if (f.states.get(state.transactionKey) !== expected) return false;
      f.states.set(state.transactionKey, state);
      return true;
    };
    await new RecoveryCoordinator(f.dependencies).recover();
    expect(f.states.get(pending.transactionKey)).toMatchObject({
      automaticAttempts: 2,
      firstSentAt: BASE + 400_000,
      lastAutomaticSentAt: BASE + 500_000,
      lastSentAt: BASE + 500_000,
      nextRetryAt: BASE + 530_000,
    });
    expect(f.writes.filter((type) => type === 0x3b)).toHaveLength(1);
  });

  it("persists a failed-write audit before retrying after persistence throws", async () => {
    const pending = createBillRetryState(record(BASE, 1), "COMBINED");
    const f = fixture({ bills: [pending], failAtWrite: 1 });
    let persistCalls = 0;
    f.dependencies.persistBill = async (state, expected) => {
      persistCalls += 1;
      if (persistCalls === 1) throw new Error("disk full");
      if (f.states.get(state.transactionKey) !== expected) return false;
      f.states.set(state.transactionKey, state);
      f.events.push(`persist:${state.transactionKey}`);
      return true;
    };
    const coordinator = new RecoveryCoordinator(f.dependencies);
    expect(await coordinator.recover()).toMatchObject({
      completed: false,
      stage: "bills",
    });
    f.dependencies.write = async (message) => {
      f.writes.push(message.type);
    };
    expect(await coordinator.recover()).toEqual({ completed: true });
    const final = f.states.get(pending.transactionKey);
    expect(final).toMatchObject({
      automaticAttempts: 1,
      lastWriteFailureAt: undefined,
    });
    expect(final?.events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "bill-write-failed" }),
      ]),
    );
    expect(persistCalls).toBe(3);
  });

  it("merges a failed-write audit onto a conflicting pending state before retry", async () => {
    const pending = createBillRetryState(record(BASE, 1), "COMBINED");
    const f = fixture({ bills: [pending], failAtWrite: 1 });
    let persistCalls = 0;
    f.dependencies.persistBill = async (state, expected) => {
      persistCalls += 1;
      if (persistCalls === 1) {
        f.states.set(pending.transactionKey, {
          ...pending,
          events: [
            ...pending.events,
            { kind: "concurrent-audit", at: BASE + 1 },
          ],
        });
        return false;
      }
      if (f.states.get(state.transactionKey) !== expected) return false;
      f.states.set(state.transactionKey, state);
      return true;
    };
    const coordinator = new RecoveryCoordinator(f.dependencies);
    expect(await coordinator.recover()).toMatchObject({
      completed: false,
      stage: "bills",
    });
    f.dependencies.write = async () => undefined;
    expect(await coordinator.recover()).toEqual({ completed: true });
    expect(f.states.get(pending.transactionKey)?.events).toEqual(
      expect.arrayContaining([
        { kind: "concurrent-audit", at: BASE + 1 },
        expect.objectContaining({ kind: "bill-write-failed" }),
      ]),
    );
    expect(persistCalls).toBe(3);
  });

  it("merges a failed-write audit into a terminal confirmation without resending", async () => {
    const pending = createBillRetryState(record(BASE, 1), "COMBINED");
    const f = fixture({ bills: [pending], failAtWrite: 1 });
    let persistCalls = 0;
    f.dependencies.persistBill = async (state, expected) => {
      persistCalls += 1;
      if (persistCalls === 1) {
        f.states.set(
          pending.transactionKey,
          advanceBillRetry(pending, {
            type: "confirmation",
            now: BASE + 400_001,
            result: 0,
          }).state,
        );
        return false;
      }
      if (f.states.get(state.transactionKey) !== expected) return false;
      f.states.set(state.transactionKey, state);
      return true;
    };
    const coordinator = new RecoveryCoordinator(f.dependencies);
    expect(await coordinator.recover()).toMatchObject({
      completed: false,
      stage: "bills",
    });
    expect(await coordinator.recover()).toEqual({ completed: true });
    expect(f.states.get(pending.transactionKey)).toMatchObject({
      status: "confirmed",
      confirmation: { result: 0 },
    });
    expect(f.states.get(pending.transactionKey)?.events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "bill-write-failed" }),
      ]),
    );
    expect(f.writes.filter((type) => type === 0x3b)).toHaveLength(0);
    expect(persistCalls).toBe(2);
  });

  it("checkpoints each bill so a later write failure does not replay an earlier bill", async () => {
    const first = createBillRetryState(record(BASE, 1), "COMBINED");
    const second = createBillRetryState(record(BASE + 1, 2), "COMBINED");
    const f = fixture({ bills: [second, first], failAtWrite: 2 });
    const coordinator = new RecoveryCoordinator(f.dependencies);
    expect(await coordinator.recover()).toMatchObject({
      completed: false,
      stage: "bills",
    });
    f.dependencies.write = async (message) => {
      f.writes.push(message.type);
      if (message.type === MessageType.TRANSACTION_RECORD)
        f.writtenTransactions.push(message.body.transactionId.toString("hex"));
    };
    expect(await coordinator.recover()).toEqual({ completed: true });
    expect(f.writtenTransactions).toEqual([
      first.transactionKey,
      second.transactionKey,
    ]);
  });

  it("resumes a failed timer checkpoint without resending or repersisting its bill", async () => {
    const pending = createBillRetryState(record(BASE, 1), "COMBINED");
    const f = fixture({ bills: [pending] });
    let timerCalls = 0;
    f.dependencies.restoreBillTimer = () => {
      timerCalls += 1;
      if (timerCalls === 1) throw new Error("timer restore failed");
    };
    const coordinator = new RecoveryCoordinator(f.dependencies);
    expect(await coordinator.recover()).toMatchObject({
      completed: false,
      stage: "bills",
    });
    expect(await coordinator.recover()).toEqual({ completed: true });
    expect(f.writes.filter((type) => type === 0x3b)).toHaveLength(1);
    expect(
      f.events.filter((entry) => entry.startsWith("persist:")),
    ).toHaveLength(1);
    expect(timerCalls).toBe(2);
  });

  it("keeps completed bill checkpoints across abort and resumes at the next bill", async () => {
    const first = createBillRetryState(record(BASE, 1), "COMBINED");
    const second = createBillRetryState(record(BASE + 1, 2), "COMBINED");
    const controller = new AbortController();
    const f = fixture({ bills: [first, second] });
    const originalPersist = f.dependencies.persistBill;
    f.dependencies.persistBill = async (state, expected) => {
      const result = await originalPersist(state, expected);
      if (state.transactionKey === first.transactionKey) controller.abort();
      return result;
    };
    const coordinator = new RecoveryCoordinator(f.dependencies);
    expect(await coordinator.recover(controller.signal)).toEqual({
      completed: false,
      stage: "bills",
      cancelled: true,
    });
    expect(f.writtenTransactions).toEqual([first.transactionKey]);
    expect(await coordinator.recover()).toEqual({ completed: true });
    expect(f.writtenTransactions).toEqual([
      first.transactionKey,
      second.transactionKey,
    ]);
  });

  it("does not repeat rate verification after periodic timer failure or abort", async () => {
    const f = fixture();
    let periodicCalls = 0;
    f.dependencies.resumePeriodicTimers = () => {
      periodicCalls += 1;
      if (periodicCalls === 1) throw new Error("periodic restore failed");
    };
    const coordinator = new RecoveryCoordinator(f.dependencies);
    expect(await coordinator.recover()).toMatchObject({
      completed: false,
      stage: "periodic-timers",
    });
    expect(await coordinator.recover()).toEqual({ completed: true });
    expect(f.writes.filter((type) => type === 0x05)).toHaveLength(1);
    expect(periodicCalls).toBe(2);
  });

  it("retries a failed rate verification write and then advances once", async () => {
    const f = fixture({ failAtWrite: 1 });
    const coordinator = new RecoveryCoordinator(f.dependencies);
    expect(await coordinator.recover()).toMatchObject({
      completed: false,
      stage: "rate-verification",
    });
    expect(await coordinator.recover()).toEqual({ completed: true });
    expect(f.writes).toEqual([MessageType.BILLING_MODEL_VERIFY_REQUEST]);
    expect(f.events.filter((entry) => entry === "periodic")).toHaveLength(1);
  });

  it("does not resend rate verification when abort is observed after its write", async () => {
    const controller = new AbortController();
    const f = fixture({
      beforeWrite: (message) => {
        if (message.type === MessageType.BILLING_MODEL_VERIFY_REQUEST)
          controller.abort();
      },
    });
    const coordinator = new RecoveryCoordinator(f.dependencies);
    expect(await coordinator.recover(controller.signal)).toEqual({
      completed: false,
      stage: "periodic-timers",
      cancelled: true,
    });
    expect(await coordinator.recover()).toEqual({ completed: true });
    expect(f.writes).toEqual([MessageType.BILLING_MODEL_VERIFY_REQUEST]);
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

  it("treats an aborted bill write rejection as cancellation without a failure audit", async () => {
    const pending = createBillRetryState(record(BASE, 1), "COMBINED");
    const controller = new AbortController();
    const f = fixture({ bills: [pending] });
    f.dependencies.write = async () => {
      controller.abort();
      throw new DOMException("aborted", "AbortError");
    };
    expect(
      await new RecoveryCoordinator(f.dependencies).recover(controller.signal),
    ).toEqual({ completed: false, stage: "bills", cancelled: true });
    expect(f.states.get(pending.transactionKey)?.events).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "bill-write-failed" }),
      ]),
    );
  });

  it("treats an aborted future bill timer rejection as cancellation", async () => {
    const future = createBillRetryState(record(BASE + 500_000, 1), "COMBINED");
    const controller = new AbortController();
    const f = fixture({ bills: [future] });
    f.dependencies.restoreBillTimer = () => {
      controller.abort();
      throw new DOMException("aborted", "AbortError");
    };
    expect(
      await new RecoveryCoordinator(f.dependencies).recover(controller.signal),
    ).toEqual({ completed: false, stage: "bills", cancelled: true });
  });

  it("treats an aborted active-gun write rejection as cancellation", async () => {
    const controller = new AbortController();
    const f = fixture({ guns: [{ id: "ac", pileType: "AC" }] });
    f.dependencies.write = async () => {
      controller.abort();
      throw new DOMException("aborted", "AbortError");
    };
    expect(
      await new RecoveryCoordinator(f.dependencies).recover(controller.signal),
    ).toEqual({ completed: false, stage: "active-guns", cancelled: true });
  });

  it("treats an aborted rate verification rejection as cancellation", async () => {
    const controller = new AbortController();
    const f = fixture();
    f.dependencies.write = async () => {
      controller.abort();
      throw new DOMException("aborted", "AbortError");
    };
    expect(
      await new RecoveryCoordinator(f.dependencies).recover(controller.signal),
    ).toEqual({
      completed: false,
      stage: "rate-verification",
      cancelled: true,
    });
  });

  it("treats an aborted periodic restore rejection as cancellation", async () => {
    const controller = new AbortController();
    const f = fixture();
    f.dependencies.resumePeriodicTimers = () => {
      controller.abort();
      throw new DOMException("aborted", "AbortError");
    };
    expect(
      await new RecoveryCoordinator(f.dependencies).recover(controller.signal),
    ).toEqual({
      completed: false,
      stage: "periodic-timers",
      cancelled: true,
    });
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
