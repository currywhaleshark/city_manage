import * as THREE from "three";
import { CELL, GRID, cellCentre, type BuildCity } from "./city";
import { ShapeBuilder } from "./buildings/shapes";
import { MAX_WALKERS, type FootTraffic } from "./pedestrians";
import { zebraEnds } from "./roads";

const COATS = [0xe84f40, 0x428bea, 0xffba24, 0x3cc390, 0xa88be1, 0xfc7e40, 0x35b8df];

/** Upright pictograms stay readable when the player rotates the city. */
function pictogram(walk: boolean, lit = true) {
  const canvas = document.createElement("canvas");
  canvas.width = 96;
  canvas.height = 116;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#15232e";
  ctx.beginPath();
  ctx.roundRect(1, 1, 94, 114, 17);
  ctx.fill();
  const colour = walk ? (lit ? "#53ff9a" : "#28734f") : "#ff574d";
  ctx.fillStyle = ctx.strokeStyle = colour;
  ctx.beginPath();
  ctx.arc(walk ? 56 : 48, 22, 11, 0, 2 * Math.PI);
  ctx.fill();
  ctx.lineWidth = 10;
  ctx.lineJoin = ctx.lineCap = "round";
  const stroke = (...points: number[]) => {
    ctx.beginPath();
    ctx.moveTo(points[0], points[1]);
    for (let i = 2; i < points.length; i += 2) ctx.lineTo(points[i], points[i + 1]);
    ctx.stroke();
  };
  if (walk) {
    stroke(18, 58, 31, 45, 51, 40, 63, 55, 78, 58);
    stroke(22, 98, 38, 82, 44, 66, 61, 78, 70, 99);
    ctx.lineWidth = 15;
    stroke(50, 41, 43, 66);
  } else {
    stroke(28, 64, 28, 43, 48, 39, 68, 43, 68, 64);
    stroke(38, 98, 38, 66, 58, 66, 58, 98);
    ctx.lineWidth = 21;
    stroke(48, 43, 48, 68);
  }
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  return new THREE.MeshBasicMaterial({ map, alphaTest: 0.4 });
}

export class FootView extends THREE.Group {
  private readonly bodies: THREE.InstancedMesh;
  private readonly heads: THREE.InstancedMesh;
  private readonly arms: THREE.InstancedMesh;
  private readonly legs: THREE.InstancedMesh;
  private readonly poles: THREE.InstancedMesh;
  private readonly signs: THREE.InstancedMesh[];
  private corners: { x: number; z: number; cell: number }[] = [];
  private dummy = new THREE.Object3D();
  private colour = new THREE.Color();

  constructor() {
    super();
    const add = (geo: THREE.BufferGeometry, mat: THREE.Material, count: number, shadow = false) => {
      const mesh = new THREE.InstancedMesh(geo, mat, count);
      mesh.count = 0;
      mesh.castShadow = shadow;
      mesh.frustumCulled = false;
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      this.add(mesh);
      return mesh;
    };
    const cloth = new THREE.MeshLambertMaterial();
    const detailed = new THREE.MeshLambertMaterial({ vertexColors: true });
    const head = new ShapeBuilder();
    head.box(0.47, 0.45, 0.44, 0, 0, 0, 0xf1bc8d);
    head.box(0.51, 0.2, 0.49, 0, 0.33, -0.02, 0x433834);
    head.box(0.49, 0.24, 0.15, 0, 0.13, -0.19, 0x433834);
    const leg = new ShapeBuilder();
    leg.box(0.2, 0.68, 0.24, 0, -0.68, 0, 0x384965);
    leg.box(0.23, 0.14, 0.36, 0, -0.8, 0.04, 0x252c39);
    this.bodies = add(new THREE.BoxGeometry(0.57, 0.7, 0.4), cloth, MAX_WALKERS, true);
    this.heads = add(head.build(), detailed, MAX_WALKERS, true);
    this.legs = add(leg.build(), detailed, MAX_WALKERS * 2, true);
    this.arms = add(new THREE.BoxGeometry(0.17, 0.58, 0.2).translate(0, -0.23, 0), cloth, MAX_WALKERS * 2, true);
    const capacity = (GRID + 1) ** 2;
    this.poles = add(new THREE.BoxGeometry(0.14, 2.55, 0.14), new THREE.MeshLambertMaterial({ color: 0x344252 }), capacity);
    const face = new THREE.PlaneGeometry(1.36, 1.64);
    this.signs = [pictogram(false), pictogram(true), pictogram(true, false)].map((mat) => add(face, mat, capacity));
  }

  syncSignals(city: BuildCity) {
    const corners = new Map<string, { x: number; z: number; cell: number }>();
    for (const cell of city.policies.signals.keys()) {
      const arms = city.roads.junctions.get(cell), centre = city.roads.centres.get(cell);
      if (!arms || !centre || city.cells[cell].water) continue;
      const mid = cellCentre(centre.x, centre.z);
      for (const arm of arms.values()) for (const end of zebraEnds(arm)) {
        const x = Math.round(end.x / CELL) * CELL, z = Math.round(end.z / CELL) * CELL;
        corners.set(x + "," + z, { x: x - Math.sign(x - mid.x) * 0.12, z: z - Math.sign(z - mid.z) * 0.12, cell });
      }
    }
    this.corners = [...corners.values()];
    this.corners.forEach(({ x, z }, i) => this.poles.setMatrixAt(i, new THREE.Matrix4().makeTranslation(x, 1.38, z)));
    this.poles.count = this.corners.length;
    this.poles.instanceMatrix.needsUpdate = true;
  }

  update(traffic: FootTraffic, camera: THREE.Camera) {
    const o = this.dummy;
    const counts = [0, 0, 0];
    o.quaternion.copy(camera.quaternion);
    for (const { x, z, cell } of this.corners) {
      const light = traffic.light(cell);
      const k = light === "red" ? 0 : light === "green" || traffic.flash ? 1 : 2;
      o.position.set(x, 2.9, z);
      o.updateMatrix();
      this.signs[k].setMatrixAt(counts[k]++, o.matrix);
    }
    this.signs.forEach((mesh, i) => {
      mesh.count = counts[i];
      mesh.instanceMatrix.needsUpdate = true;
    });

    traffic.walkers.forEach((p, i) => {
      const stride = p.moving ? Math.sin(p.distance * 5.1) * 0.51 : 0;
      const y = (p.crossing === undefined ? 0.22 : 0.09) + Math.abs(stride) * 0.08;
      const place = (mesh: THREE.InstancedMesh, index: number, side: number, h: number, swing = 0) => {
        o.position.set(p.x + Math.cos(p.heading) * side, y + h, p.z - Math.sin(p.heading) * side);
        o.rotation.set(swing, p.heading, 0, "YXZ");
        o.updateMatrix();
        mesh.setMatrixAt(index, o.matrix);
      };
      this.colour.setHex(COATS[p.id % COATS.length]);
      place(this.bodies, i, 0, 1.12);
      this.bodies.setColorAt(i, this.colour);
      place(this.heads, i, 0, 1.48);
      for (const side of [-1, 1]) {
        const index = i * 2 + (side > 0 ? 1 : 0);
        place(this.legs, index, side * 0.15, 0.8, side * stride);
        place(this.arms, index, side * 0.35, 1.35, -side * stride * 0.85);
        this.arms.setColorAt(index, this.colour);
      }
    });
    for (const mesh of [this.heads, this.bodies, this.legs, this.arms]) {
      mesh.count = traffic.walkers.length * (mesh === this.legs || mesh === this.arms ? 2 : 1);
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }
  }
}
