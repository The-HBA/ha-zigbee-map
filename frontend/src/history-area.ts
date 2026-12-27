/** History: every kept scan, the numbers over time, and two days side by side. */
import { css, html, nothing, type PropertyValues } from "lit";
import { mdiAlertCircleOutline, mdiChartLine, mdiCompareHorizontal, mdiMapOutline, mdiTable } from "@mdi/js";
import { Area, place } from "./area";
import type { ChartPoint } from "./chart";
import { duration, plural, quality, TRIGGER_WORD } from "./logic";
import { shared } from "./styles";
import type { Comparison, History, OldScan, Summary, TrendDay } from "./types";
import { errorText, fire, group, icon, select, subTabs, swatch, toast } from "./ui";
import type { HelpId } from "./help";

type Tab = "time" | "compare" | "device" | "scans";

const CHARTS: { key: keyof Summary; name: string; help: HelpId }[] = [
  { key: "weak_devices", name: "Devices with a weak link", help: "weakDevices" },
  { key: "silent_routers", name: "Routers that did not answer", help: "silent" },
  { key: "links", name: "Links", help: "links" },
  { key: "devices", name: "Devices", help: "links" },
];

export class HistoryArea extends Area {
  static override properties = {
    ...Area.properties,
    tab: { state: true },
    history: { state: true },
    from: { state: true },
    until: { state: true },
    result: { state: true },
    device: { state: true },
    trend: { state: true },
    tables: { state: true },
    more: { state: true },
  };
  tab: Tab = (place.tab as Tab) || "time";
  history: History | null = null;
  from = "";
  until = "";
  result: Comparison | null = null;
  device = "";
  trend: TrendDay[] | null = null;
  tables: Set<string> = new Set();
  more = 30;
  private known: number | null | undefined;

  static override styles = [
    shared,
    css`
      :host { display: block; padding: 16px 28px 28px; max-width: 1240px; margin: 0 auto; }
      :host([narrow]) { padding: 10px 12px 24px; }
      .charts { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(420px, 100%), 1fr)); gap: 0 16px; }
      .pair { display: grid; grid-template-columns: 1fr auto 1fr; gap: 12px; align-items: end; }
      .pair label { display: flex; flex-direction: column; gap: 4px; font-size: 12px; color: var(--t2); min-width: 0; }
      .pair .sel { color: var(--primary-text-color); font-size: 14px; width: 100%; }
      .pair svg { margin-bottom: 6px; color: var(--t2); }
      :host([narrow]) .pair { grid-template-columns: 1fr; }
      :host([narrow]) .pair > svg { display: none; }
      .sum { font-size: 15px; padding: 12px 0 4px; }
      .cols { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(420px, 100%), 1fr)); gap: 0 16px; align-items: start; }
      .delta { display: inline-flex; gap: 8px; align-items: center; white-space: nowrap; }
      :host([narrow]) .wide { display: none; }
      td .btn { min-height: 32px; padding: 0 10px; }
    `,
  ];

  protected override willUpdate(changed: PropertyValues): void {
    super.willUpdate(changed);
    const scan = this.data.scan?.id ?? null;
    const failed = this.data.status.failure?.at;
    if (this.history === null || scan !== this.known) {
      this.known = scan;
      void this.load();
    } else if (failed && failed !== this.history.failures[0]?.at && this.history.failures.length) void this.load();
  }

  private async load(): Promise<void> {
    try {
      const history = await this.store.ask<History>("history");
      this.history = history;
      const { scans, days } = history;
      if (!this.until && scans.length) this.until = `scan:${scans[0].id}`;
      if (!this.from && scans.length > 1) this.from = `scan:${scans[Math.min(scans.length - 1, 7)].id}`;
      else if (!this.from && days.length) this.from = `day:${days[days.length - 1]}`;
    } catch (err) {
      toast(this, errorText(err));
    }
  }

  protected override render() {
    const history = this.history;
    return html`<div class="ah"><h2>History</h2><p>${history ? `${plural(history.scans.length, "scan")} kept, daily summaries of ${plural(history.days.length, "day")}` : "Loading"}</p></div>
      ${subTabs<Tab>([["time", "Over time"], ["compare", "Compare"], ["device", "Device"], ["scans", "Scans"]], this.tab, (tab) => (this.tab = tab))}
      ${!history ? nothing : !history.scans.length && !history.failures.length
        ? html`<div class="empty">Nothing yet. History starts with the first scan.</div>`
        : { time: () => this.time(history), compare: () => this.compareTab(history), device: () => this.deviceTab(), scans: () => this.scans(history) }[this.tab]()}`;
  }

  private tableButton(key: string) {
    const on = this.tables.has(key);
    return html`<button class="ico" aria-label=${on ? "Show the chart" : "Show the numbers"} @click=${() => {
      const next = new Set(this.tables);
      if (!next.delete(key)) next.add(key);
      this.tables = next;
    }}>${icon(on ? mdiChartLine : mdiTable, 18)}</button>`;
  }

  private time(history: History) {
    const scans = [...history.scans].reverse();
    return html`<div class="charts">${CHARTS.map(({ key, name, help }) => {
      const points: ChartPoint[] = scans.map((s) => ({ t: Date.parse(s.at), value: s.summary[key], label: this.store.when(s.at) }));
      return group(name, html`<zmap-chart .points=${points} .name=${name} .table=${this.tables.has(key)}></zmap-chart>`, { help, actions: this.tableButton(key) });
    })}</div>`;
  }

  // ----------------------------------------------------------------------- two days

  private choices(history: History) {
    const kept = new Set(history.scans.map((s) => s.day));
    return [
      ...history.scans.map((s) => [`scan:${s.id}`, `Scan of ${this.store.when(s.at)}`] as const),
      ...history.days.filter((d) => !kept.has(d)).map((d) => [`day:${d}`, `Summary of ${this.store.day(d)}`] as const),
    ];
  }

  private async compare(): Promise<void> {
    try {
      this.result = await this.store.ask<Comparison>("compare", { before: this.from, after: this.until });
    } catch (err) {
      toast(this, errorText(err));
    }
  }

  private compareTab(history: History) {
    const choices = this.choices(history);
    if (choices.length < 2) return html`<div class="empty">Two scans are needed to compare.</div>`;
    const pick = (side: "from" | "until") => (value: string): void => {
      this[side] = value;
      this.result = null;
    };
    const r = this.result;
    return html`<section class="grp">
        <div class="pair" style="padding:4px 0">
          <label>Before ${select("Before", choices, this.from, pick("from"))}</label>${icon(mdiCompareHorizontal)}
          <label>After ${select("After", choices, this.until, pick("until"))}</label>
        </div>
        <div class="btns"><button class="btn pri" ?disabled=${!this.from || !this.until || this.from === this.until} @click=${() => void this.compare()}>Compare</button></div>
      </section>
      ${r ? this.resultOf(r) : nothing}`;
  }

  private resultOf(r: Comparison) {
    const { settings } = this.data;
    const go = (ieee: string) => () => fire(this, "zmap-go", { area: "map", ieee });
    const change = (before: number, after: number) => html`<span class="delta num">${before}<span class="muted">to</span>${swatch(quality(after, settings), after)}</span>`;
    const devices = (title: string, rows: { ieee: string; name: string; before?: number; after?: number }[], sub: unknown = nothing) =>
      rows.length
        ? group(title, html`<div class="list">${rows.map((d) => html`<button class="item" @click=${go(d.ieee)}><span class="im"><span class="in">${d.name}</span></span>${d.before === undefined ? nothing : change(d.before, d.after!)}</button>`)}</div>`,
            { sub, actions: html`<span class="chip">${rows.length}</span>` })
        : nothing;
    const links = (title: string, rows: { a: string; b: string; before?: number; after?: number; lqi?: number }[], sub: unknown = nothing) =>
      rows.length
        ? group(title, html`<div class="tablewrap"><table>${rows.slice(0, 12).map((l) => html`<tr><td class="wrap">${r.names[l.a] ?? l.a}<br /><span class="muted">${r.names[l.b] ?? l.b}</span></td>
            <td class="r">${l.lqi === undefined ? change(l.before!, l.after!) : swatch(quality(l.lqi, settings), l.lqi)}</td></tr>`)}</table>
            ${rows.length > 12 ? html`<p class="sm muted" style="padding:8px 0">and ${rows.length - 12} more</p>` : nothing}</div>`, { sub, actions: html`<span class="chip">${rows.length}</span>` })
        : nothing;
    const { before, after } = r.totals;
    const nothingNew = ![r.added, r.removed, r.went_silent, r.answers_again, r.worse, r.better, r.links_lost, r.links_gained, r.links_worse, r.links_better].some((x) => x.length);
    return html`<p class="sum">${before.devices} to ${after.devices} devices, ${before.links} to ${after.links} links. Changes of less than ${r.min_change} are left out: signal jumps that much on its own.</p>
      ${nothingNew ? html`<div class="empty">Nothing worth a line changed.</div>` : nothing}
      <div class="cols"><div>
        ${devices("Best link got worse", r.worse)}${devices("Stopped answering", r.went_silent)}${devices("Gone", r.removed)}
        ${links("Links lost", r.links_lost, "Strongest first. A link can drop out of a router's list and come back.")}${links("Links that got worse", r.links_worse)}
      </div><div>
        ${devices("Best link got better", r.better)}${devices("Answer again", r.answers_again)}${devices("New", r.added)}
        ${links("Links gained", r.links_gained, "Strongest first")}${links("Links that got better", r.links_better)}
      </div></div>`;
  }

  // ----------------------------------------------------------------------- one device

  private deviceTab() {
    const { settings } = this.data;
    const devices = [...this.data.devices].sort((a, b) => a.name.localeCompare(b.name));
    const pick = async (ieee: string): Promise<void> => {
      this.device = ieee;
      this.trend = null;
      const answer = await this.store.change<TrendDay[]>("trend/device", { ieee });
      if (this.device === ieee && answer) this.trend = answer.result; // a slow answer for the one before is dropped
    };
    const find = (e: Event): void => {
      const text = (e.target as HTMLInputElement).value.trim().toLowerCase();
      const found = devices.find((d) => d.name.toLowerCase() === text);
      if (found) void pick(found.ieee);
    };
    const chart = (key: "value" | "low", name: string) => {
      const points: ChartPoint[] = (this.trend ?? []).map((d) => ({ t: Date.parse(d.day), value: d[key], label: this.store.day(d.day) }));
      return html`<zmap-chart .points=${points} .name=${name} .top=${255} .height=${220} .table=${this.tables.has("device")}
        .limits=${[{ value: settings.lqi_good, name: "Good" }, { value: settings.lqi_weak, name: "Weak" }]}></zmap-chart>`;
    };
    return html`<section class="grp"><div class="row"><span class="lb">Device</span>
        <span class="ct"><input class="txt" style="width:280px" list="names" placeholder="Type or choose a name" aria-label="Device" @input=${find} @change=${find} .value=${this.device ? this.store.name(this.device) : ""} />
        <datalist id="names">${devices.map((d) => html`<option value=${d.name}></option>`)}</datalist></span></div></section>
      ${this.device && this.trend
        ? group(this.store.name(this.device), this.trend.length ? chart("value", "LQI") : html`<div class="empty">No history of this device yet</div>`,
            { help: "lqi", sub: "Its best link, the average of each day", actions: html`${this.tableButton("device")}<button class="btn" @click=${() => fire(this, "zmap-go", { area: "map", ieee: this.device })}>${icon(mdiMapOutline, 18)}Map</button>` })
        : nothing}`;
  }

  // ----------------------------------------------------------------------- the list

  private async onMap(id: number): Promise<void> {
    if (id === this.data.scan?.id) {
      this.store.old = null;
    } else {
      try {
        this.store.old = await this.store.ask<OldScan>("scan/get", { scan_id: id });
      } catch (err) {
        toast(this, errorText(err));
        return;
      }
    }
    this.store.changed();
    fire(this, "zmap-go", { area: "map" });
  }

  private scans(history: History) {
    return html`${history.scans.length
        ? group("Scans", html`<div class="tablewrap"><table>
          <tr><th>When</th><th class="r">Devices</th><th class="r">Weak</th><th class="r">Silent</th><th class="r wide">Links</th><th class="wide">Took</th><th class="wide">Started</th><th></th></tr>
          ${history.scans.slice(0, this.more).map((s) => html`<tr><td style="white-space:nowrap">${this.store.when(s.at)}</td><td class="r">${s.summary.devices}</td><td class="r">${s.summary.weak_devices}</td>
            <td class="r">${s.summary.silent_routers}</td><td class="r wide">${s.summary.links}</td><td class="wide" style="white-space:nowrap">${s.duration === null ? "" : duration(s.duration)}</td>
            <td class="wide">${TRIGGER_WORD[s.trigger]}${s.routes ? ", with routes" : ""}</td>
            <td class="r"><button class="btn" aria-label=${`Show the scan of ${this.store.when(s.at)} on the map`} @click=${() => void this.onMap(s.id)}>${icon(mdiMapOutline, 18)}</button></td></tr>`)}
        </table></div>
        ${history.scans.length > this.more ? html`<div class="btns"><button class="btn" @click=${() => (this.more += 100)}>Show more</button></div>` : nothing}`,
        { sub: "Weak: devices whose best link is weak. Silent: routers that did not answer." })
        : nothing}
      ${history.failures.length
        ? group("Failed scans", html`<div class="list">${history.failures.map((f) => html`<div class="note">${icon(mdiAlertCircleOutline, 18)}<span><b>${this.store.when(f.at)}</b> ${f.error}</span></div>`)}</div>`,
            { sub: "A failed scan never replaces the last good one" })
        : nothing}`;
  }
}
