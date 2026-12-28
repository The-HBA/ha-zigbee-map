/** Map: the network on the plan, filters, and a card for the chosen device or link. */
import { css, html, nothing, type PropertyValues } from "lit";
import {
  mdiBattery, mdiBatteryAlertVariantOutline, mdiCheckCircleOutline, mdiClose, mdiEyeOutline, mdiFilterVariant, mdiFloorPlan,
  mdiHistory, mdiMapMarkerPlusOutline, mdiOpenInNew, mdiRadar, mdiTable, mdiChartLine,
} from "@mdi/js";
import { Area } from "./area";
import type { ChartPoint } from "./chart";
import {
  ago, claims, doubtful, filterOn, linkKey, linksToShow, linkValue, matches, metres, metresBetween, neighbours, NO_FILTER, plural, problem, quality,
  roomOf, roomsOn, toImage, type Filter, type LinkFilter,
} from "./logic";
import { lossOf, weightOf } from "./health";
import type { Ghost, PlanView } from "./plan";
import { shares } from "./signal";
import { basis, coloursOf, layerOf, placesList, unknownTitle } from "./signal-view";
import { shared } from "./styles";
import type { Device, Link, NextRouters, TrendDay } from "./types";
import { errorText, fire, group, help, icon, note, seg, select, swatch, toast, toggle } from "./ui";

const TYPE_WORD = { Coordinator: "Coordinator", Router: "Router", EndDevice: "Battery device" } as const;

export class MapArea extends Area {
  static override properties = {
    ...Area.properties,
    selected: { state: true },
    selectedLink: { state: true },
    filter: { state: true },
    panel: { state: true },
    trend: { state: true },
    table: { state: true },
    next: { state: true },
  };
  selected: string | null = null;
  selectedLink: string | null = null;
  filter: Filter = NO_FILTER;
  panel: "" | "filter" | "view" = "";
  trend: { key: string; days: TrendDay[] } | null = null;
  table = false;
  next: ({ ieee: string; scan: number } & NextRouters) | null = null;

  static override styles = [
    shared,
    css`
      :host { display: grid; grid-template-rows: auto auto minmax(0, 1fr); height: 100%; padding: 12px 16px 16px; gap: 10px; }
      :host([narrow]) { display: flex; flex-direction: column; height: auto; padding: 10px 12px 24px; }
      .tools { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
      .tools .grow { flex: 1; }
      .work { display: grid; grid-template-columns: minmax(0, 1fr) 360px; gap: 16px; min-height: 0; }
      :host([narrow]) .work { display: flex; flex-direction: column; }
      zmap-plan { height: 100%; min-height: 320px; border: 1px solid var(--line); border-radius: var(--r); }
      :host([narrow]) zmap-plan { flex: none; min-height: 240px; }
      .tools > span { display: inline-flex; min-width: 0; }
      :host([narrow]) .tools:has(> .layer) { flex-wrap: wrap; }
      :host([narrow]) .tools:not(:has(> .layer)) { flex-wrap: nowrap; }
      :host([narrow]) .tools > .layer { order: 1; flex-basis: 100%; }
      :host([narrow]) .tools > .seg { flex: 0 1 auto; }
      :host([narrow]) .tools .btn { padding: 0 11px; }
      .stage { position: relative; min-width: 0; min-height: 0; display: flex; flex-direction: column; gap: 8px; }
      .stage zmap-plan { flex: 1; }
      .legend { display: flex; gap: 6px 16px; flex-wrap: wrap; align-items: center; font-size: 12px; color: var(--t2); }
      .ramp { display: inline-flex; align-items: center; gap: 6px; }
      .ramp i { width: 90px; height: 10px; border-radius: 5px; opacity: 0.75; background: linear-gradient(90deg, var(--q-weak), var(--q-fair), var(--q-good)); }
      .legend .q { gap: 5px; }
      .side { overflow-y: auto; min-width: 0; scrollbar-width: thin; }
      :host([narrow]) .side { overflow: visible; }
      .panel { background: var(--bg); border: 1px solid var(--line); border-radius: var(--r); padding: 4px 16px; display: grid; grid-template-columns: repeat(auto-fit, minmax(min(300px, 100%), 1fr)); column-gap: 32px; }
      .panel .row { border: 0; }
      .panel.view { grid-template-columns: repeat(auto-fit, minmax(min(210px, 100%), 1fr)); }
      .panel.view .t { min-height: 26px; }
      :host(:not([narrow])) .panel.view .ct { min-height: 46px; }
      :host([narrow]) .panel .tog { flex-wrap: nowrap; }
      :host([narrow]) .panel .tog .lb { flex-basis: auto; }
      :host([narrow]) .panel .tog .ct { padding: 0; }
      .btn[aria-expanded="true"], .btn.on { border-color: var(--primary-color); background: var(--sel); }
      .head { display: flex; align-items: flex-start; gap: 8px; }
      .head h3 { margin: 0; font-size: 17px; font-weight: 600; flex: 1; min-width: 0; overflow-wrap: anywhere; padding-top: 6px; }
      .chips { display: flex; gap: 6px; flex-wrap: wrap; margin: 6px 0 8px; }
      .links td { padding: 7px 8px 7px 0; }
      .links td:first-child { width: 100%; }
      .links tr.go { cursor: pointer; }
      .links tr.go:hover { background: var(--hov); }
      .links button { border: 0; background: none; padding: 4px 0; text-align: left; cursor: pointer; font-weight: 500; overflow-wrap: anywhere; }
      .numbers { display: grid; grid-template-columns: repeat(3, 1fr); gap: 4px 12px; padding: 4px 0 8px; }
      .numbers div { display: flex; flex-direction: column; }
      .numbers b { font-size: 26px; font-weight: 400; line-height: 1.2; }
      .numbers span { font-size: 12px; color: var(--t2); display: flex; gap: 4px; align-items: center; }
      .ends { display: flex; flex-direction: column; gap: 2px; }
      .ends .item { font-weight: 500; }
      .trendhead { display: flex; align-items: center; gap: 6px; font-weight: 500; margin-top: 10px; }
      .trendhead .ico { margin-left: auto; width: 34px; height: 34px; }
      .dot { width: 10px; height: 10px; margin: 0 8px; border-radius: 50%; background: var(--error-color); flex: none; }
      .item .q { gap: 0; }
      .dot.silent { background: var(--warning-color, #ffa600); }
    `,
  ];

  /** Called by the page when a list elsewhere wants a device shown. */
  choose(ieee: string | null): void {
    this.selectedLink = null;
    this.selected = ieee;
    const place = this.devices.find((d) => d.ieee === ieee)?.position;
    if (place && place.floor !== this.floor?.id) this.store.keep({ floor: place.floor });
    void this.updateComplete.then(() => ieee && (this.renderRoot.querySelector("zmap-plan") as PlanView | null)?.show(ieee));
  }

  /** The devices now, or as they were in the older scan the user looks at. */
  private get devices(): Device[] {
    const old = this.store.old;
    if (!old) return this.data.devices;
    const now = new Map(this.data.devices.map((d) => [d.ieee, d]));
    return old.devices.map((row) => ({
      ...(now.get(row.ieee) ?? {
        ieee: row.ieee, model: null, vendor: null, room: null, kind: null, icon: null, room_from: null, suggested: null, position: null, last_seen: null,
        battery: null, ha_device: null, joined: false,
      }),
      name: row.name, type: row.type, best: row.best, links: row.links, answered: row.answered, scanned: true, online: null,
    }));
  }

  /** Called by the page for an unknown device. */
  chooseGhost(ieee: string): void {
    const at = this.store.whereabouts().get(ieee);
    if (at) this.store.keep({ floor: at.floor, unknown: true });
    this.selectedLink = null;
    this.selected = ieee;
  }

  private get links(): Link[] {
    return this.store.old?.links ?? this.store.links;
  }

  /** Another floor without the chosen room: the filter for it goes. */
  protected override willUpdate(): void {
    const { floor } = this;
    if (this.filter.room && floor && !roomsOn(floor.id, this.data.floors.length, this.data.devices, this.data.shapes).has(this.filter.room))
      this.filter = { ...this.filter, room: "" };
  }

  private askNext(): void {
    const ieee = this.selected;
    const scan = this.data.scan?.id;
    if (!ieee || !scan || this.store.old || (this.next?.ieee === ieee && this.next.scan === scan)) return;
    if (this.data.devices.find((d) => d.ieee === ieee)?.type !== "EndDevice") return;
    this.next = { ieee, scan, now: [], next: [] };
    this.store
      .ask<NextRouters>("device/next", { ieee })
      .then((answer) => this.next?.ieee === ieee && (this.next = { ieee, scan, ...answer }))
      .catch((err) => toast(this, errorText(err)));
  }

  protected override updated(changed: PropertyValues): void {
    super.updated(changed);
    this.askNext();
    const key = this.selected ?? this.selectedLink;
    if (key && this.trend?.key !== key) {
      this.trend = { key, days: [] };
      const [a, b] = key.split("|");
      const ask = this.selected
        ? this.store.ask<TrendDay[]>("trend/device", { ieee: key })
        : this.store.ask<TrendDay[]>("trend/link", { a, b });
      ask.then((days) => this.trend?.key === key && (this.trend = { key, days })).catch((err) => toast(this, errorText(err)));
    }
  }

  protected override render() {
    const { settings, floors } = this.data;
    const floor = this.floor;
    const { prefs, old } = this.store;
    if (!floor?.image) return html`<div class="work" style="display:block">${this.start()}</div>`;
    const devices = this.devices;
    const here = devices.filter((d) => d.position?.floor === floor.id);
    const faded = new Set(devices.filter((d) => !matches(d, this.filter, settings)).map((d) => d.ieee));
    if (this.selected) {
      const near = new Set([...neighbours(this.selected, this.links).map((n) => n.ieee), ...(this.data.unknown.find((u) => u.ieee === this.selected)?.heard ?? []).map((h) => h.ieee)]);
      for (const d of devices) if (d.ieee !== this.selected && !near.has(d.ieee)) faded.add(d.ieee);
      faded.delete(this.selected);
    }
    const battery = new Set(devices.filter((d) => d.type === "EndDevice").map((d) => d.ieee));
    const shown = linksToShow(this.links, prefs.links, this.selected, settings, prefs.direction, battery);
    if (this.selectedLink && !shown.some((l) => linkKey(l) === this.selectedLink))
      shown.push(...this.links.filter((l) => linkKey(l) === this.selectedLink));
    const signal = prefs.layer === "signal" && !old;
    const estimate = signal ? this.store.fields() : null;
    const field = estimate?.fields.get(floor.id);
    const area = field ? this.store.areas(field) : null;
    const places = field ? this.store.newPlaces(field) : [];
    const ghosts: Ghost[] = !old && (prefs.unknown || this.data.unknown.some((u) => u.ieee === this.selected))
      ? [...this.store.whereabouts()].filter(([, spot]) => spot.floor === floor.id).map(([id, { at }]) => ({ id, at, name: "Unknown device" }))
      : [];
    const unplaced = devices.filter((d) => !d.position && d.joined !== false).length;

    return html`
      <div class="tools">
        ${floors.length > 1 ? seg("Floor", floors.map((f) => [f.id, f.name] as const), floor.id, (id) => this.store.keep({ floor: id })) : nothing}
        <span class=${floors.length > 1 ? "layer" : ""}>${seg("On the plan", [["links", "Links"], ["signal", "Signal"]] as const, prefs.layer, (layer) => { if (layer === "signal" && this.store.old) this.store.old = null; this.store.keep({ layer }); })}</span>
        <span class="grow"></span>
        <button class="btn ${filterOn(this.filter) ? "on" : ""}" aria-label="Filter" aria-expanded=${this.panel === "filter"} @click=${() => (this.panel = this.panel === "filter" ? "" : "filter")}>
          ${icon(mdiFilterVariant, 18)}${this.narrow ? nothing : "Filter"}</button>
        <button class="btn" aria-label="View" aria-expanded=${this.panel === "view"} @click=${() => (this.panel = this.panel === "view" ? "" : "view")}>
          ${icon(mdiEyeOutline, 18)}${this.narrow ? nothing : "View"}</button>
      </div>
      <div>
        ${old
          ? note(mdiHistory, html`You are looking at the scan of <b>${this.store.when(old.at)}</b>.`, true,
              html`<button class="btn" @click=${() => { this.store.old = null; this.trend = null; this.store.changed(); }}>Back to the last scan</button>`)
          : nothing}
        ${this.panel === "filter" ? this.filterPanel() : this.panel === "view" ? this.viewPanel() : nothing}
      </div>
      <div class="work">
        <div class="stage">
          <zmap-plan style=${this.planStyle(floor)}
            .floor=${floor} .image=${this.imageOf(floor)} .devices=${here} .links=${signal && !this.selected && !this.selectedLink ? [] : shown} .settings=${settings}
            .direction=${prefs.direction} .selected=${this.selected} .selectedLink=${this.selectedLink} .faded=${faded}
            .names=${prefs.names} .dark=${this.store.darkTheme && prefs.dark} .otherFloor=${this.elsewhere(here)}
            .doubtful=${doubtful(this.links, battery)} .ghosts=${ghosts}
            .layer=${area ? layerOf(area, settings, coloursOf(this)) : null} .marks=${places.map((p) => toImage(floor, p.at))}
            @pick-ghost=${(e: CustomEvent<{ id: string }>) => { this.selected = e.detail.id === this.selected ? null : e.detail.id; this.selectedLink = null; }}
            @pick=${(e: CustomEvent<{ ieee: string | null }>) => { this.selected = e.detail.ieee === this.selected ? null : e.detail.ieee; this.selectedLink = null; }}
            @pick-link=${(e: CustomEvent<{ key: string }>) => { this.selectedLink = e.detail.key; this.selected = null; }}
          ></zmap-plan>
          <div class="legend">
            ${signal
              ? html`<span class="ramp"><span>Weak</span><i></i><span>Good</span></span><span>Estimate</span>${places.length ? html`<span>${places.length === 1 ? "1" : `1 to ${places.length}`}: a place for a new router</span>` : nothing}${help("signal")}`
              : html`${swatch("good", `Good, ${settings.lqi_good} and up`)}${swatch("fair", "Fair")}${swatch("weak", `Weak, under ${settings.lqi_weak}`)}${help("links")}`}
            ${unplaced && this.store.admin
              ? html`<button class="btn" style="margin-left:auto" @click=${() => fire(this, "zmap-go", { area: "edit" })}>${icon(mdiMapMarkerPlusOutline, 18)}${plural(unplaced, "device")} not on the plan</button>`
              : unplaced ? html`<span style="margin-left:auto">${plural(unplaced, "device")} not on the plan</span>` : nothing}
          </div>
        </div>
        <div class="side">${this.selected ? this.deviceCard(devices) : this.selectedLink ? this.linkCard(devices) : signal ? this.signalCard() : this.networkCard(devices)}</div>
      </div>`;
  }

  /** Devices here whose best link goes to another floor, where no line can be drawn. */
  private elsewhere(here: Device[]): Map<string, string> {
    const floors = new Map(this.devices.map((d) => [d.ieee, d.position?.floor]));
    const result = new Map<string, string>();
    for (const device of here) {
      const [best] = neighbours(device.ieee, this.links);
      const floor = best && floors.get(best.ieee);
      if (floor && floor !== device.position?.floor)
        result.set(device.ieee, quality(linkValue(best.link, this.store.prefs.direction), this.data.settings));
    }
    return result;
  }

  private start() {
    const admin = this.store.admin;
    return html`<section class="grp"><div class="empty">
      ${icon(mdiFloorPlan, 48)}
      <h3>${this.data.floors.length ? `${this.floor!.name} has no floor plan yet` : "Start with your floor plan"}</h3>
      <p>${admin ? "Upload a picture of it, mark one length you know, and put your devices on it." : "An administrator can add it."}</p>
      ${admin ? html`<div class="btns"><button class="btn pri" @click=${() => fire(this, "zmap-go", { area: "edit", tab: "floors" })}>Add a floor plan</button></div>` : nothing}
    </div></section>
    ${this.data.scan ? this.networkCard(this.devices) : nothing}`;
  }

  private filterPanel() {
    const filter = this.filter;
    const set = (more: Partial<Filter>): void => { this.filter = { ...filter, ...more }; };
    const rooms = [...roomsOn(this.floor!.id, this.data.floors.length, this.data.devices, this.data.shapes)].filter((r) => this.store.area(r)).sort((a, b) => this.store.area(a).localeCompare(this.store.area(b)));
    return html`<div class="panel">
      <div class="row under"><span class="ct">${seg("Show", [["all", "All"], ["weak", "Weak"], ["offline", "Offline"], ["nodata", "No data"]] as const, filter.state, (state) => set({ state }))}</span></div>
      <div class="row under"><span class="ct">${seg("Type", [["all", "All"], ["Router", "Routers"], ["EndDevice", "Battery"]] as const, filter.type, (type) => set({ type }))}</span></div>
      <div class="row under"><span class="ct" style="flex-wrap:nowrap;width:100%">
        ${select("Room", [["", "Every room"], ...rooms.map((r) => [r, this.store.area(r)] as const)], filter.room, (room) => set({ room }))}
        <input class="txt grow" type="search" placeholder="Search" aria-label="Search devices" .value=${filter.text} @input=${(e: Event) => set({ text: (e.target as HTMLInputElement).value })} />
        ${filterOn(filter) ? html`<button class="ico" aria-label="Clear the filter" @click=${() => (this.filter = NO_FILTER)}>${icon(mdiClose, 20)}</button>` : nothing}
      </span></div>
    </div>`;
  }

  private viewPanel() {
    const { prefs } = this.store;
    return html`<div class="panel view">
      <div class="row under"><span class="lb"><span class="t">Links ${help("links")}</span></span><span class="ct">
        ${seg<LinkFilter>("Links", [["best", "Main"], ["weak", "Weak"], ["all", "All"], ["none", "None"]], prefs.links, (links) => this.store.keep({ links }))}</span></div>
      <div class="row under"><span class="lb"><span class="t">Direction ${help("direction")}</span></span><span class="ct">
        ${seg("Direction", [["weaker", "Weaker"], ["stronger", "Stronger"]] as const, prefs.direction, (direction) => this.store.keep({ direction }))}</span></div>
      <div class="row under tog"><span class="lb"><span class="t">Names</span></span><span class="ct">${toggle("Names", prefs.names, (names) => this.store.keep({ names }))}</span></div>
      ${this.data.unknown.length ? html`<div class="row under tog"><span class="lb"><span class="t">Unknown devices ${help("unknown")}</span></span><span class="ct">${toggle("Unknown devices", prefs.unknown, (unknown) => this.store.keep({ unknown }))}</span></div>` : nothing}
      ${this.store.darkTheme ? html`<div class="row under tog"><span class="lb"><span class="t">Dark plan ${help("dark")}</span></span><span class="ct">${toggle("Dark plan", prefs.dark, (dark) => this.store.keep({ dark }))}</span></div>` : nothing}
    </div>`;
  }

  // ----------------------------------------------------------------------- the cards on the side

  private networkCard(devices: Device[]) {
    const { settings } = this.data;
    const scan = this.store.old ?? this.data.scan;
    if (!scan)
      return group("Your network", html`<div class="empty">${icon(mdiRadar, 40)}<h3>No scan yet</h3>
        <p>${this.store.admin ? "A scan asks every router which devices it hears. It takes some minutes, and devices can react slowly while it runs." : "An administrator can start the first scan."}</p></div>`);
    const look = devices
      .map((device) => ({ device, why: problem(device, settings) }))
      .filter((row): row is { device: Device; why: NonNullable<ReturnType<typeof problem>> } => row.why !== null)
      .sort((a, b) => a.why.rank - b.why.rank || a.device.name.localeCompare(b.device.name));
    return html`
      ${group("Your network", html`<div class="numbers num">
        <div><b>${scan.summary.devices}</b><span>devices</span></div>
        <div><b>${scan.summary.routers}</b><span>routers</span></div>
        <div><b>${scan.summary.links}</b><span>links ${help("links")}</span></div>
      </div>
      ${this.data.unknown.length && !this.store.old ? html`<p class="sm muted" style="padding-bottom:8px">Routers also hear ${plural(this.data.unknown.length, "device")} that Zigbee2MQTT does not know. A question mark shows where one probably is. ${help("unknown")}</p>` : nothing}`)}
      ${group("Worth a look", look.length
        ? html`<div class="list">${look.map(({ device, why }) => html`<button class="item" @click=${() => this.choose(device.ieee)}>
            ${why.quality === "offline" || why.quality === "silent" ? html`<i class="dot ${why.quality}"></i>` : swatch(why.quality, "")}
            <span class="im"><span class="in">${device.name}</span><span class="is">${why.word}${why.quality === "offline" && device.last_seen ? `, last seen ${ago(device.last_seen, Date.now())}` : ""}</span></span></button>`)}</div>`
        : html`<div class="note">${icon(mdiCheckCircleOutline, 18)}<span>Every device has a fair or good link.</span></div>`, { sub: look.length ? "Tap a device to see its links" : nothing })}`;
  }

  private signalCard() {
    const floor = this.floor!;
    const estimate = this.store.fields();
    const field = estimate?.fields.get(floor.id);
    const area = field ? this.store.areas(field) : null;
    if (!estimate || !area)
      return group("Signal areas", html`<div class="empty">${!this.data.scan ? "This needs a scan." : !floor.scaled ? "This needs a scale. Set it under Edit plan, Floor plans." : estimate ? "This needs a router on this floor." : "Looking at the plan"}</div>`, { help: "signal" });
    const part = shares(area, this.data.settings);
    const places = this.store.newPlaces(field!);
    return html`${group("Signal areas", html`<div class="numbers num">
        <div><b>${part.good} %</b><span>${swatch("good")}</span></div><div><b>${part.fair} %</b><span>${swatch("fair")}</span></div><div><b>${part.weak} %</b><span>${swatch("weak")}</span></div>
      </div>`, { help: "signal", sub: `An estimate. ${basis(estimate.model)}` })}
      ${group("Where a new router would help", places.length ? placesList(this.store, floor, places) : html`<div class="note">${icon(mdiCheckCircleOutline, 18)}<span>No place on this floor would change much.</span></div>`, { help: "place", sub: "An estimate, the best first" })}`;
  }

  /** The card of a device Zigbee2MQTT does not know. */
  private ghostCard() {
    const one = this.data.unknown.find((u) => u.ieee === this.selected)!;
    const at = this.store.whereabouts().get(one.ieee);
    return html`<section class="grp">
        <div class="head"><h3>Unknown device</h3><button class="ico" aria-label="Close" @click=${() => (this.selected = null)}>${icon(mdiClose, 20)}</button></div>
        <div class="chips"><span class="chip">${unknownTitle(one)}</span></div>
        <div class="kv"><span>Address</span><b class="num">${one.ieee}</b></div>
        <p class="sm muted" style="padding:6px 0">${at ? `The place is a guess from ${plural(at.heard, "router")} on this floor. ` : ""}Zigbee2MQTT does not know this device, but your routers hear it, so it has power. Look for an old switch, plug or lamp near here. Pair it again, or take its power away. ${help("unknown")}</p>
      </section>
      ${group("Heard by", html`<div class="list">${one.heard.map((h) => html`<button class="item" @click=${() => this.choose(h.ieee)}><span class="im"><span class="in">${this.store.name(h.ieee)}</span></span>${this.cell(h.lqi)}</button>`)}</div>`)}`;
  }

  /** What others lose without this router, and whether people switch it off. */
  private lossPart(device: Device, devices: Device[]) {
    const loss = lossOf(device.ieee, devices, this.links, this.data.settings.lqi_weak);
    const row = (ieee: string, text: string) => html`<button class="item" @click=${() => this.choose(ieee)}><span class="im"><span class="in">${this.store.name(ieee)}</span><span class="is">${text}</span></span></button>`;
    return group("If it goes away", html`
      ${weightOf(loss)
        ? html`<div class="list">${loss.cut.map((i) => row(i, "No other known way to the coordinator"))}${loss.children.map((i) => row(i, "Must find another router"))}${loss.weaker.map((i) => row(i, "Only a weak link left"))}</div>`
        : html`<div class="note">${icon(mdiCheckCircleOutline, 18)}<span>No other device depends on it.</span></div>`}
      ${this.store.admin
        ? html`<div class="row" style="border-top:1px solid var(--line)"><span class="lb"><span class="t">People switch it off at the wall ${help("wall")}</span></span><span class="ct">${toggle("People switch it off at the wall", !!device.wall_off, (off) => void this.store.change("device/wall", { ieee: device.ieee, off }))}</span></div>`
        : nothing}`, { help: "matter" });
  }

  private deviceCard(devices: Device[]) {
    const device = devices.find((d) => d.ieee === this.selected);
    if (!device && !this.store.old && this.data.unknown.some((u) => u.ieee === this.selected)) return this.ghostCard();
    if (!device) return this.networkCard(devices);
    const { settings, floors } = this.data;
    const byId = new Map(devices.map((d) => [d.ieee, d]));
    const rows = neighbours(device.ieee, this.links);
    const room = this.store.area(roomOf(device));
    const old = !!this.store.old;
    const z2m = settings.z2m_url;
    const claimed = device.type === "EndDevice" ? claims(device.ieee, this.links).length : 0;
    return html`<section class="grp">
      <div class="head"><h3>${device.name}</h3><button class="ico" aria-label="Close" @click=${() => (this.selected = null)}>${icon(mdiClose, 20)}</button></div>
      <div class="chips">
        <span class="chip">${TYPE_WORD[device.type]}</span>
        ${room ? html`<span class="chip">${room}</span>` : nothing}
        ${device.online === false ? html`<span class="chip warn">Offline</span>` : nothing}
        ${device.answered === false ? html`<span class="chip warn">Did not answer the scan ${help("silent")}</span>` : nothing}
        ${device.wall_off ? html`<span class="chip">Switched off at the wall</span>` : nothing}
        ${device.joined === false && !old ? html`<span class="chip warn">No longer in Zigbee2MQTT</span>` : nothing}
      </div>
      <div class="kv"><span>Best link ${help("lqi")}</span><b>${device.best === null ? html`<span class="q">No data ${help("nodata")}</span>` : swatch(quality(device.best, settings), html`<span class="num">${device.best}</span>`)}</b></div>
      ${old ? nothing : html`
        ${device.type === "Coordinator" ? nothing : html`<div class="kv"><span>Last seen</span><b>${device.last_seen ? html`<span title=${this.store.when(device.last_seen)}>${ago(device.last_seen, Date.now())}</span>` : "Unknown"}</b></div>`}
        ${device.battery === null ? nothing : html`<div class="kv"><span>Battery</span><b class="q">${icon(device.battery <= 15 ? mdiBatteryAlertVariantOutline : mdiBattery, 18)}${Math.round(device.battery)} %</b></div>`}`}
      ${device.model ? html`<div class="kv"><span>Model</span><b>${[device.vendor, device.model].filter(Boolean).join(" ")}</b></div>` : nothing}
      ${device.ha_device || z2m
        ? html`<div class="btns">
            ${device.ha_device ? html`<a class="btn" href="/config/devices/device/${device.ha_device}">Open in Home Assistant</a>` : nothing}
            ${z2m ? html`<a class="btn" href=${z2m} target=${z2m.startsWith("/") ? "_self" : "_blank"} rel="noreferrer">Zigbee2MQTT${z2m.startsWith("/") ? nothing : icon(mdiOpenInNew, 16)}</a>` : nothing}
          </div>`
        : nothing}
      ${this.trendPart("Best link per day")}
    </section>
    ${group("Neighbour links", rows.length
      ? html`<div class="tablewrap"><table class="links">
          <tr><th>${plural(rows.length, "device")}</th><th class="r">Hears</th><th class="r">Heard</th></tr>
          ${rows.map((n) => {
            const other = byId.get(n.ieee);
            const far = metresBetween(device, other);
            const floor = other?.position && other.position.floor !== device.position?.floor ? floors.find((f) => f.id === other.position!.floor)?.name : "";
            const parent = n.link.child !== device.ieee || device.type !== "EndDevice" ? "" : claimed > 1 ? "lists it" : "its router";
            const routes = n.link.a === device.ieee ? n.link.ra : n.link.rb;
            return html`<tr class="go" @click=${() => this.choose(n.ieee)}>
              <td><button>${other?.name ?? n.ieee}</button><br /><span class="sm muted">${[far === null ? floor : metres(far), parent, routes ? plural(routes, "route") : ""].filter(Boolean).join(", ")}</span></td>
              <td class="r">${this.cell(n.hears)}</td><td class="r">${this.cell(n.heard)}</td></tr>`;
          })}
        </table></div>
        ${claimed > 1 ? html`<p class="sm muted" style="padding:6px 0">${claimed} routers list it. It uses one of them. ${help("claims")}</p>` : nothing}`
      : html`<div class="empty">No router reported this device</div>`, { help: "hears" })}
    ${old || device.type === "Coordinator" ? nothing : device.type === "Router" ? this.lossPart(device, devices) : this.nextPart(device, byId)}`;
  }

  /** Where a battery device would probably go without its router. */
  private nextPart(device: Device, byId: Map<string, Device>) {
    const next = this.next?.ieee === device.ieee ? this.next : null;
    if (!next?.next.length) return nothing;
    const why = (row: NextRouters["next"][number]): string =>
      [
        row.why === "listed" ? "Lists it now" : row.why === "earlier" ? `Had it on ${this.store.when(row.at!, "day")}` : "Near it",
        row.metres === null ? "" : metres(row.metres),
      ].filter(Boolean).join(", ");
    return group("Likely next router", html`<div class="list">${next.next.map((row) => html`<button class="item" @click=${() => this.choose(row.ieee)}>
        <span class="im"><span class="in">${byId.get(row.ieee)?.name ?? row.ieee}</span><span class="is">${why(row)}</span></span>${row.lqi === null ? nothing : this.cell(row.lqi)}</button>`)}</div>`,
      { help: "next", sub: next.now.length > 1 ? "If the one it uses now goes away. An estimate." : "If its router goes away. An estimate." });
  }

  private cell(value: number | null) {
    return value === null ? html`<span class="muted" title="No number from this side">–</span>` : swatch(quality(value, this.data.settings), value);
  }

  private linkCard(devices: Device[]) {
    const link = this.links.find((l) => linkKey(l) === this.selectedLink);
    if (!link) return this.networkCard(devices);
    const [a, b] = [devices.find((d) => d.ieee === link.a), devices.find((d) => d.ieee === link.b)];
    const names = [a?.name ?? link.a, b?.name ?? link.b];
    const far = metresBetween(a, b);
    return html`<section class="grp">
      <div class="head"><h3>Link</h3><button class="ico" aria-label="Close" @click=${() => (this.selectedLink = null)}>${icon(mdiClose, 20)}</button></div>
      <div class="ends">${[link.a, link.b].map((ieee, i) => html`<button class="item" @click=${() => this.choose(ieee)}>${names[i]}</button>`)}</div>
      <div class="kv"><span class="wrap" style="flex:1">${names[0]} hears it</span><b>${this.cell(link.ab)}</b></div>
      <div class="kv"><span class="wrap" style="flex:1">${names[1]} hears it</span><b>${this.cell(link.ba)}</b></div>
      ${far === null ? nothing : html`<div class="kv"><span>Distance on the plan</span><b class="num">${metres(far)}</b></div>`}
      ${link.child && devices.some((d) => d.ieee === link.child && d.type === "EndDevice")
        ? claims(link.child, this.links).length > 1
          ? html`<p class="sm muted" style="padding:6px 0">More than one router lists ${link.child === link.a ? names[0] : names[1]}. ${help("claims")}</p>`
          : html`<div class="kv"><span>Router of the battery device</span><b class="wrap">${link.child === link.a ? names[1] : names[0]}</b></div>`
        : nothing}
      ${this.trendPart("Weaker direction per day")}
    </section>`;
  }

  private trendPart(title: string) {
    const days = this.trend?.days ?? [];
    if (days.length < 2) return nothing;
    const { lqi_weak, lqi_good } = this.data.settings;
    const points: ChartPoint[] = days.map((d) => ({ t: Date.parse(d.day), value: d.value, label: this.store.day(d.day) }));
    return html`<div class="trendhead">${title}<button class="ico" aria-label=${this.table ? "Show the chart" : "Show the numbers"} @click=${() => (this.table = !this.table)}>${icon(this.table ? mdiChartLine : mdiTable, 18)}</button></div>
      <zmap-chart .points=${points} .top=${255} .name=${"LQI"} .table=${this.table} .limits=${[{ value: lqi_good, name: "Good" }, { value: lqi_weak, name: "Weak" }]}></zmap-chart>`;
  }
}
