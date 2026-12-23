import { DIRS, GRID, cellIndex, type BuildCity, type Dir } from "./city";
import { log } from "./community";
import { MOVING_GRANT, siteImpact, siteName, type Redevelopment } from "./redevelopment";

export interface Tower {
  i: number;
  dir: Dir;
  gate: number;
  number: number;
  floors: number;
}

export interface EstateLayout {
  towers: Tower[];
  lanes: { i: number; dir: Dir; gate: boolean }[];
  playground: number;
  capacity: number;
}

export const DURATIONS = { moving: 6, demolition: 6, building: 24 };
export const PHASES = { moving: "주민 이주", demolition: "철거 중", building: "단지 공사", complete: "입주 완료" };
export interface EstateWorks {
  layout: EstateLayout;
  phase: keyof typeof PHASES;
  since: number;
  households: number;
  away: number;
}

export const squareAt = (i: number) => [i, i + 1, i + GRID, i + GRID + 1];
export const units = (t: Tower) => t.floors * 4;
const edge = (i: number, dir: Dir) => {
  const [a, b, c, d] = squareAt(i);
  return [[a, b], [b, d], [c, d], [a, c]][dir];
};
const neighbour = (i: number, dir: Dir) => {
  const [dx, dz] = DIRS[dir];
  const x = i % GRID + dx;
  return x < 0 || x >= GRID ? -1 : i + dx + dz * GRID;
};
const dist = (a: number, b: number) => Math.hypot(a % GRID - b % GRID, Math.floor(a / GRID) - Math.floor(b / GRID));

/** Select street-facing 2×2 footprints, keeping the original, possibly bent
 * boundary. Start at the ends and fill the widest gaps before packing neighbours. */
export function planEstate(city: BuildCity, site: Redevelopment) {
  const cells = new Set(site.cells);
  const connected = city.connectedRoads();
  const frontage = (i: number, d: Dir) => connected[neighbour(i, d)] === 1;
  const candidates: { i: number; dir: Dir; score: number }[] = [];
  const faces = [0, 0, 0, 0];
  for (const i of cells) {
    if (i % GRID === GRID - 1 || !squareAt(i).every((p) => cells.has(p))) continue;
    for (const dir of [2, 1, 0, 3] as const) {
      const score = edge(i, dir).filter((p) => frontage(p, dir)).length;
      if (score) {
        candidates.push({ i, dir, score });
        faces[dir] += score;
      }
    }
  }
  const free = new Set(cells);
  const towers: Tower[] = [];
  const goal = Math.max(2, Math.floor(cells.size / 5));
  const count = siteImpact(city, site).households;
  const xs = site.cells.map((i) => i % GRID), zs = site.cells.map((i) => Math.floor(i / GRID));
  const width = Math.max(...xs) - Math.min(...xs) + 1, depth = Math.max(...zs) - Math.min(...zs) + 1;
  const strip = width * depth === cells.size && Math.min(width, depth) === 2;
  const along = width > depth ? (i: number) => i % GRID : (i: number) => Math.floor(i / GRID);
  const start = Math.min(...site.cells.map(along)), end = start + Math.max(width, depth);
  while (towers.length < goal && free.size >= 6) {
    let best, high = -Infinity;
    for (const c of candidates) {
      if (!squareAt(c.i).every((p) => free.has(p))) continue;
      const spacing = towers.length ? Math.min(...towers.map((t) => dist(t.i, c.i))) : 0;
      // On a two-cell strip group pairs at opposite ends around a central garden.
      const side = Math.min(along(c.i) - start, end - along(c.i) - 2);
      const score = (strip ? -side : spacing) + c.score * 0.7 + faces[c.dir] / cells.size - c.i * 0.00001;
      if (score > high) { high = score; best = c; }
    }
    if (!best) break;
    for (const i of squareAt(best.i)) free.delete(i);
    towers.push({ i: best.i, dir: best.dir, gate: -1, number: 0, floors: 0 });
  }
  towers.sort((a, b) => a.i - b.i);
  towers.forEach((t, k) => {
    t.number = 101 + k;
    t.floors = Math.min(18, Math.max([11, 14, 12, 10][k % 4], Math.ceil(count / towers.length / 4)));
  });
  const capacity = towers.reduce((n, t) => n + units(t), 0);
  // Each contiguous kerbside drive has an actual street entrance. Never draw
  // driveways through a tower or continue them across missing land.
  const drives = new Map<number, Dir>();
  for (const t of towers) for (const p of edge(t.i, t.dir)) drives.set(p, t.dir);
  const roadSide = (p: number) => Number(towers.some((t) => frontage(p, t.dir)));
  const centre = (p: number) => towers.reduce((n, t) => n + dist(p, t.i), 0);
  const playground = [...free].sort((a, b) => roadSide(a) - roadSide(b) || centre(a) - centre(b))[0];
  for (const i of free) {
    if (i === playground) continue;
    const facing = towers.find((t) => frontage(i, t.dir));
    if (facing) drives.set(i, facing.dir);
  }
  const lanes = [...drives].map(([i, dir]) => ({ i, dir, gate: false }));
  const layout: EstateLayout = { towers, lanes, capacity, playground };
  connectGates(city, layout);
  const error = towers.length < 2 ? "바깥 길과 연결된 도로 옆에 2×2 크기의 동을 두 곳 이상 배치해야 해요."
    : capacity < count ? "모든 이웃이 돌아올 집이 부족해요. 더 넓은 부지가 필요해요." : "";
  const cost = site.approval?.plan === "support" ? count * MOVING_GRANT : 0;
  return { layout, households: count, adjustment: cost - (site.approval?.reserved ?? 0), error };
}

const roadVersions = new WeakMap<EstateLayout, number>();

/** A widened road may divide the drive or remove its gate. Reconnect each
 * surviving part to a real street without changing the towers' orientation. */
export function connectGates(city: BuildCity, layout: EstateLayout, changed = false) {
  if (!changed && roadVersions.get(layout) === city.roadVersion) return;
  roadVersions.set(layout, city.roadVersion);
  const connected = city.connectedRoads();
  const towers = layout.towers;
  const occupied = new Set(towers.flatMap((t) => squareAt(t.i)));
  const drives = new Map(layout.lanes.map((l) => [l.i, l.dir]));
  const gates = new Set<number>();
  for (const [i, dir] of drives) {
    const along = dir % 2 === 0 ? 1 : 2;
    const group = [i];
    drives.delete(i);
    for (const p of group) for (const d of [along, (along + 2) % 4] as Dir[]) {
      const q = neighbour(p, d);
      if (drives.get(q) === dir) { group.push(q); drives.delete(q); }
    }
    const mid = group.reduce((sum, p) => sum + p, 0) / group.length;
    const gate = group.filter((p) => connected[neighbour(p, dir)] === 1).sort((a, b) =>
      Number(occupied.has(a)) - Number(occupied.has(b)) || Math.abs(a - mid) - Math.abs(b - mid))[0] ?? -1;
    for (const t of towers) if (t.dir === dir && group.includes(edge(t.i, dir)[0])) t.gate = gate;
    gates.add(gate);
  }
  for (const lane of layout.lanes) lane.gate = gates.has(lane.i);
  for (const t of towers) {
    const lot = city.lots.get(city.cells[t.i].lot!);
    if (lot?.tower) lot.tower.gate = t.gate;
  }
}

export function startEstate(city: BuildCity, site: Redevelopment) {
  if (!site.approval || site.works || !city.community.redevelopments.includes(site))
    return { ok: false, msg: "지금 착공할 수 있는 사업이 아니에요." };
  if (site.cells.some((i) => city.cells[i].zone !== "residential" || (city.cells[i].lot !== null && city.lots.get(city.cells[i].lot!)?.size !== 1)))
    return { ok: false, msg: "그사이 땅이 바뀌었어요. 다시 확인해 주세요." };
  const { layout, households, adjustment, error } = planEstate(city, site);
  if (error || adjustment > city.budget) return { ok: false, msg: error || "추가 이사비를 마련할 예산이 부족해요." };
  city.budget -= adjustment;
  site.approval.reserved = 0;
  site.works = { layout, phase: "moving", since: city.hours, households, away: 0 };
  city.lotVersion++;
  const msg = `${siteName(site)} · ${households}가구가 임시 거처로 이사를 시작했어요`;
  log(city, "📦", msg);
  return { ok: true, msg };
}

/** Only this clock advances construction on the reserved land. */
export function advanceEstates(city: BuildCity, news: string[]) {
  const reserved = new Set<number>();
  for (const site of city.community.redevelopments) {
    const w = site.works;
    if (!w) continue;
    for (const i of site.cells) reserved.add(i);
    if (w.phase === "complete") continue;
    const elapsed = city.hours - w.since;
    const change = (phase: EstateWorks["phase"], text: string) => {
      w.phase = phase;
      w.since = city.hours;
      city.lotVersion++;
      const msg = siteName(site) + " · " + text;
      news.push("🏘️ " + msg);
      log(city, "🏘️", msg);
    };
    if (w.phase === "moving") {
      let move = Math.ceil(w.households * elapsed / DURATIONS.moving) - w.away;
      for (const i of site.cells) {
        const id = city.cells[i].lot;
        if (id === null) continue;
        const lot = city.lots.get(id)!;
        const n = Math.min(move, lot.occupants);
        w.away += n;
        lot.occupants -= n;
        move -= n;
      }
      if (elapsed >= DURATIONS.moving) {
        for (const i of site.cells) {
          const id = city.cells[i].lot;
          if (id !== null) city.removeLot(id);
        }
        change("demolition", "모두 이사해 기존 집을 철거하고 있어요");
      }
    } else if (w.phase === "demolition" && elapsed >= DURATIONS.demolition) {
      for (const t of w.layout.towers) {
        const lot = city.addLot("residential", t.i % GRID, Math.floor(t.i / GRID), 2, 4, DURATIONS.building);
        lot.tower = t;
      }
      change("building", `아파트 ${w.layout.towers.length}개 동을 짓기 시작했어요`);
    } else if (w.phase === "building") {
      const complete = elapsed >= DURATIONS.building;
      w.layout.towers.forEach((t, k) => {
        const lot = city.lots.get(city.cells[t.i].lot!)!;
        lot.progress = Math.min(1, elapsed / DURATIONS.building);
        lot.buildLeft = Math.max(0, DURATIONS.building - elapsed);
        if (!complete) return;
        lot.stage = "built";
        lot.builtAt = city.hours;
        lot.occupants = Math.ceil(w.away / (w.layout.towers.length - k));
        w.away -= lot.occupants;
      });
      if (complete) change("complete", `기존 ${w.households}가구가 돌아왔어요. 빈집에는 새 이웃이 들어올 수 있어요`);
    }
  }
  return reserved;
}
