import { BuildCity, CELL, GATES, GRID, Rng, cellCentre, cellIndex } from "./city";
import { activityAt } from "./community";
import { FootTraffic } from "./pedestrians";
import { lanePitch, lanesPerDirection, STOP_BAR, turnFrom, type Approach, type Axis, type Turn } from "./roads";
import { SIGNAL_CLEAR, SIGNAL_CYCLE, SIGNAL_LEFT, SIGNAL_SPLIT, type SignalMode } from "./policies";

/**
 * Commuter traffic for the build-mode prototype: cars drive the student's roads
 * between homes, jobs, shops and the map-edge gates, keeping to the right lane
 * and queueing behind the car ahead. Junctions without signals let one side in at a time;
 * signals (a phase 4 policy) let the two opposite sides of one road go together.
 */

export type CarKind = 0 | 1 | 2 | 3; // 0 car, 1 taxi/van, 2 delivery truck, 3 town bus

// From the vehicle origin to its nose, including clearance at a stop bar.
const FRONT = [2.7, 2.8, 3.8, 5.2];
interface Crossing {
  index: number;
  turn: Turn;
  /** Distances along the full route, independent of the adjacent tile size. */
  bar: number;
  exit: number;
  radius: number;
}

export interface Car {
  /** Polyline in world metres along the right lane. */
  pts: { x: number; z: number }[];
  distance: number[];
  crossings: Crossing[];
  /** Road cell under each polyline point. */
  cells: number[];
  /** Direction and lane of each segment, used for following distance. */
  lanes: string[];
  laneChoice: number;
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

interface SignalPhase {
  axis: Axis;
  left: boolean;
  greenUntil: number;
  /** Recomputed from vehicles near the stop bar every simulation step. */
  requested: Set<Axis>;
}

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
  readonly pedestrians = new FootTraffic();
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
  private phases = new Map<number, SignalPhase>();
  private isJunction = new Uint8Array(GRID * GRID);
  private clock = 0;
  private queue: { at: number; from: number; to: number; kind: CarKind; hour: number }[] = [];
  private paths = new Map<string, number[] | null>();
  private roadVersion = -1;
  private nextLane = 0;
  private eastWest!: (from: number, to: number) => boolean;
  private rng = new Rng(4242);
  /** Signal timing by junction cell, read from the city's policies. */
  private signals: Map<number, SignalMode> = new Map();

  /** Schedule the trips of one game hour (`hour` = hour of day 0..23). */
  planHour(city: BuildCity, hour: number) {
    this.syncRoads(city);
    this.pedestrians.planHour(city, hour);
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
    const { nodes, links } = city.roads;
    this.eastWest = city.roads.eastWest;
    this.cars = this.cars.filter((c) => {
      const path = c.cells.map((i) => nodes[i]);
      if (path.some((i, k) => i < 0 || (k > 0 && !links.get(i)?.includes(path[k - 1])))) return false;
      // Existing trips follow a newly widened or tapered road too.
      const route = this.lane(city, path, c.laneChoice);
      const length = (p: Car["pts"]) => Math.hypot(p[c.seg + 1].x - p[c.seg].x, p[c.seg + 1].z - p[c.seg].z);
      c.t *= length(route.pts) / (length(c.pts) || 1);
      Object.assign(c, { cells: path }, route);
      return true;
    });
    this.isJunction.fill(0);
    for (const [i, neighbours] of links) if (neighbours.length >= 3) this.isJunction[i] = 1;
    this.junctions.clear();
    this.phases.clear();
    this.pedestrians.resetRoads();
    for (const c of this.cars) c.inside = c.insideIdx = -1;
  }

  private path(city: BuildCity, from: number, to: number): number[] | null {
    const { nodes, links } = city.roads;
    from = nodes[from];
    to = nodes[to];
    if (from < 0 || to < 0) return null;
    const key = `${from}>${to}`;
    if (this.paths.has(key)) return this.paths.get(key)!;
    const prev = new Int32Array(GRID * GRID).fill(-1);
    prev[from] = from;
    const queue = [from];
    for (let qi = 0; qi < queue.length && prev[to] === -1; qi++) {
      const i = queue[qi];
      for (const j of links.get(i)!) {
        if (prev[j] === -1) {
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
  private lane(city: BuildCity, path: number[], choice: number) {
    const pts: { x: number; z: number }[] = [];
    const lanes: string[] = [];
    const { centres, tapers } = city.roads;
    const profiles = path.map((i) => tapers.get(i)?.(0.5));
    const segments = path.slice(1).map((to, k) => {
      const from = path[k], a = centres.get(from)!, b = centres.get(to)!;
      const dx = b.x - a.x, dz = b.z - a.z;
      const horizontal = this.eastWest(from, to);
      const n = lanesPerDirection(horizontal ? Math.min(a.xWidth, b.xWidth) : Math.min(a.zWidth, b.zWidth));
      const usable = Math.min(n, profiles[k]?.lanes ?? n, profiles[k + 1]?.lanes ?? n);
      return { from, to, horizontal, n, usable, sign: horizontal ? Math.sign(dx) : -Math.sign(dz) };
    });
    // Keep the same preference through every change of width. Outer lanes
    // merge into the nearest remaining lane and share its following queue.
    const preferred = choice % Math.max(...segments.map((s) => s.n));
    const selected = segments.map(({ usable }) => Math.min(preferred, Math.max(0, Math.floor(usable + 0.2) - 1)));
    const junctions = new Map<number, { entry: Approach; exit: Approach; turn: Turn }>();
    for (let k = 1; k < path.length - 1; k++) {
      const arms = city.roads.junctions.get(path[k]);
      if (!arms) continue;
      const entry = arms.get(path[k - 1])!, exit = arms.get(path[k + 1])!;
      const turn = turnFrom(entry, exit);
      junctions.set(k, { entry, exit, turn });
      const options = entry.movements.flatMap((moves, i) => moves.includes(turn) ? [i] : []);
      if (!options.length) continue;
      const inbound = turn < 0 ? options[0] : turn > 0 ? options[options.length - 1] : options[preferred % options.length];
      // Get into the turn lane upstream, not halfway across the crosswalk.
      for (let i = k - 1; i >= 0; i--) {
        if (segments[i].horizontal !== segments[k - 1].horizontal || segments[i].usable < inbound + 0.8) break;
        if (junctions.has(i) && i < k - 2) break;
        selected[i] = inbound;
        if (city.roads.junctions.has(path[i])) break;
      }
      const outbound = turn < 0 ? 0 : turn > 0 ? exit.movements.length - 1 : Math.min(inbound, exit.movements.length - 1);
      for (let i = k; i < segments.length; i++) {
        if (segments[i].usable < outbound + 0.8 || segments[i].horizontal !== segments[k].horizontal) break;
        selected[i] = outbound;
        if (city.roads.junctions.has(path[i + 1])) break;
      }
    }
    const offsets = segments.map(({ from, to, horizontal, sign }, k) => {
      const lane = selected[k];
      lanes.push(`${from}>${to}:${lane}`);
      const offset = sign * (lane + 0.5);
      return horizontal ? { x: 0, z: offset } : { x: offset, z: 0 };
    });
    for (let k = 0; k < path.length; k++) {
      const centre = centres.get(path[k])!;
      const profile = profiles[k];
      const c = cellCentre(profile && centre.zWidth > 1 ? profile.mid : centre.x,
        profile && centre.xWidth > 1 ? profile.mid : centre.z);
      const pitch = (width: number) => profile && width > 1 ? lanePitch(profile.width, profile.lanes) : lanePitch(width);
      const before = offsets[k - 1] ?? offsets[k], after = offsets[k] ?? before;
      // A turn uses both offsets. At a lane drop taper toward the remaining lane.
      const combine = (a: number, b: number) => a && b ? (a + b) / 2 : a + b;
      const junction = junctions.get(k);
      if (junction?.turn) {
        const { entry, exit } = junction;
        const inLane = (selected[k - 1] + 0.5) * lanePitch(entry.width);
        const outLane = (selected[k] + 0.5) * lanePitch(exit.width);
        // Intersection of the two lane tangents, including offset side streets.
        pts.push({ x: entry.dz ? entry.x + entry.dz * inLane : exit.x - exit.dz * outLane,
          z: entry.dx ? entry.z - entry.dx * inLane : exit.z + exit.dx * outLane });
      } else {
        pts.push({ x: c.x + combine(before.x, after.x) * pitch(centre.zWidth),
          z: c.z + combine(before.z, after.z) * pitch(centre.xWidth) });
      }
    }
    const distance = [0];
    for (let i = 1; i < pts.length; i++)
      distance.push(distance[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z));
    const crossings: Crossing[] = [];
    for (const [index, { entry, exit, turn }] of junctions) {
      const p = pts[index];
      const depth = (a: Approach) => (a.x - p.x) * a.dx + (a.z - p.z) * a.dz;
      const radius = turn ? Math.min(turn > 0 ? 3.6 : 12, depth(entry) + 1.2, depth(exit) + 1.2,
        (distance[index] - distance[index - 1]) * 0.8, (distance[index + 1] - distance[index]) * 0.8) : 0;
      crossings.push({ index, turn, bar: distance[index] - depth(entry) - STOP_BAR,
        exit: distance[index] + depth(exit), radius: Math.max(0, radius) });
    }
    return { pts, lanes, distance, crossings };
  }

  /** Advance traffic by `dt` seconds of driving time; `hourFraction` is how far into the hour we are. */
  step(city: BuildCity, dt: number, hourFraction: number) {
    this.syncRoads(city);
    this.pedestrians.spawn(city, hourFraction);
    this.signals = city.policies.signals;
    for (const cell of this.phases.keys()) if (!this.signals.has(cell)) this.phases.delete(cell);
    for (const [cell, mode] of this.signals) {
      if (this.phases.has(cell)) continue;
      const time = (this.clock + (cell % 7) * 1.3) % SIGNAL_CYCLE;
      const split = SIGNAL_CYCLE * SIGNAL_SPLIT[mode];
      const axis = time < split ? "x" : "z";
      const greenUntil = this.clock + (axis === "x" ? split : SIGNAL_CYCLE) - time - SIGNAL_CLEAR;
      this.phases.set(cell, { axis, left: false, greenUntil, requested: new Set() });
    }
    while (this.queue.length && this.queue[0].at <= hourFraction && this.cars.length < MAX_CARS) {
      const trip = this.queue.shift()!;
      const path = this.path(city, trip.from, trip.to);
      if (!path || path.length < 2) continue;
      const laneChoice = this.nextLane++;
      const route = this.lane(city, path, laneChoice);
      const { pts, lanes, distance } = route;
      // do not spawn on top of a waiting car
      if (this.pedestrians.blocked(path[0]) || this.cars.some((c) => {
        const parallel = c.cells[c.seg] === path[0] && c.cells[c.seg + 1] === path[1] && c.lanes[c.seg] !== lanes[0];
        return Math.hypot(c.x - pts[0].x, c.z - pts[0].z) < (parallel ? 2.5 : GAP_STOP);
      })) {
        trip.at = hourFraction + 0.02;
        this.queue.push(trip);
        this.queue.sort((a, b) => a.at - b.at);
        break;
      }
      // a short wait at junctions is part of an ordinary trip
      const free = distance[distance.length - 1] / VMAX + 2;
      this.cars.push({ ...route, laneChoice, cells: path, seg: 0, t: 0, v: 0, kind: trip.kind, x: pts[0].x, z: pts[0].z, heading: 0, inside: -1, insideIdx: -1, still: 0, age: 0, free });
    }
    // big time steps are split so queues stay stable at high speed
    const steps = Math.max(1, Math.ceil(dt / 0.12));
    for (let i = 0; i < steps; i++) this.move(city, dt / steps);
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
  private admit(c: Car, crossing: Crossing, bySeg: Map<string, Car[]>, commit: boolean): "ok" | "exit" | "turn" {
    const k = crossing.index;
    const J = c.cells[k], from = c.cells[k - 1];
    if (this.pedestrians.blocked(J) || (!this.signals.has(J) && this.pedestrians.requested(J))) return "turn";
    const j = this.junction(J);
    const out = bySeg.get(c.lanes[k]);
    if (out?.length && out[out.length - 1].t < GAP_STOP + 2) return "exit";
    for (const other of j.occ) {
      const i = other.insideIdx;
      if (c.lanes[k] === other.lanes[i] && c.lanes[k - 1] !== other.lanes[i - 1]) return "exit";
    }
    if (this.signals.has(J)) {
      const axis = this.eastWest(from, J) ? "x" : "z";
      const left = crossing.turn === -1;
      const green = left ? this.leftGreen(J) : this.signalGreen(J);
      if (green !== axis || j.occ.size >= 6) return "turn";
      for (const other of j.occ) {
        const i = other.insideIdx;
        if (this.eastWest(other.cells[i - 1], J) !== (axis === "x")) return "turn";
        const otherTurn = other.crossings.find((a) => a.index === i)!.turn;
        if ((otherTurn === -1) !== left) return "turn";
      }
      if (!commit) return "ok";
      j.waits.delete(from);
      j.occ.add(c);
      c.inside = J;
      c.insideIdx = k;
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
    if (!commit) return "ok";
    j.occ.add(c);
    j.from = from;
    j.waits.delete(from);
    c.inside = J;
    c.insideIdx = k;
    return "ok";
  }

  /** Follow each through green with a protected left only if a car is waiting.
   * A clearance interval always separates the movements. Never light the arrow
   * while a vehicle admitted on the previous green is still in the junction. */
  private advanceSignals(city: BuildCity, dt: number) {
    // Also check the vehicle tails and trips that start or end at a junction.
    const clear = (id: number) => {
      if (this.junctions.get(id)?.occ.size) return false;
      const c = city.roads.centres.get(id)!;
      const mid = cellCentre(c.x, c.z);
      return !this.cars.some((car) => {
        const half = FRONT[car.kind] - 0.25;
        return Math.abs(car.x - mid.x) < c.zWidth * CELL / 2 + Math.max(1, Math.abs(Math.sin(car.heading)) * half)
          && Math.abs(car.z - mid.z) < c.xWidth * CELL / 2 + Math.max(1, Math.abs(Math.cos(car.heading)) * half);
      });
    };
    for (const cell of this.pedestrians.requests) {
      if (!this.signals.has(cell) && this.pedestrians.requested(cell) && clear(cell)) this.pedestrians.open(cell);
    }
    for (const [cell, phase] of this.phases) {
      if (this.pedestrians.blocked(cell)) {
        phase.greenUntil += dt;
        continue;
      }
      if (this.clock >= phase.greenUntil + SIGNAL_CLEAR) {
        const left = !phase.left && phase.requested.has(phase.axis);
        const occupied = this.junctions.get(cell)?.occ.size;
        // Batch all four walks after both vehicle directions and their left turns.
        if (!left && phase.axis === "z" && this.pedestrians.requested(cell)) {
          if (!clear(cell)) continue;
          this.pedestrians.open(cell);
        }
        if (!(occupied && (left || phase.left))) {
          if (!left) phase.axis = phase.axis === "x" ? "z" : "x";
          phase.left = left;
          const split = SIGNAL_SPLIT[this.signals.get(cell)!];
          const share = phase.axis === "x" ? split : 1 - split;
          phase.greenUntil = this.clock + (left ? SIGNAL_LEFT : SIGNAL_CYCLE * share - SIGNAL_CLEAR);
        }
      }
      phase.requested.clear();
    }
  }

  /** Only through/right movements use the round green lamp. */
  signalGreen(cell: number): Axis | null {
    if (this.pedestrians.blocked(cell)) return null;
    const phase = this.phases.get(cell);
    return phase && !phase.left && this.clock < phase.greenUntil ? phase.axis : null;
  }

  leftGreen(cell: number): Axis | null {
    if (this.pedestrians.blocked(cell)) return null;
    const phase = this.phases.get(cell);
    return phase?.left && this.clock < phase.greenUntil ? phase.axis : null;
  }

  /** During a protected left the round lamp stays red. No arrow for a missing exit. */
  signalLight(cell: number, axis: Axis, canTurnLeft: boolean) {
    if (this.pedestrians.blocked(cell)) return "red";
    if (this.signalGreen(cell) === axis) return "green";
    if (this.leftGreen(cell) === axis && canTurnLeft) return "left";
    const p = this.phases.get(cell);
    if (p?.axis === axis && !p.left && this.clock - p.greenUntil < SIGNAL_CLEAR) return "amber";
    return "red";
  }

  hasSignal(cell: number) {
    return this.signals.has(cell);
  }

  private release(c: Car) {
    if (c.inside < 0) return;
    this.junctions.get(c.inside)?.occ.delete(c);
    c.inside = c.insideIdx = -1;
  }

  private move(city: BuildCity, dt: number) {
    this.clock += dt;
    this.pedestrians.advance(dt);
    this.advanceSignals(city, dt);
    // group cars by the directed cell segment they are on, sorted by progress
    const bySeg = new Map<string, Car[]>();
    const merging = new Map<string, Car>();
    const key = (c: Car, seg: number) => c.lanes[seg];
    for (const c of this.cars) {
      const k = key(c, c.seg);
      let list = bySeg.get(k);
      if (!list) bySeg.set(k, (list = []));
      list.push(c);
    }
    for (const list of bySeg.values()) list.sort((a, b) => b.t - a.t);
    const segLen = (c: Car, s: number) => c.distance[s + 1] - c.distance[s];

    // When multiple lanes feed one exit, let the nearest front car enter first.
    for (const list of bySeg.values()) {
      const c = list[0], next = c.lanes[c.seg + 1];
      if (!next || this.isJunction[c.cells[c.seg + 1]]) continue;
      const other = merging.get(next);
      if (!other || segLen(c, c.seg) - c.t < segLen(other, other.seg) - other.t) merging.set(next, c);
    }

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
        // At cruise speed the braking distance plus the car gap spans more
        // than one cell. Look through empty segments to the back of the queue.
        for (let i = c.seg + 1; i < c.lanes.length; i++) {
          const ahead = c.distance[i] - c.distance[c.seg] - c.t;
          if (ahead > GAP_FREE + 2) break;
          const next = bySeg.get(key(c, i));
          if (next?.length) {
            gap = ahead + next[next.length - 1].t;
            break;
          }
          if (this.isJunction[c.cells[i]]) break;
        }
        const first = merging.get(c.lanes[c.seg + 1]);
        if (first && first !== c) gap = Math.min(gap, segLen(c, c.seg) - c.t);
      }
      const L0 = segLen(c, c.seg);
      const progress = c.distance[c.seg] + c.t;
      const crossing = c.crossings.find((a) => a.index > c.seg && a.index > c.insideIdx);
      let stop = Infinity;
      if (c.seg + 2 === c.cells.length && this.pedestrians.blocked(c.cells[c.seg + 1]))
        stop = 0;
      if (crossing) {
        const line = crossing.bar - FRONT[c.kind] - progress;
        if (line < 16 && c.inside < 0) {
          const J = c.cells[crossing.index], from = c.cells[crossing.index - 1];
          if (idx === 0 && crossing.turn === -1 && line < 4)
            this.phases.get(J)?.requested.add(this.eastWest(from, J) ? "x" : "z");
          // Look ahead across cell boundaries. Reserve only as the nose reaches
          // the bar, so a distant green cannot authorise running a later red.
          const commit = line <= (c.v + 3 * dt) * dt;
          const answer = idx === 0 ? this.admit(c, crossing, bySeg, commit) : "turn";
          if (answer !== "ok") {
            stop = Math.max(0, line);
            if (line < 4 && answer === "turn") {
              const j = this.junction(J);
              if (!j.waits.has(from)) j.waits.set(from, this.clock);
              waitingSeen.add(`${J}:${from}`);
            }
          }
        }
      }
      let target = gap <= GAP_STOP ? 0 : gap >= GAP_FREE ? VMAX : (VMAX * (gap - GAP_STOP)) / (GAP_FREE - GAP_STOP);
      // Limit the next speed to one that can still brake before the bar.
      target = Math.min(target, Math.max(0, Math.sqrt(16 * stop + 64 * dt * dt) - 8 * dt));
      const turn = c.crossings.find((a) => a.radius > 0 && Math.abs(progress - c.distance[a.index]) <= a.radius + 5);
      if (turn) target = Math.min(target, turn.turn > 0 ? 4.5 : 7);
      const here = c.t < L0 / 2 ? c.cells[c.seg] : c.cells[c.seg + 1];
      if (this.slow[here] > 0) target = Math.min(target, this.slow[here]);
      c.v += Math.max(-8 * dt, Math.min(3 * dt, target - c.v));
      // A mandatory pedestrian stop counts towards the trip and congestion,
      // but does not by itself cause drivers in this queue to abandon a trip.
      const yielding = crossing && crossing.bar - progress < GAP_STOP * 6 &&
        this.pedestrians.blocked(c.cells[crossing.index]);
      if (c.v >= 0.5) c.still = 0;
      else if (!yielding) c.still += dt;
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
      // A phase change during the final simulation step must not cause overshoot.
      const limit = Math.min(stop, Math.max(0, gap - GAP_STOP));
      let move = Math.min(c.v * dt, limit);
      if (move === limit && dt > 0) c.v = move / dt;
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
      const travelled = c.distance[c.seg] + c.t;
      if (c.inside >= 0) {
        const held = c.crossings.find((a) => a.index === c.insideIdx)!;
        // With back-to-back junctions the next stop bar can be inside this
        // exit. Hand over at the pivot rather than holding two reservations.
        const handover = crossing ? Math.max(c.distance[held.index], crossing.bar - FRONT[c.kind] - 1) : Infinity;
        if (travelled >= Math.min(held.exit, handover) || c.seg > held.index) this.release(c);
      }
      c.x = a.x + ((b.x - a.x) * c.t) / L;
      c.z = a.z + ((b.z - a.z) * c.t) / L;
      c.heading = Math.atan2(b.x - a.x, b.z - a.z);
      // Round the two straight tangents with a cubic Bezier. The routing
      // segments remain intact for lane following and signal reservations.
      if (turn && Math.abs(travelled - c.distance[turn.index]) < turn.radius) {
        const i = turn.index, r = turn.radius, pivot = c.pts[i];
        const u = 0.5 + (travelled - c.distance[i]) / (2 * r), v = 1 - u;
        const ax = (pivot.x - c.pts[i - 1].x) / segLen(c, i - 1);
        const az = (pivot.z - c.pts[i - 1].z) / segLen(c, i - 1);
        const bx = (c.pts[i + 1].x - pivot.x) / segLen(c, i);
        const bz = (c.pts[i + 1].z - pivot.z) / segLen(c, i);
        // Pull opposing left turns past one another on the near side of
        // the centre. Shorter tangents need a tighter bend at each end.
        const h = turn.turn < 0 ? Math.max(0.18, Math.min(2 / 3, (0.5 - 2.9 / r) / 0.375)) : 2 / 3;
        const incoming = v * v * (v + 3 * u * (1 - h)), outgoing = u * u * (u + 3 * v * (1 - h));
        c.x = pivot.x + r * (outgoing * bx - incoming * ax);
        c.z = pivot.z + r * (outgoing * bz - incoming * az);
        const da = v * (v * h + 2 * u * (1 - h)), db = u * (u * h + 2 * v * (1 - h));
        c.heading = Math.atan2(da * ax + db * bx, da * az + db * bz);
      }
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
