import type { Zone } from "./buildings";
import { BuildCity, GRID, type Lot } from "./city";

/** Saved build-mode city. Cars are not saved; they set off again after loading. */
export interface BuildSave {
  version: 1;
  grid: number;
  hours: number;
  rng: number;
  nextLotId: number;
  roads: string;
  zones: string;
  trees: string;
  lots: Lot[];
}

const KEY = "our-town-build-v1";
const ZONE_CODE: Record<Zone, string> = { residential: "r", commercial: "c", industrial: "i" };
const CODE_ZONE: Record<string, Zone> = { r: "residential", c: "commercial", i: "industrial" };

export function serialize(city: BuildCity): BuildSave {
  return {
    version: 1,
    grid: GRID,
    hours: city.hours,
    rng: city.rng.state,
    nextLotId: city.nextLotId,
    roads: city.cells.map((c) => (c.road ? "1" : "0")).join(""),
    zones: city.cells.map((c) => (c.zone ? ZONE_CODE[c.zone] : ".")).join(""),
    trees: city.cells.map((c) => (c.tree ? "1" : "0")).join(""),
    lots: [...city.lots.values()].map((l) => ({ ...l })),
  };
}

export function deserialize(data: BuildSave): BuildCity {
  if (data.version !== 1 || data.grid !== GRID) throw new Error("다른 형식의 저장 기록이에요.");
  const city = new BuildCity();
  city.hours = data.hours;
  city.rng.state = data.rng;
  city.nextLotId = data.nextLotId;
  city.cells.forEach((c, i) => {
    c.road = data.roads[i] === "1";
    c.zone = CODE_ZONE[data.zones[i]] ?? null;
    c.tree = data.trees[i] === "1";
    c.lot = null;
  });
  city.lots.clear();
  for (const lot of data.lots) {
    city.lots.set(lot.id, { ...lot });
    for (const c of city.lotCells(lot)) city.cells[c.z * GRID + c.x].lot = lot.id;
  }
  city.markChanged();
  return city;
}

export function saveLocal(city: BuildCity) {
  try {
    localStorage.setItem(KEY, JSON.stringify(serialize(city)));
  } catch {
    /* storage full or blocked: keep playing */
  }
}

export function loadLocal(): BuildCity | null {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? deserialize(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

export function clearLocal() {
  localStorage.removeItem(KEY);
}
