/** Settings: when to scan, how much to keep, signal limits, who may look, export and import. */
import { css, html, nothing, type PropertyValues } from "lit";
import { mdiAlertOutline, mdiDownload, mdiHarddisk, mdiRestore, mdiUpload } from "@mdi/js";
import { Area, place } from "./area";
import { bytes, plural, reach } from "./logic";
import { shared } from "./styles";
import type { History, Settings } from "./types";
import { fire, group, icon, note, number, row, seg, select, subTabs, toast, toggle } from "./ui";

type Tab = "scans" | "signal" | "backup";
const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const KEEP = [7, 14, 30, 90, 365];
const QUIET: (readonly [string, string])[] = [["0", "Automatic"], ["5", "5 minutes"], ["10", "10 minutes"], ["15", "15 minutes"], ["30", "30 minutes"], ["60", "1 hour"], ["180", "3 hours"], ["720", "12 hours"]];
const SUMMARY: (readonly [string, string])[] = [["90", "3 months"], ["180", "6 months"], ["365", "1 year"], ["730", "2 years"], ["1825", "5 years"], ["0", "Forever"]];

export class SettingsArea extends Area {
  static override properties = { ...Area.properties, tab: { state: true }, storage: { state: true }, own: { state: true }, busy: { state: true } };
  tab: Tab = (place.tab as Tab) || "scans";
  storage: History["storage"] | null = null;
  own = false;
  busy = false;
  private seen = "";

  static override styles = [
    shared,
    css`
      :host { display: block; padding: 16px 28px 28px; max-width: 900px; margin: 0 auto; }
      :host([narrow]) { padding: 10px 12px 24px; }
      input[type="file"] { display: none; }
      input[type="url"], input.url { width: 280px; }
    `,
  ];

  protected override willUpdate(changed: PropertyValues): void {
    super.willUpdate(changed);
    const { scan, settings, floors } = this.data;
    const now = `${scan?.id} ${settings.keep_scans} ${settings.keep_summary_days} ${floors.map((f) => f.image).join()}`;
    if (now !== this.seen) {
      this.seen = now;
      void this.store.ask<History>("history").then((h) => (this.storage = h.storage)).catch(() => undefined);
    }
  }

  private set = (changes: Partial<Settings>): void => {
    void this.store.change("settings/set", { settings: changes });
  };

  protected override render() {
    return html`<div class="ah"><h2>Settings</h2><p>Every change is saved at once.</p></div>
      ${subTabs<Tab>([["scans", "Scans"], ["signal", "Map and access"], ["backup", "Backup"]], this.tab, (tab) => (this.tab = tab))}
      ${{ scans: () => this.scansTab(), signal: () => this.signalTab(), backup: () => this.backupTab() }[this.tab]()}`;
  }

  private scansTab() {
    const s = this.data.settings;
    const next = this.data.status.next_run;
    const stored = this.storage;
    const each = stored?.scans ? stored.scan_bytes / stored.scans : 0;
    const preset = KEEP.includes(s.keep_scans) || s.keep_scans === 0;
    const custom = this.own || !preset;
    const sizeText = each && s.keep_scans ? `${bytes(each)} each, ${bytes(each * s.keep_scans)} for ${s.keep_scans}` : each ? `${bytes(each)} each` : "";
    const back = reach(s, s.keep_scans);
    const span = back && `Reaches back ${back}`;
    return html`
      ${group("Automatic scans", html`
        ${row("Scan", seg("Scan", [["off", "Off"], ["hours", "Every few hours"], ["daily", "Daily"], ["weekly", "Weekly"]] as const, s.schedule_mode, (schedule_mode) => this.set({ schedule_mode })), { under: this.narrow })}
        ${s.schedule_mode === "hours" ? row("Every", html`${number("Hours between scans", s.schedule_hours, 1, 720, (schedule_hours) => this.set({ schedule_hours }))} hours`) : nothing}
        ${s.schedule_mode === "weekly" ? row("On", select("Day", DAYS.map((d, i) => [String(i), d] as const), String(s.schedule_weekday), (day) => this.set({ schedule_weekday: Number(day) }))) : nothing}
        ${s.schedule_mode === "daily" || s.schedule_mode === "weekly"
          ? row("At", html`<input class="txt num" style="width:120px" type="time" aria-label="Time" .value=${s.schedule_time} @change=${(e: Event) => { const v = (e.target as HTMLInputElement).value; if (v) this.set({ schedule_time: v.slice(0, 5) }); }} />`)
          : nothing}
        ${next ? row("Next scan", html`<span class="muted">${this.store.when(next)}</span>`) : nothing}
        ${s.schedule_mode === "hours" && s.schedule_hours < 6 ? note(mdiAlertOutline, "Each scan slows the Zigbee network for some minutes. Every 6 hours or less often is kinder to it.", true) : nothing}
        ${row("Longest wait for an answer", html`${number("Minutes", s.scan_timeout_min, 2, 120, (scan_timeout_min) => this.set({ scan_timeout_min }))} min`, { help: "timeout" })}`, { help: "schedule" })}
      ${group("How much to keep", html`
        ${row("Scans to keep", html`
          ${select("Scans to keep", [...KEEP.map((n) => [String(n), `Last ${n}`] as const), ["0", "All"], ["own", "Other number"]], custom ? "own" : String(s.keep_scans), (v) => {
            this.own = v === "own";
            if (v !== "own") void this.keep(Number(v));
          })}
          ${custom ? number("Number of scans", s.keep_scans, 1, 5000, (n) => void this.keep(n)) : nothing}`, { help: "keep", sub: [span, sizeText].filter(Boolean).join(". ") })}
        ${row("Daily summaries", select("Daily summaries", SUMMARY.some(([v]) => v === String(s.keep_summary_days)) ? SUMMARY : [...SUMMARY, [String(s.keep_summary_days), plural(s.keep_summary_days, "day")]], String(s.keep_summary_days), (v) => this.set({ keep_summary_days: Number(v) })), { help: "summary", sub: "For the long-term charts" })}
        ${stored ? row("Used now", html`<span class="muted num">${bytes(stored.database_bytes + stored.image_bytes)}</span>`, { sub: `${plural(stored.scans, "scan")}, ${plural(stored.days, "day")} of summaries ${bytes(stored.database_bytes)}, floor plans ${bytes(stored.image_bytes)}` }) : nothing}`)}`;
  }

  /** Keeping fewer deletes the oldest at once, so ask first. */
  private async keep(count: number): Promise<void> {
    const lost = count ? Math.max(0, (this.storage?.scans ?? 0) - count) : 0;
    if (lost) {
      const ok = await new Promise((resolve) => fire(this, "zmap-dialog", {
        title: `Keep only ${plural(count, "scan")}?`,
        text: `The oldest ${plural(lost, "scan")} will be deleted now. Their daily summaries stay.`,
        ok: "Delete", bad: true, resolve: (v: string | null) => resolve(v !== null),
      }));
      if (!ok) {
        this.own = false;
        this.requestUpdate();
        // the box still shows the number that was not taken
        await this.updateComplete;
        for (const box of this.renderRoot.querySelectorAll<HTMLSelectElement>('select[aria-label="Scans to keep"]'))
          box.value = KEEP.includes(this.data.settings.keep_scans) || !this.data.settings.keep_scans ? String(this.data.settings.keep_scans) : "own";
        for (const box of this.renderRoot.querySelectorAll<HTMLInputElement>('input[aria-label="Number of scans"]')) box.value = String(this.data.settings.keep_scans);
        return;
      }
    }
    this.set({ keep_scans: count });
  }

  private signalTab() {
    const s = this.data.settings;
    return html`
      ${group("Signal", html`
        ${row("Weak below", number("Weak below", s.lqi_weak, 1, s.lqi_good - 1, (lqi_weak) => this.set({ lqi_weak })), { help: "limits" })}
        ${row("Good from", number("Good from", s.lqi_good, s.lqi_weak + 1, 255, (lqi_good) => this.set({ lqi_good })), { help: "limits" })}`, { help: "lqi" })}
      ${group("Network alarm", html`
        ${row("Down after silence of", select("Down after silence of", QUIET.some(([v]) => v === String(s.quiet_min)) ? QUIET : [...QUIET, [String(s.quiet_min), plural(s.quiet_min, "minute")]], String(s.quiet_min), (v) => this.set({ quiet_min: Number(v) })),
          { help: "quiet", sub: s.quiet_min ? nothing : `Now ${plural(Math.round(this.data.status.network.limit / 60), "minute")}` })}`)}
      ${group("Access", html`
        ${row("Every user can look", toggle("Every user can look", s.everyone_can_view, (everyone_can_view) => this.set({ everyone_can_view })), { help: "access" })}
        ${row("Zigbee2MQTT address", html`<input class="txt url" type="text" inputmode="url" placeholder="http://… or /…" aria-label="Zigbee2MQTT address" .value=${s.z2m_url} @change=${(e: Event) => this.set({ z2m_url: (e.target as HTMLInputElement).value.trim() })} />`, { help: "z2m", under: this.narrow })}
        ${row("Base topic", html`<span class="muted">${this.data.base_topic}</span>`, { sub: "Changed in Settings, Devices and services, Zigbee Map, Reconfigure" })}`)}`;
  }

  private backupTab() {
    return html`
      ${note(mdiHarddisk, "Everything here is part of Home Assistant's own backups. An export is for moving to another Home Assistant or for a copy of your own.")}
      ${group("Export", html`<div class="btns"><button class="btn pri" @click=${() => void this.store.download("export")}>${icon(mdiDownload, 18)}Save an export</button></div>`, { help: "export" })}
      ${group("Import", html`<div class="btns">
          <button class="btn" ?disabled=${this.busy} @click=${() => (this.renderRoot.querySelector("#import") as HTMLInputElement).click()}>${icon(mdiUpload, 18)}${this.busy ? "Importing" : "Choose an export"}</button>
          <input id="import" type="file" accept=".zip,application/zip" aria-label="Export to import" @change=${(e: Event) => {
            const box = e.target as HTMLInputElement;
            const file = box.files?.[0];
            box.value = "";
            if (file) void this.bringIn(file);
          }} />
          ${this.storage?.can_undo_import ? html`<button class="btn" @click=${() => void this.undo()}>${icon(mdiRestore, 18)}Undo the last import</button>` : nothing}</div>`, { help: "import" })}`;
  }

  private sure(title: string, text: string, ok: string): Promise<boolean> {
    return new Promise((resolve) => fire(this, "zmap-dialog", { title, text, ok, resolve: (v: string | null) => resolve(v !== null) }));
  }

  private async bringIn(file: File): Promise<void> {
    if (!(await this.sure("Import this file?", `Floor plans, positions, rooms, scans and history are replaced with those in ${file.name}. You can undo it once.`, "Import"))) return;
    this.busy = true;
    const answer = await this.store.send("import", file);
    this.busy = false;
    this.seen = "";
    if (answer) toast(this, "Imported");
    this.store.changed();
  }

  private async undo(): Promise<void> {
    if (!(await this.sure("Undo the last import?", "What was here before the import comes back. What is here now can be brought back the same way.", "Undo"))) return;
    if (await this.store.change("import/undo")) toast(this, "The import is undone");
    this.seen = "";
    this.store.changed();
  }
}
