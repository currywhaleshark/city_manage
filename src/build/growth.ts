import { ZONE_LEVELS, ZONE_NAMES, type Zone } from "./buildings";
import { BuildCity, DIRS, GRID, RIVER, cellIndex, singleMax, zoneMax, type Lot } from "./city";
import { COSTS, FACILITY_TYPES, SEWAGE_CAPACITY, type FacilityKind } from "./facilities";
import { updateServices } from "./services";
import { inApprovedSite, updateRedevelopment } from "./redevelopment";
import { advanceEstates, units } from "./estate";
import { TAX_LEVELS, policyUpkeep } from "./policies";
import {
  ACTIVITY_TYPES,
  REBUILD_CAPACITY,
  REBUILD_HOLD,
  REBUILD_WAIT,
  VOTE_EVERY,
  VOTE_PEOPLE,
  activityAt,
  addTrust,
  blockKey,
  councilDay,
  decideVote,
  log,
  openVote,
  proposeRebuild,
  type RebuildChoice,
} from "./community";

/**
 * Demand, satisfaction and growth of the build mode.
 * Run once per game hour. Numbers are first guesses to be tuned by playing.
 */

export const ZONES: Zone[] = ["residential", "commercial", "industrial"];

export interface Totals {
  households: number;
  /** Jobs in shops and works. */
  jobs: number;
  /** Shops' capacity to serve households. */
  service: number;
  goodsNeed: number;
  goodsMade: number;
}

export interface Demand {
  value: Record<Zone, number>;
  reason: Record<Zone, string>;
}

export interface Reason {
  icon: string;
  text: string;
  delta: number;
}

export interface Satisfaction {
  score: number;
  reasons: Reason[];
}

/** Each shop employs 4 people and serves 6 households; each works worker makes 1 unit of goods. */
const JOBS_PER_SHOP = 4;
const HOUSEHOLDS_PER_SHOP = 6;
const GOODS_PER_SHOP = 3;

/** Satisfaction needed to move in, and to grow from each level to the next. */
export const MOVE_IN = 45;
export const growThreshold = (level: number) => 55 + 8 * (level - 1);
/** Game hours a building stands before it can be rebuilt bigger. */
export const SETTLE_HOURS = 18;
export const BUILD_HOURS = { new: 3, rebuild: 4, merge: 8 };
/** Below this, people start moving out (shops close, workers leave). */
export const MOVE_OUT = 35;

export function capacity(zone: Zone, level: number, seed: number) {
  const [a, b] = ZONE_LEVELS[zone][level - 1].capacity;
  return a + (Math.abs(seed) % (b - a + 1));
}

/** Capacity of a lot, smaller when a rebuild meeting agreed on fewer floors or a garden. */
export function lotCapacity(lot: Lot) {
  if (lot.tower) return units(lot.tower);
  const c = capacity(lot.zone, lot.level, lot.seed);
  return lot.rebuild ? Math.round(c * REBUILD_CAPACITY[lot.rebuild]) : c;
}

export function totals(city: BuildCity): Totals {
  const t: Totals = { households: 0, jobs: 0, service: 0, goodsNeed: 0, goodsMade: 0 };
  for (const lot of city.lots.values()) {
    if (lot.zone === "residential") t.households += lot.occupants;
    else if (lot.zone === "commercial") {
      t.jobs += lot.occupants * JOBS_PER_SHOP;
      t.service += lot.occupants * HOUSEHOLDS_PER_SHOP;
      t.goodsNeed += lot.occupants * GOODS_PER_SHOP;
    } else {
      t.jobs += lot.occupants;
      t.goodsMade += lot.occupants;
    }
  }
  return t;
}

const clamp = (v: number, lo = -1, hi = 1) => Math.max(lo, Math.min(hi, v));

export function demand(t: Totals): Demand {
  const labourShort = Math.max(0, t.jobs - t.households) / Math.max(10, t.households);
  const res = clamp((t.jobs - t.households + 10) / Math.max(12, t.households * 0.4));
  const com = clamp((t.households - t.service + 3) / Math.max(10, t.households * 0.3) - labourShort * 0.6);
  const ind = clamp((t.goodsNeed - t.goodsMade + 6) / Math.max(10, t.goodsNeed * 0.4) - labourShort * 0.6);
  const reason: Record<Zone, string> = {
    residential:
      res > 0.05
        ? t.jobs > t.households
          ? "일자리가 남아서 이사 오고 싶은 사람이 많아요."
          : "새 동네에 살아 보고 싶은 사람이 있어요."
        : "일할 곳이 부족해서 이사 오려는 사람이 줄었어요. 가게나 공장이 필요해요.",
    commercial:
      com > 0.05
        ? "주민은 많은데 장 볼 곳이 부족해요."
        : labourShort > 0.2
          ? "가게에서 일할 사람이 부족해요. 집이 더 필요해요."
          : "지금은 가게가 충분해요.",
    industrial:
      ind > 0.05
        ? t.goodsNeed > t.goodsMade
          ? "가게에 팔 물건이 더 필요해요."
          : "물건을 만들 공장을 찾는 사람이 있어요."
        : labourShort > 0.2
          ? "공장에서 일할 사람이 부족해요. 집이 더 필요해요."
          : "지금은 물건이 충분해요.",
  };
  return { value: { residential: res, commercial: com, industrial: ind }, reason };
}

/** Where things are, gathered once per hour for satisfaction checks. */
export interface Context {
  totals: Totals;
  shops: { x: number; z: number; n: number }[];
  works: { x: number; z: number; n: number }[];
  homes: { x: number; z: number; n: number }[];
  /** 0..1 share of stopped cars per road cell, from the traffic model. */
  congestion?: Float32Array;
  /** Working facilities (none while upkeep is unpaid), by kind. */
  facilities: Record<FacilityKind, { x: number; z: number; buffer?: boolean }[]>;
  /** Share of households whose waste water reaches the river untreated (0..1). */
  untreated: number;
  /** Working schools with their id, for crowding. */
  schools: { id: number; x: number; z: number }[];
}

const lotPoint = (lot: Lot) => ({ x: lot.x + (lot.size - 1) / 2, z: lot.z + (lot.size - 1) / 2 });

export function context(city: BuildCity, congestion?: Float32Array): Context {
  const facilities: Context["facilities"] = { school: [], park: [], library: [], community: [], recycling: [], sewage: [], parking: [] };
  const schools: Context["schools"] = [];
  if (!city.unpaid)
    for (const f of city.facilities.values()) {
      const c = { x: f.x + (f.size - 1) / 2, z: f.z + (f.size - 1) / 2 };
      facilities[f.kind].push({ ...c, buffer: f.buffer });
      if (f.kind === "school") schools.push({ id: f.id, ...c });
    }
  const t = totals(city);
  const untreated = t.households > 0 ? Math.max(0, t.households - facilities.sewage.length * SEWAGE_CAPACITY) / t.households : 0;
  const ctx: Context = { totals: t, shops: [], works: [], homes: [], congestion, facilities, untreated, schools };
  for (const lot of city.lots.values()) {
    if (lot.stage !== "built" && lot.occupants === 0) continue;
    const p = { ...lotPoint(lot), n: lot.occupants };
    if (lot.zone === "commercial") ctx.shops.push(p);
    else if (lot.zone === "industrial") ctx.works.push(p);
    else ctx.homes.push(p);
  }
  return ctx;
}

const dist = (a: { x: number; z: number }, b: { x: number; z: number }) => Math.hypot(a.x - b.x, a.z - b.z);

/** Satisfaction of a lot (or of a planned lot at x/z) with the reasons behind it. */
export function satisfaction(
  city: BuildCity,
  ctx: Context,
  zone: Zone,
  at: { x: number; z: number; size: 1 | 2 },
): Satisfaction {
  const p = { x: at.x + (at.size - 1) / 2, z: at.z + (at.size - 1) / 2 };
  const reasons: Reason[] = [];
  const add = (icon: string, text: string, delta: number) => reasons.push({ icon, text, delta });
  let access: ReturnType<BuildCity["accessRoad"]> = null;
  for (let dz = 0; dz < at.size; dz++)
    for (let dx = 0; dx < at.size; dx++) {
      const a = city.accessRoad(at.x + dx, at.z + dz);
      if (a && (!access || (a.connected && !access.connected))) access = a;
    }
  if (!access?.connected) add("🚧", "바깥으로 이어진 길이 없어요", -45);
  const jam = access && ctx.congestion ? ctx.congestion[city.roads.nodes[cellIndex(access.x, access.z)]] : 0;
  if (jam > 0.35) add("🚗", "앞길이 자주 막혀요", -Math.round(jam * 20));

  const nearest = (list: { x: number; z: number }[]) => list.reduce((m, q) => Math.min(m, dist(p, q)), Infinity);
  // rubbish at this lot and next door
  const own = (at as Partial<Lot>).garbage ?? 0;
  let neighbourBags = 0;
  for (let dz = -1; dz <= at.size; dz++)
    for (let dx = -1; dx <= at.size; dx++) {
      const id = city.cell(at.x + dx, at.z + dz)?.lot;
      if (id == null || (dx >= 0 && dz >= 0 && dx < at.size && dz < at.size)) continue;
      neighbourBags = Math.max(neighbourBags, city.lots.get(id)?.garbage ?? 0);
    }
  if (own >= 4) add("🗑️", "쓰레기가 쌓였어요", zone === "residential" ? -12 : zone === "commercial" ? -8 : -5);
  else if (neighbourBags >= 6) add("🗑️", "옆집 쓰레기 냄새가 나요", -5);
  // cars parked in the street nearby
  let parkedNear = 0;
  for (let dz = -1; dz <= at.size; dz++)
    for (let dx = -1; dx <= at.size; dx++) {
      const c = city.cell(at.x + dx, at.z + dz);
      if (c?.road) parkedNear = Math.max(parkedNear, city.services.parked.get(cellIndex(at.x + dx, at.z + dz)) ?? 0);
    }
  if (parkedNear >= 2)
    add("🚙", zone === "commercial" ? "손님이 차 댈 곳이 없어요" : "길가 주차 때문에 다니기 힘들어요", zone === "commercial" ? -4 : -6);
  // policies people feel
  const policy = city.policies;
  const lotId = (at as Partial<Lot>).id;
  const tax = TAX_LEVELS[policy.tax].satisfaction;
  if (tax && zone !== "industrial") add("💰", tax > 0 ? "세금이 적어요" : "세금이 비싸요", tax);
  if (policy.bus && !city.unpaid && zone === "residential") add("🚌", "마을버스로 다니기 편해요", 3);
  if (zone === "commercial" && lotId !== undefined) {
    if (city.services.patrolled.has(lotId)) add("👮", "주차 단속으로 손님이 줄었어요", -6);
    else if (city.services.carParkShops.has(lotId)) add("🅿️", "공동주차장이 가까워요", 4);
  }
  const toRiver = p.x < RIVER.x0 ? RIVER.x0 - p.x : p.x > RIVER.x1 ? p.x - RIVER.x1 : 0;
  if (zone === "industrial" && policy.factoryRule && toRiver <= 5) add("🏭", "폐수를 정화하는 비용이 들어요", -6);
  // trust in the town hall, and the council's market
  const trust = city.community.trust;
  if (zone === "residential" && trust >= 70) add("🤝", "시청이 우리 이야기를 들어요", 3);
  else if (zone === "residential" && trust < 30) add("😠", "시청이 우리 말을 안 들어요", -5);
  if (zone === "commercial") {
    const market = Math.round(5 * activityAt(city, "market", p));
    if (market > 0) add(ACTIVITY_TYPES.market.emoji, "동네 장터로 손님이 늘었어요", market);
  }
  const within = (list: { x: number; z: number; n: number }[], r: number) =>
    list.reduce((s, q) => s + (dist(p, q) <= r ? q.n : 0), 0);

  let base = 60;
  if (zone === "residential") {
    const shop = nearest(ctx.shops);
    if (shop <= 6) add("🛒", "가게가 가까워요", 10);
    else add("🛒", "장 볼 곳이 멀어요", -8);
    const work = nearest(ctx.works);
    const parkNear = nearest(ctx.facilities.park) <= 3;
    if (work <= 2.5) add("🏭", parkNear ? "공장 소리가 커요 (공원이 조금 막아 줘요)" : "공장 소리가 커요", parkNear ? -15 : -25);
    else if (work <= 5) add("🏭", "공장이 가까워요", parkNear ? -4 : -10);
    const f = ctx.facilities;
    const hh = ctx.totals.households;
    let school: { id: number; d: number } | null = null;
    for (const sc of ctx.schools) {
      const d = dist(p, sc);
      if (d <= FACILITY_TYPES.school.radius && (!school || d < school.d)) school = { id: sc.id, d };
    }
    if (school) {
      add("🏫", "학교가 가까워요", 12);
      if ((city.services.schoolLoad.get(school.id) ?? 0) > 1) add("🏫", "학교가 붐벼요", -8);
    } else if (hh >= 30) add("🏫", "학교가 멀어요", -10);
    if (nearest(f.park) <= FACILITY_TYPES.park.radius) add("🌳", "공원이 가까워요", 8);
    if (nearest(f.library) <= FACILITY_TYPES.library.radius) add("📚", "도서관이 가까워요", 6);
    if (nearest(f.community) <= FACILITY_TYPES.community.radius) add("🏛️", "주민센터가 가까워요", 4);
    if (nearest(f.recycling.filter((q) => !q.buffer)) <= 2.5) add("♻️", "자원순환센터 냄새가 나요", -8);
    if (nearest(f.sewage.filter((q) => !q.buffer)) <= 2.5) add("💧", "하수처리시설이 가까워요", -6);
    // a small park inside a rebuilt block, agreed at its rebuild meeting
    let garden = false;
    for (const l of city.lots.values())
      if (l.rebuild === "garden" && l.stage === "built" && Math.hypot(l.x + 0.5 - p.x, l.z + 0.5 - p.z) <= 3.5) garden = true;
    if (garden) add("🌷", "단지 안 공원이 가까워요", 4);
    if (city.community.redevelopments.some((s) => s.works?.phase === "complete" && s.cells.includes(s.works.layout.playground) &&
        Math.hypot((s.works.layout.playground % GRID) - p.x, Math.floor(s.works.layout.playground / GRID) - p.z) <= 4))
      add("🛝", "단지 놀이터가 가까워요", 3);
    const river = toRiver;
    const dirt = city.services.river[Math.max(0, Math.min(GRID - 1, Math.round(p.z)))];
    if (river <= 4 && dirt > 0.3) add("🤢", "강에서 냄새가 나요", -Math.round(4 + 12 * dirt));
    if (ctx.totals.households > 10 && ctx.totals.jobs < ctx.totals.households * 0.6)
      add("💼", "동네에 일할 곳이 적어요", -8);
    let trees = 0;
    for (let dz = -2; dz <= 2; dz++)
      for (let dx = -2; dx <= 2; dx++) if (city.cell(at.x + dx, at.z + dz)?.tree) trees++;
    if (trees >= 2) add("🌳", "나무가 많아요", 5);
  } else if (zone === "commercial") {
    base = 55;
    const customers = within(ctx.homes, 8);
    if (customers >= 30) add("👥", "손님이 많아요", 20);
    else if (customers >= 10) add("👥", "손님이 꽤 있어요", 8);
    else add("👥", "손님이 적어요", -15);
    if (ctx.works.length) add("📦", "가까운 공장에서 물건이 와요", 5);
    else add("📦", "물건을 멀리서 가져와요", -5);
  } else {
    if (ctx.totals.households >= ctx.totals.jobs) add("👷", "일할 사람이 충분해요", 10);
    else add("👷", "일할 사람이 부족해요", -10);
    const home = nearest(ctx.homes);
    if (home <= 2.5) add("🏠", "집이 너무 가까워서 눈치가 보여요", -5);
  }
  const score = Math.max(0, Math.min(100, Math.round(base + reasons.reduce((s, r) => s + r.delta, 0))));
  return { score, reasons };
}

/**
 * 2×2 block (top-left cell) this lot could merge into for the zone's last level, if any.
 * Cells on a road must hold a built single-cell lot of the same zone at the level below the top;
 * back cells (not on a road) must be painted with the same zone and still empty, kept for the big building.
 */
export function mergeBlock(city: BuildCity, lot: Lot): { x: number; z: number } | null {
  if (lot.size !== 1) return null;
  const need = singleMax(lot.zone);
  for (const [ox, oz] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
    const bx = lot.x - ox, bz = lot.z - oz;
    if (lot.zone === "residential" && inApprovedSite(city, bx, bz)) continue;
    let ok = true, front = 0, back = 0;
    for (let dz = 0; dz < 2 && ok; dz++)
      for (let dx = 0; dx < 2 && ok; dx++) {
        const x = bx + dx, z = bz + dz;
        const c = city.cell(x, z);
        if (!c || c.water || c.road || c.zone !== lot.zone) {
          ok = false;
          break;
        }
        const other = c.lot != null ? city.lots.get(c.lot) : undefined;
        const ready = !!other && other.size === 1 && other.stage === "built" && other.level >= need;
        if (city.frontsRoad(x, z)) {
          if (!ready) ok = false;
          front++;
        } else {
          if (other && !ready) ok = false;
          back++;
        }
      }
    if (ok && front > 0 && back + front === 4) return { x: bx, z: bz };
  }
  return null;
}

/** One-line growth status for the lot inspector. */
export function growthStatus(city: BuildCity, lot: Lot, sat: Satisfaction, d: Demand): string {
  if (lot.stage === "construction") return `🏗️ 짓는 중이에요 (${Math.round(lot.progress * 100)}%)`;
  if (lot.tower) return `🏘️ ${lot.tower.floors}층 · ${lot.occupants} / ${units(lot.tower)}가구 입주`;
  if (lot.level >= zoneMax(lot.zone)) return "⭐ 이 구역에서 가장 큰 건물이에요";
  if (lot.zone === "residential" && city.community.redevelopments.some((s) => s.approval && s.cells.includes(cellIndex(lot.x, lot.z))))
    return "🏘️ 단지 재개발을 승인한 곳이에요. 이 집을 옆집과 따로 합치지 않아요.";
  if (sat.score < growThreshold(lot.level)) return "😐 더 살기 좋아지면 커질 수 있어요";
  if (d.value[lot.zone] <= 0.1) return `📉 지금은 ${ZONE_NAMES[lot.zone].name} 건물이 더 필요하지 않아요`;
  if (city.hours - lot.builtAt < SETTLE_HOURS) return "⏳ 지은 지 얼마 안 됐어요";
  if (lot.level === singleMax(lot.zone) && !mergeBlock(city, lot))
    return "😊 커지고 싶지만 땅이 모자라요. 옆 칸 건물도 다 자라고, 뒤쪽에 같은 구역 빈 땅이 있어야 2×2 큰 건물이 돼요";
  return "📈 곧 커질 거예요";
}

export interface HourResult {
  demand: Demand;
  satisfaction: Map<number, Satisfaction>;
  /** Short news for the player, e.g. first move-in. */
  news: string[];
}

/** Advance growth by one game hour. */
export function stepHour(city: BuildCity, congestion?: Float32Array): HourResult {
  const news: string[] = [];
  city.hours += 1;
  if (city.hours % 24 === 6) news.push(...payDay(city));
  const estates = advanceEstates(city, news);
  // 1. construction
  for (const lot of city.lots.values()) {
    if (lot.stage !== "construction" || estates.has(cellIndex(lot.x, lot.z))) continue;
    lot.buildLeft -= 1;
    lot.progress = Math.min(1, 1 - lot.buildLeft / lot.buildTotal);
    if (lot.buildLeft <= 0) {
      lot.stage = "built";
      lot.progress = 1;
      lot.builtAt = city.hours;
      const before = lot.occupants;
      lot.occupants = lot.rebuild ? lotCapacity(lot) : Math.max(lot.occupants, lotCapacity(lot));
      city.lotVersion++;
      if (before === 0 && lot.zone === "residential" && totals(city).households === lot.occupants)
        news.push("🎉 첫 주민이 이사 왔어요!");
    }
  }
  city.services = updateServices(city);
  let ctx = context(city, congestion);
  const d = demand(ctx.totals);
  // 2. new buildings on empty zoned cells
  const conn = city.connectedRoads();
  for (const zone of ZONES) {
    const dv = d.value[zone];
    if (dv <= 0.05) continue;
    // at most one or two new buildings per zone each hour, so growth is easy to follow
    let budget = city.rng.next() < 0.6 ? (dv > 0.6 ? 2 : 1) : 0;
    const candidates: number[] = [];
    for (let i = 0; i < GRID * GRID; i++) {
      const c = city.cells[i];
      if (c.zone !== zone || c.lot !== null || estates.has(i)) continue;
      // single-cell buildings need their own street front; back cells wait for a 2×2 building
      const a = city.accessRoad(i % GRID, (i / GRID) | 0, 1);
      if (a && conn[cellIndex(a.x, a.z)]) candidates.push(i);
    }
    while (budget > 0 && candidates.length) {
      const k = Math.floor(city.rng.next() * candidates.length);
      const i = candidates.splice(k, 1)[0];
      const x = i % GRID, z = (i / GRID) | 0;
      if (satisfaction(city, ctx, zone, { x, z, size: 1 }).score < MOVE_IN) continue;
      city.addLot(zone, x, z, 1, 1, BUILD_HOURS.new);
      budget--;
    }
  }
  // 3. rebuilding bigger
  ctx = context(city, congestion);
  for (const lot of [...city.lots.values()]) {
    if (estates.has(cellIndex(lot.x, lot.z))) continue;
    if (!city.lots.has(lot.id) || lot.stage !== "built" || lot.level >= zoneMax(lot.zone)) continue;
    if (city.hours - lot.builtAt < SETTLE_HOURS || d.value[lot.zone] <= 0.1) continue;
    const sat = satisfaction(city, ctx, lot.zone, lot);
    if (sat.score < growThreshold(lot.level)) continue;
    if (lot.level < singleMax(lot.zone)) {
      if (city.rng.next() < 0.08) {
        lot.level += 1;
        lot.stage = "construction";
        lot.progress = 0;
        lot.buildLeft = lot.buildTotal = BUILD_HOURS.rebuild;
        city.lotVersion++;
      }
    } else {
      const block = mergeBlock(city, lot);
      if (!block || city.rng.next() >= 0.08) continue;
      // four lots and their neighbours are affected: ask at a rebuild meeting first
      if (proposeRebuild(city, lot.zone, block.x, block.z))
        news.push(`🏗️ ${ZONE_LEVELS[lot.zone][zoneMax(lot.zone) - 1].name} 재건축 제안이 왔어요. 지도 위 🏗️ 표시를 눌러 정해 주세요`);
    }
  }
  news.push(...communityHour(city));
  ctx = context(city, congestion);
  const sats = new Map<number, Satisfaction>();
  for (const lot of city.lots.values()) sats.set(lot.id, satisfaction(city, ctx, lot.zone, lot));
  // participatory budget: opens every few days once the town is big enough
  const c = city.community;
  if (city.hours % 24 === 10 && !c.vote && ctx.totals.households * 2.4 >= VOTE_PEOPLE && city.hours - c.lastVote >= VOTE_EVERY && openVote(city, sats))
    news.push("🗳️ 주민참여예산 투표가 열렸어요! 🗣️ 주민 카드에서 결과를 보세요");
  // 4. people move out of places they dislike, and back in when things improve
  let leaving = 0;
  for (const lot of city.lots.values()) {
    if (estates.has(cellIndex(lot.x, lot.z)) && (!lot.tower || lot.builtAt === city.hours)) continue;
    if (lot.stage !== "built") continue;
    const sat = sats.get(lot.id)!.score;
    const cap = lotCapacity(lot);
    if (sat < MOVE_OUT && lot.occupants > 0 && city.rng.next() < 0.12) {
      lot.occupants -= 1;
      leaving++;
      if (lot.occupants === 0) city.lotVersion++;
    } else if (sat >= MOVE_IN && lot.occupants < cap && d.value[lot.zone] > 0.05 && city.rng.next() < 0.2) {
      if (lot.occupants === 0) city.lotVersion++;
      lot.occupants += 1;
    }
  }
  if (leaving && city.hours % 6 === 0) news.push("😟 살기 불편해서 떠나는 사람이 생겼어요. 건물을 눌러 이유를 찾아보세요");
  news.push(...updateRedevelopment(city, true));
  return { demand: demand(context(city, congestion).totals), satisfaction: sats, news };
}

/** Start the 2×2 rebuild of a block (after the rebuild meeting). */
export function startMerge(city: BuildCity, zone: Zone, bx: number, bz: number, rebuild?: "low" | "garden") {
  let occupants = 0;
  for (let dz = 0; dz < 2; dz++)
    for (let dx = 0; dx < 2; dx++) {
      const id = city.cell(bx + dx, bz + dz)!.lot;
      if (id === null) continue;
      occupants += city.lots.get(id)!.occupants;
      city.removeLot(id);
    }
  const lot = city.addLot(zone, bx, bz, 2, zoneMax(zone), BUILD_HOURS.merge, occupants);
  if (rebuild) lot.rebuild = rebuild;
  return lot;
}

/** Is the block of a rebuild proposal still ready to merge? */
function blockReady(city: BuildCity, zone: Zone, bx: number, bz: number) {
  for (let dz = 0; dz < 2; dz++)
    for (let dx = 0; dx < 2; dx++) {
      const id = city.cell(bx + dx, bz + dz)?.lot;
      if (id == null) continue;
      const lot = city.lots.get(id)!;
      if (lot.zone !== zone || lot.size !== 1) return false;
      return !!mergeBlock(city, lot) && mergeBlock(city, lot)!.x === bx && mergeBlock(city, lot)!.z === bz;
    }
  return false;
}

/** The student's choice at a rebuild meeting. */
export function decideRebuild(city: BuildCity, id: number, choice: RebuildChoice): { ok: boolean; msg: string } {
  const c = city.community;
  const p = c.rebuilds.find((r) => r.id === id);
  if (!p) return { ok: false, msg: "이미 정한 제안이에요" };
  c.rebuilds = c.rebuilds.filter((r) => r.id !== id);
  const name = ZONE_LEVELS[p.zone][zoneMax(p.zone) - 1].name;
  if (choice === "later") {
    c.rebuildHold.set(blockKey(p.x, p.z), city.hours + REBUILD_HOLD);
    log(city, "⏸️", `${name} 재건축을 미뤘어요`);
    return { ok: true, msg: "⏸️ 이번에는 미뤘어요" };
  }
  if (!blockReady(city, p.zone, p.x, p.z)) return { ok: false, msg: "그사이 땅이 바뀌어서 합칠 수 없어요" };
  startMerge(city, p.zone, p.x, p.z, choice === "go" ? undefined : choice);
  if (choice === "go") addTrust(city, -3, "🏗️", `반대 의견이 있었지만 ${name} 재건축을 그대로 진행했어요`);
  else addTrust(city, 2, "🏗️", `${name} 재건축을 ${choice === "low" ? "층수를 낮춰" : "단지 안 공원을 두고"} 진행했어요`);
  return { ok: true, msg: `🏗️ ${name} 공사가 시작됐어요!` };
}

/** Hourly upkeep of participation: undecided rebuilds are put off, councils meet each morning, votes close. */
function communityHour(city: BuildCity): string[] {
  const news: string[] = [];
  const c = city.community;
  for (const p of [...c.rebuilds]) {
    if (!blockReady(city, p.zone, p.x, p.z)) {
      c.rebuilds = c.rebuilds.filter((r) => r !== p);
      continue;
    }
    if (city.hours - p.since >= REBUILD_WAIT) {
      c.rebuilds = c.rebuilds.filter((r) => r !== p);
      c.rebuildHold.set(blockKey(p.x, p.z), city.hours + REBUILD_HOLD);
      addTrust(city, -1, "⏸️", "재건축 제안에 답하지 않아 미뤄졌어요");
    }
  }
  for (const [k, until] of c.rebuildHold) if (until <= city.hours) c.rebuildHold.delete(k);
  if (city.hours % 24 === 6) news.push(...councilDay(city));
  if (c.vote && city.hours - c.vote.opened >= 24) {
    const r = decideVote(city, false);
    news.push(r.ok ? "🗳️ 시간이 지나 주민참여예산을 투표 결과대로 했어요" : "🗳️ 주민참여예산을 하지 못하고 투표가 끝났어요");
  }
  return news;
}

/** Daily upkeep split into facilities, roads and policies. */
export function upkeepParts(city: BuildCity) {
  const facilities = [...city.facilities.values()].reduce((s, f) => s + FACILITY_TYPES[f.kind].upkeep, 0);
  let roadCells = 0;
  for (const c of city.cells) if (c.road) roadCells++;
  const roads = Math.round(roadCells / COSTS.roadCellsPerUpkeep);
  const centres = [...city.facilities.values()].filter((f) => f.kind === "recycling").length;
  const policies = policyUpkeep(city.policies, centres);
  return { facilities, roads, policies, total: facilities + roads + policies };
}

/** Taxes one morning brings in at the current tax level. */
export function dailyIncome(city: BuildCity) {
  const t = totals(city);
  let shops = 0, workers = 0;
  for (const lot of city.lots.values())
    if (lot.zone === "commercial") shops += lot.occupants;
    else if (lot.zone === "industrial") workers += lot.occupants;
  const base = t.households * COSTS.taxPerHousehold + shops * COSTS.taxPerShop + workers * COSTS.taxPerWorker;
  return Math.round(base * TAX_LEVELS[city.policies.tax].rate);
}

/** Morning taxes in, upkeep out. Without enough money, facilities and paid policies pause for the day. */
export function payDay(city: BuildCity): string[] {
  const income = dailyIncome(city);
  const upkeep = upkeepParts(city).total;
  city.budget += income;
  city.lastIncome = income;
  city.lastUpkeep = upkeep;
  const wasUnpaid = city.unpaid;
  if (city.budget >= upkeep) {
    city.budget -= upkeep;
    city.unpaid = false;
    return [wasUnpaid ? "✅ 운영비를 내서 시설이 다시 문을 열었어요" : `💰 세금 ${income}이 들어오고 운영비 ${upkeep}을 냈어요`];
  }
  city.unpaid = true;
  return ["⚠️ 예산이 모자라 시설 운영비를 못 냈어요. 오늘은 시설이 문을 닫아요"];
}
