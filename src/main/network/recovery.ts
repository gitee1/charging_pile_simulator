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
  rateVerification(): RecoveryMessage;
}

export interface RecoveryDependencies {
  now(): number;
  listPendingBills(): readonly BillRetryState[];
  readBill(transactionKey: string): BillRetryState | undefined;
  persistBill(state: BillRetryState): Promise<void>;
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
  | { stage: "active-guns"; gunIndex: number; messageIndex: number }
  | { stage: "rate-verification" }
  | { stage: "periodic-timers" }
  | { stage: "complete" };

type PendingAutomaticBill = BillRetryState & {
  readonly status: "pending";
  readonly nextRetryAt: number;
};

function isPendingAutomaticBill(
  state: BillRetryState | undefined,
): state is PendingAutomaticBill {
  return state?.status === "pending" && state.nextRetryAt !== undefined;
}

function cancelled(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

export class RecoveryCoordinator {
  private checkpoint: Checkpoint = { stage: "bills" };

  constructor(private readonly dependencies: RecoveryDependencies) {}

  async recover(signal?: AbortSignal): Promise<RecoveryResult> {
    if (this.checkpoint.stage === "complete") return { completed: true };

    if (this.checkpoint.stage === "bills") {
      const billsResult = await this.recoverBills(signal);
      if (billsResult) return billsResult;
      this.checkpoint = { stage: "active-guns", gunIndex: 0, messageIndex: 0 };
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
        return { completed: false, stage: "periodic-timers", error };
      }
      this.checkpoint = { stage: "complete" };
    }

    return { completed: true };
  }

  private async recoverBills(
    signal: AbortSignal | undefined,
  ): Promise<RecoveryResult | undefined> {
    const queue = [...this.dependencies.listPendingBills()].sort(
      (left, right) => left.bill.createdAt - right.bill.createdAt,
    );
    for (const queued of queue) {
      if (cancelled(signal))
        return { completed: false, stage: "bills", cancelled: true };
      const current = this.dependencies.readBill(queued.transactionKey);
      if (!isPendingAutomaticBill(current)) continue;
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
            return { completed: false, stage: "bills", error };
          }
        }
        continue;
      }

      // Confirmation may arrive while an earlier queued write is completing.
      const immediatelyBeforeWrite = this.dependencies.readBill(
        queued.transactionKey,
      );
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
      if (!send) continue;
      try {
        await this.dependencies.write(send.message, signal);
      } catch (error) {
        const failed = advanceBillRetry(immediatelyBeforeWrite, {
          type: "writeFailed",
          now: this.dependencies.now(),
          mode: "automatic",
          reason: error instanceof Error ? error.message : String(error),
        });
        try {
          await this.dependencies.persistBill(failed.state);
        } catch {
          // The socket error is the stage's primary failure; persistence is retried on reconnect.
        }
        return { completed: false, stage: "bills", error };
      }
      const afterWrite = this.dependencies.readBill(queued.transactionKey);
      if (!isPendingAutomaticBill(afterWrite)) continue;
      const written = advanceBillRetry(afterWrite, {
        type: "writeSucceeded",
        now: this.dependencies.now(),
        mode: "automatic",
      });
      try {
        await this.dependencies.persistBill(written.state);
        const timer = written.effects.find(
          (effect): effect is Extract<BillRetryEffect, { type: "schedule" }> =>
            effect.type === "schedule",
        );
        if (timer) await this.dependencies.restoreBillTimer(timer);
      } catch (error) {
        return { completed: false, stage: "bills", error };
      }
    }
    return undefined;
  }

  private async recoverActiveGuns(
    signal: AbortSignal | undefined,
  ): Promise<RecoveryResult | undefined> {
    if (this.checkpoint.stage !== "active-guns") return undefined;
    const guns = this.dependencies.listActiveGuns();
    while (
      this.checkpoint.stage === "active-guns" &&
      this.checkpoint.gunIndex < guns.length
    ) {
      const gun = guns[this.checkpoint.gunIndex];
      const messages: readonly RecoveryMessage[] =
        gun.pileType === "DC"
          ? [
              this.dependencies.messages.realtime(gun),
              this.dependencies.messages.dcDemand(gun),
              this.dependencies.messages.dcInformation(gun),
            ]
          : [this.dependencies.messages.realtime(gun)];
      while (
        this.checkpoint.stage === "active-guns" &&
        this.checkpoint.messageIndex < messages.length
      ) {
        if (cancelled(signal))
          return { completed: false, stage: "active-guns", cancelled: true };
        try {
          await this.dependencies.write(
            messages[this.checkpoint.messageIndex],
            signal,
          );
        } catch (error) {
          return { completed: false, stage: "active-guns", error };
        }
        this.checkpoint = {
          stage: "active-guns",
          gunIndex: this.checkpoint.gunIndex,
          messageIndex: this.checkpoint.messageIndex + 1,
        };
      }
      this.checkpoint = {
        stage: "active-guns",
        gunIndex: this.checkpoint.gunIndex + 1,
        messageIndex: 0,
      };
    }
    return undefined;
  }
}
