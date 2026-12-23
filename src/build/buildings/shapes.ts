import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";

/** One grid cell of the build mode, in metres. */
export const CELL = 8;

export interface GeneratedBuilding {
  geometry: THREE.BufferGeometry;
  /** Lot size in cells along x and z. */
  cells: [number, number];
  height: number;
}

/** Small seeded random source, so one lot always grows the same building. */
export function lotRandom(seed: number) {
  let s = seed >>> 0 || 1;
  const next = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    pick<T>(items: readonly T[]): T {
      return items[Math.floor(next() * items.length)];
    },
    int(min: number, max: number) {
      return min + Math.floor(next() * (max - min + 1));
    },
    chance(p: number) {
      return next() < p;
    },
  };
}
export type LotRandom = ReturnType<typeof lotRandom>;

const color = new THREE.Color();

/**
 * Collects coloured, flat-shaded pieces and merges them into one geometry,
 * so a whole building is one draw call with one vertex-coloured material.
 * Coordinates: metres, y up, the lot centre at the origin, the street side at +Z.
 */
export class ShapeBuilder {
  private parts: THREE.BufferGeometry[] = [];

  private add(geometry: THREE.BufferGeometry, hex: number) {
    const g = geometry.index ? geometry.toNonIndexed() : geometry;
    if (g !== geometry) geometry.dispose();
    g.deleteAttribute("uv");
    g.computeVertexNormals();
    const count = g.getAttribute("position").count;
    const colors = new Float32Array(count * 3);
    color.setHex(hex);
    for (let i = 0; i < count; i++) color.toArray(colors, i * 3);
    g.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    this.parts.push(g);
  }

  /** Box resting on `y` (its bottom), centred on x/z. */
  box(w: number, h: number, d: number, x: number, y: number, z: number, hex: number) {
    this.add(new THREE.BoxGeometry(w, h, d).translate(x, y + h / 2, z), hex);
  }

  /** A strip with different lateral bounds at the two ends (road, kerb or paint). */
  strip(horizontal: boolean, from: number, to: number, a: [number, number], b: [number, number], y: number, height: number, hex: number) {
    const g = new THREE.BoxGeometry(1, height, 1);
    const p = g.getAttribute("position");
    for (let i = 0; i < p.count; i++) {
      const end = (horizontal ? p.getX(i) : p.getZ(i)) > 0;
      const side = (horizontal ? p.getZ(i) : p.getX(i)) > 0 ? 1 : 0;
      const along = end ? to : from, across = (end ? b : a)[side];
      p.setXYZ(i, horizontal ? along : across, y + height / 2 + p.getY(i), horizontal ? across : along);
    }
    this.add(g, hex);
  }

  /** Box tilted about its own X axis (awnings, ramps), then placed with its centre at x/y/z. */
  tiltedBox(w: number, h: number, d: number, tilt: number, x: number, y: number, z: number, hex: number) {
    this.add(new THREE.BoxGeometry(w, h, d).rotateX(tilt).translate(x, y, z), hex);
  }

  /** Mono-pitch roof: tall vertical side at the back (−Z), sloping down to the front. */
  shed(w: number, h: number, d: number, x: number, y: number, z: number, hex: number) {
    const a = [-w / 2, 0, -d / 2], b = [w / 2, 0, -d / 2], c = [w / 2, 0, d / 2], e = [-w / 2, 0, d / 2];
    const f = [-w / 2, h, -d / 2], g = [w / 2, h, -d / 2];
    const tris = [e, c, g, e, g, f, b, a, f, b, f, g, a, e, f, c, b, g];
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(tris.flat(), 3));
    this.add(geometry.translate(x, y, z), hex);
  }

  /** Gable roof with the ridge along X, eaves on the front (+Z) and back. */
  gable(w: number, h: number, d: number, x: number, y: number, z: number, hex: number) {
    const a = [-w / 2, 0, -d / 2], b = [w / 2, 0, -d / 2], c = [w / 2, 0, d / 2], e = [-w / 2, 0, d / 2];
    const f = [-w / 2, h, 0], g = [w / 2, h, 0];
    const tris = [e, c, g, e, g, f, b, a, f, b, f, g, a, e, f, c, b, g];
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(tris.flat(), 3));
    this.add(geometry.translate(x, y, z), hex);
  }

  cylinder(r: number, h: number, x: number, y: number, z: number, hex: number, sides = 10) {
    this.add(new THREE.CylinderGeometry(r, r, h, sides).translate(x, y + h / 2, z), hex);
  }

  /** Low-poly round tree crown on a trunk. */
  tree(x: number, z: number, size: number, trunk: number, leaves: number) {
    this.box(0.25 * size, 1.4 * size, 0.25 * size, x, 0, z, trunk);
    this.add(new THREE.IcosahedronGeometry(1.1 * size, 0).translate(x, 2.2 * size, z), leaves);
  }

  /** Row of windows across a facade facing +Z (side = "front") or ±X. */
  windowRow(
    face: "front" | "back" | "left" | "right",
    span: number,
    count: number,
    wallOffset: number,
    y: number,
    w: number,
    h: number,
    hex: number,
    centre = 0,
  ) {
    const step = span / count;
    for (let i = 0; i < count; i++) {
      const t = centre - span / 2 + step * (i + 0.5);
      const depth = 0.12;
      if (face === "front") this.box(w, h, depth, t, y, wallOffset, hex);
      else if (face === "back") this.box(w, h, depth, t, y, -wallOffset, hex);
      else if (face === "right") this.box(depth, h, w, wallOffset, y, t, hex);
      else this.box(depth, h, w, -wallOffset, y, t, hex);
    }
  }

  build() {
    const merged = mergeGeometries(this.parts, false)!;
    this.parts.forEach((p) => p.dispose());
    this.parts = [];
    merged.computeBoundingBox();
    merged.computeBoundingSphere();
    return merged;
  }
}

/** One shared material for every generated building. */
export function createBuildingMaterial() {
  return new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, metalness: 0 });
}
