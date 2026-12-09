import { CELL, ShapeBuilder, type GeneratedBuilding } from "./shapes";

const FENCE = 0xf4f4f0;
const FENCE_STRIPE = 0x2f7fbf;
const FRAME = 0xb8b4ab;
const SCAFFOLD = 0x8a8f94;
const NET = 0x4f8f5a;
const CRANE = 0xf2b21b;

/**
 * Building site shown while a lot is being built or rebuilt.
 * `progress` 0..1 raises the concrete frame toward `height`.
 */
export function createConstruction(
  cells: [number, number],
  height: number,
  progress: number,
): GeneratedBuilding {
  const s = new ShapeBuilder();
  const W = cells[0] * CELL, D = cells[1] * CELL;
  const p = Math.min(1, Math.max(0, progress));
  s.box(W - 0.2, 0.06, D - 0.2, 0, 0, 0, 0xb8a888); // bare earth
  // white site hoarding with a blue stripe; a gate gap at the front
  const hw = W / 2 - 0.25, hd = D / 2 - 0.25, fh = 2.2;
  const wall = (w: number, d: number, x: number, z: number) => {
    s.box(w, fh, d, x, 0.06, z, FENCE);
    s.box(w + 0.02, 0.3, d + 0.02, x, 0.06 + fh - 0.6, z, FENCE_STRIPE);
  };
  const gate = Math.min(3, W / 3);
  wall((W - gate) / 2 - 0.25, 0.1, -(gate / 2 + (W - gate) / 4), hd);
  wall((W - gate) / 2 - 0.25, 0.1, gate / 2 + (W - gate) / 4, hd);
  wall(W - 0.5, 0.1, 0, -hd);
  wall(0.1, D - 0.5, -hw, 0);
  wall(0.1, D - 0.5, hw, 0);
  // concrete frame rising floor by floor
  const fw = W * 0.8, fd = D * 0.62, fz = -D * 0.08;
  const floorH = 2.8;
  const built = Math.max(1, Math.round((height * p) / floorH));
  for (let f = 0; f < built; f++) {
    const y = 0.06 + f * floorH;
    for (const x of [-fw / 2, 0, fw / 2])
      for (const z of [fz - fd / 2, fz + fd / 2]) s.box(0.35, floorH, 0.35, x, y, z, FRAME);
    s.box(fw + 0.4, 0.25, fd + 0.4, 0, y + floorH - 0.25, fz, FRAME);
  }
  const top = 0.06 + built * floorH;
  // scaffolding with green safety net on the street side
  for (let x = -fw / 2; x <= fw / 2 + 0.01; x += fw / 4) s.box(0.1, top + 1, 0.1, x, 0.06, fz + fd / 2 + 0.9, SCAFFOLD);
  for (let y = 1.4; y < top; y += floorH) s.box(fw, 0.1, 0.1, 0, y, fz + fd / 2 + 0.9, SCAFFOLD);
  s.box(fw * 0.5, top * 0.7, 0.05, -fw * 0.2, 0.06 + top * 0.25, fz + fd / 2 + 1.0, NET);
  // materials and a small site office
  s.box(2.2, 0.6, 1.2, -hw + 1.6, 0.06, hd - 1.2, 0xa07a50);
  s.box(2.4, 2.3, 2.0, hw - 1.6, 0.06, -hd + 1.4, 0xd9dde0);
  // tower crane for tall buildings
  if (height > 15) {
    const ch = Math.max(height + 6, top + 6);
    const cx = fw / 2 + 1.2, cz = fz - fd / 2 - 0.6;
    s.box(0.9, ch, 0.9, cx, 0.06, cz, CRANE);
    s.box(W * 0.9, 0.6, 0.6, cx - W * 0.3, ch, cz, CRANE);
    s.box(1.6, 1.2, 1.6, cx, ch - 1.2, cz, CRANE);
    s.box(1.4, 1.0, 1.0, cx + W * 0.12, ch - 0.8, cz, 0x6b6f73); // counterweight
  }
  return { geometry: s.build(), cells, height: Math.max(top, 2.2) };
}
