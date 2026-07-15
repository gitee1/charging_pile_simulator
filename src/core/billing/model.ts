import {
  createLossPercent,
  createModelCode,
  createRawRate,
  type LossPercent,
  type ModelCode,
  type PeriodValue,
  type RawRate,
} from "../protocol/messages";
import { invalidBillingField } from "./fraction";

export interface BillingModel {
  modelCode: ModelCode;
  sharpElectricityRate: RawRate;
  sharpServiceRate: RawRate;
  peakElectricityRate: RawRate;
  peakServiceRate: RawRate;
  flatElectricityRate: RawRate;
  flatServiceRate: RawRate;
  valleyElectricityRate: RawRate;
  valleyServiceRate: RawRate;
  lossPercent: LossPercent;
  periods: readonly PeriodValue[];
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
] as const;

export function validateBillingModel(model: BillingModel): void {
  if (model === null || typeof model !== "object" || Array.isArray(model)) {
    invalidBillingField("model", model);
  }
  createModelCode(model.modelCode);
  for (const field of RATE_FIELDS) createRawRate(model[field], field);
  createLossPercent(model.lossPercent);
  if (
    !Array.isArray(model.periods) ||
    model.periods.length !== 48 ||
    !model.periods.every(
      (value) => Number.isInteger(value) && value >= 0 && value <= 3,
    )
  ) {
    invalidBillingField("periods", model.periods);
  }
}

export function copyBillingModel(model: BillingModel): Readonly<BillingModel> {
  validateBillingModel(model);
  return Object.freeze({
    modelCode: model.modelCode,
    sharpElectricityRate: model.sharpElectricityRate,
    sharpServiceRate: model.sharpServiceRate,
    peakElectricityRate: model.peakElectricityRate,
    peakServiceRate: model.peakServiceRate,
    flatElectricityRate: model.flatElectricityRate,
    flatServiceRate: model.flatServiceRate,
    valleyElectricityRate: model.valleyElectricityRate,
    valleyServiceRate: model.valleyServiceRate,
    lossPercent: model.lossPercent,
    periods: Object.freeze([...model.periods]),
  });
}
