import { CELL, GRID, DIRS, cellCentre, cellIndex, type BuildCity } from "./city";
import { activityAt } from "./community";
import { KERB_WIDTH, zebraEnds } from "./roads";

type Point = { x: number; z: number };
type Node = Point & { edges: { to: Node; junction?: number }[] };
type Step = Point & { junction?: number };
type Trip = { path: Step[]; home: number; destination: number; at: number };
export type Walker = Trip & Point & {
  id: number; index: number; progress: number; speed: number; heading: number;
  distance: number; moving: boolean; waiting: boolean; crossing?: number;
};
export const MAX_WALKERS = 96;
const MAX_WALK = 128;
const WALKER_GAP = 0.95;
const edgeKey = (a: Point, b: Point) => `${a.x},${a.z}>${b.x},${b.z}`;
const length = (a: Point, b: Point) => Math.hypot(b.x - a.x, b.z - a.z);

/** Walkable edges follow the actual kerbs. The only links across asphalt
 * are the same stripes that the road renderer paints. Bridge rails are not paths. */
function sidewalks(city: BuildCity) {
  const corners = new Map<string, Node>();
  const frontage: { node: Node; land: number; road: number }[] = [];
  const point = (x: number, z: number): Node => ({ x, z, edges: [] });
  const corner = (x: number, z: number) => {
    const key = Math.round(x / CELL) + "," + Math.round(z / CELL);
    let node = corners.get(key);
    if (!node) {
      node = point(x, z);
      corners.set(key, node);
    }
    return node;
  };
  const link = (a: Node, b: Node, junction?: number) => {
    a.edges.push({ to: b, junction });
    b.edges.push({ to: a, junction });
  };
  // Install zebra endpoints first so bends meet the centres of the stripes.
  for (const [id, arms] of city.roads.junctions) {
    if (city.cells[id].water) continue;
    for (const arm of arms.values()) {
      const [a, b] = zebraEnds(arm);
      link(corner(a.x, a.z), corner(b.x, b.z), id);
    }
  }
  for (let i = 0; i < city.cells.length; i++) {
    const c = city.cells[i];
    if (!c.road || c.water) continue;
    const x = i % GRID, z = Math.floor(i / GRID), p = cellCentre(x, z);
    const taper = city.roads.tapers.get(city.roads.nodes[i]);
    for (const [dx, dz] of DIRS) {
      const land = city.cell(x + dx, z + dz);
      if (!land || land.road || land.water || (taper && (c.x ? dx : dz))) continue;
      const sample = (t: number) => {
        const a = taper?.(t);
        const mid = a ? (a.mid + 0.5 - GRID / 2) * CELL : dx ? p.x : p.z;
        const offset = ((a?.width ?? 1) * CELL - KERB_WIDTH) / 2;
        const wx = dx ? mid + dx * offset : p.x + (t - 0.5) * CELL;
        const wz = dz ? mid + dz * offset : p.z + (t - 0.5) * CELL;
        return t === 0 || t === 1 ? corner(wx, wz) : point(wx, wz);
      };
      const mid = sample(0.5);
      for (const end of [0, 1]) {
        const edge = sample(end);
        if (taper) {
          const bend = sample((end + 0.5) / 2);
          link(mid, bend);
          link(bend, edge);
        } else link(mid, edge);
      }
      frontage.push({ node: mid, land: cellIndex(x + dx, z + dz), road: i });
    }
  }
  return frontage;
}

/** Search only the immediate neighbourhood. A negative destination denotes a facility. */
function route(start: Node, destinations: Map<Node, number>, choice: number) {
  const previous = new Map<Node, { node: Node; junction?: number }>();
  const distances = new Map<Node, number>([[start, 0]]);
  const queue = [start], options: Node[] = [];
  while (queue.length && options.length < 6) {
    queue.sort((a, b) => distances.get(b)! - distances.get(a)!);
    const node = queue.pop()!;
    if (destinations.has(node)) options.push(node);
    for (const { to, junction } of node.edges) {
      const d = distances.get(node)! + length(node, to);
      if (d > MAX_WALK || d >= (distances.get(to) ?? Infinity)) continue;
      if (!distances.has(to)) queue.push(to);
      distances.set(to, d);
      previous.set(to, { node, junction });
    }
  }
  if (!options.length) return;
  let node = options[choice % options.length];
  const destination = destinations.get(node)!;
  const path: Step[] = [];
  while (node !== start) {
    const prev = previous.get(node)!;
    path.push({ x: node.x, z: node.z, junction: prev.junction });
    node = prev.node;
  }
  path.push({ x: start.x, z: start.z });
  return { destination, path: path.reverse() };
}

export class FootTraffic {
  walkers: Walker[] = [];
  arrived = 0;
  crossed = 0;
  private pending: Trip[] = [];
  private frontage?: ReturnType<typeof sidewalks>;
  private serial = 0;
  private waiting = new Set<number>();
  private active = new Map<number, number>();
  private cooldown = new Map<number, number>();
  private clock = 0;

  resetRoads() {
    this.frontage = undefined;
    this.pending = [];
    this.walkers = [];
    this.waiting.clear();
    this.active.clear();
    this.cooldown.clear();
  }

  /** Buildings represent households, so sample nearby errands rather than
   * spawning one person for every household. Do not consume the car RNG. */
  planHour(city: BuildCity, hour: number) {
    this.pending = [];
    if (hour < 6 || hour >= 22 || !city.lots.size) return;
    const homes = new Map<number, Node>(), destinations = new Map<Node, number>();
    const pavement = this.frontage ??= sidewalks(city);
    for (const { node, land } of pavement) {
      const { lot, facility } = city.cells[land];
      const l = lot === null ? undefined : city.lots.get(lot);
      if (l?.stage === "built" && l.occupants > 0) {
        if (l.zone === "residential") homes.set(l.id, node);
        else destinations.set(node, l.id);
      }
      const f = facility === null ? undefined : city.facilities.get(facility);
      if (f && ["park", "school", "library", "community"].includes(f.kind)) destinations.set(node, -f.id);
    }
    if (!destinations.size) return;
    // From each lobby follow the estate path, then cross the private drive at
    // the gate. The public pavement graph stays unchanged between trips.
    for (const lot of city.lots.values()) {
      const t = lot.tower;
      if (!t || t.gate < 0 || lot.stage !== "built" || !lot.occupants) continue;
      const [dx, dz] = DIRS[t.dir];
      const gate = pavement.find((p) => p.land === t.gate && p.road === t.gate + dx + dz * GRID);
      if (!gate || city.cells[t.gate].zone !== "residential") continue;
      const g = cellCentre(t.gate % GRID, Math.floor(t.gate / GRID));
      const c = city.lotCentre(lot);
      const bend: Node = { x: g.x - dx * 0.51, z: g.z - dz * 0.51, edges: [{ to: gate.node }] };
      const path: Node = { x: c.x + dx * 3.49, z: c.z + dz * 3.49, edges: [{ to: bend }] };
      homes.set(lot.id, { x: c.x + dx * 2.12, z: c.z + dz * 2.12, edges: [{ to: path }] });
    }
    const starts = [...homes];
    const limit = Math.min(hour < 10 || (hour >= 16 && hour < 20) ? 16 : 8, MAX_WALKERS - this.walkers.length);
    for (let i = 0; i < starts.length && this.pending.length < limit; i++) {
      const [home, node] = starts[(i + city.hours * 13) % starts.length];
      const l = city.lots.get(home)!;
      const walking = activityAt(city, "walking", l);
      const trip = route(node, destinations, home * 7 + city.hours);
      if (!trip) continue;
      const path = hour < 17 ? trip.path : trip.path.slice().reverse().map((p, k) =>
        ({ x: p.x, z: p.z, junction: trip.path[trip.path.length - k]?.junction }));
      const count = Math.min(l.occupants, walking > 0 || l.occupants >= 12 ? 2 : 1);
      for (let n = 0; n < count && this.pending.length < limit; n++)
        this.pending.push({ home, destination: trip.destination, path, at: ((home * 23 + hour * 11) % 71) / 100 + n * 0.17 });
    }
  }

  spawn(city: BuildCity, hourFraction: number) {
    this.pending = this.pending.filter((trip) => {
      if (trip.at > hourFraction) return true;
      const { home, destination, path } = trip;
      if (!city.lots.get(home)?.occupants ||
          !(destination < 0 ? city.facilities.has(-destination) : city.lots.get(destination)?.occupants)) return false;
      const id = this.serial++;
      this.walkers.push({ ...trip, id, x: path[0].x, z: path[0].z, index: 1, progress: 0,
        speed: 1.65 + (id % 5) * 0.09, heading: 0, distance: 0, moving: false, waiting: false });
      return false;
    });
  }

  get requests() { return this.waiting; }
  get flash() { return Math.floor(this.clock * 3) % 2 === 0; }
  requested(cell: number) { return this.waiting.has(cell) && (this.cooldown.get(cell) ?? 0) <= this.clock; }
  blocked(cell: number) { return this.active.has(cell); }
  light(cell: number) {
    const until = this.active.get(cell);
    return until === undefined ? "red" : this.clock < until ? "green" : "clearance";
  }

  open(cell: number) {
    if (!this.blocked(cell)) this.active.set(cell, this.clock + 3);
  }

  advance(dt: number) {
    this.clock += dt;
    this.waiting.clear();
    const occupied = new Set<number>();
    // Different homes may have independently planned the same stretch of
    // pavement. Process the walker furthest along each directed edge first.
    const leaders = new Map<string, number>();
    // A person at the kerb still occupies the end of the incoming pavement.
    for (const w of this.walkers) {
      if (w.index < 2 || w.progress >= WALKER_GAP || w.path[w.index].junction === undefined) continue;
      const prev = w.path[w.index - 2], kerb = w.path[w.index - 1];
      // At a two-crossing turn, leave the previous zebra free for people
      // still clearing it. A queue on asphalt would hold the phase forever.
      if (kerb.junction !== undefined) continue;
      const key = edgeKey(prev, kerb);
      leaders.set(key, Math.min(leaders.get(key) ?? Infinity, length(prev, kerb) + w.progress));
    }
    this.walkers.sort((a, b) => b.progress - a.progress || a.id - b.id);
    this.walkers = this.walkers.filter((w) => {
      const a = w.path[w.index - 1], b = w.path[w.index], junction = b.junction;
      const len = length(a, b);
      const edge = edgeKey(a, b);
      const room = (leaders.get(edge) ?? Infinity) - WALKER_GAP;
      w.heading = Math.atan2(b.x - a.x, b.z - a.z);
      w.waiting = false;
      w.moving = false;
      if (junction !== undefined && w.crossing === undefined) {
        if (this.light(junction) !== "green" || room <= 0) {
          this.waiting.add(junction);
          w.waiting = true;
          return true;
        }
        w.crossing = junction;
      }
      if (w.crossing !== undefined) occupied.add(w.crossing);
      const next = Math.min(len, w.progress + w.speed * dt, room);
      leaders.set(edge, Math.max(w.progress, next));
      if (next <= w.progress) {
        w.waiting = w.crossing === undefined && w.path[w.index + 1]?.junction !== undefined;
        return true;
      }
      w.distance += next - w.progress;
      w.progress = next;
      w.moving = true;
      const u = next / len;
      // Keep opposite flows on separate halves of the marked crossing.
      const lateral = junction === undefined ? 0 : Math.min(0.34, next * 0.45, (len - next) * 0.45);
      w.x = a.x + (b.x - a.x) * u - Math.cos(w.heading) * lateral;
      w.z = a.z + (b.z - a.z) * u + Math.sin(w.heading) * lateral;
      if (next < len) return true;
      if (w.crossing !== undefined) this.crossed++;
      w.crossing = undefined;
      w.index++;
      w.progress = 0;
      if (w.index < w.path.length) return true;
      this.arrived++;
      return false;
    });
    for (const [id, until] of this.active) if (this.clock >= until && !occupied.has(id)) {
      this.active.delete(id);
      // Let queues discharge between groups, especially at unsignalled junctions.
      this.cooldown.set(id, this.clock + 24);
    }
  }
}
