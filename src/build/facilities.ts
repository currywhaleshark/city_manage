/** Public facilities the student places. Each helps people within a range and costs upkeep every day. */

export type FacilityKind = "school" | "park" | "library" | "community" | "recycling" | "sewage" | "parking";

export interface FacilityType {
  name: string;
  emoji: string;
  /** Footprint in cells (square). */
  size: 1 | 2;
  cost: number;
  /** Paid every morning at 6:00. */
  upkeep: number;
  /** Range in cells from the facility's centre. */
  radius: number;
  /** One line for the facility card. */
  text: string;
  /** What it does, for the info note. */
  help: string;
  /** Must touch the river (sewage works release treated water). */
  nearWater?: boolean;
}

export const FACILITY_TYPES: Record<FacilityKind, FacilityType> = {
  school: {
    name: "학교",
    emoji: "🏫",
    size: 2,
    cost: 400,
    upkeep: 70,
    radius: 9,
    text: "아이들이 배워요",
    help: "가까운 집의 만족도가 올라가요. 집이 많아졌는데 학교가 멀면 불만이 생겨요.",
  },
  park: {
    name: "공원",
    emoji: "🌳",
    size: 1,
    cost: 60,
    upkeep: 5,
    radius: 4,
    text: "쉬고 놀아요",
    help: "가까운 집의 만족도가 올라가요. 공장 옆 공원은 소리를 조금 막아 줘요.",
  },
  library: {
    name: "도서관",
    emoji: "📚",
    size: 1,
    cost: 200,
    upkeep: 25,
    radius: 7,
    text: "책을 빌려요",
    help: "가까운 집의 만족도가 올라가요.",
  },
  community: {
    name: "주민센터",
    emoji: "🏛️",
    size: 1,
    cost: 150,
    upkeep: 15,
    radius: 10,
    text: "주민이 모여요",
    help: "주민이 모이고 일을 보는 곳이에요. 나중에 주민 회의와 주민자치회가 여기서 열려요.",
  },
  recycling: {
    name: "자원순환센터",
    emoji: "♻️",
    size: 2,
    cost: 350,
    upkeep: 60,
    radius: 14,
    text: "쓰레기를 모아요",
    help: "범위 안 건물의 쓰레기를 가져가요. 없으면 쓰레기가 쌓여 불만이 생기지만, 바로 옆 집은 냄새를 싫어해요.",
  },
  sewage: {
    name: "하수처리시설",
    emoji: "💧",
    size: 2,
    cost: 450,
    upkeep: 70,
    radius: 0,
    text: "더러운 물을 깨끗하게",
    help: "집에서 나온 물을 깨끗하게 해서 강으로 보내요. 강가에 지어야 해요. 한 곳이 400가구까지 처리해요.",
    nearWater: true,
  },
  parking: {
    name: "공동주차장",
    emoji: "🅿️",
    size: 1,
    cost: 150,
    upkeep: 8,
    radius: 3,
    text: "손님 차를 세워요",
    help: "둘레 3칸 가게의 손님이 길가 대신 여기에 차를 세워요. 10대까지 세울 수 있어요.",
  },
};

/** Facilities on the facility card (the car park is a parking policy card). */
export const FACILITY_ORDER: FacilityKind[] = ["park", "school", "library", "community", "recycling", "sewage"];

/** Households one sewage works can treat. */
export const SEWAGE_CAPACITY = 400;

export interface Facility {
  id: number;
  kind: FacilityKind;
  /** Top-left cell. */
  x: number;
  z: number;
  size: 1 | 2;
  seed: number;
  /** Built with a tree screen or a cover agreed at a residents' meeting (no smell next door). */
  buffer?: boolean;
}

/** Money rules. */
export const COSTS = {
  start: 1500,
  road: 10,
  bridge: 40,
  /** Daily taxes at 6:00. */
  taxPerHousehold: 1.2,
  taxPerShop: 2.5,
  taxPerWorker: 0.6,
  /** Road upkeep: 1 a day for this many road cells. */
  roadCellsPerUpkeep: 5,
};
