import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { createBuilding, createBuildingMaterial, createConstruction, createFacility, type Zone } from "./buildings";
import { FACILITY_TYPES, type FacilityKind } from "./facilities";
import type { Satisfaction } from "./growth";
import { ShapeBuilder } from "./buildings/shapes";
import { BuildCity, CELL, DIRS, GRID, RIVER, cellCentre, cellIndex, worldToCell, type Lot } from "./city";
import type { Traffic } from "./traffic";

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
  private buildings = new Map<number, { mesh: THREE.Mesh; key: string }>();
  private facilityMeshes = new Map<number, { mesh: THREE.Mesh; key: string }>();
  private vacantMaterial = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, color: 0x8c8c8c });
  /** Satisfaction map: buildings drawn in one colour per band. */
  private bandMaterials = [0xd9533f, 0xec9a3c, 0xf2d24a, 0x6fbf73].map((c) => new THREE.MeshLambertMaterial({ color: c }));
  private neutralMaterial = new THREE.MeshLambertMaterial({ color: 0xe8e6e0 });
  private mapMode: "normal" | "satisfaction" = "normal";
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
  private signalLamps!: THREE.InstancedMesh;
  private lampAxis: { cell: number; axis: "x" | "z" }[] = [];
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

    for (const m of [this.roads, this.trees]) {
      m.castShadow = m.receiveShadow = true;
      this.scene.add(m);
    }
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
      new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.55, depthWrite: false }),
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
  pick(clientX: number, clientY: number) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.camera);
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
    if (city.roadVersion !== this.roadVersion) {
      this.roadVersion = city.roadVersion;
      this.rebuildRoads(city);
    }
    if (city.lotVersion !== this.lotVersion) {
      this.lotVersion = city.lotVersion;
      this.rebuildZones(city);
      this.rebuildTrees(city);
    }
    this.syncBuildings(city);
  }

  private rebuildRoads(city: BuildCity) {
    const s = new ShapeBuilder();
    for (let z = 0; z < GRID; z++)
      for (let x = 0; x < GRID; x++) {
        const c = city.cells[cellIndex(x, z)];
        if (!c.road) continue;
        const p = cellCentre(x, z);
        const links = DIRS.map(([dx, dz]) => !!city.cell(x + dx, z + dz)?.road);
        // a gate road continues off the edge of the map
        const edge = DIRS.map(([dx, dz]) => !city.cell(x + dx, z + dz));
        const open = links.map((l, i) => l || (edge[i] && city.isGate(x, z)));
        s.box(CELL, 0.06, CELL, p.x, c.water ? 0.6 : 0, p.z, c.water ? BRIDGE : ROAD);
        const y = c.water ? 0.66 : 0.06;
        DIRS.forEach(([dx, dz], i) => {
          if (open[i]) return;
          // kerb (or bridge rail) on the sides without a road
          const ex = p.x + (dx * (CELL - 1.2)) / 2, ez = p.z + (dz * (CELL - 1.2)) / 2;
          if (dx) s.box(1.2, c.water ? 1.0 : 0.16, CELL, ex, y, ez, c.water ? 0xb8bfc4 : KERB);
          else s.box(CELL, c.water ? 1.0 : 0.16, 1.2, ex, y, ez, c.water ? 0xb8bfc4 : KERB);
        });
        const count = open.filter(Boolean).length;
        if (count >= 3) {
          // crossing: zebra stripes on each connected side
          DIRS.forEach(([dx, dz], i) => {
            if (!open[i]) return;
            for (let k = -2; k <= 2; k++) {
              const along = k * 1.1, out = 3.1;
              if (dx) s.box(1.0, 0.02, 0.6, p.x + dx * out, y, p.z + along, PAINT);
              else s.box(0.6, 0.02, 1.0, p.x + along, y, p.z + dz * out, PAINT);
            }
          });
        } else {
          // centre dashes toward each connected side
          DIRS.forEach(([dx, dz], i) => {
            if (!open[i]) return;
            for (const d of [1.0, 2.9]) {
              if (dx) s.box(1.1, 0.02, 0.22, p.x + dx * d, y, p.z, PAINT);
              else s.box(0.22, 0.02, 1.1, p.x, y, p.z + dz * d, PAINT);
            }
          });
        }
        if (c.water) for (const [ox, oz] of [[-2.8, -2.8], [2.8, 2.8]]) s.box(0.8, 0.6, 0.8, p.x + ox, 0, p.z + oz, 0x8a9096);
      }
    // outside roads continue beyond the map edge
    for (const g of [{ x: 0, z: 20, d: -1 }, { x: GRID - 1, z: 20, d: 1 }]) {
      const p = cellCentre(g.x, g.z);
      s.box(CELL * 8, 0.06, CELL, p.x + g.d * CELL * 4.5, -0.25, p.z, ROAD);
    }
    const geometry = s.build();
    this.roads.geometry.dispose();
    this.roads.geometry = geometry;
  }

  private rebuildZones(city: BuildCity) {
    const s = new ShapeBuilder();
    let any = false;
    for (let z = 0; z < GRID; z++)
      for (let x = 0; x < GRID; x++) {
        const c = city.cells[cellIndex(x, z)];
        if (!c.zone || c.lot !== null) continue;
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

  /** Switch between the normal view and the satisfaction map. */
  setMapMode(mode: "normal" | "satisfaction", sats: Map<number, Satisfaction>) {
    this.mapMode = mode;
    this.sats = sats;
  }

  private materialFor(lot: Lot): THREE.Material {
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
      const material = this.mapMode === "satisfaction" ? this.neutralMaterial : city.unpaid ? this.vacantMaterial : this.buildingMaterial;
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
      const dir = access?.dir ?? 2;
      const material = this.materialFor(lot);
      const key = `${lot.zone}${lot.level}${lot.size}${lot.stage}${step}${dir}`;
      const old = this.buildings.get(lot.id);
      if (old?.key === key) {
        old.mesh.material = material;
        continue;
      }
      const built =
        lot.stage === "built"
          ? createBuilding(lot.zone, lot.level, lot.seed)
          : createConstruction([lot.size, lot.size], 3 + lot.level * (lot.size === 2 ? 9 : 3.2), 0.15 + lot.progress * 0.85);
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
    pole.box(0.25, 4.2, 0.25, 0, 0, 0, 0x4a4f55);
    pole.box(0.6, 1.4, 0.5, 0, 3.2, 0.3, 0x2f3336);
    this.signalPoles = new THREE.InstancedMesh(pole.build(), material, 256);
    const lamp = new THREE.SphereGeometry(0.32, 10, 8);
    this.signalLamps = new THREE.InstancedMesh(lamp, new THREE.MeshBasicMaterial({ color: 0xffffff }), 256);
    this.patrolCars = new THREE.InstancedMesh(geo, material, 64);
    for (const m of [this.signalPoles, this.signalLamps, this.patrolCars]) {
      m.count = 0;
      m.frustumCulled = false;
      m.castShadow = m !== this.signalLamps;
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

  /** Signal poles at two corners of each signalled junction, and patrol cars at the kerb. */
  private showPolicies(city: BuildCity) {
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), one = new THREE.Vector3(1, 1, 1), pos = new THREE.Vector3();
    let n = 0;
    this.lampAxis = [];
    const corner = CELL / 2 - 0.5;
    for (const [cell] of city.policies.signals) {
      const c = cellCentre(cell % GRID, (cell / GRID) | 0);
      // the north-east pole faces east–west traffic, the south-west pole north–south traffic
      for (const [sx, sz, axis] of [[1, -1, "x"], [-1, 1, "z"]] as const) {
        if (n >= 256) break;
        q.setFromAxisAngle(up, axis === "x" ? Math.PI / 2 : 0);
        m.compose(pos.set(c.x + sx * corner, 0, c.z + sz * corner), q, one);
        this.signalPoles.setMatrixAt(n, m);
        const lampAt = new THREE.Vector3(0, 3.9, 0.62).applyQuaternion(q).add(pos);
        m.makeTranslation(lampAt.x, lampAt.y, lampAt.z);
        this.signalLamps.setMatrixAt(n, m);
        this.lampAxis.push({ cell, axis });
        n++;
      }
    }
    this.signalPoles.count = this.signalLamps.count = n;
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
      const green = traffic.signalGreen(l.cell);
      this.signalLamps.setColorAt(i, col.set(green === l.axis ? 0x3ddc5a : green === null ? 0xffc23d : 0xe8483a));
    });
    if (this.signalLamps.instanceColor) this.signalLamps.instanceColor.needsUpdate = true;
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
