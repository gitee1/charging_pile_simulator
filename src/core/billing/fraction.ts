export type BillingErrorCode = "INVALID_FIELD" | "INVALID_DECIMAL";

export interface BillingValidationContext {
  field?: string;
  actual?: unknown;
  cause?: unknown;
}

export class BillingValidationError extends Error {
  readonly category = "billing" as const;

  constructor(
    readonly code: BillingErrorCode,
    message: string,
    context: BillingValidationContext = {},
  ) {
    super(
      message,
      context.cause === undefined ? undefined : { cause: context.cause },
    );
    this.name = "BillingValidationError";
    this.field = context.field;
    this.actual = context.actual;
  }

  readonly field?: string;
  readonly actual?: unknown;
}

export function invalidBillingField(field: string, actual: unknown): never {
  throw new BillingValidationError(
    "INVALID_FIELD",
    `Billing field ${field} is invalid`,
    { field, actual },
  );
}

function greatestCommonDivisor(left: bigint, right: bigint): bigint {
  let a = left;
  let b = right;
  while (b !== 0n) {
    const remainder = a % b;
    a = b;
    b = remainder;
  }
  return a;
}

export class Fraction {
  readonly numerator: bigint;
  readonly denominator: bigint;

  constructor(numerator: bigint, denominator: bigint) {
    if (typeof numerator !== "bigint") {
      invalidBillingField("numerator", numerator);
    }
    if (typeof denominator !== "bigint" || denominator === 0n) {
      invalidBillingField("denominator", denominator);
    }
    const normalizedNumerator = denominator < 0n ? -numerator : numerator;
    const normalizedDenominator = denominator < 0n ? -denominator : denominator;
    if (normalizedNumerator < 0n) {
      invalidBillingField("numerator", normalizedNumerator);
    }
    const divisor = greatestCommonDivisor(
      normalizedNumerator,
      normalizedDenominator,
    );
    this.numerator = normalizedNumerator / divisor;
    this.denominator = normalizedDenominator / divisor;
    Object.freeze(this);
  }

  add(other: Fraction): Fraction {
    return new Fraction(
      this.numerator * other.denominator + other.numerator * this.denominator,
      this.denominator * other.denominator,
    );
  }

  multiply(value: bigint): Fraction {
    if (typeof value !== "bigint" || value < 0n) {
      invalidBillingField("multiplier", value);
    }
    return new Fraction(this.numerator * value, this.denominator);
  }

  /** Multiplies by scale, then rounds a nonnegative value to an integer. */
  roundHalfUp(scale: bigint): bigint {
    if (typeof scale !== "bigint" || scale < 0n) {
      invalidBillingField("scale", scale);
    }
    const scaledNumerator = this.numerator * scale;
    const quotient = scaledNumerator / this.denominator;
    const remainder = scaledNumerator % this.denominator;
    return quotient + (remainder * 2n >= this.denominator ? 1n : 0n);
  }
}

export function parseDecimalToScaledInteger(
  text: string,
  precision: number,
  field: string,
): bigint {
  if (!Number.isInteger(precision) || precision < 0) {
    invalidBillingField("precision", precision);
  }
  const pattern =
    precision === 0 ? /^\d+$/ : new RegExp(`^\\d+(?:\\.\\d{1,${precision}})?$`);
  if (typeof text !== "string" || !pattern.test(text)) {
    throw new BillingValidationError(
      "INVALID_DECIMAL",
      `Billing decimal ${field} must be unsigned ASCII decimal text with at most ${precision} fractional digits`,
      { field, actual: text },
    );
  }
  const [whole, fraction = ""] = text.split(".");
  return BigInt(`${whole}${fraction.padEnd(precision, "0")}`);
}
