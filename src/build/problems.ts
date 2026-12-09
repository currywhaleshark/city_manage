import { BuildCity, GRID, RIVER, cellIndex } from "./city";
import type { Traffic } from "./traffic";

/**
 * Finds the city problems that growth creates and where they are (phase 3).
 * One problem per kind at a time; it is announced once, and reported again when it gets better.
 * Rush-hour traffic is only judged in rush hours, so a quiet night does not count as solved.
 */

export type ProblemKind = "traffic" | "parking" | "garbage" | "river" | "school";

export interface ProblemInfo {
  title: string;
  emoji: string;
  voices: { who: string; text: string }[];
  /** What students can try with the tools they have. */
  hint: string;
}

export const PROBLEM_INFO: Record<ProblemKind, ProblemInfo> = {
  traffic: {
    title: "출퇴근길이 막혀요",
    emoji: "🚗",
    voices: [
      { who: "회사원", text: "아침마다 이 길에서 한참 서 있어요. 회사에 늦을까 봐 걱정돼요." },
      { who: "버스 기사", text: "모두 한 길로만 다녀요. 다른 길이 있으면 좋겠어요." },
    ],
    hint: "차가 한 교차로로 몰리지 않게 다른 길을 더 내 보세요. 집과 일터가 가까우면 차가 덜 다녀요.",
  },
  parking: {
    title: "길가에 차가 서 있어요",
    emoji: "🚙",
    voices: [
      { who: "걸어가는 어린이", text: "길가에 세운 차 때문에 앞이 안 보여서 무서워요." },
      { who: "가게 손님", text: "장 보러 왔는데 차를 댈 곳이 없어요. 잠깐만 세워 둘게요." },
    ],
    hint: "손님이 많은 상가 앞에서 생겨요. 주차장 같은 해결 방법은 다음 단계(정책)에서 열려요.",
  },
  garbage: {
    title: "쓰레기가 쌓였어요",
    emoji: "🗑️",
    voices: [
      { who: "이웃 주민", text: "봉투를 내놨는데 며칠째 그대로예요. 냄새가 나요." },
      { who: "수거차 기사", text: "동네가 커져서 하루에 다 못 돌아요. 센터가 멀기도 하고요." },
    ],
    hint: "자원순환센터가 범위 안에 있는지, 한 곳이 너무 많은 동네를 맡고 있지 않은지 살펴보세요.",
  },
  river: {
    title: "강물이 더러워졌어요",
    emoji: "🐟",
    voices: [
      { who: "강가 주민", text: "강에서 냄새가 나서 창문을 못 열어요." },
      { who: "공장 직원", text: "우리 공장 물도 강으로 가요. 깨끗하게 해서 보내고 싶어요." },
    ],
    hint: "집에서 나온 물을 처리하는 💧하수처리시설이 있는지, 공장이 강가에 몰려 있지 않은지 살펴보세요. 강은 아래쪽(남쪽)으로 흘러요.",
  },
  school: {
    title: "학교가 붐벼요",
    emoji: "🏫",
    voices: [
      { who: "학생", text: "교실에 친구가 너무 많아서 자리가 좁아요." },
      { who: "선생님", text: "동네에 아이들이 많아졌어요. 학교 하나로는 모자라요." },
    ],
    hint: "학교 하나가 250가구까지 맡아요. 아이들이 많은 동네 가까이에 학교를 하나 더 지어 보세요.",
  },
};

export const PROBLEM_ORDER: ProblemKind[] = ["traffic", "garbage", "river", "school", "parking"];

export interface Problem {
  kind: ProblemKind;
  /** Cell where the problem is worst. */
  x: number;
  z: number;
  /** One line of facts with numbers. */
  fact: string;
  since: number;
  /** Shown to the student at least once. */
  seen: boolean;
}

interface Candidate {
  kind: ProblemKind;
  x: number;
  z: number;
  fact: string;
}

const RUSH_CHECK = new Set([9, 10, 18, 19]); // checked at the end of these hours
/** Stopped cars around one spot (the cell and two cells each way) that count as a jam. */
export const TRAFFIC_QUEUE = 12;

/** Worst queue: stopped cars summed over a cross of cells around each road cell. */
export function worstQueue(traffic: Traffic) {
  let queue = 0, at = -1;
  for (let i = 0; i < GRID * GRID; i++) {
    if (!traffic.hourPeak[i]) continue;
    const x = i % GRID, z = (i / GRID) | 0;
    let sum = traffic.hourPeak[i];
    for (let k = 1; k <= 2; k++)
      for (const [dx, dz] of [[k, 0], [-k, 0], [0, k], [0, -k]]) {
        const nx = x + dx, nz = z + dz;
        if (nx >= 0 && nz >= 0 && nx < GRID && nz < GRID) sum += traffic.hourPeak[nz * GRID + nx];
      }
    if (sum > queue) (queue = sum), (at = i);
  }
  return { queue, at };
}

export function detectProblems(city: BuildCity, traffic: Traffic | null): Map<ProblemKind, Candidate | null> {
  const hour = city.hours % 24;
  const found = new Map<ProblemKind, Candidate | null>();
  // rush-hour queues (judged only in rush hours: otherwise "no answer")
  if (traffic && RUSH_CHECK.has(hour)) {
    const { queue, at } = worstQueue(traffic);
    found.set(
      "traffic",
      queue >= TRAFFIC_QUEUE ? { kind: "traffic", x: at % GRID, z: (at / GRID) | 0, fact: `출퇴근 시간에 이 교차로 주변에서 멈춰 선 차가 ${Math.round(queue)}대까지 있었어요.` } : null,
    );
  }
  // street parking (daytime only)
  if (hour >= 11 && hour < 21) {
    let worst = 0, at = -1, total = 0;
    for (const [i, n] of city.services.parked) {
      total += n;
      if (n > worst) (worst = n), (at = i);
    }
    found.set("parking", worst >= 2 && total >= 4 ? { kind: "parking", x: at % GRID, z: (at / GRID) | 0, fact: `동네 길가에 세운 차가 ${total}대예요. 길이 좁아져 차가 천천히 지나가요.` } : null);
  }
  // rubbish
  let bags = 0, worstLot = null as null | { x: number; z: number; g: number }, piles = 0;
  for (const lot of city.lots.values()) {
    const g = lot.garbage ?? 0;
    if (g >= 6) piles++;
    bags += g;
    if (!worstLot || g > worstLot.g) worstLot = { x: lot.x, z: lot.z, g };
  }
  found.set(
    "garbage",
    piles >= 3 && worstLot
      ? { kind: "garbage", x: worstLot.x, z: worstLot.z, fact: `쓰레기가 쌓인 건물이 ${piles}곳, 봉투가 모두 ${Math.round(bags)}개예요.` }
      : null,
  );
  // river
  let dirt = 0, row = 0;
  city.services.river.forEach((d, z) => d > dirt && ((dirt = d), (row = z)));
  found.set(
    "river",
    dirt >= 0.5 ? { kind: "river", x: RIVER.x0 + 1, z: row, fact: `강물 오염이 ${Math.round(dirt * 100)}점이에요. (깨끗하면 0점)` } : null,
  );
  // schools
  let load = 0, school = null as null | { x: number; z: number };
  for (const [id, l] of city.services.schoolLoad)
    if (l > load) {
      load = l;
      const f = city.facilities.get(id);
      if (f) school = { x: f.x, z: f.z };
    }
  found.set(
    "school",
    load > 1 && school ? { kind: "school", ...school, fact: `학교 정원보다 ${Math.round((load - 1) * 100)}% 많은 아이들이 다녀요.` } : null,
  );
  return found;
}

/** Keeps track of open problems across hours. */
export class ProblemTracker {
  readonly open = new Map<ProblemKind, Problem>();
  private streak = new Map<ProblemKind, number>();
  private calm = new Map<ProblemKind, number>();

  /** Update from this hour's checks. Returns news lines (new problems and solved ones). */
  update(city: BuildCity, traffic: Traffic | null): { opened: Problem[]; solved: ProblemKind[] } {
    const opened: Problem[] = [], solved: ProblemKind[] = [];
    for (const [kind, cand] of detectProblems(city, traffic)) {
      const current = this.open.get(kind);
      if (cand) {
        this.calm.set(kind, 0);
        if (current) Object.assign(current, { x: cand.x, z: cand.z, fact: cand.fact });
        else {
          const n = (this.streak.get(kind) ?? 0) + 1;
          this.streak.set(kind, n);
          // traffic counts after one rush-hour check, the others must last two hours
          if (n >= (kind === "traffic" ? 1 : 2)) {
            const p: Problem = { ...cand, since: city.hours, seen: false };
            this.open.set(kind, p);
            opened.push(p);
          }
        }
      } else {
        this.streak.set(kind, 0);
        if (current) {
          const n = (this.calm.get(kind) ?? 0) + 1;
          this.calm.set(kind, n);
          if (n >= (kind === "traffic" ? 2 : 3)) {
            this.open.delete(kind);
            solved.push(kind);
          }
        }
      }
    }
    return { opened, solved };
  }

  /** Index of the road or lot cell to point at. */
  static cell(p: Problem) {
    return cellIndex(p.x, p.z);
  }
}
