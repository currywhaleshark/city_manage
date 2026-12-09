import { CELL, ShapeBuilder, lotRandom, type GeneratedBuilding } from "./shapes";
import type { FacilityKind } from "../facilities";

const GLASS = 0x7fa4b6;
const GLASS_DARK = 0x5f7f90;
const GRASS = 0x9cc27a;
const PAVING = 0xd6cfc0;
const CONCRETE = 0xc9c4b8;
const WHITE = 0xf2f0ea;
const LEAVES = [0x5d9a4f, 0x6aa85a, 0x4f8a45];
const TRUNK = 0x7a5a3c;

/**
 * Building for a public facility; the street side faces +Z like zone buildings.
 * `extra` adds the classroom wing a school gets from the "more classrooms" policy, the tree
 * screen around a recycling centre or the covers on a sewage works agreed at a meeting.
 */
export function createFacility(kind: FacilityKind, seed: number, extra = false): GeneratedBuilding {
  const rng = lotRandom(seed * 7 + kind.length);
  const s = new ShapeBuilder();
  let cells: [number, number] = [1, 1];
  let height = 6;
  if (kind === "school") {
    cells = [2, 2];
    const L = CELL * 2, base = 0.1;
    s.box(L, base, L, 0, 0, 0, 0xc9a77a); // dirt playground
    // running track and a grass field
    s.box(9.6, 0.04, 6.4, -2.4, base, 3.4, 0xc0603f);
    s.box(8, 0.05, 4.8, -2.4, base, 3.4, GRASS);
    // main building: three storeys, cream with a blue band, along the back
    const w = 14, d = 4.6, z = -5.2, floors = 3, fh = 3.2;
    s.box(w, floors * fh, d, 0, base, z, 0xf2e6c9);
    s.box(w + 0.1, 0.6, d + 0.1, 0, base + floors * fh - 0.9, z, 0x3f6e9a);
    for (let f = 0; f < floors; f++) s.windowRow("front", w, 7, z + d / 2 + 0.02, base + f * fh + 1.0, 1.4, 1.4, GLASS);
    s.box(w + 0.4, 0.3, d + 0.4, 0, base + floors * fh, z, 0xa86a52);
    // clock tower over the entrance
    s.box(2.4, floors * fh + 2.4, 2.2, 0, base, z + d / 2 + 0.4, 0xf2e6c9);
    s.cylinder(0.7, 0.12, 0, base + floors * fh + 1.0, z + d / 2 + 1.52, WHITE, 12);
    s.box(1.6, 2.2, 0.12, 0, base, z + d / 2 + 1.52, GLASS_DARK);
    // gym wing and flagpole, trees by the fence
    s.box(4, 5, 5, 5.6, base, 2.6, 0xd9dde0);
    s.gable(4.4, 1.2, 5.4, 5.6, base + 5, 2.6, 0x3f6e9a);
    s.box(0.12, 7, 0.12, -7.2, base, 6.8, 0xdddddd);
    s.box(1.4, 0.9, 0.04, -6.5, base + 6, 6.8, WHITE);
    for (const x of [-7.2, 7.2]) s.tree(x, -1.4, 0.7, TRUNK, rng.pick(LEAVES));
    if (extra) {
      // new classroom wing on part of the field: the playground gets smaller
      s.box(5.2, 2 * fh, 4.2, -4.6, base, 2.6, 0xf7efd9);
      s.box(5.3, 0.5, 4.3, -4.6, base + 2 * fh - 0.7, 2.6, 0x3f6e9a);
      for (let f = 0; f < 2; f++) s.windowRow("front", 5.2, 3, 4.72, base + f * fh + 1.0, 1.1, 1.3, GLASS, -4.6);
      s.box(5.6, 0.25, 4.6, -4.6, base + 2 * fh, 2.6, 0xa86a52);
    }
    height = base + floors * fh + 2.4;
  } else if (kind === "park") {
    const base = 0.08;
    s.box(CELL - 0.1, base, CELL - 0.1, 0, 0, 0, GRASS);
    s.box(1.4, 0.03, CELL - 0.4, 0, base, 0, 0xe2d6b8); // path
    s.box(CELL - 0.4, 0.03, 1.4, 0, base, 0.6, 0xe2d6b8);
    for (const [x, z] of [[-2.6, -2.6], [2.6, -2.4], [-2.8, 2.8]]) s.tree(x, z, 0.8 + rng.next() * 0.3, TRUNK, rng.pick(LEAVES));
    // playground: slide and swings
    s.box(0.6, 1.6, 0.6, 2.4, base, 2.4, 0xd94141);
    s.tiltedBox(0.6, 0.12, 2.4, 0.6, 2.4, base + 0.9, 3.4, 0xf2b21b);
    s.box(1.8, 0.12, 0.12, 2.6, base + 1.7, 1.2, 0x6b6f73);
    for (const x of [1.8, 3.4]) s.box(0.1, 1.7, 0.1, x, base, 1.2, 0x6b6f73);
    s.box(1.4, 0.4, 0.5, -2.6, base, 0.6, 0x8a6a4a); // bench
    height = 3;
  } else if (kind === "library") {
    const base = 0.1;
    s.box(CELL - 0.1, base, CELL - 0.1, 0, 0, 0, PAVING);
    s.box(6.6, 6.4, 5.4, 0, base, -0.9, WHITE);
    s.box(6.4, 2.8, 0.1, 0, base + 0.3, 1.82, GLASS); // tall glass front
    s.box(6.4, 2.6, 0.1, 0, base + 3.4, 1.82, GLASS);
    s.box(7.2, 0.4, 6, 0, base + 6.4, -0.9, 0x6a9a3c); // green roof edge
    // stack of "books" sign
    for (let i = 0; i < 4; i++) s.box(0.5, 1.6, 0.25, -2.4 + i * 0.55, base + 6.8, 1.6, [0xd94141, 0x2f7fbf, 0xf2b21b, 0x3e9b5a][i]);
    s.box(1.4, 2.2, 0.12, 2.2, base, 1.9, GLASS_DARK);
    s.tree(-3, 3, 0.55, TRUNK, rng.pick(LEAVES));
    height = 8.5;
  } else if (kind === "community") {
    const base = 0.1;
    s.box(CELL - 0.1, base, CELL - 0.1, 0, 0, 0, PAVING);
    const floors = 3, fh = 3;
    s.box(6.8, floors * fh, 5.6, 0, base, -0.8, 0xe9e0cf);
    for (let f = 0; f < floors; f++) s.windowRow("front", 6.8, 3, 2.02, base + f * fh + 1.0, 1.4, 1.3, GLASS);
    s.box(7.2, 0.5, 6, 0, base + floors * fh, -0.8, 0x8a5a44);
    s.box(4.8, 0.8, 0.15, 0, base + floors * fh - 0.9, 2.1, 0x2f5f8f); // name board
    for (let i = 0; i < 4; i++) s.box(0.7, 0.4, 0.05, -1.6 + i * 1.05, base + floors * fh - 0.7, 2.2, WHITE);
    s.box(2.6, 0.2, 1.6, 0, base + 2.6, 2.6, 0x8a5a44); // canopy
    s.box(1.4, 2.2, 0.12, 0, base, 2.04, GLASS_DARK);
    // flagpoles
    for (const x of [-3.2, -2.4]) {
      s.box(0.1, 6, 0.1, x, base, 3.4, 0xdddddd);
      s.box(0.9, 0.6, 0.04, x + 0.45, base + 5.2, 3.4, x < -3 ? WHITE : 0x3f6e9a);
    }
    height = base + floors * fh + 0.5;
  } else if (kind === "recycling") {
    cells = [2, 2];
    const L = CELL * 2, base = 0.12;
    s.box(L, base, L, 0, 0, 0, 0xa9a59c);
    s.box(12, 6, 8, -1, base, -3.2, 0xd2d6d9);
    s.gable(12.4, 1.4, 8.4, -1, base + 6, -3.2, 0x3e9b5a);
    s.box(12.05, 1, 8.05, -1, base + 4.6, -3.2, 0x3e9b5a);
    for (const x of [-4.4, -0.4, 3.6]) s.box(2.8, 3.2, 0.1, x, base, 0.85, 0x737b81);
    // coloured sorting bins and containers in the yard
    const bins = [0x2f7fbf, 0xf2b21b, 0x3e9b5a, 0xd94141, 0x8a8f94];
    bins.forEach((c, i) => s.box(1.6, 1.4, 2.4, -6 + i * 2.2, base, 4.2, c));
    s.box(2.6, 2.6, 5.2, 5.8, base, 4.4, 0x3e9b5a); // garbage truck body
    s.box(2.6, 2.2, 1.6, 5.8, base, 7.6, WHITE);
    s.box(1.6, 0.8, 0.05, -1, base + 7.2, 0.95, WHITE);
    if (extra) for (let i = 0; i < 7; i++) for (const side of [-1, 1]) s.tree(side * 7.4, -7 + i * 2.3, 0.6, TRUNK, LEAVES[(i + (side > 0 ? 1 : 0)) % 3]);
    height = 8;
  } else if (kind === "parking") {
    // shared car park: asphalt, white bays, a few cars and a P sign
    const base = 0.06;
    s.box(CELL - 0.1, base, CELL - 0.1, 0, 0, 0, 0x5b6066);
    for (let i = 0; i < 4; i++) {
      const x = -2.7 + i * 1.8;
      s.box(0.12, 0.02, 3, x - 0.9, base, -2, WHITE);
      s.box(0.12, 0.02, 3, x - 0.9, base, 2, WHITE);
    }
    s.box(0.12, 0.02, 3, 4.5, base, -2, WHITE);
    s.box(0.12, 0.02, 3, 4.5, base, 2, WHITE);
    const cars = [0xd94141, 0x2f7fbf, 0xe9e9e9, 0x3a3f44, 0xf2b21b];
    for (let i = 0; i < 5; i++) {
      if (rng.next() < 0.3) continue;
      const x = -2.7 + (i % 4) * 1.8, z = i < 4 ? -2 : 2;
      s.box(1.5, 0.9, 2.8, x, base + 0.2, z, cars[i]);
      s.box(1.3, 0.55, 1.4, x, base + 1.1, z - 0.2, 0x2c3a44);
    }
    s.box(0.15, 3, 0.15, 3.4, base, 3.4, 0x6b6f73);
    s.box(1.4, 1.4, 0.12, 3.4, base + 2.6, 3.4, 0x2f6fbf);
    s.box(0.5, 0.9, 0.04, 3.3, base + 2.85, 3.47, WHITE);
    height = 4;
  } else {
    // sewage works: round settling tanks and a control building
    cells = [2, 2];
    const L = CELL * 2, base = 0.12;
    s.box(L, base, L, 0, 0, 0, 0xb8b4ab);
    for (const [x, z] of [[-3.6, -3.6], [3.6, -3.6], [3.6, 3.2]]) {
      s.cylinder(3.0, 1.4, x, base, z, CONCRETE, 16);
      s.cylinder(2.7, 1.45, x, base, z, 0x6fa8c4, 16);
      s.box(5.6, 0.2, 0.4, x, base + 1.6, z, 0x8a9096); // bridge over tank
      if (extra) s.cylinder(3.1, 0.3, x, base + 1.9, z, 0x7f9a6a, 16); // green cover
    }
    s.box(4.8, 4.4, 4, -3.6, base, 3.6, 0xe8e6e0);
    s.windowRow("front", 4.8, 3, 5.62, base + 1.8, 0.9, 1.0, GLASS, -3.6);
    s.box(5.2, 0.4, 4.4, -3.6, base + 4.4, 3.6, 0x2f7fbf);
    // pipes
    s.box(0.4, 0.4, 7.6, 0, base + 0.6, 0, 0x8a9096);
    height = 5;
  }
  return { geometry: s.build(), cells, height };
}
