import assert from "node:assert/strict";
import { test } from "node:test";
import { load } from "./load.mjs";

const H = await load("health");
const settings = { lqi_weak: 50, lqi_good: 100 };
const device = (ieee, type = "Router", more = {}) => ({ ieee, name: ieee, type, position: null, online: true, joined: true, answered: type === "EndDevice" ? null : true, best: 120, links: 1, ...more });
const link = (a, b, weak, child = null) => ({ a, b, ab: weak, ba: weak, ra: 0, rb: 0, child, weak });
const devices = [device("hub", "Coordinator"), device("near"), device("far"), device("other"), device("s1", "EndDevice"), device("s2", "EndDevice")];
const links = [link("hub", "near", 150), link("near", "far", 90), link("hub", "other", 60), link("near", "other", 120), link("far", "s1", 100, "s1"), link("near", "s2", 80, "s2"), link("hub", "s2", 40, "s2"), link("hub", "far", 5)];
const health = (more = {}) => ({ now: 1e9, watched: 7 * 86400, network: { problem: false, cause: null, since: null, limit: 600 }, strips: {}, outages: [], source: "messages", talk: [], commands: [], hours: [], drops: [], ...more });
const data = (more = {}) => ({ settings, devices, unknown: [], ...more });

test("what others lose without a router", () => {
  // The far router hangs on the near one; a link of 5 to the hub is none.
  assert.deepEqual(H.lossOf("near", devices, links, 50), { children: [], cut: ["far"], weaker: [] });
  assert.deepEqual(H.lossOf("far", devices, links, 50).children, ["s1"]); // s2 has two routers that list it
  assert.equal(H.weightOf(H.lossOf("other", devices, links, 50)), 0);
  assert.deepEqual(H.lossOf("near", devices, [link("hub", "other", 40), link("near", "other", 120), link("hub", "near", 90)], 50).weaker, ["other"]);
});

test("uptime counts only what was watched", () => {
  const slot = (watched, down) => ({ start: 0, end: 3600, watched, down });
  assert.equal(H.uptime([slot(3600, 0), slot(0, 0), slot(3600, 1800)]), 75);
  assert.equal(H.uptime([slot(0, 0)]), null);
  assert.deepEqual([slot(0, 0), slot(10, 0), slot(10, 2), slot(10, 8)].map(H.slotState), ["none", "up", "part", "down"]);
  assert.deepEqual([100, 99.999, 97.25].map(H.percent), ["100 %", "99.99 %", "97.3 %"]);
});

test("a quiet home gives no advice", () => assert.deepEqual(H.tipsOf(data({ devices: devices.slice(0, 2), links }), [link("hub", "near", 150)], health(), 0), []));

test("the advice, the worst first", () => {
  const talk = [{ ieee: "near", messages: 200_000 }, { ieee: "far", messages: 1000 }];
  const tips = H.tipsOf(
    data({ unknown: [{ ieee: "0x1", router: true, maker: "NXP", heard: [{ ieee: "near", lqi: 170 }, { ieee: "far", lqi: 60 }] }], devices: devices.map((d) => (d.ieee === "far" ? { ...d, wall_off: true } : d)) }),
    links,
    health({
      talk, network: { problem: true, cause: "quiet", since: 1, limit: 600 },
      drops: [{ ieee: "s1", last: 1, days: [...Array(13).fill(0), 3] }],
      commands: [{ ieee: "other", commands: 50, failed: 5, answered: 45, slow: 0, answer_ms: 200 }],
    }),
    1,
  );
  const titles = tips.map((t) => t.title);
  assert.equal(titles[0], "The whole network is down");
  for (const part of ["One device sends 100 % of all messages", "1 unknown router in your network", "1 router that people switch off", "1 device keeps dropping out", "Commands to 1 device fail", "near is a single point of failure"])
    assert.ok(titles.some((t) => t.includes(part)), `${part} in ${titles.join(" | ")}`);
  assert.ok(tips.every((t) => t.text && t.todo));
});

test("too little listening gives no verdict about traffic", () => {
  const talk = [{ ieee: "near", messages: 5000 }];
  assert.ok(!H.tipsOf(data(), links, health({ talk, watched: 3600 }), 0).some((t) => t.title.includes("messages")));
});
