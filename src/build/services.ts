import { BuildCity, GRID, RIVER, cellIndex } from "./city";
import { FACILITY_TYPES, SEWAGE_CAPACITY } from "./facilities";
import { activityAt } from "./community";
import { CLASSES_EXTRA, PARKING_PLACES, PARKING_RADIUS, PATROL_RADIUS, TRUCK_BAGS, timedStrength } from "./policies";

/**
 * City services that turn growth into visible problems (phase 3):
 * rubbish piles when collection cannot keep up, a river that gets dirtier downstream,
 * crowded schools and cars parked in the street outside busy shops.
 * Updated once per game hour; the results feed satisfaction and the problem checks.
 */

/** Bags each recycling centre can collect per hour. */
export const COLLECT_PER_HOUR = 25;
/** Bags made per hour of the day (6:00–22:00) per household / shop / worker. */
const BAGS = { residential: 0.05, commercial: 0.15, industrial: 0.03 };
export const MAX_BAGS = 20;
/** Households one school can take. */
export const SCHOOL_CAPACITY = 250;
/** River rows flow toward +z; this share of the dirt is carried to the next row. */
const RIVER_CARRY = 0.9;

export interface Services {
  /** 0..1 dirtiness of each river row (index = z). */
  river: Float32Array;
  /** Load / capacity for each school id. */
  schoolLoad: Map<number, number>;
  /** Cars parked in the street, by road cell. */
  parked: Map<number, number>;
  /** Bags each centre could not collect this hour (0 when keeping up). */
  missedBags: number;
  /** Shops inside a parking patrol (customers find nowhere to stop). */
  patrolled: Set<number>;
  /** Shops whose customers use a shared car park, and the cars parked in each car park. */
  carParkShops: Set<number>;
  carParks: Map<number, number>;
}

export const emptyServices = (): Services => ({
  river: new Float32Array(GRID),
  schoolLoad: new Map(),
  parked: new Map(),
  missedBags: 0,
  patrolled: new Set(),
  carParkShops: new Set(),
  carParks: new Map(),
});

const dist = (a: { x: number; z: number }, b: { x: number; z: number }) => Math.hypot(a.x - b.x, a.z - b.z);

export function updateServices(city: BuildCity): Services {
  const out = emptyServices();
  const hour = city.hours % 24;
  const facilities = city.unpaid ? [] : [...city.facilities.values()];
  const policy = city.policies;
  // paid-for services stop on a morning the city could not pay
  const trucks = city.unpaid ? 0 : policy.trucks;
  const patrols = city.unpaid ? [] : [...policy.patrols];
  const campaign = timedStrength(policy, "campaign", city.hours);
  const bagRate = 1 - 0.35 * campaign;
  const centre = (f: { x: number; z: number; size: number }) => ({ x: f.x + (f.size - 1) / 2, z: f.z + (f.size - 1) / 2 });
  const lotPoint = (l: { x: number; z: number; size: number }) => ({ x: l.x + (l.size - 1) / 2, z: l.z + (l.size - 1) / 2 });

  // ---- rubbish ----
  const centres = facilities.filter((f) => f.kind === "recycling");
  const served = new Map<number, number[]>(); // centre id -> lot ids
  for (const lot of city.lots.values()) {
    if (hour >= 6 && hour < 22 && lot.occupants > 0) lot.garbage = Math.min(MAX_BAGS, (lot.garbage ?? 0) + lot.occupants * BAGS[lot.zone] * bagRate * (1 - 0.3 * activityAt(city, "sorting", lotPoint(lot))));
    let best: number | null = null, bestD = Infinity;
    for (const f of centres) {
      const d = dist(lotPoint(lot), centre(f));
      if (d <= FACILITY_TYPES.recycling.radius && d < bestD) (best = f.id), (bestD = d);
    }
    if (best !== null) {
      let list = served.get(best);
      if (!list) served.set(best, (list = []));
      list.push(lot.id);
    }
  }
  for (const [, ids] of served) {
    let room = COLLECT_PER_HOUR + trucks * TRUCK_BAGS;
    // the trucks go first to the fullest kerbs
    ids.sort((a, b) => (city.lots.get(b)!.garbage ?? 0) - (city.lots.get(a)!.garbage ?? 0));
    for (const id of ids) {
      const lot = city.lots.get(id)!;
      const take = Math.min(room, lot.garbage ?? 0);
      lot.garbage = (lot.garbage ?? 0) - take;
      room -= take;
      if (room <= 0) break;
    }
    for (const id of ids) out.missedBags += city.lots.get(id)!.garbage ?? 0;
  }

  // ---- river ----
  const sewageCap = facilities.filter((f) => f.kind === "sewage").length * SEWAGE_CAPACITY;
  let households = 0;
  for (const lot of city.lots.values()) if (lot.zone === "residential") households += lot.occupants;
  const untreated = households > 0 ? Math.max(0, households - sewageCap) / households : 0;
  const inflow = new Float32Array(GRID);
  for (const lot of city.lots.values()) {
    const p = lotPoint(lot);
    if (lot.zone === "residential") inflow[Math.round(p.z)] += lot.occupants * untreated * 0.02 * (1 - 0.4 * activityAt(city, "waterCare", p));
    else if (lot.zone === "industrial") {
      const toRiver = p.x < RIVER.x0 ? RIVER.x0 - p.x : p.x > RIVER.x1 ? p.x - RIVER.x1 : 0;
      if (toRiver <= 5) inflow[Math.round(p.z)] += lot.occupants * 0.03 * (policy.factoryRule ? 0.25 : 1);
    }
  }
  let carried = 0;
  for (let z = 0; z < GRID; z++) {
    carried = carried * RIVER_CARRY + inflow[z];
    out.river[z] = Math.min(1, carried / 5);
  }
  // a clean-up takes most of the dirt out for a day, but what flows in keeps coming
  if (timedStrength(policy, "cleanup", city.hours)) for (let z = 0; z < GRID; z++) out.river[z] *= 0.35;

  // ---- schools ----
  const schools = facilities.filter((f) => f.kind === "school");
  for (const s of schools) out.schoolLoad.set(s.id, 0);
  for (const lot of city.lots.values()) {
    if (lot.zone !== "residential" || !lot.occupants) continue;
    let best: number | null = null, bestD = Infinity;
    for (const s of schools) {
      const d = dist(lotPoint(lot), centre(s));
      if (d <= FACILITY_TYPES.school.radius && d < bestD) (best = s.id), (bestD = d);
    }
    if (best !== null) out.schoolLoad.set(best, out.schoolLoad.get(best)! + lot.occupants);
  }

  for (const s of schools) {
    const cap = SCHOOL_CAPACITY + (policy.classes.has(s.id) ? CLASSES_EXTRA : 0);
    out.schoolLoad.set(s.id, out.schoolLoad.get(s.id)! / cap);
  }

  // ---- street parking outside busy shops (10:00–21:00) ----
  const carParks = facilities.filter((f) => f.kind === "parking");
  for (const f of carParks) out.carParks.set(f.id, 0);
  for (const lot of city.lots.values()) {
    if (lot.zone !== "commercial" || lot.stage !== "built" || lot.size === 2 || lot.level < 2) continue;
    const a = city.lotAccess(lot);
    if (!a) continue;
    const p = lotPoint(lot);
    if (patrols.some((i) => Math.hypot((i % GRID) - a.x, ((i / GRID) | 0) - a.z) <= PATROL_RADIUS)) out.patrolled.add(lot.id);
    const park = carParks
      .map((f) => ({ f, d: dist(p, centre(f)) }))
      .filter((c) => c.d <= PARKING_RADIUS)
      .sort((x, y) => x.d - y.d)[0];
    if (park) out.carParkShops.add(lot.id);
    if (hour < 10 || hour >= 21) continue;
    let cars = Math.min(3, Math.floor(lot.occupants * 0.6));
    if (!cars) continue;
    // the car park takes what it has room for, the rest still stop in the street
    if (park) {
      const used = out.carParks.get(park.f.id)!;
      const take = Math.min(cars, PARKING_PLACES - used);
      out.carParks.set(park.f.id, used + take);
      cars -= take;
    }
    // patrolled streets stay clear: those customers go elsewhere
    if (!cars || out.patrolled.has(lot.id)) continue;
    const i = cellIndex(a.x, a.z);
    out.parked.set(i, (out.parked.get(i) ?? 0) + cars);
  }
  return out;
}

/** Speed cap per road cell where parked cars narrow the road. */
export function parkingSlowdown(services: Services) {
  const slow = new Float32Array(GRID * GRID);
  for (const [i, n] of services.parked) slow[i] = n >= 2 ? 5 : 7;
  return slow;
}
