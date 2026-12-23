import type { Zone } from "./buildings";
import { BuildCity, GRID, type Lot } from "./city";
import { COSTS, type Facility } from "./facilities";
import { emptyPolicies, type SignalMode, type TaxLevel } from "./policies";
import { emptyCommunity, type CommunityState } from "./community";
import type { NeighbourhoodSave } from "./neighbourhoods";
import { sectionCells, type Section } from "./roads";

/** Saved build-mode city. Cars are not saved; they set off again after loading. */
export interface BuildSave {
  version: 1;
  grid: number;
  hours: number;
  rng: number;
  nextLotId: number;
  roads: string;
  sections?: Section[];
  zones: string;
  trees: string;
  lots: Lot[];
  /** Added in phase 2; older saves start with the default budget and no facilities. */
  facilities?: Facility[];
  nextFacilityId?: number;
  budget?: number;
  unpaid?: boolean;
  lastIncome?: number;
  lastUpkeep?: number;
  /** Added in phase 4. */
  policies?: {
    tax: TaxLevel;
    bus: boolean;
    factoryRule: boolean;
    trucks: number;
    campaignAt: number;
    cleanupAt: number;
    signals: [number, SignalMode][];
    patrols: number[];
    classes: number[];
  };
  /** Added in phase 5. */
  community?: Omit<CommunityState, "rebuildHold" | "councils" | "redevelopments"> & {
    rebuildHold: [number, number][];
    councils: [number, number][];
    redevelopments?: CommunityState["redevelopments"];
  };
  neighbourhoods?: NeighbourhoodSave;
}

const KEY = "our-town-build-v1";
const ZONE_CODE: Record<Zone, string> = { residential: "r", commercial: "c", industrial: "i" };
const CODE_ZONE: Record<string, Zone> = { r: "residential", c: "commercial", i: "industrial" };

export function serialize(city: BuildCity): BuildSave {
  return {
    neighbourhoods: city.neighbourhoods.save(),
    version: 1,
    grid: GRID,
    hours: city.hours,
    rng: city.rng.state,
    nextLotId: city.nextLotId,
    roads: city.cells.map((c) => (c.road ? "1" : "0")).join(""),
    sections: city.cells.flatMap((c, i) => [c.x, c.z].filter((s): s is Section => s?.first === i)),
    zones: city.cells.map((c) => (c.zone ? ZONE_CODE[c.zone] : ".")).join(""),
    trees: city.cells.map((c) => (c.tree ? "1" : "0")).join(""),
    lots: structuredClone([...city.lots.values()]),
    facilities: [...city.facilities.values()].map((f) => ({ ...f })),
    nextFacilityId: city.nextFacilityId,
    budget: city.budget,
    unpaid: city.unpaid,
    lastIncome: city.lastIncome,
    lastUpkeep: city.lastUpkeep,
    policies: {
      ...city.policies,
      signals: [...city.policies.signals],
      patrols: [...city.policies.patrols],
      classes: [...city.policies.classes],
    },
    community: {
      ...city.community,
      redevelopments: structuredClone(city.community.redevelopments),
      rebuildHold: [...city.community.rebuildHold],
      councils: [...city.community.councils],
    },
  };
}

export function deserialize(data: BuildSave): BuildCity {
  if (data.version !== 1 || data.grid !== GRID) throw new Error("다른 형식의 저장 기록이에요.");
  const city = new BuildCity(undefined, data.neighbourhoods);
  city.hours = data.hours;
  city.rng.state = data.rng;
  city.nextLotId = data.nextLotId;
  city.cells.forEach((c, i) => {
    c.road = data.roads[i] === "1";
    c.zone = CODE_ZONE[data.zones[i]] ?? null;
    c.tree = data.trees[i] === "1";
    c.lot = null;
    c.facility = null;
  });
  for (const s of data.sections ?? []) {
    if ((s.axis !== "x" && s.axis !== "z") || (s.width !== 2 && s.width !== 3 && s.width !== 4)) continue;
    const band = sectionCells(s);
    if (s.axis === "z" && s.first % GRID + s.width > GRID) continue;
    if (band.every((i) => city.cells[i]?.road)) for (const i of band) city.cells[i][s.axis] = s;
  }
  city.lots.clear();
  for (const lot of data.lots) {
    city.lots.set(lot.id, { ...lot });
    for (const c of city.lotCells(lot)) city.cells[c.z * GRID + c.x].lot = lot.id;
  }
  city.facilities.clear();
  for (const f of data.facilities ?? []) {
    city.facilities.set(f.id, { ...f });
    for (const c of city.facilityCells(f)) city.cells[c.z * GRID + c.x].facility = f.id;
  }
  city.nextFacilityId = data.nextFacilityId ?? 1;
  city.budget = data.budget ?? COSTS.start;
  city.unpaid = data.unpaid ?? false;
  city.lastIncome = data.lastIncome ?? 0;
  city.lastUpkeep = data.lastUpkeep ?? 0;
  const p = data.policies;
  city.policies = p
    ? { ...emptyPolicies(), ...p, signals: new Map(p.signals), patrols: new Set(p.patrols), classes: new Set(p.classes) }
    : emptyPolicies();
  const c = data.community;
  city.community = c
    ? { ...emptyCommunity(), ...structuredClone(c), rebuildHold: new Map(c.rebuildHold), councils: new Map(c.councils) }
    : emptyCommunity();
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
