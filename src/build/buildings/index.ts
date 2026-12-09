import type { GeneratedBuilding } from "./shapes";
import { createResidential, RESIDENTIAL_LEVELS, type ResidentialLevel } from "./residential";
import { createCommercial, COMMERCIAL_LEVELS, type CommercialLevel } from "./commercial";
import { createIndustrial, INDUSTRIAL_LEVELS, type IndustrialLevel } from "./industrial";

export { CELL, createBuildingMaterial, type GeneratedBuilding } from "./shapes";
export { createConstruction } from "./construction";
export { createFacility } from "./facilities";

export type Zone = "residential" | "commercial" | "industrial";

export interface ZoneLevel {
  name: string;
  cells: [number, number];
  /** Households for homes, shops for commerce, workers for industry. */
  capacity: [number, number];
}

/** Every zone's growth levels, lowest density first. */
export const ZONE_LEVELS: Record<Zone, ZoneLevel[]> = {
  residential: Object.values(RESIDENTIAL_LEVELS).map((l) => ({ name: l.name, cells: l.cells, capacity: l.households })),
  commercial: Object.values(COMMERCIAL_LEVELS).map((l) => ({ name: l.name, cells: l.cells, capacity: l.shops })),
  industrial: Object.values(INDUSTRIAL_LEVELS).map((l) => ({ name: l.name, cells: l.cells, capacity: l.workers })),
};

export const ZONE_NAMES: Record<Zone, { name: string; unit: string }> = {
  residential: { name: "주거", unit: "가구" },
  commercial: { name: "상업", unit: "가게" },
  industrial: { name: "공업", unit: "명이 일해요" },
};

/** Building for a zoned lot at a level (1-based). Same inputs always give the same building. */
export function createBuilding(zone: Zone, level: number, seed: number): GeneratedBuilding {
  const max = ZONE_LEVELS[zone].length;
  const lv = Math.min(max, Math.max(1, Math.round(level)));
  if (zone === "residential") return createResidential(lv as ResidentialLevel, seed);
  if (zone === "commercial") return createCommercial(lv as CommercialLevel, seed);
  return createIndustrial(lv as IndustrialLevel, seed);
}
