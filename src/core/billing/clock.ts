import { invalidBillingField } from "./fraction";
import { validateBillingModel, type BillingModel } from "./engine";

const MAX_DATE_MS = 8_640_000_000_000_000;

function timestamp(value: number | Date, field: string): number {
  const milliseconds = value instanceof Date ? value.getTime() : value;
  if (!Number.isInteger(milliseconds) || Math.abs(milliseconds) > MAX_DATE_MS) {
    invalidBillingField(field, milliseconds);
  }
  return milliseconds;
}

function dateWithOffset(systemTimeMs: number, offsetMs: number): Date {
  const effective = systemTimeMs + offsetMs;
  timestamp(effective, "effectiveTimeMs");
  return new Date(effective);
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const nested of Object.values(value)) deepFreeze(nested);
    Object.freeze(value);
  }
  return value;
}

export interface FrozenStartAttempt<T> {
  readonly offsetMs: number;
  readonly model: T;
  now(): Date;
  toOrderTime(systemTimeMs: number): Date;
}

export class ProtocolClock {
  private platformOffsetMs: number | undefined;
  private testOffsetMs: number | undefined;

  constructor(private readonly source: () => number | Date) {}

  private systemTimeMs(): number {
    return timestamp(this.source(), "systemTimeMs");
  }

  private effectiveOffsetMs(): number {
    return this.testOffsetMs ?? this.platformOffsetMs ?? 0;
  }

  now(): Date {
    return dateWithOffset(this.systemTimeMs(), this.effectiveOffsetMs());
  }

  updatePlatformOffset(offsetMs: number): void {
    timestamp(offsetMs, "platformOffsetMs");
    dateWithOffset(this.systemTimeMs(), offsetMs);
    this.platformOffsetMs = offsetMs;
  }

  enableTestOffset(offsetMs: number): void {
    timestamp(offsetMs, "testOffsetMs");
    dateWithOffset(this.systemTimeMs(), offsetMs);
    this.testOffsetMs = offsetMs;
  }

  disableTestOffset(): void {
    this.testOffsetMs = undefined;
  }

  createStartAttempt(model: BillingModel): FrozenStartAttempt<BillingModel> {
    validateBillingModel(model);
    const offsetMs = this.effectiveOffsetMs();
    const ownedModel = deepFreeze(structuredClone(model));
    const source = this.source;
    return Object.freeze({
      offsetMs,
      model: ownedModel,
      now: () => dateWithOffset(timestamp(source(), "systemTimeMs"), offsetMs),
      toOrderTime: (systemTimeMs: number) =>
        dateWithOffset(timestamp(systemTimeMs, "systemTimeMs"), offsetMs),
    });
  }
}
