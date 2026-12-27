/** Building blocks: icons, groups, rows and controls. */
import { html, nothing, svg, type TemplateResult } from "lit";
import { HELP, type HelpId } from "./help";
import { QUALITY_WORD, type Quality } from "./logic";

type Content = unknown;

export const icon = (path: string, size = 24): TemplateResult =>
  html`<svg width=${size} height=${size} viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d=${path}></path></svg>`;

export function fire(target: EventTarget, type: string, detail?: unknown): void {
  target.dispatchEvent(new CustomEvent(type, { detail, bubbles: true, composed: true }));
}

/** Home Assistant's own message at the bottom of the screen. */
export function toast(target: EventTarget, message: string): void {
  fire(target, "hass-notification", { message });
}

export const errorText = (err: unknown): string =>
  typeof err === "object" && err !== null && "message" in err ? String((err as { message: unknown }).message) : String(err);

export const help = (id: HelpId): TemplateResult =>
  html`<button
    class="hq"
    aria-label=${`What is this? ${HELP[id].title}`}
    @click=${(e: Event) => {
      e.stopPropagation();
      fire(e.currentTarget as Element, "zmap-help", { id, at: (e.currentTarget as Element).getBoundingClientRect() });
    }}
  >?</button>`;

export const group = (
  title: string,
  body: Content,
  more: { help?: HelpId; sub?: Content; actions?: Content } = {},
): TemplateResult => html`<section class="grp">
  <header class="gh">
    <span class="gt" role="heading" aria-level="3">${title}${more.help ? help(more.help) : nothing}</span>
    ${more.actions ? html`<span class="ga">${more.actions}</span>` : nothing}
    ${more.sub ? html`<span class="gs">${more.sub}</span>` : nothing}
  </header>
  ${body}
</section>`;

export const row = (
  label: Content,
  control: Content,
  more: { help?: HelpId; sub?: Content; under?: boolean } = {},
): TemplateResult => html`<div class="row ${more.under ? "under" : ""}">
  <span class="lb"><span class="t">${label}${more.help ? help(more.help) : nothing}</span>${more.sub ? html`<span class="s">${more.sub}</span>` : nothing}</span>
  <span class="ct">${control}</span>
</div>`;

export const seg = <T extends string | number>(
  name: string,
  options: readonly (readonly [T, Content])[],
  value: T,
  change: (value: T) => void,
  disabled = false,
): TemplateResult => html`<span class="seg" role="group" aria-label=${name}>${options.map(
  ([key, text]) =>
    html`<button aria-pressed=${key === value} ?disabled=${disabled} @click=${() => key !== value && change(key)}>${text}</button>`,
)}</span>`;

export const toggle = (name: string, on: boolean, change: (on: boolean) => void, disabled = false): TemplateResult =>
  html`<button class="sw" role="switch" aria-label=${name} aria-checked=${on} ?disabled=${disabled} @click=${() => change(!on)}></button>`;

export const select = (
  name: string,
  options: readonly (readonly [string, string])[],
  value: string,
  change: (value: string) => void,
  disabled = false,
): TemplateResult => html`<select
  class="sel"
  aria-label=${name}
  ?disabled=${disabled}
  @change=${(e: Event) => change((e.target as HTMLSelectElement).value)}
>${options.map(([key, text]) => html`<option value=${key} .selected=${key === value}>${text}</option>`)}</select>`;

/** A whole number that is sent when the user leaves the box or presses Enter. */
export const number = (
  name: string,
  value: number,
  low: number,
  high: number,
  change: (value: number) => void,
  disabled = false,
): TemplateResult => html`<input
  class="txt n num"
  type="number"
  inputmode="numeric"
  aria-label=${name}
  min=${low}
  max=${high}
  step="1"
  .value=${String(value)}
  ?disabled=${disabled}
  @change=${(e: Event) => {
    const box = e.target as HTMLInputElement;
    const typed = Math.round(Number(box.value));
    const next = box.value.trim() === "" || !Number.isFinite(typed) ? value : Math.min(high, Math.max(low, typed));
    box.value = String(next);
    if (next !== value) change(next);
  }}
/>`;

export const note = (path: string, text: Content, warn = false, action: Content = nothing): TemplateResult =>
  html`<div class="note ${warn ? "warn" : ""}" role=${warn ? "alert" : nothing}>${icon(path, 18)}<span>${text}</span>${action}</div>`;

/** The sample of a link line: colour and dash as on the map, with its word or number. */
export const swatch = (quality: Quality, text: Content = QUALITY_WORD[quality]): TemplateResult =>
  html`<span class="q"><svg width="26" height="6" viewBox="0 0 26 6" aria-hidden="true">${svg`<line class="stroke-${quality}" x1="0" y1="3" x2="26" y2="3"></line>`}</svg><span>${text}</span></span>`;

export const subTabs = <T extends string>(options: readonly (readonly [T, string])[], value: T, change: (value: T) => void): TemplateResult =>
  html`<div class="utabs" role="tablist">${options.map(
    ([key, text]) => html`<button role="tab" aria-selected=${key === value} @click=${() => change(key)}>${text}</button>`,
  )}</div>`;
