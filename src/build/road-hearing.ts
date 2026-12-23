import type { BuildCity } from "./city";
import { lanesPerDirection, planRoad, type RoadDecision, type RoadPlan } from "./roads";
import type { BuildUI, ChoiceOption } from "./ui";

const describe = (p: RoadPlan) => `철거 ${p.demolition}곳 · 이주 ${p.households}가구 · 공사비 💰${p.cost}`;

/** Switch plans without touching the city. Only a final choice commits the footprint. */
export function reviewRoad(city: BuildCity, ui: BuildUI, initial: RoadPlan, preview: (plan: RoadPlan) => void,
  done: (plan: RoadPlan, choice: RoadDecision | null) => void) {
  function show(plan: RoadPlan, heard: boolean) {
    preview(plan);
    const { request, demolition, households, cost, support, penalty, facilityNames } = plan;
    const alt = planRoad(city, { ...request, side: request.side === 1 ? -1 : 1 });
    const canFlip = request.width > 1 && !alt.error && alt.changed && alt.sections[0].first !== plan.sections[0].first;
    const title = `왕복 ${lanesPerDirection(request.width) * 2}차로 ${plan.existingRoad ? "확장" : "신설"}`;
    const voices = heard && demolition ? [
      { who: "통근 주민", text: "출근길에 차가 길게 줄을 서요. 길을 넓혀 주세요." },
      { who: households ? "이사할 주민" : "건물 이용자", text: households ? `우리 동네 ${households}가구가 이사해야 해요. 이사 비용을 도와주세요.` : "건물이 없어지면 갈 곳이 필요해요. 옮길 비용을 도와주세요." },
      { who: "이웃 주민", text: canFlip ? "반대편으로 넓히면 철거를 줄일 수 있을지 비교해 봐요." : "다른 길로 돌아가면 지금 건물을 지킬 수 있지 않을까요?" },
    ] : [];
    const options: (ChoiceOption & { run: () => void })[] = [];
    if (!heard && demolition) options.push({ label: "주민 공청회 열기", effect: "주민 의견을 듣고 계획을 다시 정해요.", run: () => show(plan, true) });
    if (canFlip) options.push({ label: "반대편 계획 보기", effect: describe(alt), disabled: alt.cost > city.budget,
      run: () => show(alt, heard) });
    if (heard && demolition) options.push({ label: "이사·이전 비용 지원 후 공사", effect: `지원비 💰${support} 포함 총 💰${cost + support} · 신뢰 유지`,
      disabled: cost + support > city.budget, run: () => done(plan, "support") });
    options.push({ label: !demolition ? "철거 없이 공사" : heard ? "지원 없이 원안대로 공사" : "공청회 없이 철거하고 공사",
      effect: `총 💰${cost} · ${demolition ? "신뢰 −" + (heard ? Math.ceil(penalty / 3) : penalty) : "신뢰 유지"}`,
      run: () => done(plan, heard ? "heard" : "direct") });
    ui.openChoice(heard ? "🗣️ 도로 공청회" : "🛣️ 도로 계획 확인", voices, options, (i) => {
      if (i === null) done(plan, null);
      else options[i].run();
    }, `<b>${title}</b> · ${describe(plan)}${facilityNames.length ? "<br>사라지는 시설 · " + facilityNames.join(", ") : ""}<br>남은 예산 💰${city.budget}`);
  }
  show(initial, false);
}
