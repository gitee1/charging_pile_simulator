import { describe, expect, it } from "vitest";

import {
  BillingValidationError,
  Fraction,
  parseDecimalToScaledInteger,
} from "../../../src/core/billing/fraction";

describe("Fraction", () => {
  it.each([
    [new Fraction(4n, 10n), 1n, 0n],
    [new Fraction(5n, 10n), 1n, 1n],
    [new Fraction(6n, 10n), 1n, 1n],
    [new Fraction(49n, 100n), 10n, 5n],
    [new Fraction(50n, 100n), 10n, 5n],
    [new Fraction(51n, 100n), 10n, 5n],
  ])(
    "rounds the exact nonnegative fraction with decimal half-up semantics",
    (fraction, scale, expected) => {
      expect(fraction.roundHalfUp(scale)).toBe(expected);
    },
  );

  it("reduces fractions and preserves exact arithmetic for very large bigint values", () => {
    const huge = 10n ** 80n;
    const fraction = new Fraction(huge * 6n, huge * 8n);

    expect(fraction.numerator).toBe(3n);
    expect(fraction.denominator).toBe(4n);
    expect(fraction.add(new Fraction(1n, 4n))).toEqual(new Fraction(1n, 1n));
    expect(fraction.multiply(huge).roundHalfUp(1n)).toBe((huge * 3n) / 4n);
  });

  it("normalizes a double-negative denominator sign before reduction", () => {
    expect(new Fraction(-1n, -2n)).toEqual(new Fraction(1n, 2n));
    expect(new Fraction(0n, -999n)).toEqual(new Fraction(0n, 1n));
  });

  it("freezes the reduced fraction so runtime writes cannot corrupt it", () => {
    const fraction = new Fraction(6n, 8n);

    expect(Object.isFrozen(fraction)).toBe(true);
    expect(Reflect.set(fraction, "numerator", 999n)).toBe(false);
    expect(fraction).toEqual(
      expect.objectContaining({ numerator: 3n, denominator: 4n }),
    );
  });

  it.each([
    [-1n, 2n, "numerator"],
    [1n, -2n, "numerator"],
    [1n, 0n, "denominator"],
  ])(
    "rejects a fraction that remains invalid after sign normalization: %s/%s",
    (numerator, denominator, field) => {
      expect(() => new Fraction(numerator, denominator)).toThrowError(
        expect.objectContaining({
          category: "billing",
          code: "INVALID_FIELD",
          field,
        }),
      );
    },
  );

  it("rejects negative round scales with structured context", () => {
    expect(() => new Fraction(1n, 2n).roundHalfUp(-1n)).toThrowError(
      expect.objectContaining({
        category: "billing",
        code: "INVALID_FIELD",
        field: "scale",
        actual: -1n,
      }),
    );
  });
});

describe("parseDecimalToScaledInteger", () => {
  it.each([
    ["0", 3, 0n],
    ["0007", 3, 7_000n],
    ["12.3", 3, 12_300n],
    ["12.345", 3, 12_345n],
    ["750.0", 1, 7_500n],
  ])(
    "parses strict decimal text %s at precision %i",
    (text, precision, expected) => {
      expect(parseDecimalToScaledInteger(text, precision, "value")).toBe(
        expected,
      );
    },
  );

  it.each([
    ["1.2345", 3],
    ["1.", 3],
    [".5", 3],
    ["-1", 3],
    ["+1", 3],
    ["NaN", 3],
    ["1e3", 3],
    [" 1", 3],
    ["1 ", 3],
  ])(
    "rejects malformed or over-precision decimal text %s",
    (text, precision) => {
      expect(() =>
        parseDecimalToScaledInteger(text, precision, "powerKw"),
      ).toThrowError(
        expect.objectContaining({
          category: "billing",
          code: "INVALID_DECIMAL",
          field: "powerKw",
          actual: text,
        }),
      );
    },
  );

  it("exposes a stable billing validation error type", () => {
    try {
      parseDecimalToScaledInteger("bad", 1, "voltage");
      throw new Error("Expected decimal validation to fail");
    } catch (error) {
      expect(error).toBeInstanceOf(BillingValidationError);
      expect(error).toMatchObject({
        category: "billing",
        code: "INVALID_DECIMAL",
        field: "voltage",
        actual: "bad",
      });
    }
  });
});
