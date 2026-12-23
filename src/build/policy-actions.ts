import { BuildCity, cellIndex } from "./city";
import { MAX_TRUCKS, POLICY_TYPES, SIGNAL_MODES, TAX_LEVELS, type SignalMode, type TaxLevel } from "./policies";

/** What the student did with a policy, for the toast. */
export interface PolicyResult {
  ok: boolean;
  msg: string;
}

const fail = (msg: string): PolicyResult => ({ ok: false, msg });

function pay(city: BuildCity, cost: number) {
  if (cost > city.budget) return false;
  city.budget -= cost;
  return true;
}

/** Tap on a junction: put up a signal, change its timing, or take it down after the last timing. */
export function tapSignal(city: BuildCity, x: number, z: number): PolicyResult {
  if (!city.cell(x, z)?.road) return fail("🚦 신호등은 교차로에 세워요");
  const i = city.roads.nodes[cellIndex(x, z)];
  if ((city.roads.links.get(i)?.length ?? 0) < 3) return fail("🚦 신호등은 길이 셋이나 넷 만나는 교차로에만 세워요");
  const signals = city.policies.signals;
  const mode = signals.get(i);
  if (mode === undefined) {
    if (!pay(city, POLICY_TYPES.signal.cost)) return fail(`예산이 부족해요 (💰${POLICY_TYPES.signal.cost} 필요)`);
    signals.set(i, 0);
    return { ok: true, msg: "🚦 신호등을 세웠어요 · 좌회전할 차가 기다리면 초록 화살표가 켜져요" };
  }
  if (mode < 2) {
    signals.set(i, (mode + 1) as SignalMode);
    return { ok: true, msg: `🚦 직진 신호 · ${SIGNAL_MODES[mode + 1]}` };
  }
  signals.delete(i);
  return { ok: true, msg: "🚦 신호등을 없앴어요" };
}

/** Tap on a road: start or stop patrolling the streets around it. */
export function tapPatrol(city: BuildCity, x: number, z: number): PolicyResult {
  if (!city.cell(x, z)?.road) return fail("👮 길을 눌러서 단속 구역을 정해요");
  const i = cellIndex(x, z);
  const patrols = city.policies.patrols;
  if (patrols.has(i)) {
    patrols.delete(i);
    return { ok: true, msg: "👮 이 구역 주차 단속을 그만뒀어요" };
  }
  if (!pay(city, POLICY_TYPES.patrol.cost)) return fail(`예산이 부족해요 (💰${POLICY_TYPES.patrol.cost} 필요)`);
  patrols.add(i);
  return { ok: true, msg: "👮 주차 단속을 시작했어요" };
}

/** Tap on a school: build more classrooms there. */
export function tapClasses(city: BuildCity, x: number, z: number): PolicyResult {
  const id = city.cell(x, z)?.facility;
  const f = id != null ? city.facilities.get(id) : undefined;
  if (!f || f.kind !== "school") return fail("🏫 학교를 눌러서 교실을 늘려요");
  if (city.policies.classes.has(f.id)) return fail("🏫 이 학교는 이미 교실을 늘렸어요");
  if (!pay(city, POLICY_TYPES.classes.cost)) return fail(`예산이 부족해요 (💰${POLICY_TYPES.classes.cost} 필요)`);
  city.policies.classes.add(f.id);
  city.lotVersion++;
  return { ok: true, msg: "🏫 교실을 늘렸어요" };
}

export function setToggle(city: BuildCity, id: "bus" | "factoryRule", on: boolean): PolicyResult {
  city.policies[id] = on;
  const t = POLICY_TYPES[id];
  return { ok: true, msg: on ? `${t.emoji} ${t.name}을(를) 시작했어요` : `${t.emoji} ${t.name}을(를) 그만뒀어요` };
}

export function changeTrucks(city: BuildCity, delta: 1 | -1): PolicyResult {
  const next = Math.max(0, Math.min(MAX_TRUCKS, city.policies.trucks + delta));
  if (next === city.policies.trucks) return fail(delta > 0 ? `🚛 수거차는 센터마다 ${MAX_TRUCKS}대까지 늘릴 수 있어요` : "🚛 더 줄일 수거차가 없어요");
  city.policies.trucks = next;
  return { ok: true, msg: next ? `🚛 센터마다 수거차가 ${next}대 늘었어요` : "🚛 수거차를 처음처럼 돌렸어요" };
}

export function runOnce(city: BuildCity, id: "campaign" | "cleanup"): PolicyResult {
  const t = POLICY_TYPES[id];
  if (!pay(city, t.cost)) return fail(`예산이 부족해요 (💰${t.cost} 필요)`);
  if (id === "campaign") city.policies.campaignAt = city.hours;
  else city.policies.cleanupAt = city.hours;
  return { ok: true, msg: `${t.emoji} ${t.name}을(를) 했어요` };
}

export function setTax(city: BuildCity, level: TaxLevel): PolicyResult {
  city.policies.tax = level;
  return { ok: true, msg: `💰 세금을 ${TAX_LEVELS[level].name} 정했어요` };
}
