import { RateItem } from './db.js';

export type FinishLevel = 'economy' | 'standard' | 'premium';

const FINISH_MULTIPLIER: Record<FinishLevel, number> = {
  economy: 0.85,
  standard: 1.0,
  premium: 1.28,
};

export interface BoqLine {
  code: string;
  name: string;
  unit: string;
  category: 'material' | 'labour';
  quantity: number;
  base_rate_paise: number;
  effective_rate_paise: number;
  overridden: boolean;
  amount_paise: number;
  material_paise: number;
  labour_paise: number;
  rate_date: string;
  rate_source: string;
}

export interface EstimateTotals {
  built_up_sqm: number;
  built_up_sqft: number;
  material_paise: number;
  labour_paise: number;
  subtotal_paise: number;
  margin_bps: number;
  margin_paise: number;
  contingency_bps: number;
  contingency_paise: number;
  gst_bps: number;
  gst_paise: number;
  grand_total_paise: number;
  range_low_paise: number;
  range_high_paise: number;
  cost_per_sqft_paise: number;
}

export function computeEstimateFromTakeoff(params: {
  takeoff: {
    total_built_up_sqm: number;
    total_built_up_sqft: number;
    quantities: Record<string, number>;
  };
  rateTable: {
    id: string;
    effective_date: string;
    source: string;
    items: RateItem[];
  };
  finishLevel: FinishLevel;
  marginBps: number;
  contingencyBps: number;
  gstBps: number;
  overrides: Record<string, number>;
}): { boq_lines: BoqLine[]; totals_paise: EstimateTotals } {
  const mult = FINISH_MULTIPLIER[params.finishLevel] ?? 1.0;
  let materialTotal = 0;
  let labourTotal = 0;
  const boq_lines: BoqLine[] = [];

  for (const item of params.rateTable.items) {
    const qty = params.takeoff.quantities[item.code] ?? 0;
    if (qty <= 0) continue;

    const hasOverride = typeof params.overrides[item.code] === 'number';
    // Apply finish multiplier primarily to finishing/material items
    const isFinishSensitive = ['flooring_sqm', 'painting_sqm', 'doors_nos', 'windows_nos', 'plumbing_points'].includes(
      item.code
    );
    const effectiveRate = hasOverride
      ? Math.round(params.overrides[item.code])
      : Math.round(item.rate_paise * (isFinishSensitive ? mult : 1.0));

    const amountPaise = Math.round(qty * effectiveRate);
    const matPaise = Math.round(amountPaise * item.material_share);
    const labPaise = amountPaise - matPaise;

    materialTotal += matPaise;
    labourTotal += labPaise;

    boq_lines.push({
      code: item.code,
      name: item.name,
      unit: item.unit,
      category: item.category,
      quantity: qty,
      base_rate_paise: item.rate_paise,
      effective_rate_paise: effectiveRate,
      overridden: hasOverride,
      amount_paise: amountPaise,
      material_paise: matPaise,
      labour_paise: labPaise,
      rate_date: params.rateTable.effective_date,
      rate_source: params.rateTable.source,
    });
  }

  const subtotal = materialTotal + labourTotal;
  const marginPaise = Math.round((subtotal * params.marginBps) / 10000);
  const contingencyPaise = Math.round((subtotal * params.contingencyBps) / 10000);
  const preTax = subtotal + marginPaise + contingencyPaise;
  const gstPaise = Math.round((preTax * params.gstBps) / 10000);
  const grandTotal = preTax + gstPaise;

  const sqft = Math.max(params.takeoff.total_built_up_sqft, 1);
  const costPerSqft = Math.round(grandTotal / sqft);

  return {
    boq_lines,
    totals_paise: {
      built_up_sqm: params.takeoff.total_built_up_sqm,
      built_up_sqft: params.takeoff.total_built_up_sqft,
      material_paise: materialTotal,
      labour_paise: labourTotal,
      subtotal_paise: subtotal,
      margin_bps: params.marginBps,
      margin_paise: marginPaise,
      contingency_bps: params.contingencyBps,
      contingency_paise: contingencyPaise,
      gst_bps: params.gstBps,
      gst_paise: gstPaise,
      grand_total_paise: grandTotal,
      range_low_paise: Math.round(grandTotal * 0.92),
      range_high_paise: Math.round(grandTotal * 1.08),
      cost_per_sqft_paise: costPerSqft,
    },
  };
}
