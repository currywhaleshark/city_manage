import { CELL, ShapeBuilder, lotRandom, type GeneratedBuilding, type LotRandom } from "./shapes";

export { CELL, type GeneratedBuilding };

/** Residential density, raised by rebuilding when residents stay satisfied. */
export type ResidentialLevel = 1 | 2 | 3 | 4;

export const RESIDENTIAL_LEVELS: Record<
  ResidentialLevel,
  { name: string; cells: [number, number]; households: [number, number] }
> = {
  1: { name: "단독주택", cells: [1, 1], households: [1, 1] },
  2: { name: "다가구주택", cells: [1, 1], households: [3, 5] },
  3: { name: "필로티 빌라", cells: [1, 1], households: [8, 10] },
  4: { name: "아파트", cells: [2, 2], households: [40, 60] },
};

const GLASS = 0x7fa4b6;
const GLASS_DARK = 0x5f7f90;
const WOOD = 0x7b5236;
const CONCRETE = 0xc9c4b8;
const GRASS = 0x9cc27a;
const LEAVES = [0x5d9a4f, 0x6aa85a, 0x4f8a45];
const TRUNK = 0x7a5a3c;
const ROOF_GREEN = 0x5f9a6a; // green waterproof rooftop, common in Korean towns
const RAIL = 0xe8e6e0;

/** Generate the building for a residential lot. Same level + seed → same building. */
export function createResidential(level: ResidentialLevel, seed: number): GeneratedBuilding {
  const rng = lotRandom(seed * 7919 + level);
  const s = new ShapeBuilder();
  const height =
    level === 1 ? house(s, rng) : level === 2 ? multiFamily(s, rng) : level === 3 ? piloti(s, rng) : apartment(s, rng);
  return { geometry: s.build(), cells: RESIDENTIAL_LEVELS[level].cells, height };
}

/** 1. Detached house with a tiled gable roof and a small yard. */
function house(s: ShapeBuilder, rng: LotRandom) {
  const wall = rng.pick([0xf1e6cf, 0xf4f1ea, 0xf0d9cc, 0xf2e2a8, 0xe6eef0]);
  const roof = rng.pick([0xc8553d, 0x3f6e9a, 0x4e7d52, 0x8a5a44, 0xb5652f]);
  const w = 5.6 + rng.next() * 0.8, d = 4.6 + rng.next() * 0.6, h = 3;
  const z = -0.9;
  s.box(CELL - 0.2, 0.08, CELL - 0.2, 0, 0, 0, GRASS);
  s.box(w, h, d, 0, 0.08, z, wall);
  s.gable(w + 0.8, 1.9, d + 0.9, 0, h + 0.08, z, roof);
  // L-shaped wing on some houses
  if (rng.chance(0.45)) {
    const side = rng.chance(0.5) ? 1 : -1;
    s.box(2.4, 2.6, 2.2, side * (w / 2 - 1.2), 0.08, z + d / 2 + 1.0, wall);
    s.box(2.8, 0.25, 2.6, side * (w / 2 - 1.2), 2.68, z + d / 2 + 1.0, roof);
  }
  const front = z + d / 2;
  const slots = [-w / 3, 0, w / 3];
  const doorX = rng.pick(slots);
  s.box(1, 2, 0.12, doorX, 0.08, front + 0.02, WOOD);
  for (const x of slots) if (x !== doorX) s.box(1.0, 0.9, 0.12, x, 1.1, front + 0.02, GLASS);
  s.windowRow("left", d, 1, w / 2 + 0.02, 1.1, 1.0, 0.9, GLASS, z);
  s.windowRow("right", d, 1, w / 2 + 0.02, 1.1, 1.0, 0.9, GLASS, z);
  if (rng.chance(0.5)) s.box(0.6, 1.4, 0.6, w / 2 - 1, h + 0.9, z - 0.8, 0x8c7b6b); // chimney
  // fence or hedge along the lot, with a gate gap at the front
  const hedge = rng.chance(0.5);
  const fence = hedge ? 0x5d8f4a : 0xe9e2d0;
  const fh = hedge ? 0.8 : 0.9, ft = hedge ? 0.5 : 0.12;
  const half = CELL / 2 - 0.3;
  s.box(half - 1.0, fh, ft, -(half + 1.0) / 2, 0.08, half, fence);
  s.box(half - 1.0, fh, ft, (half + 1.0) / 2, 0.08, half, fence);
  s.box(ft, fh, CELL - 0.6, -half, 0.08, 0, fence);
  s.box(ft, fh, CELL - 0.6, half, 0.08, 0, fence);
  s.box(CELL - 0.6, fh, ft, 0, 0.08, -half, fence);
  s.box(1.4, 0.04, half - front, doorX, 0.08, (front + half) / 2, 0xd9cfb8); // path
  if (rng.chance(0.7)) s.tree(rng.chance(0.5) ? -2.8 : 2.8, 2.6, 0.7, TRUNK, rng.pick(LEAVES));
  return h + 2;
}

/** 2. Two or three storey multi-family house with a green flat roof. */
function multiFamily(s: ShapeBuilder, rng: LotRandom) {
  const wall = rng.pick([0xa5503b, 0xb8693f, 0xd9c4a0, 0xc9b79c, 0x9b5a45]);
  const floors = rng.int(2, 3), fh = 2.9;
  const w = 6.8, d = 6.0, z = -0.6, base = 0.1;
  const h = floors * fh;
  s.box(CELL - 0.2, base, CELL - 0.2, 0, 0, 0, CONCRETE);
  s.box(w, h, d, 0, base, z, wall);
  // parapet and green roof
  const top = base + h;
  s.box(w - 0.4, 0.05, d - 0.4, 0, top, z, ROOF_GREEN);
  s.box(w, 0.5, 0.2, 0, top, z + d / 2 - 0.1, wall);
  s.box(w, 0.5, 0.2, 0, top, z - d / 2 + 0.1, wall);
  s.box(0.2, 0.5, d, w / 2 - 0.1, top, z, wall);
  s.box(0.2, 0.5, d, -w / 2 + 0.1, top, z, wall);
  // rooftop water tank
  s.cylinder(0.55, 1.1, -w / 2 + 1.2, top, z - d / 2 + 1.2, rng.pick([0x4f86c6, 0xf0f0f0]));
  const front = z + d / 2;
  for (let f = 0; f < floors; f++) {
    const y = base + f * fh + 1.0;
    s.windowRow("front", w, 3, front + 0.02, y, 1.2, 1.1, GLASS);
    s.windowRow("left", d, 2, w / 2 + 0.02, y, 1.0, 1.1, GLASS, z);
    s.windowRow("right", d, 2, w / 2 + 0.02, y, 1.0, 1.1, GLASS, z);
  }
  // second floor balcony with railing
  s.box(2.6, 0.18, 1.0, 1.6, base + fh, front + 0.5, CONCRETE);
  s.box(2.6, 0.9, 0.08, 1.6, base + fh + 0.18, front + 0.98, RAIL);
  // entrance and outdoor stair on one side
  s.box(1.0, 2.0, 0.12, -1.8, base, front + 0.02, WOOD);
  s.box(1.2, 0.15, 1.2, -1.8, base + 2.2, front + 0.6, CONCRETE); // canopy
  const side = rng.chance(0.5) ? 1 : -1;
  for (let i = 0; i < 6; i++) s.box(0.9, 0.2, 0.5, side * (w / 2 + 0.5), base + i * 0.48, z + d / 2 - 0.6 - i * 0.5, CONCRETE);
  if (rng.chance(0.6)) s.tree(-side * 3, 3, 0.55, TRUNK, rng.pick(LEAVES));
  return top + 1.1;
}

/** 3. Villa on pilotis: open parking at street level, four floors above. */
function piloti(s: ShapeBuilder, rng: LotRandom) {
  const wall = rng.pick([0xd8cbb5, 0xb9a99a, 0xe8e4dc, 0x9c4f3c, 0xcfc2ae]);
  const band = rng.pick([0x8f8172, 0x6e6259, 0xa89a88]);
  const floors = rng.int(3, 4), fh = 2.8, groundH = 2.6;
  const w = 7.4, d = 7.0, z = -0.3, base = 0.1;
  s.box(CELL - 0.1, base, CELL - 0.1, 0, 0, 0, 0xa9a59c);
  // parking bay lines
  for (const x of [-2.4, 0, 2.4]) s.box(0.1, 0.02, 4.5, x, base, z + 1.0, 0xf2f2f2);
  // pillars and the enclosed stair/entrance block at the back
  for (const x of [-w / 2 + 0.3, 0, w / 2 - 0.3]) s.box(0.5, groundH, 0.5, x, base, z + d / 2 - 0.3, CONCRETE);
  s.box(2.6, groundH, 2.2, -w / 2 + 1.3, base, z - d / 2 + 1.1, wall);
  s.box(1.2, 2.0, 0.12, -w / 2 + 1.3, base, z - d / 2 + 2.25, GLASS_DARK);
  s.box(w, groundH, 0.3, 0, base, z - d / 2 + 0.15, wall); // back wall
  const slab = base + groundH;
  s.box(w + 0.2, 0.3, d + 0.2, 0, slab, z, band);
  const top = slab + 0.3 + floors * fh;
  s.box(w, floors * fh, d, 0, slab + 0.3, z, wall);
  const front = z + d / 2;
  for (let f = 0; f < floors; f++) {
    const y = slab + 0.3 + f * fh;
    if (f > 0) s.box(w + 0.08, 0.18, d + 0.08, 0, y - 0.09, z, band); // floor band
    s.windowRow("front", w, 2, front + 0.02, y + 0.8, 2.2, 1.3, GLASS);
    s.windowRow("left", d, 2, w / 2 + 0.02, y + 0.9, 0.9, 1.1, GLASS, z);
    s.windowRow("right", d, 2, w / 2 + 0.02, y + 0.9, 0.9, 1.1, GLASS, z);
  }
  // parapet, green roof, stair tower
  s.box(w - 0.4, 0.05, d - 0.4, 0, top, z, ROOF_GREEN);
  s.box(w, 0.7, 0.2, 0, top, front - 0.1, wall);
  s.box(w, 0.7, 0.2, 0, top, z - d / 2 + 0.1, wall);
  s.box(0.2, 0.7, d, w / 2 - 0.1, top, z, wall);
  s.box(0.2, 0.7, d, -w / 2 + 0.1, top, z, wall);
  s.box(2.6, 2.4, 2.4, -w / 2 + 1.5, top, z - d / 2 + 1.4, wall);
  s.cylinder(0.5, 1.0, w / 2 - 1.2, top, z - 1.5, 0xf0f0f0);
  // a parked car or two under the building
  const car = [0xe9e9e9, 0x3b4a5a, 0xa8322d, 0x6c6c6c];
  for (const x of [-1.2, 1.2])
    if (rng.chance(0.6)) {
      const c = rng.pick(car);
      s.box(1.7, 0.8, 3.8, x, base + 0.15, z + 1.2, c);
      s.box(1.5, 0.6, 2.0, x, base + 0.95, z + 1.0, 0x2c3a44);
    }
  return top + 2.4;
}

/** 4. Slab apartment block on a merged 2×2 lot, with trees and a car park. */
function apartment(s: ShapeBuilder, rng: LotRandom) {
  const accent = rng.pick([0x3d8c8c, 0xe08a3c, 0x3f5a8a, 0x8a5aa0, 0x6a9a3c]);
  const wall = rng.pick([0xf2f0ea, 0xece6da, 0xe9edf0]);
  const floors = rng.int(10, 14), fh = 2.8;
  const L = CELL * 2;
  const w = 14, d = 6.2, z = -2.6, base = 0.12;
  s.box(L - 0.2, base, L - 0.2, 0, 0, 0, GRASS);
  // paths and a car park strip in front
  s.box(L - 0.6, 0.03, 3.6, 0, base, 5.2, 0x8f8b84);
  for (let x = -6; x <= 6; x += 2.4) s.box(0.08, 0.02, 3.2, x, base + 0.03, 5.2, 0xf2f2f2);
  s.box(1.6, 0.03, 2.6, 4.5, base, 2.2, 0xd9cfb8);
  const top = base + floors * fh;
  s.box(w, floors * fh, d, 0, base, z, wall);
  // continuous balconies on the front face
  const front = z + d / 2;
  for (let f = 0; f < floors; f++) {
    const y = base + f * fh;
    if (f > 0) s.box(w, 0.2, 1.1, 0, y - 0.1, front + 0.55, wall);
    s.box(w - 0.2, 1.5, 0.08, 0, y + 0.7, front + 0.02, GLASS);
    if (f > 0) s.box(w, 0.7, 0.08, 0, y + 0.1, front + 1.06, RAIL);
    s.windowRow("back", w, 6, d / 2 - z + 0.02, y + 1.0, 1.1, 1.0, GLASS_DARK);
  }
  // coloured stripe on both gable ends, the look of a Korean apartment block
  for (const sx of [-1, 1]) {
    s.box(0.1, floors * fh * 0.9, 1.6, sx * (w / 2 + 0.05), base + floors * fh * 0.05, z + 1.4, accent);
    s.box(0.1, floors * fh * 0.9, 0.5, sx * (w / 2 + 0.05), base + floors * fh * 0.05, z - 0.4, accent);
  }
  // roof: parapet and lift machine rooms
  s.box(w, 0.8, 0.2, 0, top, front - 0.1, wall);
  s.box(w, 0.8, 0.2, 0, top, z - d / 2 + 0.1, wall);
  s.box(3, 2.6, 2.8, -3.5, top, z, wall);
  s.box(3, 2.6, 2.8, 3.5, top, z, wall);
  s.box(3.2, 0.3, 3.0, -3.5, top + 2.6, z, accent);
  s.box(3.2, 0.3, 3.0, 3.5, top + 2.6, z, accent);
  // entrance canopy
  s.box(2.4, 0.25, 1.6, 0, base + 2.6, front + 0.8, accent);
  s.box(1.6, 2.4, 0.12, 0, base, front + 0.03, GLASS_DARK);
  // trees around the block
  for (const [x, tz] of [[-7, 2.6], [-7, -7], [7, -7], [7, 2.6], [-3.5, 2.8], [1.5, 2.8]])
    s.tree(x, tz, 0.75 + rng.next() * 0.25, TRUNK, rng.pick(LEAVES));
  return top + 2.9;
}
