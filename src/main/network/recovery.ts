import {
  advanceBillRetry,
  type BillRetryEffect,
  type BillRetryState,
} from "../../core/domain/bill-retry";
import type { SupportedMessage } from "../../core/domain/gun-machine";
import {
  MessageType,
  type BillingModelVerifyRequest,
  type BmsDemand,
  type BmsInformation,
} from "../../core/protocol/messages";

export type RecoveryMessage =
  | SupportedMessage
  | { readonly type: typeof MessageType.BMS_DEMAND; readonly body: BmsDemand }
  | {
      readonly type: typeof MessageType.BMS_INFORMATION;
      readonly body: BmsInformation;
    }
  | {
      readonly type: typeof MessageType.BILLING_MODEL_VERIFY_REQUEST;
      readonly body: BillingModelVerifyRequest;
    };

export interface ActiveGunRecovery {
  readonly id: string;
  readonly pileType: "AC" | "DC";
}

export interface RecoveryMessageProvider {
  realtime(
    gun: ActiveGunRecovery,
  ): Extract<RecoveryMessage, { type: typeof MessageType.REALTIME_DATA }>;
  dcDemand(
    gun: ActiveGunRecovery,
  ): Extract<RecoveryMessage, { type: typeof MessageType.BMS_DEMAND }>;
  dcInformation(
    gun: ActiveGunRecovery,
  ): Extract<RecoveryMessage, { type: typeof MessageType.BMS_INFORMATION }>;
  rateVerification(): Extract<
    RecoveryMessage,
    { type: typeof MessageType.BILLING_MODEL_VERIFY_REQUEST }
  >;
}

export interface RecoveryDependencies {
  now(): number;
  listPendingBills(): readonly BillRetryState[];
  readBill(transactionKey: string): BillRetryState | undefined;
  persistBill(
    state: BillRetryState,
    expected: BillRetryState,
  ): Promise<boolean>;
  restoreBillTimer(
    effect: Extract<BillRetryEffect, { type: "schedule" }>,
  ): void | Promise<void>;
  listActiveGuns(): readonly ActiveGunRecovery[];
  readonly messages: RecoveryMessageProvider;
  write(message: RecoveryMessage, signal?: AbortSignal): Promise<void>;
  resumePeriodicTimers(): void | Promise<void>;
}

export type RecoveryStage =
  "bills" | "active-guns" | "rate-verification" | "periodic-timers";

export type RecoveryResult =
  | { readonly completed: true }
  | {
      readonly completed: false;
      readonly stage: RecoveryStage;
      readonly cancelled?: true;
      readonly error?: unknown;
    };

type Checkpoint =
  | { stage: "bills" }
  | { stage: "active-guns" }
  | { stage: "rate-verification" }
  | { stage: "periodic-timers" }
  | { stage: "complete" };

type PendingAutomaticBill = BillRetryState & {
  readonly status: "pending";
  readonly nextRetryAt: number;
};

interface PendingBillCommit {
  readonly transactionKey: string;
  readonly kind: "write-success" | "write-failure";
  readonly occurredAt: number;
  readonly failureReason?: string;
  expected: BillRetryState;
  state: BillRetryState;
  timer?: Extract<BillRetryEffect, { type: "schedule" }>;
  phase: "persist" | "timer";
}

function isPendingAutomaticBill(
  state: BillRetryState | undefined,
): state is PendingAutomaticBill {
  return state?.status === "pending" && state.nextRetryAt !== undefined;
}

function cancelled(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

const MAX_BILL_CAS_CONFLICTS_PER_RECOVERY = 8;
const BILL_CAS_CONFLICT = Symbol("bill-cas-conflict");

function cancellation(stage: RecoveryStage): RecoveryResult {
  return { completed: false, stage, cancelled: true };
}

export class RecoveryCoordinator {
  private checkpoint: Checkpoint = { stage: "bills" };
  private recoveryFlight: Promise<RecoveryResult> | undefined;
  private billQueue: string[] | undefined;
  private billIndex = 0;
  private pendingBillCommit: PendingBillCommit | undefined;
  private activeGunQueue: string[] | undefined;
  private activeGunIndex = 0;
  private readonly activeCompletedMessages = new Map<string, Set<number>>();

  constructor(private readonly dependencies: RecoveryDependencies) {}

  recover(signal?: AbortSignal): Promise<RecoveryResult> {
    if (this.recoveryFlight) return this.recoveryFlight;
    const flight = this.recoverOnce(signal);
    this.recoveryFlight = flight;
    const clear = (): void => {
      if (this.recoveryFlight === flight) this.recoveryFlight = undefined;
    };
    void flight.then(clear, clear);
    return flight;
  }

  private async recoverOnce(signal?: AbortSignal): Promise<RecoveryResult> {
    if (this.checkpoint.stage === "complete") return { completed: true };

    if (this.checkpoint.stage === "bills") {
      const billsResult = await this.recoverBills(signal);
      if (billsResult) return billsResult;
      this.checkpoint = { stage: "active-guns" };
    }

    if (this.checkpoint.stage === "active-guns") {
      const activeResult = await this.recoverActiveGuns(signal);
      if (activeResult) return activeResult;
      this.checkpoint = { stage: "rate-verification" };
    }

    if (this.checkpoint.stage === "rate-verification") {
      if (cancelled(signal))
        return {
          completed: false,
          stage: "rate-verification",
          cancelled: true,
        };
      try {
        await this.dependencies.write(
          this.dependencies.messages.rateVerification(),
          signal,
        );
      } catch (error) {
        if (cancelled(signal)) return cancellation("rate-verification");
        return { completed: false, stage: "rate-verification", error };
      }
      this.checkpoint = { stage: "periodic-timers" };
    }

    if (this.checkpoint.stage === "periodic-timers") {
      if (cancelled(signal))
        return { completed: false, stage: "periodic-timers", cancelled: true };
      try {
        await this.dependencies.resumePeriodicTimers();
      } catch (error) {
        if (cancelled(signal)) return cancellation("periodic-timers");
        return { completed: false, stage: "periodic-timers", error };
      }
      this.checkpoint = { stage: "complete" };
    }

    return { completed: true };
  }

  private async recoverBills(
    signal: AbortSignal | undefined,
  ): Promise<RecoveryResult | undefined> {
    let casConflicts = 0;
    this.billQueue ??= [...this.dependencies.listPendingBills()]
      .sort(
        (left, right) =>
          left.bill.createdAt - right.bill.createdAt ||
          left.transactionKey.localeCompare(right.transactionKey),
      )
      .map((state) => state.transactionKey);

    while (this.billIndex < this.billQueue.length) {
      if (cancelled(signal))
        return { completed: false, stage: "bills", cancelled: true };

      if (this.pendingBillCommit) {
        const commitResult = await this.finishPendingBillCommit(signal);
        if (commitResult === BILL_CAS_CONFLICT) {
          casConflicts += 1;
          if (cancelled(signal)) return cancellation("bills");
          if (casConflicts >= MAX_BILL_CAS_CONFLICTS_PER_RECOVERY)
            return {
              completed: false,
              stage: "bills",
              error: new Error(
                `Bill CAS conflict limit reached (${MAX_BILL_CAS_CONFLICTS_PER_RECOVERY})`,
              ),
            };
          continue;
        }
        if (commitResult) return commitResult;
        continue;
      }

      const transactionKey = this.billQueue[this.billIndex];
      const current = this.dependencies.readBill(transactionKey);
      if (!isPendingAutomaticBill(current)) {
        this.billIndex += 1;
        continue;
      }
      const now = this.dependencies.now();
      if (now < current.nextRetryAt) {
        const restored = advanceBillRetry(current, { type: "restore", now });
        const timer = restored.effects.find(
          (effect): effect is Extract<BillRetryEffect, { type: "schedule" }> =>
            effect.type === "schedule",
        );
        if (timer) {
          try {
            await this.dependencies.restoreBillTimer(timer);
          } catch (error) {
            if (cancelled(signal)) return cancellation("bills");
            return { completed: false, stage: "bills", error };
          }
        }
        this.billIndex += 1;
        continue;
      }

      // Confirmation may arrive while an earlier queued write is completing.
      const immediatelyBeforeWrite = this.dependencies.readBill(transactionKey);
      if (
        !isPendingAutomaticBill(immediatelyBeforeWrite) ||
        this.dependencies.now() < immediatelyBeforeWrite.nextRetryAt
      )
        continue;
      const due = advanceBillRetry(immediatelyBeforeWrite, {
        type: "automaticSendDue",
        now: this.dependencies.now(),
      });
      const send = due.effects.find(
        (effect): effect is Extract<BillRetryEffect, { type: "send" }> =>
          effect.type === "send",
      );
      if (!send) {
        this.billIndex += 1;
        continue;
      }
      try {
        await this.dependencies.write(send.message, signal);
      } catch (error) {
        if (cancelled(signal)) return cancellation("bills");
        const occurredAt = this.dependencies.now();
        const failureReason =
          error instanceof Error ? error.message : String(error);
        const failed = advanceBillRetry(immediatelyBeforeWrite, {
          type: "writeFailed",
          now: occurredAt,
          mode: "automatic",
          reason: failureReason,
        });
        this.pendingBillCommit = {
          transactionKey,
          kind: "write-failure",
          occurredAt,
          failureReason,
          expected: immediatelyBeforeWrite,
          state: failed.state,
          phase: "persist",
        };
        // The socket error remains primary; an unfinished audit commit is retried first on reconnect.
        await this.finishPendingBillCommit(signal).catch(() => undefined);
        return { completed: false, stage: "bills", error };
      }
      const afterWrite = this.dependencies.readBill(transactionKey);
      if (!afterWrite) {
        this.billIndex += 1;
        continue;
      }
      const occurredAt = this.dependencies.now();
      const written = advanceBillRetry(afterWrite, {
        type: "writeSucceeded",
        now: occurredAt,
        mode: "automatic",
      });
      this.pendingBillCommit = {
        transactionKey,
        kind: "write-success",
        occurredAt,
        expected: afterWrite,
        state: written.state,
        timer: written.effects.find(
          (effect): effect is Extract<BillRetryEffect, { type: "schedule" }> =>
            effect.type === "schedule",
        ),
        phase: "persist",
      };
    }
    return undefined;
  }

  private async finishPendingBillCommit(
    signal: AbortSignal | undefined,
  ): Promise<RecoveryResult | typeof BILL_CAS_CONFLICT | undefined> {
    const commit = this.pendingBillCommit;
    if (!commit) return undefined;
    if (cancelled(signal))
      return { completed: false, stage: "bills", cancelled: true };

    if (commit.phase === "persist") {
      try {
        const persisted = await this.dependencies.persistBill(
          commit.state,
          commit.expected,
        );
        if (!persisted) {
          const latest = this.dependencies.readBill(commit.transactionKey);
          if (latest) {
            const rebased =
              commit.kind === "write-success"
                ? advanceBillRetry(latest, {
                    type: "writeSucceeded",
                    now: commit.occurredAt,
                    mode: "automatic",
                  })
                : advanceBillRetry(latest, {
                    type: "writeFailed",
                    now: commit.occurredAt,
                    mode: "automatic",
                    reason: commit.failureReason ?? "unknown write failure",
                  });
            commit.expected = latest;
            commit.state = rebased.state;
            commit.timer =
              commit.kind === "write-success"
                ? rebased.effects.find(
                    (
                      effect,
                    ): effect is Extract<
                      BillRetryEffect,
                      { type: "schedule" }
                    > => effect.type === "schedule",
                  )
                : undefined;
            return BILL_CAS_CONFLICT;
          }
          this.pendingBillCommit = undefined;
          this.billIndex += 1;
          return undefined;
        }
        if (commit.kind === "write-failure") {
          const terminal = commit.state.status !== "pending";
          this.pendingBillCommit = undefined;
          if (terminal) this.billIndex += 1;
          return undefined;
        }
        commit.phase = "timer";
      } catch (error) {
        if (cancelled(signal)) return cancellation("bills");
        return { completed: false, stage: "bills", error };
      }
    }

    if (cancelled(signal))
      return { completed: false, stage: "bills", cancelled: true };
    const current = this.dependencies.readBill(commit.transactionKey);
    if (commit.timer && isPendingAutomaticBill(current)) {
      try {
        await this.dependencies.restoreBillTimer(commit.timer);
      } catch (error) {
        if (cancelled(signal)) return cancellation("bills");
        return { completed: false, stage: "bills", error };
      }
    }
    this.pendingBillCommit = undefined;
    this.billIndex += 1;
    return undefined;
  }

  private async recoverActiveGuns(
    signal: AbortSignal | undefined,
  ): Promise<RecoveryResult | undefined> {
    if (this.checkpoint.stage !== "active-guns") return undefined;
    this.activeGunQueue ??= [
      ...new Set(this.dependencies.listActiveGuns().map((gun) => gun.id)),
    ];
    while (this.activeGunIndex < this.activeGunQueue.length) {
      if (cancelled(signal)) return cancellation("active-guns");
      const gunId = this.activeGunQueue[this.activeGunIndex];
      const gun = this.dependencies
        .listActiveGuns()
        .find((candidate) => candidate.id === gunId);
      if (!gun) {
        this.activeGunIndex += 1;
        continue;
      }
      const desiredTypes: readonly number[] =
        gun.pileType === "DC"
          ? [
              MessageType.REALTIME_DATA,
              MessageType.BMS_DEMAND,
              MessageType.BMS_INFORMATION,
            ]
          : [MessageType.REALTIME_DATA];
      const completed = this.activeCompletedMessages.get(gunId) ?? new Set();
      this.activeCompletedMessages.set(gunId, completed);
      const nextType = desiredTypes.find((type) => !completed.has(type));
      if (nextType === undefined) {
        this.activeGunIndex += 1;
        continue;
      }
      const message: RecoveryMessage =
        nextType === MessageType.REALTIME_DATA
          ? this.dependencies.messages.realtime(gun)
          : nextType === MessageType.BMS_DEMAND
            ? this.dependencies.messages.dcDemand(gun)
            : this.dependencies.messages.dcInformation(gun);
      try {
        await this.dependencies.write(message, signal);
      } catch (error) {
        if (cancelled(signal)) return cancellation("active-guns");
        return { completed: false, stage: "active-guns", error };
      }
      completed.add(nextType);
    }
    return undefined;
  }
}
