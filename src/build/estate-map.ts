import { DIRS, GRID } from "./city";
import type { EstateLayout } from "./estate";

/** The permit drawing and the built estate share the same grid and orientations. */
export function estateMap(cells: number[], layout: EstateLayout) {
  const xs = cells.map((i) => i % GRID), zs = cells.map((i) => Math.floor(i / GRID));
  const left = Math.min(...xs), top = Math.min(...zs);
  const w = 40 * (Math.max(...xs) - left + 1), h = 40 * (Math.max(...zs) - top + 1);
  const x = (i: number) => (i % GRID - left) * 40;
  const y = (i: number) => (Math.floor(i / GRID) - top) * 40;
  const rect = (a: number, b: number, width: number, height: number, color: string, radius = 0) =>
    `<rect x="${a}" y="${b}" width="${width}" height="${height}" fill="${color}" rx="${radius}"/>`;
  const pieces = cells.map((i) => rect(x(i), y(i), 40, 40, "#b8d99c"));
  for (const lane of layout.lanes) {
    const [dx, dz] = DIRS[lane.dir];
    const cx = x(lane.i) + 20 + dx * 8, cy = y(lane.i) + 20 + dz * 8;
    pieces.push(rect(cx - (dx ? 6 : 20), cy - (dx ? 20 : 6), dx ? 12 : 40, dx ? 40 : 12, "#808b8a"));
    if (lane.gate) {
      pieces.push(rect(cx + dx * 9 - 6, cy + dz * 9 - 6, 12, 12, "#808b8a"));
      pieces.push(rect(cx + dx * 12 - 6, cy + dz * 12 - 6, 12, 12, "#ffe271", 6));
    }
  }
  for (const t of layout.towers) {
    const [dx, dz] = DIRS[t.dir];
    const cx = x(t.i) + 40 - dx * 10, cy = y(t.i) + 40 - dz * 10;
    pieces.push(rect(cx - (dx ? 18 : 31), cy - (dx ? 31 : 18), dx ? 36 : 62, dx ? 62 : 36, "#226365", 4));
    pieces.push(`<text x="${cx}" y="${cy + 5}" text-anchor="middle" fill="white" font-weight="700" font-size="15">${t.number}</text>`);
  }
  const p = layout.playground;
  if (cells.includes(p)) pieces.push(rect(x(p) + 4, y(p) + 4, 32, 32, "#e88043", 10));
  return `<svg class="estate-map" viewBox="-9 -9 ${w + 18} ${h + 18}" role="img" aria-label="단지 배치도">${pieces.join("")}</svg>
    <span class="estate-key"><b>동 번호</b><b>놀이터</b><b>녹지</b><b>단지 안길</b><b>출입구</b></span>`;
}
