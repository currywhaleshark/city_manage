import { DIRS, GRID, cellIndex, type BuildCity } from "./city";

export const VILLAGE_COLOURS = [0x368acf, 0xf09a3d, 0x936ad7, 0x25aa91, 0xe96580, 0xdbb12c];
export const colourIndex = (area: Neighbourhood) => (area.id - 1) % VILLAGE_COLOURS.length;

export function householdsIn(city: BuildCity, area: Neighbourhood) {
  let total = 0;
  for (const i of area.cells) {
    const lotId = city.cells[i].lot;
    const lot = lotId === null ? undefined : city.lots.get(lotId);
    // A multi-cell apartment counts only at its top-left corner.
    if (lot && cellIndex(lot.x, lot.z) === i) total += lot.occupants;
  }
  return total;
}

export interface Neighbourhood {
  id: number;
  cells: number[];
  blocks: number[][];
}

export interface NeighbourhoodSave {
  nextId: number;
  areas: { id: number; cells: number[] }[];
}

function residentialBlocks(city: BuildCity) {
  const seen = new Uint8Array(city.cells.length);
  const blocks: number[][] = [];
  for (let i = 0; i < city.cells.length; i++) {
    if (seen[i] || city.cells[i].zone !== "residential") continue;
    const block = [i];
    seen[i] = 1;
    for (const p of block) {
      for (const [dx, dz] of DIRS) {
        const x = p % GRID + dx, z = Math.floor(p / GRID) + dz;
        if (city.cell(x, z)?.zone !== "residential") continue;
        const next = cellIndex(x, z);
        if (!seen[next]) {
          seen[next] = 1;
          block.push(next);
        }
      }
    }
    blocks.push(block);
  }
  return blocks;
}

// A street separates blocks. Facing homes can share a neighbourhood across
// one two-lane street, but not across a bridge, junction or wider road.
function groupBlocks(city: BuildCity): Neighbourhood[] {
  const blocks = residentialBlocks(city);
  const byCell = new Map<number, number[]>();
  for (const block of blocks) for (const i of block) byCell.set(i, block);
  const seen = new Set<number[]>();
  const areas: Neighbourhood[] = [];
  for (const first of blocks) {
    if (seen.has(first)) continue;
    const group = [first];
    seen.add(first);
    for (const block of group) {
      for (const p of block) {
        for (const [dx, dz] of DIRS) {
          const x = p % GRID + dx, z = Math.floor(p / GRID) + dz;
          const street = city.cell(x, z);
          if (!street?.road || street.water || street.x || street.z || city.isJunction(x, z)) continue;
          if (city.cell(x + dx, z + dz)?.zone !== "residential") continue;
          const across = byCell.get(cellIndex(x + dx, z + dz))!;
          if (!seen.has(across)) {
            seen.add(across);
            group.push(across);
          }
        }
      }
    }
    areas.push({ id: 0, cells: group.flat(), blocks: group });
  }
  return areas;
}

/** Keep each old name on the largest overlapping piece after a split or merge. */
export class NeighbourhoodMap {
  private nextId = 1;
  private version = -1;
  private previous = new Map<number, number>();
  areas: Neighbourhood[] = [];
  byCell = new Map<number, Neighbourhood>();

  constructor(saved?: NeighbourhoodSave) {
    if (!saved) return;
    this.nextId = saved.nextId;
    for (const area of saved.areas) for (const i of area.cells) this.previous.set(i, area.id);
  }

  update(city: BuildCity) {
    if (this.version === city.lotVersion) return;
    this.version = city.lotVersion;
    this.areas = groupBlocks(city);
    const matches: { area: Neighbourhood; id: number; count: number }[] = [];
    for (const area of this.areas) {
      const overlap = new Map<number, number>();
      for (const i of area.cells) {
        const id = this.previous.get(i);
        if (id) overlap.set(id, (overlap.get(id) ?? 0) + 1);
      }
      for (const [id, count] of overlap) matches.push({ area, id, count });
    }
    const used = new Set<number>();
    for (const { area, id } of matches.sort((a, b) => b.count - a.count || a.id - b.id)) {
      if (area.id || used.has(id)) continue;
      area.id = id;
      used.add(id);
    }
    this.previous.clear();
    this.byCell.clear();
    for (const area of this.areas) {
      if (!area.id) area.id = this.nextId++;
      for (const i of area.cells) {
        this.previous.set(i, area.id);
        this.byCell.set(i, area);
      }
    }
  }

  save(): NeighbourhoodSave {
    return { nextId: this.nextId, areas: this.areas.map(({ id, cells }) => ({ id, cells: [...cells] })) };
  }
}
