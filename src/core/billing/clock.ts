import { invalidBillingField } from "./fraction";
import { copyBillingModel, type BillingModel } from "./model";

const MAX_DATE_MS = 8_640_000_000_000_000;

function timestamp(value: number | Date, field: string): number {
  const milliseconds = value instanceof Date ? value.getTime() : value;
  if (!Number.isInteger(milliseconds) || Math.abs(milliseconds) > MAX_DATE_MS) {
    invalidBillingField(field, milliseconds);
  }
  return milliseconds;
}

export function validateCombinedClockOffset(systemTimeMs: number, platformOffsetMs: number, localOffsetMs: number): void {
  timestamp(platformOffsetMs, 'combinedClockOffsetMs')
  timestamp(localOffsetMs, 'combinedClockOffsetMs')
  const combined = platformOffsetMs + localOffsetMs
  if (!Number.isSafeInteger(combined)) invalidBillingField('combinedClockOffsetMs', combined)
  protocolDate(systemTimeMs, combined)
}

export function protocolDate(
  systemTimeMs: number,
  offsetMs: number,
  field = "effectiveTime",
): Date {
  const effective = systemTimeMs + offsetMs;
  timestamp(effective, field);
  const date = new Date(effective);
  const year = date.getFullYear();
  if (year < 2000 || year > 2099) {
    invalidBillingField(field, effective);
  }
  return date;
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
    return protocolDate(this.systemTimeMs(), this.effectiveOffsetMs());
  }

  updatePlatformOffset(offsetMs: number): void {
    timestamp(offsetMs, "platformOffsetMs");
    protocolDate(this.systemTimeMs(), offsetMs);
    this.platformOffsetMs = offsetMs;
  }

  enableTestOffset(offsetMs: number): void {
    timestamp(offsetMs, "testOffsetMs");
    protocolDate(this.systemTimeMs(), offsetMs);
    this.testOffsetMs = offsetMs;
  }

  disableTestOffset(): void {
    this.testOffsetMs = undefined;
  }

  createStartAttempt(model: BillingModel): FrozenStartAttempt<BillingModel> {
    const offsetMs = this.effectiveOffsetMs();
    protocolDate(this.systemTimeMs(), offsetMs);
    const ownedModel = copyBillingModel(model);
    const source = this.source;
    return Object.freeze({
      offsetMs,
      model: ownedModel,
      now: () => protocolDate(timestamp(source(), "systemTimeMs"), offsetMs),
      toOrderTime: (systemTimeMs: number) =>
        protocolDate(timestamp(systemTimeMs, "systemTimeMs"), offsetMs),
    });
  }
}
