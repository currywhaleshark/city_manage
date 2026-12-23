import type { ProblemKind } from "./problems";

/**
 * Policies of the build mode (phase 4). Each answers a city problem in its own way and
 * has a price: money, daily upkeep, or someone in town who is less happy.
 * Some apply to the whole city, others are placed on the map by the student.
 */

export type PolicyId =
  | "signal"
  | "bus"
  | "patrol"
  | "parkingLot"
  | "trucks"
  | "campaign"
  | "factoryRule"
  | "cleanup"
  | "classes"
  | "tax";

export type PolicyGroup = ProblemKind | "money";

export interface PolicyType {
  group: PolicyGroup;
  emoji: string;
  name: string;
  /** A few words for the small card. */
  short: string;
  /** Front of the card: what it does, one line. */
  text: string;
  /** Back of the card: the catch. */
  downside: string;
  /** How it is used: placed on the map, switched on for the city, or done once for a while. */
  scope: "place" | "toggle" | "once" | "level" | "tax";
  /** One-time cost (per place for placed policies). */
  cost: number;
  /** Daily upkeep (per place, per level, or while on). */
  upkeep: number;
  /** For "once" policies: how many game hours the effect lasts. */
  hours?: number;
  /** Where a placed policy goes, for the hint. */
  where?: string;
}

export const POLICY_TYPES: Record<PolicyId, PolicyType> = {
  signal: {
    group: "traffic",
    emoji: "🚦",
    name: "신호등",
    short: "좌회전 신호도 켜져요",
    text: "초록불에 직진·우회전하고, 초록 화살표에 좌회전해요. 보행 신호가 켜지면 차는 모두 기다려요.",
    downside: "차가 없어도 빨간불이면 서서 기다려요. 한가한 교차로는 오히려 느려질 수 있어요.",
    scope: "place",
    cost: 40,
    upkeep: 3,
    where: "삼거리나 사거리를 눌러요. 좌회전할 차가 기다리면 화살표가 켜져요. 다시 누르면 직진 시간을 바꾸거나 신호등을 없앨 수 있어요.",
  },
  bus: {
    group: "traffic",
    emoji: "🚌",
    name: "마을버스",
    short: "차를 타는 사람이 줄어요",
    text: "버스가 집과 일터 사이를 다녀서 차를 타는 사람이 줄어요 (차 30% 줄어요)",
    downside: "매일 운영비가 많이 들어요. 버스도 길에서 함께 기다려요.",
    scope: "toggle",
    cost: 0,
    upkeep: 40,
  },
  patrol: {
    group: "parking",
    emoji: "👮",
    name: "주차 단속",
    short: "길가 주차를 막아요",
    text: "단속 구역 길가에 차를 세우지 못해요",
    downside: "차 댈 곳이 없어 손님이 줄어요. (구역 안 가게 만족도 −6)",
    scope: "place",
    cost: 30,
    upkeep: 5,
    where: "단속할 길을 눌러요. 둘레 4칸이 단속 구역이에요. 다시 누르면 없어져요.",
  },
  parkingLot: {
    group: "parking",
    emoji: "🅿️",
    name: "공동주차장",
    short: "손님 차를 모아 세워요",
    text: "가까운 가게 손님이 길가 대신 주차장에 세워요",
    downside: "땅 한 칸과 돈이 들어요. 둘레 3칸 가게만 쓸 수 있고 10대까지 세워요.",
    scope: "place",
    cost: 150,
    upkeep: 8,
    where: "가게 가까이 길에 붙은 빈 땅에 지어요.",
  },
  trucks: {
    group: "garbage",
    emoji: "🚛",
    name: "수거차 늘리기",
    short: "더 많이 가져가요",
    text: "자원순환센터마다 수거차가 한 대씩 늘어요 (한 시간에 15봉투 더)",
    downside: "센터마다 운영비가 늘어요. 센터 범위 밖 쓰레기는 그대로예요.",
    scope: "level",
    cost: 0,
    upkeep: 15,
  },
  campaign: {
    group: "garbage",
    emoji: "📣",
    name: "쓰레기 줄이기 안내",
    short: "쓰레기가 줄어요",
    text: "주민에게 쓰레기 줄이는 방법을 알려요 (처음엔 쓰레기 35% 줄어요)",
    downside: "시간이 지나면 효과가 점점 줄어서 3일 뒤에는 없어져요. 다시 알려야 해요.",
    scope: "once",
    cost: 60,
    upkeep: 0,
    hours: 72,
  },
  factoryRule: {
    group: "river",
    emoji: "🏭",
    name: "공장 폐수 정화",
    short: "공장 물을 깨끗하게",
    text: "강가 공장이 물을 깨끗하게 해서 내보내야 해요 (공장 오염 75% 줄어요)",
    downside: "공장이 정화 비용을 내야 해서 싫어해요. (공장 만족도 −6)",
    scope: "toggle",
    cost: 0,
    upkeep: 0,
  },
  cleanup: {
    group: "river",
    emoji: "🧹",
    name: "하천 청소",
    short: "강을 바로 청소해요",
    text: "강을 청소해서 바로 깨끗하게 해요",
    downside: "더러운 물이 계속 들어오면 하루 만에 다시 더러워져요.",
    scope: "once",
    cost: 80,
    upkeep: 0,
    hours: 24,
  },
  classes: {
    group: "school",
    emoji: "🏫",
    name: "교실 늘리기",
    short: "학교가 더 받아요",
    text: "학교에 건물을 더 지어 125가구를 더 받아요",
    downside: "운영비가 늘고, 학교 한 곳에 한 번만 할 수 있어요. 학교가 먼 동네는 그대로예요.",
    scope: "place",
    cost: 180,
    upkeep: 12,
    where: "붐비는 학교를 눌러요.",
  },
  tax: {
    group: "money",
    emoji: "💰",
    name: "세금 정하기",
    short: "세금을 정해요",
    text: "세금을 올리면 예산이 늘고, 내리면 주민이 좋아해요",
    downside: "세금이 비싸면 집과 가게 만족도가 내려가고, 싸면 시설을 지을 돈이 모자라요.",
    scope: "tax",
    cost: 0,
    upkeep: 0,
  },
};

export const POLICY_GROUPS: { group: PolicyGroup; emoji: string; name: string }[] = [
  { group: "traffic", emoji: "🚗", name: "교통" },
  { group: "parking", emoji: "🚙", name: "주차" },
  { group: "garbage", emoji: "🗑️", name: "쓰레기" },
  { group: "river", emoji: "🐟", name: "하천" },
  { group: "school", emoji: "🏫", name: "학교" },
  { group: "money", emoji: "💰", name: "예산" },
];

export const policiesOf = (group: PolicyGroup) => (Object.keys(POLICY_TYPES) as PolicyId[]).filter((id) => POLICY_TYPES[id].group === group);

/** "Build it differently" hints shown with the policy cards of a problem. */
export const BUILD_HINTS: Record<PolicyGroup, string> = {
  traffic: "길을 하나 더 내서 차가 나눠 다니게 하거나, 집 가까이에 일터를 두는 것도 방법이에요.",
  parking: "큰 상가(2×2)는 자기 주차장이 있어서 길가에 차를 세우지 않아요.",
  garbage: "자원순환센터를 하나 더 지으면 범위와 처리량이 함께 늘어요.",
  river: "💧하수처리시설은 집에서 나온 물을 처리해요. 공장을 강에서 먼 곳에 두는 것도 방법이에요.",
  school: "아이들이 많은 동네 가까이에 학교를 하나 더 짓는 것도 방법이에요.",
  money: "세금은 집·가게·공장에서 매일 아침 들어와요. 사람이 늘면 세금도 늘어요.",
};

export type TaxLevel = "low" | "normal" | "high";
export const TAX_LEVELS: Record<TaxLevel, { name: string; rate: number; satisfaction: number }> = {
  low: { name: "낮게", rate: 0.7, satisfaction: 5 },
  normal: { name: "보통", rate: 1, satisfaction: 0 },
  high: { name: "높게", rate: 1.3, satisfaction: -7 },
};

/** Signal timing: equal green, longer green east–west (가로), or north–south (세로). */
export type SignalMode = 0 | 1 | 2;
export const SIGNAL_MODES = ["양쪽 같게", "가로 길 오래", "세로 길 오래"] as const;
/** Base cycle in driving seconds. Add a protected phase only for waiting left turns. */
export const SIGNAL_CYCLE = 9;
export const SIGNAL_CLEAR = 0.8;
export const SIGNAL_LEFT = 3.2;
export const SIGNAL_SPLIT: Record<SignalMode, number> = { 0: 0.5, 1: 0.7, 2: 0.3 };

/** Range in cells of a parking patrol and of a shared car park; and car park places. */
export const PATROL_RADIUS = 4;
export const PARKING_RADIUS = 3;
export const PARKING_PLACES = 10;
/** Extra bags per hour each truck level adds to a centre; extra households per added classes. */
export const TRUCK_BAGS = 15;
export const MAX_TRUCKS = 2;
export const CLASSES_EXTRA = 125;

export interface PolicyState {
  tax: TaxLevel;
  bus: boolean;
  factoryRule: boolean;
  /** Extra trucks per recycling centre (0..MAX_TRUCKS). */
  trucks: number;
  /** Game hour a timed policy started (-1 never). */
  campaignAt: number;
  cleanupAt: number;
  /** Signal timing by junction road cell. */
  signals: Map<number, SignalMode>;
  /** Patrolled road cells. */
  patrols: Set<number>;
  /** Schools (facility ids) that got extra classes. */
  classes: Set<number>;
}

export const emptyPolicies = (): PolicyState => ({
  tax: "normal",
  bus: false,
  factoryRule: false,
  trucks: 0,
  campaignAt: -1,
  cleanupAt: -1,
  signals: new Map(),
  patrols: new Set(),
  classes: new Set(),
});

/** 0..1 strength of a timed policy now (fades out for the campaign, steady for the clean-up). */
export function timedStrength(p: PolicyState, id: "campaign" | "cleanup", hours: number) {
  const at = id === "campaign" ? p.campaignAt : p.cleanupAt;
  const length = POLICY_TYPES[id].hours!;
  if (at < 0 || hours < at || hours >= at + length) return 0;
  return id === "campaign" ? 1 - (hours - at) / length : 1;
}

/** Daily upkeep of the policies in force (car parks are facilities and pay their own). */
export function policyUpkeep(p: PolicyState, recyclingCentres: number) {
  return (
    p.signals.size * POLICY_TYPES.signal.upkeep +
    (p.bus ? POLICY_TYPES.bus.upkeep : 0) +
    p.patrols.size * POLICY_TYPES.patrol.upkeep +
    p.trucks * recyclingCentres * POLICY_TYPES.trucks.upkeep +
    p.classes.size * POLICY_TYPES.classes.upkeep
  );
}
