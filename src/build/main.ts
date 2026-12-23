import * as THREE from "three";
import "./build.css";
import { ZONE_NAMES, type Zone } from "./buildings";
import { BuildCity, CELL, GRID, cellCentre, cellIndex, worldToCell, zoneMax } from "./city";
import { FACILITY_TYPES, type FacilityKind } from "./facilities";
import { MOVE_IN, context, decideRebuild, demand, growthStatus, satisfaction, stepHour, totals, upkeepParts, type HourResult } from "./growth";
import {
  MEETINGS,
  activityStrength,
  addTrust,
  answerActivity,
  buildWithoutMeeting,
  decideMeeting,
  decideVote,
  needsMeeting,
} from "./community";
import { BuildRenderer, ZONE_COLORS, type MapMode } from "./render";
import { VILLAGE_COLOURS, colourIndex, householdsIn } from "./neighbourhoods";
import { awaitingMayor, reviewRedevelopment, siteImpact, siteName, updateRedevelopment, type Redevelopment } from "./redevelopment";
import { clearLocal, loadLocal, saveLocal } from "./save";
import { Traffic } from "./traffic";
import { planEstate, startEstate } from "./estate";
import { parkingSlowdown, updateServices } from "./services";
import { PROBLEM_INFO, PROBLEM_ORDER, ProblemTracker, type ProblemKind } from "./problems";
import { BuildUI, type PolicyAction, type Tool } from "./ui";
import { lanesPerDirection, planRoad, buildRoad, type RoadPlan, type RoadDecision } from "./roads";
import { reviewRoad } from "./road-hearing";
import { PATROL_RADIUS, POLICY_TYPES, type PolicyId } from "./policies";
import { changeTrucks, runOnce, setTax, setToggle, tapClasses, tapPatrol, tapSignal, type PolicyResult } from "./policy-actions";

const SPEEDS = [1, 2, 4];
/** Real seconds per game hour at 1×. Night hours pass three times faster. */
const SECONDS_PER_HOUR = 10;

class BuildGame {
  city: BuildCity;
  traffic = new Traffic();
  renderer: BuildRenderer;
  ui: BuildUI;
  paused = false;
  speedIndex = 0;
  frac = 0;
  last = performance.now();
  result: HourResult;
  tool: Tool = null;
  zone: Zone = "residential";
  facility: FacilityKind = "park";
  /** Policy being placed on the map (signal, patrol, car park, classes), if any. */
  policy: PolicyId | null = null;
  mapMode: MapMode = "normal";
  private villageCell: number | null = null;
  selected: number | null = null;
  private startRoads: number;
  private pointers = new Map<number, { x: number; y: number }>();
  private drag: { id: number; start: { x: number; z: number }; end: { x: number; z: number }; sx: number; sy: number; moved: boolean } | null = null;
  private tap: { id: number; x: number; y: number; t: number } | null = null;
  private hoursSinceSave = 0;
  /** True while one finger builds or places rather than moving the map. */
  private placing = false;
  problems = new ProblemTracker();
  private pinVec = new THREE.Vector3();

  constructor(view: HTMLElement) {
    this.startRoads = countConnected(new BuildCity());
    this.city = loadLocal() ?? new BuildCity();
    this.renderer = new BuildRenderer(view);
    this.ui = new BuildUI({
      tool: (tool, zone, facility, policy) => this.setTool(tool, zone, facility, policy),
      policyAction: (id, action) => this.policyAction(id, action),
      openRebuild: (id) => this.openRebuild(id),
      reviewSite: (site) => this.openSite(site),
      planSite: (site) => this.openEstatePlan(site),
      locateSite: (site) => {
        this.villageCell = site.cells[0];
        this.renderer.focusSite(site.cells, site.works?.layout.towers[0]?.dir);
        this.refreshMap();
      },
      decideRebuild: (id, choice) => {
        const r = decideRebuild(this.city, id, choice);
        this.ui.toast(r.msg);
        this.selectLot(null);
        this.recompute();
      },
      answerActivity: (index, support) => {
        const r = answerActivity(this.city, index, support);
        this.ui.toast(r.msg);
        this.recompute();
      },
      decideVote: (alsoFewest) => {
        const r = decideVote(this.city, alsoFewest, this.traffic.congestion);
        this.ui.toast(r.msg);
        this.renderer.showServices(this.city);
        this.recompute();
      },
      mapMode: (mode) => {
        this.mapMode = mode;
        this.villageCell = null;
        this.selectLot(null);
        this.refreshMap();
      },
      pause: () => {
        this.paused = !this.paused;
        this.refreshClock();
      },
      speed: () => {
        this.speedIndex = (this.speedIndex + 1) % SPEEDS.length;
        this.refreshClock();
      },
      openProblem: (kind) => this.openProblem(kind),
      closeLot: () => {
        this.selectLot(null);
        if (this.tool !== "facility") this.renderer.showCoverage(this.city, null);
      },
      reset: () => {
        clearLocal();
        this.villageCell = null;
        this.city = new BuildCity();
        this.traffic = new Traffic();
        this.problems = new ProblemTracker();
        this.ui.setProblems([]);
        this.selectLot(null);
        this.recompute();
      },
    });
    document.body.appendChild(this.ui.root);
    this.result = this.recompute();
    this.setTool(null, "residential");
    this.bindInput(this.renderer.renderer.domElement);
    addEventListener("pagehide", () => saveLocal(this.city));
    document.addEventListener("visibilitychange", () => document.hidden && saveLocal(this.city));
    requestAnimationFrame((t) => this.loop(t));
  }

  /** Satisfaction and demand for the current state without advancing time. */
  private recompute(): HourResult {
    for (const text of updateRedevelopment(this.city)) this.ui.toast(text);
    this.refreshDecisions();
    const ctx = context(this.city, this.traffic.congestion);
    const sats = new Map(
      [...this.city.lots.values()].map((l) => [l.id, satisfaction(this.city, ctx, l.zone, l)] as const),
    );
    this.result = { demand: demand(ctx.totals), satisfaction: sats, news: [] };
    this.refreshHud();
    return this.result;
  }

  private refreshHud() {
    const t = totals(this.city);
    const scores = [...this.result.satisfaction.entries()]
      .filter(([id]) => this.city.lots.get(id)?.zone === "residential" && (this.city.lots.get(id)?.occupants ?? 0) > 0)
      .map(([, s]) => s.score);
    const avg = scores.length ? Math.round(scores.reduce((a, b) => a + b, 0) / scores.length) : null;
    const parts = upkeepParts(this.city);
    this.ui.update(t, this.result.demand, avg, {
      budget: this.city.budget,
      income: this.city.lastIncome,
      upkeep: this.city.lastUpkeep,
      unpaid: this.city.unpaid,
      parts,
    });
    const facilities = [...this.city.facilities.values()];
    this.ui.setPolicyView({
      state: this.city.policies,
      hours: this.city.hours,
      centres: facilities.filter((f) => f.kind === "recycling").length,
      carParks: facilities.filter((f) => f.kind === "parking").length,
      unpaid: this.city.unpaid,
    });
    this.ui.setCommunity({
      state: this.city.community,
      hours: this.city.hours,
      people: Math.round(t.households * 2.4),
      centres: facilities.filter((f) => f.kind === "community").length,
      strengths: this.city.community.activities.map((a) => activityStrength(this.city, a)),
    });
    this.refreshMap();
    this.refreshGoal(t.households, t.jobs);
    if (this.selected !== null) this.selectLot(this.selected);
  }

  private refreshMap() {
    const map = this.city.neighbourhoods;
    const site = this.mapMode === "neighbourhoods" && this.villageCell !== null
      ? this.city.community.redevelopments.find((s) => s.cells.includes(this.villageCell!)) : undefined;
    this.renderer.setMapMode(this.mapMode, this.result.satisfaction, site?.cells);
    if (this.mapMode !== "neighbourhoods") return;
    const area = this.villageCell === null ? undefined : map.byCell.get(this.villageCell);
    this.ui.showNeighbourhood(map.areas.length, area && {
      id: area.id, colour: VILLAGE_COLOURS[colourIndex(area)], blocks: area.blocks.length,
      cells: area.cells.length, households: householdsIn(this.city, area), site,
    });
  }

  private refreshGoal(households: number, jobs: number) {
    const people = Math.round(households * 2.4);
    const city = this.city;
    const hasZone = (z: Zone) => city.cells.some((c) => c.zone === z);
    let html: string;
    if (countConnected(city) <= this.startRoads) html = "1. 🛣️ <b>길</b> 카드를 누르고, 바깥 길에서 이어지는 길을 그려 보세요";
    else if (!hasZone("residential")) html = "2. 🏠 <b>구역</b> 카드에서 <b>주거</b>를 골라 길 옆을 칠해 보세요";
    else if (households === 0) html = "3. ⏳ 첫 집이 지어지길 기다려요. 빠르기 버튼으로 시간을 빨리 보낼 수 있어요";
    else if (jobs === 0) html = "4. 💼 주민이 일할 곳이 필요해요. <b>상업</b>이나 <b>공업</b> 구역을 칠해 보세요";
    else if (this.unseenProblem()) html = `⚠️ 새 문제: <b>${PROBLEM_INFO[this.unseenProblem()!].title}</b> · 지도 위 ${PROBLEM_INFO[this.unseenProblem()!].emoji} 표시를 눌러 보세요`;
    else if (city.community.vote) html = "🗳️ 주민참여예산 투표 결과가 나왔어요 · 🗣️ <b>주민</b> 카드에서 정해 주세요";
    else if (city.community.redevelopments.some(awaitingMayor)) html = "🏘️ 재개발조합이 승인을 요청했어요 · <b>주민</b> 카드에서 신청을 확인하세요";
    else if (city.community.redevelopments.some((s) => s.approval && !s.works)) html = "🏘️ 재개발 승인 완료 · <b>주민</b> 카드에서 단지 배치도와 이주 계획을 확인하세요";
    else if (city.community.rebuilds.length) html = "🏗️ 재건축 제안이 왔어요 · 지도 위 🏗️ 표시를 눌러 이웃의 이야기를 들어 보세요";
    else if (this.topComplaint()) html = `😐 주민 불만이 있어요: <b>${this.topComplaint()}</b> · 집을 눌러 이유를 보고 🏫 시설로 해결해 보세요`;
    else if (people < 200) html = `🎯 목표: 인구 <b>200명</b> 만들기 · 지금 ${people}명`;
    else if (![...city.lots.values()].some((l) => l.level >= zoneMax(l.zone)))
      html = "🎯 목표: <b>아파트나 큰 빌딩</b> 짓기 · 같은 구역 2×2칸이 필요해요";
    else html = "⭐ 잘했어요! 도시를 자유롭게 키워 보세요";
    this.ui.setGoal(html);
  }

  private unseenProblem(): ProblemKind | null {
    return PROBLEM_ORDER.find((k) => this.problems.open.get(k) && !this.problems.open.get(k)!.seen) ?? null;
  }

  /** Most common complaint among unhappy homes, if enough homes are unhappy to slow growth. */
  private topComplaint(): string | null {
    const counts = new Map<string, number>();
    let unhappy = 0, homes = 0;
    for (const lot of this.city.lots.values()) {
      if (lot.zone !== "residential" || lot.stage !== "built") continue;
      homes++;
      const sat = this.result.satisfaction.get(lot.id);
      if (!sat || sat.score >= MOVE_IN + 5) continue;
      unhappy++;
      const worst = [...sat.reasons].sort((a, b) => a.delta - b.delta)[0];
      if (worst && worst.delta < 0) counts.set(`${worst.icon} ${worst.text}`, (counts.get(`${worst.icon} ${worst.text}`) ?? 0) + 1);
    }
    if (homes < 4 || unhappy < homes * 0.3) return null;
    return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  }

  private refreshClock() {
    this.ui.setClock(this.city.hours + this.frac, this.paused, SPEEDS[this.speedIndex]);
    this.ui.setFootTraffic(this.traffic.pedestrians.walkers);
  }

  private setTool(tool: Tool, zone: Zone, facility: FacilityKind = this.facility, policy: PolicyId | null = null) {
    this.tool = tool;
    this.zone = zone;
    this.facility = facility;
    this.policy = tool === "policy" ? policy : null;
    // map taps only build while a placed policy is chosen
    if (tool === "policy" && !policy) tool = null;
    this.renderer.showGrid(tool !== null);
    this.renderer.showCoverage(this.city, tool === "facility" ? facility : this.policy === "parkingLot" ? "parking" : null);
    this.showPolicyMarks();
    const c = this.renderer.controls;
    // with a tool, one finger builds and two fingers move the map; without, one finger pans
    c.touches.ONE = tool ? (null as unknown as THREE.TOUCH) : THREE.TOUCH.PAN;
    this.placing = tool !== null;
    c.touches.TWO = THREE.TOUCH.DOLLY_ROTATE;
    c.mouseButtons.LEFT = tool ? (null as unknown as THREE.MOUSE) : THREE.MOUSE.PAN;
    c.mouseButtons.RIGHT = THREE.MOUSE.ROTATE;
    if (tool) this.selectLot(null);
  }

  private selectLot(id: number | null) {
    this.selected = id;
    const lot = id !== null ? this.city.lots.get(id) : undefined;
    if (!lot) {
      this.selected = null;
      this.ui.hideLot();
      this.renderer.select(this.city, null);
      return;
    }
    const sat = this.result.satisfaction.get(lot.id) ?? satisfaction(this.city, context(this.city), lot.zone, lot);
    this.ui.showLot(lot, sat, growthStatus(this.city, lot, sat, this.result.demand));
    this.renderer.select(this.city, lot);
  }

  private showEmptyZone(x: number, z: number, zone: Zone) {
    const site = this.city.estateAt(x, z);
    if (site?.works) {
      const w = site.works;
      const name = w.phase !== "complete" ? "단지 공사 구역" : w.layout.playground === cellIndex(x, z) ? "단지 놀이터" : "단지 안길과 녹지";
      return this.ui.showText(name, `${siteName(site)} · 아파트 ${w.layout.towers.length}개 동 · 총 ${w.layout.capacity}가구`);
    }
    const name = ZONE_NAMES[zone].name;
    const access = this.city.accessRoad(x, z, 1);
    if (!this.city.frontsRoad(x, z))
      return this.ui.showText(
        `${name} 구역 · 뒤쪽 땅`,
        "길에 닿지 않아서 작은 건물은 못 지어요. 앞 칸 건물들이 다 자라면 이 땅까지 합쳐서 큰 건물(2×2)을 지어요.",
      );
    if (!access?.connected) return this.ui.showText(`${name} 구역 · 빈 땅`, "🚧 앞길이 바깥 길과 이어지지 않았어요. 길을 이어 주세요.");
    const sat = satisfaction(this.city, context(this.city, this.traffic.congestion), zone, { x, z, size: 1 });
    if (sat.score < MOVE_IN) {
      const bad = sat.reasons.filter((r) => r.delta < 0).sort((a, b) => a.delta - b.delta).slice(0, 3);
      return this.ui.showText(
        `${name} 구역 · 빈 땅 😟 ${sat.score}`,
        `살기 불편해서 아무도 오지 않아요. (${MOVE_IN} 이상이어야 와요)<br />${bad.map((r) => `${r.icon} ${r.text} ${r.delta}`).join("<br />")}`,
      );
    }
    if (this.result.demand.value[zone] <= 0.05)
      return this.ui.showText(`${name} 구역 · 빈 땅`, `지금은 ${name} 건물이 더 필요하지 않아요. 수요 막대를 눌러 이유를 보세요.`);
    this.ui.showText(`${name} 구역 · 빈 땅 😊 ${sat.score}`, "살기 좋은 땅이라 곧 건물이 들어올 거예요.");
  }

  private showFacility(id: number) {
    const f = this.city.facilities.get(id);
    if (!f) return;
    const t = FACILITY_TYPES[f.kind];
    this.ui.showText(
      `${t.emoji} ${t.name}`,
      `${t.help}<br />${t.radius ? `돕는 범위: ${t.radius}칸 · ` : ""}운영비: 매일 ${t.upkeep}${this.city.unpaid ? "<br />⚠️ 운영비를 못 내서 오늘은 문을 닫았어요" : ""}`,
    );
    this.renderer.showCoverage(this.city, f.kind);
  }

  // ---------- input ----------

  private bindInput(canvas: HTMLCanvasElement) {
    canvas.addEventListener("pointerdown", (e) => {
      this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (this.pointers.size > 1) {
        // a second finger means the student is moving the map
        this.cancelDrag();
        this.tap = null;
        return;
      }
      if (e.pointerType === "mouse" && e.button !== 0) return;
      this.tap = { id: e.pointerId, x: e.clientX, y: e.clientY, t: performance.now() };
      if (!this.placing) return;
      const cell = this.placesFacility() ? this.facilitySpot(e.clientX, e.clientY) : this.renderer.pick(e.clientX, e.clientY);
      if (!cell) return;
      canvas.setPointerCapture(e.pointerId);
      this.drag = { id: e.pointerId, start: cell, end: cell, sx: e.clientX, sy: e.clientY, moved: false };
      this.updatePreview(e.clientX, e.clientY);
    });
    canvas.addEventListener("pointermove", (e) => {
      if (this.pointers.has(e.pointerId)) this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (!this.drag || this.drag.id !== e.pointerId) return;
      const cell = this.placesFacility() ? this.facilitySpot(e.clientX, e.clientY) : this.renderer.pick(e.clientX, e.clientY);
      if (cell) this.drag.end = cell;
      if (Math.hypot(e.clientX - this.drag.sx, e.clientY - this.drag.sy) > 6) this.drag.moved = true;
      this.updatePreview(e.clientX, e.clientY);
    });
    const up = (e: PointerEvent) => {
      this.pointers.delete(e.pointerId);
      if (this.drag && this.drag.id === e.pointerId) {
        this.applyDrag();
        this.cancelDrag(this.reviewingPlan);
      } else if (this.tap && this.tap.id === e.pointerId && !this.placing) {
        const quick = performance.now() - this.tap.t < 500;
        const still = Math.hypot(e.clientX - this.tap.x, e.clientY - this.tap.y) < 10;
        if (quick && still) {
          const cell = this.renderer.pick(e.clientX, e.clientY, this.city);
          const here = cell ? this.city.cell(cell.x, cell.z) : undefined;
          if (this.mapMode === "neighbourhoods") {
            this.villageCell = cell ? cellIndex(cell.x, cell.z) : null;
            this.refreshMap();
          }
          this.selectLot(here?.lot ?? null);
          if (cell && here?.zone && here.lot === null && this.mapMode !== "neighbourhoods") this.showEmptyZone(cell.x, cell.z, here.zone);
          if (here?.facility != null) this.showFacility(here.facility);
        }
      }
      this.tap = null;
    };
    canvas.addEventListener("pointerup", up);
    canvas.addEventListener("pointercancel", (e) => {
      this.pointers.delete(e.pointerId);
      this.cancelDrag();
    });
  }

  /** The car park card places a facility like the facility tool does. */
  private placesFacility() {
    return this.tool === "facility" || this.policy === "parkingLot";
  }

  private placedKind(): FacilityKind {
    return this.policy === "parkingLot" ? "parking" : this.facility;
  }

  /** Top-left cell of a facility centred under the finger. */
  private facilitySpot(px: number, py: number) {
    const size = FACILITY_TYPES[this.placedKind()].size;
    const p = this.renderer.pickPoint(px, py);
    if (!p) return null;
    return worldToCell(p.x - ((size - 1) * CELL) / 2, p.z - ((size - 1) * CELL) / 2);
  }

  private dragCells() {
    const d = this.drag!;
    if (this.tool === "clear") return this.city.clearFootprint(d.start.x, d.start.z, d.end.x, d.end.z);
    if (this.tool === "road") return [];
    if (this.placesFacility()) return this.city.facilityCells({ x: d.end.x, z: d.end.z, size: FACILITY_TYPES[this.placedKind()].size });
    if (this.tool === "policy") return [d.end];
    const cells: { x: number; z: number }[] = [];
    for (let z = Math.min(d.start.z, d.end.z); z <= Math.max(d.start.z, d.end.z); z++)
      for (let x = Math.min(d.start.x, d.end.x); x <= Math.max(d.start.x, d.end.x); x++) cells.push({ x, z });
    return cells;
  }

  private updatePreview(px: number, py: number) {
    if (!this.drag) return;
    const cells = this.dragCells();
    let label = "";
    if (this.tool === "road") {
      const plan = this.roadPlan();
      this.previewRoad(plan);
      label = plan.error || `왕복 ${lanesPerDirection(plan.request.width) * 2}차로 · 추가 ${plan.fresh}칸 · 💰${plan.cost}` +
        (plan.demolition ? ` · 철거 ${plan.demolition}곳 · 이주 ${plan.households}가구` : "") +
        (plan.cost > this.city.budget ? " (예산 부족)" : "");
    } else if (this.placesFacility()) {
      const kind = this.placedKind();
      const t = FACILITY_TYPES[kind];
      const check = this.city.canPlaceFacility(kind, this.drag.end.x, this.drag.end.z);
      this.renderer.setPreview(cells.map((c) => ({ ...c, ok: check.ok })), 0xffcf4a);
      this.renderer.showCoverage(this.city, kind, this.drag.end);
      label = check.ok ? `${t.emoji} ${t.name} · 💰${t.cost}` : `${t.emoji} ${check.reason}`;
    } else if (this.tool === "policy" && this.policy) {
      const t = POLICY_TYPES[this.policy];
      const { x, z } = this.drag.end;
      const ok =
        this.policy === "signal" ? (this.city.roads.links.get(this.city.roads.nodes[cellIndex(x, z)])?.length ?? 0) >= 3 : this.policy === "patrol" ? !!this.city.cell(x, z)?.road : this.city.facilities.get(this.city.cell(x, z)?.facility ?? -1)?.kind === "school";
      this.renderer.setPreview([{ x, z, ok }], 0xffcf4a);
      label = `${t.emoji} ${t.name}`;
    } else if (this.tool === "zone") {
      const marks = cells.map((c) => ({ ...c, ok: this.city.canZone(c.x, c.z) && this.city.cell(c.x, c.z)!.lot === null }));
      this.renderer.setPreview(marks, ZONE_COLORS[this.zone]);
      label = `${ZONE_NAMES[this.zone].name} ${marks.filter((m) => m.ok).length}칸`;
    } else {
      this.renderer.setPreview(cells.map((c) => ({ ...c, ok: false })));
      label = `🧹 지우기 ${cells.length}칸`;
    }
    const tip = this.ui.tip;
    tip.hidden = false;
    tip.textContent = label;
    const edge = tip.offsetWidth / 2 + 8;
    tip.style.left = `${Math.max(edge, Math.min(innerWidth - edge, px))}px`;
    tip.style.top = `${Math.max(40, py - 56)}px`;
  }

  private applyDrag() {
    const d = this.drag!;
    const city = this.city;
    if (this.placesFacility()) {
      const kind = this.placedKind();
      const check = city.canPlaceFacility(kind, d.end.x, d.end.z);
      if (!check.ok) this.ui.toast(check.reason!);
      else if (needsMeeting(kind)) this.askMeeting(kind, d.end.x, d.end.z);
      else {
        city.placeFacility(kind, d.end.x, d.end.z);
        this.ui.toast(`${FACILITY_TYPES[kind].emoji} ${FACILITY_TYPES[kind].name}을(를) 지었어요`);
        this.renderer.showServices(city);
      }
      this.renderer.showCoverage(city, kind);
    } else if (this.tool === "policy" && this.policy) {
      const { x, z } = d.end;
      const r = this.policy === "signal" ? tapSignal(city, x, z) : this.policy === "patrol" ? tapPatrol(city, x, z) : tapClasses(city, x, z);
      this.afterPolicy(r);
    } else if (this.tool === "road") {
      const plan = this.roadPlan();
      if (plan.error) return this.ui.toast(plan.error);
      if (plan.cost > city.budget) return this.ui.toast(`예산이 부족해요 (💰${plan.cost} 필요)`);
      if (!plan.demolition) return this.finishRoad(plan, "direct");
      this.reviewingPlan = true;
      reviewRoad(city, this.ui, plan, (p) => this.previewRoad(p), (p, choice) => {
        this.reviewingPlan = false;
        this.renderer.setPreview([]);
        if (choice) {
          this.ui.roadSide = p.request.side;
          this.ui.setTool("road");
          this.finishRoad(p, choice);
        }
      });
      return;
    } else if (this.tool === "zone") {
      const n = city.paintZone(d.start.x, d.start.z, d.end.x, d.end.z, this.zone);
      if (!n) this.ui.toast("길에서 2칸 안쪽 빈 땅에만 칠할 수 있어요");
    } else if (this.tool === "clear") {
      if (city.clearFootprint(d.start.x, d.start.z, d.end.x, d.end.z).some(({ x, z }) => city.underDevelopment(x, z)))
        return this.ui.toast("단지 공사가 끝난 뒤에 지워 주세요.");
      city.clearArea(d.start.x, d.start.z, d.end.x, d.end.z);
    }
    this.recompute();
  }

  private reviewingPlan = false;

  private roadPlan() {
    const { start, end } = this.drag!;
    return planRoad(this.city, { ax: start.x, az: start.z, bx: end.x, bz: end.z,
      width: this.ui.roadWidth, side: this.ui.roadSide });
  }

  private previewRoad(plan: RoadPlan) {
    const ok = !plan.error && plan.cost <= this.city.budget;
    this.renderer.setPreview(plan.cells.map(({ x, z, occupied }) => ({ x, z, ok: ok && !occupied })), 0x81cfe9);
  }

  private finishRoad(plan: RoadPlan, choice: RoadDecision) {
    const error = buildRoad(this.city, plan, choice);
    if (error) return this.ui.toast(error);
    const conn = this.city.connectedRoads();
    const loose = plan.cells.some(({ x, z }) => !conn[cellIndex(x, z)]);
    this.ui.toast(loose ? "이 길은 아직 바깥 길과 이어지지 않았어요" : `왕복 ${lanesPerDirection(plan.request.width) * 2}차로 완공`);
    this.renderer.showServices(this.city);
    this.recompute();
  }

  /** Big facilities: hold a residents' meeting first, or build without asking. */
  private askMeeting(kind: "recycling" | "sewage", x: number, z: number) {
    const m = MEETINGS[kind];
    const cost = FACILITY_TYPES[kind].cost;
    const options = [
      ...m.options.map((o) => ({
        label: o.label + (o.id === "cancel" ? "" : ` · 💰${cost + o.extraCost}`),
        effect: `${o.effect}${o.id === "cancel" ? " (신뢰 +2)" : " (회의를 열어서 신뢰 +4)"}`,
        disabled: o.id !== "cancel" && cost + o.extraCost > this.city.budget,
      })),
      { label: `회의 없이 바로 짓기 · 💰${cost}`, effect: "빨리 지을 수 있지만 주민이 서운해해요 (신뢰 −6)" },
    ];
    this.ui.openChoice(m.title, m.voices, options, (i) => {
      if (i === null) return;
      const f = i < m.options.length ? decideMeeting(this.city, kind, x, z, m.options[i].id) : buildWithoutMeeting(this.city, kind, x, z);
      if (f) this.ui.toast(`${FACILITY_TYPES[kind].emoji} ${FACILITY_TYPES[kind].name}을(를) 지었어요`);
      else if (i < m.options.length && m.options[i].id === "cancel") this.ui.toast("🗣️ 다른 곳을 찾아보기로 했어요");
      this.renderer.showCoverage(this.city, kind);
      this.recompute();
    });
  }

  private openRebuild(id: number) {
    const p = this.city.community.rebuilds.find((r) => r.id === id);
    if (!p) return;
    this.ui.setTool(null);
    this.selectLot(null);
    this.ui.showRebuild(p, this.city.hours);
    this.renderer.select(this.city, null, { x: p.x, z: p.z });
  }

  private openEstatePlan(site: Redevelopment) {
    this.reviewingPlan = true;
    this.ui.openEstatePlan(site, planEstate(this.city, site), this.city.budget, (go) => {
      this.reviewingPlan = false;
      if (!go) return;
      const result = startEstate(this.city, site);
      if (result.ok) {
        this.ui.setTool(null);
        this.renderer.focusSite(site.cells, site.works!.layout.towers[0].dir);
        this.recompute();
        saveLocal(this.city);
      }
      this.ui.toast(result.msg);
    });
  }

  private openSite(site: Redevelopment) {
    if (!awaitingMayor(site) || !this.city.community.redevelopments.includes(site)) return;
    this.reviewingPlan = true;
    this.selectLot(null);
    this.ui.openSiteReview(site, siteImpact(this.city, site), this.city.budget, (action) => {
      if (action !== null) {
        const result = reviewRedevelopment(this.city, site, action);
        this.recompute();
        if (result.ok) saveLocal(this.city);
        if (result.ok && action === "hear") return this.openSite(site);
        this.ui.toast(result.msg);
      }
      this.reviewingPlan = false;
    });
  }

  /** Pins over rebuild proposals waiting for an answer. */
  private refreshDecisions() {
    const c = this.city.community;
    this.ui.setDecisionPins([
      ...c.rebuilds.map((p) => ({ key: `r${p.id}`, emoji: "🏗️", label: "재건축 제안", onClick: () => this.openRebuild(p.id) })),
      ...c.redevelopments.filter(awaitingMayor).map((s) => ({ key: `s${s.cells[0]}`, emoji: "🏘️",
        label: `${siteName(s)} 재개발 신청 검토`, onClick: () => this.openSite(s) })),
    ]);
  }

  /** Buttons on city-wide policy cards. */
  private policyAction(id: PolicyId, action: PolicyAction) {
    const city = this.city;
    let r: PolicyResult;
    if (id === "bus" || id === "factoryRule") r = setToggle(city, id, action === "on");
    else if (id === "campaign" || id === "cleanup") r = runOnce(city, id);
    else if (id === "trucks") r = changeTrucks(city, action === "more" ? 1 : -1);
    else if (id === "tax" && (action === "low" || action === "normal" || action === "high")) r = setTax(city, action);
    else return;
    this.afterPolicy(r);
  }

  /** After a policy change: tell the student, and let services and satisfaction catch up now. */
  private afterPolicy(r: PolicyResult) {
    this.ui.toast(r.msg);
    if (!r.ok) return;
    this.city.services = updateServices(this.city);
    this.traffic.slow = parkingSlowdown(this.city.services);
    this.renderer.showServices(this.city);
    this.showPolicyMarks();
    this.recompute();
  }

  /** While a placed policy card is chosen, mark where it can go and what is already there. */
  private showPolicyMarks() {
    const city = this.city;
    const marks: { x: number; z: number; ok: boolean }[] = [];
    const rings: { x: number; z: number; r: number }[] = [];
    if (this.policy === "signal")
      for (let i = 0; i < GRID * GRID; i++) {
        const x = i % GRID, z = (i / GRID) | 0;
        if (city.isJunction(x, z)) marks.push({ x, z, ok: !city.policies.signals.has(i) });
      }
    if (this.policy === "patrol") for (const i of city.policies.patrols) rings.push({ x: i % GRID, z: (i / GRID) | 0, r: PATROL_RADIUS });
    if (this.policy === "classes")
      for (const f of city.facilities.values()) if (f.kind === "school") for (const c of city.facilityCells(f)) marks.push({ ...c, ok: !city.policies.classes.has(f.id) });
    this.renderer.setMarks(marks);
    this.renderer.setPolicyRings(rings);
  }

  private cancelDrag(keepPreview = false) {
    this.drag = null;
    if (!keepPreview) this.renderer.setPreview([]);
    this.ui.tip.hidden = true;
  }

  /** One game hour: growth, services, problem checks, then the next hour's trips. */
  private hour() {
    this.result = stepHour(this.city, this.traffic.congestion);
    this.traffic.slow = parkingSlowdown(this.city.services);
    const { opened, solved } = this.problems.update(this.city, this.traffic);
    // residents notice whether problems get solved or are left for days
    for (const k of solved) addTrust(this.city, 2, "✅", `${PROBLEM_INFO[k].title} 문제를 해결했어요`);
    if (this.city.hours % 24 === 6)
      for (const p of this.problems.open.values())
        if (this.city.hours - p.since >= 48) addTrust(this.city, -2, "😟", `${PROBLEM_INFO[p.kind].title} 문제가 이틀 넘게 그대로예요`);
    this.refreshDecisions();
    for (const p of opened) this.result.news.push(`⚠️ 새 문제: ${PROBLEM_INFO[p.kind].title} · 지도 위 ${PROBLEM_INFO[p.kind].emoji} 표시를 눌러 보세요`);
    for (const k of solved) this.result.news.push(`✅ ${PROBLEM_INFO[k].title} 문제가 나아졌어요`);
    this.ui.setProblems([...this.problems.open.values()]);
    this.traffic.planHour(this.city, this.city.hours % 24);
    this.renderer.showServices(this.city);
  }

  private openProblem(kind: ProblemKind) {
    const p = this.problems.open.get(kind);
    if (!p) return;
    p.seen = true;
    this.selectLot(null);
    this.ui.showProblem(p);
    this.ui.setProblems([...this.problems.open.values()]);
    this.refreshHud();
  }

  /** Keep problem pins over their places on screen. */
  private placePins() {
    const rect = this.renderer.renderer.domElement.getBoundingClientRect();
    const spots = new Map<string, { x: number; y: number; visible: boolean }>();
    const place = (key: string, x: number, z: number) => {
      const c = cellCentre(x, z);
      const v = this.pinVec.set(c.x, 20, c.z).project(this.renderer.camera);
      spots.set(key, { x: rect.left + (v.x * 0.5 + 0.5) * rect.width, y: rect.top + (-v.y * 0.5 + 0.5) * rect.height, visible: v.z < 1 && Math.abs(v.x) < 1.05 && Math.abs(v.y) < 1.05 });
    };
    for (const p of this.city.community.rebuilds) place(`r${p.id}`, p.x + 0.5, p.z + 0.5);
    for (const s of this.city.community.redevelopments) {
      if (!awaitingMayor(s)) continue;
      const i = s.cells[Math.floor(s.cells.length / 2)];
      place(`s${s.cells[0]}`, i % GRID, Math.floor(i / GRID));
    }
    this.ui.placeDecisionPins(spots);
    const out = new Map<ProblemKind, { x: number; y: number; visible: boolean }>();
    for (const p of this.problems.open.values()) {
      const c = cellCentre(p.x, p.z);
      const v = this.pinVec.set(c.x, p.kind === "river" ? 4 : 14, c.z).project(this.renderer.camera);
      out.set(p.kind, { x: rect.left + (v.x * 0.5 + 0.5) * rect.width, y: rect.top + (-v.y * 0.5 + 0.5) * rect.height, visible: v.z < 1 && Math.abs(v.x) < 1.05 && Math.abs(v.y) < 1.05 });
    }
    this.ui.placePins(out);
  }

  /** Run whole game hours at once (used by tests and the dev console). */
  advance(hours: number) {
    for (let i = 0; i < hours; i++) {
      this.hour();
      for (let k = 0; k < 40; k++) this.traffic.step(this.city, 0.25, (k + 1) / 40);
    }
    this.refreshHud();
    this.renderer.sync(this.city);
    this.renderer.showServices(this.city);
    this.renderer.updateCars(this.traffic);
    this.renderer.setDaylight((this.city.hours % 24) + this.frac);
    this.refreshClock();
    this.renderer.render();
    this.placePins();
  }

  // ---------- loop ----------

  private loop(now: number) {
    const dt = Math.min(0.1, (now - this.last) / 1000);
    this.last = now;
    const speed = SPEEDS[this.speedIndex];
    if (!this.paused && !this.reviewingPlan) {
      const hourOfDay = this.city.hours % 24;
      const night = hourOfDay >= 22 || hourOfDay < 6;
      this.frac += (dt * speed * (night ? 3 : 1)) / SECONDS_PER_HOUR;
      while (this.frac >= 1) {
        this.frac -= 1;
        this.hour();
        for (const n of this.result.news) this.ui.toast(n);
        this.refreshHud();
        if (++this.hoursSinceSave >= 3) {
          this.hoursSinceSave = 0;
          saveLocal(this.city);
        }
      }
      this.traffic.step(this.city, dt * speed, this.frac);
    }
    this.renderer.sync(this.city);
    this.renderer.updateCars(this.traffic);
    this.renderer.setDaylight((this.city.hours % 24) + this.frac);
    this.refreshClock();
    this.renderer.render();
    this.placePins();
    requestAnimationFrame((t) => this.loop(t));
  }
}

function countConnected(city: BuildCity) {
  const conn = city.connectedRoads();
  let n = 0;
  for (let i = 0; i < GRID * GRID; i++) n += conn[i];
  return n;
}

const app = document.querySelector<HTMLElement>("#app")!;
document.title = "우리 동네 시장님 · 도시 짓기";
document.body.className = "build";
app.innerHTML = "";
const view = document.createElement("div");
view.id = "build-view";
app.appendChild(view);
const game = new BuildGame(view);
if (import.meta.env.DEV) (window as unknown as { buildGame: BuildGame }).buildGame = game;
