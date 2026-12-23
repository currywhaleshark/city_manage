import type { BuildCity, Lot } from "./city";
import type { Redevelopment } from "./redevelopment";
import { GRID, RIVER, cellIndex } from "./city";
import { FACILITY_TYPES, type Facility, type FacilityKind } from "./facilities";
import type { Satisfaction } from "./growth";
import { POLICY_TYPES } from "./policies";
import { changeTrucks, runOnce, tapClasses, tapSignal } from "./policy-actions";

/**
 * Resident participation and self-government (phase 5): trust in the town hall, meetings before
 * big decisions, rebuild meetings, the residents' council with its own activities, and the
 * participatory budget. Pure rules on the city; the screens live in ui.ts.
 */

// ---------- trust and the town notebook ----------

export interface LogEntry {
  hour: number;
  icon: string;
  text: string;
}

export const TRUST_START = 50;
/** Trust needed (with a community centre) for residents to form a council. */
export const COUNCIL_TRUST = 60;

export function addTrust(city: BuildCity, delta: number, icon: string, text: string) {
  const c = city.community;
  c.trust = Math.max(0, Math.min(100, c.trust + delta));
  log(city, icon, delta ? `${text} (신뢰 ${delta > 0 ? "+" : "−"}${Math.abs(delta)})` : text);
}

export function log(city: BuildCity, icon: string, text: string) {
  const list = city.community.log;
  list.unshift({ hour: city.hours, icon, text });
  if (list.length > 40) list.length = 40;
}

// ---------- meetings before big facilities ----------

export type MeetingKind = "recycling" | "sewage";

export interface MeetingOption {
  id: "build" | "buffer" | "cancel";
  label: string;
  /** What choosing it does, in a few words. */
  effect: string;
  extraCost: number;
}

export interface Meeting {
  title: string;
  voices: { who: string; text: string }[];
  options: MeetingOption[];
}

export const MEETINGS: Record<MeetingKind, Meeting> = {
  recycling: {
    title: "♻️ 자원순환센터를 여기에 지을까요?",
    voices: [
      { who: "골목 주민", text: "쓰레기가 쌓여서 냄새가 나요. 센터가 가까이 있으면 빨리 치워 주겠죠?" },
      { who: "바로 옆집 주민", text: "센터가 우리 집 바로 옆이면 냄새와 트럭 소리가 걱정돼요." },
      { who: "환경미화원", text: "센터가 동네 가운데 있으면 수거차가 덜 돌아도 돼요." },
    ],
    options: [
      { id: "build", label: "그대로 짓기", effect: "바로 옆집은 냄새를 싫어해요", extraCost: 0 },
      { id: "buffer", label: "나무 울타리를 두르고 짓기", effect: "냄새가 줄어 옆집 불만이 없어요", extraCost: 60 },
      { id: "cancel", label: "다른 곳을 찾아보기", effect: "이번에는 짓지 않아요", extraCost: 0 },
    ],
  },
  sewage: {
    title: "💧 하수처리시설을 여기에 지을까요?",
    voices: [
      { who: "강가 주민", text: "강에서 냄새가 나요. 하수를 깨끗하게 해서 보내면 좋겠어요." },
      { who: "가까운 집 주민", text: "처리시설 가까이 살면 냄새가 날까 봐 걱정이에요." },
      { who: "낚시하는 어르신", text: "강이 깨끗해지면 물고기가 돌아올 거예요." },
    ],
    options: [
      { id: "build", label: "그대로 짓기", effect: "가까운 집은 조금 불편해해요", extraCost: 0 },
      { id: "buffer", label: "덮개를 씌우고 짓기", effect: "냄새가 나지 않아 가까운 집도 괜찮아요", extraCost: 80 },
      { id: "cancel", label: "다른 곳을 찾아보기", effect: "이번에는 짓지 않아요", extraCost: 0 },
    ],
  },
};

/** Facilities big enough that neighbours expect to be asked first. */
export const needsMeeting = (kind: FacilityKind): kind is MeetingKind => kind === "recycling" || kind === "sewage";

/** Trust change for building a big facility after a meeting, or without one. */
export const TRUST_MEETING = 4;
export const TRUST_NO_MEETING = -6;

/** Build (or not) after the student chose at a meeting. Returns the facility built, if any. */
export function decideMeeting(city: BuildCity, kind: MeetingKind, x: number, z: number, choice: MeetingOption["id"]): Facility | null {
  const name = FACILITY_TYPES[kind].name;
  if (choice === "cancel") {
    addTrust(city, 2, "🗣️", `주민 회의에서 ${name}을(를) 다른 곳에 짓기로 했어요`);
    return null;
  }
  const option = MEETINGS[kind].options.find((o) => o.id === choice)!;
  if (FACILITY_TYPES[kind].cost + option.extraCost > city.budget) return null;
  const f = city.placeFacility(kind, x, z);
  if (!f) return null;
  if (choice === "buffer") {
    city.budget -= option.extraCost;
    f.buffer = true;
  }
  addTrust(city, TRUST_MEETING, "🗣️", `주민 회의를 열고 ${name}을(를) ${choice === "buffer" ? option.label.replace("짓기", "지었어요") : "지었어요"}`);
  return f;
}

/** Build a big facility without asking anyone. */
export function buildWithoutMeeting(city: BuildCity, kind: MeetingKind, x: number, z: number): Facility | null {
  const f = city.placeFacility(kind, x, z);
  if (f) addTrust(city, TRUST_NO_MEETING, "😠", `주민에게 묻지 않고 ${FACILITY_TYPES[kind].name}을(를) 지었어요`);
  return f;
}

// ---------- rebuild meetings (2×2 merges) ----------

export interface RebuildProposal {
  id: number;
  zone: Lot["zone"];
  /** Top-left cell of the 2×2 block. */
  x: number;
  z: number;
  since: number;
}

export type RebuildChoice = "go" | "low" | "garden" | "later";

export const REBUILD_VOICES: Record<Lot["zone"], { who: string; text: string }[]> = {
  residential: [
    { who: "빌라 주민", text: "새 아파트에 살면 좋겠어요. 엘리베이터도 있고요." },
    { who: "오래 산 할머니", text: "오래 산 집이라 떠나기 싫어요." },
    { who: "뒷집 주민", text: "높은 건물이 생기면 우리 집에 햇빛이 안 들어요." },
  ],
  commercial: [
    { who: "가게 주인", text: "큰 건물에 들어가면 손님이 더 많이 올 거예요." },
    { who: "작은 가게 주인", text: "임대료가 오르면 우리 가게는 버티기 어려워요." },
    { who: "이웃 주민", text: "공사하는 동안 시끄럽고 길이 막혀요." },
  ],
  industrial: [
    { who: "공장 사장", text: "큰 물류창고가 있으면 일자리가 늘어요." },
    { who: "근처 주민", text: "큰 트럭이 더 많이 다니면 위험해요." },
    { who: "일하는 사람", text: "가까운 곳에 일자리가 생기면 출퇴근이 편해요." },
  ],
};

export const REBUILD_OPTIONS: { id: RebuildChoice; label: string; effect: string }[] = [
  { id: "go", label: "그대로 진행", effect: "가장 많이 들어와요. 반대한 이웃의 신뢰가 조금 내려가요" },
  { id: "low", label: "층수 낮추기", effect: "이웃의 걱정(햇빛·소음)이 줄지만 들어오는 사람이 30% 적어요" },
  { id: "garden", label: "단지 안에 작은 공원", effect: "이웃 만족도가 오르지만 들어오는 사람이 15% 적어요" },
  { id: "later", label: "이번에는 미루기", effect: "합치지 않아요. 땅 부족은 그대로예요" },
];

/** Hours a rebuild proposal waits before it is put off by itself; hours a put-off block waits. */
export const REBUILD_WAIT = 24;
export const REBUILD_HOLD = 72;

export const blockKey = (x: number, z: number) => cellIndex(x, z);

/** A merge is ready: ask first instead of building. Returns true if a new proposal was made. */
export function proposeRebuild(city: BuildCity, zone: Lot["zone"], x: number, z: number): boolean {
  const c = city.community;
  const key = blockKey(x, z);
  if ((c.rebuildHold.get(key) ?? -1) > city.hours) return false;
  if (c.rebuilds.some((p) => p.x === x && p.z === z)) return false;
  c.rebuilds.push({ id: c.nextId++, zone, x, z, since: city.hours });
  return true;
}

// ---------- residents' council and its activities ----------

export type ActivityKind = "walking" | "sorting" | "waterCare" | "market";

export interface ActivityType {
  emoji: string;
  name: string;
  text: string;
  /** What the residents do and what the town hall still has to do. */
  roles: string;
  limit: string;
  /** Which problem it answers ("market" answers none). */
  problem: "traffic" | "parking" | "garbage" | "river" | null;
}

export const ACTIVITY_TYPES: Record<ActivityKind, ActivityType> = {
  walking: {
    emoji: "🚶",
    name: "가까운 길 함께 걷기",
    text: "가까운 곳은 걸어 다녀요. 동네 차가 줄어요 (장보기 차 −50%, 출퇴근 차 −20%)",
    roles: "주민은 함께 걸을 시간과 길을 정하고, 시청은 길과 교차로를 살펴요.",
    limit: "멀리 출근하는 사람이나 짐이 많은 사람은 여전히 차가 필요해요.",
    problem: "traffic",
  },
  sorting: {
    emoji: "🗑️",
    name: "우리 골목 배출 약속",
    text: "이웃끼리 쓰레기 줄이는 방법을 알려요. 이 동네 쓰레기가 줄어요 (−30%)",
    roles: "주민은 배출 방법을 나누고, 시청은 수거차와 자원순환센터를 맡아요.",
    limit: "이미 쌓인 봉투는 수거차가 치워야 해요.",
    problem: "garbage",
  },
  waterCare: {
    emoji: "💧",
    name: "생활하수 줄이기 약속",
    text: "기름을 따로 모으고 세제를 알맞게 써요. 이 동네에서 강으로 가는 오염이 줄어요 (−40%)",
    roles: "주민은 생활 속 배출을 줄이고, 시청은 하수처리시설과 공장 폐수를 맡아요.",
    limit: "공장에서 나오는 물은 그대로예요.",
    problem: "river",
  },
  market: {
    emoji: "🛍️",
    name: "동네 장터",
    text: "주민이 장터를 열어요. 가까운 가게에 손님이 늘어요 (가게 만족도 +5)",
    roles: "주민은 장터를 꾸리고, 시청은 장소와 안전을 살펴요.",
    limit: "장터가 끝나면 손님도 다시 줄어요.",
    problem: null,
  },
};

export interface Activity {
  kind: ActivityKind;
  /** Community centre (facility id) whose council runs it. */
  council: number;
  start: number;
  /** The town hall helped with money: everyone who can joins in. */
  supported: boolean;
  /** The student has answered the council's request. */
  answered: boolean;
}

/** Hours an activity runs at full strength, then fades out over FADE hours. */
export const ACTIVITY_HOURS = 72;
export const ACTIVITY_FADE = 48;
export const SUPPORT_COST = 40;

/** Councils by community centre id, with the hour each formed. */
export function councils(city: BuildCity) {
  return city.community.councils;
}

/** 0..1 strength of an activity now: participation (support, trust) × how fresh it is. */
export function activityStrength(city: BuildCity, a: Activity) {
  const age = city.hours - a.start;
  if (age < 0 || age >= ACTIVITY_HOURS + ACTIVITY_FADE) return 0;
  const fresh = age < ACTIVITY_HOURS ? 1 : 1 - (age - ACTIVITY_HOURS) / ACTIVITY_FADE;
  const join = (a.supported ? 1 : 0.5) * (0.5 + city.community.trust / 200);
  return fresh * join;
}

/**
 * Strongest effect of one kind of activity at a point (councils work in their centre's range).
 * Activities do not add up: the strongest one counts.
 */
export function activityAt(city: BuildCity, kind: ActivityKind, p: { x: number; z: number }) {
  let best = 0;
  for (const a of city.community.activities) {
    if (a.kind !== kind) continue;
    const f = city.facilities.get(a.council);
    if (!f || city.unpaid) continue;
    const c = { x: f.x + (f.size - 1) / 2, z: f.z + (f.size - 1) / 2 };
    if (Math.hypot(p.x - c.x, p.z - c.z) > FACILITY_TYPES.community.radius) continue;
    best = Math.max(best, activityStrength(city, a));
  }
  return best;
}

/** What the council of a centre would choose to do, from what bothers people in its range. */
export function chooseActivity(city: BuildCity, centre: Facility): ActivityKind {
  const c = { x: centre.x + (centre.size - 1) / 2, z: centre.z + (centre.size - 1) / 2 };
  const r = FACILITY_TYPES.community.radius;
  let bags = 0, parked = 0, riverSide = 0;
  for (const lot of city.lots.values()) {
    const p = { x: lot.x + (lot.size - 1) / 2, z: lot.z + (lot.size - 1) / 2 };
    if (Math.hypot(p.x - c.x, p.z - c.z) > r) continue;
    if ((lot.garbage ?? 0) >= 4) bags++;
    if (lot.zone === "residential") {
      const toRiver = p.x < RIVER.x0 ? RIVER.x0 - p.x : p.x > RIVER.x1 ? p.x - RIVER.x1 : 0;
      if (toRiver <= 4 && city.services.river[Math.max(0, Math.min(GRID - 1, Math.round(p.z)))] > 0.3) riverSide++;
    }
  }
  for (const [i, n] of city.services.parked) if (Math.hypot((i % GRID) - c.x, ((i / GRID) | 0) - c.z) <= r) parked += n;
  const scores: [ActivityKind, number][] = [
    ["sorting", bags * 2],
    ["waterCare", riverSide * 2],
    ["walking", parked],
    ["market", 1],
  ];
  // the same activity again only if it is still clearly the most needed
  const last = [...city.community.activities].reverse().find((a) => a.council === centre.id);
  return scores.sort((a, b) => b[1] - a[1] - (b[0] === last?.kind ? 1.5 : 0) + (a[0] === last?.kind ? 1.5 : 0))[0][0];
}

/**
 * Once a day: councils form where there is a community centre and enough trust, fade away
 * where trust is lost, and start a new activity when the last one is over.
 * Returns news lines.
 */
export function councilDay(city: BuildCity): string[] {
  const news: string[] = [];
  const c = city.community;
  for (const f of city.facilities.values()) {
    if (f.kind !== "community") continue;
    const has = c.councils.has(f.id);
    if (!has && c.trust >= COUNCIL_TRUST) {
      c.councils.set(f.id, city.hours);
      log(city, "🏛️", "주민센터에 주민자치회가 생겼어요");
      news.push("🏛️ 주민자치회가 생겼어요! 🗣️ 주민 카드에서 볼 수 있어요");
    } else if (has && c.trust < COUNCIL_TRUST - 15) {
      c.councils.delete(f.id);
      log(city, "😔", "시청을 믿지 못해 주민자치회가 활동을 멈췄어요");
      news.push("😔 주민 신뢰가 낮아져 주민자치회가 활동을 멈췄어요");
    }
  }
  for (const id of [...c.councils.keys()]) if (!city.facilities.has(id)) c.councils.delete(id);
  for (const id of c.councils.keys()) {
    const running = c.activities.some((a) => a.council === id && city.hours - a.start < ACTIVITY_HOURS + ACTIVITY_FADE / 2);
    if (running) continue;
    const kind = chooseActivity(city, city.facilities.get(id)!);
    c.activities.push({ kind, council: id, start: city.hours, supported: false, answered: false });
    const t = ACTIVITY_TYPES[kind];
    log(city, t.emoji, `주민자치회가 '${t.name}'을(를) 시작했어요`);
    news.push(`${t.emoji} 주민자치회가 '${t.name}'을(를) 시작했어요. 도와줄까요?`);
  }
  c.activities = c.activities.filter((a) => city.hours - a.start < ACTIVITY_HOURS + ACTIVITY_FADE);
  return news;
}

/** The student's answer to a council asking for help with its activity. */
export function answerActivity(city: BuildCity, index: number, support: boolean): { ok: boolean; msg: string } {
  const a = city.community.activities[index];
  if (!a || a.answered) return { ok: false, msg: "이미 답했어요" };
  const t = ACTIVITY_TYPES[a.kind];
  if (support) {
    if (city.budget < SUPPORT_COST) return { ok: false, msg: `예산이 부족해요 (💰${SUPPORT_COST} 필요)` };
    city.budget -= SUPPORT_COST;
    a.supported = true;
    a.answered = true;
    addTrust(city, 3, t.emoji, `'${t.name}'에 홍보비를 지원했어요`);
    return { ok: true, msg: `${t.emoji} 지원했어요. 더 많은 주민이 함께해요` };
  }
  a.answered = true;
  addTrust(city, 1, t.emoji, `'${t.name}'을(를) 응원했어요`);
  return { ok: true, msg: `${t.emoji} 응원했어요. 할 수 있는 주민이 함께해요` };
}

// ---------- participatory budget ----------

/** People (households × 2.4) needed before the participatory budget opens, and the money in it. */
export const VOTE_PEOPLE = 500;
export const VOTE_POT = 200;
export const VOTE_EVERY = 72;

/** Temporary voting groups are separate from the residential map. */
export interface Area {
  name: string;
  x: number;
  z: number;
}

const DIRECTION = ["동쪽", "남동쪽", "남쪽", "남서쪽", "서쪽", "북서쪽", "북쪽", "북동쪽"];

/**
 * Split the homes into up to three neighbourhoods (a few rounds of k-means from far-apart seeds),
 * so a town on one side of the river still has several areas that can disagree.
 */
export function neighbourhoods(city: BuildCity): Area[] {
  const homes = [...city.lots.values()].filter((l) => l.zone === "residential" && l.occupants > 0).map((l) => ({ x: l.x + (l.size - 1) / 2, z: l.z + (l.size - 1) / 2, n: l.occupants }));
  if (homes.length < 2) return [];
  const k = Math.min(3, homes.length);
  const centres = [homes[0]];
  while (centres.length < k) {
    let far = homes[0], best = -1;
    for (const h of homes) {
      const d = Math.min(...centres.map((c) => Math.hypot(h.x - c.x, h.z - c.z)));
      if (d > best) (best = d), (far = h);
    }
    centres.push(far);
  }
  let cs = centres.map((c) => ({ x: c.x, z: c.z }));
  for (let round = 0; round < 8; round++) {
    const sum = cs.map(() => ({ x: 0, z: 0, n: 0 }));
    for (const h of homes) {
      const i = nearestIndex(cs, h);
      sum[i].x += h.x * h.n;
      sum[i].z += h.z * h.n;
      sum[i].n += h.n;
    }
    cs = sum.map((s, i) => (s.n ? { x: s.x / s.n, z: s.z / s.n } : cs[i]));
  }
  const total = homes.reduce((s, h) => s + h.n, 0);
  const mid = { x: homes.reduce((s, h) => s + h.x * h.n, 0) / total, z: homes.reduce((s, h) => s + h.z * h.n, 0) / total };
  const used = new Map<string, number>();
  return cs.map((c) => {
    const dir = DIRECTION[(Math.round(Math.atan2(c.z - mid.z, c.x - mid.x) / (Math.PI / 4)) + 8) % 8];
    const across = c.x > RIVER.x1 ? "강 건너 " : "";
    let name = `${across}${dir} 모둠`;
    const n = (used.get(name) ?? 0) + 1;
    used.set(name, n);
    if (n > 1) name += ` ${n}`;
    return { name, x: c.x, z: c.z };
  });
}

const nearestIndex = (list: { x: number; z: number }[], p: { x: number; z: number }) => {
  let best = 0, d = Infinity;
  list.forEach((c, i) => {
    const e = Math.hypot(p.x - c.x, p.z - c.z);
    if (e < d) (d = e), (best = i);
  });
  return best;
};

export type ProposalAction = "park" | "library" | "parkingLot" | "signal" | "campaign" | "cleanup" | "trucks" | "classes";

export interface BudgetProposal {
  area: Area;
  action: ProposalAction;
  title: string;
  /** The complaint it answers, as residents put it. */
  because: string;
  /** Reason icon it answers (households with this worst complaint vote for it). */
  icon: string;
  cost: number;
  votes: number;
}

export interface BudgetVote {
  opened: number;
  proposals: BudgetProposal[];
}

const PROPOSAL_FOR: Record<string, { action: ProposalAction; title: string }> = {
  "🚗": { action: "signal", title: "🚦 막히는 교차로에 신호등" },
  "🗑️": { action: "campaign", title: "📣 쓰레기 줄이기 안내" },
  "🤢": { action: "cleanup", title: "🧹 하천 청소" },
  "🏫": { action: "classes", title: "🏫 학교 교실 늘리기" },
  "🚙": { action: "parkingLot", title: "🅿️ 공동주차장" },
  "🏭": { action: "park", title: "🌳 공장 소리 막는 숲" },
};

/** What a neighbourhood asks for when nothing it complains about has a ready answer. */
const WISHES: { action: ProposalAction; title: string; because: string; icon: string }[] = [
  { action: "library", title: "📚 작은 도서관", because: "가까이 책 읽을 곳이 있으면 좋겠어요", icon: "📚" },
  { action: "park", title: "🌳 쉼터 공원", because: "가까이 쉴 곳이 있으면 좋겠어요", icon: "🌳" },
];

/** The worst complaint of a home, if it has one. */
const worstOf = (s: Satisfaction | undefined) => s?.reasons.filter((r) => r.delta < 0).sort((a, b) => a.delta - b.delta)[0];

/** Open a vote: each neighbourhood proposes something for its biggest complaint; households vote. */
export function openVote(city: BuildCity, sats: Map<number, Satisfaction>): BudgetVote | null {
  const areas = neighbourhoods(city);
  if (areas.length < 2) return null;
  const complaints = areas.map(() => new Map<string, { n: number; text: string }>());
  const homes: { area: number; n: number; icon?: string }[] = [];
  for (const lot of city.lots.values()) {
    if (lot.zone !== "residential" || !lot.occupants) continue;
    const area = nearestIndex(areas, { x: lot.x + (lot.size - 1) / 2, z: lot.z + (lot.size - 1) / 2 });
    const worst = worstOf(sats.get(lot.id));
    homes.push({ area, n: lot.occupants, icon: worst?.icon });
    if (!worst) continue;
    const e = complaints[area].get(worst.icon) ?? { n: 0, text: worst.text };
    e.n += lot.occupants;
    complaints[area].set(worst.icon, e);
  }
  const proposals: BudgetProposal[] = [];
  areas.forEach((area, i) => {
    const taken = new Set(proposals.map((p) => p.title));
    const sorted = [...complaints[i].entries()].sort((a, b) => b[1].n - a[1].n);
    const top = sorted.find(([icon]) => PROPOSAL_FOR[icon] && !taken.has(PROPOSAL_FOR[icon].title) && proposalPossible(city, PROPOSAL_FOR[icon].action, area));
    // a wish for something the neighbourhood does not have yet nearby
    const wish = WISHES.find((w) => !taken.has(w.title) && proposalPossible(city, w.action, area)) ?? WISHES[WISHES.length - 1];
    const pick = top ? { ...PROPOSAL_FOR[top[0]], because: top[1].text, icon: top[0] } : wish;
    let action = pick.action;
    // with a recycling centre, more trucks help more than leaflets
    if (action === "campaign" && [...city.facilities.values()].some((f) => f.kind === "recycling") && city.policies.trucks < 2) action = "trucks";
    proposals.push({ area, action, title: action === "trucks" ? "🚛 수거차 늘리기" : pick.title, because: pick.because, icon: pick.icon, cost: proposalCost(action), votes: 0 });
  });
  // households vote for the proposal that answers their own worst complaint, else for their area's
  for (const h of homes) {
    const p = proposals.find((q) => q.icon === h.icon && q.area === areas[h.area]) ?? proposals.find((q) => q.icon === h.icon) ?? proposals[h.area];
    p.votes += h.n;
  }
  const vote = { opened: city.hours, proposals };
  city.community.vote = vote;
  city.community.lastVote = city.hours;
  return vote;
}

function proposalCost(action: ProposalAction) {
  switch (action) {
    case "park":
      return FACILITY_TYPES.park.cost;
    case "library":
      return FACILITY_TYPES.library.cost;
    case "parkingLot":
      return FACILITY_TYPES.parking.cost;
    case "signal":
      return POLICY_TYPES.signal.cost;
    case "campaign":
      return POLICY_TYPES.campaign.cost;
    case "cleanup":
      return POLICY_TYPES.cleanup.cost;
    case "trucks":
      return 0;
    case "classes":
      return POLICY_TYPES.classes.cost;
  }
}

/** How far from a neighbourhood's centre its proposal may be carried out. */
const NEAR = 9;

function proposalPossible(city: BuildCity, action: ProposalAction, area: Area) {
  if (action === "signal") return !!signalSpot(city, area);
  if (action === "classes") return !!schoolFor(city, area);
  if (action === "library") return !nearFacility(city, "library", area, FACILITY_TYPES.library.radius) && !!facilitySpot(city, "library", area);
  if (action === "park" || action === "parkingLot") return !!facilitySpot(city, action === "park" ? "park" : "parking", area);
  return true;
}

function nearFacility(city: BuildCity, kind: FacilityKind, area: Area, r: number) {
  return [...city.facilities.values()].some((f) => f.kind === kind && Math.hypot(f.x - area.x, f.z - area.z) <= r);
}

function schoolFor(city: BuildCity, area: Area) {
  return [...city.facilities.values()]
    .filter((f) => f.kind === "school" && !city.policies.classes.has(f.id) && Math.hypot(f.x + 0.5 - area.x, f.z + 0.5 - area.z) <= NEAR + 3)
    .sort((a, b) => Math.hypot(a.x - area.x, a.z - area.z) - Math.hypot(b.x - area.x, b.z - area.z))[0];
}

/** A junction without a signal near the neighbourhood (the most crowded one). */
function signalSpot(city: BuildCity, area: Area, congestion?: Float32Array) {
  let best: { x: number; z: number; v: number } | null = null;
  for (let i = 0; i < GRID * GRID; i++) {
    const x = i % GRID, z = (i / GRID) | 0;
    if (!city.isJunction(x, z) || city.policies.signals.has(i) || Math.hypot(x - area.x, z - area.z) > NEAR) continue;
    const v = (congestion?.[i] ?? 0) - Math.hypot(x - area.x, z - area.z) * 0.001;
    if (!best || v > best.v) best = { x, z, v };
  }
  return best;
}

/** Empty land by a road nearest the neighbourhood's centre, for a small facility. */
function facilitySpot(city: BuildCity, kind: FacilityKind, area: Area) {
  let best: { x: number; z: number; d: number } | null = null;
  const budget = city.budget;
  city.budget = Infinity; // only the land matters here
  for (let i = 0; i < GRID * GRID; i++) {
    const x = i % GRID, z = (i / GRID) | 0;
    const d = Math.hypot(x - area.x, z - area.z);
    if (d > NEAR + 4 || (best && d >= best.d) || !city.canPlaceFacility(kind, x, z).ok) continue;
    best = { x, z, d };
  }
  city.budget = budget;
  return best;
}

/** Carry out one proposal; returns whether it could be done. */
function carryOut(city: BuildCity, p: BudgetProposal, congestion?: Float32Array): boolean {
  const budget = city.budget;
  city.budget += p.cost; // the actions below pay their own cost; it is charged once at the end
  let ok = false;
  if (p.action === "park" || p.action === "library" || p.action === "parkingLot") {
    const kind = p.action === "parkingLot" ? "parking" : p.action;
    const at = facilitySpot(city, kind, p.area);
    ok = !!at && !!city.placeFacility(kind, at.x, at.z);
  } else if (p.action === "signal") {
    const at = signalSpot(city, p.area, congestion);
    ok = !!at && tapSignal(city, at.x, at.z).ok;
  } else if (p.action === "campaign" || p.action === "cleanup") ok = runOnce(city, p.action).ok;
  else if (p.action === "trucks") ok = changeTrucks(city, 1).ok;
  else {
    const s = schoolFor(city, p.area);
    ok = !!s && tapClasses(city, s.x, s.z).ok;
  }
  city.budget = budget - (ok ? p.cost : 0);
  return ok;
}

/** The winner (most votes) and the proposal with the fewest votes. */
export function voteResult(v: BudgetVote) {
  const sorted = [...v.proposals].sort((a, b) => b.votes - a.votes);
  return { winner: sorted[0], fewest: sorted[sorted.length - 1] };
}

/**
 * Do what the residents voted for; with `alsoFewest` also the proposal with the fewest votes,
 * paid from the town budget. Returns a message.
 */
export function decideVote(city: BuildCity, alsoFewest: boolean, congestion?: Float32Array): { ok: boolean; msg: string } {
  const v = city.community.vote;
  if (!v) return { ok: false, msg: "열린 투표가 없어요" };
  const { winner, fewest } = voteResult(v);
  const extra = alsoFewest && fewest !== winner ? fewest.cost : 0;
  if (winner.cost + extra > city.budget) return { ok: false, msg: "예산이 부족해요" };
  const okWinner = carryOut(city, winner, congestion);
  let okFewest = false;
  if (extra || (alsoFewest && fewest !== winner)) okFewest = carryOut(city, fewest, congestion);
  city.community.vote = null;
  if (!okWinner) {
    log(city, "🗳️", `${winner.title}은(는) 할 수 있는 곳이 없어서 하지 못했어요`);
    return { ok: false, msg: "알맞은 자리가 없어서 하지 못했어요" };
  }
  addTrust(city, 5, "🗳️", `주민참여예산: ${winner.area.name}의 '${winner.title}'을(를) 했어요`);
  if (okFewest) addTrust(city, 2, "🤝", `표가 적었던 ${fewest.area.name}의 '${fewest.title}'도 함께 했어요`);
  return { ok: true, msg: `🗳️ ${winner.title}${okFewest ? ` · ${fewest.title}` : ""}을(를) 했어요` };
}

// ---------- state ----------

export interface CommunityState {
  trust: number;
  log: LogEntry[];
  nextId: number;
  rebuilds: RebuildProposal[];
  redevelopments: Redevelopment[];
  /** Blocks put off until this hour, by top-left cell. */
  rebuildHold: Map<number, number>;
  /** Community centre id → hour its council formed. */
  councils: Map<number, number>;
  activities: Activity[];
  vote: BudgetVote | null;
  lastVote: number;
}

export const emptyCommunity = (): CommunityState => ({
  trust: TRUST_START,
  log: [],
  nextId: 1,
  rebuilds: [],
  redevelopments: [],
  rebuildHold: new Map(),
  councils: new Map(),
  activities: [],
  vote: null,
  lastVote: -1e9,
});

/** Lots made with a rebuild condition hold fewer people. */
export const REBUILD_CAPACITY: Record<"low" | "garden", number> = { low: 0.7, garden: 0.85 };

