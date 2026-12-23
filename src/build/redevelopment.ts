import { DIRS, GRID, cellIndex, type BuildCity, type Lot } from "./city";
import { addTrust, log } from "./community";
import { PHASES, connectGates, squareAt, units, type EstateWorks } from "./estate";

/** Game balance, in cells, occupied homes, and game hours. */
export const SITE_CELLS = 12;
export const SITE_HOMES = 6;
export const MEETING_HOUR = 9;
export const requiredMembers = (households: number) => Math.ceil(households * 2 / 3);
export const REVIEW_DELAY = 48;
export const MOVING_GRANT = 2;
export const APPROVAL_TRUST = { direct: -6, original: -2, support: 3 } as const;
export type Approval = keyof typeof APPROVAL_TRUST;
export type ReviewAction = Approval | "hear" | "defer";

interface Hearing {
  hour: number;
  households: number;
  yes: number;
  conditional: number;
  no: number;
}

export interface Redevelopment {
  village: number;
  district: number;
  cells: number[];
  since: number;
  lastMeeting: number | null;
  formed: number | null;
  households: number;
  /** Joining households by lot id. A replacement building cannot inherit support. */
  members: Record<number, number>;
  /** Formation itself files the first application, including for older saves. */
  hearing?: Hearing;
  deferredUntil?: number;
  approval?: { hour: number; plan: Approval; households: number; reserved: number };
  works?: EstateWorks;
}

export const joined = (site: Redevelopment) => Object.values(site.members).reduce((sum, n) => sum + n, 0);
export const siteName = (site: Redevelopment) => `새봄 ${site.village}마을 ${site.district}구역`;
export const awaitingMayor = (site: Redevelopment) =>
  site.formed !== null && site.deferredUntil === undefined && !site.approval;

export function siteStage(site: Redevelopment) {
  if (site.works) return PHASES[site.works.phase];
  if (site.approval) return site.approval.plan === "support" ? "이사비 지원 승인" : "사업 승인";
  if (site.deferredUntil !== undefined) return "승인 보류";
  if (site.formed === null) return "재개발 후보지";
  return site.hearing ? "공청회 완료" : "승인 요청";
}

/** Include all affected homes, even if a road edit cut off a household's access. */
export function siteImpact(city: BuildCity, site: Redevelopment) {
  let buildings = 0, households = 0;
  for (const i of site.cells) {
    const id = city.cells[i].lot;
    if (id === null) continue;
    const lot = city.lots.get(id)!;
    buildings++;
    households += lot.occupants;
  }
  return { buildings, households, cost: MOVING_GRANT * households };
}

/** Membership is support for organising. Even members may oppose this specific plan.
 * Snapshot the simulated opinions once, without consuming the city's growth RNG. */
function opinions(city: BuildCity, site: Redevelopment, households: number): Hearing {
  const members = joined(site);
  const others = households - members;
  const trust = city.community.trust / 100;
  const no = Math.max(1, Math.round(members * 0.1 + others * (0.65 - 0.2 * trust)));
  // Keep all three speakers represented even in a six-household neighbourhood.
  const yes = Math.min(households - no - 1, Math.round(members * (0.55 + 0.2 * trust) + others * 0.15));
  return { hour: city.hours, households, yes, conditional: households - yes - no, no };
}

export function reviewRedevelopment(city: BuildCity, site: Redevelopment, action: ReviewAction) {
  // Reconcile edits before spending money. Matching village numbers are not proof
  // that the same land and application still exist.
  updateRedevelopment(city);
  if (!city.community.redevelopments.includes(site) || !awaitingMayor(site))
    return { ok: false, msg: "지금 결정할 수 있는 신청이 아니에요." };
  const name = siteName(site);
  const { households, cost } = siteImpact(city, site);
  if (action === "defer") {
    site.deferredUntil = city.hours + REVIEW_DELAY;
    log(city, "⏸️", `${name} 사업 승인을 이틀 미뤘어요`);
    return { ok: true, msg: "이틀 뒤에 조합이 다시 신청해요." };
  }
  if (action === "hear") {
    if (site.hearing) return { ok: false, msg: "이미 공청회를 열었어요." };
    const h = opinions(city, site, households);
    site.hearing = h;
    log(city, "🗣️", `${name} 공청회 · 찬성 ${h.yes}가구, 이사비 지원 시 찬성 ${h.conditional}가구, 반대 ${h.no}가구`);
    return { ok: true, msg: "공청회 의견을 동네 수첩에 남겼어요." };
  }
  if (action === "direct" ? site.hearing : !site.hearing)
    return { ok: false, msg: "공청회 진행 상황을 다시 확인해 주세요." };
  const reserved = action === "support" ? cost : 0;
  if (reserved > city.budget) return { ok: false, msg: "이사비를 마련할 예산이 부족해요." };
  city.budget -= reserved;
  site.approval = { hour: city.hours, plan: action, households, reserved };
  city.community.rebuilds = city.community.rebuilds.filter((p) => !inApprovedSite(city, p.x, p.z));
  const plan = reserved ? `이사비 💰${reserved} 확보 후` : action === "direct" ? "공청회 없이" : "공청회 뒤 원안대로";
  addTrust(city, APPROVAL_TRUST[action], "🏘️", `${name} 재개발을 ${plan} 승인했어요`);
  return { ok: true, msg: `${name} 사업 승인 완료 · 이주와 철거는 아직 시작하지 않아요.` };
}

export function inApprovedSite(city: BuildCity, x: number, z: number) {
  if (x < 0 || z < 0 || x >= GRID - 1 || z >= GRID - 1) return false;
  const i = cellIndex(x, z);
  return city.community.redevelopments.some((s) => s.approval &&
    [i, i + 1, i + GRID, i + GRID + 1].some((p) => s.cells.includes(p)));
}

/** Only land that can fit a 2×2 building participates. A narrow tail of
 * zoning cannot join two separate sites. Never span roads or existing towers. */
function footprints(block: number[], available: Set<number>) {
  const land = new Set<number>();
  for (const i of block) {
    if (i % GRID === GRID - 1) continue;
    const square = [i, i + 1, i + GRID, i + GRID + 1];
    if (square.every((p) => available.has(p))) for (const p of square) land.add(p);
  }
  const sites: number[][] = [];
  for (const start of land) {
    const cells = [start];
    land.delete(start);
    for (const p of cells) for (const [dx, dz] of DIRS) {
      const x = p % GRID + dx;
      if (x < 0 || x >= GRID) continue;
      const next = p + dx + dz * GRID;
      if (land.delete(next)) cells.push(next);
    }
    if (cells.length >= SITE_CELLS) sites.push(cells);
  }
  return sites;
}

function homesIn(city: BuildCity, cells: number[]) {
  const homes: Lot[] = [];
  for (const i of cells) {
    const id = city.cells[i].lot;
    const lot = id === null ? undefined : city.lots.get(id);
    // Households stay during an upgrade of the same home.
    if (lot?.occupants && city.lotAccess(lot)?.connected) homes.push(lot);
  }
  return homes;
}

/** An existing site keeps its original boundary when the surrounding town grows.
 * Editing land or opening the game can recheck eligibility but never advances a meeting. */
export function updateRedevelopment(city: BuildCity, hourly = false) {
  const map = city.neighbourhoods;
  const news: string[] = [];
  const announce = (text: string) => {
    log(city, "🏘️", text);
    news.push("🏘️ " + text);
  };
  const available = new Set<number>();
  for (const i of map.byCell.keys()) {
    const id = city.cells[i].lot;
    if (id === null || city.lots.get(id)?.size === 1) available.add(i);
  }
  const sites: Redevelopment[] = [];
  const withdraw = (site: Redevelopment) => {
    const refund = site.approval?.reserved ?? 0;
    if (refund) {
      city.budget += refund;
      announce(`${siteName(site)} 이사비를 예산으로 돌려놓았어요 · 💰+${refund}`);
    }
    delete site.approval;
    delete site.deferredUntil;
    delete site.hearing;
  };
  const keep = (site: Redevelopment, homes: Lot[]) => {
    for (const i of site.cells) available.delete(i);
    while (sites.some((s) => s.village === site.village && s.district === site.district)) site.district++;
    sites.push(site);
    site.households = homes.reduce((sum, home) => sum + home.occupants, 0);
    const members: Record<number, number> = {};
    for (const home of homes) members[home.id] = Math.min(home.occupants, site.members[home.id] ?? 0);
    site.members = members;
    if (site.formed !== null && !joined(site)) {
      withdraw(site);
      site.formed = null;
      site.since = city.hours;
      announce(`${siteName(site)}에 가입한 가구가 남지 않아 조합원을 다시 모아요`);
    }
    if (hourly && site.deferredUntil !== undefined && city.hours >= site.deferredUntil) {
      delete site.deferredUntil;
      delete site.hearing;
      announce(`${siteName(site)} 조합이 재개발 사업 승인을 다시 요청했어요`);
    }
    if (!hourly || site.formed !== null || city.hours % 24 !== MEETING_HOUR ||
        city.hours - site.since < 12 || site.lastMeeting === city.hours) return;
    site.lastMeeting = city.hours;
    // A trusted town hall makes it easier for neighbours to organise.
    let places = Math.ceil(site.households * (100 + city.community.trust) / 500);
    for (const home of homes) {
      const n = Math.min(places, home.occupants - members[home.id]);
      members[home.id] += n;
      places -= n;
      if (!places) break;
    }
    if (joined(site) >= requiredMembers(site.households)) {
      site.formed = city.hours;
      announce(`${siteName(site)} 주민 ${joined(site)}가구가 재개발조합을 만들었어요. 주민 카드에서 승인 요청을 확인하세요`);
    }
  };
  for (const site of city.community.redevelopments) {
    if (site.works) {
      // Empty homes, cleared ground and new towers are expected during works.
      // A later road widening can remove a finished tower or part of the garden.
      if (site.works.phase === "complete") {
        const layout = site.works.layout;
        const lost = layout.towers.filter((t) => city.lots.get(city.cells[t.i].lot!)?.tower?.i !== t.i);
        if (lost.length || site.cells.some((i) => !map.byCell.has(i))) {
          const removed = new Set(lost.flatMap((t) => squareAt(t.i)));
          layout.towers = layout.towers.filter((t) => !removed.has(t.i));
          if (!layout.towers.length) continue;
          layout.capacity = layout.towers.reduce((sum, t) => sum + units(t), 0);
          site.cells = site.cells.filter((i) => !removed.has(i) && map.byCell.has(i));
          layout.lanes = layout.lanes.filter((l) => site.cells.includes(l.i));
          connectGates(city, layout, true);
        }
        site.households = layout.towers.reduce((sum, t) => sum + city.lots.get(city.cells[t.i].lot!)!.occupants, 0);
      }
      connectGates(city, site.works.layout);
      site.village = map.byCell.get(site.cells[0])?.id ?? site.village;
      while (sites.some((s) => s.village === site.village && s.district === site.district)) site.district++;
      sites.push(site);
      for (const i of site.cells) available.delete(i);
      continue;
    }
    const area = map.byCell.get(site.cells[0]);
    const intact = area && site.cells.every((i) => available.has(i) && map.byCell.get(i) === area);
    const homes = intact ? homesIn(city, site.cells) : [];
    if (!area || homes.length < SITE_HOMES) {
      withdraw(site);
      announce(`${siteName(site)}의 땅이나 참여할 수 있는 집이 달라져 재개발 논의를 마쳤어요`);
      continue;
    }
    site.village = area.id;
    keep(site, homes);
  }
  for (const area of map.areas) for (const block of area.blocks) {
    if (block.length < SITE_CELLS) continue;
    for (const cells of footprints(block, available)) {
      const homes = homesIn(city, cells);
      if (homes.length < SITE_HOMES) continue;
      const site: Redevelopment = {
        village: area.id, district: 1, cells, since: city.hours, lastMeeting: null,
        formed: null, households: 0, members: {},
      };
      keep(site, homes);
      announce(`${siteName(site)} 주민들이 아파트 단지 재개발을 제안했어요. 주민 카드에서 확인해 보세요`);
    }
  }
  city.community.redevelopments = sites;
  return news;
}
