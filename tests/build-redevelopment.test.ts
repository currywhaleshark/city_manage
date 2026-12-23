import assert from "node:assert/strict";
import test from "node:test";
import { BuildCity, cellIndex } from "../src/build/city";
import { mergeBlock, stepHour, startMerge } from "../src/build/growth";
import { awaitingMayor, joined, requiredMembers, reviewRedevelopment, siteImpact, updateRedevelopment } from "../src/build/redevelopment";
import { proposeRebuild } from "../src/build/community";
import { buildRoad, planRoad } from "../src/build/roads";
import { serialize, deserialize } from "../src/build/save";

function town() {
  const city = new BuildCity();
  city.budget = 10000;
  city.placeRoad(5, 20, 22, 20);
  return city;
}

function application() {
  const city = town();
  const homes = row(city, 6, 19, 6);
  updateRedevelopment(city);
  const site = city.community.redevelopments[0];
  assert.equal(reviewRedevelopment(city, site, "hear").ok, false);
  for (const hour of [33, 57]) {
    city.hours = hour;
    updateRedevelopment(city, true);
  }
  assert.ok(awaitingMayor(site));
  return { city, site, homes };
}

test("the hearing counts each household once, persists and cannot be rerolled", () => {
  const { city, site } = application();
  const before = city.rng.state;
  assert.deepEqual(siteImpact(city, site), { households: 24, buildings: 6, cost: 48 });
  assert.equal(reviewRedevelopment(city, site, "support").ok, false);
  assert.ok(reviewRedevelopment(city, site, "hear").ok);
  const h = site.hearing!;
  assert.equal(h.yes + h.conditional + h.no, h.households);
  assert.ok(h.conditional > 0 && h.no > 0 && h.yes > 0);
  assert.equal(city.rng.state, before);
  const copy = deserialize(JSON.parse(JSON.stringify(serialize(city))));
  const request = copy.community.redevelopments[0];
  assert.equal(reviewRedevelopment(copy, request, "hear").ok, false);
  assert.equal(reviewRedevelopment(copy, request, "direct").ok, false);
  assert.deepEqual(request.hearing, h);
  assert.equal(copy.community.log.filter((e) => e.icon === "🗣️").length, 1);
  assert.equal(copy.community.trust, 50);
  assert.ok(reviewRedevelopment(copy, request, "original").ok);
  assert.equal(copy.community.trust, 48);
  assert.equal(copy.budget, city.budget);
});

test("support reserves current moving costs once, keeps homes and refunds a withdrawn approval", () => {
  const { city, site, homes } = application();
  reviewRedevelopment(city, site, "hear");
  homes[0].occupants++;
  city.budget = 49;
  assert.equal(reviewRedevelopment(city, site, "support").ok, false);
  assert.equal(city.budget, 49);
  assert.equal(city.community.trust, 50);
  city.budget = 100;
  for (const home of homes) home.level = 3;
  assert.ok(mergeBlock(city, homes[0]));
  proposeRebuild(city, "residential", 6, 18);
  proposeRebuild(city, "commercial", 10, 21);
  assert.ok(reviewRedevelopment(city, site, "support").ok);
  assert.equal(awaitingMayor(site), false);
  assert.equal(site.approval?.reserved, 50);
  assert.equal(mergeBlock(city, homes[0]), null);
  assert.equal(site.hearing?.households, 24);
  assert.equal(city.community.rebuilds.length, 1);
  assert.equal(city.community.rebuilds[0].zone, "commercial");
  assert.equal(reviewRedevelopment(city, site, "support").ok, false);
  assert.equal(city.budget, 50);
  assert.equal(city.community.trust, 53);
  assert.deepEqual([...city.lots.values()], homes);
  const copy = deserialize(serialize(city));
  const approved = copy.community.redevelopments[0];
  assert.equal(reviewRedevelopment(copy, approved, "direct").ok, false);
  assert.equal(copy.budget, 50);
  copy.clearArea(6, 19, 6, 19);
  updateRedevelopment(copy);
  updateRedevelopment(copy);
  assert.equal(copy.budget, 100);
  assert.equal(copy.community.redevelopments.length, 0);
});

test("a deferred application returns after two days and direct approval carries a trust penalty", () => {
  const { city, site } = application();
  const funds = city.budget;
  reviewRedevelopment(city, site, "hear");
  assert.ok(reviewRedevelopment(city, site, "defer").ok);
  assert.equal(awaitingMayor(site), false);
  city.hours += 47;
  updateRedevelopment(city, true);
  assert.equal(reviewRedevelopment(city, site, "support").ok, false);
  city.hours++;
  assert.equal(updateRedevelopment(city, true).length, 1);
  assert.equal(site.hearing, undefined);
  assert.ok(awaitingMayor(site));
  assert.ok(reviewRedevelopment(city, site, "direct").ok);
  assert.equal(city.community.trust, 44);
  assert.equal(city.budget, funds);
  assert.equal(reviewRedevelopment(city, site, "defer").ok, false);
});

test("a stale application cannot approve replacement land or withdraw money", () => {
  const { city, site } = application();
  const funds = city.budget;
  reviewRedevelopment(city, site, "hear");
  city.clearArea(6, 18, 6, 19);
  assert.equal(reviewRedevelopment(city, site, "support").ok, false);
  assert.equal(city.budget, funds);
  assert.equal(city.community.trust, 50);
});

test("a formed cooperative from a pre-hearing save can apply, even with only six households", () => {
  const { city } = application();
  const copy = deserialize(JSON.parse(JSON.stringify(serialize(city))));
  for (const lot of copy.lots.values()) lot.occupants = 1;
  const s = copy.community.redevelopments[0];
  for (const id of copy.lots.keys()) s.members[id] = 1;
  copy.community.trust = 100;
  assert.ok(reviewRedevelopment(copy, s, "hear").ok);
  const h = s.hearing!;
  assert.equal(h.households, 6);
  assert.ok(h.yes > 0 && h.no > 0 && h.conditional > 0);
  assert.equal(h.yes + h.no + h.conditional, 6);
});

function row(city: BuildCity, x: number, z: number, length: number) {
  city.paintZone(x, z, x + length - 1, z < 20 ? z - 1 : z + 1, "residential");
  return Array.from({ length }, (_, i) => {
    const lot = city.addLot("residential", x + i, z, 1, 2, 0, 4);
    lot.stage = "built";
    return lot;
  });
}

test("zoning alone starts a resident proposal and a cooperative during normal growth", () => {
  const city = new BuildCity();
  city.placeRoad(5, 20, 24, 20);
  city.paintZone(5, 18, 14, 19, "residential");
  city.paintZone(5, 21, 10, 22, "commercial");
  city.paintZone(17, 18, 23, 19, "industrial");
  const news: string[] = [];
  for (let i = 0; i < 144; i++) news.push(...stepHour(city).news);
  assert.equal(news.filter((n) => n.includes("재개발을 제안")).length, 1);
  assert.equal(news.filter((n) => n.includes("재개발조합을 만들")).length, 1);
  const [site] = city.community.redevelopments;
  assert.ok(site.formed !== null && site.formed > site.since);
  assert.equal(site.cells.length, 20);
  assert.equal(site.formed % 24, 9);
});

test("houses across the street or on a narrow strip do not add up to one site", () => {
  const city = town();
  row(city, 6, 19, 4);
  row(city, 6, 21, 4);
  for (let x = 10; x <= 21; x++) city.addLot("residential", x, 19, 1, 1, 0, 1).stage = "built";
  assert.equal(city.neighbourhoods.areas.length, 1);
  assert.deepEqual(updateRedevelopment(city), []);
  city.paintZone(10, 18, 11, 18, "residential");
  assert.equal(updateRedevelopment(city).length, 1);
  const [site] = city.community.redevelopments;
  assert.equal(site.cells.length, 12);
  assert.equal(site.households, 18);
  assert.ok(!site.cells.includes(cellIndex(12, 19)));
  assert.equal(site.formed, null);
});

test("resident support grows at most once per morning and forms a cooperative without construction", () => {
  const city = town();
  const homes = row(city, 6, 19, 6);
  city.hours = 8;
  stepHour(city);
  const [site] = city.community.redevelopments;
  assert.equal(joined(site), 0);
  const funds = city.budget;
  for (const hour of [33, 57]) {
    city.hours = hour;
    const count = joined(site);
    updateRedevelopment(city, true);
    assert.equal(joined(site), count + 8);
    assert.deepEqual(updateRedevelopment(city, true), []);
    assert.equal(joined(site), count + 8);
    assert.equal(site.formed !== null, joined(site) >= requiredMembers(site.households));
  }
  city.hours = 81;
  assert.deepEqual(updateRedevelopment(city, true), []);
  assert.equal(site.formed, 57);
  assert.equal(joined(site), 16);
  assert.equal(city.community.log.filter((e) => e.text.includes("조합을 만들었어요")).length, 1);
  assert.deepEqual([...city.lots.values()], homes);
  assert.equal(city.budget, funds);
  assert.ok(homes.every((l) => l.stage === "built" && l.occupants === 4));
});

test("trust affects enrolment and a replacement home does not inherit household support", () => {
  const collect = (trust: number) => {
    const city = town();
    city.community.trust = trust;
    const homes = row(city, 6, 19, 6);
    updateRedevelopment(city);
    city.hours = 33;
    updateRedevelopment(city, true);
    return { city, homes, site: city.community.redevelopments[0] };
  };
  const { city, homes, site } = collect(90);
  assert.ok(joined(site) > joined(collect(10).site));
  const home = homes.find((h) => site.members[h.id] > 0)!;
  city.removeLot(home.id);
  const next = city.addLot("residential", home.x, home.z, 1, 2, 0, 4);
  next.stage = "built";
  updateRedevelopment(city);
  assert.equal(site.members[next.id], 0);
  assert.equal(site.members[home.id], undefined);
  next.occupants = 0;
  updateRedevelopment(city);
  assert.equal(city.community.redevelopments.length, 0);
});

test("independent sites keep their own boundaries across expansion, widening and single-building merges", () => {
  const city = town();
  row(city, 6, 19, 6);
  row(city, 6, 21, 6);
  updateRedevelopment(city);
  assert.equal(city.community.redevelopments.length, 2);
  const [north, south] = city.community.redevelopments;
  assert.equal(north.village, south.village);
  assert.notEqual(north.district, south.district);
  row(city, 12, 19, 2);
  updateRedevelopment(city);
  assert.equal(north.cells.length, 12);
  const plan = planRoad(city, { ax: 5, az: 20, bx: 13, bz: 20, width: 2, side: 1 });
  assert.equal(buildRoad(city, plan, "direct"), null);
  updateRedevelopment(city);
  assert.deepEqual(city.community.redevelopments, [north]);
  startMerge(city, "residential", 8, 18);
  updateRedevelopment(city);
  assert.deepEqual(city.community.redevelopments, []);
});

test("a reload preserves membership and the last meeting, older saves can discover sites", () => {
  const city = town();
  row(city, 6, 19, 6);
  updateRedevelopment(city);
  city.hours = 33;
  updateRedevelopment(city, true);
  const saved = serialize(city);
  const restored = deserialize(JSON.parse(JSON.stringify(saved)));
  updateRedevelopment(restored, true);
  assert.deepEqual(restored.community.redevelopments, city.community.redevelopments);
  delete saved.community!.redevelopments;
  const older = deserialize(saved);
  updateRedevelopment(older);
  assert.equal(joined(older.community.redevelopments[0]), 0);
});
