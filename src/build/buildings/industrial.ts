import { CELL, ShapeBuilder, lotRandom, type GeneratedBuilding, type LotRandom } from "./shapes";

/** Industrial density. Bigger works make more goods, but also more noise and pollution. */
export type IndustrialLevel = 1 | 2 | 3;

export const INDUSTRIAL_LEVELS: Record<
  IndustrialLevel,
  { name: string; cells: [number, number]; workers: [number, number] }
> = {
  1: { name: "작은 작업장", cells: [1, 1], workers: [3, 6] },
  2: { name: "공장", cells: [1, 1], workers: [10, 20] },
  3: { name: "큰 공장·물류창고", cells: [2, 2], workers: [40, 70] },
};

const CONCRETE = 0xb8b3a8;
const YARD = 0xa9a59c;
const SHUTTER = 0x8d959b;
const GLASS = 0x7fa4b6;
const WOOD = 0xa07a50;
const SMOKE = 0xd9dcdf;
const STRIPE = 0xf2b21b;

export function createIndustrial(level: IndustrialLevel, seed: number): GeneratedBuilding {
  const rng = lotRandom(seed * 15485863 + level * 17);
  const s = new ShapeBuilder();
  const height = level === 1 ? workshop(s, rng) : level === 2 ? factory(s, rng) : warehouse(s, rng);
  return { geometry: s.build(), cells: INDUSTRIAL_LEVELS[level].cells, height };
}

/** Corrugated wall: vertical ribs over a plain box. */
function ribbedWall(s: ShapeBuilder, w: number, h: number, d: number, x: number, y: number, z: number, wall: number, rib: number) {
  s.box(w, h, d, x, y, z, wall);
  for (let rx = -w / 2 + 0.6; rx < w / 2 - 0.3; rx += 0.9) {
    s.box(0.12, h, 0.06, x + rx, y, z + d / 2 + 0.02, rib);
    s.box(0.12, h, 0.06, x + rx, y, z - d / 2 - 0.02, rib);
  }
}

/** Roll-up shutter door with horizontal slats. */
function shutter(s: ShapeBuilder, w: number, h: number, x: number, y: number, z: number) {
  s.box(w, h, 0.1, x, y, z, SHUTTER);
  for (let sy = 0.3; sy < h; sy += 0.35) s.box(w, 0.04, 0.12, x, y + sy, z + 0.01, 0x737b81);
  s.box(w + 0.3, 0.35, 0.4, x, y + h, z + 0.1, 0x6b7378);
}

/** Puffs of smoke over a chimney, so noise and pollution are visible on the map. */
function smoke(s: ShapeBuilder, x: number, y: number, z: number, size: number) {
  for (let i = 0; i < 3; i++) {
    const r = size * (0.5 + i * 0.25);
    s.box(r, r, r, x + i * 0.5 * size, y + i * size * 0.9, z - i * 0.3 * size, SMOKE);
  }
}

function pallets(s: ShapeBuilder, rng: LotRandom, x: number, z: number, n: number) {
  for (let i = 0; i < n; i++) {
    const px = x + (i % 2) * 1.3, pz = z + Math.floor(i / 2) * 1.3;
    s.box(1.1, 0.15, 1.1, px, 0.1, pz, WOOD);
    if (rng.chance(0.7)) s.box(0.9, 0.7, 0.9, px, 0.25, pz, rng.pick([0xc9a46b, 0x7a9bb8, 0xb86b4a]));
  }
}

/** 1. Small workshop: corrugated shed with a shutter door and a yard. */
function workshop(s: ShapeBuilder, rng: LotRandom) {
  const wall = rng.pick([0xc9c3b5, 0xb7bfc4, 0xd2c7a8, 0x9fb3a6]);
  const roof = rng.pick([0x5f7f99, 0x4f6f5f, 0x8a5a44, 0x6b7378]);
  const w = 6.4, d = 5.0, h = 4.0, z = -1.3, base = 0.1;
  s.box(CELL - 0.1, base, CELL - 0.1, 0, 0, 0, YARD);
  ribbedWall(s, w, h, d, 0, base, z, wall, 0xa9a397);
  s.gable(w + 0.6, 1.0, d + 0.6, 0, base + h, z, roof);
  const front = z + d / 2;
  shutter(s, 3.0, 3.0, -1.2, base, front + 0.05);
  s.box(0.9, 2.0, 0.12, 2.0, base, front + 0.05, 0x5a6670);
  s.box(1.4, 0.9, 0.12, 2.0, base + 2.4, front + 0.05, GLASS);
  pallets(s, rng, 1.2, 2.0, rng.int(2, 4));
  // mesh fence at the back and sides
  for (const x of [-CELL / 2 + 0.2, CELL / 2 - 0.2]) s.box(0.06, 1.6, CELL - 0.4, x, base, 0, 0x8a9096);
  s.box(CELL - 0.4, 1.6, 0.06, 0, base, -CELL / 2 + 0.2, 0x8a9096);
  if (rng.chance(0.5)) s.box(1.7, 1.6, 3.4, -2.6, base, 2.4, rng.pick([0xe9e9e9, 0x2f7fbf])); // small truck body
  return base + h + 1.0;
}

/** 2. Factory with a sawtooth roof, a chimney and a loading door. */
function factory(s: ShapeBuilder, rng: LotRandom) {
  const wall = rng.pick([0xc9c3b5, 0xb7bfc4, 0xa5503b, 0xd2c7a8]);
  const roof = rng.pick([0x6b7378, 0x5f7f99, 0x7d8a8f]);
  const w = 7.4, d = 6.6, h = 4.6, z = -0.6, base = 0.1;
  s.box(CELL, base, CELL, 0, 0, 0, YARD);
  ribbedWall(s, w, h, d, 0, base, z, wall, 0xa9a397);
  // sawtooth roof: three teeth, glazed vertical faces
  const teeth = 3, tooth = d / teeth;
  for (let i = 0; i < teeth; i++) {
    const tz = z - d / 2 + tooth * (i + 0.5);
    s.shed(w, 1.6, tooth, 0, base + h, tz, roof);
    s.box(w - 0.4, 1.2, 0.06, 0, base + h + 0.2, tz - tooth / 2 - 0.02, GLASS);
  }
  const front = z + d / 2;
  shutter(s, 3.6, 3.6, -1.4, base, front + 0.05);
  s.box(w, 0.25, 0.08, 0, base + 3.9, front + 0.06, STRIPE);
  // chimney with red and white bands, and smoke
  const cx = w / 2 - 1.0, cz = z - d / 2 + 1.0, ch = h + 5.5;
  s.cylinder(0.45, ch, cx, base, cz, 0xe8e6e0, 8);
  for (let y = ch - 3; y < ch; y += 1.4) s.cylinder(0.47, 0.7, cx, base + y, cz, 0xd94141, 8);
  smoke(s, cx + 0.4, base + ch + 0.8, cz, 1.2);
  // storage tank
  s.cylinder(1.0, 3.2, -w / 2 + 0.6, base, z - d / 2 - 0.1 + 1.0, 0xd9dde0, 10);
  pallets(s, rng, 1.4, 3.3, 2);
  return base + ch + 3;
}

/** 3. Big works / logistics warehouse on a merged 2×2 lot, with docks and trucks. */
function warehouse(s: ShapeBuilder, rng: LotRandom) {
  const wall = rng.pick([0xd2d6d9, 0xc9c3b5, 0xb7c4cf]);
  const accent = rng.pick([0x2f7fbf, 0x3e9b5a, 0xe26d2a, 0x7a4fb0]);
  const L = CELL * 2, base = 0.12;
  s.box(L, base, L, 0, 0, 0, 0x9b978e);
  const w = 14.6, d = 9.0, h = 7.5, z = -3.4;
  ribbedWall(s, w, h, d, 0, base, z, wall, 0xbfc3c6);
  s.gable(w + 0.4, 1.2, d + 0.4, 0, base + h, z, 0x8d959b);
  s.box(w + 0.05, 1.0, d + 0.05, 0, base + h - 1.6, z, accent); // company colour band
  const front = z + d / 2;
  // loading docks with shutters
  s.box(w - 2, 1.1, 1.4, 0, base, front + 0.7, CONCRETE);
  for (const x of [-4.6, -1.6, 1.4, 4.4]) shutter(s, 2.2, 2.8, x, base + 1.1, front + 0.05);
  // two-storey office annex at the front left
  const ox = -w / 2 + 2.1;
  s.box(4.2, 5.6, 3.2, ox, base, front + 1.6, 0xe8e6e0);
  s.windowRow("front", 4.2, 3, front + 3.22, base + 1.0, 0.9, 1.1, GLASS, ox);
  s.windowRow("front", 4.2, 3, front + 3.22, base + 3.6, 0.9, 1.1, GLASS, ox);
  // trucks backed up to the docks
  for (const x of [-1.6, 1.4])
    if (rng.chance(0.75)) {
      s.box(2.2, 2.4, 3.6, x, base + 0.5, front + 3.0, 0xf0f0f0);
      s.box(2.2, 1.9, 1.6, x, base + 0.5, front + 5.6, accent);
      for (const wz of [front + 1.8, front + 4.2, front + 5.6]) s.box(2.4, 0.8, 0.8, x, base, wz, 0x2c2f33);
    }
  // silo in the front right corner
  s.cylinder(1.3, 9, 6.2, base, 5.6, 0xe8e6e0, 12);
  s.cylinder(1.35, 0.6, 6.2, base + 9, 5.6, accent, 12);
  // chimney and smoke
  s.cylinder(0.5, h + 7, 2, base, z - 1, 0xe8e6e0, 8);
  s.cylinder(0.52, 0.8, 2, base + h + 5.5, z - 1, 0xd94141, 8);
  smoke(s, 2.4, base + h + 8, z - 1, 1.5);
  // yellow lane marking in the yard
  s.box(0.2, 0.02, CELL - front - 0.4, -3.2, base, (front + CELL) / 2, STRIPE);
  return base + h + 9;
}
