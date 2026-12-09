import { BuildCity, CELL, DIRS, GATES, GRID, Rng, cellCentre, cellIndex, inGrid } from "./city";
import { activityAt } from "./community";
import { SIGNAL_CLEAR, SIGNAL_CYCLE, SIGNAL_SPLIT, type SignalMode } from "./policies";

/**
 * Commuter traffic for the build-mode prototype: cars drive the student's roads
 * between homes, jobs, shops and the map-edge gates, keeping to the right lane
 * and queueing behind the car ahead. Junctions without signals let one side in at a time;
 * signals (a phase 4 policy) let the two opposite sides of one road go together.
 */

export type CarKind = 0 | 1 | 2 | 3; // 0 car, 1 taxi/van, 2 delivery truck, 3 town bus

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
  /** Junction cell this car holds a turn in (-1 none) and its index along the path. */
  inside: number;
  insideIdx: number;
  /** Driving seconds this car has been standing still, and on the road. */
  still: number;
  age: number;
  /** Driving seconds the trip would take on empty roads. */
  free: number;
}

interface Junction {
  occ: Set<Car>;
  /** Cell the current occupants came from; cars from the same side may follow in. */
  from: number;
  /** Since when (driving seconds) each approach has had a car waiting at the stop line. */
  waits: Map<number, number>;
}

const LANE = 1.8;
const VMAX = 11;
const GAP_STOP = 6.5;
const GAP_FREE = 15;
export const MAX_CARS = 360;
/**
 * A game hour lasts only seconds while a drive across town takes several game hours of
 * driving time, so one car on screen stands for several trips. This keeps the number of
 * cars on the road close to what the town would really have, and still grows with it.
 */
export const CAR_SHARE = 0.3;
/** Share of car trips still made by car when the town bus runs. */
export const BUS_SHARE = 0.7;
/**
 * A car that stands still this long (driving seconds, about three game hours) gives up and
 * takes another way home. Queues around a block can otherwise lock each other for good.
 */
export const GIVE_UP = 30;

interface Place {
  road: number;
  n: number;
  /** 0..1 strength of a "walk instead of drive" activity around this home. */
  walk?: number;
}

export class Traffic {
  cars: Car[] = [];
  /** Share of stopped cars per road cell (0..1), smoothed; read by satisfaction. */
  congestion = new Float32Array(GRID * GRID);
  /** Most stopped cars seen on each road cell during the current hour (for problem checks). */
  hourPeak = new Float32Array(GRID * GRID);
  /** Cars that gave up in a jam this hour (for problem facts). */
  gaveUp = 0;
  /** Trips given up last hour because they could not set off for two hours. */
  dropped = 0;
  /** Stopped car-seconds per road cell this hour: where people wait longest. */
  hourWait = new Float32Array(GRID * GRID);
  /** Trips finished this hour: driving time taken and the time they would take on empty roads. */
  hourTrip = { taken: 0, free: 0, count: 0 };
  /** Speed cap (m/s) per road cell, e.g. where parked cars narrow the road; 0 = none. */
  slow = new Float32Array(GRID * GRID);
  private junctions = new Map<number, Junction>();
  private isJunction = new Uint8Array(GRID * GRID);
  private clock = 0;
  private queue: { at: number; from: number; to: number; kind: CarKind; hour: number }[] = [];
  private paths = new Map<string, number[] | null>();
  private roadVersion = -1;
  private rng = new Rng(4242);
  /** Signal timing by junction cell, read from the city's policies. */
  private signals: Map<number, SignalMode> = new Map();

  /** Schedule the trips of one game hour (`hour` = hour of day 0..23). */
  planHour(city: BuildCity, hour: number) {
    this.syncRoads(city);
    // trips left over from the last hour leave as soon as there is room; older ones are given up
    // (those people went another time or another way), so a jam cannot pile up for days
    const before = this.queue.length;
    this.queue = this.queue.filter((q) => q.hour >= city.hours - 1);
    this.dropped = before - this.queue.length;
    for (const q of this.queue) q.at = 0;
    this.hourPeak.fill(0);
    this.hourWait.fill(0);
    // a trip that never set off counts as one that took four times as long
    this.hourTrip = { taken: this.dropped * 60, free: this.dropped * 15, count: this.dropped };
    this.gaveUp = 0;
    const homes: Place[] = [], jobs: Place[] = [], shops: Place[] = [], works: Place[] = [];
    for (const lot of city.lots.values()) {
      if (lot.occupants <= 0) continue;
      const a = city.lotAccess(lot);
      if (!a?.connected) continue;
      const p: Place = { road: cellIndex(a.x, a.z), n: lot.occupants };
      if (lot.zone === "residential") homes.push({ ...p, walk: activityAt(city, "walking", { x: lot.x + (lot.size - 1) / 2, z: lot.z + (lot.size - 1) / 2 }) });
      else {
        jobs.push({ road: p.road, n: lot.zone === "commercial" ? p.n * 4 : p.n });
        (lot.zone === "commercial" ? shops : works).push(p);
      }
    }
    const gates = GATES.map((g) => cellIndex(g.x, g.z)).filter((i) => city.cells[i].road);
    const households = homes.reduce((s, h) => s + h.n, 0);
    const trips: { from: number; to: number; kind: CarKind }[] = [];
    const pickPlace = (list: Place[]) => {
      const total = list.reduce((s, p) => s + p.n, 0);
      let r = this.rng.next() * total;
      for (const p of list) if ((r -= p.n) <= 0) return p;
      return list[list.length - 1];
    };
    const pick = (list: Place[]) => pickPlace(list)?.road;
    /** A home for a trip, or undefined when its people walk this time (residents' activity). */
    const home = (share: number) => {
      const h = pickPlace(homes);
      return h && h.walk && this.rng.next() < h.walk * share ? undefined : h?.road;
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
      for (let i = 0; i < Math.round(households * commute); i++) trips.push({ from: home(0.2)!, to: workplace(), kind: 0 });
      for (let i = 0; i < Math.round(households * back); i++) trips.push({ from: workplace(), to: home(0.2)!, kind: 0 });
      if (shops.length)
        for (let i = 0; i < Math.round(households * shopping); i++) {
          const from = home(0.5)!, shop = pick(shops)!;
          trips.push(this.rng.next() < 0.5 ? { from, to: shop, kind: 1 } : { from: shop, to: from, kind: 1 });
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
    const buses: typeof trips = [];
    // the town bus runs between homes and workplaces all day (not thinned like cars)
    const busOn = city.policies.bus && !city.unpaid;
    if (busOn && homes.length && jobs.length && hour >= 6 && hour <= 21)
      for (let i = 0; i < 2; i++) {
        const home = pick(homes)!, job = pick(jobs)!;
        buses.push(i % 2 ? { from: home, to: job, kind: 3 } : { from: job, to: home, kind: 3 });
      }
    for (const trip of buses) if (trip.from !== trip.to) this.queue.push({ ...trip, at: this.rng.next(), hour: city.hours });
    // with the town bus some people leave the car at home (deliveries still drive)
    const bus = busOn ? BUS_SHARE : 1;
    for (const trip of trips)
      if (trip.from !== undefined && trip.to !== undefined && trip.from !== trip.to && this.rng.next() < CAR_SHARE * (trip.kind < 2 ? bus : 1))
        this.queue.push({ ...trip, at: this.rng.next(), hour: city.hours });
    this.queue.sort((a, b) => a.at - b.at);
  }

  private syncRoads(city: BuildCity) {
    if (this.roadVersion === city.roadVersion) return;
    this.roadVersion = city.roadVersion;
    this.paths.clear();
    // drop cars whose road was removed
    this.cars = this.cars.filter((c) => c.cells.every((i) => city.cells[i].road));
    // junctions: road cells joined to three or four roads
    this.isJunction.fill(0);
    for (let i = 0; i < GRID * GRID; i++) {
      if (!city.cells[i].road) continue;
      const x = i % GRID, z = (i / GRID) | 0;
      let n = 0;
      for (const [dx, dz] of DIRS) if (city.cell(x + dx, z + dz)?.road) n++;
      if (n >= 3) this.isJunction[i] = 1;
    }
    this.junctions.clear();
    for (const c of this.cars) c.inside = c.insideIdx = -1;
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
    this.signals = city.policies.signals;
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
      let length = 0;
      for (let k = 1; k < pts.length; k++) length += Math.hypot(pts[k].x - pts[k - 1].x, pts[k].z - pts[k - 1].z);
      // a short wait at junctions is part of an ordinary trip
      const free = length / VMAX + 2;
      this.cars.push({ pts, cells: path, seg: 0, t: 0, v: 0, kind: trip.kind, x: pts[0].x, z: pts[0].z, heading: 0, inside: -1, insideIdx: -1, still: 0, age: 0, free });
    }
    // big time steps are split so queues stay stable at high speed
    const steps = Math.max(1, Math.ceil(dt / 0.12));
    for (let i = 0; i < steps; i++) this.move(dt / steps);
  }

  private junction(cell: number) {
    let j = this.junctions.get(cell);
    if (!j) this.junctions.set(cell, (j = { occ: new Set(), from: -1, waits: new Map() }));
    return j;
  }

  /**
   * May this car enter the junction ahead? One approach side at a time (cars from the same side
   * may follow each other in), the side waiting longest goes next, and nobody enters unless
   * there is room to leave on the other side (no blocking the box).
   */
  private admit(c: Car, bySeg: Map<string, Car[]>): "ok" | "exit" | "turn" {
    const J = c.cells[c.seg + 1], from = c.cells[c.seg];
    const j = this.junction(J);
    const exit = c.cells[c.seg + 2];
    if (exit !== undefined) {
      const out = bySeg.get(`${J}>${exit}`);
      if (out?.length && out[out.length - 1].t < GAP_STOP + 2) return "exit";
    }
    if (this.signals.has(J)) {
      const axis = from % GRID !== J % GRID ? "x" : "z";
      if (this.signalGreen(J) !== axis || j.occ.size >= 6) return "turn";
      j.occ.add(c);
      c.inside = J;
      c.insideIdx = c.seg + 1;
      return "ok";
    }
    let oldest = from, oldestSince = j.waits.get(from) ?? this.clock;
    for (const [side, since] of j.waits) if (since < oldestSince) (oldest = side), (oldestSince = since);
    if (j.occ.size === 0) {
      if (oldest !== from && this.clock - oldestSince > 0.5) return "turn";
    } else {
      if (j.from !== from || j.occ.size >= 4) return "turn";
      if (oldest !== from && this.clock - oldestSince > 4) return "turn"; // let the other side go
    }
    j.occ.add(c);
    j.from = from;
    j.waits.delete(from);
    c.inside = J;
    c.insideIdx = c.seg + 1;
    return "ok";
  }

  /** Which road has the green light at a signalled junction now: "x" east–west, "z" north–south, null all red. */
  signalGreen(cell: number): "x" | "z" | null {
    const mode = this.signals.get(cell);
    if (mode === undefined) return null;
    const t = (this.clock + (cell % 7) * 1.3) % SIGNAL_CYCLE; // neighbouring signals are not in step
    const gx = SIGNAL_CYCLE * SIGNAL_SPLIT[mode];
    if (t < gx - SIGNAL_CLEAR) return "x";
    if (t >= gx && t < SIGNAL_CYCLE - SIGNAL_CLEAR) return "z";
    return null;
  }

  hasSignal(cell: number) {
    return this.signals.has(cell);
  }

  private release(c: Car) {
    if (c.inside < 0) return;
    this.junctions.get(c.inside)?.occ.delete(c);
    c.inside = c.insideIdx = -1;
  }

  private move(dt: number) {
    this.clock += dt;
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
    const waitingSeen = new Set<string>();
    for (const c of this.cars) {
      const list = bySeg.get(key(c, c.seg))!;
      const idx = list.indexOf(c);
      let gap = Infinity;
      if (idx > 0) gap = list[idx - 1].t - c.t;
      else if (c.seg + 1 < c.pts.length - 1) {
        const next = bySeg.get(key(c, c.seg + 1));
        if (next?.length) gap = segLen(c, c.seg) - c.t + next[next.length - 1].t;
      }
      // stop line before a junction we have not been let into
      const L0 = segLen(c, c.seg);
      const J = c.cells[c.seg + 1];
      if (this.isJunction[J] && c.inside !== J && c.seg + 1 < c.cells.length - 1) {
        const line = L0 / 2 - 2.5 - c.t;
        // only the first car in the lane asks (or one following a car already let in)
        const ahead = idx > 0 ? list[idx - 1] : null;
        const mayAsk = !ahead || ahead.inside === J;
        const answer = line < 20 && mayAsk ? this.admit(c, bySeg) : line < 20 ? "turn" : "ok";
        if (answer !== "ok") {
          gap = Math.min(gap, line + GAP_STOP);
          // a car stuck for lack of room ahead does not hold up the other sides
          if (line < 4 && mayAsk && answer === "turn") {
            const j = this.junction(J);
            if (!j.waits.has(c.cells[c.seg])) j.waits.set(c.cells[c.seg], this.clock);
            waitingSeen.add(`${J}:${c.cells[c.seg]}`);
          }
        }
      }
      let target = gap <= GAP_STOP ? 0 : gap >= GAP_FREE ? VMAX : (VMAX * (gap - GAP_STOP)) / (GAP_FREE - GAP_STOP);
      const here = c.t < L0 / 2 ? c.cells[c.seg] : J;
      if (this.slow[here] > 0) target = Math.min(target, this.slow[here]);
      c.v += Math.max(-8 * dt, Math.min(3 * dt, target - c.v));
      c.still = c.v < 0.5 ? c.still + dt : 0;
      c.age += dt;
      if (c.still > GIVE_UP) {
        done.add(c);
        this.gaveUp++;
        // the trip still took at least this long
        this.hourTrip.taken += c.age * 1.5;
        this.hourTrip.free += c.free;
        this.hourTrip.count++;
        this.release(c);
        continue;
      }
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
      if (done.has(c)) {
        this.hourTrip.taken += c.age;
        this.hourTrip.free += c.free;
        this.hourTrip.count++;
        this.release(c);
        continue;
      }
      const a = c.pts[c.seg], b = c.pts[c.seg + 1];
      const L = segLen(c, c.seg) || 1;
      const pathIdx = c.t < L / 2 ? c.seg : c.seg + 1;
      if (c.inside >= 0 && pathIdx > c.insideIdx) this.release(c);
      c.x = a.x + ((b.x - a.x) * c.t) / L;
      c.z = a.z + ((b.z - a.z) * c.t) / L;
      c.heading = Math.atan2(b.x - a.x, b.z - a.z);
      const cell = c.t < L / 2 ? c.cells[c.seg] : c.cells[c.seg + 1];
      present[cell]++;
      if (c.v < 1) stopped[cell]++;
    }
    if (done.size) this.cars = this.cars.filter((c) => !done.has(c));
    // forget approaches where nobody is waiting any more
    for (const [cell, j] of this.junctions) for (const side of j.waits.keys()) if (!waitingSeen.has(`${cell}:${side}`)) j.waits.delete(side);
    const k = Math.min(1, dt / 20);
    for (let i = 0; i < this.congestion.length; i++) {
      const jam = present[i] ? Math.min(1, stopped[i] / 3) : 0;
      this.congestion[i] += (jam - this.congestion[i]) * k;
      if (stopped[i] > this.hourPeak[i]) this.hourPeak[i] = stopped[i];
      this.hourWait[i] += stopped[i] * dt;
    }
  }
}

export { CELL };
