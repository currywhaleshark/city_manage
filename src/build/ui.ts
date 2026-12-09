import { ZONE_LEVELS, ZONE_NAMES, type Zone } from "./buildings";
import type { Demand, Satisfaction, Totals } from "./growth";
import type { Lot } from "./city";
import { FACILITY_ORDER, FACILITY_TYPES, type FacilityKind } from "./facilities";
import { PROBLEM_INFO, type Problem, type ProblemKind } from "./problems";
import {
  BUILD_HINTS,
  MAX_TRUCKS,
  POLICY_GROUPS,
  POLICY_TYPES,
  TAX_LEVELS,
  policiesOf,
  timedStrength,
  type PolicyGroup,
  type PolicyId,
  type PolicyState,
  type TaxLevel,
} from "./policies";

import {
  ACTIVITY_TYPES,
  COUNCIL_TRUST,
  REBUILD_OPTIONS,
  REBUILD_VOICES,
  REBUILD_WAIT,
  VOTE_PEOPLE,
  voteResult,
  type CommunityState,
  type RebuildChoice,
  type RebuildProposal,
} from "./community";

export type Tool = "road" | "zone" | "clear" | "facility" | "policy" | "people" | null;

/** What the residents panel needs. */
export interface CommunityView {
  state: CommunityState;
  hours: number;
  people: number;
  /** Community centres built (a council needs one). */
  centres: number;
  /** activityStrength for each activity, same order. */
  strengths: number[];
}

export interface ChoiceOption {
  label: string;
  effect: string;
  disabled?: boolean;
}

/** Button actions on a policy card that are not placed on the map. */
export type PolicyAction = "on" | "off" | "run" | "more" | "less" | TaxLevel;

/** What the policy cards need to show their state. */
export interface PolicyView {
  state: PolicyState;
  hours: number;
  /** Recycling centres (trucks cost upkeep per centre), car parks, and whether upkeep was unpaid. */
  centres: number;
  carParks: number;
  unpaid: boolean;
}

export interface BudgetInfo {
  budget: number;
  income: number;
  upkeep: number;
  unpaid: boolean;
  /** Today's upkeep split. */
  parts: { facilities: number; roads: number; policies: number };
}

export interface UIHandlers {
  tool(tool: Tool, zone: Zone, facility: FacilityKind, policy: PolicyId | null): void;
  policyAction(id: PolicyId, action: PolicyAction): void;
  openRebuild(id: number): void;
  decideRebuild(id: number, choice: RebuildChoice): void;
  answerActivity(index: number, support: boolean): void;
  decideVote(alsoFewest: boolean): void;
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
  policy: "문제에 맞는 정책 카드를 골라 보세요. 카드마다 좋은 점과 아쉬운 점이 있어요.",
  people: "",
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
  private group: PolicyGroup = "traffic";
  private policy: PolicyId | null = null;
  private policyView: PolicyView | null = null;
  /** Problem kinds open now, to mark their policy tabs. */
  private openKinds = new Set<ProblemKind>();
  private panel = el("div", "b-panel");
  private communityView: CommunityView | null = null;
  private trustEl = el("div", "b-trust");
  private decisionPins = new Map<string, HTMLButtonElement>();
  private peopleCard: HTMLElement | null = null;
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
    board.append(title, this.stats, this.trustEl, this.budgetNote, demand, this.demandNote, this.mapBtn);

    // 도구 카드
    const tools: { id: Tool | "locked"; emoji: string; name: string }[] = [
      { id: "road", emoji: "🛣️", name: "길" },
      { id: "zone", emoji: "🏠", name: "구역" },
      { id: "clear", emoji: "🧹", name: "지우기" },
      { id: "facility", emoji: "🏫", name: "시설" },
      { id: "policy", emoji: "📜", name: "정책" },
      { id: "people", emoji: "🗣️", name: "주민" },
    ];
    for (const t of tools) {
      const b = el("button", "b-card" + (t.id === "locked" ? " locked" : ""), `<span class="emoji">${t.emoji}</span>${t.name}`);
      b.dataset.tool = String(t.id);
      if (t.id === "people") this.peopleCard = b;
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
    this.panel.hidden = true;
    this.root.append(this.pins, board, this.panel, this.goal, this.deck, this.hand, this.hint, this.note, this.legend, clock, this.toastEl, this.tip, rotate);
  }

  setTool(tool: Tool, zone = this.zone, facility = this.facility) {
    if (tool !== "policy") this.policy = null;
    this.current = tool;
    this.zone = zone;
    this.facility = facility;
    this.deck.querySelectorAll<HTMLElement>(".b-card").forEach((b) => b.classList.toggle("sel", b.dataset.tool === tool));
    this.hand.innerHTML = "";
    this.hand.className = "b-hand" + (tool === "policy" ? " policy" : "");
    this.hand.hidden = tool !== "zone" && tool !== "facility" && tool !== "policy";
    this.panel.hidden = tool !== "people";
    if (tool === "policy") return this.renderPolicies();
    if (tool === "people") {
      this.hint.hidden = true;
      this.renderCommunity();
      this.h.tool(tool, zone, facility, null);
      return;
    }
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
    this.h.tool(tool, zone, facility, null);
  }

  setCommunity(view: CommunityView) {
    this.communityView = view;
    const t = view.state.trust;
    const face = t >= 70 ? "😊" : t >= 40 ? "🙂" : "😟";
    this.trustEl.innerHTML = `<span>🤝 주민 신뢰</span><span class="bar"><i style="width:${t}%"></i></span><b>${face} ${t}</b>`;
    const waiting = view.state.rebuilds.length + view.state.activities.filter((a) => !a.answered).length + (view.state.vote ? 1 : 0);
    if (this.peopleCard) this.peopleCard.dataset.count = waiting ? String(waiting) : "";
    if (this.current === "people") this.renderCommunity();
  }

  /** Residents panel: trust, decisions waiting, the council and its activities, the town notebook. */
  private renderCommunity() {
    const v = this.communityView;
    if (!v) return;
    const c = v.state;
    this.panel.innerHTML = "";
    const close = el("button", "close", "×");
    close.setAttribute("aria-label", "닫기");
    close.onclick = () => this.setTool(null);
    const head = el("h2", "", "🗣️ 주민과 함께");
    this.panel.append(close, head);
    const t = c.trust;
    this.panel.appendChild(
      el(
        "div",
        "trust",
        `<div class="row"><b>🤝 주민 신뢰 ${t}</b><span class="bar"><i style="width:${t}%"></i></span></div>` +
          `<small>주민 회의를 열고, 제안에 답하고, 문제를 해결하면 올라요. 묻지 않고 큰 결정을 하거나 문제를 오래 두면 내려가요.${
            t >= 70 ? " 지금은 주민이 시청을 믿어서 집 만족도가 조금 올라가요." : t < 30 ? " 지금은 주민이 시청을 믿지 못해 집 만족도가 내려가요." : ""
          }</small>`,
      ),
    );
    // decisions waiting
    const sec = (title: string) => {
      const s = el("section", "", `<h3>${title}</h3>`);
      this.panel.appendChild(s);
      return s;
    };
    const todo = sec("📝 기다리는 결정");
    let any = false;
    if (c.vote) {
      any = true;
      const b = el("button", "item", `🗳️ <b>주민참여예산 투표 결과</b><small>주민이 고른 일을 할지 정해요</small>`);
      b.onclick = () => this.openVote();
      todo.appendChild(b);
    }
    for (const p of c.rebuilds) {
      any = true;
      const left = Math.max(0, REBUILD_WAIT - (v.hours - p.since));
      const b = el("button", "item", `🏗️ <b>${ZONE_LEVELS[p.zone][ZONE_LEVELS[p.zone].length - 1].name} 재건축 제안</b><small>${left}시간 안에 정하지 않으면 미뤄져요</small>`);
      b.onclick = () => this.h.openRebuild(p.id);
      todo.appendChild(b);
    }
    c.activities.forEach((a, i) => {
      if (a.answered) return;
      any = true;
      const at = ACTIVITY_TYPES[a.kind];
      const box = el("div", "item ask", `${at.emoji} <b>주민자치회: “${at.name}을(를) 시작했어요. 도와주실래요?”</b><small>${at.text}</small>`);
      const row = el("div", "row");
      const yes = el("button", "primary", "홍보비 지원 💰40");
      yes.onclick = () => this.h.answerActivity(i, true);
      const cheer = el("button", "", "응원하기");
      cheer.onclick = () => this.h.answerActivity(i, false);
      row.append(yes, cheer);
      box.appendChild(row);
      todo.appendChild(box);
    });
    if (!any) todo.appendChild(el("small", "", "지금은 기다리는 결정이 없어요."));
    // council
    const council = sec("🏛️ 주민자치회");
    if (!v.centres) council.appendChild(el("small", "", `🏛️ 주민센터를 짓고 주민 신뢰가 ${COUNCIL_TRUST} 이상이면 주민이 스스로 자치회를 만들어요.`));
    else if (!c.councils.size) council.appendChild(el("small", "", `주민 신뢰가 ${COUNCIL_TRUST} 이상이 되면 주민센터에 자치회가 생겨요. (지금 ${t})`));
    else {
      council.appendChild(el("small", "", "자치회는 시청 돈 없이도 스스로 활동을 골라 해요. 시청이 지원하면 더 많은 주민이 함께해요. 자치회가 할 수 없는 일(수거차, 하수처리시설)은 시청 몫이에요."));
      c.activities.forEach((a, i) => {
        const at = ACTIVITY_TYPES[a.kind];
        const pct = Math.round((v.strengths[i] ?? 0) * 100);
        council.appendChild(
          el(
            "div",
            "activity",
            `<div class="row"><b>${at.emoji} ${at.name}</b><span class="tag">${a.supported ? "시청 지원" : "주민끼리"}</span></div>` +
              `<div class="row"><span>참여·효과</span><span class="bar"><i style="width:${pct}%"></i></span><b>${pct}%</b></div>` +
              `<small>🙋 ${at.roles}<br />⚠️ ${at.limit}</small>`,
          ),
        );
      });
      if (!c.activities.length) council.appendChild(el("small", "", "내일 아침 자치회가 새 활동을 정해요."));
    }
    // participatory budget
    const vote = sec("🗳️ 주민참여예산");
    vote.appendChild(
      el("small", "", v.people >= VOTE_PEOPLE ? "사흘마다 오전 10시에 동네마다 하고 싶은 일을 내고 주민이 투표해요." : `인구가 ${VOTE_PEOPLE}명이 되면 열려요. (지금 ${v.people}명)`),
    );
    // notebook
    const book = sec("📓 동네 수첩");
    if (!c.log.length) book.appendChild(el("small", "", "아직 적힌 일이 없어요."));
    for (const e of c.log.slice(0, 8)) book.appendChild(el("div", "log", `<span>${Math.floor(e.hour / 24) + 1}일 ${e.hour % 24}시</span> ${e.icon} ${e.text}`));
  }

  /** A choice with voices (meetings before big facilities). */
  openChoice(title: string, voices: { who: string; text: string }[], options: ChoiceOption[], pick: (index: number | null) => void) {
    const modal = el("div", "b-modal b-meeting");
    const box = el("div", "", `<h2>${title}</h2><p class="lead">🗣️ 주민 회의에서 나온 이야기</p>` + voices.map((v) => `<div class="voice"><b>${v.who}</b> “${v.text}”</div>`).join(""));
    const list = el("div", "options");
    options.forEach((o, i) => {
      const b = el("button", "option", `<b>${o.label}</b><small>${o.effect}</small>`);
      b.disabled = !!o.disabled;
      b.onclick = () => {
        modal.remove();
        pick(i);
      };
      list.appendChild(b);
    });
    const cancel = el("button", "plain", "닫기 (짓지 않기)");
    cancel.onclick = () => {
      modal.remove();
      pick(null);
    };
    box.append(list, cancel);
    modal.appendChild(box);
    this.root.appendChild(modal);
  }

  /** Rebuild meeting note for a proposal. */
  showRebuild(p: RebuildProposal, hours: number) {
    const name = ZONE_LEVELS[p.zone][ZONE_LEVELS[p.zone].length - 1].name;
    const left = Math.max(0, REBUILD_WAIT - (hours - p.since));
    this.showText(
      `🏗️ ${name} 재건축 제안`,
      `<div class="fact">네 칸을 합쳐 큰 건물을 지으려고 해요. ${left}시간 안에 정하지 않으면 미뤄져요.</div>` +
        REBUILD_VOICES[p.zone].map((v) => `<div class="voice"><b>${v.who}</b> “${v.text}”</div>`).join(""),
    );
    const list = el("div", "options");
    for (const o of REBUILD_OPTIONS) {
      const b = el("button", "option", `<b>${o.label}</b><small>${o.effect}</small>`);
      b.onclick = () => this.h.decideRebuild(p.id, o.id);
      list.appendChild(b);
    }
    this.note.appendChild(list);
  }

  /** Participatory budget results. */
  openVote() {
    const vote = this.communityView?.state.vote;
    if (!vote) return;
    const total = vote.proposals.reduce((s, p) => s + p.votes, 0) || 1;
    const { winner, fewest } = voteResult(vote);
    const modal = el("div", "b-modal b-meeting");
    const rows = [...vote.proposals]
      .sort((a, b) => b.votes - a.votes)
      .map(
        (p) =>
          `<div class="proposal${p === winner ? " win" : ""}"><div class="row"><b>${p.title}</b><span>${p.area.name} 제안 · 💰${p.cost}</span></div>` +
          `<div class="row"><span class="bar"><i style="width:${Math.round((p.votes / total) * 100)}%"></i></span><b>${p.votes}표</b></div>` +
          `<small>“${p.because}”</small></div>`,
      )
      .join("");
    const box = el(
      "div",
      "",
      `<h2>🗳️ 주민참여예산 투표 결과</h2><p class="lead">동네마다 하고 싶은 일을 내고, 주민이 자기 동네의 불편에 따라 투표했어요.</p>${rows}` +
        (fewest !== winner
          ? `<p class="minority">🤔 표가 가장 적은 <b>${fewest.area.name}</b>은 사는 사람이 적어서 표가 적어요. 그 동네의 불편: “${fewest.because}”</p>`
          : ""),
    );
    const list = el("div", "options");
    const go = el("button", "option", `<b>결과대로 하기</b><small>${winner.title} · 💰${winner.cost}</small>`);
    go.onclick = () => {
      modal.remove();
      this.h.decideVote(false);
    };
    list.appendChild(go);
    if (fewest !== winner) {
      const both = el("button", "option", `<b>표가 적은 제안도 함께 하기</b><small>${fewest.title}까지 · 💰${winner.cost + fewest.cost}</small>`);
      both.disabled = winner.cost + fewest.cost > this.budget;
      both.onclick = () => {
        modal.remove();
        this.h.decideVote(true);
      };
      list.appendChild(both);
    }
    const later = el("button", "plain", "나중에 정하기");
    later.onclick = () => modal.remove();
    box.append(list, later);
    modal.appendChild(box);
    modal.onclick = (e) => e.target === modal && modal.remove();
    this.root.appendChild(modal);
  }

  /** Map pins for decisions waiting (rebuild proposals). Positions set by placeDecisionPins. */
  setDecisionPins(list: { key: string; emoji: string; label: string; onClick: () => void }[]) {
    const keep = new Set(list.map((p) => p.key));
    for (const [k, pin] of this.decisionPins)
      if (!keep.has(k)) {
        pin.remove();
        this.decisionPins.delete(k);
      }
    for (const p of list) {
      if (this.decisionPins.has(p.key)) continue;
      const pin = el("button", "b-pin decide", `${p.emoji}<b>?</b>`);
      pin.setAttribute("aria-label", p.label);
      pin.onclick = p.onClick;
      this.pins.appendChild(pin);
      this.decisionPins.set(p.key, pin);
    }
  }

  placeDecisionPins(positions: Map<string, { x: number; y: number; visible: boolean }>) {
    for (const [k, pin] of this.decisionPins) {
      const p = positions.get(k);
      pin.hidden = !p?.visible;
      if (p) {
        pin.style.left = `${p.x}px`;
        pin.style.top = `${p.y}px`;
      }
    }
  }

  /** Open the policy cards on a group (e.g. from a problem note). */
  openPolicies(group: PolicyGroup) {
    this.group = group;
    this.policy = null;
    this.setTool("policy");
  }

  setPolicyView(view: PolicyView) {
    this.policyView = view;
    if (this.current === "policy") this.renderPolicies(false);
  }

  /** Policy hand: group tabs, the group's cards, and the chosen card's front and back. */
  private renderPolicies(notify = true) {
    const view = this.policyView;
    this.hand.innerHTML = "";
    const tabs = el("div", "b-tabs");
    for (const g of POLICY_GROUPS) {
      const b = el("button", g.group === this.group ? "sel" : "", g.emoji);
      b.setAttribute("aria-label", g.name);
      if (g.group !== "money" && this.openKinds.has(g.group)) b.classList.add("alert");
      b.onclick = () => {
        this.group = g.group;
        this.policy = null;
        this.renderPolicies();
      };
      tabs.appendChild(b);
    }
    this.hand.appendChild(tabs);
    for (const id of policiesOf(this.group)) {
      const t = POLICY_TYPES[id];
      const status = view ? policyStatus(id, view) : "";
      const price = t.cost && t.upkeep ? `💰${t.cost}·매일${t.upkeep}` : t.cost ? `💰${t.cost}` : t.upkeep ? `매일 ${t.upkeep}` : t.scope === "tax" ? "" : "돈 안 들어요";
      const b = el(
        "button",
        "b-card" + (id === this.policy ? " sel" : "") + (status ? " on" : "") + (t.cost > this.budget ? " poor" : ""),
        `<span class="emoji">${t.emoji}</span><b>${t.name}</b><small>${t.short}</small>${price ? `<span class="cost">${price}</span>` : ""}${status ? `<span class="badge">${status}</span>` : ""}`,
      );
      b.onclick = () => {
        this.policy = this.policy === id ? null : id;
        this.renderPolicies();
      };
      this.hand.appendChild(b);
    }
    this.renderPolicyHint();
    if (notify) this.h.tool("policy", this.zone, this.facility, this.policy && POLICY_TYPES[this.policy].scope === "place" ? this.policy : null);
  }

  private renderPolicyHint() {
    const view = this.policyView;
    this.hint.hidden = false;
    this.hint.innerHTML = "";
    if (!this.policy) {
      this.hint.innerHTML = `${HINTS.policy}<div class="build">🏗️ ${BUILD_HINTS[this.group]}</div>`;
      return;
    }
    const id = this.policy;
    const t = POLICY_TYPES[id];
    this.hint.innerHTML = `<b>${t.emoji} ${t.name}</b><div>${t.text}</div><div class="back">😕 ${t.downside}</div>` + (t.where ? `<div class="where">👆 ${t.where}</div>` : "");
    if (!view) return;
    const p = view.state;
    const row = el("div", "row");
    const button = (label: string, action: PolicyAction, on = false, disabled = false) => {
      const b = el("button", on ? "on" : "", label);
      b.disabled = disabled;
      b.onclick = () => this.h.policyAction(id, action);
      row.appendChild(b);
    };
    if (t.scope === "toggle") {
      const on = id === "bus" ? p.bus : p.factoryRule;
      button(on ? "그만두기" : `시작하기${t.upkeep ? ` (매일 ${t.upkeep})` : ""}`, on ? "off" : "on");
    } else if (t.scope === "once") {
      const left = timedStrength(p, id as "campaign" | "cleanup", view.hours);
      button(left ? `다시 하기 💰${t.cost}` : `하기 💰${t.cost}`, "run", false, t.cost > this.budget);
    } else if (t.scope === "level") {
      button("− 한 대", "less", false, p.trucks === 0);
      button(`+ 한 대 (센터마다 매일 ${t.upkeep})`, "more", false, p.trucks >= MAX_TRUCKS);
    } else if (t.scope === "tax")
      for (const level of ["low", "normal", "high"] as TaxLevel[]) {
        const l = TAX_LEVELS[level];
        button(`${l.name}${l.satisfaction ? ` (만족도 ${l.satisfaction > 0 ? "+" : "−"}${Math.abs(l.satisfaction)})` : ""}`, level, p.tax === level);
      }
    if (row.childElementCount) this.hint.appendChild(row);
  }

  update(t: Totals, d: Demand, avgSat: number | null, money: BudgetInfo) {
    this.demand = d;
    const people = Math.round(t.households * 2.4);
    const poorChanged =
      (this.current === "facility" && FACILITY_ORDER.some((k) => (FACILITY_TYPES[k].cost > this.budget) !== (FACILITY_TYPES[k].cost > money.budget))) ||
      (this.current === "policy" && Object.values(POLICY_TYPES).some((t) => (t.cost > this.budget) !== (t.cost > money.budget)));
    this.budget = money.budget;
    this.stats.innerHTML =
      `<div>👥 인구<br /><b>${people}명</b></div>` +
      `<div>💼 일자리<br /><b>${t.jobs}개</b></div>` +
      `<div>💰 예산<br /><b>${money.budget}</b></div>` +
      `<div>😊 만족도<br /><b>${avgSat === null ? "–" : avgSat}</b></div>`;
    this.budgetNote.innerHTML = money.unpaid
      ? "⚠️ 운영비를 못 내서 시설이 문을 닫았어요"
      : money.income || money.upkeep
        ? `오늘 아침 세금 <b>+${money.income}</b> · 운영비 <b>−${money.upkeep}</b><br /><small>시설 ${money.parts.facilities} · 길 ${money.parts.roads} · 정책 ${money.parts.policies}</small>`
        : "매일 아침 6시에 세금이 들어와요";
    this.budgetNote.classList.toggle("warn", money.unpaid);
    if (poorChanged && this.current === "facility") this.setTool("facility", this.zone, this.facility);
    else if (poorChanged) this.renderPolicies(false);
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
    const changed = keep.size !== this.openKinds.size || [...keep].some((k) => !this.openKinds.has(k));
    this.openKinds = keep;
    if (changed && this.current === "policy") this.renderPolicies(false);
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
    const open = el("button", "b-cta", "📜 해결 카드 보기");
    open.onclick = () => this.openPolicies(p.kind);
    this.note.appendChild(open);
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

/** Short state for a policy card badge ("" when not in force). */
function policyStatus(id: PolicyId, v: PolicyView): string {
  const p = v.state;
  switch (id) {
    case "signal":
      return p.signals.size ? `${p.signals.size}곳` : "";
    case "patrol":
      return p.patrols.size ? `${p.patrols.size}곳` : "";
    case "parkingLot":
      return v.carParks ? `${v.carParks}곳` : "";
    case "classes":
      return p.classes.size ? `${p.classes.size}곳` : "";
    case "trucks":
      return p.trucks ? `+${p.trucks}대` : "";
    case "bus":
      return p.bus ? (v.unpaid ? "멈춤" : "운행 중") : "";
    case "factoryRule":
      return p.factoryRule ? "시행 중" : "";
    case "campaign":
    case "cleanup": {
      const at = id === "campaign" ? p.campaignAt : p.cleanupAt;
      const left = at < 0 ? 0 : at + POLICY_TYPES[id].hours! - v.hours;
      return timedStrength(p, id, v.hours) ? `${Math.ceil(left / 24 * 10) / 10}일 남음` : "";
    }
    case "tax":
      return TAX_LEVELS[p.tax].name;
  }
}
