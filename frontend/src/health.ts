/** What the numbers of the Health tab mean and what to do about them. No drawing, no Home Assistant. */
import { plural } from "./logic";
import { usable } from "./signal";
import type { Device, HealthData, Link, Overview, Slot } from "./types";

/** Below this a link between routers exists on paper only. */
const LIVE_LQI = 20;

export interface Loss {
  /** Battery devices that only this router lists: they must look for another one. */
  children: string[];
  /** Routers that no longer reach the coordinator over any known link. */
  cut: string[];
  /** Routers whose best link would be weak, and is not now. */
  weaker: string[];
}

function reached(devices: Device[], links: Link[], without?: string): Set<string> {
  const routers = new Set(devices.filter((d) => d.type !== "EndDevice" && d.ieee !== without).map((d) => d.ieee));
  const next = new Map<string, string[]>();
  for (const { a, b, weak } of links) {
    if (weak < LIVE_LQI || !routers.has(a) || !routers.has(b)) continue;
    next.set(a, [...(next.get(a) ?? []), b]);
    next.set(b, [...(next.get(b) ?? []), a]);
  }
  const found = new Set(devices.filter((d) => d.type === "Coordinator").map((d) => d.ieee));
  for (const ieee of found) for (const other of next.get(ieee) ?? []) found.add(other);
  return found;
}

/** What happens to the others when a router goes away, from the links of the last scan. */
export function lossOf(ieee: string, devices: Device[], links: Link[], weak: number): Loss {
  const byId = new Map(devices.map((d) => [d.ieee, d]));
  const [before, after] = [reached(devices, links), reached(devices, links, ieee)];
  const claimed = new Map<string, string[]>();
  for (const link of links)
    if (link.child && byId.get(link.child)?.type === "EndDevice") claimed.set(link.child, [...(claimed.get(link.child) ?? []), link.a === link.child ? link.b : link.a]);
  const best = (of: string, without?: string): number =>
    Math.max(-1, ...links.filter((l) => (l.a === of || l.b === of) && l.a !== without && l.b !== without && byId.get(l.a === of ? l.b : l.a)?.type !== "EndDevice").map((l) => l.weak));
  const cut = [...before].filter((other) => other !== ieee && !after.has(other));
  return {
    children: [...claimed].filter(([, routers]) => routers.length === 1 && routers[0] === ieee).map(([child]) => child),
    cut,
    weaker: devices.filter((d) => d.type === "Router" && d.ieee !== ieee && !cut.includes(d.ieee) && best(d.ieee) >= weak && best(d.ieee, ieee) < weak).map((d) => d.ieee),
  };
}

export const weightOf = ({ children, cut, weaker }: Loss): number => children.length + 3 * cut.length + weaker.length;

/** The share of the watched time the network was up, in percent; null when nobody watched. */
export function uptime(slots: Slot[]): number | null {
  const [watched, down] = [slots.reduce((sum, s) => sum + s.watched, 0), slots.reduce((sum, s) => sum + s.down, 0)];
  return watched ? (100 * (watched - down)) / watched : null;
}

/** 100 only when it really was up all the time. */
export const percent = (value: number): string => (value >= 100 ? "100 %" : `${(Math.floor(value * 100) / 100).toFixed(value >= 99 ? 2 : 1)} %`);

export const slotState = (slot: Slot): "up" | "part" | "down" | "none" =>
  !slot.watched ? "none" : !slot.down ? "up" : slot.down >= (slot.watched) * 0.5 ? "down" : "part";

export const milliseconds = (ms: number): string => (ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`);

export const perHour = (messages: number, watched: number): number => (watched >= 600 ? (messages * 3600) / watched : 0);

export interface Tip {
  level: "bad" | "warn" | "info";
  title: string;
  text: string;
  /** What to do. */
  todo: string;
  ieee?: string;
  tab?: "devices" | "routers";
}

export const CAUSE_WORD: Record<string, string> = {
  quiet: "No device was heard",
  zigbee2mqtt: "Zigbee2MQTT was offline",
  broker: "No connection to the MQTT broker",
};

const HOUR = 3600;

/** The things worth doing, the most important first. `places`: how many good places for a new router were found. */
export function tipsOf(data: Overview, links: Link[], health: HealthData, places: number): Tip[] {
  const tips: Tip[] = [];
  const { settings, devices } = data;
  const byId = new Map(devices.map((d) => [d.ieee, d]));
  const name = (ieee: string): string => byId.get(ieee)?.name ?? ieee;
  const names = (list: string[], most = 3): string => list.slice(0, most).map(name).join(", ") + (list.length > most ? ` and ${list.length - most} more` : "");

  const recent = health.outages.filter((o) => o.end !== null && o.end > health.now - 7 * 24 * HOUR && o.end - o.start > 60);
  const cause = health.network.cause;
  if (health.network.problem)
    tips.push({
      level: "bad", title: "The whole network is down",
      text: cause === "quiet" ? "No device at all is heard, although Zigbee2MQTT says it is online." : cause === "broker" ? "Home Assistant has no connection to the MQTT broker." : "Zigbee2MQTT is offline.",
      todo: cause === "quiet" ? "Restart Zigbee2MQTT and look at its log. If it stays silent, unplug the Zigbee stick for ten seconds." : cause === "broker" ? "Check that the MQTT broker runs." : "Start Zigbee2MQTT and look at its log.",
    });
  else if (recent.length)
    tips.push({
      level: "warn", title: `The network was down ${recent.length === 1 ? "once" : `${recent.length} times`} this week`,
      text: `${CAUSE_WORD[recent[0].cause] ?? "Down"} the last time.`,
      todo: "Look at Zigbee2MQTT's log at that time. After an update of the stick's firmware, check that devices answer again.",
    });

  const total = health.talk.reduce((sum, row) => sum + row.messages, 0);
  if (health.watched >= 6 * HOUR && total) {
    const loud = health.talk.filter((row) => perHour(row.messages, health.watched) >= 600 && row.messages >= total * 0.15);
    if (loud.length) {
      const part = Math.round((100 * loud.reduce((sum, row) => sum + row.messages, 0)) / total);
      tips.push({
        level: part >= 50 ? "warn" : "info", title: `${loud.length === 1 ? "One device sends" : `${loud.length} devices send`} ${part} % of all messages`, ieee: loud[0].ieee, tab: "devices",
        text: `${names(loud.map((row) => row.ieee))}: ${loud.map((row) => Math.round(perHour(row.messages, health.watched)).toLocaleString("en")).slice(0, 3).join(", ")} messages an hour. Each one takes time on the air, at the routers on its way too.`,
        todo: "Look in Zigbee2MQTT for a reporting interval or a switch for the value it repeats. Many presence sensors repeat a distance every second and have no such setting: then only another device or another firmware helps. A filter in Zigbee2MQTT hides the messages but does not stop them.",
      });
    }
  }

  const routers = data.unknown.filter((u) => u.router !== false && u.heard.length > 1 && u.heard[0].lqi >= settings.lqi_weak);
  if (routers.length)
    tips.push({
      level: "warn", title: `${plural(routers.length, "unknown router")} in your network`, tab: "routers",
      text: `Heard well by ${plural(routers[0].heard.length, "router")}, best by ${name(routers[0].heard[0].ieee)}. Zigbee2MQTT does not know it, but your devices may send their messages over it.`,
      todo: "Find it near the devices that hear it: often an old switch, plug or lamp that still has power. Pair it again or take its power away.",
    });

  const switched = devices
    .filter((d) => d.wall_off && d.type === "Router")
    .map((d) => ({ d, loss: lossOf(d.ieee, devices, links, settings.lqi_weak) }))
    .filter(({ loss }) => weightOf(loss));
  if (switched.length)
    tips.push({
      level: "warn", title: `${plural(switched.length, "router")} that people switch off carry others`, ieee: switched[0].d.ieee, tab: "routers",
      text: `${names(switched.map(({ d }) => d.ieee))}. Every time the switch is used, ${plural(switched.reduce((sum, { loss }) => sum + loss.children.length + loss.cut.length, 0), "device")} must find another way.`,
      todo: "Keep their power on, for example with a wireless button in place of the switch, or put a plug with a router nearby.",
    });

  const silent = devices.filter((d) => d.type === "Router" && d.answered === false && d.joined !== false && !d.wall_off);
  if (silent.length)
    tips.push({
      level: "warn", title: `${plural(silent.length, "router")} did not answer the last scan`, ieee: silent[0].ieee,
      text: names(silent.map((d) => d.ieee), 5),
      todo: "Check the power first. If a router is switched off on purpose, mark it on its card on the map. One that is gone for good is best removed in Zigbee2MQTT.",
    });

  const drops = health.drops.map((row) => ({ ...row, week: row.days.slice(-7).reduce((sum, n) => sum + n, 0) })).filter((row) => row.week >= 3 && !byId.get(row.ieee)?.wall_off);
  if (drops.length)
    tips.push({
      level: "warn", title: `${plural(drops.length, "device")} keep dropping out`.replace("1 device keep", "1 device keeps"), ieee: drops[0].ieee, tab: "devices",
      text: `${names(drops.map((row) => row.ieee))}: ${drops.slice(0, 3).map((row) => row.week).join(", ")} times this week.`,
      todo: "For a battery device: a new battery, then its signal. For a mains device: is it switched off somewhere?",
    });

  const failing = health.commands.filter((row) => row.failed >= 3 && row.failed >= 0.03 * row.commands).sort((a, b) => b.failed - a.failed);
  if (failing.length)
    tips.push({
      level: "warn", title: `Commands to ${plural(failing.length, "device")} fail`, ieee: failing[0].ieee, tab: "devices",
      text: `${names(failing.map((row) => row.ieee))}: ${failing.slice(0, 3).map((row) => `${row.failed} of ${Math.max(row.commands, row.failed)}`).join(", ")} this week.`,
      todo: "Look at their links on the map first. If the signal is good, the router between may be the problem: see which one they use.",
    });
  const slow = health.commands.filter((row) => row.slow >= 3 && row.slow >= 0.1 * row.answered && !failing.some((f) => f.ieee === row.ieee));
  if (slow.length)
    tips.push({
      level: "info", title: `${plural(slow.length, "device")} often answer late`.replace("1 device often answer", "1 device often answers"), ieee: slow[0].ieee, tab: "devices",
      text: `${names(slow.map((row) => row.ieee))}: some answers took more than 2 seconds.`,
      todo: "Compare with the most talkative devices and the weak links on the way.",
    });

  const weak = devices.filter((d) => d.best !== null && d.best < settings.lqi_weak && d.online !== false && d.joined !== false);
  if (weak.length)
    tips.push({
      level: "info", title: `${plural(weak.length, "device")} with a weak best link`, ieee: weak[0].ieee, tab: "routers",
      text: names(weak.map((d) => d.ieee)),
      todo: places ? "A router nearby helps. The Routers tab shows where one would help most." : "A router nearby helps: a mains plug or lamp that passes messages on.",
    });

  const single = devices
    .filter((d) => d.type === "Router" && !d.wall_off && usable(d))
    .map((d) => ({ d, loss: lossOf(d.ieee, devices, links, settings.lqi_weak) }))
    .filter(({ loss }) => loss.cut.length)
    .sort((a, b) => b.loss.cut.length - a.loss.cut.length);
  if (single.length)
    tips.push({
      level: "info", title: `${single[0].d.name} is a single point of failure`, ieee: single[0].d.ieee, tab: "routers",
      text: `Without it ${plural(single[0].loss.cut.length, "router")} would have no known way to the coordinator: ${names(single[0].loss.cut)}.`,
      todo: "A second router near it gives them another way.",
    });
  const rank = { bad: 0, warn: 1, info: 2 };
  return tips.sort((a, b) => rank[a.level] - rank[b.level]);
}
