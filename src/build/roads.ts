import { CELL, DIRS, GATES, GRID, cellCentre, cellIndex, type BuildCity } from "./city";
import { addTrust } from "./community";
import { FACILITY_TYPES } from "./facilities";

export type RoadWidth = 1 | 2 | 3;
/** Previously saved eight-lane roads keep their four-cell reservation. */
type SavedWidth = RoadWidth | 4;

export function lanesPerDirection(width: number) {
  return width >= 3 ? 4 : width;
}

export const KERB_WIDTH = 1.2;
/** World metres. The renderer and vehicles use exactly the same lane centres. */
export function lanePitch(width: number, lanes = lanesPerDirection(width)) {
  return (width * CELL / 2 - KERB_WIDTH) / lanes;
}
export type Axis = "x" | "z";
export interface Section {
  axis: Axis;
  /** Smallest cell index in the cross-section. */
  first: number;
  width: SavedWidth;
}

export function sectionCells(section: Section) {
  const stride = section.axis === "x" ? GRID : 1;
  return Array.from({ length: section.width }, (_, k) => section.first + k * stride);
}

export interface RoadRequest {
  ax: number; az: number; bx: number; bz: number;
  width: RoadWidth;
  side: 1 | -1;
}

export function planRoad(city: BuildCity, request: RoadRequest) {
  const { ax, az, bx, bz, width, side } = request;
  const horizontal = Math.abs(bx - ax) >= Math.abs(bz - az);
  const axis = horizontal ? "x" : "z";
  const a = horizontal ? ax : az, b = horizontal ? bx : bz;
  const anchor = horizontal ? az : ax;
  const existing = city.cell(ax, az)?.[axis];
  const oldWidth = existing?.width ?? 1;
  const base = existing ? (horizontal ? Math.floor(existing.first / GRID) : existing.first % GRID) : anchor;
  // Keep a continuous centre line when the player grabs either edge of an existing road.
  const start = width === 1 ? anchor : base - (side < 0 ? width - oldWidth : 0);
  const sections: Section[] = [];
  const cells: { x: number; z: number; occupied: boolean }[] = [];
  const lots = new Set<number>(), facilities = new Set<number>();
  let error = "", fresh = 0, households = 0, changed = false;
  let existingRoad = false;
  for (let t = Math.min(a, b); t <= Math.max(a, b); t++) {
    const first = horizontal ? cellIndex(t, start) : cellIndex(start, t);
    const section: Section = { axis, first, width };
    sections.push(section);
    for (let k = 0; k < width; k++) {
      const x = horizontal ? t : start + k, z = horizontal ? start + k : t;
      const c = city.cell(x, z);
      if (!c) {
        error = "도로가 지도 밖으로 나가요. 확장 방향을 바꿔 보세요.";
        continue;
      }
      if (city.underDevelopment(x, z)) error = "아파트 단지 공사가 끝난 뒤에 길을 놓아 주세요.";
      if (c.road) existingRoad = true;
      else fresh++;
      if (width > 1) {
        const old = c[axis];
        if (old && (old.first < first || old.first - first > (width - old.width) * (horizontal ? GRID : 1)))
          error = "기존 큰길이 일부만 겹쳐요. 길의 가장자리부터 다시 그려 보세요.";
        if (!old || old.width !== width) changed = true;
      }
      cells.push({ x, z, occupied: c.lot !== null || c.facility !== null });
      if (c.lot !== null && !lots.has(c.lot)) {
        lots.add(c.lot);
        const lot = city.lots.get(c.lot)!;
        if (lot.zone === "residential") households += lot.occupants;
      }
      if (c.facility !== null) facilities.add(c.facility);
    }
  }
  // Finish a junction on existing pavement when a drag stops just short of
  // the perpendicular street. Never include extra land or demolition here.
  if (width > 1 && !error) {
    for (const [end, direction] of [[Math.min(a, b), -1], [Math.max(a, b), 1]]) {
      const at = (along: number, across: number) =>
        horizontal ? city.cell(along, across) : city.cell(across, along);
      const crossing = at(end + direction, start);
      const depth = crossing?.[horizontal ? "z" : "x"]?.width ?? 1;
      for (let d = 1; d <= depth; d++) {
        const t = end + direction * d;
        const strip = Array.from({ length: width }, (_, k) => at(t, start + k));
        if (!strip.every((c) => c?.road && !c[axis])) break;
        if (!at(t, start - 1)?.road && !at(t, start + width)?.road) break;
        sections.push({ axis, width, first: horizontal ? cellIndex(t, start) : cellIndex(start, t) });
      }
    }
  }
  const cost = city.roadCost(cells);
  const demolition = lots.size + facilities.size;
  const support = 20 * demolition + 2 * households;
  const penalty = demolition ? Math.min(25, 5 + demolition + Math.ceil(households / 10)) : 0;
  const facilityNames = [...facilities].map((id) => FACILITY_TYPES[city.facilities.get(id)!.kind].name);
  return {
    request, sections, cells, cost, fresh, demolition, households, support, penalty, facilityNames,
    changed: changed || fresh > 0, existingRoad, error, version: city.lotVersion, roads: city.roadVersion,
  };
}

export type RoadPlan = ReturnType<typeof planRoad>;
export type RoadDecision = "direct" | "heard" | "support";

export function buildRoad(city: BuildCity, plan: RoadPlan, choice: RoadDecision) {
  if (plan.error) return plan.error;
  if (plan.version !== city.lotVersion || plan.roads !== city.roadVersion) return "도시가 바뀌었어요. 계획을 다시 확인해 주세요.";
  if (!plan.changed) return "이미 같은 길이 있어요.";
  const extra = choice === "support" ? plan.support : 0;
  if (city.budget < plan.cost + extra) return "예산이 부족해요.";
  city.applyRoad(plan.cells, plan.sections, plan.cost + extra);
  if (plan.demolition) {
    const delta = choice === "direct" ? -plan.penalty : choice === "heard" ? -Math.ceil(plan.penalty / 3) : 0;
    const reason = choice === "direct" ? "공청회 없이" : choice === "heard" ? "공청회 후" : "공청회와 이전 지원 후";
    addTrust(city, delta, "🛣️", `${reason} 왕복 ${lanesPerDirection(plan.request.width) * 2}차로 공사 · ${plan.demolition}곳 철거 · ${plan.households}가구 이주`);
  }
  return null;
}

export interface RoadCentre {
  x: number;
  z: number;
  xWidth: number;
  zWidth: number;
}

/** Signed relative to the inbound driver's heading. */
export type Turn = -1 | 0 | 1;
export interface Approach {
  /** Centre of this arm at the junction boundary, in world metres. */
  x: number; z: number;
  /** Unit vector pointing OUT of the junction. */
  dx: number; dz: number;
  width: number;
  /** From median to kerb, a lane can serve more than one movement. */
  movements: Turn[][];
}

export const STOP_BAR = 0.55;
export const ZEBRA_INSET = 0.75;

/** Both kerbs of the painted crossing, in world metres. */
export function zebraEnds(arm: Approach) {
  const { x, z, dx, dz, width } = arm;
  const half = (width * CELL - KERB_WIDTH) / 2;
  return [-1, 1].map((side) => ({
    x: x - dx * ZEBRA_INSET + dz * side * half,
    z: z - dz * ZEBRA_INSET - dx * side * half,
  }));
}

export function turnFrom(entry: Approach, exit: Approach): Turn {
  return (entry.dz * exit.dx - entry.dx * exit.dz) as Turn;
}

function approaches(centres: Map<number, RoadCentre>, links: Map<number, number[]>,
  eastWest: (from: number, to: number) => boolean) {
  const result = new Map<number, Map<number, Approach>>();
  for (const [id, neighbours] of links) {
    if (neighbours.length < 3) continue;
    const arms = new Map<number, Approach>();
    const c = centres.get(id)!;
    for (const from of neighbours) {
      const a = centres.get(from)!;
      const horizontal = eastWest(id, from);
      const dx = horizontal ? Math.sign(a.x - c.x) : 0;
      const dz = horizontal ? 0 : Math.sign(a.z - c.z);
      const width = horizontal ? Math.min(c.xWidth, a.xWidth) : Math.min(c.zWidth, a.zWidth);
      // An off-centre side street meets only part of the wider reservation.
      const p = cellCentre(dx ? c.x + dx * c.zWidth / 2 : a.zWidth < c.zWidth ? a.x : c.x,
        dz ? c.z + dz * c.xWidth / 2 : a.xWidth < c.xWidth ? a.z : c.z);
      arms.set(from, { ...p, dx, dz, width, movements: [] });
    }
    for (const entry of arms.values()) {
      const exits = new Set([...arms.values()].filter((a) => a !== entry).map((a) => turnFrom(entry, a)));
      const n = lanesPerDirection(entry.width);
      for (let i = 0; i < n; i++) {
        const turns: Turn[] = [];
        if (exits.has(-1) && (i === 0 || (!exits.has(0) && i < n / 2))) turns.push(-1);
        if (exits.has(1) && (i === n - 1 || (!exits.has(0) && i >= n / 2))) turns.push(1);
        if (exits.has(0) && (n <= 2 || !turns.length)) turns.push(0);
        entry.movements.push(turns);
      }
    }
    result.set(id, arms);
  }
  return result;
}

/** Centre and width in cells, with fractional lane space through a taper. */
export type Taper = (t: number) => { mid: number; width: number; lanes: number };

/** Keep the transition inside the wider reservation. Stop at junctions, and
 * share short stretches between their two ends so the curves never overlap. */
function roadTapers(city: BuildCity, links: Map<number, number[]>, centres: Map<number, RoadCentre>) {
  const tapers = new Map<number, Taper>();
  const seen = new Set<number>();
  for (const [id, centre] of centres) {
    const section = city.cells[id].x ?? city.cells[id].z;
    if (!section || seen.has(id)) continue;
    const { axis, width } = section;
    const horizontal = axis === "x";
    const across = horizontal ? "z" : "x";
    const widthKey = horizontal ? "xWidth" : "zWidth";
    const mid = centre[across];
    const straight = (i: number) => {
      const c = centres.get(i)!;
      return c[across] === mid && c[widthKey] === width &&
        c[horizontal ? "zWidth" : "xWidth"] === 1 && links.get(i)!.length <= 2;
    };
    if (!straight(id)) continue;
    const run = [id];
    seen.add(id);
    for (;;) {
      const last = run[run.length - 1];
      const next = links.get(last)!.find((n) => !seen.has(n) && straight(n) && centres.get(n)![axis] === centres.get(last)![axis] + 1);
      if (next === undefined) break;
      run.push(next);
      seen.add(next);
    }
    const end = (i: number, sign: number) => {
      const current = centres.get(i)!;
      const target = links.get(i)!.map((n) => centres.get(n)!).find((n) => sign * (n[axis] - current[axis]) > 0);
      if (!target && horizontal && current.x === (sign < 0 ? 0 : GRID - 1)) {
        const gate = GATES.find((g) => g.x === current.x && Math.abs(g.z - mid) < width / 2);
        if (gate) return { mid: gate.z, width: 1, length: 1 + lanesPerDirection(width) };
      }
      if (!target || target[widthKey] >= width || Math.abs(target[across] - mid) + target[widthKey] / 2 > width / 2) return;
      return { mid: target[across], width: target[widthKey],
        length: 2 + lanesPerDirection(width) - lanesPerDirection(target[widthKey]) };
    };
    const left = end(run[0], -1), right = end(run[run.length - 1], 1);
    if (!left && !right) continue;
    const scale = Math.min(1, run.length / ((left?.length ?? 0) + (right?.length ?? 0)));
    for (const [k, node] of run.entries()) {
      if (k >= (left?.length ?? 0) * scale && run.length - k - 1 >= (right?.length ?? 0) * scale) continue;
      tapers.set(node, (t) => {
        const d = k + t;
        const start = left && d < left.length * scale;
        const target = start ? left : right;
        const lanes = lanesPerDirection(width);
        if (!target) return { mid, width, lanes };
        const u = Math.min(1, (start ? d : run.length - d) / (target.length * scale));
        const s = u * u * (3 - 2 * u);
        const narrow = lanesPerDirection(target.width);
        return { mid: target.mid + (mid - target.mid) * s, width: target.width + (width - target.width) * s,
          lanes: narrow + (lanes - narrow) * s };
      });
    }
  }
  return tapers;
}

/** All pavement across a road represents one routing point. Two overlapping
 * cross-sections form one junction, including where two broad roads meet. */
export function roadNetwork(city: BuildCity) {
  const nodes = new Int32Array(city.cells.length).fill(-1);
  const links = new Map<number, number[]>();
  const horizontal = new Set<number>();
  const centres = new Map<number, RoadCentre>();
  for (let i = 0; i < city.cells.length; i++) {
    if (!city.cells[i].road || nodes[i] >= 0) continue;
    const group = [i];
    nodes[i] = i;
    let sx = 0, sz = 0, xWidth = 1, zWidth = 1;
    for (const j of group) {
      const c = city.cells[j];
      sx += j % GRID;
      sz += Math.floor(j / GRID);
      xWidth = Math.max(xWidth, c.x?.width ?? 1);
      zWidth = Math.max(zWidth, c.z?.width ?? 1);
      for (const band of [c.x, c.z]) if (band) {
        for (const k of sectionCells(band)) if (nodes[k] < 0) {
          nodes[k] = i;
          group.push(k);
        }
      }
    }
    const x = sx / group.length, z = sz / group.length;
    const mid = cellIndex(Math.floor(x), Math.floor(z));
    const id = group.includes(mid) ? mid : i;
    for (const j of group) nodes[j] = id;
    centres.set(id, { x, z, xWidth, zWidth });
    links.set(id, []);
  }
  for (let i = 0; i < nodes.length; i++) {
    const id = nodes[i];
    if (id < 0) continue;
    const list = links.get(id)!;
    for (const [dx, dz] of DIRS) {
      const x = i % GRID + dx, z = Math.floor(i / GRID) + dz;
      if (!city.cell(x, z)?.road) continue;
      const other = nodes[cellIndex(x, z)];
      if (other !== id && !list.includes(other)) {
        list.push(other);
        if (dx) horizontal.add(id * nodes.length + other);
      }
    }
  }
  const eastWest = (from: number, to: number) => horizontal.has(from * nodes.length + to);
  const tapers = roadTapers(city, links, centres);
  return { nodes, links, centres, eastWest, tapers, junctions: approaches(centres, links, eastWest) };
}
