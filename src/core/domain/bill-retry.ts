import { copyBillingModel, type BillingModel } from "../billing/model";
import {
  createLossPercent,
  createModelCode,
  createRawRate,
  MessageType,
  transactionRecordCodec,
  type PeriodValue,
} from "../protocol/messages";
import type {
  BillRecord,
  BusinessEvent,
  SupportedMessage,
} from "./gun-machine";

export type BillRetryStrategy =
  "THIRTY_SECOND_THREE_RETRIES" | "FIVE_MINUTE_ONE_RETRY" | "COMBINED";

export type BillRetryStatus =
  "pending" | "confirmed" | "rejected" | "exhausted";

export interface BillConfirmation {
  readonly result: 0 | 1;
  readonly at: number;
}

export interface BillRetryState {
  readonly transactionKey: string;
  readonly bill: BillRecord;
  readonly strategy: BillRetryStrategy;
  readonly status: BillRetryStatus;
  readonly automaticAttempts: number;
  readonly manualAttempts: number;
  readonly firstSendDeadlineAt: number;
  readonly firstSentAt?: number;
  readonly lastAutomaticSentAt?: number;
  readonly lastSentAt?: number;
  readonly nextRetryAt?: number;
  readonly lastWriteFailureAt?: number;
  readonly confirmation?: BillConfirmation;
  readonly events: readonly BusinessEvent[];
}

export type BillRetryEvent =
  | { readonly type: "automaticSendDue"; readonly now: number }
  | { readonly type: "restore"; readonly now: number }
  | {
      readonly type: "writeSucceeded";
      readonly now: number;
      readonly mode: "automatic" | "manual";
    }
  | {
      readonly type: "writeFailed";
      readonly now: number;
      readonly mode: "automatic" | "manual";
      readonly reason: string;
    }
  | {
      readonly type: "confirmation";
      readonly now: number;
      readonly result: 0 | 1;
    }
  | { readonly type: "manualResend"; readonly now: number };

export type BillRetryEffect =
  | {
      readonly type: "send";
      readonly transactionKey: string;
      readonly message: Extract<
        SupportedMessage,
        { type: typeof MessageType.TRANSACTION_RECORD }
      >;
      readonly mode: "automatic" | "manual";
    }
  | {
      readonly type: "schedule";
      readonly transactionKey: string;
      readonly dueAt: number;
    }
  | { readonly type: "cancel"; readonly transactionKey: string }
  | { readonly type: "persist"; readonly state: BillRetryState }
  | { readonly type: "event"; readonly event: BusinessEvent };

export interface BillRetryTransition {
  readonly state: BillRetryState;
  readonly effects: readonly BillRetryEffect[];
}

const AUTOMATIC_LIMIT: Readonly<Record<BillRetryStrategy, number>> = {
  THIRTY_SECOND_THREE_RETRIES: 4,
  FIVE_MINUTE_ONE_RETRY: 2,
  COMBINED: 5,
};
const MAX_PERSISTED_EVENTS = 10_000;
const MAX_EVENT_KIND_LENGTH = 128;
const MAX_EVENT_DETAIL_LENGTH = 1_024;
const MAX_RAW_RATE_DECIMAL_DIGITS = 10;

function ownBill(bill: BillRecord): BillRecord {
  return {
    createdAt: bill.createdAt,
    clockOffsetMs: bill.clockOffsetMs,
    ...(bill.originalTransactionKey ? { originalTransactionKey: bill.originalTransactionKey } : {}),
    model: copyBillingModel(bill.model),
    record: transactionRecordCodec.decode(
      transactionRecordCodec.encode(bill.record),
    ),
  };
}

function ownState(state: BillRetryState): BillRetryState {
  return {
    ...state,
    bill: ownBill(state.bill),
    confirmation: state.confirmation ? { ...state.confirmation } : undefined,
    events: state.events.map((event) => ({ ...event })),
  };
}

function transition(
  state: BillRetryState,
  effects: readonly BillRetryEffect[] = [],
): BillRetryTransition {
  const owned = ownState(state);
  return {
    state: owned,
    effects: effects.map((effect) =>
      effect.type === "persist"
        ? { type: "persist", state: ownState(effect.state) }
        : effect.type === "send"
          ? {
              ...effect,
              message: {
                type: effect.message.type,
                body: transactionRecordCodec.decode(
                  transactionRecordCodec.encode(effect.message.body),
                ),
              },
            }
          : effect.type === "event"
            ? { type: "event", event: { ...effect.event } }
            : { ...effect },
    ),
  };
}

const EVENT_DETAIL_TRUNCATION_MARKER = "...[truncated]";

function boundedEventString(value: string, limit: number): string {
  if (value.length <= limit) return value;
  return `${value.slice(0, limit - EVENT_DETAIL_TRUNCATION_MARKER.length)}${EVENT_DETAIL_TRUNCATION_MARKER}`;
}

function normalizeBusinessEvent(entry: BusinessEvent): BusinessEvent {
  if (entry.kind.length === 0)
    throw new TypeError("Business event kind must not be empty");
  if (!Number.isSafeInteger(entry.at))
    throw new TypeError("Business event time must be a safe integer");
  const kind = boundedEventString(entry.kind, MAX_EVENT_KIND_LENGTH);
  return entry.detail === undefined
    ? { kind, at: entry.at }
    : {
        kind,
        at: entry.at,
        detail: boundedEventString(entry.detail, MAX_EVENT_DETAIL_LENGTH),
      };
}

function appendEvent(
  state: BillRetryState,
  entry: BusinessEvent,
): { readonly state: BillRetryState; readonly event: BusinessEvent } {
  const normalized = normalizeBusinessEvent(entry);
  const retained = state.events.slice(-(MAX_PERSISTED_EVENTS - 1));
  return {
    state: { ...state, events: [...retained, { ...normalized }] },
    event: { ...normalized },
  };
}

function sendEffect(
  state: BillRetryState,
  mode: "automatic" | "manual",
): BillRetryEffect {
  return {
    type: "send",
    transactionKey: state.transactionKey,
    mode,
    message: { type: MessageType.TRANSACTION_RECORD, body: state.bill.record },
  };
}

function nextDelay(
  strategy: BillRetryStrategy,
  completedAttempts: number,
): number | undefined {
  if (completedAttempts >= AUTOMATIC_LIMIT[strategy]) return undefined;
  if (strategy === "FIVE_MINUTE_ONE_RETRY") return 300_000;
  if (strategy === "COMBINED" && completedAttempts === 4) return 210_000;
  return 30_000;
}

function earlier(left: number | undefined, right: number): number {
  return left === undefined ? right : Math.min(left, right);
}

function later(left: number | undefined, right: number): number {
  return left === undefined ? right : Math.max(left, right);
}

function clearFailureThrough(
  failureAt: number | undefined,
  succeededAt: number,
): number | undefined {
  return failureAt !== undefined && failureAt > succeededAt
    ? failureAt
    : undefined;
}

export function createBillRetryState(
  bill: BillRecord,
  strategy: BillRetryStrategy,
): BillRetryState {
  const ownedBill = ownBill(bill);
  return ownState({
    transactionKey: ownedBill.record.transactionId.toString("hex"),
    bill: ownedBill,
    strategy,
    status: "pending",
    automaticAttempts: 0,
    manualAttempts: 0,
    firstSendDeadlineAt: ownedBill.createdAt + 30_000,
    nextRetryAt: ownedBill.createdAt,
    events: [],
  });
}

export function advanceBillRetry(
  stateInput: BillRetryState,
  input: BillRetryEvent,
): BillRetryTransition {
  switch (input.type) {
    case "automaticSendDue":
    case "restore":
    case "writeSucceeded":
    case "writeFailed":
    case "confirmation":
    case "manualResend":
      break;
    default: {
      const runtimeInput = input as { readonly type?: unknown };
      throw new TypeError(
        `Unknown bill retry event: ${String(runtimeInput.type)}`,
      );
    }
  }
  const state = ownState(stateInput);
  if (input.type === "automaticSendDue") {
    if (
      state.status !== "pending" ||
      state.nextRetryAt === undefined ||
      input.now < state.nextRetryAt
    )
      return transition(state);
    return transition(state, [sendEffect(state, "automatic")]);
  }

  if (input.type === "restore") {
    if (
      state.status === "pending" &&
      state.nextRetryAt !== undefined &&
      input.now < state.nextRetryAt
    ) {
      return transition(state, [
        {
          type: "schedule",
          transactionKey: state.transactionKey,
          dueAt: state.nextRetryAt,
        },
      ]);
    }
    return transition(state);
  }

  if (input.type === "writeFailed") {
    const { state: next, event: entry } = appendEvent(
      {
        ...state,
        lastWriteFailureAt: later(state.lastWriteFailureAt, input.now),
      },
      {
        kind: "bill-write-failed",
        at: input.now,
        detail: `${input.mode}:${input.reason}`,
      },
    );
    return transition(next, [
      { type: "persist", state: next },
      { type: "event", event: entry },
    ]);
  }

  if (input.type === "manualResend") {
    const { state: next, event: entry } = appendEvent(state, {
      kind: "manual-bill-resend",
      at: input.now,
    });
    return transition(next, [
      sendEffect(next, "manual"),
      { type: "event", event: entry },
    ]);
  }

  if (input.type === "writeSucceeded") {
    if (input.mode === "manual") {
      if (state.manualAttempts >= Number.MAX_SAFE_INTEGER)
        throw new RangeError("manualAttempts cannot exceed MAX_SAFE_INTEGER");
      const { state: next, event: entry } = appendEvent(
        {
          ...state,
          manualAttempts: state.manualAttempts + 1,
          lastSentAt: later(state.lastSentAt, input.now),
          lastWriteFailureAt: clearFailureThrough(
            state.lastWriteFailureAt,
            input.now,
          ),
        },
        { kind: "manual-bill-write-succeeded", at: input.now },
      );
      return transition(next, [
        { type: "persist", state: next },
        { type: "event", event: entry },
      ]);
    }
    const automaticAttempts = Math.min(
      AUTOMATIC_LIMIT[state.strategy],
      state.automaticAttempts + 1,
    );
    const firstSentAt = earlier(state.firstSentAt, input.now);
    const lastAutomaticSentAt = later(state.lastAutomaticSentAt, input.now);
    const lastSentAt = later(state.lastSentAt, input.now);
    const delay = nextDelay(state.strategy, automaticAttempts);
    const exhausted = delay === undefined;
    const kind =
      state.status === "pending" && exhausted
        ? "automatic-exhausted"
        : "automatic-bill-write-succeeded";
    if (state.status !== "pending") {
      const { state: terminal, event: entry } = appendEvent(
        {
          ...state,
          automaticAttempts,
          firstSentAt,
          lastAutomaticSentAt,
          lastSentAt,
          lastWriteFailureAt: clearFailureThrough(
            state.lastWriteFailureAt,
            input.now,
          ),
        },
        { kind, at: input.now },
      );
      return transition(terminal, [
        { type: "persist", state: terminal },
        { type: "event", event: entry },
      ]);
    }
    const { state: next, event: entry } = appendEvent(
      {
        ...state,
        automaticAttempts,
        firstSentAt,
        lastAutomaticSentAt,
        lastSentAt,
        nextRetryAt: delay === undefined ? undefined : input.now + delay,
        status: exhausted ? "exhausted" : "pending",
        lastWriteFailureAt: clearFailureThrough(
          state.lastWriteFailureAt,
          input.now,
        ),
      },
      { kind, at: input.now },
    );
    const scheduled =
      delay === undefined ? undefined : lastAutomaticSentAt + delay;
    const scheduledState = { ...next, nextRetryAt: scheduled };
    const effects: BillRetryEffect[] = [
      { type: "persist", state: scheduledState },
    ];
    if (scheduledState.nextRetryAt !== undefined)
      effects.push({
        type: "schedule",
        transactionKey: scheduledState.transactionKey,
        dueAt: scheduledState.nextRetryAt,
      });
    else
      effects.push({
        type: "cancel",
        transactionKey: scheduledState.transactionKey,
      });
    effects.push({ type: "event", event: entry });
    return transition(scheduledState, effects);
  }

  if (state.status === "confirmed") {
    const { state: next, event: entry } = appendEvent(state, {
      kind: "duplicate-confirmation",
      at: input.now,
      detail: `result:${input.result}`,
    });
    return transition(next, [
      { type: "persist", state: next },
      { type: "event", event: entry },
    ]);
  }
  if (state.status === "rejected") {
    const { state: next, event: entry } = appendEvent(state, {
      kind: "confirmation-after-rejection",
      at: input.now,
      detail: `result:${input.result}`,
    });
    return transition(next, [
      { type: "persist", state: next },
      { type: "event", event: entry },
    ]);
  }
  const kind = input.result === 0 ? "bill-confirmed" : "bill-rejected";
  const { state: next, event: entry } = appendEvent(
    {
      ...state,
      status: input.result === 0 ? "confirmed" : "rejected",
      confirmation: { result: input.result, at: input.now },
      nextRetryAt: undefined,
    },
    { kind, at: input.now },
  );
  return transition(next, [
    { type: "cancel", transactionKey: next.transactionKey },
    { type: "persist", state: next },
    { type: "event", event: entry },
  ]);
}

interface SerializedBillingModel {
  readonly modelCode: string;
  readonly rates: readonly string[];
  readonly lossPercent: number;
  readonly periods: readonly number[];
}

export interface SerializedBillRetryState {
  readonly schemaVersion: 1;
  readonly transactionKey: string;
  readonly bill: {
    readonly createdAt: number;
    readonly clockOffsetMs: number;
    readonly transactionBodyHex: string;
    readonly originalTransactionKey?: string;
    readonly model: SerializedBillingModel;
  };
  readonly retry: Omit<
    BillRetryState,
    "transactionKey" | "bill" | "events" | "confirmation"
  > & {
    readonly events: readonly BusinessEvent[];
    readonly confirmation?: BillConfirmation;
  };
}

const RATE_FIELDS = [
  "sharpElectricityRate",
  "sharpServiceRate",
  "peakElectricityRate",
  "peakServiceRate",
  "flatElectricityRate",
  "flatServiceRate",
  "valleyElectricityRate",
  "valleyServiceRate",
] as const satisfies readonly (keyof BillingModel)[];

export function serializeBillRetryState(
  stateInput: BillRetryState,
): SerializedBillRetryState {
  const state = ownState(stateInput);
  const { transactionKey, bill, events, confirmation, ...retry } = state;
  return {
    schemaVersion: 1,
    transactionKey,
    bill: {
      createdAt: bill.createdAt,
      clockOffsetMs: bill.clockOffsetMs,
      ...(bill.originalTransactionKey ? { originalTransactionKey: bill.originalTransactionKey } : {}),
      transactionBodyHex: transactionRecordCodec
        .encode(bill.record)
        .toString("hex"),
      model: {
        modelCode: bill.model.modelCode,
        rates: RATE_FIELDS.map((field) => String(bill.model[field])),
        lossPercent: bill.model.lossPercent,
        periods: [...bill.model.periods],
      },
    },
    retry: {
      ...retry,
      events: events.map((entry) => ({ ...entry })),
      confirmation: confirmation ? { ...confirmation } : undefined,
    },
  };
}

function object(value: unknown, field: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new TypeError(`${field} must be an object`);
  return value as Record<string, unknown>;
}

function finiteNumber(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value))
    throw new TypeError(`${field} must be a safe integer`);
  return value;
}

function nonNegativeInteger(value: unknown, field: string): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0)
    throw new TypeError(`${field} must be a non-negative safe integer`);
  return value as number;
}

function optionalFiniteNumber(
  value: unknown,
  field: string,
): number | undefined {
  return value === undefined ? undefined : finiteNumber(value, field);
}

function parseEvents(value: unknown): BusinessEvent[] {
  if (!Array.isArray(value)) throw new TypeError("events must be an array");
  if (value.length > MAX_PERSISTED_EVENTS)
    throw new TypeError("events exceeds the persisted event limit");
  return value.map((input, index) => {
    const entry = object(input, `events[${index}]`);
    if (
      typeof entry.kind !== "string" ||
      entry.kind.length === 0 ||
      entry.kind.length > MAX_EVENT_KIND_LENGTH
    )
      throw new TypeError(
        `events[${index}].kind must be a bounded non-empty string`,
      );
    const at = finiteNumber(entry.at, `events[${index}].at`);
    if (
      entry.detail !== undefined &&
      (typeof entry.detail !== "string" ||
        entry.detail.length > MAX_EVENT_DETAIL_LENGTH)
    )
      throw new TypeError(`events[${index}].detail must be a bounded string`);
    return entry.detail === undefined
      ? { kind: entry.kind, at }
      : { kind: entry.kind, at, detail: entry.detail };
  });
}

function parseConfirmation(value: unknown): BillConfirmation | undefined {
  if (value === undefined) return undefined;
  const confirmation = object(value, "confirmation");
  if (confirmation.result !== 0 && confirmation.result !== 1)
    throw new TypeError("confirmation.result must be 0 or 1");
  return {
    result: confirmation.result,
    at: finiteNumber(confirmation.at, "confirmation.at"),
  };
}

function parseStrategy(value: unknown): BillRetryStrategy {
  if (
    value !== "THIRTY_SECOND_THREE_RETRIES" &&
    value !== "FIVE_MINUTE_ONE_RETRY" &&
    value !== "COMBINED"
  )
    throw new TypeError("Unknown bill retry strategy");
  return value;
}

function parseStatus(value: unknown): BillRetryStatus {
  if (
    value !== "pending" &&
    value !== "confirmed" &&
    value !== "rejected" &&
    value !== "exhausted"
  )
    throw new TypeError("Unknown bill retry status");
  return value;
}

function validateStateInvariants(state: BillRetryState): void {
  const limit = AUTOMATIC_LIMIT[state.strategy];
  if (state.automaticAttempts > limit)
    throw new TypeError("automaticAttempts exceeds strategy limit");
  if (state.firstSendDeadlineAt !== state.bill.createdAt + 30_000)
    throw new TypeError("firstSendDeadlineAt does not match bill creation");
  if (
    state.automaticAttempts === 0 &&
    (state.firstSentAt !== undefined || state.lastAutomaticSentAt !== undefined)
  )
    throw new TypeError("automatic timestamps require an automatic attempt");
  if (
    state.automaticAttempts > 0 &&
    (state.firstSentAt === undefined ||
      state.lastAutomaticSentAt === undefined ||
      state.lastSentAt === undefined)
  )
    throw new TypeError("automatic attempts require sent timestamps");
  if (state.manualAttempts > 0 && state.lastSentAt === undefined)
    throw new TypeError("manual attempts require a sent timestamp");
  if (
    state.automaticAttempts === 0 &&
    state.manualAttempts === 0 &&
    state.lastSentAt !== undefined
  )
    throw new TypeError("lastSentAt requires a successful attempt");
  if (
    state.firstSentAt !== undefined &&
    state.lastAutomaticSentAt !== undefined &&
    (state.firstSentAt < state.bill.createdAt ||
      state.firstSentAt > state.lastAutomaticSentAt)
  )
    throw new TypeError("automatic send timeline is invalid");
  if (
    state.lastAutomaticSentAt !== undefined &&
    state.lastSentAt !== undefined &&
    state.lastAutomaticSentAt > state.lastSentAt
  )
    throw new TypeError("lastSentAt precedes the last automatic send");
  if (state.lastSentAt !== undefined && state.lastSentAt < state.bill.createdAt)
    throw new TypeError("lastSentAt precedes bill creation");
  if (
    state.lastWriteFailureAt !== undefined &&
    state.lastWriteFailureAt < state.bill.createdAt
  )
    throw new TypeError("lastWriteFailureAt precedes bill creation");
  if (
    state.confirmation !== undefined &&
    state.confirmation.at < state.bill.createdAt
  )
    throw new TypeError("confirmation precedes bill creation");
  if (state.events.some((entry) => entry.at < state.bill.createdAt))
    throw new TypeError("event precedes bill creation");

  if (state.status === "pending") {
    if (state.confirmation !== undefined || state.nextRetryAt === undefined)
      throw new TypeError(
        "pending state must have a retry and no confirmation",
      );
    if (state.automaticAttempts >= limit)
      throw new TypeError("pending state has exhausted its strategy");
    const delay = nextDelay(state.strategy, state.automaticAttempts);
    const expectedRetryAt =
      state.automaticAttempts === 0
        ? state.bill.createdAt
        : (state.lastAutomaticSentAt as number) + (delay as number);
    if (
      !Number.isSafeInteger(expectedRetryAt) ||
      state.nextRetryAt !== expectedRetryAt
    )
      throw new TypeError("pending retry time does not match its strategy");
    return;
  }
  if (state.nextRetryAt !== undefined)
    throw new TypeError("terminal state cannot have a retry time");
  if (state.status === "exhausted") {
    if (state.confirmation !== undefined || state.automaticAttempts !== limit)
      throw new TypeError("exhausted state does not match its strategy");
    return;
  }
  const expectedResult = state.status === "confirmed" ? 0 : 1;
  if (state.confirmation?.result !== expectedResult)
    throw new TypeError("terminal confirmation does not match status");
}

export function deserializeBillRetryState(value: unknown): BillRetryState {
  const root = object(value, "bill retry state");
  if (root.schemaVersion !== 1)
    throw new TypeError("Unsupported bill retry schema version");
  const serializedBill = object(root.bill, "bill");
  const serializedModel = object(serializedBill.model, "model");
  const rates = serializedModel.rates;
  const periods = serializedModel.periods;
  if (
    !Array.isArray(rates) ||
    rates.length !== RATE_FIELDS.length ||
    !rates.every(
      (rate) =>
        typeof rate === "string" &&
        rate.length <= MAX_RAW_RATE_DECIMAL_DIGITS &&
        /^\d+$/u.test(rate),
    ) ||
    !Array.isArray(periods) ||
    periods.length !== 48 ||
    !periods.every(
      (period) =>
        Number.isInteger(period) &&
        (period as number) >= 0 &&
        (period as number) <= 3,
    )
  )
    throw new TypeError("Invalid serialized billing model");
  if (typeof serializedModel.modelCode !== "string")
    throw new TypeError("model.modelCode must be a string");
  if (typeof serializedModel.lossPercent !== "number")
    throw new TypeError("model.lossPercent must be a number");
  const model: BillingModel = {
    modelCode: createModelCode(serializedModel.modelCode),
    sharpElectricityRate: createRawRate(
      BigInt(String(rates[0])),
      "sharpElectricityRate",
    ),
    sharpServiceRate: createRawRate(
      BigInt(String(rates[1])),
      "sharpServiceRate",
    ),
    peakElectricityRate: createRawRate(
      BigInt(String(rates[2])),
      "peakElectricityRate",
    ),
    peakServiceRate: createRawRate(BigInt(String(rates[3])), "peakServiceRate"),
    flatElectricityRate: createRawRate(
      BigInt(String(rates[4])),
      "flatElectricityRate",
    ),
    flatServiceRate: createRawRate(BigInt(String(rates[5])), "flatServiceRate"),
    valleyElectricityRate: createRawRate(
      BigInt(String(rates[6])),
      "valleyElectricityRate",
    ),
    valleyServiceRate: createRawRate(
      BigInt(String(rates[7])),
      "valleyServiceRate",
    ),
    lossPercent: createLossPercent(serializedModel.lossPercent),
    periods: periods.map(Number) as PeriodValue[],
  };
  const retry = object(root.retry, "retry");
  const transactionBodyHex = serializedBill.transactionBodyHex;
  if (
    typeof transactionBodyHex !== "string" ||
    transactionBodyHex.length !== 158 * 2 ||
    !/^[0-9a-f]+$/iu.test(transactionBodyHex)
  )
    throw new TypeError("transactionBodyHex must be exactly 158 bytes of hex");
  const originalTransactionKey = serializedBill.originalTransactionKey;
  if (originalTransactionKey !== undefined &&
    (typeof originalTransactionKey !== "string" || !/^[0-9a-f]{32}$/u.test(originalTransactionKey))) {
    throw new TypeError("originalTransactionKey must be a 16-byte transaction ID in hex");
  }
  const bill: BillRecord = {
    ...(originalTransactionKey !== undefined ? { originalTransactionKey } : {}),
    createdAt: finiteNumber(serializedBill.createdAt, "bill.createdAt"),
    clockOffsetMs: finiteNumber(
      serializedBill.clockOffsetMs,
      "bill.clockOffsetMs",
    ),
    model,
    record: transactionRecordCodec.decode(
      Buffer.from(transactionBodyHex, "hex"),
    ),
  };
  if (
    typeof root.transactionKey !== "string" ||
    !/^[0-9a-f]{32}$/iu.test(root.transactionKey)
  )
    throw new TypeError("Transaction key must be exactly 16 bytes of hex");
  const transactionKey = root.transactionKey.toLowerCase();
  if (transactionKey !== bill.record.transactionId.toString("hex"))
    throw new TypeError("Transaction key does not match transaction record");
  const strategy = parseStrategy(retry.strategy);
  const status = parseStatus(retry.status);
  const state: BillRetryState = {
    transactionKey,
    bill,
    strategy,
    status,
    automaticAttempts: nonNegativeInteger(
      retry.automaticAttempts,
      "automaticAttempts",
    ),
    manualAttempts: nonNegativeInteger(retry.manualAttempts, "manualAttempts"),
    firstSendDeadlineAt: finiteNumber(
      retry.firstSendDeadlineAt,
      "firstSendDeadlineAt",
    ),
    firstSentAt: optionalFiniteNumber(retry.firstSentAt, "firstSentAt"),
    lastAutomaticSentAt: optionalFiniteNumber(
      retry.lastAutomaticSentAt,
      "lastAutomaticSentAt",
    ),
    lastSentAt: optionalFiniteNumber(retry.lastSentAt, "lastSentAt"),
    nextRetryAt: optionalFiniteNumber(retry.nextRetryAt, "nextRetryAt"),
    lastWriteFailureAt: optionalFiniteNumber(
      retry.lastWriteFailureAt,
      "lastWriteFailureAt",
    ),
    confirmation: parseConfirmation(retry.confirmation),
    events: parseEvents(retry.events),
  };
  validateStateInvariants(state);
  return ownState(state);
}
