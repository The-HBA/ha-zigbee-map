/** The page: toolbar, areas, help, dialogs, and the live connection to the integration. */
import { css, html, LitElement, nothing, type PropertyValues } from "lit";
import { mdiAlertOutline, mdiClose, mdiCogOutline, mdiFloorPlan, mdiHeartPulse, mdiHistory, mdiMenu, mdiPencilRuler, mdiRadar } from "@mdi/js";
import { HELP, type HelpId } from "./help";
import { ago, duration, plural } from "./logic";
import { place } from "./area";
import type { EditArea } from "./edit-area";
import type { MapArea } from "./map-area";
import { Store } from "./store";
import { shared } from "./styles";
import type { Hass, Overview } from "./types";
import { errorText, fire, help, icon, note, toggle } from "./ui";

type AreaId = "map" | "health" | "edit" | "history" | "settings";
interface Dialog {
  title: string;
  text?: string;
  label?: string;
  value?: string;
  ok: string;
  bad?: boolean;
  resolve: (value: string | null) => void;
}

const AREAS: { id: AreaId; name: string; icon: string; admin: boolean }[] = [
  { id: "map", name: "Map", icon: mdiFloorPlan, admin: false },
  { id: "health", name: "Health", icon: mdiHeartPulse, admin: false },
  { id: "history", name: "History", icon: mdiHistory, admin: false },
  { id: "edit", name: "Edit plan", icon: mdiPencilRuler, admin: true },
  { id: "settings", name: "Settings", icon: mdiCogOutline, admin: true },
];

export class ZigbeeMapPanel extends LitElement {
  static override properties = {
    hass: { attribute: false },
    narrow: { type: Boolean, reflect: true },
    area: { state: true },
    tick: { state: true },
    failed: { state: true },
    pop: { state: true },
    dialog: { state: true },
    scanSheet: { state: true },
    routes: { state: true },
    now: { state: true },
    small: { type: Boolean, reflect: true },
  };
  hass!: Hass;
  narrow = false;
  /** The page itself is narrow, whatever Home Assistant says about the window. */
  small = false;
  area: AreaId = "map";
  tick = 0;
  failed = "";
  pop: { id: HelpId; at: DOMRect } | null = null;
  dialog: Dialog | null = null;
  scanSheet = false;
  routes = false;
  now = Date.now();

  private store = new Store(this, () => this.tick++);
  private unsubscribe: Promise<() => void> | null = null;
  private clock = 0;
  private watcher = new ResizeObserver(() => (this.small = this.clientWidth > 0 && this.clientWidth < 870));

  static override styles = [
    shared,
    css`
      :host { display: flex; flex-direction: column; height: calc(100dvh - var(--safe-area-inset-top, 0px) - var(--safe-area-inset-bottom, 0px)); background: var(--primary-background-color); overflow: hidden;
        --q-good: #0b9c8a; --q-fair: #d98200; --q-weak: #b8123f; }
      :host([dark]) { --q-good: #12a594; --q-fair: #cd8d14; --q-weak: #e5484d; }
      .tb { height: 56px; flex: none; display: flex; align-items: center; gap: 8px; padding: 0 12px 0 4px; background: var(--app-header-background-color, var(--card-background-color)); color: var(--app-header-text-color, var(--primary-text-color)); border-bottom: 1px solid var(--line); }
      .tb h1 { font-size: 20px; font-weight: 400; margin: 0 8px 0 12px; white-space: nowrap; }
      .tb .menu + h1 { margin-left: 4px; }
      .tb .menu { width: 48px; height: 48px; color: inherit; }
      .stat { display: inline-flex; align-items: center; gap: 8px; min-height: 32px; padding: 0 12px; border-radius: 16px; background: var(--ctl); font-size: 13px; white-space: nowrap; min-width: 0; overflow: hidden; }
      .stat span { overflow: hidden; text-overflow: ellipsis; }
      .stat i { width: 8px; height: 8px; border-radius: 50%; background: var(--success-color, #43a047); flex: none; }
      .stat i.bad { background: var(--error-color); }
      .stat i.off { background: var(--disabled-color); }
      .tb .btn { flex: none; }
      .atabs { display: flex; gap: 2px; padding: 0 16px; flex: none; border-bottom: 1px solid var(--line); background: var(--app-header-background-color, var(--card-background-color)); overflow-x: auto; scrollbar-width: none; }
      .atabs button { border: 0; background: none; height: 48px; padding: 0 14px; display: flex; align-items: center; gap: 8px; color: var(--t2); font-weight: 500; cursor: pointer; border-bottom: 2px solid transparent; white-space: nowrap; }
      .atabs button[aria-selected="true"] { color: var(--primary-text-color); border-bottom-color: var(--primary-color); }
      .atabs button[aria-selected="true"] svg { color: var(--primary-color); }
      :host([small]) .atabs { padding: 8px 12px; gap: 6px; background: none; }
      :host([small]) .atabs button { height: 36px; padding: 0 12px; gap: 6px; border: 1px solid var(--line); border-radius: 18px; flex: none; }
      :host([small]) .atabs button[aria-selected="true"] { border-color: var(--primary-color); background: var(--sel); }
      main { flex: 1; min-height: 0; overflow: auto; }
      .bar { flex: none; padding: 8px 16px; background: var(--sel); border-bottom: 1px solid var(--line); display: flex; align-items: center; gap: 12px; font-size: 13px; }
      .bar .track { flex: 1; min-width: 60px; max-width: 320px; height: 6px; border-radius: 3px; background: var(--ctl); overflow: hidden; }
      .bar .track i { display: block; height: 100%; background: var(--primary-color); border-radius: 3px; transition: width 1s linear; }
      .bar .track i.free { width: 30%; animation: slide 1.8s ease-in-out infinite alternate; }
      @keyframes slide { from { margin-left: 0; } to { margin-left: 70%; } }
      @media (prefers-reduced-motion: reduce) { .bar .track i.free { animation: none; width: 100%; opacity: 0.5; } }
      .top { flex: none; padding: 8px 16px 0; }
      .top .note.warn { margin-bottom: 0; }
      .pop { position: fixed; inset: auto; margin: 0; color: var(--primary-text-color); max-width: 320px; background: var(--card-background-color); border: 1px solid var(--line); border-radius: 12px; padding: 12px 14px; font-size: 13px; line-height: 1.45; box-shadow: 0 6px 24px rgb(0 0 0 / 35%); }
      .pop b { display: block; font-size: 14px; margin-bottom: 4px; }
      :host([small]) .pop { left: 8px !important; right: 8px; bottom: calc(8px + var(--safe-area-inset-bottom, 0px)); top: auto !important; max-width: none; border-radius: 16px; padding: 16px; }
      dialog { border: 1px solid var(--line); border-radius: 20px; background: var(--ha-dialog-surface-background, var(--card-background-color)); color: var(--primary-text-color); padding: 20px 22px; width: min(440px, calc(100vw - 24px)); box-shadow: 0 12px 40px rgb(0 0 0 / 40%); }
      dialog::backdrop { background: rgb(0 0 0 / 45%); }
      dialog h2 { font-size: 20px; font-weight: 500; margin: 0 0 8px; }
      dialog p { color: var(--t2); margin-bottom: 8px; }
      dialog label { display: flex; flex-direction: column; gap: 4px; font-size: 12px; color: var(--t2); }
      dialog .txt { width: 100%; height: 44px; font-size: 16px; color: var(--primary-text-color); }
      dialog .btns { justify-content: flex-end; padding: 16px 0 0; }
      .btn.del { background: var(--error-color); border-color: var(--error-color); color: #fff; }
      .loading { padding: 48px 16px; text-align: center; color: var(--t2); }
    `,
  ];

  override connectedCallback(): void {
    super.connectedCallback();
    if (Date.now() - place.left < 5000) this.area = place.area as AreaId;
    else Object.assign(place, { area: this.area, tab: "" });
    place.left = Infinity;
    this.watcher.observe(this);
    this.clock = window.setInterval(() => (this.now = Date.now()), 1000);
    this.addEventListener("zmap-help", this.onHelp as EventListener);
    this.addEventListener("zmap-dialog", this.onDialog as EventListener);
    this.addEventListener("zmap-go", this.onGo as unknown as EventListener);
    window.addEventListener("click", this.onAway, true);
    window.addEventListener("keydown", this.onKey);
    if (this.hass) this.watch();
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    place.left = Date.now();
    this.watcher.disconnect();
    window.clearInterval(this.clock);
    window.removeEventListener("click", this.onAway, true);
    window.removeEventListener("keydown", this.onKey);
    void this.unsubscribe?.then((stop) => stop()).catch(() => undefined);
    this.unsubscribe = null;
    this.store.forgetPictures();
  }

  private watch(): void {
    if (this.unsubscribe) return;
    this.failed = "";
    this.unsubscribe = this.hass.connection.subscribeMessage<Overview>(
      (event) => {
        if (event.links) this.store.links = event.links;
        this.store.data = event;
        this.tick++;
      },
      { type: "zigbee_map/subscribe" },
    );
    this.unsubscribe.catch((err) => {
      this.failed = errorText(err);
      this.unsubscribe = null;
    });
  }

  protected override shouldUpdate(changed: PropertyValues): boolean {
    // Home Assistant hands over a new hass for every state in the house: not ours to draw.
    this.store.hass = this.hass;
    if (changed.size === 1 && changed.has("hass")) {
      const old = changed.get("hass") as Hass | undefined;
      return !old || old.themes !== this.hass.themes || old.locale !== this.hass.locale || old.user !== this.hass.user || old.dockedSidebar !== this.hass.dockedSidebar;
    }
    if (changed.size === 1 && changed.has("now")) return this.store.data?.status.running != null || this.now % 30_000 < 1000;
    return true;
  }

  protected override willUpdate(changed: PropertyValues): void {
    if (changed.has("hass") && this.isConnected) this.watch();
    if (this.area !== place.area) Object.assign(place, { area: this.area, tab: "" });
    this.toggleAttribute("dark", this.store.darkTheme);
    this.store.hass = this.hass;
  }

  protected override updated(): void {
    const box = this.renderRoot.querySelector("dialog");
    if (box && !box.open) {
      box.showModal();
      box.querySelector("input")?.select();
    }
    // In the top layer, so it is also above an open dialog.
    const pop = this.renderRoot.querySelector<HTMLElement>(".pop");
    if (pop && !pop.matches(":popover-open")) pop.showPopover();
  }

  // ----------------------------------------------------------------------- help, dialogs, going places

  private onHelp = (e: CustomEvent<{ id: HelpId; at: DOMRect }>): void => {
    e.stopPropagation();
    this.pop = this.pop?.id === e.detail.id ? null : e.detail;
  };

  private onAway = (e: Event): void => {
    if (!this.pop) return;
    const path = e.composedPath() as Element[];
    if (!path.some((el) => el instanceof Element && (el.classList.contains("pop") || el.classList.contains("hq")))) this.pop = null;
  };

  private onKey = (e: KeyboardEvent): void => {
    if (e.key === "Escape") this.pop = null;
  };

  private onDialog = (e: CustomEvent<Dialog>): void => {
    e.stopPropagation();
    this.dialog = e.detail;
  };

  private onGo = async (e: CustomEvent<{ area: AreaId; tab?: EditArea["tab"]; ieee?: string; ghost?: string }>): Promise<void> => {
    e.stopPropagation();
    this.area = e.detail.area;
    await this.updateComplete;
    this.renderRoot.querySelector("main")?.scrollTo(0, 0);
    if (e.detail.tab) this.renderRoot.querySelector<EditArea>("zmap-edit")!.tab = e.detail.tab;
    if (e.detail.ghost) this.renderRoot.querySelector<MapArea>("zmap-map")!.chooseGhost(e.detail.ghost);
    if (e.detail.ieee) this.renderRoot.querySelector<MapArea>("zmap-map")!.choose(e.detail.ieee);
  };

  private close(value: string | null): void {
    const { dialog } = this;
    this.dialog = null;
    dialog?.resolve(value);
  }

  private async scan(): Promise<void> {
    this.scanSheet = false;
    this.store.old = null;
    await this.store.change("scan/start", { routes: this.routes });
  }

  // ----------------------------------------------------------------------- drawing

  protected override render() {
    const { data } = this.store;
    const menu = this.narrow || this.hass?.dockedSidebar === "always_hidden";
    const areas = AREAS.filter((a) => !a.admin || this.store.admin);
    return html`
      <header class="tb">
        ${menu ? html`<button class="ico menu" aria-label="Open the sidebar" @click=${() => fire(this, "hass-toggle-menu")}>${icon(mdiMenu)}</button>` : nothing}
        <h1>Zigbee Map</h1><span class="grow"></span>
        ${data ? this.chip(data) : nothing}
        ${data && this.store.admin ? html`<button class="btn" ?disabled=${data.status.blocked !== null} title=${data.status.blocked ?? ""} @click=${() => (this.scanSheet = true)}>${icon(mdiRadar, 18)}${data.status.running ? "Scanning" : "Scan"}</button>` : nothing}
      </header>
      ${data ? html`
        <nav class="atabs" role="tablist">${areas.map((a) => html`<button role="tab" aria-selected=${a.id === this.area} @click=${() => (this.area = a.id)}>${icon(a.icon, this.small ? 18 : 22)}${a.name}</button>`)}</nav>
        ${data.status.running ? this.progress(data) : this.warnings(data)}
        <main>${this.areaView()}</main>`
      : html`<div class="loading">${this.failed ? note(mdiAlertOutline, this.failed, true, html`<button class="btn" @click=${() => this.watch()}>Try again</button>`) : "Loading"}</div>`}
      ${this.pop ? this.popView(this.pop) : nothing}
      ${this.dialog ? this.dialogView(this.dialog) : this.scanSheet && data ? this.scanView(data) : nothing}`;
  }

  private areaView() {
    const { store, tick, small } = this;
    switch (this.area) {
      case "map": return html`<zmap-map .store=${store} .tick=${tick} .narrow=${small}></zmap-map>`;
      case "health": return html`<zmap-health .store=${store} .tick=${tick} .narrow=${small}></zmap-health>`;
      case "edit": return html`<zmap-edit .store=${store} .tick=${tick} .narrow=${small}></zmap-edit>`;
      case "history": return html`<zmap-history .store=${store} .tick=${tick} .narrow=${small}></zmap-history>`;
      case "settings": return html`<zmap-settings .store=${store} .tick=${tick} .narrow=${small}></zmap-settings>`;
    }
  }

  private chip(data: Overview) {
    const { status, scan } = data;
    const down = status.network.problem === true;
    const state = down || status.bridge_online === false ? "bad" : status.bridge_online === null ? "off" : "";
    const age = scan ? `Scanned ${ago(Date.parse(scan.at), this.now)}` : "Not scanned yet";
    const words = this.small ? [down ? "Network down" : scan ? ago(Date.parse(scan.at), this.now).replace(" ago", "") : "No scan"] : [status.bridge_online === false ? "Zigbee2MQTT offline" : down ? "Network down" : "", status.offline ? `${status.offline} offline` : "", age];
    return html`<span class="stat" title=${scan ? this.store.when(scan.at) : ""}><i class=${state}></i><span>${words.filter(Boolean).join(" · ")}</span></span>`;
  }

  private progress(data: Overview) {
    const run = data.status.running!;
    const spent = Math.max(0, (this.now - Date.parse(run.started)) / 1000);
    const part = run.expected ? Math.min(97, (spent / run.expected) * 100) : null;
    const words = run.trigger === "external" ? "A scan started in Zigbee2MQTT is running" : run.late ? "No answer in time. Still listening for a late one" : "Scanning the network";
    return html`<div class="bar" role="status"><span>${words}</span>
      <span class="track"><i class=${part === null ? "free" : ""} style=${part === null ? "" : `width:${part}%`}></i></span>
      <span class="num muted">${duration(spent)}${run.expected ? ` of about ${duration(run.expected)}` : ""}${run.silent.length ? `, ${plural(run.silent.length, "router")} silent` : ""}</span></div>`;
  }

  private warnings(data: Overview) {
    const { failure, bridge_online, network } = data.status;
    if (bridge_online === false) return html`<div class="top">${note(mdiAlertOutline, "Zigbee2MQTT is offline. The map shows the last scan.", true)}</div>`;
    if (network.problem && network.since !== null)
      return html`<div class="top">${note(mdiAlertOutline, network.cause === "quiet"
        ? `No Zigbee device was heard since ${this.store.when(network.since * 1000)}, although Zigbee2MQTT says it is online.`
        : `No connection to the MQTT broker since ${this.store.when(network.since * 1000)}.`, true,
        this.area === "health" ? nothing : html`<button class="btn" @click=${() => (this.area = "health")}>What to do</button>`)}</div>`;
    if (failure && this.seenFailure !== failure.at)
      return html`<div class="top">${note(mdiAlertOutline, html`The scan of ${this.store.when(failure.at)} failed: ${failure.error}. The map shows the last good scan.`, true,
        html`<button class="ico" aria-label="Close" @click=${() => { this.seenFailure = failure.at; this.requestUpdate(); }}>${icon(mdiClose, 18)}</button>`)}</div>`;
    return nothing;
  }
  private seenFailure = "";

  private popView({ id, at }: { id: HelpId; at: DOMRect }) {
    const left = Math.max(8, Math.min(at.left - 12, window.innerWidth - 332));
    const below = at.bottom + 200 < window.innerHeight;
    return html`<div class="pop" popover="manual" role="dialog" style="left:${left}px;${below ? `top:${at.bottom + 8}px` : `bottom:${window.innerHeight - at.top + 8}px`}"><b>${HELP[id].title}</b>${HELP[id].text}</div>`;
  }

  private dialogView(d: Dialog) {
    const save = (): void => {
      const value = d.label ? (this.renderRoot.querySelector("dialog input") as HTMLInputElement).value.trim() : "";
      if (!d.label || value) this.close(value);
    };
    return html`<dialog aria-label=${d.title} @cancel=${(e: Event) => { e.preventDefault(); this.close(null); }}>
      <h2>${d.title}</h2>${d.text ? html`<p>${d.text}</p>` : nothing}
      ${d.label ? html`<label>${d.label}<input class="txt" maxlength="60" .value=${d.value ?? ""} @keydown=${(e: KeyboardEvent) => e.key === "Enter" && save()} /></label>` : nothing}
      <div class="btns"><button class="btn" @click=${() => this.close(null)}>Cancel</button><button class="btn ${d.bad ? "del" : "pri"}" @click=${save}>${d.ok}</button></div></dialog>`;
  }

  private scanView(data: Overview) {
    const last = data.scan?.duration;
    return html`<dialog aria-label="Scan the network" @cancel=${(e: Event) => { e.preventDefault(); this.scanSheet = false; }}>
      <h2>Scan the network?</h2>
      <p>Zigbee2MQTT asks every router which devices it hears. ${last ? `The last scan took ${duration(last)}.` : "This takes some minutes."} Devices can react slowly while it runs.</p>
      <div class="row"><span class="lb"><span class="t">Include routes ${help("routes")}</span></span>${toggle("Include routes", this.routes, (on) => (this.routes = on))}</div>
      <div class="btns"><button class="btn" @click=${() => (this.scanSheet = false)}>Cancel</button><button class="btn pri" @click=${() => void this.scan()}>Scan now</button></div></dialog>`;
  }
}
