import { ZONE_LEVELS, type Zone } from "./buildings";
import { CELL } from "./buildings/shapes";
import { COSTS, FACILITY_TYPES, type Facility, type FacilityKind } from "./facilities";
import { emptyServices, type Services } from "./services";
import { emptyPolicies, type PolicyState } from "./policies";
import { emptyCommunity, type CommunityState } from "./community";
import type { Tower } from "./estate";
import { NeighbourhoodMap, type NeighbourhoodSave } from "./neighbourhoods";
import { roadNetwork, sectionCells, type Section } from "./roads";

/**
 * State of a city the student builds from empty land: a square grid of cells,
 * a river, roads, painted zones and the lots that grow on them.
 * Pure data and rules, no rendering, so it can be tested and saved.
 */

export const GRID = 40;
export { CELL };

/** River columns (inclusive). Roads may cross them as bridges. */
export const RIVER = { x0: 26, x1: 28 };
/** Edge cells where roads leave the map toward the neighbouring towns. */
export const GATES = [
  { x: 0, z: 20, name: "서쪽 바깥 길" },
  { x: GRID - 1, z: 20, name: "동쪽 바깥 길" },
];
/** How far from a road (in cells, straight line) a zone may be painted. */
export const ZONE_DEPTH = 2;

export type Dir = 0 | 1 | 2 | 3; // 0 north (−z), 1 east (+x), 2 south (+z), 3 west (−x)
export const DIRS: readonly [number, number][] = [
  [0, -1],
  [1, 0],
  [0, 1],
  [-1, 0],
];

export interface Cell {
  water: boolean;
  road: boolean;
  /** Wide cross-sections running east-west and north-south. Both at a crossing. */
  x?: Section;
  z?: Section;
  zone: Zone | null;
  lot: number | null;
  facility: number | null;
  tree: boolean;
}

export type LotStage = "construction" | "built";

export interface Lot {
  id: number;
  zone: Zone;
  /** 1-based level the lot has (or is being built to). */
  level: number;
  /** Top-left cell. */
  x: number;
  z: number;
  size: 1 | 2;
  stage: LotStage;
  /** Construction progress 0..1. */
  progress: number;
  /** Game hours of construction left, and the total it started with. */
  buildLeft: number;
  buildTotal: number;
  /** Game hour the lot last finished building. */
  builtAt: number;
  seed: number;
  /** Households (residential), shops (commercial) or workers (industrial). */
  occupants: number;
  /** Rubbish bags waiting at the kerb (phase 3). */
  garbage?: number;
  /** Condition agreed at a rebuild meeting (phase 5). */
  rebuild?: "low" | "garden";
  tower?: Tower;
}

export const cellIndex = (x: number, z: number) => z * GRID + x;
export const inGrid = (x: number, z: number) => x >= 0 && z >= 0 && x < GRID && z < GRID;
/** World position (metres) of a cell centre. */
export const cellCentre = (x: number, z: number) => ({
  x: (x - GRID / 2 + 0.5) * CELL,
  z: (z - GRID / 2 + 0.5) * CELL,
});
export const worldToCell = (wx: number, wz: number) => ({
  x: Math.floor(wx / CELL + GRID / 2),
  z: Math.floor(wz / CELL + GRID / 2),
});

/** Highest level a single-cell lot reaches; the zone's last level needs 2×2 cells. */
export const singleMax = (zone: Zone) => ZONE_LEVELS[zone].length - 1;
export const zoneMax = (zone: Zone) => ZONE_LEVELS[zone].length;

/** Small deterministic random source for growth. */
export class Rng {
  constructor(public state: number) {}
  next() {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let t = this.state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
}

export class BuildCity {
  readonly cells: Cell[] = [];
  readonly lots = new Map<number, Lot>();
  nextLotId = 1;
  readonly facilities = new Map<number, Facility>();
  nextFacilityId = 1;
  /** Money for building and upkeep. There is no debt: without money nothing new is built. */
  budget = COSTS.start;
  /** True after a morning when upkeep could not be paid: facilities stop helping until it is. */
  unpaid = false;
  /** Rubbish, river, schools and street parking, refreshed every game hour (not saved). */
  services: Services = emptyServices();
  /** Last morning's taxes and upkeep, for the budget note. */
  lastIncome = 0;
  lastUpkeep = 0;
  /** Policies in force (phase 4). */
  policies: PolicyState = emptyPolicies();
  /** Trust, meetings, the residents' council and the participatory budget (phase 5). */
  community: CommunityState = emptyCommunity();
  private readonly villageMap: NeighbourhoodMap;
  get neighbourhoods() {
    this.villageMap.update(this);
    return this.villageMap;
  }
  /** Game time in hours since the city was founded (day 1, 07:00 = 7). */
  hours = 7;
  rng: Rng;
  /** Bumped whenever roads change, so derived data can be refreshed. */
  roadVersion = 0;
  private networkVersion = -1;
  private network!: ReturnType<typeof roadNetwork>;
  get roads() {
    if (this.networkVersion !== this.roadVersion) {
      this.network = roadNetwork(this);
      this.networkVersion = this.roadVersion;
    }
    return this.network;
  }
  /** Bumped whenever zones or lots change. */
  lotVersion = 0;
  private connected: Uint8Array | null = null;

  constructor(seed = 2026, neighbourhoods?: NeighbourhoodSave) {
    this.villageMap = new NeighbourhoodMap(neighbourhoods);
    this.rng = new Rng(seed);
    const trees = new Rng(seed ^ 0x9e3779b9);
    for (let z = 0; z < GRID; z++)
      for (let x = 0; x < GRID; x++) {
        const water = x >= RIVER.x0 && x <= RIVER.x1;
        this.cells.push({ water, road: false, zone: null, lot: null, facility: null, tree: !water && trees.next() < 0.12 });
      }
    // The outside roads at both edges and one bridge are there from the start.
    for (let x = 0; x <= 5; x++) this.setRoad(x, 20, true);
    for (let x = RIVER.x0 - 1; x <= RIVER.x1 + 1; x++) this.setRoad(x, 20, true);
    for (let x = GRID - 6; x < GRID; x++) this.setRoad(x, 20, true);
  }

  /** Cost of laying road on these cells (cells that already have road are free). */
  roadCost(cells: { x: number; z: number }[]) {
    let cost = 0;
    for (const c of cells) {
      const cell = this.cell(c.x, c.z);
      if (cell && !cell.road) cost += cell.water ? COSTS.bridge : COSTS.road;
    }
    return cost;
  }

  /** Call after changing cells directly (e.g. when loading a save). */
  markChanged() {
    this.roadVersion++;
    this.lotVersion++;
    this.connected = null;
  }

  cell(x: number, z: number): Cell | undefined {
    return inGrid(x, z) ? this.cells[cellIndex(x, z)] : undefined;
  }

  estateAt(x: number, z: number) {
    return this.community.redevelopments.find((s) => s.works && s.cells.includes(cellIndex(x, z)));
  }

  underDevelopment(x: number, z: number) {
    const w = this.estateAt(x, z)?.works;
    return !!w && w.phase !== "complete";
  }

  // ---------- roads ----------

  private setRoad(x: number, z: number, on: boolean) {
    const c = this.cells[cellIndex(x, z)];
    if (c.road === on) return;
    c.road = on;
    c.tree = false;
    if (on) {
      if (c.lot !== null) this.removeLot(c.lot);
      if (c.facility !== null) this.removeFacility(c.facility);
      c.zone = null;
    }
    this.roadVersion++;
    this.connected = null;
    if (!on) {
      this.policies.signals.delete(cellIndex(x, z));
      this.policies.patrols.delete(cellIndex(x, z));
    }
  }

  /** Only the representative cell of a crossing is a signal site. */
  isJunction(x: number, z: number) {
    if (!this.cell(x, z)?.road) return false;
    return (this.roads.links.get(cellIndex(x, z))?.length ?? 0) >= 3;
  }

  /** Drop signals left on cells that are no longer junctions after roads changed. */
  private pruneSignals() {
    for (const [i, mode] of [...this.policies.signals]) {
      const node = this.roads.nodes[i];
      this.policies.signals.delete(i);
      if ((this.roads.links.get(node)?.length ?? 0) >= 3) this.policies.signals.set(node, mode);
    }
  }

  /** Cells of a straight road from a to b along the longer axis. */
  static straightLine(ax: number, az: number, bx: number, bz: number) {
    const cells: { x: number; z: number }[] = [];
    if (Math.abs(bx - ax) >= Math.abs(bz - az)) {
      const s = Math.sign(bx - ax) || 1;
      for (let x = ax; x !== bx + s; x += s) cells.push({ x, z: az });
    } else {
      const s = Math.sign(bz - az);
      for (let z = az; z !== bz + s; z += s) cells.push({ x: ax, z });
    }
    return cells.filter((c) => inGrid(c.x, c.z));
  }

  /** Lay a straight road if the budget allows. Returns the number of new road cells. */
  placeRoad(ax: number, az: number, bx: number, bz: number) {
    const line = BuildCity.straightLine(ax, az, bx, bz);
    if (line.some(({ x, z }) => this.underDevelopment(x, z))) return 0;
    const cost = this.roadCost(line);
    if (cost > this.budget) return 0;
    const n = line.filter(({ x, z }) => !this.cell(x, z)!.road).length;
    if (n) this.applyRoad(line, [], cost);
    return n;
  }

  /** Commit the whole footprint together, after planning and any hearing. */
  applyRoad(cells: { x: number; z: number }[], sections: Section[], cost: number) {
    this.budget -= cost;
    for (const c of cells) this.setRoad(c.x, c.z, true);
    for (const s of sections) if (s.width > 1)
      for (const i of sectionCells(s)) this.cells[i][s.axis] = s;
    this.markChanged();
    this.community.rebuilds = this.community.rebuilds.filter((p) =>
      !cells.some(({x, z}) => x >= p.x && x <= p.x + 1 && z >= p.z && z <= p.z + 1));
    this.pruneSignals();
  }

  isGate(x: number, z: number) {
    return GATES.some((g) => g.x === x && g.z === z);
  }

  /** Road cells joined to a map-edge gate (so cars can reach the outside). */
  connectedRoads(): Uint8Array {
    if (this.connected) return this.connected;
    const seen = new Uint8Array(GRID * GRID);
    const queue: number[] = [];
    for (const g of GATES) {
      const i = cellIndex(g.x, g.z);
      if (this.cells[i].road) {
        seen[i] = 1;
        queue.push(i);
      }
    }
    while (queue.length) {
      const i = queue.pop()!;
      const x = i % GRID, z = (i / GRID) | 0;
      for (const [dx, dz] of DIRS) {
        const nx = x + dx, nz = z + dz;
        if (!inGrid(nx, nz)) continue;
        const j = cellIndex(nx, nz);
        if (!seen[j] && this.cells[j].road) {
          seen[j] = 1;
          queue.push(j);
        }
      }
    }
    this.connected = seen;
    return seen;
  }

  /**
   * The road cell a land cell uses to reach the street: an adjacent road, or a road
   * two cells away straight across a non-road land cell. Prefers connected roads.
   */
  accessRoad(x: number, z: number, maxDepth = ZONE_DEPTH): { x: number; z: number; dir: Dir; connected: boolean } | null {
    const conn = this.connectedRoads();
    let best: { x: number; z: number; dir: Dir; connected: boolean } | null = null;
    for (let depth = 1; depth <= maxDepth; depth++)
      for (let d = 0 as Dir; d < 4; d = (d + 1) as Dir) {
        const [dx, dz] = DIRS[d];
        const rx = x + dx * depth, rz = z + dz * depth;
        const r = this.cell(rx, rz);
        if (!r?.road) continue;
        let blocked = false;
        for (let k = 1; k < depth; k++) {
          const mid = this.cell(x + dx * k, z + dz * k)!;
          if (mid.water || mid.road) blocked = true;
        }
        if (blocked) continue;
        const connected = conn[cellIndex(rx, rz)] === 1;
        if (!best || (connected && !best.connected)) best = { x: rx, z: rz, dir: d, connected };
        if (best.connected) return best;
      }
    return best;
  }

  /** True when the cell touches a road: only such cells can hold a single-cell building. */
  frontsRoad(x: number, z: number) {
    return this.accessRoad(x, z, 1) !== null;
  }

  // ---------- zones ----------

  canZone(x: number, z: number) {
    const c = this.cell(x, z);
    return !!c && !c.water && !c.road && c.facility === null && !this.estateAt(x, z) && this.accessRoad(x, z) !== null;
  }

  /** Paint a zone over a rectangle. Cells already holding another zone's lot are kept. */
  paintZone(ax: number, az: number, bx: number, bz: number, zone: Zone) {
    let n = 0;
    for (let z = Math.min(az, bz); z <= Math.max(az, bz); z++)
      for (let x = Math.min(ax, bx); x <= Math.max(ax, bx); x++) {
        if (!this.canZone(x, z)) continue;
        const c = this.cells[cellIndex(x, z)];
        if (c.zone === zone) continue;
        if (c.lot !== null || c.facility !== null) continue;
        c.zone = zone;
        c.tree = false;
        n++;
      }
    if (n) this.lotVersion++;
    return n;
  }

  /** Erase a complete road cross-section, including both axes at a crossing. */
  clearFootprint(ax: number, az: number, bx: number, bz: number) {
    const indices = new Set<number>();
    for (let z = Math.min(az, bz); z <= Math.max(az, bz); z++)
      for (let x = Math.min(ax, bx); x <= Math.max(ax, bx); x++)
        if (inGrid(x, z)) indices.add(cellIndex(x, z));
    for (const i of indices)
      for (const s of [this.cells[i].x, this.cells[i].z])
        if (s) for (const j of sectionCells(s)) indices.add(j);
    return [...indices].map((i) => ({ x: i % GRID, z: Math.floor(i / GRID) }));
  }

  /** Remove roads, zones and buildings in a rectangle. The starting roads at the gates stay. */
  clearArea(ax: number, az: number, bx: number, bz: number) {
    let n = 0;
    for (const { x, z } of this.clearFootprint(ax, az, bx, bz)) {
      if (this.underDevelopment(x, z)) continue;
      const c = this.cells[cellIndex(x, z)];
      delete c.x;
      delete c.z;
      if (c.lot !== null) {
        this.removeLot(c.lot);
        n++;
      }
      if (c.facility !== null) {
        this.removeFacility(c.facility);
        n++;
      }
      if (c.zone) {
        c.zone = null;
        n++;
      }
      if (c.road && !this.isGate(x, z)) {
        this.setRoad(x, z, false);
        n++;
      }
    }
    if (n) this.lotVersion++;
    this.pruneSignals();
    return n;
  }

  // ---------- facilities ----------

  facilityCells(f: { x: number; z: number; size: number }) {
    const out: { x: number; z: number }[] = [];
    for (let dz = 0; dz < f.size; dz++) for (let dx = 0; dx < f.size; dx++) out.push({ x: f.x + dx, z: f.z + dz });
    return out;
  }

  /** Whether a facility fits with its top-left cell at x/z, and why not. */
  canPlaceFacility(kind: FacilityKind, x: number, z: number): { ok: boolean; reason?: string } {
    const t = FACILITY_TYPES[kind];
    let touchesRoad = false, touchesWater = false;
    for (const c of this.facilityCells({ x, z, size: t.size })) {
      const cell = this.cell(c.x, c.z);
      if (!cell) return { ok: false, reason: "지도 밖이에요" };
      if (this.estateAt(c.x, c.z)) return { ok: false, reason: "아파트 단지 안이에요" };
      if (cell.water) return { ok: false, reason: "강 위에는 지을 수 없어요" };
      if (cell.road) return { ok: false, reason: "길 위에는 지을 수 없어요" };
      if (cell.lot !== null || cell.facility !== null) return { ok: false, reason: "이미 건물이 있어요" };
      for (const [dx, dz] of DIRS) {
        const n = this.cell(c.x + dx, c.z + dz);
        if (n?.road) touchesRoad = true;
        if (n?.water && !n.road) touchesWater = true;
      }
    }
    if (!touchesRoad) return { ok: false, reason: "길에 붙어 있어야 해요" };
    if (t.nearWater && !touchesWater) return { ok: false, reason: "강가에 지어야 해요" };
    if (t.cost > this.budget) return { ok: false, reason: "예산이 부족해요" };
    return { ok: true };
  }

  placeFacility(kind: FacilityKind, x: number, z: number): Facility | null {
    if (!this.canPlaceFacility(kind, x, z).ok) return null;
    const t = FACILITY_TYPES[kind];
    this.budget -= t.cost;
    const f: Facility = { id: this.nextFacilityId++, kind, x, z, size: t.size, seed: cellIndex(x, z) * 17 + this.nextFacilityId };
    this.facilities.set(f.id, f);
    for (const c of this.facilityCells(f)) {
      const cell = this.cells[cellIndex(c.x, c.z)];
      cell.facility = f.id;
      cell.zone = null;
      cell.tree = false;
    }
    this.lotVersion++;
    return f;
  }

  removeFacility(id: number) {
    const f = this.facilities.get(id);
    if (!f) return;
    for (const c of this.facilityCells(f)) this.cells[cellIndex(c.x, c.z)].facility = null;
    this.facilities.delete(id);
    this.policies.classes.delete(id);
    this.community.councils.delete(id);
    this.community.activities = this.community.activities.filter((a) => a.council !== id);
    this.lotVersion++;
  }

  /** Road a facility faces. */
  facilityAccess(f: Facility) {
    for (const c of this.facilityCells(f)) {
      const a = this.accessRoad(c.x, c.z, 1);
      if (a) return a;
    }
    return null;
  }

  facilityCentre(f: Facility) {
    const a = cellCentre(f.x, f.z);
    const off = ((f.size - 1) * CELL) / 2;
    return { x: a.x + off, z: a.z + off };
  }

  // ---------- lots ----------

  lotCells(lot: Lot) {
    const out: { x: number; z: number }[] = [];
    for (let dz = 0; dz < lot.size; dz++) for (let dx = 0; dx < lot.size; dx++) out.push({ x: lot.x + dx, z: lot.z + dz });
    return out;
  }

  addLot(zone: Zone, x: number, z: number, size: 1 | 2, level: number, hoursToBuild: number, occupants = 0): Lot {
    const lot: Lot = {
      id: this.nextLotId++,
      zone,
      level,
      x,
      z,
      size,
      stage: "construction",
      progress: 0,
      buildLeft: hoursToBuild,
      buildTotal: hoursToBuild,
      builtAt: this.hours,
      seed: cellIndex(x, z) * 31 + this.nextLotId,
      occupants,
    };
    this.lots.set(lot.id, lot);
    for (const c of this.lotCells(lot)) {
      const cell = this.cells[cellIndex(c.x, c.z)];
      cell.lot = lot.id;
      cell.zone = zone;
      cell.tree = false;
      if (cell.facility !== null) this.removeFacility(cell.facility);
    }
    this.lotVersion++;
    return lot;
  }

  removeLot(id: number) {
    const lot = this.lots.get(id);
    if (!lot) return;
    for (const c of this.lotCells(lot)) this.cells[cellIndex(c.x, c.z)].lot = null;
    this.lots.delete(id);
    this.lotVersion++;
  }

  /** Road a lot faces and reaches the street through (its first cell with access). */
  lotAccess(lot: Lot) {
    if (lot.tower && lot.tower.gate >= 0) {
      const { gate, dir } = lot.tower;
      const [dx, dz] = DIRS[dir];
      const x = gate % GRID + dx, z = Math.floor(gate / GRID) + dz;
      if (this.cell(x, z)?.road && this.connectedRoads()[cellIndex(x, z)] && this.cells[gate]?.zone === "residential")
        return { x, z, dir, connected: true };
    }
    let best: ReturnType<BuildCity["accessRoad"]> = null;
    for (const c of this.lotCells(lot)) {
      const a = this.accessRoad(c.x, c.z);
      if (a && (!best || (a.connected && !best.connected))) best = a;
      if (best?.connected) break;
    }
    return best;
  }

  /** Centre of a lot in world metres. */
  lotCentre(lot: Lot) {
    const a = cellCentre(lot.x, lot.z);
    const off = ((lot.size - 1) * CELL) / 2;
    return { x: a.x + off, z: a.z + off };
  }
}
