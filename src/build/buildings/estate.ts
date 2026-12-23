import { CELL, DIRS, GRID, cellCentre } from "../city";
import { squareAt, type Tower } from "../estate";
import type { Redevelopment } from "../redevelopment";
import { ShapeBuilder, type GeneratedBuilding } from "./shapes";

const ivory = 0xfaf5e9, stone = 0xc5c9c1, sea = 0x38787a, ink = 0x294656, copper = 0xc97944;
const bark = 0x785339;
const leaves = [0x489358, 0x6ead50, 0x9dbf53, 0x4b976e];
const floorH = 2.65;

// Raised building numbers on the end walls, legible from both approaches.
function numberPlate(s: ShapeBuilder, t: Tower, y: number, side: number) {
  const digits = ["abcdef", "bc", "abged", "abgcd", "fgbc", "afgcd", "afgecd", "abc", "abcdefg", "abcdfg"];
  const bars = [[0, 1], [0.5, 0.5], [0.5, -0.5], [0, -1], [-0.5, -0.5], [-0.5, 0.5], [0, 0]];
  s.box(0.16, 3.5, 5.6, side * 6.11, y, -2.15, ivory);
  const label = String(t.number);
  for (let k = 0; k < label.length; k++) {
    const z = -2.15 + side * (1 - k) * 1.45;
    for (const bar of digits[Number(label[k])]) {
      const [u, v] = bars[bar.charCodeAt(0) - 97];
      const h = u ? 1.04 : 0.21;
      s.box(0.06, h, u ? 0.21 : 1.1, side * 6.21, y + 1.75 + v - h / 2, z - side * u * 0.97, ink);
    }
  }
}

/** Twin balcony bays, a glazed stair core and a raised service penthouse.
 * Local +Z faces the shared drive, leaving the front of the lot open. */
export function estateTower(t: Tower): GeneratedBuilding {
  const s = new ShapeBuilder();
  const accent = t.number % 2 ? sea : 0x526c88;
  const top = 0.16 + t.floors * floorH;
  s.box(12.1, top - 0.16, 6.65, 0, 0.16, -2.15, ivory);
  s.box(12.3, 2.65, 6.85, 0, 0.16, -2.15, ink);
  s.box(2, top, 0.72, 0, 0.16, 1.36, accent);
  s.box(2, top, 1.2, 0, 0.16, -5.7, stone);
  for (const side of [-1, 1]) {
    s.box(0.26, top, 0.85, side * 6.08, 0.16, 0.6, accent);
    s.box(0.26, top, 0.4, side * 6.08, 0.16, -5.12, copper);
    numberPlate(s, t, top - 7.2, side);
    for (const x of [1.3, 5.7]) s.box(0.45, 2.8, 1.1, side * x, 0.16, 1.67, stone);
    s.box(3.55, 1.5, 0.12, side * 3.5, 0.8, 1.33, 0x88b9c2);
  }
  for (let f = 1; f < t.floors; f++) {
    const y = f * floorH + 0.16;
    s.box(1.25, 1.7, 0.1, 0, y + 0.44, 1.76, 0x99c9d4);
    s.box(1.25, 1.3, 0.12, 0, y + 0.8, -6.32, ink);
    for (const side of [-1, 1]) {
      const x = side * 3.53;
      const glass = [0x6496a8, 0x558398, 0x77a7b4, 0x598aa2][(f + t.number + side) % 4];
      s.box(4.72, 2.18, 0.16, x, y + 0.24, 1.24, glass);
      for (const dx of [-0.8, 0.8]) s.box(0.1, 2.14, 0.12, x + dx, y + 0.22, 1.39, ivory);
      s.box(4.98, 0.22, 1.06, x, y, 1.68, ivory);
      s.box(4.92, 0.61, 0.09, x, y + 0.22, 2.14, f % 4 === 0 ? stone : 0xb1ccd0);
      s.box(4.98, 0.09, 0.12, x, y + 0.84, 2.14, ink);
      s.windowRow("back", 4.9, 3, 5.5, y + 0.65, 1.18, 1.36, glass, x);
      if (f < t.floors - 3) s.box(0.1, 1.28, 0.87, side * 6.09, y + 0.7, -3.55, glass);
    }
  }
  s.box(2.2, 2.4, 0.28, 0, 0.16, 1.83, 0x91bfcd);
  s.box(0.12, 2.4, 0.09, 0, 0.16, 1.99, ivory);
  s.box(3.8, 0.34, 2.12, 0, 2.55, 2.11, copper);
  s.box(2.3, 0.05, 2.8, 0, 0.17, 2.96, 0xe6d7ba);
  s.box(12.8, 0.5, 8.05, 0, top, -1.71, ivory);
  s.box(12.22, 0.12, 7.44, 0, top + 0.51, -1.71, 0x93a69f);
  s.box(3.65, 2.25, 3.22, 0, top + 0.6, -2.9, ivory);
  s.box(3.95, 0.34, 3.52, 0, top + 2.85, -2.9, accent);
  for (const side of [-1, 1]) {
    s.cylinder(0.74, 0.8, side * 3.75, top + 0.6, -3.75, stone);
    for (let i = 0; i < 3; i++) s.tiltedBox(1.12, 0.14, 2.45, 0.24, side * (1.8 + i * 1.24), top + 1.06, -0.36, 0x33566b);
  }
  return { geometry: s.build(), height: top + 3.19, cells: [2, 2] };
}

function playground(s: ShapeBuilder, x: number, z: number) {
  s.box(6.2, 0.06, 5.6, x, 0.17, z, 0xe7ad69);
  s.cylinder(2.22, 0.07, x - 0.65, 0.19, z - 0.24, 0x65bac0, 16);
  for (const a of [-1.4, 0.1]) for (const b of [-1.55, -0.25])
    s.box(0.14, 2.92, 0.14, x + a, 0.24, z + b, 0xfaf0d8);
  s.box(1.82, 0.23, 1.67, x - 0.65, 1.54, z - 0.9, 0xef9848);
  s.gable(2.35, 0.85, 2.04, x - 0.65, 3.05, z - 0.9, 0xe85840);
  s.tiltedBox(1.1, 0.16, 2.96, 0.48, x - 0.65, 0.99, z + 1.07, 0xffcf35);
  for (const a of [-1.25, -0.05]) s.tiltedBox(0.12, 0.28, 2.96, 0.48, x + a, 1.1, z + 1.07, 0xe77a33);
  for (let k = 0; k < 4; k++) s.box(0.36, 0.14, 0.87, x - 1.68 - k * 0.29, 1.36 - k * 0.32, z - 0.9, 0x326b85);
  for (const a of [-1.35, 1.35]) s.box(0.14, 2.45, 0.14, x + 2, 0.2, z + a, sea);
  s.box(0.2, 0.18, 2.96, x + 2, 2.59, z, copper);
  for (const a of [-0.45, 0.45]) s.box(0.05, 1.8, 0.05, x + 2, 0.83, z + a, ink);
  s.box(0.54, 0.12, 1.02, x + 2, 0.76, z, 0xe75239);
}

/** One shared mesh for the whole site, clipped to the actual cells. */
export function estateGround(site: Redevelopment) {
  const s = new ShapeBuilder();
  const { layout, phase } = site.works!;
  const cells = new Set(site.cells);
  const towers = new Set(layout.towers.flatMap((t) => squareAt(t.i)));
  const lanes = new Map(layout.lanes.map((l) => [l.i, l]));
  const building = phase !== "complete";
  for (const i of cells) {
    const col = i % GRID, row = Math.floor(i / GRID);
    const { x, z } = cellCentre(col, row);
    const lane = lanes.get(i);
    if (building) {
      if (phase === "demolition" || !towers.has(i)) {
        s.box(CELL, 0.12, CELL, x, 0, z, 0xbba384);
        for (let k = 0; k < 5; k++) s.box(1.3, 0.45 + ((i + k) % 4) * 0.38, 1.67,
          x + ((i + k * 3) % 6) - 2.5, 0.12, z + k - 2, k % 2 ? stone : 0x938a7a);
      }
      for (const [dx, dz] of DIRS) {
        if ((col + dx >= 0 && col + dx < GRID && cells.has(i + dx + dz * GRID)) || lane?.gate) continue;
        for (const [y, h, tint] of [[0.12, 1.8, ivory], [1.94, 0.3, sea]])
          s.box(dx ? 0.16 : CELL, h, dz ? 0.16 : CELL, x + dx * 3.92, y, z + dz * 3.92, tint);
      }
      continue;
    }
    s.box(CELL, 0.16, CELL, x, 0, z, 0x9ec76e);
    if (lane) {
      const [dx, dz] = DIRS[lane.dir];
      const part = (u: number, v: number, w: number, d: number, y: number, h: number, color: number) =>
        s.box(dx ? d : w, h, dx ? w : d, x + dz * u + dx * v, y, z - dx * u + dz * v, color);
      part(0, 1.45, CELL, 2.65, 0.16, 0.05, 0x858984);
      part(0, -0.51, CELL, 1.26, 0.16, 0.045, 0xe6d7ba);
      if (lane.gate) {
        for (let stripe = -2; stripe <= 2; stripe++) part(0, 1.45 + stripe * 0.48, 1.55, 0.27, 0.22, 0.015, ivory);
        part(0, 3.35, 3.78, 1.3, 0.16, 0.055, 0x858984);
        for (const side of [-1, 1]) part(side * 2.4, 2.82, 0.66, 1.5, 0.18, 3.58, ink);
        part(0, 2.82, 6.2, 1.56, 3.72, 0.42, ivory);
        part(0, 2.82, 6.45, 1.68, 4.14, 0.18, copper);
      } else {
        part(0, 3.4, 6.9, 0.72, 0.16, 0.55, 0x478345);
        s.tree(x + dz * 2.3 + dx * 3.4, z - dx * 2.3 + dz * 3.4, 1.12, bark, leaves[i % 4]);
      }
      if (!towers.has(i)) part(0, -2.55, 1.28, 2.9, 0.16, 0.05, 0xe6d7ba);
    }
    if (towers.has(i)) continue;
    if (!lane) for (const [dx, dz] of DIRS) {
      const near = lanes.get(i + dx + dz * GRID);
      if (!near || towers.has(near.i) || DIRS[near.dir][0] !== dx || DIRS[near.dir][1] !== dz) continue;
      s.box(dx ? 4 : 1.28, 0.04, dz ? 4 : 1.28, x + 2 * dx, 0.17, z + 2 * dz, 0xe6d7ba);
    }
    if (layout.playground === i && !lane) playground(s, x, z);
    else if (!lane) {
      s.box(CELL, 0.04, 1.45, x, 0.16, z, 0xe6d7ba);
      for (const side of [-1, 1]) {
        s.tree(x + side * 1.8, z + side * 2.13, 1.39, bark, leaves[(i + side + 4) % 4]);
        s.box(2.6, 0.48, 0.58, x - side * 1.82, 0.18, z + side * 1.34, copper);
      }
    }
  }
  return s.build();
}
