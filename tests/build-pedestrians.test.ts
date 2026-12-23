import test from "node:test";
import assert from "node:assert/strict";
import { BuildCity, cellIndex } from "../src/build/city";
import { buildRoad, planRoad, zebraEnds, type RoadWidth } from "../src/build/roads";
import { tapSignal } from "../src/build/policy-actions";
import { Traffic } from "../src/build/traffic";

function neighbourhood(width: RoadWidth, signal = true) {
  const city = new BuildCity();
  city.budget = 20000;
  const lay = (ax: number, az: number, bx: number, bz: number, w: RoadWidth) =>
    assert.equal(buildRoad(city, planRoad(city, { ax, az, bx, bz, width: w, side: 1 }), "direct"), null);
  lay(5, 20, 24, 20, width);
  lay(12, 8, 12, 32, 2);
  const id = city.roads.nodes[cellIndex(12, 20)];
  if (signal) assert.ok(tapSignal(city, 12, 20).ok);
  const home = city.addLot("residential", 10, 19, 1, 1, 0, 3);
  const shop = city.addLot("commercial", 10, 20 + width, 1, 1, 0, 2);
  home.stage = shop.stage = "built";
  const traffic = new Traffic();
  return { city, id, traffic, home, shop, pedestrians: traffic.pedestrians };
}

test("residents walk from home to an occupied shop and back along the painted zebra", () => {
  for (const width of [1, 2, 3] as const) for (const hour of [8, 18]) {
    const { city, traffic, id, home, shop, pedestrians } = neighbourhood(width);
    const west = [...city.roads.junctions.get(id)!.values()].find((arm) => arm.dx < 0)!;
    const [a, b] = zebraEnds(west);
    traffic.planHour(city, hour);
    let waiting = false, crossed = false, clearing = false;
    for (let k = 0; k < 600; k++) {
      traffic.step(city, 0.1, 1);
      const p = pedestrians.walkers[0];
      if (!p) continue;
      assert.equal(p.home, home.id);
      assert.equal(p.destination, shop.id);
      assert.equal(p.path[0].z < p.path[p.path.length - 1].z, hour === 8);
      if (p.waiting) waiting = true;
      if (p.crossing !== undefined) {
        assert.equal(p.crossing, id);
        // Both directions share the 1.44 m stripe, with a small offset at the corner.
        assert.ok(Math.abs(p.x - a.x) <= 0.5);
        assert.ok(p.z >= Math.min(a.z, b.z) && p.z <= Math.max(a.z, b.z));
        if (!crossed) assert.equal(pedestrians.light(id), "green");
        if (pedestrians.light(id) === "clearance") clearing = true;
        crossed = true;
      }
    }
    assert.ok(waiting && crossed && clearing);
    assert.equal(pedestrians.crossed, 1);
    assert.equal(pedestrians.arrived, 1);
    assert.equal(pedestrians.light(id), "red");
  }
});

test("all vehicles yield until the last walker reaches the kerb, with and without signals", () => {
  for (const signal of [true, false]) {
    const { city, traffic, id, home, pedestrians } = neighbourhood(3, signal);
    home.occupants = 14;
    traffic.planHour(city, 8);
    const queue = (traffic as unknown as { queue: object[] }).queue;
    queue.length = 0;
    // Dispatch cars when the crossing opens so each movement reaches the queue during the walk.
    for (let i = 0; i < 400 && !pedestrians.blocked(id); i++) traffic.step(city, 0.1, 1);
    assert.ok(pedestrians.blocked(id));
    const [first, second] = pedestrians.walkers;
    assert.ok(Math.hypot(first.x - second.x, first.z - second.z) >= 0.9);
    const node = (x: number, z: number) => city.roads.nodes[cellIndex(x, z)];
    for (const to of [node(23, 20), node(12, 9), node(12, 31)])
      queue.push({ from: node(6, 20), to, at: 0, kind: 0, hour: 8 });
    let together = false, held = false;
    for (let i = 0; i < 1200; i++) {
      traffic.step(city, 0.1, i / 100);
      const crossing = pedestrians.walkers.filter((w) => w.crossing === id);
      if (crossing.length === 2) {
        together = true;
        assert.ok(Math.abs(crossing[0].z - crossing[1].z) >= 0.9);
      }
      if (!crossing.length) continue;
      assert.equal(traffic.signalLight(id, "x", true), "red");
      assert.equal(traffic.signalLight(id, "z", true), "red");
      assert.equal(traffic.leftGreen(id), null);
      assert.ok(traffic.cars.every((c) => c.inside !== id));
      if (traffic.cars.some((c) => c.v < 0.1)) held = true;
    }
    assert.ok(together && held);
    assert.equal(pedestrians.arrived, 2);
    assert.equal(traffic.hourTrip.count, 3);
    assert.equal(traffic.gaveUp, 0);
  }
});

test("waiting to cross a second arm never strands the next walker on the first zebra", () => {
  const { city, traffic, home, shop, pedestrians, id } = neighbourhood(1);
  city.removeLot(shop.id);
  city.addLot("commercial", 15, 21, 1, 1, 0, 1).stage = "built";
  home.occupants = 14;
  traffic.planHour(city, 8);
  for (let i = 0; i < 1200; i++) traffic.step(city, 0.1, 1);
  assert.equal(pedestrians.crossed, 4);
  assert.equal(pedestrians.arrived, 2);
  assert.equal(pedestrians.blocked(id), false);
});

test("no walkers or extra phase for empty homes, closed premises, night or a disconnected pavement", () => {
  for (const reason of ["vacant", "closed", "night", "disconnected"]) {
    const { city, traffic, home, shop, pedestrians, id } = neighbourhood(2);
    if (reason === "vacant") home.occupants = 0;
    if (reason === "closed") shop.stage = "construction";
    if (reason === "disconnected") {
      city.removeLot(shop.id);
      city.placeRoad(6, 6, 9, 6);
      city.addLot("commercial", 8, 5, 1, 1, 0, 1).stage = "built";
    }
    traffic.planHour(city, reason === "night" ? 23 : 12);
    for (let k = 0; k < 80; k++) {
      traffic.step(city, 0.25, 1);
      assert.equal(pedestrians.light(id), "red");
      assert.equal(pedestrians.walkers.length, 0);
    }
  }
});

test("a park attracts walking trips and a removed crossing cannot retain its signal", () => {
  const { city, traffic, shop, pedestrians, id } = neighbourhood(2);
  city.removeLot(shop.id);
  const park = city.placeFacility("park", 10, 22)!;
  traffic.planHour(city, 12);
  for (let i = 0; i < 300 && !pedestrians.blocked(id); i++) traffic.step(city, 0.1, 1);
  assert.ok(pedestrians.blocked(id));
  assert.equal(pedestrians.walkers[0].destination, -park.id);
  city.clearArea(12, 20, 12, 20);
  traffic.step(city, 0.1, 1);
  assert.equal(pedestrians.walkers.length, 0);
  assert.equal(pedestrians.blocked(id), false);
});
