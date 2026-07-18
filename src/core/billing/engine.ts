import { scenarioSpeedSchema } from "../domain/models";
import type { PeriodValue, RawRate } from "../protocol/messages";
import { protocolDate, type FrozenStartAttempt } from "./clock";
import {
  Fraction,
  invalidBillingField,
  parseDecimalToScaledInteger,
} from "./fraction";
import { copyBillingModel, type BillingModel } from "./model";

export type { BillingModel } from "./model";

export type OutputMode =
  | { kind: "power"; kilowatts: string; outputVoltage: string }
  | { kind: "voltage-current"; voltage: string; current: string };

export interface OutputResult {
  scenePowerWatts: bigint;
  limitedPowerWatts: bigint;
  actualPowerWatts: bigint;
  outputVoltageTenths: bigint;
  outputCurrentTenths: bigint;
}

export interface BillingSnapshot {
  startTime: Date;
  endTime: Date;
  meterStart4: bigint;
  meterEnd4: bigint;
  totalEnergy4: bigint;
  totalLossEnergy4: bigint;
  totalAmount4: bigint;
  socPercent: number;
  buckets: Record<
    "sharp" | "peak" | "flat" | "valley",
    {
      price5: bigint;
      energy4: bigint;
      lossEnergy4: bigint;
      amount4: bigint;
    }
  >;
}

const CATEGORIES = ["sharp", "peak", "flat", "valley"] as const;
type Category = (typeof CATEGORIES)[number];
const ENERGY_DENOMINATOR = 3_600_000_000n;
const AMOUNT_RATE_SCALE = 100_000n;
const PROTOCOL_SCALE = 10_000n;

const RATE_FIELDS = {
  sharp: ["sharpElectricityRate", "sharpServiceRate"],
  peak: ["peakElectricityRate", "peakServiceRate"],
  flat: ["flatElectricityRate", "flatServiceRate"],
  valley: ["valleyElectricityRate", "valleyServiceRate"],
} as const satisfies Record<
  Category,
  readonly [keyof BillingModel, keyof BillingModel]
>;

function validateNonnegativeBigint(value: bigint, field: string): void {
  if (typeof value !== "bigint" || value < 0n)
    invalidBillingField(field, value);
}

function validateSystemTime(value: number, field = "systemTimeMs"): void {
  if (!Number.isInteger(value) || !Number.isFinite(new Date(value).getTime())) {
    invalidBillingField(field, value);
  }
}

function emptyAccumulation(): Record<Category, bigint> {
  return { sharp: 0n, peak: 0n, flat: 0n, valley: 0n };
}

function categoryAt(
  orderTimeMs: number,
  periods: readonly PeriodValue[],
): Category {
  const time = new Date(orderTimeMs);
  const periodIndex = time.getHours() * 2 + (time.getMinutes() >= 30 ? 1 : 0);
  return CATEGORIES[periods[periodIndex]];
}

function nextHalfHourBoundary(orderTimeMs: number): number {
  const minuteMs = 60_000;
  let candidate = orderTimeMs - (orderTimeMs % minuteMs) + minuteMs;
  const guard = 3 * 24 * 60;
  for (let checked = 0; checked < guard; checked += 1) {
    const local = new Date(candidate);
    if (
      (local.getMinutes() === 0 || local.getMinutes() === 30) &&
      local.getSeconds() === 0 &&
      local.getMilliseconds() === 0
    ) {
      return candidate;
    }
    candidate += minuteMs;
  }
  invalidBillingField("orderTimeBoundary", orderTimeMs);
}

export function parsePowerKilowatts(text: string): bigint {
  return parseDecimalToScaledInteger(text, 3, "powerKw");
}

export function parseTenths(text: string, field: string): bigint {
  return parseDecimalToScaledInteger(text, 1, field);
}

export function calculateOutput(input: {
  mode: OutputMode;
  ratedPowerWatts: bigint;
  powerLimitPercent: number;
}): OutputResult {
  validateNonnegativeBigint(input.ratedPowerWatts, "ratedPowerWatts");
  if (
    !Number.isInteger(input.powerLimitPercent) ||
    input.powerLimitPercent < 30 ||
    input.powerLimitPercent > 100
  ) {
    invalidBillingField("powerLimitPercent", input.powerLimitPercent);
  }

  let scenePowerWatts: bigint;
  let outputVoltageTenths: bigint;
  if (input.mode.kind === "power") {
    scenePowerWatts = parsePowerKilowatts(input.mode.kilowatts);
    outputVoltageTenths = parseTenths(
      input.mode.outputVoltage,
      "outputVoltage",
    );
    if (outputVoltageTenths === 0n) {
      invalidBillingField("outputVoltage", input.mode.outputVoltage);
    }
  } else {
    outputVoltageTenths = parseTenths(input.mode.voltage, "voltage");
    const currentTenths = parseTenths(input.mode.current, "current");
    if (outputVoltageTenths === 0n) {
      invalidBillingField("voltage", input.mode.voltage);
    }
    scenePowerWatts = new Fraction(
      outputVoltageTenths * currentTenths,
      100n,
    ).roundHalfUp(1n);
  }

  const limitedPowerWatts = new Fraction(
    input.ratedPowerWatts * BigInt(input.powerLimitPercent),
    100n,
  ).roundHalfUp(1n);
  const actualPowerWatts =
    scenePowerWatts < limitedPowerWatts ? scenePowerWatts : limitedPowerWatts;
  const outputCurrentTenths = new Fraction(
    actualPowerWatts * 100n,
    outputVoltageTenths,
  ).roundHalfUp(1n);

  return {
    scenePowerWatts,
    limitedPowerWatts,
    actualPowerWatts,
    outputVoltageTenths,
    outputCurrentTenths,
  };
}

export class BillingEngine {
  private readonly orderOffsetMs: number;
  private readonly model: Readonly<BillingModel>;
  private readonly startSystemTimeMs: number;
  private readonly meterStart4: bigint;
  private readonly batteryCapacityDeciWh: bigint;
  private readonly initialSocPercent: number;
  private previousSystemTimeMs: number;
  private readonly wattMilliseconds = emptyAccumulation();

  constructor(input: {
    attempt: FrozenStartAttempt<BillingModel>;
    startSystemTimeMs: number;
    meterStart4: bigint;
    batteryCapacityWh?: bigint;
    batteryCapacityDeciWh?: bigint;
    initialSocPercent: number;
  }) {
    validateSystemTime(input.startSystemTimeMs, "startSystemTimeMs");
    const expectedStartTime = protocolDate(
      input.startSystemTimeMs,
      input.attempt.offsetMs,
      "orderTime",
    );
    const claimedStartTime = input.attempt.toOrderTime(input.startSystemTimeMs);
    if (
      !(claimedStartTime instanceof Date) ||
      claimedStartTime.getTime() !== expectedStartTime.getTime()
    ) {
      invalidBillingField(
        "orderTime",
        claimedStartTime instanceof Date
          ? claimedStartTime.getTime()
          : claimedStartTime,
      );
    }
    validateNonnegativeBigint(input.meterStart4, "meterStart4");
    const hasWh = input.batteryCapacityWh !== undefined;
    const hasDeciWh = input.batteryCapacityDeciWh !== undefined;
    if (hasWh === hasDeciWh)
      invalidBillingField("batteryCapacity", { wh: input.batteryCapacityWh, deciWh: input.batteryCapacityDeciWh });
    const batteryCapacityDeciWh = hasDeciWh
      ? input.batteryCapacityDeciWh
      : typeof input.batteryCapacityWh === "bigint" ? input.batteryCapacityWh * 10n : undefined;
    if (typeof batteryCapacityDeciWh !== "bigint" || batteryCapacityDeciWh <= 0n)
      invalidBillingField(hasDeciWh ? "batteryCapacityDeciWh" : "batteryCapacityWh", batteryCapacityDeciWh);
    if (
      !Number.isInteger(input.initialSocPercent) ||
      input.initialSocPercent < 0 ||
      input.initialSocPercent > 100
    ) {
      invalidBillingField("initialSocPercent", input.initialSocPercent);
    }
    const ownedModel = copyBillingModel(input.attempt.model);

    this.orderOffsetMs = input.attempt.offsetMs;
    this.model = ownedModel;
    this.startSystemTimeMs = input.startSystemTimeMs;
    this.previousSystemTimeMs = input.startSystemTimeMs;
    this.meterStart4 = input.meterStart4;
    this.batteryCapacityDeciWh = batteryCapacityDeciWh;
    this.initialSocPercent = input.initialSocPercent;
  }

  private orderTime(systemTimeMs: number): Date {
    return protocolDate(systemTimeMs, this.orderOffsetMs, "orderTime");
  }

  advance(input: {
    systemTimeMs: number;
    powerWatts: bigint;
    speed: number;
    paused?: boolean;
  }): void {
    validateSystemTime(input.systemTimeMs);
    if (input.systemTimeMs < this.previousSystemTimeMs) {
      invalidBillingField("systemTimeMs", input.systemTimeMs);
    }
    validateNonnegativeBigint(input.powerWatts, "powerWatts");
    if (!scenarioSpeedSchema.safeParse(input.speed).success) {
      invalidBillingField("speed", input.speed);
    }
    if (input.paused !== undefined && typeof input.paused !== "boolean") {
      invalidBillingField("paused", input.paused);
    }

    const previousOrderTimeMs = this.orderTime(
      this.previousSystemTimeMs,
    ).getTime();
    const currentOrderTimeMs = this.orderTime(input.systemTimeMs).getTime();
    if (currentOrderTimeMs < previousOrderTimeMs) {
      invalidBillingField("orderTimeMs", currentOrderTimeMs);
    }

    const increments = emptyAccumulation();
    if (!input.paused && input.powerWatts !== 0n) {
      let cursor = previousOrderTimeMs;
      while (cursor < currentOrderTimeMs) {
        const boundary = nextHalfHourBoundary(cursor);
        const sliceEnd = Math.min(currentOrderTimeMs, boundary);
        const elapsedMs = BigInt(sliceEnd - cursor);
        const category = categoryAt(cursor, this.model.periods);
        increments[category] +=
          input.powerWatts * elapsedMs * BigInt(input.speed);
        cursor = sliceEnd;
      }
    }

    for (const category of CATEGORIES) {
      this.wattMilliseconds[category] += increments[category];
    }
    this.previousSystemTimeMs = input.systemTimeMs;
  }

  snapshot(): BillingSnapshot {
    const buckets = {} as BillingSnapshot["buckets"];
    for (const category of CATEGORIES) {
      const wattMilliseconds = this.wattMilliseconds[category];
      const [electricityField, serviceField] = RATE_FIELDS[category];
      const price5 =
        (this.model[electricityField] as RawRate) +
        (this.model[serviceField] as RawRate);
      const lossMultiplier = BigInt(100 + this.model.lossPercent);
      buckets[category] = {
        price5,
        energy4: new Fraction(wattMilliseconds, ENERGY_DENOMINATOR).roundHalfUp(
          PROTOCOL_SCALE,
        ),
        lossEnergy4: new Fraction(
          wattMilliseconds * lossMultiplier,
          ENERGY_DENOMINATOR * 100n,
        ).roundHalfUp(PROTOCOL_SCALE),
        amount4: new Fraction(
          wattMilliseconds * lossMultiplier * price5,
          ENERGY_DENOMINATOR * 100n * AMOUNT_RATE_SCALE,
        ).roundHalfUp(PROTOCOL_SCALE),
      };
    }

    const totalEnergy4 = CATEGORIES.reduce(
      (sum, category) => sum + buckets[category].energy4,
      0n,
    );
    const totalLossEnergy4 = CATEGORIES.reduce(
      (sum, category) => sum + buckets[category].lossEnergy4,
      0n,
    );
    const totalAmount4 = CATEGORIES.reduce(
      (sum, category) => sum + buckets[category].amount4,
      0n,
    );
    const totalWattMilliseconds = CATEGORIES.reduce(
      (sum, category) => sum + this.wattMilliseconds[category],
      0n,
    );
    const capacityScale = 360_000n * this.batteryCapacityDeciWh;
    const socPercent = Number(
      new Fraction(
        BigInt(this.initialSocPercent) * capacityScale +
          totalWattMilliseconds * 100n,
        capacityScale,
      ).roundHalfUp(1n),
    );

    return {
      startTime: this.orderTime(this.startSystemTimeMs),
      endTime: this.orderTime(this.previousSystemTimeMs),
      meterStart4: this.meterStart4,
      meterEnd4: this.meterStart4 + totalEnergy4,
      totalEnergy4,
      totalLossEnergy4,
      totalAmount4,
      socPercent: Math.min(100, socPercent),
      buckets,
    };
  }
}
