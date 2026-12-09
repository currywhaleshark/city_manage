import { CELL, ShapeBuilder, lotRandom, type GeneratedBuilding, type LotRandom } from "./shapes";

/** Commercial density, raised by rebuilding when shops do well. */
export type CommercialLevel = 1 | 2 | 3 | 4;

export const COMMERCIAL_LEVELS: Record<
  CommercialLevel,
  { name: string; cells: [number, number]; shops: [number, number] }
> = {
  1: { name: "동네 가게", cells: [1, 1], shops: [1, 1] },
  2: { name: "상가주택", cells: [1, 1], shops: [1, 2] },
  3: { name: "근린상가", cells: [1, 1], shops: [4, 6] },
  4: { name: "판매·업무 빌딩", cells: [2, 2], shops: [15, 25] },
};

const GLASS = 0x7fa4b6;
const SHOP_GLASS = 0x9cc3d2;
const GLASS_DARK = 0x5f7f90;
const CONCRETE = 0xc9c4b8;
const PAVING = 0xd6cfc0;
const ROOF_GREEN = 0x5f9a6a;
const WHITE = 0xf7f7f2;
const SIGN_COLORS = [0xd94141, 0x2f7fbf, 0xf2b21b, 0x3e9b5a, 0xe26d2a, 0x7a4fb0, 0x1f9e9e];
const LEAVES = [0x5d9a4f, 0x6aa85a, 0x4f8a45];
const TRUNK = 0x7a5a3c;

export function createCommercial(level: CommercialLevel, seed: number): GeneratedBuilding {
  const rng = lotRandom(seed * 104729 + level * 31);
  const s = new ShapeBuilder();
  const height =
    level === 1 ? cornerShop(s, rng) : level === 2 ? shopHouse(s, rng) : level === 3 ? neighbourhoodMall(s, rng) : tower(s, rng);
  return { geometry: s.build(), cells: COMMERCIAL_LEVELS[level].cells, height };
}

/** Shop sign on the front face: coloured board with white bars standing in for lettering. */
function sign(s: ShapeBuilder, rng: LotRandom, w: number, h: number, x: number, y: number, z: number, bg?: number) {
  s.box(w, h, 0.18, x, y, z, bg ?? rng.pick(SIGN_COLORS));
  const letters = Math.max(2, Math.min(5, Math.round(w / 1.1)));
  const lw = (w * 0.7) / letters;
  for (let i = 0; i < letters; i++)
    s.box(lw * 0.7, h * 0.5, 0.06, x - w * 0.35 + lw * (i + 0.5), y + h * 0.25, z + 0.11, WHITE);
}

/** Striped awning sloping out from the facade. */
function awning(s: ShapeBuilder, rng: LotRandom, w: number, x: number, y: number, z: number) {
  const a = rng.pick(SIGN_COLORS);
  const stripes = Math.round(w / 0.8);
  for (let i = 0; i < stripes; i++)
    s.tiltedBox(w / stripes, 0.06, 1.3, 0.45, x - w / 2 + (w / stripes) * (i + 0.5), y, z + 0.6, i % 2 ? WHITE : a);
}

/** Glass shop front with a door, across the ground floor of a facade at +Z. */
function storefront(s: ShapeBuilder, w: number, z: number, y: number) {
  s.box(w - 0.6, 2.4, 0.1, 0, y, z + 0.02, SHOP_GLASS);
  s.box(1.0, 2.2, 0.12, w / 2 - 1.2, y, z + 0.06, GLASS_DARK);
  s.box(w - 0.6, 0.12, 0.14, 0, y + 1.2, z + 0.05, 0xe8e4dc); // mullion
}

/** 1. Small corner shop: one storey, glass front, awning and sign, a bench outside. */
function cornerShop(s: ShapeBuilder, rng: LotRandom) {
  const wall = rng.pick([0xf1e6cf, 0xe8e4dc, 0xd9c4a0, 0xf0d9cc]);
  const w = 7.0, d = 5.6, h = 3.6, z = -1.0, base = 0.1;
  s.box(CELL - 0.1, base, CELL - 0.1, 0, 0, 0, PAVING);
  s.box(w, h, d, 0, base, z, wall);
  const front = z + d / 2;
  storefront(s, w, front, base + 0.1);
  awning(s, rng, w - 0.4, 0, base + 2.75, front);
  sign(s, rng, w - 0.8, 0.8, 0, base + h - 0.85, front + 0.05);
  // parapet and roof unit
  s.box(w, 0.4, 0.15, 0, base + h, front - 0.08, wall);
  s.box(1.2, 0.8, 1.0, 1.8, base + h, z - 1, 0xb6bcc0);
  // outside: a bench, a drinks fridge and a planter
  s.box(1.6, 0.45, 0.5, -2.0, base, front + 2.0, 0x8a6a4a);
  s.box(0.8, 1.7, 0.7, 2.6, base, front + 0.6, rng.pick([0xd94141, 0x2f7fbf]));
  s.box(0.9, 0.5, 0.9, -3.3, base, 3.2, 0x9a7b5c);
  s.tree(-3.3, 3.2, 0.4, TRUNK, rng.pick(LEAVES));
  return base + h + 0.8;
}

/** 2. Shop house: shop on the ground floor, homes above, green roof. */
function shopHouse(s: ShapeBuilder, rng: LotRandom) {
  const wall = rng.pick([0xd9c4a0, 0xa5503b, 0xe8e4dc, 0xc9b79c, 0xb8693f]);
  const floors = rng.int(2, 3), fh = 2.9, groundH = 3.4;
  const w = 7.2, d = 6.4, z = -0.6, base = 0.1;
  s.box(CELL - 0.1, base, CELL - 0.1, 0, 0, 0, PAVING);
  s.box(w, groundH, d, 0, base, z, CONCRETE);
  const front = z + d / 2;
  storefront(s, w, front, base + 0.1);
  awning(s, rng, w - 0.6, 0, base + 2.75, front);
  const upper = base + groundH;
  s.box(w, floors * fh, d, 0, upper, z, wall);
  sign(s, rng, w - 0.6, 0.8, 0, upper - 0.05, front + 0.05);
  for (let f = 0; f < floors; f++) {
    const y = upper + f * fh + 0.9;
    s.windowRow("front", w, 3, front + 0.02, y, 1.2, 1.1, GLASS);
    s.windowRow("left", d, 2, w / 2 + 0.02, y, 1.0, 1.1, GLASS, z);
    s.windowRow("right", d, 2, w / 2 + 0.02, y, 1.0, 1.1, GLASS, z);
  }
  const top = upper + floors * fh;
  s.box(w - 0.4, 0.05, d - 0.4, 0, top, z, ROOF_GREEN);
  s.box(w, 0.5, 0.2, 0, top, front - 0.1, wall);
  s.box(w, 0.5, 0.2, 0, top, z - d / 2 + 0.1, wall);
  s.box(0.2, 0.5, d, w / 2 - 0.1, top, z, wall);
  s.box(0.2, 0.5, d, -w / 2 + 0.1, top, z, wall);
  s.cylinder(0.5, 1.0, w / 2 - 1.2, top, z - d / 2 + 1.2, rng.pick([0x4f86c6, 0xf0f0f0]));
  // projecting vertical sign on the corner
  sign(s, rng, 0.5, 2.6, -w / 2 + 0.3, upper + 0.4, front + 0.4);
  return top + 1.0;
}

/** 3. Neighbourhood mall: a sign on every floor, the busy look of a Korean high street. */
function neighbourhoodMall(s: ShapeBuilder, rng: LotRandom) {
  const wall = rng.pick([0xd8cbb5, 0xb9a99a, 0xe8e4dc, 0xcfc2ae]);
  const floors = rng.int(4, 5), fh = 3.2;
  const w = 7.6, d = 7.2, z = -0.3, base = 0.1;
  s.box(CELL, base, CELL, 0, 0, 0, PAVING);
  s.box(w, floors * fh, d, 0, base, z, wall);
  const front = z + d / 2;
  storefront(s, w, front, base + 0.1);
  for (let f = 0; f < floors; f++) {
    const y = base + f * fh;
    if (f > 0) {
      // upper floors: wide windows and a sign band for each business
      s.box(w - 0.8, 1.5, 0.1, 0, y + 0.5, front + 0.02, GLASS);
      sign(s, rng, w - 0.4, 0.75, 0, y + 2.25, front + 0.05);
    } else sign(s, rng, w - 0.4, 0.75, 0, y + 2.6, front + 0.05);
    s.windowRow("left", d, 2, w / 2 + 0.02, y + 1.0, 1.2, 1.4, GLASS, z);
    s.windowRow("right", d, 2, w / 2 + 0.02, y + 1.0, 1.2, 1.4, GLASS, z);
  }
  // vertical projecting signs down one edge
  for (let f = 1; f < floors; f++) sign(s, rng, 0.45, 2.2, w / 2 - 0.25, base + f * fh + 0.4, front + 0.35);
  const top = base + floors * fh;
  s.box(w, 0.6, 0.2, 0, top, front - 0.1, wall);
  s.box(w, 0.6, 0.2, 0, top, z - d / 2 + 0.1, wall);
  s.box(0.2, 0.6, d, w / 2 - 0.1, top, z, wall);
  s.box(0.2, 0.6, d, -w / 2 + 0.1, top, z, wall);
  s.box(w - 0.4, 0.05, d - 0.4, 0, top, z, 0x9aa3a8);
  s.box(2.4, 2.4, 2.4, -w / 2 + 1.5, top, z - d / 2 + 1.4, wall);
  // rooftop billboard on some buildings
  if (rng.chance(0.5)) {
    s.box(0.2, 1.6, 0.2, -1.5, top + 0.6, z + 1.5, 0x6b6f73);
    s.box(0.2, 1.6, 0.2, 1.5, top + 0.6, z + 1.5, 0x6b6f73);
    sign(s, rng, 4.2, 1.4, 0, top + 2.2, z + 1.5);
  }
  return top + 3.6;
}

/** 4. Shopping podium with an office tower, on a merged 2×2 lot with a plaza. */
function tower(s: ShapeBuilder, rng: LotRandom) {
  const glass = rng.pick([0x6e9fb5, 0x5f8f9f, 0x7d9fb8, 0x6c8f86]);
  const frame = rng.pick([0xe8e6e0, 0xc9ccd0, 0x9aa3a8]);
  const L = CELL * 2, base = 0.12;
  s.box(L, base, L, 0, 0, 0, PAVING);
  // podium (two floors of shops)
  const pw = 14.4, pd = 10, pz = -2.4, ph = 7.6;
  s.box(pw, ph, pd, 0, base, pz, frame);
  const front = pz + pd / 2;
  s.box(pw - 0.8, 2.8, 0.1, 0, base + 0.2, front + 0.02, SHOP_GLASS);
  s.box(pw - 0.8, 2.6, 0.1, 0, base + 4.0, front + 0.02, GLASS);
  sign(s, rng, 8, 1.1, 0, base + 3.0, front + 0.06);
  s.box(3.2, 0.25, 2.0, 0, base + 2.9, front + 1.0, frame); // entrance canopy
  // tower
  const floors = rng.int(8, 11), fh = 3.4, tw = 9, td = 7, tz = pz - 1;
  const ty = base + ph;
  s.box(tw, floors * fh, td, 0, ty, tz, glass);
  for (let f = 1; f < floors; f++) s.box(tw + 0.1, 0.25, td + 0.1, 0, ty + f * fh - 0.12, tz, frame);
  for (const x of [-tw / 2, -tw / 6, tw / 6, tw / 2]) s.box(0.25, floors * fh, 0.2, x, ty, tz + td / 2 + 0.05, frame);
  const top = ty + floors * fh;
  s.box(tw + 0.4, 1.2, td + 0.4, 0, top, tz, frame);
  s.box(3, 2, 3, 0, top + 1.2, tz, frame);
  sign(s, rng, 4, 1.2, 0, top - 2.2, tz + td / 2 + 0.25);
  // plaza: trees, benches, a fountain
  for (const x of [-6.4, -2.4, 2.4, 6.4]) s.tree(x, 6.4, 0.75, TRUNK, rng.pick(LEAVES));
  s.cylinder(1.6, 0.5, 0, base, 5.0, 0xb8b4ab, 12);
  s.cylinder(1.3, 0.52, 0, base, 5.0, 0x7fb7d9, 12);
  for (const x of [-4.4, 4.4]) s.box(1.8, 0.45, 0.6, x, base, 4.6, 0x8a6a4a);
  return top + 3.2;
}
