import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { createBuilding, createBuildingMaterial, createConstruction, createFacility, type Zone } from "./buildings";
import { FACILITY_TYPES, type FacilityKind } from "./facilities";
import type { Satisfaction } from "./growth";
import { ShapeBuilder } from "./buildings/shapes";
import { estateGround, estateTower } from "./buildings/estate";
import { BuildCity, CELL, DIRS, GRID, RIVER, cellCentre, cellIndex, worldToCell, type Lot } from "./city";
import type { Traffic } from "./traffic";
import { KERB_WIDTH, lanesPerDirection, lanePitch, STOP_BAR, ZEBRA_INSET, type Approach, type Taper } from "./roads";
import { FootView } from "./foot-view";
import { VILLAGE_COLOURS, colourIndex } from "./neighbourhoods";

export type MapMode = "normal" | "satisfaction" | "neighbourhoods";

export const ZONE_COLORS: Record<Zone, number> = {
  residential: 0x6fbf73,
  commercial: 0x5aa0e6,
  industrial: 0xe8b04a,
};

const HALF = (GRID * CELL) / 2;
const ROAD = 0x4b5157;
const BRIDGE = 0x8f98a0;
const KERB = 0xd3cec4;
const PAINT = 0xf2f2ee;
const MEDIAN = 0xffc249;

/** Facing (rotation about y) that turns a building's +Z front toward a road direction. */
const FACING = [Math.PI, Math.PI / 2, 0, -Math.PI / 2];

export class BuildRenderer {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  readonly controls: OrbitControls;
  private sun = new THREE.DirectionalLight("#fff1d6", 2.4);
  private hemi = new THREE.HemisphereLight("#fffaf0", "#7d9070", 1.6);
  private buildingMaterial = createBuildingMaterial();
  private roads = new THREE.Mesh(new THREE.BufferGeometry(), this.buildingMaterial);
  private trees = new THREE.Mesh(new THREE.BufferGeometry(), this.buildingMaterial);
  private zones: THREE.Mesh;
  private grid: THREE.LineSegments;
  private preview: THREE.InstancedMesh;
  private selection = new THREE.Group();
  private grounds = new Map<number, { mesh: THREE.Mesh; key: string }>();
  private buildings = new Map<number, { mesh: THREE.Mesh; key: string }>();
  private facilityMeshes = new Map<number, { mesh: THREE.Mesh; key: string }>();
  private vacantMaterial = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, color: 0x8c8c8c });
  /** Satisfaction map: buildings drawn in one colour per band. */
  private bandMaterials = [0xd9533f, 0xec9a3c, 0xf2d24a, 0x6fbf73].map((c) => new THREE.MeshLambertMaterial({ color: c }));
  private neutralMaterial = new THREE.MeshLambertMaterial({ color: 0xe8e6e0 });
  private mapMode: MapMode = "normal";
  private selectedSite?: number[];
  private currentCity?: BuildCity;
  private villageMaterials = VILLAGE_COLOURS.map((color) => new THREE.MeshLambertMaterial({ color }));
  private sats = new Map<number, Satisfaction>();
  private rings = new THREE.Group();
  private riverMesh: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshLambertMaterial>;
  private bags = new THREE.Mesh(new THREE.BufferGeometry(), this.buildingMaterial);
  private parkedMesh!: THREE.InstancedMesh;
  /** Policy marks: cells where a chosen policy card can go, and patrol ranges. */
  private marks: THREE.InstancedMesh;
  private policyRings = new THREE.Group();
  /** Signal poles, their lamps (coloured by the light they show) and patrol cars. */
  private signalPoles!: THREE.InstancedMesh;
  private footView = new FootView();
  private signalLamps!: THREE.InstancedMesh;
  private signalArrows!: THREE.InstancedMesh;
  private lampAxis: { cell: number; axis: "x" | "z"; arrow: number }[] = [];
  private patrolCars!: THREE.InstancedMesh;
  private carMeshes: THREE.InstancedMesh[] = [];
  private roadVersion = -1;
  private lotVersion = -1;
  private raycaster = new THREE.Raycaster();
  private groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);

  constructor(container: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.renderer.setSize(container.clientWidth, container.clientHeight);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    container.appendChild(this.renderer.domElement);
    this.renderer.domElement.style.touchAction = "none";

    this.camera = new THREE.PerspectiveCamera(38, container.clientWidth / container.clientHeight, 1, 2000);
    this.camera.position.set(-170, 130, 130);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.target.set(-95, 0, 4);
    this.controls.enableDamping = true;
    this.controls.maxPolarAngle = Math.PI * 0.42;
    this.controls.minPolarAngle = Math.PI * 0.12;
    this.controls.minDistance = 40;
    this.controls.maxDistance = 420;
    this.controls.screenSpacePanning = false;
    this.controls.update();

    this.scene.background = new THREE.Color("#cfe3c4");
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    Object.assign(this.sun.shadow.camera, { left: -HALF, right: HALF, top: HALF, bottom: -HALF, near: 1, far: 800 });
    this.scene.add(this.hemi, this.sun, this.sun.target);

    // ground, river and the edge of the map
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(GRID * CELL, GRID * CELL), new THREE.MeshLambertMaterial({ color: "#b9d4a4" }));
    ground.rotation.x = -Math.PI / 2;
    ground.receiveShadow = true;
    const outside = new THREE.Mesh(new THREE.PlaneGeometry(4000, 4000), new THREE.MeshLambertMaterial({ color: "#a9c495" }));
    outside.rotation.x = -Math.PI / 2;
    outside.position.y = -0.3;
    const riverW = (RIVER.x1 - RIVER.x0 + 1) * CELL;
    const river = new THREE.Mesh(new THREE.PlaneGeometry(riverW, 4000), new THREE.MeshLambertMaterial({ color: "#7fb7d9" }));
    river.rotation.x = -Math.PI / 2;
    river.position.set(cellCentre(RIVER.x0, 0).x - CELL / 2 + riverW / 2, 0.03, 0);
    this.scene.add(outside, ground, river);
    // the river inside the map, coloured row by row by how dirty it is
    this.riverMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(riverW, GRID * CELL, 1, GRID).rotateX(-Math.PI / 2),
      new THREE.MeshLambertMaterial({ vertexColors: true }),
    );
    this.riverMesh.position.set(river.position.x, 0.05, 0);
    const n = this.riverMesh.geometry.getAttribute("position").count;
    this.riverMesh.geometry.setAttribute("color", new THREE.BufferAttribute(new Float32Array(n * 3), 3));
    this.scene.add(this.riverMesh);
    this.setRiver(new Float32Array(GRID));
    this.bags.castShadow = true;
    this.scene.add(this.bags);

    // The thin asphalt and paint share one mesh. Casting its own shadow
    // produces dark bands across the lanes as the sun moves.
    this.roads.receiveShadow = true;
    this.trees.castShadow = this.trees.receiveShadow = true;
    this.scene.add(this.roads, this.trees);
    this.zones = new THREE.Mesh(
      new THREE.BufferGeometry(),
      new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.5, depthWrite: false }),
    );
    this.zones.renderOrder = 1;
    this.scene.add(this.zones);

    const lines: number[] = [];
    for (let i = 0; i <= GRID; i++) {
      const p = -HALF + i * CELL;
      lines.push(p, 0.08, -HALF, p, 0.08, HALF, -HALF, 0.08, p, HALF, 0.08, p);
    }
    const lg = new THREE.BufferGeometry();
    lg.setAttribute("position", new THREE.Float32BufferAttribute(lines, 3));
    this.grid = new THREE.LineSegments(lg, new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.35 }));
    this.grid.visible = false;
    this.scene.add(this.grid);

    this.preview = new THREE.InstancedMesh(
      new THREE.PlaneGeometry(CELL - 0.4, CELL - 0.4).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.55, depthWrite: false, depthTest: false }),
      400,
    );
    this.preview.count = 0;
    this.preview.renderOrder = 2;
    this.preview.position.y = 0.25;
    this.marks = new THREE.InstancedMesh(
      new THREE.PlaneGeometry(CELL - 1.2, CELL - 1.2).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.5, depthWrite: false }),
      600,
    );
    this.marks.count = 0;
    this.marks.renderOrder = 2;
    this.marks.position.y = 0.22;
    this.scene.add(this.preview, this.selection, this.rings, this.marks, this.policyRings);

    this.setupCars();
    this.scene.add(this.footView);
    addEventListener("resize", () => this.resize(container));
  }

  resize(container: HTMLElement) {
    this.camera.aspect = container.clientWidth / container.clientHeight;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(container.clientWidth, container.clientHeight);
  }

  /** Ground point (metres) under a screen point. */
  pickPoint(clientX: number, clientY: number) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.camera);
    const hit = new THREE.Vector3();
    return this.raycaster.ray.intersectPlane(this.groundPlane, hit) ? { x: hit.x, z: hit.z } : null;
  }

  /** Grid cell under a screen point, or null outside the map. */
  pick(clientX: number, clientY: number, buildingsIn?: BuildCity) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.camera);
    // When inspecting a tower, use its footprint instead of the ground behind it.
    if (buildingsIn) {
      const [hit] = this.raycaster.intersectObjects([...this.buildings.values()].map((b) => b.mesh), false);
      const lot = hit && buildingsIn.lots.get(hit.object.userData.lot);
      if (lot) return { x: lot.x, z: lot.z };
    }
    const hit = new THREE.Vector3();
    if (!this.raycaster.ray.intersectPlane(this.groundPlane, hit)) return null;
    const c = worldToCell(hit.x, hit.z);
    return c.x >= 0 && c.z >= 0 && c.x < GRID && c.z < GRID ? c : null;
  }

  showGrid(on: boolean) {
    this.grid.visible = on;
  }

  setPreview(cells: { x: number; z: number; ok: boolean }[], okColor = 0x7fd17f) {
    const m = new THREE.Matrix4();
    const color = new THREE.Color();
    const n = Math.min(cells.length, 400);
    for (let i = 0; i < n; i++) {
      const p = cellCentre(cells[i].x, cells[i].z);
      m.makeTranslation(p.x, 0, p.z);
      this.preview.setMatrixAt(i, m);
      this.preview.setColorAt(i, color.setHex(cells[i].ok ? okColor : 0xe46f5a));
    }
    this.preview.count = n;
    this.preview.instanceMatrix.needsUpdate = true;
    if (this.preview.instanceColor) this.preview.instanceColor.needsUpdate = true;
  }

  select(city: BuildCity, lot: Lot | null, mergeHint: { x: number; z: number } | null = null) {
    this.selection.clear();
    const frame = (x: number, z: number, size: number, color: number, y: number) => {
      const s = new ShapeBuilder();
      const a = cellCentre(x, z);
      const w = size * CELL, cx = a.x + ((size - 1) * CELL) / 2, cz = a.z + ((size - 1) * CELL) / 2;
      s.box(w, 0.3, 0.4, cx, y, cz - w / 2, color);
      s.box(w, 0.3, 0.4, cx, y, cz + w / 2, color);
      s.box(0.4, 0.3, w, cx - w / 2, y, cz, color);
      s.box(0.4, 0.3, w, cx + w / 2, y, cz, color);
      this.selection.add(new THREE.Mesh(s.build(), this.buildingMaterial));
    };
    if (lot) frame(lot.x, lot.z, lot.size, 0xffcf4a, 0.2);
    if (mergeHint) frame(mergeHint.x, mergeHint.z, 2, 0xffffff, 0.35);
    void city;
  }

  /** Bring meshes in line with the city after it changed. */
  sync(city: BuildCity) {
    if (this.currentCity !== city) {
      this.currentCity = city;
      this.roadVersion = this.lotVersion = -1;
    }
    if (city.roadVersion !== this.roadVersion) {
      this.roadVersion = city.roadVersion;
      this.rebuildRoads(city);
    }
    if (city.lotVersion !== this.lotVersion) {
      this.lotVersion = city.lotVersion;
      this.syncGrounds(city);
      this.rebuildZones(city);
      this.rebuildTrees(city);
    }
    this.syncBuildings(city);
  }

  private syncGrounds(city: BuildCity) {
    const keep = new Set<number>();
    for (const site of city.community.redevelopments) {
      const w = site.works;
      if (!w || w.phase === "moving" || this.mapMode === "neighbourhoods") continue;
      const id = site.cells[0];
      keep.add(id);
      const key = [w.phase, site.cells.join(","), JSON.stringify(w.layout)].join("/");
      const old = this.grounds.get(id);
      if (old?.key === key) continue;
      const mesh = old?.mesh ?? new THREE.Mesh(undefined, this.buildingMaterial);
      mesh.geometry.dispose();
      mesh.geometry = estateGround(site);
      mesh.castShadow = mesh.receiveShadow = true;
      if (!old) this.scene.add(mesh);
      this.grounds.set(id, { mesh, key });
    }
    for (const [id, { mesh }] of this.grounds) if (!keep.has(id)) {
      this.scene.remove(mesh);
      mesh.geometry.dispose();
      this.grounds.delete(id);
    }
  }

  /** Paint one cross-section across the whole street, independent of tile seams. */
  private drawRoadSection(s: ShapeBuilder, horizontal: boolean, along: number, profile: Taper, bridge: boolean, tapered: boolean) {
    const surface = bridge ? 0.66 : 0.06;
    const sample = (t: number) => {
      const { mid, width, lanes } = profile(t);
      return { centre: (mid + 0.5) * CELL - HALF, half: width * CELL / 2, pitch: lanePitch(width, lanes), lanes };
    };
    type Point = ReturnType<typeof sample>;
    const strip = (from: number, to: number, bounds: (p: Point) => [number, number],
      y: number, height: number, colour: number) =>
      s.strip(horizontal, along + (from - 0.5) * CELL, along + (to - 0.5) * CELL,
        bounds(sample(from)), bounds(sample(to)), y, height, colour);
    const line = (a: number, b: number, offset: (p: Point) => number, width: number, colour: number) =>
      strip(a, b, (p) => {
        const d = p.centre + offset(p);
        return [d - width / 2, d + width / 2];
      }, surface, 0.025, colour);
    const steps = tapered ? 4 : 1;
    for (let k = 0; k < steps; k++) {
      const a = k / steps, b = (k + 1) / steps;
      if (tapered) strip(a, b, (p) => [p.centre - p.half, p.centre + p.half], surface - 0.06, 0.06, bridge ? BRIDGE : ROAD);
      for (const sign of [-1, 1]) {
        if (tapered) strip(a, b, (p) => {
          const edge = p.centre + sign * (p.half - KERB_WIDTH / 2);
          return [edge - KERB_WIDTH / 2, edge + KERB_WIDTH / 2];
        }, surface, bridge ? 1 : 0.16, bridge ? 0xb8bfc4 : KERB);
        line(a, b, (p) => sign * (p.half - KERB_WIDTH - 0.13), 0.15, PAINT);
        // The double yellow line meets the single line on a two-lane street.
        line(a, b, (p) => sign * 0.18 * Math.min(1, p.lanes - 1), 0.19, MEDIAN);
      }
    }
    for (const t of [0.25, 0.75]) {
      const a = t - 0.14, b = t + 0.14;
      const usable = Math.min(sample(a).lanes, sample(b).lanes);
      for (let lane = 1; lane + 0.75 <= usable; lane++)
        for (const sign of [-1, 1])
          line(a, b, (p) => sign * lane * p.pitch, 0.2, PAINT);
    }
    if (!tapered) return;
    // Only approaching traffic sees merge arrows. Stagger them as lanes end.
    const forward = sample(0).lanes > sample(1).lanes ? 1 : -1;
    const side = horizontal ? forward : -forward;
    const at = (t: number) => sample(forward > 0 ? t : 1 - t);
    for (let lane = 1; lane < 4; lane++) {
      if (at(0).lanes < lane + 0.95 || at(1).lanes >= lane + 0.95 || at(0.5).lanes < lane + 0.55) continue;
      const mark = (t: number, inward: number, radius: number): [number, number] => {
        const p = at(t);
        const offset = Math.min(lane + 0.5, p.lanes - 0.36) * p.pitch - inward;
        const d = p.centre + side * offset;
        return [d - radius, d + radius];
      };
      const arrow = (a: number, b: number, start: [number, number], end: [number, number]) => {
        const x = along + forward * (a - 0.5) * CELL, y = along + forward * (b - 0.5) * CELL;
        s.strip(horizontal, Math.min(x, y), Math.max(x, y), forward > 0 ? start : end,
          forward > 0 ? end : start, surface, 0.03, PAINT);
      };
      arrow(0.12, 0.45, mark(0.12, -0.3, 0.22), mark(0.45, 0.05, 0.22));
      arrow(0.45, 0.62, mark(0.45, 0.05, 0.22), mark(0.62, 0.5, 0.22));
      arrow(0.62, 0.87, mark(0.62, 0.5, 0.85), mark(0.87, 1.25, 0.02));
    }
  }

  private drawApproach(s: ShapeBuilder, arm: Approach, y: number, arrows: boolean) {
    const { x, z, dx, dz, width, movements } = arm;
    const half = width * CELL / 2 - KERB_WIDTH;
    // Local coordinates: d upstream from the junction, w to the driver's right.
    const box = (d: number, w: number, length: number, breadth: number) =>
      s.box(dx ? length : breadth, 0.03, dx ? breadth : length, x + dx * d + dz * w, y, z + dz * d - dx * w, PAINT);
    const bars = Math.round((half * 2 - 0.6) / 0.95);
    const spacing = (half * 2 - 0.6) / bars;
    for (let i = 0; i < bars; i++) box(-ZEBRA_INSET, (i + 0.5 - bars / 2) * spacing, 1.44, spacing * 0.55);
    box(STOP_BAR, half / 2 + 0.05, 0.4, half - 0.45);
    if (!arrows || width === 1) return;
    // A flat triangular arrowhead, oriented along or across the incoming lane.
    const head = (cx: number, cz: number, vx: number, vz: number, length: number, radius: number) => {
      const a = vx ? cx : cz, b = a + (vx || vz) * length, mid = vx ? cz : cx;
      const base: [number, number] = [mid - radius, mid + radius], tip: [number, number] = [mid - 0.01, mid + 0.01];
      s.strip(!!vx, Math.min(a, b), Math.max(a, b), a < b ? base : tip, a < b ? tip : base, y, 0.03, PAINT);
    };
    const pitch = lanePitch(width);
    movements.forEach((moves, i) => {
      const w = (i + 0.5) * pitch;
      const straight = moves.includes(0);
      const turn = moves.find((m) => m !== 0);
      const centre = w - (turn ?? 0) * (straight ? 0.25 : 0.52);
      box(5.4, centre, 3.6, 0.38);
      if (straight) head(x + dx * 3.6 + dz * centre, z + dz * 3.6 - dx * centre, -dx, -dz, 1.65, 0.72);
      if (turn) {
        const d = straight ? 4.85 : 3.65;
        box(d, centre + turn * 0.31, 0.4, 0.98);
        const side = centre + turn * 0.76;
        head(x + dx * d + dz * side, z + dz * d - dx * side, dz * turn, -dx * turn, 1.04, 0.83);
      }
    });
  }

  private drawJunction(s: ShapeBuilder, city: BuildCity, arms: Map<number, Approach>, y: number) {
    for (const [from, arm] of arms) {
      const neighbour = city.roads.centres.get(from)!;
      const width = arm.dx ? neighbour.xWidth : neighbour.zWidth;
      const arrows = !city.roads.junctions.has(from) && !city.roads.tapers.has(from) && width === arm.width;
      this.drawApproach(s, arm, y, arrows);
      if (!arm.dx || y > 0.1) continue;
      // Round the kerbs only where two adjoining sidewalks actually meet.
      for (const other of arms.values()) {
        if (!other.dz || Math.abs(arm.z + other.dz * arm.width * CELL / 2 - other.z) > 0.01 ||
            Math.abs(other.x + arm.dx * other.width * CELL / 2 - arm.x) > 0.01) continue;
        const r = KERB_WIDTH;
        const bounds = (t: number): [number, number] => {
          const edge = other.z - other.dz * r * Math.sqrt(1 - t * t);
          return [Math.min(edge, other.z), Math.max(edge, other.z)];
        };
        for (let i = 0; i < 5; i++) {
          const a = i / 5, b = (i + 1) / 5;
          const xa = arm.x - arm.dx * a * r, xb = arm.x - arm.dx * b * r;
          s.strip(true, Math.min(xa, xb), Math.max(xa, xb), bounds(xa < xb ? a : b),
            bounds(xa < xb ? b : a), y, 0.16, KERB);
        }
      }
    }
  }

  private rebuildRoads(city: BuildCity) {
    const s = new ShapeBuilder();
    for (let z = 0; z < GRID; z++)
      for (let x = 0; x < GRID; x++) {
        const c = city.cells[cellIndex(x, z)];
        if (!c.road) continue;
        const p = cellCentre(x, z);
        const id = cellIndex(x, z);
        const taper = city.roads.tapers.get(city.roads.nodes[id]);
        if (taper) {
          const band = (c.x ?? c.z)!;
          if (id === band.first) this.drawRoadSection(s, !!c.x, c.x ? p.x : p.z, taper, c.water, true);
          continue;
        }
        const links = DIRS.map(([dx, dz]) => !!city.cell(x + dx, z + dz)?.road);
        // a gate road continues off the edge of the map
        const edge = DIRS.map(([dx, dz]) => !city.cell(x + dx, z + dz));
        const open = links.map((l, i) => l || (edge[i] && city.isGate(x, z)));
        s.box(CELL, 0.06, CELL, p.x, c.water ? 0.6 : 0, p.z, c.water ? BRIDGE : ROAD);
        const y = c.water ? 0.66 : 0.06;
        DIRS.forEach(([dx, dz], i) => {
          if (open[i]) return;
          // kerb (or bridge rail) on the sides without a road
          const ex = p.x + (dx * (CELL - KERB_WIDTH)) / 2, ez = p.z + (dz * (CELL - KERB_WIDTH)) / 2;
          if (dx) s.box(KERB_WIDTH, c.water ? 1.0 : 0.16, CELL, ex, y, ez, c.water ? 0xb8bfc4 : KERB);
          else s.box(CELL, c.water ? 1.0 : 0.16, KERB_WIDTH, ex, y, ez, c.water ? 0xb8bfc4 : KERB);
        });
        const band = c.x ?? c.z;
        const node = city.roads.nodes[id];
        const junction = city.roads.junctions.get(node);
        if (junction) {
          if (id === node) this.drawJunction(s, city, junction, y);
        } else if (band) {
          if (id === band.first && !(c.x && c.z)) {
            const { width } = band, horizontal = band.axis === "x";
            const mid = (horizontal ? z : x) + (width - 1) / 2;
            this.drawRoadSection(s, horizontal, horizontal ? p.x : p.z,
              () => ({ mid, width, lanes: lanesPerDirection(width) }), c.water, false);
          }
        } else {
          // Opposing directions on local streets are separated by a yellow line.
          DIRS.forEach(([dx, dz], i) => {
            if (!open[i]) return;
            s.box(dx ? CELL / 2 : 0.26, 0.025, dz ? CELL / 2 : 0.26,
              p.x + dx * CELL / 4, y, p.z + dz * CELL / 4, MEDIAN);
            for (const sign of [-1, 1]) {
              const edgeOffset = sign * (CELL / 2 - KERB_WIDTH - 0.13);
              if (open[dx ? (sign > 0 ? 2 : 0) : (sign > 0 ? 1 : 3)]) continue;
              s.box(dx ? CELL / 2 : 0.15, 0.025, dz ? CELL / 2 : 0.15,
                p.x + dx * CELL / 4 + (dz ? edgeOffset : 0), y, p.z + dz * CELL / 4 + (dx ? edgeOffset : 0), PAINT);
            }
          });
        }
        if (c.water) for (const [ox, oz] of [[-2.8, -2.8], [2.8, 2.8]]) s.box(0.8, 0.6, 0.8, p.x + ox, 0, p.z + oz, 0x8a9096);
      }
    // outside roads continue beyond the map edge
    for (const g of [{ x: 0, z: 20, d: -1 }, { x: GRID - 1, z: 20, d: 1 }]) {
      const p = cellCentre(g.x, g.z);
      const x = p.x + g.d * CELL * 4.5;
      s.box(CELL * 8, 0.06, CELL, x, -0.25, p.z, ROAD);
      s.box(CELL * 8, 0.025, 0.26, x, -0.19, p.z, MEDIAN);
      for (const sign of [-1, 1])
        s.box(CELL * 8, 0.025, 0.15, x, -0.19, p.z + sign * (CELL / 2 - KERB_WIDTH - 0.13), PAINT);
    }
    const geometry = s.build();
    this.roads.geometry.dispose();
    this.roads.geometry = geometry;
  }

  private rebuildZones(city: BuildCity) {
    const s = new ShapeBuilder();
    let any = false;
    const villages = this.mapMode === "neighbourhoods";
    const site = new Set(this.selectedSite);
    (this.zones.material as THREE.MeshBasicMaterial).opacity = villages ? 0.88 : 0.5;
    for (let z = 0; z < GRID; z++)
      for (let x = 0; x < GRID; x++) {
        const c = city.cells[cellIndex(x, z)];
        if (villages) {
          const area = city.neighbourhoods.byCell.get(cellIndex(x, z));
          if (!area) continue;
          const p = cellCentre(x, z);
          const selected = site.has(cellIndex(x, z));
          s.box(CELL, 0.02, CELL, p.x, 0.1, p.z, VILLAGE_COLOURS[colourIndex(area)]);
          for (const [dx, dz] of DIRS) {
            const neighbour = city.cell(x + dx, z + dz);
            if (neighbour?.zone === "residential" && (!selected || site.has(cellIndex(x + dx, z + dz)))) continue;
            const thickness = selected ? 1 : 0.4;
            const offset = (CELL - thickness) / 2;
            s.box(dx ? thickness : CELL, 0.02, dz ? thickness : CELL, p.x + dx * offset, 0.14, p.z + dz * offset, selected ? 0xffda42 : 0xffffff);
          }
          any = true;
          continue;
        }
        if (!c.zone || c.lot !== null || city.estateAt(x, z)) continue;
        const p = cellCentre(x, z);
        s.box(CELL - 0.8, 0.02, CELL - 0.8, p.x, 0.1, p.z, ZONE_COLORS[c.zone]);
        any = true;
      }
    this.zones.geometry.dispose();
    this.zones.geometry = any ? s.build() : new THREE.BufferGeometry();
  }

  private rebuildTrees(city: BuildCity) {
    const s = new ShapeBuilder();
    let any = false;
    for (let z = 0; z < GRID; z++)
      for (let x = 0; x < GRID; x++) {
        const c = city.cells[cellIndex(x, z)];
        if (!c.tree || c.road || c.zone || c.water) continue;
        const p = cellCentre(x, z);
        const h = (x * 73 + z * 151) % 7;
        s.tree(p.x - 1.5 + (h % 3), p.z - 1 + (h % 2) * 2, 0.8 + (h % 3) * 0.15, 0x7a5a3c, [0x5d9a4f, 0x6aa85a, 0x4f8a45][h % 3]);
        if (h > 3) s.tree(p.x + 2, p.z + 1.8, 0.6, 0x7a5a3c, 0x6aa85a);
        any = true;
      }
    this.trees.geometry.dispose();
    this.trees.geometry = any ? s.build() : new THREE.BufferGeometry();
  }

  focusSite(cells: number[], facing?: number) {
    const xs = cells.map((i) => i % GRID), zs = cells.map((i) => Math.floor(i / GRID));
    const x = Math.min(...xs), z = Math.min(...zs);
    const w = Math.max(...xs) - x, h = Math.max(...zs) - z;
    const centre = cellCentre(x + w / 2, z + h / 2);
    const direction = this.camera.position.clone().sub(this.controls.target).normalize();
    if (facing !== undefined) {
      const [dx, dz] = DIRS[facing];
      direction.set(dx - dz * 0.38, 0.68, dz + dx * 0.38).normalize();
    }
    const distance = Math.max(85, (Math.hypot(w, h) + 2) * CELL * 2.1);
    this.controls.target.set(centre.x, facing !== undefined ? 10 : 0, centre.z);
    this.camera.position.copy(this.controls.target).addScaledVector(direction, distance);
    this.controls.update();
  }

  setMapMode(mode: MapMode, sats: Map<number, Satisfaction>, site?: number[]) {
    if (mode !== this.mapMode || site !== this.selectedSite) this.lotVersion = -1;
    this.selectedSite = site;
    this.mapMode = mode;
    this.sats = sats;
  }

  private materialFor(city: BuildCity, lot: Lot): THREE.Material {
    if (this.mapMode === "neighbourhoods") {
      const area = city.neighbourhoods.byCell.get(cellIndex(lot.x, lot.z));
      return area ? this.villageMaterials[colourIndex(area)] : this.neutralMaterial;
    }
    if (this.mapMode === "satisfaction") {
      const score = this.sats.get(lot.id)?.score;
      if (score === undefined || lot.stage !== "built") return this.neutralMaterial;
      return this.bandMaterials[score < 35 ? 0 : score < 45 ? 1 : score < 60 ? 2 : 3];
    }
    return lot.stage === "built" && lot.occupants === 0 ? this.vacantMaterial : this.buildingMaterial;
  }

  /** Rings showing how far each facility of a kind reaches, plus one for a planned spot. */
  showCoverage(city: BuildCity, kind: FacilityKind | null, planned: { x: number; z: number } | null = null) {
    this.rings.clear();
    if (!kind || !FACILITY_TYPES[kind].radius) return;
    const t = FACILITY_TYPES[kind];
    const ring = (cx: number, cz: number, color: number) => {
      const r = t.radius * CELL;
      const mesh = new THREE.Mesh(
        new THREE.RingGeometry(r - 0.8, r, 64).rotateX(-Math.PI / 2),
        new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.8, depthWrite: false }),
      );
      const fill = new THREE.Mesh(
        new THREE.CircleGeometry(r, 64).rotateX(-Math.PI / 2),
        new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.1, depthWrite: false }),
      );
      for (const m of [mesh, fill]) {
        m.position.set(cx, 0.3, cz);
        m.renderOrder = 3;
        this.rings.add(m);
      }
    };
    for (const f of city.facilities.values()) if (f.kind === kind) {
      const c = city.facilityCentre(f);
      ring(c.x, c.z, 0xffffff);
    }
    if (planned) {
      const a = cellCentre(planned.x, planned.z);
      const off = ((t.size - 1) * CELL) / 2;
      ring(a.x + off, a.z + off, 0xffcf4a);
    }
  }

  private syncBuildings(city: BuildCity) {
    for (const [id, b] of this.facilityMeshes)
      if (!city.facilities.has(id)) {
        this.scene.remove(b.mesh);
        b.mesh.geometry.dispose();
        this.facilityMeshes.delete(id);
      }
    for (const f of city.facilities.values()) {
      const dir = city.facilityAccess(f)?.dir ?? 2;
      const extra = city.policies.classes.has(f.id) || !!f.buffer;
      const key = `${f.kind}${dir}${extra}`;
      const old = this.facilityMeshes.get(f.id);
      const material = this.mapMode !== "normal" ? this.neutralMaterial : city.unpaid ? this.vacantMaterial : this.buildingMaterial;
      if (old?.key === key) {
        old.mesh.material = material;
        continue;
      }
      const mesh = old?.mesh ?? new THREE.Mesh(undefined, material);
      if (old) mesh.geometry.dispose();
      mesh.geometry = createFacility(f.kind, f.seed, extra).geometry;
      mesh.material = material;
      mesh.castShadow = mesh.receiveShadow = true;
      const c = city.facilityCentre(f);
      mesh.position.set(c.x, 0, c.z);
      mesh.rotation.y = FACING[dir];
      if (!old) this.scene.add(mesh);
      this.facilityMeshes.set(f.id, { mesh, key });
    }
    for (const [id, b] of this.buildings)
      if (!city.lots.has(id)) {
        this.scene.remove(b.mesh);
        b.mesh.geometry.dispose();
        this.buildings.delete(id);
      }
    for (const lot of city.lots.values()) {
      const step = lot.stage === "construction" ? Math.floor(lot.progress * 4) : 9;
      const access = city.lotAccess(lot);
      const dir = lot.tower?.dir ?? access?.dir ?? 2;
      const material = this.materialFor(city, lot);
      const key = `${lot.zone}${lot.level}${lot.size}${lot.stage}${step}${dir}:${lot.tower?.number}:${lot.tower?.floors}`;
      const old = this.buildings.get(lot.id);
      if (old?.key === key) {
        old.mesh.material = material;
        continue;
      }
      const built =
        lot.stage === "built"
          ? lot.tower ? estateTower(lot.tower) : createBuilding(lot.zone, lot.level, lot.seed)
          : createConstruction([lot.size, lot.size], lot.tower ? lot.tower.floors * 2.65 : 3 + lot.level * (lot.size === 2 ? 9 : 3.2), 0.15 + lot.progress * 0.85);
      const mesh = old?.mesh ?? new THREE.Mesh(undefined, material);
      if (old) mesh.geometry.dispose();
      mesh.geometry = built.geometry;
      mesh.material = material;
      mesh.castShadow = mesh.receiveShadow = true;
      const c = city.lotCentre(lot);
      mesh.position.set(c.x, 0, c.z);
      mesh.rotation.y = FACING[dir];
      mesh.userData.lot = lot.id;
      if (!old) this.scene.add(mesh);
      this.buildings.set(lot.id, { mesh, key });
    }
  }

  // ---------- cars ----------

  private setupCars() {
    const fallback = new ShapeBuilder();
    fallback.box(1.8, 1.0, 4.0, 0, 0.3, 0, 0xe9e9e9);
    fallback.box(1.5, 0.6, 2.0, 0, 1.3, -0.2, 0x2c3a44);
    const geo = fallback.build();
    const material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6 });
    for (let k = 0; k < 3; k++) {
      const mesh = new THREE.InstancedMesh(geo, material, 400);
      mesh.count = 0;
      mesh.castShadow = true;
      mesh.frustumCulled = false;
      this.carMeshes.push(mesh);
      this.scene.add(mesh);
    }
    this.parkedMesh = new THREE.InstancedMesh(geo, material, 120);
    this.parkedMesh.count = 0;
    this.parkedMesh.castShadow = true;
    this.parkedMesh.frustumCulled = false;
    this.scene.add(this.parkedMesh);
    // the town bus (phase 4)
    const busFallback = new ShapeBuilder();
    busFallback.box(2.4, 2.6, 9, 0, 0.3, 0, 0x3f8f5a);
    const bus = new THREE.InstancedMesh(busFallback.build(), material, 60);
    bus.count = 0;
    bus.castShadow = true;
    bus.frustumCulled = false;
    this.carMeshes.push(bus);
    this.scene.add(bus);
    // signals and patrol cars
    const pole = new ShapeBuilder();
    pole.box(0.28, 4.8, 0.28, 0, 0, 0, 0x4a4f55);
    // A broad, upward-facing head keeps the two indications legible from the map.
    pole.box(3.32, 0.84, 1.8, -0.87, 4.36, 0, 0x252c34);
    this.signalPoles = new THREE.InstancedMesh(pole.build(), material, GRID * GRID * 4);
    const lamp = new THREE.SphereGeometry(0.54, 16, 10);
    this.signalLamps = new THREE.InstancedMesh(lamp, new THREE.MeshBasicMaterial({ color: 0xffffff }), GRID * GRID * 4);
    const arrow = new THREE.Shape();
    arrow.moveTo(-2.38, 0);
    arrow.lineTo(-1.55, 0.75);
    arrow.lineTo(-1.55, 0.24);
    arrow.lineTo(-0.74, 0.24);
    arrow.lineTo(-0.74, -0.24);
    arrow.lineTo(-1.55, -0.24);
    arrow.lineTo(-1.55, -0.75);
    arrow.closePath();
    const face = new THREE.ShapeGeometry(arrow).rotateX(-Math.PI / 2).translate(0, 5.24, 0);
    this.signalArrows = new THREE.InstancedMesh(face, new THREE.MeshBasicMaterial(), GRID * GRID * 4);
    this.patrolCars = new THREE.InstancedMesh(geo, material, 64);
    for (const m of [this.signalPoles, this.signalLamps, this.signalArrows, this.patrolCars]) {
      m.count = 0;
      m.frustumCulled = false;
      m.castShadow = m === this.signalPoles || m === this.patrolCars;
      this.scene.add(m);
    }
    const models = ["compact-hatchback-386417", "yellow-cab-8df4a0", "delivery-truck-a9537e", "city-bus-49fd97", "police-cruiser-a2d25e"];
    const loader = new GLTFLoader();
    models.forEach((name, k) =>
      loader.load(`./assets/polyfork/${name}.glb`, (gltf) => {
        const merged = bakeVertexColors(gltf.scene);
        if (!merged) return;
        if (k < 4) this.carMeshes[k].geometry = merged;
        if (k === 0) this.parkedMesh.geometry = merged;
        if (k === 4) this.patrolCars.geometry = merged;
      }),
    );
  }

  /** Cells to mark while a placed policy card is chosen (ok = can go here, else already done). */
  setMarks(cells: { x: number; z: number; ok: boolean }[]) {
    const m = new THREE.Matrix4(), col = new THREE.Color();
    this.marks.count = Math.min(600, cells.length);
    cells.slice(0, 600).forEach((c, i) => {
      const p = cellCentre(c.x, c.z);
      m.makeTranslation(p.x, 0, p.z);
      this.marks.setMatrixAt(i, m);
      this.marks.setColorAt(i, col.set(c.ok ? 0xffcf4a : 0x7fd17f));
    });
    this.marks.instanceMatrix.needsUpdate = true;
    if (this.marks.instanceColor) this.marks.instanceColor.needsUpdate = true;
  }

  /** Range rings for placed policies (patrols). */
  setPolicyRings(rings: { x: number; z: number; r: number }[]) {
    this.policyRings.clear();
    for (const ring of rings) {
      const r = ring.r * CELL;
      const p = cellCentre(ring.x, ring.z);
      const edge = new THREE.Mesh(new THREE.RingGeometry(r - 0.8, r, 64).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0x5aa0e6, transparent: true, opacity: 0.85, depthWrite: false }));
      const fill = new THREE.Mesh(new THREE.CircleGeometry(r, 64).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0x5aa0e6, transparent: true, opacity: 0.12, depthWrite: false }));
      for (const mesh of [edge, fill]) {
        mesh.position.set(p.x, 0.3, p.z);
        mesh.renderOrder = 3;
        this.policyRings.add(mesh);
      }
    }
  }

  /** One head per active approach, all driven by the same junction policy. */
  private showPolicies(city: BuildCity) {
    this.footView.syncSignals(city);
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), one = new THREE.Vector3(1, 1, 1), pos = new THREE.Vector3();
    let n = 0, arrows = 0;
    this.lampAxis = [];
    for (const [cell] of city.policies.signals) {
      const arms = city.roads.junctions.get(cell);
      if (!arms) continue;
      for (const { x, z, dx, dz, width, movements } of arms.values()) {
        const lateral = width * CELL / 2 - KERB_WIDTH / 2;
        q.setFromAxisAngle(up, Math.atan2(dx, dz));
        pos.set(x + dx * 2.55 + dz * lateral, city.cells[cell].water ? 0.6 : 0, z + dz * 2.55 - dx * lateral);
        const hasLeft = movements.some((lane) => lane.includes(-1));
        m.compose(pos, q, one);
        this.signalPoles.setMatrixAt(n, m);
        if (hasLeft) this.signalArrows.setMatrixAt(arrows, m);
        const lampAt = new THREE.Vector3(hasLeft ? 0 : -0.87, 5.25, 0).applyQuaternion(q).add(pos);
        m.makeTranslation(lampAt.x, lampAt.y, lampAt.z);
        this.signalLamps.setMatrixAt(n, m);
        this.lampAxis.push({ cell, axis: dx ? "x" : "z", arrow: hasLeft ? arrows++ : -1 });
        n++;
      }
    }
    this.signalPoles.count = this.signalLamps.count = n;
    this.signalArrows.count = arrows;
    this.signalArrows.instanceMatrix.needsUpdate = true;
    this.signalPoles.instanceMatrix.needsUpdate = this.signalLamps.instanceMatrix.needsUpdate = true;
    let k = 0;
    for (const cell of city.policies.patrols) {
      if (k >= 64) break;
      const x = cell % GRID, z = (cell / GRID) | 0;
      const p = cellCentre(x, z);
      // park along the road, on whichever side is not another road
      const along = city.cell(x + 1, z)?.road || city.cell(x - 1, z)?.road ? 0 : 1;
      const [dx, dz] = along === 0 ? [0, 1] : [1, 0];
      q.setFromAxisAngle(up, along === 0 ? Math.PI / 2 : 0);
      m.compose(pos.set(p.x + dx * 2.9, 0.06, p.z + dz * 2.9), q, one);
      this.patrolCars.setMatrixAt(k++, m);
    }
    this.patrolCars.count = k;
    this.patrolCars.instanceMatrix.needsUpdate = true;
  }

  /** Lamp colours follow each signal's light. */
  private updateSignals(traffic: Traffic) {
    const col = new THREE.Color();
    this.lampAxis.forEach((l, i) => {
      const light = traffic.signalLight(l.cell, l.axis, l.arrow >= 0);
      this.signalLamps.setColorAt(i, col.set(light === "green" ? 0x3dea72 : light === "amber" ? 0xffc23d : 0xfa453c));
      if (l.arrow >= 0) this.signalArrows.setColorAt(l.arrow, col.set(light === "left" ? 0x34ff80 : 0x40504c));
    });
    if (this.signalLamps.instanceColor) this.signalLamps.instanceColor.needsUpdate = true;
    if (this.signalArrows.instanceColor) this.signalArrows.instanceColor.needsUpdate = true;
  }

  /** River colour from clean blue to murky green-brown, row by row. */
  setRiver(dirt: Float32Array) {
    const clean = new THREE.Color("#7fb7d9"), murky = new THREE.Color("#7a7a45"), c = new THREE.Color();
    const colors = this.riverMesh.geometry.getAttribute("color") as THREE.BufferAttribute;
    for (let i = 0; i < colors.count; i++) {
      const row = Math.min(GRID - 1, Math.floor(i / 2));
      c.copy(clean).lerp(murky, Math.min(1, dirt[row] * 1.1));
      colors.setXYZ(i, c.r, c.g, c.b);
    }
    colors.needsUpdate = true;
  }

  /** Rubbish bags at the kerb, river colour and cars parked in the street. */
  showServices(city: BuildCity) {
    this.setRiver(city.services.river);
    this.showPolicies(city);
    const s = new ShapeBuilder();
    let any = false;
    const bagColors = [0x2c3a2c, 0x3a3f44, 0x2f4f6f, 0x4a4a2a];
    for (const lot of city.lots.values()) {
      const n = Math.min(9, Math.floor((lot.garbage ?? 0) / 2));
      if (!n) continue;
      const a = city.lotAccess(lot);
      const [fx, fz] = DIRS[a?.dir ?? 2];
      const c = city.lotCentre(lot);
      const edge = (lot.size * CELL) / 2 - 1.2;
      for (let k = 0; k < n; k++) {
        const side = (k % 3) * 0.75 - 0.75 + 2.2, row = Math.floor(k / 3) * 0.7;
        const x = c.x + fx * (edge - row) + -fz * side, z = c.z + fz * (edge - row) + fx * side;
        s.box(0.7, 0.6 + (k % 2) * 0.15, 0.7, x, 0.08, z, bagColors[(k + lot.id) % bagColors.length]);
      }
      any = true;
    }
    this.bags.geometry.dispose();
    this.bags.geometry = any ? s.build() : new THREE.BufferGeometry();
    // parked cars line the kerb on the shop side of the road
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), one = new THREE.Vector3(1, 1, 1), pos = new THREE.Vector3();
    let count = 0;
    for (const [i, n] of city.services.parked) {
      const x = i % GRID, z = (i / GRID) | 0;
      let side = DIRS.findIndex(([dx, dz]) => city.cell(x + dx, z + dz)?.zone === "commercial");
      if (side < 0) side = 2;
      const [dx, dz] = DIRS[side];
      const p = cellCentre(x, z);
      for (let k = 0; k < Math.min(3, n) && count < 120; k++) {
        const along = (k - 1) * 2.7;
        q.setFromAxisAngle(up, Math.atan2(-dz, dx));
        m.compose(pos.set(p.x + dx * 2.9 + -dz * along, 0.06, p.z + dz * 2.9 + dx * along), q, one);
        this.parkedMesh.setMatrixAt(count++, m);
      }
    }
    this.parkedMesh.count = count;
    this.parkedMesh.instanceMatrix.needsUpdate = true;
  }

  updateCars(traffic: Traffic) {
    this.footView.update(traffic.pedestrians, this.camera);
    const counts = [0, 0, 0, 0];
    this.updateSignals(traffic);
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const up = new THREE.Vector3(0, 1, 0);
    const pos = new THREE.Vector3();
    const one = new THREE.Vector3(1, 1, 1);
    for (const c of traffic.cars) {
      const mesh = this.carMeshes[c.kind];
      const i = counts[c.kind]++;
      if (i >= (c.kind === 3 ? 60 : 400)) continue;
      const onBridge = c.x > cellCentre(RIVER.x0, 0).x - CELL / 2 && c.x < cellCentre(RIVER.x1, 0).x + CELL / 2;
      q.setFromAxisAngle(up, c.heading);
      m.compose(pos.set(c.x, onBridge ? 0.66 : 0.06, c.z), q, one);
      mesh.setMatrixAt(i, m);
    }
    this.carMeshes.forEach((mesh, k) => {
      mesh.count = Math.min(k === 3 ? 60 : 400, counts[k]);
      mesh.instanceMatrix.needsUpdate = true;
    });
  }

  /** Sun, sky and light follow the hour of day. */
  setDaylight(hourOfDay: number) {
    const t = ((hourOfDay - 6) / 14) * Math.PI; // 6:00 sunrise .. 20:00 sunset
    const day = Math.max(0, Math.sin(t));
    const night = 1 - Math.min(1, day * 5);
    this.sun.intensity = 0.4 + 2.0 * Math.min(1, day * 2.5);
    this.hemi.intensity = 0.7 + 0.9 * Math.min(1, day * 3);
    this.sun.position.set(-Math.cos(t) * 260, 80 + 220 * day, 140);
    this.sun.target.position.set(0, 0, 0);
    const sky = new THREE.Color("#cfe3c4").lerp(new THREE.Color("#2c3a55"), night * 0.85);
    (this.scene.background as THREE.Color).copy(sky);
  }

  render() {
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  }
}

/** Merge a loaded model into one geometry with its material colours baked into vertex colours. */
function bakeVertexColors(root: THREE.Object3D) {
  root.updateMatrixWorld(true);
  const parts: THREE.BufferGeometry[] = [];
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    let g = mesh.geometry.clone().applyMatrix4(mesh.matrixWorld);
    if (g.index) g = g.toNonIndexed();
    const count = g.getAttribute("position").count;
    const material = (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material) as THREE.MeshStandardMaterial;
    const tint = material.color ?? new THREE.Color(1, 1, 1);
    const colors = new Float32Array(count * 3);
    const existing = g.getAttribute("color");
    for (let i = 0; i < count; i++) {
      const r = existing ? existing.getX(i) : 1, gg = existing ? existing.getY(i) : 1, b = existing ? existing.getZ(i) : 1;
      colors[i * 3] = r * tint.r;
      colors[i * 3 + 1] = gg * tint.g;
      colors[i * 3 + 2] = b * tint.b;
    }
    const clean = new THREE.BufferGeometry();
    clean.setAttribute("position", g.getAttribute("position"));
    if (!g.getAttribute("normal")) g.computeVertexNormals();
    clean.setAttribute("normal", g.getAttribute("normal"));
    clean.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    parts.push(clean);
  });
  if (!parts.length) return null;
  const merged = mergeGeometries(parts, false);
  if (!merged) return null;
  merged.computeBoundingBox();
  const box = merged.boundingBox!;
  merged.translate(-(box.min.x + box.max.x) / 2, -box.min.y, -(box.min.z + box.max.z) / 2);
  return merged;
}
