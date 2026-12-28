/** Health: is the network up, what to do about it, who loads it, which routers matter, and what a change brought. */
import { css, html, nothing, type PropertyValues } from "lit";
import { mdiAlert, mdiAlertCircleOutline, mdiChartLine, mdiCheckCircle, mdiCheckCircleOutline, mdiDeleteOutline, mdiFlagPlusOutline, mdiHelpCircleOutline, mdiInformationOutline, mdiTable } from "@mdi/js";
import { Area, place } from "./area";
import type { ChartPoint } from "./chart";
import { CAUSE_WORD, lossOf, milliseconds, percent, perHour, tipsOf, uptime, weightOf, type Loss } from "./health";
import { ago, duration, plural } from "./logic";
import { basis, placesList, unknownList } from "./signal-view";
import { shared } from "./styles";
import type { HealthData, Mark, MarkSide, Slot } from "./types";
import { errorText, fire, group, help, icon, note, seg, subTabs, toast } from "./ui";

type Tab = "now" | "devices" | "routers" | "marks";
type Range = keyof HealthData["strips"];
const RANGES: (readonly [Range, string])[] = [["day", "24 hours"], ["week", "7 days"], ["month", "30 days"], ["quarter", "90 days"]];
const LEVEL = { bad: mdiAlert, warn: mdiAlertCircleOutline, info: mdiInformationOutline } as const;
const SHORT = 8;

export class HealthArea extends Area {
  static override properties = {
    ...Area.properties,
    tab: { state: true },
    range: { state: true },
    marks: { state: true },
    tables: { state: true },
    all: { state: true },
    asked: { state: true },
  };
  tab: Tab = (place.tab as Tab) || "now";
  range: Range = "week";
  marks: Mark[] | null = null;
  tables: Set<string> = new Set();
  /** The lists shown in full. */
  all: Set<string> = new Set();
  /** Counts the answers, to draw again. */
  asked = 0;
  private loaded = 0;
  private seen = "";

  static override styles = [
    shared,
    css`
      :host { display: block; padding: 16px 28px 28px; max-width: 1240px; margin: 0 auto; }
      :host([narrow]) { padding: 10px 12px 24px; }
      .cols { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(420px, 100%), 1fr)); gap: 0 16px; align-items: start; }
      .state { display: flex; align-items: center; gap: 14px; flex-wrap: wrap; padding: 4px 0 14px; }
      .state .big { display: flex; align-items: center; gap: 10px; flex: 1; min-width: 220px; }
      .state .big > svg { color: var(--success-color, #43a047); }
      .state .big.bad > svg { color: var(--error-color); }
      .state .big.off > svg { color: var(--t2); }
      .state b { font-size: 22px; font-weight: 400; display: block; line-height: 1.25; }
      .state .pc { text-align: right; }
      :host([narrow]) .state .pc { text-align: left; }
      .bar { margin: 8px 0 10px; }
      .tips { display: flex; flex-direction: column; }
      .tip { display: flex; gap: 12px; padding: 12px 0; }
      .tip + .tip { border-top: 1px solid var(--line); }
      .tip > svg { color: var(--t2); margin-top: 1px; }
      .tip.bad > svg { color: var(--error-color); }
      .tip.warn > svg { color: var(--warning-color, #ffa600); }
      .tip .im { flex: 1; min-width: 0; }
      .tip b { font-weight: 500; font-size: 15px; display: block; overflow-wrap: anywhere; }
      .tip p { color: var(--t2); font-size: 13px; margin-top: 2px; overflow-wrap: anywhere; }
      .tip p.do { color: var(--primary-text-color); }
      .tip .btn { align-self: center; }
      :host([narrow]) .tip { flex-wrap: wrap; }
      :host([narrow]) .tip .im { flex-basis: calc(100% - 36px); }
      :host([narrow]) .tip .btn { margin-left: 36px; }
      .talk { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 2px 12px; width: 100%; }
      .talk .track { grid-column: 1 / -1; height: 8px; border-radius: 4px; background: var(--ctl); overflow: hidden; }
      .talk .track i { display: block; height: 100%; min-width: 3px; background: var(--primary-color); border-radius: 0 4px 4px 0; }
      .talk .num { font-size: 13px; color: var(--t2); white-space: nowrap; }
      .cells { display: flex; gap: 2px; flex: none; }
      .cells i { width: 15px; height: 20px; border-radius: 3px; background: var(--ctl); font: 500 10px/20px inherit; font-style: normal; font-size: 10px; line-height: 20px; text-align: center; font-variant-numeric: tabular-nums; }
      .cells i.on { background: color-mix(in srgb, var(--warning-color, #ffa600) 45%, transparent); }
      .cells i.much { background: color-mix(in srgb, var(--error-color) 60%, transparent); }
      :host([narrow]) .cells i { width: 11px; }
      :host([narrow]) .cells i:nth-child(-n+7) { display: none; }
      .item.off { cursor: default; }
      .marks td { white-space: nowrap; }
      .marks td:first-child { white-space: normal; width: 100%; }
      .better { color: var(--primary-text-color); font-weight: 500; }
      .add { margin-left: auto; }
      .ah { display: flex; align-items: flex-start; gap: 12px; }
      .ah > span { flex: 1; min-width: 0; }
    `,
  ];

  protected override willUpdate(changed: PropertyValues): void {
    super.willUpdate(changed);
    const { network } = this.data.status;
    const now = `${network.problem} ${network.since} ${this.data.scan?.id} ${this.tab}`;
    if (now === this.seen && Date.now() - this.loaded < 55_000) return;
    this.seen = now;
    this.loaded = Date.now();
    void this.load();
  }

  private async load(): Promise<void> {
    try {
      if (this.tab === "marks") this.marks = await this.store.ask<Mark[]>("marks");
      this.store.health = await this.store.ask<HealthData>("health");
      this.asked++;
    } catch (err) {
      toast(this, errorText(err));
    }
  }

  protected override render() {
    const { health } = this.store;
    return html`<div class="ah"><span><h2>Health</h2><p>${this.data.scan ? `From the scan of ${this.store.when(this.data.scan.at)} and everything heard since` : "Some of it needs a first scan"}</p></span></div>
      ${subTabs<Tab>([["now", "Overview"], ["devices", "Devices"], ["routers", "Routers"], ["marks", "Before and after"]], this.tab, (tab) => (this.tab = tab))}
      ${!health ? html`<div class="empty">Loading</div>` : { now: () => this.nowTab(health), devices: () => this.devicesTab(health), routers: () => this.routersTab(), marks: () => this.marksTab() }[this.tab]()}`;
  }

  private go = (ieee: string) => () => fire(this, "zmap-go", { area: "map", ieee });

  /** The first rows of a long list, and a button for the rest. */
  private some<T>(key: string, rows: T[], draw: (row: T) => unknown) {
    const open = this.all.has(key);
    return html`<div class="list">${(open ? rows : rows.slice(0, SHORT)).map(draw)}</div>
      ${rows.length > SHORT ? html`<div class="btns"><button class="btn" @click=${() => { const next = new Set(this.all); if (!next.delete(key)) next.add(key); this.all = next; }}>${open ? "Show fewer" : `Show all ${rows.length}`}</button></div>` : nothing}`;
  }

  // ----------------------------------------------------------------------- overview

  private nowTab(health: HealthData) {
    const tips = tipsOf(this.data, this.store.links, health, 1);
    return html`${this.networkGroup(health)}
      ${group("What to do", tips.length
        ? html`<div class="tips">${tips.map((tip) => html`<div class="tip ${tip.level}">${icon(LEVEL[tip.level], 24)}
            <span class="im"><b>${tip.title}</b><p>${tip.text}</p><p class="do">${tip.todo}</p></span>
            ${tip.tab ? html`<button class="btn" @click=${() => (this.tab = tip.tab!)}>Details</button>` : tip.ieee ? html`<button class="btn" @click=${this.go(tip.ieee)}>Show</button>` : nothing}</div>`)}</div>`
        : html`<div class="note">${icon(mdiCheckCircleOutline, 18)}<span>Nothing to do. ${health.watched < 24 * 3600 ? "Some advice needs a day or more of listening first." : ""}</span></div>`,
        { sub: tips.length ? "The most important first" : nothing })}
      <div class="cols">${this.charts(health)}</div>`;
  }

  private networkGroup(health: HealthData) {
    const { problem, cause, since, limit } = this.data.status.network;
    const slots = health.strips[this.range];
    const up = uptime(slots);
    const last = health.outages.find((o) => o.end !== null);
    const long = this.range === "month" || this.range === "quarter";
    const label = (slot: Slot): string =>
      long ? this.store.when(slot.start * 1000, "day") : `${this.store.when(slot.start * 1000)}`;
    const word = problem === null ? "Not known yet" : problem ? "Down" : "Up";
    const text = problem && since !== null
      ? `${cause === "quiet" ? "No device is heard" : cause === "broker" ? "No connection to the MQTT broker" : "Zigbee2MQTT is offline"}, since ${this.store.when(since * 1000)} (${duration(health.now - since)})`
      : problem === null ? "Waiting for Zigbee2MQTT" : last ? `Since ${this.store.when(last.end! * 1000)}` : "No outage seen so far";
    return group("Network", html`
      <div class="state">
        <span class="big ${problem ? "bad" : problem === null ? "off" : ""}">${icon(problem ? mdiAlert : problem === null ? mdiHelpCircleOutline : mdiCheckCircle, 36)}<span><b>${word}</b><span class="sm muted">${text}</span></span></span>
        <span class="pc"><b class="num">${up === null ? "–" : percent(up)}</b><span class="sm muted">up in the last ${RANGES.find(([key]) => key === this.range)![1]}</span></span>
      </div>
      <zmap-strip .slots=${slots} .label=${label}></zmap-strip>
      <div class="btns">${seg("Time", RANGES, this.range, (range) => (this.range = range))}</div>
      ${health.outages.length
        ? html`<div class="tablewrap"><table><tr><th>Down</th><th>Why</th><th class="r">For</th></tr>
            ${(this.all.has("outages") ? health.outages : health.outages.slice(0, 3)).map((o) => html`<tr><td>${this.store.when(o.start * 1000)}</td><td>${CAUSE_WORD[o.cause] ?? o.cause}</td><td class="r">${o.end === null ? "still down" : duration(o.end - o.start)}</td></tr>`)}</table></div>
            ${health.outages.length > 3 && !this.all.has("outages") ? html`<div class="btns"><button class="btn" @click=${() => (this.all = new Set([...this.all, "outages"]))}>Show all ${health.outages.length}</button></div>` : nothing}`
        : nothing}`,
      { help: "uptime", sub: html`Counts as down after ${plural(Math.round(limit / 60), "minute")} without any message ${help("quiet")}` });
  }

  private tableButton(key: string) {
    const on = this.tables.has(key);
    return html`<button class="ico" aria-label=${on ? "Show the chart" : "Show the numbers"} @click=${() => {
      const next = new Set(this.tables);
      if (!next.delete(key)) next.add(key);
      this.tables = next;
    }}>${icon(on ? mdiChartLine : mdiTable, 18)}</button>`;
  }

  private charts(health: HealthData) {
    const traffic: ChartPoint[] = health.hours.slice(0, -1).map((h) => ({ t: h.at * 1000, value: h.messages, label: this.store.when(h.at * 1000) }));
    // Few commands an hour: six hours together say more.
    const blocks = new Map<number, { n: number; ms: number; failed: number; watched: boolean }>();
    for (const h of health.hours) {
      const key = Math.floor(h.at / 21600) * 21600;
      const block = blocks.get(key) ?? { n: 0, ms: 0, failed: 0, watched: false };
      blocks.set(key, { n: block.n + h.answered, ms: block.ms + h.answer_ms, failed: block.failed + h.failed, watched: block.watched || h.messages !== null });
    }
    const points = (value: (b: { n: number; ms: number; failed: number; watched: boolean }) => number | null): ChartPoint[] =>
      [...blocks].map(([at, b]) => ({ t: at * 1000, value: value(b), label: this.store.when(at * 1000) }));
    const chart = (key: string, name: string, data: ChartPoint[], sub: string, helpId: "talk" | "answer", unit = "") =>
      group(name, html`<zmap-chart .points=${data} .name=${name} .unit=${unit} .table=${this.tables.has(key)}></zmap-chart>`, { help: helpId, sub, actions: this.tableButton(key) });
    return [
      chart("traffic", "Messages per hour", traffic, "All devices together, last 7 days", "talk"),
      chart("answer", "Answer time", points((b) => (b.n ? Math.round(b.ms / b.n) : null)), "Average of each 6 hours, in milliseconds", "answer", " ms"),
      chart("failed", "Failed commands", points((b) => (b.watched ? b.failed : null)), "In each 6 hours", "answer"),
    ];
  }

  // ----------------------------------------------------------------------- devices

  private devicesTab(health: HealthData) {
    const total = health.talk.reduce((sum, row) => sum + row.messages, 0);
    const most = health.talk[0]?.messages ?? 1;
    const commands = [...health.commands].sort((a, b) => b.failed - a.failed || b.slow - a.slow || (b.answer_ms ?? 0) - (a.answer_ms ?? 0));
    return html`<div class="cols"><div>
      ${group("Most talkative devices", health.talk.length && health.watched >= 600
        ? this.some("talk", health.talk, (row) => {
            const share = (100 * row.messages) / total;
            const rate = perHour(row.messages, health.watched);
            return html`<button class="item" @click=${this.go(row.ieee)}><span class="talk"><span class="in">${this.store.name(row.ieee)}</span>
              <span class="num">${rate < 1 ? "under 1" : Math.round(rate).toLocaleString("en")} an hour, ${share < 1 ? "under 1" : Math.round(share)} %</span>
              <span class="track"><i style="width:${((100 * row.messages) / most).toFixed(1)}%"></i></span></span></button>`;
          })
        : html`<div class="empty">Listening. The first numbers come after about 20 minutes.</div>`,
        { help: "talk", sub: `Last 7 days${health.source === "heard" && health.talk.length ? ". Counted over MQTT, because Zigbee2MQTT sends no health report" : ""}` })}
    </div><div>
      ${group("Devices that drop out", health.drops.length
        ? this.some("drops", health.drops, (row) => html`<button class="item" @click=${this.go(row.ieee)}><span class="im"><span class="in">${this.store.name(row.ieee)}</span>
              <span class="is">${plural(row.days.reduce((sum, n) => sum + n, 0), "time")}, last ${ago(row.last * 1000, Date.now())}</span></span>
              <span class="cells" role="img" aria-label=${`Per day: ${row.days.join(", ")}`}>${row.days.map((n) => html`<i class=${n > 2 ? "much" : n ? "on" : ""}>${n || nothing}</i>`)}</span></button>`)
        : html`<div class="note">${icon(mdiCheckCircleOutline, 18)}<span>No device went offline by itself.</span></div>`,
        { help: "drops", sub: health.drops.length ? `Each box is a day, today is on the right` : nothing })}
      ${group("Commands", commands.length
        ? html`<div class="tablewrap"><table><tr><th>Device</th><th class="r">Sent</th><th class="r">Failed</th><th class="r">Over 2 s</th><th class="r">Typical</th></tr>
            ${(this.all.has("commands") ? commands : commands.slice(0, SHORT)).map((row) => html`<tr><td class="wrap">${this.store.name(row.ieee)}</td><td class="r">${row.commands}</td><td class="r">${row.failed || "–"}</td><td class="r">${row.slow || "–"}</td><td class="r">${row.answer_ms === null ? "–" : milliseconds(row.answer_ms)}</td></tr>`)}</table></div>
            ${commands.length > SHORT && !this.all.has("commands") ? html`<div class="btns"><button class="btn" @click=${() => (this.all = new Set([...this.all, "commands"]))}>Show all ${commands.length}</button></div>` : nothing}`
        : html`<div class="empty">No command was sent since this began to listen.</div>`, { help: "answer", sub: "Last 7 days, the worst first" })}
    </div></div>`;
  }

  // ----------------------------------------------------------------------- routers

  private lossText({ children, cut, weaker }: Loss): string {
    return [
      children.length ? `${plural(children.length, "battery device")} must find another router` : "",
      cut.length ? `${plural(cut.length, "router")} cut off` : "",
      weaker.length ? `${plural(weaker.length, "router")} with only a weak link left` : "",
    ].filter(Boolean).join(", ");
  }

  private routersTab() {
    const { devices, floors, unknown, settings } = this.data;
    if (!this.data.scan) return html`<div class="empty">This needs a scan.</div>`;
    const { links } = this.store;
    const rows = devices
      .filter((d) => d.type === "Router" && d.joined !== false)
      .map((d) => ({ d, loss: lossOf(d.ieee, devices, links, settings.lqi_weak) }))
      .filter(({ loss }) => weightOf(loss))
      .sort((a, b) => weightOf(b.loss) - weightOf(a.loss));
    const estimate = this.store.fields();
    const found = estimate ? floors.flatMap((floor) => {
      const field = estimate.fields.get(floor.id);
      const places = field ? this.store.newPlaces(field) : [];
      return places.length ? [{ floor, places }] : [];
    }) : [];
    return html`<div class="cols"><div>
      ${group("If a router goes away", rows.length
        ? this.some("routers", rows, ({ d, loss }) => html`<button class="item" @click=${this.go(d.ieee)}><span class="im"><span class="in">${d.name}</span><span class="is">${this.lossText(loss)}</span></span>
            ${d.wall_off ? html`<span class="chip warn">Switched off at the wall</span>` : nothing}</button>`)
        : html`<div class="note">${icon(mdiCheckCircleOutline, 18)}<span>No other device depends on a single router.</span></div>`,
        { help: "matter", sub: rows.length ? "What others would lose. Tap a router to mark one that people switch off." : nothing })}
    </div><div>
      ${group("Where a new router would help", !estimate
        ? html`<div class="empty">Looking at your plans</div>`
        : !estimate.fields.size
          ? html`<div class="empty">This needs a floor plan with a scale and your devices on it.</div>`
          : found.length
            ? found.map(({ floor, places }) => html`${floors.length > 1 ? html`<p class="sm muted" style="padding-top:6px">${floor.name}</p>` : nothing}${placesList(this.store, floor, places, () => { this.store.keep({ floor: floor.id, layer: "signal" }); fire(this, "zmap-go", { area: "map" }); })}`)
            : html`<div class="note">${icon(mdiCheckCircleOutline, 18)}<span>No place was found where a new router would change much.</span></div>`,
        { help: "place", sub: estimate?.fields.size ? `An estimate. ${basis(estimate.model)}` : nothing })}
      ${unknown.length ? group("Unknown devices", unknownList(this.store, this), { help: "unknown", sub: "Your routers hear them, Zigbee2MQTT does not know them" }) : nothing}
    </div></div>`;
  }

  // ----------------------------------------------------------------------- before and after

  private async addMark(): Promise<void> {
    const text = await new Promise<string | null>((resolve) => fire(this, "zmap-dialog", {
      title: "What did you change?", text: "The time is now. The numbers before and after are compared from here on.", label: "Name", value: "", ok: "Set the mark", resolve,
    }));
    if (text && (await this.store.change("mark/add", { text }))) void this.load();
  }

  private async deleteMark(mark: Mark): Promise<void> {
    const ok = await new Promise((resolve) => fire(this, "zmap-dialog", {
      title: `Delete the mark ${mark.text}?`, text: "The measurements themselves stay.", ok: "Delete", bad: true, resolve: (v: string | null) => resolve(v !== null),
    }));
    if (ok && (await this.store.change("mark/delete", { mark: mark.id }))) void this.load();
  }

  private marksTab() {
    const { marks } = this;
    return html`${this.store.admin ? html`<div class="btns" style="padding-top:0"><button class="btn pri" @click=${() => void this.addMark()}>${icon(mdiFlagPlusOutline, 18)}Set a mark now</button>${help("marks")}</div>` : nothing}
      ${marks === null ? nothing : !marks.length
        ? html`<section class="grp"><div class="empty">${icon(mdiFlagPlusOutline, 40)}<h3>Did it help?</h3><p>Set a mark each time you change something in the network, such as a new router or another channel. Here you then see the numbers before and after it.</p></div></section>`
        : html`<div class="cols">${marks.map((mark) => this.markGroup(mark))}</div>`}`;
  }

  private markGroup(mark: Mark) {
    const { before, after } = mark;
    const span = (side: MarkSide): string => (side.watched >= 48 * 3600 ? plural(Math.round(side.watched / 86400), "day") : plural(Math.round(side.watched / 3600), "hour"));
    const ready = before.watched >= mark.enough && after.watched >= mark.enough;
    const show = (value: number | null, unit = ""): string => (value === null ? "–" : `${value.toLocaleString("en")}${unit}`);
    // The least change that is not just chance: a share, and a step.
    const rows: [string, number | null, number | null, string, number, ((v: number) => string)?][] = [
      ["Messages an hour", before.per_hour, after.per_hour, "", 20],
      ["Dropouts a day", before.drops, after.drops, "", 1],
      ["Failed commands", before.failed, after.failed, " %", 1],
      ["Answer time", before.answer_ms, after.answer_ms, "", 50, milliseconds],
      ["Answers over 2 seconds", before.slow, after.slow, " %", 2],
      ["Devices with a weak link", before.weak_devices, after.weak_devices, "", 1],
      ["Routers that did not answer", before.silent_routers, after.silent_routers, "", 1],
      ["Network down", before.watched ? before.down : null, after.watched ? after.down : null, "", 60, duration],
    ];
    const verdict = (a: number | null, b: number | null, least: number) =>
      a === null || b === null || !ready ? nothing : Math.abs(a - b) < Math.max(least, 0.15 * Math.max(a, b)) ? html`<span class="muted">Same</span>` : b < a ? html`<span class="better">Better</span>` : html`<span class="chip warn">Worse</span>`;
    return group(mark.text, html`${ready ? nothing : note(mdiInformationOutline, after.watched < mark.enough ? "Too early to compare. Look again after some hours." : "Too little was measured before this mark to compare.")}
      <div class="tablewrap"><table class="marks"><tr><th></th><th class="r">${span(before)} before</th><th class="r">${span(after)} after</th><th></th></tr>
        ${rows.map(([name, a, b, unit, least, word]) => html`<tr><td>${name}</td><td class="r">${word && a !== null ? word(a) : show(a, unit)}</td><td class="r">${word && b !== null ? word(b) : show(b, unit)}</td><td>${verdict(a, b, least)}</td></tr>`)}</table></div>`,
      { sub: this.store.when(mark.at * 1000), actions: this.store.admin ? html`<button class="ico" aria-label="Delete this mark" @click=${() => void this.deleteMark(mark)}>${icon(mdiDeleteOutline, 20)}</button>` : nothing });
  }
}
