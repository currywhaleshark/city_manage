import test from "node:test";
import assert from "node:assert/strict";
import { BuildCity, cellIndex } from "../src/build/city";
import { context, decideRebuild, lotCapacity, satisfaction, stepHour, totals } from "../src/build/growth";
import { updateServices } from "../src/build/services";
import { Traffic } from "../src/build/traffic";
import {
  ACTIVITY_HOURS,
  ACTIVITY_FADE,
  COUNCIL_TRUST,
  REBUILD_HOLD,
  REBUILD_WAIT,
  TRUST_START,
  activityAt,
  answerActivity,
  buildWithoutMeeting,
  councilDay,
  decideMeeting,
  decideVote,
  openVote,
  proposeRebuild,
  voteResult,
} from "../src/build/community";
import { serialize, deserialize } from "../src/build/save";

const built = (city: BuildCity, zone: "residential" | "commercial" | "industrial", x: number, z: number, level: number, occupants: number) => {
  const l = city.addLot(zone, x, z, 1, level, 0, occupants);
  l.stage = "built";
  return l;
};

test("building a recycling centre without asking costs trust; a meeting earns it, and a tree screen stops the smell", () => {
  const smell = (city: BuildCity) => satisfaction(city, context(city), "residential", city.lots.get(1)!).reasons.some((r) => r.icon === "♻️" && r.delta < 0);
  {
    const city = new BuildCity();
    city.budget = 1e6;
    city.placeRoad(5, 20, 20, 20);
    built(city, "residential", 10, 19, 1, 3);
    assert.ok(buildWithoutMeeting(city, "recycling", 11, 18));
    assert.equal(city.community.trust, TRUST_START - 6);
    assert.equal(smell(city), true);
  }
  {
    const city = new BuildCity();
    city.budget = 1e6;
    city.placeRoad(5, 20, 20, 20);
    built(city, "residential", 10, 19, 1, 3);
    const before = city.budget;
    const f = decideMeeting(city, "recycling", 11, 18, "buffer");
    assert.ok(f?.buffer);
    assert.equal(city.community.trust, TRUST_START + 4);
    assert.equal(before - city.budget, 350 + 60);
    assert.equal(smell(city), false, "the tree screen keeps the smell in");
    assert.equal(decideMeeting(city, "sewage", 14, 21, "cancel"), null);
    assert.equal(city.community.log.length, 2, "both decisions are in the town notebook");
  }
});

/** Two grown front lots on a road with two empty back cells: ready to merge. */
const readyBlock = () => {
  const city = new BuildCity();
  city.budget = 1e6;
  city.placeRoad(5, 20, 20, 20);
  city.paintZone(10, 18, 11, 19, "residential");
  built(city, "residential", 10, 19, 3, 6).builtAt = -100;
  built(city, "residential", 11, 19, 3, 6).builtAt = -100;
  return city;
};

test("a 2x2 rebuild waits for a rebuild meeting instead of starting by itself", () => {
  const city = readyBlock();
  assert.equal(proposeRebuild(city, "residential", 10, 18), true);
  assert.equal(proposeRebuild(city, "residential", 10, 18), false, "one proposal per block");
  const p = city.community.rebuilds[0];
  const r = decideRebuild(city, p.id, "low");
  assert.equal(r.ok, true, r.msg);
  const big = [...city.lots.values()].find((l) => l.size === 2)!;
  assert.equal(big.rebuild, "low");
  big.stage = "built";
  const plain = { ...big, rebuild: undefined };
  assert.ok(lotCapacity(big) < lotCapacity(plain), "fewer floors, fewer homes");
  assert.equal(city.community.trust, TRUST_START + 2);
});

test("going ahead over objections costs trust; putting it off holds the block; no answer puts it off by itself", () => {
  {
    const city = readyBlock();
    proposeRebuild(city, "residential", 10, 18);
    decideRebuild(city, city.community.rebuilds[0].id, "go");
    assert.equal(city.community.trust, TRUST_START - 3);
  }
  {
    const city = readyBlock();
    proposeRebuild(city, "residential", 10, 18);
    decideRebuild(city, city.community.rebuilds[0].id, "later");
    assert.equal([...city.lots.values()].filter((l) => l.size === 2).length, 0);
    assert.equal(proposeRebuild(city, "residential", 10, 18), false, "held for a while");
    city.hours += REBUILD_HOLD + 1;
    assert.equal(proposeRebuild(city, "residential", 10, 18), true);
  }
  {
    const city = readyBlock();
    proposeRebuild(city, "residential", 10, 18);
    for (let h = 0; h <= REBUILD_WAIT; h++) stepHour(city);
    assert.equal(city.community.rebuilds.filter((p) => p.x === 10 && p.z === 18 && p.since < city.hours - 2).length, 0);
    assert.ok(city.community.trust < TRUST_START, "nobody answered");
  }
});

/** Homes with rubbish around a community centre. */
const councilTown = () => {
  const city = new BuildCity();
  city.budget = 1e6;
  city.placeRoad(5, 20, 25, 20);
  city.placeFacility("community", 12, 21);
  for (let x = 6; x <= 18; x++) {
    const l = built(city, "residential", x, 19, 3, 20);
    l.garbage = 8;
  }
  return city;
};

test("with a community centre and enough trust residents form a council that starts an activity itself", () => {
  const city = councilTown();
  councilDay(city);
  assert.equal(city.community.councils.size, 0, `trust ${TRUST_START} is not enough`);
  city.community.trust = COUNCIL_TRUST;
  councilDay(city);
  assert.equal(city.community.councils.size, 1);
  assert.equal(city.community.activities.length, 1);
  assert.equal(city.community.activities[0].kind, "sorting", "rubbish is what bothers people here");
});

test("a council activity cuts rubbish in its range, more with support, and fades out", () => {
  const city = councilTown();
  city.community.trust = COUNCIL_TRUST;
  councilDay(city);
  const near = { x: 12, z: 19 }, far = { x: 35, z: 19 };
  const alone = activityAt(city, "sorting", near);
  assert.ok(alone > 0 && activityAt(city, "sorting", far) === 0);
  assert.equal(answerActivity(city, 0, true).ok, true);
  assert.ok(activityAt(city, "sorting", near) > alone, "support brings more people in");
  const bags = (on: boolean) => {
    const save = city.community.activities[0].start;
    if (!on) city.community.activities[0].start = -1e6;
    for (const l of city.lots.values()) l.garbage = 0;
    city.hours = 24 * 2 + 12;
    const s = updateServices(city);
    city.community.activities[0].start = save;
    void s;
    return [...city.lots.values()].reduce((a, l) => a + (l.garbage ?? 0), 0);
  };
  city.community.activities[0].start = 24 * 2;
  assert.ok(bags(true) < bags(false) * 0.85);
  city.hours = city.community.activities[0].start + ACTIVITY_HOURS + ACTIVITY_FADE / 2;
  const half = activityAt(city, "sorting", near);
  city.hours = city.community.activities[0].start + ACTIVITY_HOURS + ACTIVITY_FADE;
  assert.ok(half > 0 && activityAt(city, "sorting", near) === 0, "not magic forever");
});

test("walking together takes short car trips off the road", () => {
  const trips = (walk: boolean) => {
    const city = councilTown();
    built(city, "commercial", 14, 21, 2, 6);
    if (walk) city.community.activities.push({ kind: "walking", council: [...city.facilities.keys()][0], start: city.hours, supported: true, answered: true });
    const t = new Traffic();
    t.planHour(city, 12);
    return (t as unknown as { queue: unknown[] }).queue.length;
  };
  assert.ok(trips(true) < trips(false));
});

test("the participatory budget: areas propose, households vote, and the winner is carried out", () => {
  const city = new BuildCity(5);
  city.budget = 1e6;
  city.placeRoad(5, 20, 25, 20);
  city.placeRoad(12, 10, 12, 30);
  for (let z = 11; z <= 18; z++) built(city, "residential", 11, z, 3, 20); // 윗마을: many homes
  for (let z = 22; z <= 23; z++) built(city, "residential", 11, z, 3, 10); // 아랫마을: few
  city.services = updateServices(city);
  const sats = new Map([...city.lots.values()].map((l) => [l.id, satisfaction(city, context(city), l.zone, l)] as const));
  const vote = openVote(city, sats)!;
  assert.ok(vote, "homes in different places make several neighbourhoods");
  assert.equal(vote.proposals.reduce((s, p) => s + p.votes, 0), totals(city).households, "every household votes once");
  const { winner, fewest } = voteResult(vote);
  assert.ok(winner.votes > fewest.votes);
  assert.ok(vote.proposals.every((p) => p.votes <= winner.votes && p.votes >= fewest.votes));
  assert.notEqual(winner.area.name, fewest.area.name);
  const facilities = city.facilities.size, trust = city.community.trust;
  const r = decideVote(city, true);
  assert.equal(r.ok, true, r.msg);
  assert.equal(city.community.vote, null);
  assert.ok(city.community.trust >= trust + 5);
  assert.ok(city.facilities.size + city.policies.signals.size + (city.policies.campaignAt >= 0 ? 1 : 0) > facilities, "something was really done");
});

test("residents who do not trust the town hall are less happy", () => {
  const city = new BuildCity();
  city.placeRoad(5, 20, 20, 20);
  const home = built(city, "residential", 10, 19, 1, 3);
  const score = (t: number) => {
    city.community.trust = t;
    return satisfaction(city, context(city), "residential", home).score;
  };
  assert.ok(score(20) < score(50) && score(50) < score(80));
});

test("a save keeps trust, proposals, councils and activities", () => {
  const city = councilTown();
  city.community.trust = 66;
  councilDay(city);
  city.paintZone(20, 18, 21, 19, "residential");
  proposeRebuild(city, "residential", 20, 18);
  city.community.rebuildHold.set(cellIndex(3, 3), 99);
  const copy = deserialize(JSON.parse(JSON.stringify(serialize(city))));
  assert.equal(copy.community.trust, 66);
  assert.equal(copy.community.councils.size, 1);
  assert.equal(copy.community.activities.length, 1);
  assert.equal(copy.community.rebuilds.length, 1);
  assert.equal(copy.community.rebuildHold.get(cellIndex(3, 3)), 99);
  assert.equal(copy.community.log.length, city.community.log.length);
});
