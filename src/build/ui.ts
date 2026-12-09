import { ZONE_LEVELS, ZONE_NAMES, type Zone } from "./buildings";
import type { Demand, Satisfaction, Totals } from "./growth";
import type { Lot } from "./city";
import { FACILITY_ORDER, FACILITY_TYPES, type FacilityKind } from "./facilities";
import { PROBLEM_INFO, type Problem, type ProblemKind } from "./problems";

export type Tool = "road" | "zone" | "clear" | "facility" | null;

export interface BudgetInfo {
  budget: number;
  income: number;
  upkeep: number;
  unpaid: boolean;
}

export interface UIHandlers {
  tool(tool: Tool, zone: Zone, facility: FacilityKind): void;
  mapMode(on: boolean): void;
  pause(): void;
  speed(): void;
  closeLot(): void;
  openProblem(kind: ProblemKind): void;
  reset(): void;
}

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", html = "") => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (html) e.innerHTML = html;
  return e;
};

const ZONE_CARDS: { zone: Zone; emoji: string; text: string; color: string }[] = [
  { zone: "residential", emoji: "🏠", text: "사람이 살아요", color: "var(--res)" },
  { zone: "commercial", emoji: "🏪", text: "가게가 생겨요", color: "var(--com)" },
  { zone: "industrial", emoji: "🏭", text: "공장이 생겨요", color: "var(--ind)" },
];

const HINTS: Record<Exclude<Tool, null>, string> = {
  road: "한 손가락으로 끌어서 곧은 길을 그려요. 두 손가락으로 지도를 움직여요.",
  zone: "길에 붙은 칸에는 작은 건물이 생겨요. 뒤 칸까지 칠해 두면 나중에 아파트 같은 큰 건물(2×2)을 지을 수 있어요.",
  clear: "끌어서 고른 곳의 길·구역·건물을 지워요. 쓴 돈은 돌아오지 않아요.",
  facility: "길에 붙은 곳에 손가락을 대고 움직여 자리를 고른 뒤 떼면 지어져요. 동그라미는 시설이 돕는 범위예요.",
};

export class BuildUI {
  readonly root = el("div", "b-ui");
  private stats = el("div", "b-stats");
  private bars = new Map<Zone, HTMLElement>();
  private demandNote = el("div", "b-demand-note");
  private deck = el("div", "b-deck");
  private hand = el("div", "b-hand");
  private hint = el("div", "b-hint");
  private note = el("div", "b-note");
  private clockText = el("span");
  private pauseBtn = el("button", "", "⏸");
  private speedBtn = el("button", "", "1배");
  private goal = el("div", "b-goal");
  private toastEl = el("div", "b-toast");
  readonly tip = el("div", "b-tip");
  private pins = el("div", "b-pins");
  private pinEls = new Map<ProblemKind, HTMLButtonElement>();
  private current: Tool = null;
  private zone: Zone = "residential";
  private facility: FacilityKind = "park";
  private budgetNote = el("div", "b-budget");
  private mapBtn = el("button", "b-map", "🗺️ 만족도 지도");
  private mapOn = false;
  private legend = el(
    "div",
    "b-legend",
    `만족도 <span><i style="background:#6fbf73"></i>좋아요</span><span><i style="background:#f2d24a"></i>보통</span><span><i style="background:#ec9a3c"></i>아무도 안 와요</span><span><i style="background:#d9533f"></i>떠나요</span>`,
  );
  private budget = 0;
  private demand: Demand | null = null;
  private shownDemand: Zone | null = null;

  constructor(private h: UIHandlers) {
    // 현황판
    const board = el("div", "b-board");
    const title = el("h1", "", "🏘️ 새봄동");
    const help = el("button", "", "?");
    help.setAttribute("aria-label", "도움말");
    help.onclick = () => this.openHelp();
    title.appendChild(help);
    const demand = el("div", "b-demand");
    for (const c of ZONE_CARDS) {
      const b = el("button");
      b.setAttribute("aria-label", `${ZONE_NAMES[c.zone].name} 수요`);
      const track = el("div", "track");
      const bar = el("i");
      bar.style.background = c.color;
      track.appendChild(bar);
      b.append(track, el("span", "", c.emoji));
      b.onclick = () => {
        this.shownDemand = this.shownDemand === c.zone ? null : c.zone;
        this.renderDemandNote();
      };
      this.bars.set(c.zone, bar);
      demand.appendChild(b);
    }
    this.demandNote.hidden = true;
    this.mapBtn.onclick = () => {
      this.mapOn = !this.mapOn;
      this.mapBtn.classList.toggle("on", this.mapOn);
      this.mapBtn.textContent = this.mapOn ? "🗺️ 지도 끄기" : "🗺️ 만족도 지도";
      this.legend.hidden = !this.mapOn;
      h.mapMode(this.mapOn);
    };
    this.legend.hidden = true;
    board.append(title, this.stats, this.budgetNote, demand, this.demandNote, this.mapBtn);

    // 도구 카드
    const tools: { id: Tool | "locked"; emoji: string; name: string }[] = [
      { id: "road", emoji: "🛣️", name: "길" },
      { id: "zone", emoji: "🏠", name: "구역" },
      { id: "clear", emoji: "🧹", name: "지우기" },
      { id: "facility", emoji: "🏫", name: "시설" },
      { id: "locked", emoji: "📜", name: "정책" },
      { id: "locked", emoji: "🗣️", name: "주민" },
    ];
    for (const t of tools) {
      const b = el("button", "b-card" + (t.id === "locked" ? " locked" : ""), `<span class="emoji">${t.emoji}</span>${t.name}`);
      b.dataset.tool = String(t.id);
      b.onclick = () => {
        if (t.id === "locked") return this.toast(`${t.name}은(는) 다음 단계에서 열려요`);
        this.setTool(this.current === t.id ? null : (t.id as Tool));
      };
      this.deck.appendChild(b);
    }
    this.hand.hidden = this.hint.hidden = true;
    this.note.hidden = true;

    const clock = el("div", "b-clock");
    this.pauseBtn.setAttribute("aria-label", "일시정지");
    this.pauseBtn.onclick = () => h.pause();
    this.speedBtn.setAttribute("aria-label", "빠르기");
    this.speedBtn.onclick = () => h.speed();
    clock.append(this.clockText, this.pauseBtn, this.speedBtn);

    this.tip.hidden = true;
    const rotate = el("div", "b-rotate", "📱↻<br />패드를 가로로 돌려 주세요");
    this.root.append(this.pins, board, this.goal, this.deck, this.hand, this.hint, this.note, this.legend, clock, this.toastEl, this.tip, rotate);
  }

  setTool(tool: Tool, zone = this.zone, facility = this.facility) {
    this.current = tool;
    this.zone = zone;
    this.facility = facility;
    this.deck.querySelectorAll<HTMLElement>(".b-card").forEach((b) => b.classList.toggle("sel", b.dataset.tool === tool));
    this.hand.innerHTML = "";
    this.hand.hidden = tool !== "zone" && tool !== "facility";
    if (tool === "facility")
      for (const kind of FACILITY_ORDER) {
        const t = FACILITY_TYPES[kind];
        const b = el(
          "button",
          "b-card" + (kind === facility ? " sel" : "") + (t.cost > this.budget ? " poor" : ""),
          `<span class="emoji">${t.emoji}</span><b>${t.name}</b><small>${t.text}</small><span class="cost">💰${t.cost}</span>`,
        );
        b.onclick = () => this.setTool("facility", zone, kind);
        this.hand.appendChild(b);
      }
    if (tool === "zone")
      for (const c of ZONE_CARDS) {
        const b = el(
          "button",
          "b-card" + (c.zone === zone ? " sel" : ""),
          `<span class="emoji">${c.emoji}</span><b>${ZONE_NAMES[c.zone].name}</b><small>${c.text}</small><span class="swatch" style="background:${c.color}"></span>`,
        );
        b.onclick = () => this.setTool("zone", c.zone);
        this.hand.appendChild(b);
      }
    this.hint.hidden = !tool;
    if (tool) this.hint.textContent = tool === "facility" ? `${FACILITY_TYPES[facility].help} ${HINTS.facility}` : HINTS[tool];
    this.h.tool(tool, zone, facility);
  }

  update(t: Totals, d: Demand, avgSat: number | null, money: BudgetInfo) {
    this.demand = d;
    const people = Math.round(t.households * 2.4);
    const poorChanged = this.current === "facility" && FACILITY_ORDER.some((k) => (FACILITY_TYPES[k].cost > this.budget) !== (FACILITY_TYPES[k].cost > money.budget));
    this.budget = money.budget;
    this.stats.innerHTML =
      `<div>👥 인구<br /><b>${people}명</b></div>` +
      `<div>💼 일자리<br /><b>${t.jobs}개</b></div>` +
      `<div>💰 예산<br /><b>${money.budget}</b></div>` +
      `<div>😊 만족도<br /><b>${avgSat === null ? "–" : avgSat}</b></div>`;
    this.budgetNote.innerHTML = money.unpaid
      ? "⚠️ 운영비를 못 내서 시설이 문을 닫았어요"
      : money.income || money.upkeep
        ? `오늘 아침 세금 <b>+${money.income}</b> · 운영비 <b>−${money.upkeep}</b>`
        : "매일 아침 6시에 세금이 들어와요";
    this.budgetNote.classList.toggle("warn", money.unpaid);
    if (poorChanged) this.setTool("facility", this.zone, this.facility);
    for (const [zone, bar] of this.bars) {
      const v = d.value[zone];
      bar.style.height = `${Math.max(4, Math.round(Math.max(0, v) * 100))}%`;
      bar.style.opacity = v > 0.05 ? "1" : "0.35";
    }
    this.renderDemandNote();
  }

  private renderDemandNote() {
    if (!this.shownDemand || !this.demand) {
      this.demandNote.hidden = true;
      return;
    }
    const z = this.shownDemand;
    const v = this.demand.value[z];
    const word = v > 0.6 ? "아주 많이 필요해요" : v > 0.05 ? "더 필요해요" : "지금은 충분해요";
    this.demandNote.hidden = false;
    this.demandNote.innerHTML = `<b>${ZONE_CARDS.find((c) => c.zone === z)!.emoji} ${ZONE_NAMES[z].name} — ${word}</b><br />${this.demand.reason[z]}`;
  }

  setClock(hours: number, paused: boolean, speed: number) {
    const day = Math.floor(hours / 24) + 1;
    const h = Math.floor(hours % 24);
    const m = Math.floor((hours % 1) * 60 / 10) * 10;
    const sun = h >= 6 && h < 19 ? "☀️" : "🌙";
    const ampm = h < 12 ? "오전" : "오후";
    const h12 = h % 12 === 0 ? 12 : h % 12;
    this.clockText.textContent = `${sun} ${day}일차 ${ampm} ${h12}:${String(m).padStart(2, "0")}`;
    this.pauseBtn.textContent = paused ? "▶" : "⏸";
    this.pauseBtn.setAttribute("aria-label", paused ? "계속하기" : "일시정지");
    this.speedBtn.textContent = `${speed}배`;
  }

  setGoal(html: string) {
    this.goal.innerHTML = html;
    this.goal.hidden = !html;
  }

  showLot(lot: Lot, sat: Satisfaction | undefined, status: string) {
    const level = ZONE_LEVELS[lot.zone][lot.level - 1];
    const unit = ZONE_NAMES[lot.zone].unit;
    const face = !sat ? "😐" : sat.score >= 70 ? "😊" : sat.score >= 45 ? "😐" : "😟";
    const base = sat ? sat.score - sat.reasons.reduce((s, r) => s + r.delta, 0) : 0;
    const reasons = [{ icon: "🏘️", text: "기본", delta: base }, ...(sat?.reasons ?? [])]
      .filter((_, i) => i > 0 || !!sat)
      .map((r, i) =>
        i === 0
          ? `<li><span>${r.icon} ${r.text}</span><span>${r.delta}</span></li>`
          : `<li><span>${r.icon} ${r.text}</span><span class="${r.delta >= 0 ? "plus" : "minus"}">${r.delta >= 0 ? "+" : ""}${r.delta}</span></li>`,
      )
      .join("");
    this.note.innerHTML =
      `<h2>${lot.stage === "construction" ? "🏗️ " : ""}${level.name} · ${lot.level}단계</h2>` +
      `<div>${lot.occupants ? `${lot.occupants}${unit === "명이 일해요" ? "명이 일해요" : unit}` : "아직 비어 있어요"} · ${face} 만족도 ${sat?.score ?? "–"}</div>` +
      `<ul>${reasons}</ul><div class="status">${status}</div>`;
    const close = el("button", "close", "×");
    close.setAttribute("aria-label", "닫기");
    close.onclick = () => this.h.closeLot();
    this.note.appendChild(close);
    this.note.hidden = false;
  }

  /** Short note for a tapped place that is not a building (e.g. empty zoned land). */
  showText(title: string, body: string) {
    this.note.innerHTML = `<h2>${title}</h2><div>${body}</div>`;
    const close = el("button", "close", "×");
    close.setAttribute("aria-label", "닫기");
    close.onclick = () => this.h.closeLot();
    this.note.appendChild(close);
    this.note.hidden = false;
  }

  /** Map pins for open problems; positions are set every frame by placePins. */
  setProblems(problems: Problem[]) {
    const keep = new Set(problems.map((p) => p.kind));
    for (const [kind, pin] of this.pinEls)
      if (!keep.has(kind)) {
        pin.remove();
        this.pinEls.delete(kind);
      }
    for (const p of problems) {
      let pin = this.pinEls.get(p.kind);
      if (!pin) {
        pin = el("button", "b-pin", `${PROBLEM_INFO[p.kind].emoji}<b>!</b>`);
        pin.setAttribute("aria-label", PROBLEM_INFO[p.kind].title);
        pin.onclick = () => this.h.openProblem(p.kind);
        this.pins.appendChild(pin);
        this.pinEls.set(p.kind, pin);
      }
      pin.classList.toggle("new", !p.seen);
    }
  }

  placePins(positions: Map<ProblemKind, { x: number; y: number; visible: boolean }>) {
    for (const [kind, pin] of this.pinEls) {
      const p = positions.get(kind);
      pin.hidden = !p?.visible;
      if (p) {
        pin.style.left = `${p.x}px`;
        pin.style.top = `${p.y}px`;
      }
    }
  }

  showProblem(p: Problem) {
    const info = PROBLEM_INFO[p.kind];
    this.showText(
      `${info.emoji} ${info.title}`,
      `<div class="fact">📊 ${p.fact}</div>` +
        info.voices.map((v) => `<div class="voice"><b>${v.who}</b> “${v.text}”</div>`).join("") +
        `<div class="status">💡 ${info.hint}</div>`,
    );
  }

  hideLot() {
    this.note.hidden = true;
  }

  toast(msg: string) {
    this.toastEl.textContent = msg;
    this.toastEl.classList.add("on");
    clearTimeout((this.toastEl as unknown as { t?: number }).t);
    (this.toastEl as unknown as { t?: number }).t = window.setTimeout(() => this.toastEl.classList.remove("on"), 2600);
  }

  private openHelp() {
    const modal = el("div", "b-modal");
    const box = el(
      "div",
      "",
      `<h2>도움말</h2>
      <p>🛣️ <b>길</b>: 바깥 길과 이어지게 길을 그려요.<br />🏠 <b>구역</b>: 길 옆에 주거·상업·공업 구역을 칠해요.<br />살기 좋고 필요한 건물이 있으면 사람들이 들어와 건물이 지어지고, 점점 커져요.<br />건물을 누르면 만족도와 그 이유를 볼 수 있어요.</p>
      <p>두 손가락으로 지도를 움직이고, 벌려서 확대해요.</p>`,
    );
    const row = el("div", "row");
    const close = el("button", "primary", "닫기");
    close.onclick = () => modal.remove();
    const reset = el("button", "danger", "처음부터 다시");
    reset.onclick = () => {
      if (confirm("지금 도시를 지우고 처음부터 시작할까요?")) {
        modal.remove();
        this.h.reset();
      }
    };
    row.append(close, reset);
    box.appendChild(row);
    modal.appendChild(box);
    modal.onclick = (e) => e.target === modal && modal.remove();
    this.root.appendChild(modal);
  }
}
