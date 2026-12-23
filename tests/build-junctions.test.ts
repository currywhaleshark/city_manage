import test from "node:test";
import assert from "node:assert/strict";
import { BuildCity, cellIndex, cellCentre } from "../src/build/city";
import { tapSignal } from "../src/build/policy-actions";
import { buildRoad, planRoad, STOP_BAR, type RoadWidth } from "../src/build/roads";
import { Traffic, type CarKind } from "../src/build/traffic";

function junction(width: RoadWidth, tee = false) {
  const city = new BuildCity();
  city.budget = 20000;
  const lay = (ax: number, az: number, bx: number, bz: number, width: RoadWidth) => {
    assert.equal(buildRoad(city, planRoad(city, { ax, az, bx, bz, width, side: 1 }), "direct"), null);
  };
  const x = width === 3 ? 12 : 13;
  lay(1, 19, 25, 19, 3);
  lay(x, 8, x, tee ? 21 : 32, width);
  assert.ok(tapSignal(city, x, 19).ok);
  const id = city.roads.nodes[cellIndex(x, 19)];
  const arms = city.roads.junctions.get(id)!;
  const ends = [cellIndex(7, 20), cellIndex(19, 20), cellIndex(x, 14), cellIndex(x, 26)];
  const traffic = new Traffic();
  const queue = (traffic as unknown as { queue: object[] }).queue;
  const trip = (a: number, b: number, kind: CarKind = 0, at = 0) =>
    queue.push({ from: ends[a], to: ends[b], kind, at, hour: city.hours });
  return { city, traffic, trip, id, arms, ends };
}

test("one crossing per junction and arrows only for reachable exits", () => {
  for (const tee of [false, true]) {
    const { city, arms } = junction(2, tee);
    assert.equal(city.roads.junctions.size, 1);
    assert.equal(arms.size, tee ? 3 : 4);
    const west = [...arms.values()].find((a) => a.dx < 0)!;
    const north = [...arms.values()].find((a) => a.dz < 0)!;
    assert.deepEqual(west.movements, tee ? [[-1], [0], [0], [0]] : [[-1], [0], [0], [1]]);
    assert.deepEqual(north.movements, tee ? [[-1], [1]] : [[-1, 0], [1, 0]]);
  }
});

test("vehicles brake before the bar even across tile boundaries, then clear on green", () => {
  for (const width of [1, 2, 3] as const) for (const kind of [0, 1, 2, 3] as const) {
    const { city, traffic, trip, id } = junction(width);
    const edge = cellCentre(width === 3 ? 12 : 13, 20).x - 4;
    const bar = edge - STOP_BAR;
    const nose = [2.4, 2.5, 3.5, 4.9][kind];
    trip(0, 1, kind);
    let stopped = false;
    for (let i = 0; i < 55; i++) {
      traffic.step(city, 0.4, 1);
      const car = traffic.cars[0];
      if (!car || car.inside >= 0 || car.seg >= car.crossings[0].index) continue;
      assert.ok(car.x + nose <= bar, `width ${width} kind ${kind} crossed without permission`);
      if (traffic.signalGreen(id) === "z" && car.v < 0.1 && bar - car.x - nose < 0.6) stopped = true;
    }
    assert.ok(stopped);
    assert.equal(traffic.hourTrip.count, 1);
    assert.equal(traffic.gaveUp, 0);
  }
});

test("all eight turns use their marked lane and change heading gradually", () => {
  for (let from = 0; from < 4; from++) for (const to of (from < 2 ? [2, 3] : [0, 1])) {
    const { city, traffic, trip, arms, id } = junction(3);
    trip(from, to);
    let heading: number | undefined, rotation = 0;
    for (let i = 0; i < 700; i++) {
      traffic.step(city, 1 / 30, 1);
      const c = traffic.cars[0];
      if (!c) break;
      const { index, turn } = c.crossings[0];
      const arm = arms.get(c.cells[index - 1])!;
      const lane = Number(c.lanes[index - 1].split(":")[1]);
      assert.ok(arm.movements[lane].includes(turn));
      if (heading !== undefined) {
        const delta = Math.acos(Math.min(1, Math.cos(c.heading - heading)));
        assert.ok(delta < 0.14, `abrupt turn ${from} to ${to}`);
        rotation += delta;
      }
      heading = c.heading;
      if (c.inside >= 0) assert.equal(c.inside, id);
    }
    assert.ok(Math.abs(rotation - Math.PI / 2) < 0.001);
    assert.equal(traffic.hourTrip.count, 1);
    assert.equal(traffic.gaveUp, 0);
  }
});

test("queued cars on the same approach do not overrun the stopped leader", () => {
  const { city, traffic, trip } = junction(2);
  trip(2, 3, 0, 2.3);
  trip(2, 1, 0, 3);
  let following = false;
  for (let i = 0; i < 900; i++) {
    traffic.step(city, 1 / 30, i / 30);
    if (traffic.cars.length !== 2) continue;
    const [a, b] = traffic.cars;
    if (a.inside >= 0 || a.seg >= a.crossings[0].index) continue;
    following = true;
    assert.ok(a.z - b.z >= 6.49);
  }
  assert.ok(following);
  assert.equal(traffic.hourTrip.count, 2);
  assert.equal(traffic.gaveUp, 0);
});

test("repeated left turns do not monopolise the green at an eight-lane crossing", () => {
  const { city, traffic, trip } = junction(3);
  const pairs = [[0, 1], [0, 1], [0, 2], [0, 3], [1, 0], [1, 0], [1, 3], [1, 2],
    [2, 3], [2, 1], [3, 2], [3, 0]];
  for (let wave = 0; wave < 4; wave++) for (const [i, [from, to]] of pairs.entries()) {
    const kind = (i + wave) % 5 === 2 ? 1 : (i + wave) % 7 === 0 ? 2 : 0;
    trip(from, to, kind, wave * 4 + i * 0.29);
  }
  for (let k = 1; k <= 3600 && traffic.hourTrip.count < 48; k++) traffic.step(city, 1 / 30, k / 30);
  assert.equal(traffic.gaveUp, 0);
  assert.equal(traffic.hourTrip.count, 48);
});

test("a protected arrow admits only left turns after the through traffic clears", () => {
  for (const mode of [0, 1, 2] as const) {
    const { city, traffic, trip, id } = junction(3);
    city.policies.signals.set(id, mode);
    trip(0, 2);
    trip(1, 3);
    trip(0, 1);
    trip(1, 0);
    trip(1, 2);
    const admitted = new Set<number>();
    let arrowSeen = false;
    for (let i = 0; i < 1200; i++) {
      traffic.step(city, 1 / 30, 1);
      const arrow = traffic.leftGreen(id);
      if (arrow) {
        arrowSeen = true;
        assert.equal(arrow, "x");
        assert.equal(traffic.signalGreen(id), null);
        assert.equal(traffic.signalLight(id, "x", true), "left");
        assert.equal(traffic.signalLight(id, "z", true), "red");
      }
      for (const c of traffic.cars) {
        if (c.inside !== id) continue;
        const left = c.crossings[0].turn === -1;
        if (arrow) assert.ok(left, "a conflicting vehicle was still inside");
        if (admitted.has(c.laneChoice)) continue;
        assert.equal(left ? arrow : traffic.signalGreen(id), "x");
        admitted.add(c.laneChoice);
      }
    }
    assert.ok(arrowSeen);
    assert.equal(admitted.size, 5);
    assert.equal(traffic.gaveUp, 0);
  }
});

test("a T junction shows the arrow only on the approach with a left exit", () => {
  const { city, traffic, trip, id, arms } = junction(2, true);
  trip(0, 2);
  let seen = false;
  for (let k = 0; k < 280; k++) {
    traffic.step(city, 0.1, 1);
    if (!traffic.leftGreen(id)) continue;
    seen = true;
    for (const arm of arms.values()) {
      const available = arm.movements.some((turns) => turns.includes(-1));
      assert.equal(traffic.signalLight(id, arm.dx ? "x" : "z", available), arm.dx < 0 ? "left" : "red");
    }
  }
  assert.ok(seen);
  assert.equal(traffic.hourTrip.count, 1);
});

test("no empty left phases and no retained arrow after removing a signal", () => {
  const { city, traffic, trip, id } = junction(2);
  trip(0, 1);
  trip(1, 2);
  for (let i = 0; i < 240; i++) {
    traffic.step(city, 0.1, 1);
    assert.equal(traffic.leftGreen(id), null);
  }
  trip(0, 2);
  for (let i = 0; i < 240 && !traffic.leftGreen(id); i++) traffic.step(city, 0.1, 1);
  assert.equal(traffic.leftGreen(id), "x");
  for (let i = 0; i < 3; i++) assert.ok(tapSignal(city, 13, 20).ok);
  traffic.step(city, 0.1, 1);
  assert.equal(traffic.hasSignal(id), false);
  assert.equal(traffic.leftGreen(id), null);
});

test("opposing left turns pass on the near side on narrow and broad roads", () => {
  for (const width of [1, 2, 3] as const) {
    const { city, traffic, trip, id } = junction(width);
    trip(0, 2);
    trip(1, 3);
    let together = false;
    for (let i = 0; i < 900; i++) {
      traffic.step(city, 1 / 30, 1);
      const [a, b] = traffic.cars;
      if (!b || a.inside !== id || b.inside !== id) continue;
      together = true;
      assert.ok(Math.hypot(a.x - b.x, a.z - b.z) > 2.5);
    }
    assert.ok(together);
    assert.equal(traffic.hourTrip.count, 2);
    assert.equal(traffic.gaveUp, 0);
  }
});
