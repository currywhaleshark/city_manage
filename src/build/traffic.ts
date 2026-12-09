import { BuildCity, CELL, DIRS, GATES, GRID, Rng, cellCentre, cellIndex, inGrid } from "./city";

/**
 * Commuter traffic for the build-mode prototype: cars drive the student's roads
 * between homes, jobs, shops and the map-edge gates, keeping to the right lane
 * and queueing behind the car ahead. Intersections have no signals yet.
 * Phase 3 replaces this with the shared IDM/junction engine for traffic problems.
 */

export type CarKind = 0 | 1 | 2; // 0 car, 1 taxi/van, 2 delivery truck

export interface Car {
  /** Polyline in world metres along the right lane. */
  pts: { x: number; z: number }[];
  /** Road cell under each polyline point. */
  cells: number[];
  seg: number;
  t: number;
  v: number;
  kind: CarKind;
  x: number;
  z: number;
  heading: number;
}

const LANE = 1.8;
const VMAX = 11;
const GAP_STOP = 6.5;
const GAP_FREE = 15;
export const MAX_CARS = 260;
/** Cars spawned per game hour at most; above this one car stands for several trips. */
const HOURLY_CAR_BUDGET = 90;

interface Place {
  road: number;
  n: number;
}

export class Traffic {
  cars: Car[] = [];
  /** Share of stopped cars per road cell (0..1), smoothed; read by satisfaction. */
  congestion = new Float32Array(GRID * GRID);
  private queue: { at: number; from: number; to: number; kind: CarKind }[] = [];
  private paths = new Map<string, number[] | null>();
  private roadVersion = -1;
  private rng = new Rng(4242);

  /** Schedule the trips of one game hour (`hour` = hour of day 0..23). */
  planHour(city: BuildCity, hour: number) {
    this.syncRoads(city);
    // trips left over from the last hour leave as soon as there is room
    for (const q of this.queue) q.at = 0;
    const homes: Place[] = [], jobs: Place[] = [], shops: Place[] = [], works: Place[] = [];
    for (const lot of city.lots.values()) {
      if (lot.occupants <= 0) continue;
      const a = city.lotAccess(lot);
      if (!a?.connected) continue;
      const p = { road: cellIndex(a.x, a.z), n: lot.occupants };
      if (lot.zone === "residential") homes.push(p);
      else {
        jobs.push({ road: p.road, n: lot.zone === "commercial" ? p.n * 4 : p.n });
        (lot.zone === "commercial" ? shops : works).push(p);
      }
    }
    const gates = GATES.map((g) => cellIndex(g.x, g.z)).filter((i) => city.cells[i].road);
    const households = homes.reduce((s, h) => s + h.n, 0);
    const trips: { from: number; to: number; kind: CarKind }[] = [];
    const pick = (list: Place[]) => {
      const total = list.reduce((s, p) => s + p.n, 0);
      let r = this.rng.next() * total;
      for (const p of list) if ((r -= p.n) <= 0) return p.road;
      return list[list.length - 1]?.road;
    };
    const workplace = () => {
      const local = jobs.reduce((s, j) => s + j.n, 0);
      // people who find no job in town commute to the neighbouring towns
      if (!local || this.rng.next() > local / Math.max(local, households)) return gates[Math.floor(this.rng.next() * gates.length)];
      return pick(jobs);
    };
    const commute = hour === 7 || hour === 8 ? 0.45 : hour === 6 || hour === 9 ? 0.1 : 0;
    const back = hour === 17 || hour === 18 ? 0.45 : hour === 16 || hour === 19 ? 0.1 : 0;
    const shopping = hour >= 10 && hour <= 20 ? 0.05 : 0;
    if (homes.length && gates.length) {
      for (let i = 0; i < Math.round(households * commute); i++) trips.push({ from: pick(homes)!, to: workplace(), kind: 0 });
      for (let i = 0; i < Math.round(households * back); i++) trips.push({ from: workplace(), to: pick(homes)!, kind: 0 });
      if (shops.length)
        for (let i = 0; i < Math.round(households * shopping); i++) {
          const home = pick(homes)!, shop = pick(shops)!;
          trips.push(this.rng.next() < 0.5 ? { from: home, to: shop, kind: 1 } : { from: shop, to: home, kind: 1 });
        }
    }
    // deliveries: works (or the outside) to shops during the day
    if (shops.length && gates.length && hour >= 8 && hour <= 18)
      for (let i = 0; i < Math.ceil(shops.length * 0.25); i++)
        trips.push({ from: works.length ? pick(works)! : gates[Math.floor(this.rng.next() * gates.length)], to: pick(shops)!, kind: 2 });
    // a little through traffic between the two gates, so the outside road is alive
    if (gates.length > 1 && hour >= 6 && hour <= 21) {
      const n = this.rng.next() < 0.6 ? 1 : 0;
      for (let i = 0; i < n; i++) trips.push(this.rng.next() < 0.5 ? { from: gates[0], to: gates[1], kind: 2 } : { from: gates[1], to: gates[0], kind: 0 });
    }
    const keep = Math.min(1, HOURLY_CAR_BUDGET / Math.max(1, trips.length));
    for (const trip of trips)
      if (trip.from !== undefined && trip.to !== undefined && trip.from !== trip.to && this.rng.next() < keep)
        this.queue.push({ ...trip, at: this.rng.next() });
    this.queue.sort((a, b) => a.at - b.at);
  }

  private syncRoads(city: BuildCity) {
    if (this.roadVersion === city.roadVersion) return;
    this.roadVersion = city.roadVersion;
    this.paths.clear();
    // drop cars whose road was removed
    this.cars = this.cars.filter((c) => c.cells.every((i) => city.cells[i].road));
  }

  private path(city: BuildCity, from: number, to: number): number[] | null {
    const key = `${from}>${to}`;
    if (this.paths.has(key)) return this.paths.get(key)!;
    const prev = new Int32Array(GRID * GRID).fill(-1);
    prev[from] = from;
    const queue = [from];
    for (let qi = 0; qi < queue.length && prev[to] === -1; qi++) {
      const i = queue[qi];
      const x = i % GRID, z = (i / GRID) | 0;
      for (const [dx, dz] of DIRS) {
        const nx = x + dx, nz = z + dz;
        if (!inGrid(nx, nz)) continue;
        const j = cellIndex(nx, nz);
        if (prev[j] === -1 && city.cells[j].road) {
          prev[j] = i;
          queue.push(j);
        }
      }
    }
    let result: number[] | null = null;
    if (prev[to] !== -1) {
      result = [to];
      while (result[result.length - 1] !== from) result.push(prev[result[result.length - 1]]);
      result.reverse();
    }
    if (this.paths.size > 4000) this.paths.clear();
    this.paths.set(key, result);
    return result;
  }

  /** Right-lane polyline through the centres of a path of road cells. */
  private lane(path: number[]) {
    const pts: { x: number; z: number }[] = [];
    const dirOf = (a: number, b: number) => [(b % GRID) - (a % GRID), ((b / GRID) | 0) - ((a / GRID) | 0)];
    const right = ([dx, dz]: number[]) => [-dz, dx];
    for (let k = 0; k < path.length; k++) {
      const c = cellCentre(path[k] % GRID, (path[k] / GRID) | 0);
      const din = k > 0 ? dirOf(path[k - 1], path[k]) : null;
      const dout = k < path.length - 1 ? dirOf(path[k], path[k + 1]) : null;
      let ox = 0, oz = 0;
      if (din && dout && (din[0] !== dout[0] || din[1] !== dout[1])) {
        const r1 = right(din), r2 = right(dout);
        ox = (r1[0] + r2[0]) * LANE;
        oz = (r1[1] + r2[1]) * LANE;
      } else {
        const r = right((din ?? dout)!);
        ox = r[0] * LANE;
        oz = r[1] * LANE;
      }
      pts.push({ x: c.x + ox, z: c.z + oz });
    }
    // start and end at the kerb of the first/last cell rather than its middle
    return pts;
  }

  /** Advance traffic by `dt` seconds of driving time; `hourFraction` is how far into the hour we are. */
  step(city: BuildCity, dt: number, hourFraction: number) {
    this.syncRoads(city);
    while (this.queue.length && this.queue[0].at <= hourFraction && this.cars.length < MAX_CARS) {
      const trip = this.queue.shift()!;
      const path = this.path(city, trip.from, trip.to);
      if (!path || path.length < 2) continue;
      const pts = this.lane(path);
      // do not spawn on top of a waiting car
      if (this.cars.some((c) => Math.hypot(c.x - pts[0].x, c.z - pts[0].z) < GAP_STOP)) {
        trip.at = hourFraction + 0.02;
        this.queue.push(trip);
        this.queue.sort((a, b) => a.at - b.at);
        break;
      }
      this.cars.push({ pts, cells: path, seg: 0, t: 0, v: 0, kind: trip.kind, x: pts[0].x, z: pts[0].z, heading: 0 });
    }

    // group cars by the directed cell segment they are on, sorted by progress
    const bySeg = new Map<string, Car[]>();
    const key = (c: Car, seg: number) => `${c.cells[seg]}>${c.cells[seg + 1]}`;
    for (const c of this.cars) {
      const k = key(c, c.seg);
      let list = bySeg.get(k);
      if (!list) bySeg.set(k, (list = []));
      list.push(c);
    }
    for (const list of bySeg.values()) list.sort((a, b) => b.t - a.t);
    const segLen = (c: Car, s: number) => Math.hypot(c.pts[s + 1].x - c.pts[s].x, c.pts[s + 1].z - c.pts[s].z);

    const stopped = new Float32Array(GRID * GRID);
    const present = new Float32Array(GRID * GRID);
    const done = new Set<Car>();
    for (const c of this.cars) {
      const list = bySeg.get(key(c, c.seg))!;
      const idx = list.indexOf(c);
      let gap = Infinity;
      if (idx > 0) gap = list[idx - 1].t - c.t;
      else if (c.seg + 1 < c.pts.length - 1) {
        const next = bySeg.get(key(c, c.seg + 1));
        if (next?.length) gap = segLen(c, c.seg) - c.t + next[next.length - 1].t;
      }
      const target = gap <= GAP_STOP ? 0 : gap >= GAP_FREE ? VMAX : (VMAX * (gap - GAP_STOP)) / (GAP_FREE - GAP_STOP);
      c.v += Math.max(-8 * dt, Math.min(3 * dt, target - c.v));
      let move = c.v * dt;
      while (move > 0) {
        const L = segLen(c, c.seg);
        if (c.t + move < L) {
          c.t += move;
          move = 0;
        } else {
          move -= L - c.t;
          c.seg++;
          c.t = 0;
          if (c.seg >= c.pts.length - 1) {
            done.add(c);
            break;
          }
        }
      }
      if (done.has(c)) continue;
      const a = c.pts[c.seg], b = c.pts[c.seg + 1];
      const L = segLen(c, c.seg) || 1;
      c.x = a.x + ((b.x - a.x) * c.t) / L;
      c.z = a.z + ((b.z - a.z) * c.t) / L;
      c.heading = Math.atan2(b.x - a.x, b.z - a.z);
      const cell = c.t < L / 2 ? c.cells[c.seg] : c.cells[c.seg + 1];
      present[cell]++;
      if (c.v < 1) stopped[cell]++;
    }
    if (done.size) this.cars = this.cars.filter((c) => !done.has(c));
    const k = Math.min(1, dt / 20);
    for (let i = 0; i < this.congestion.length; i++) {
      const jam = present[i] ? Math.min(1, stopped[i] / 3) : 0;
      this.congestion[i] += (jam - this.congestion[i]) * k;
    }
  }
}

export { CELL };
