/** Up and down over time: one bar for each hour or day, with its numbers under the pointer. */
import { css, html, LitElement, nothing } from "lit";
import { duration } from "./logic";
import { percent, slotState } from "./health";
import { shared } from "./styles";
import type { Slot } from "./types";

const WORD = { up: "Up", part: "Partly down", down: "Down", none: "Nobody watched" } as const;

export class UptimeStrip extends LitElement {
  static override properties = { slots: { attribute: false }, label: { attribute: false }, at: { state: true } };
  slots: Slot[] = [];
  label: (slot: Slot) => string = () => "";
  at: number | null = null;

  static override styles = [
    shared,
    css`
      :host { display: block; position: relative; }
      .bars { display: flex; gap: 2px; height: 40px; touch-action: pan-y; border-radius: 4px; }
      .bars i { flex: 1; min-width: 1px; border-radius: 3px; background: var(--success-color, #43a047); position: relative; overflow: hidden; }
      .bars i.none { background: var(--ctl); }
      .bars i.down { background: var(--error-color); }
      .bars i b { position: absolute; left: 0; right: 0; bottom: 0; min-height: 5px; background: var(--error-color); border-top: 2px solid var(--bg); }
      .bars i.on { outline: 2px solid var(--primary-text-color); outline-offset: 1px; overflow: visible; }
      .ends { display: flex; justify-content: space-between; font-size: 12px; color: var(--t2); padding-top: 4px; }
      .tip { position: absolute; bottom: calc(100% + 6px); padding: 6px 10px; border-radius: 8px; background: var(--card-background-color); border: 1px solid var(--line); box-shadow: 0 4px 14px rgb(0 0 0 / 25%); font-size: 12px; pointer-events: none; white-space: nowrap; z-index: 1; }
      .tip b { display: block; font-size: 14px; }
    `,
  ];

  protected override render() {
    const { slots, at } = this;
    if (!slots.length) return nothing;
    const near = (e: PointerEvent): void => {
      const box = (e.currentTarget as Element).getBoundingClientRect();
      this.at = Math.max(0, Math.min(slots.length - 1, Math.floor(((e.clientX - box.left) / box.width) * slots.length)));
    };
    const key = (e: KeyboardEvent): void => {
      const way = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
      if (!way) return;
      e.preventDefault();
      this.at = Math.max(0, Math.min(slots.length - 1, (at ?? slots.length) + way));
    };
    const slot = at === null ? null : slots[at];
    const downs = slots.filter((s) => s.down).length;
    return html`<div class="bars" role="img" tabindex="0" aria-label=${downs ? `Down in ${downs} of ${slots.length} parts` : "Never down"}
        @pointermove=${near} @pointerdown=${near} @pointerleave=${() => (this.at = null)} @blur=${() => (this.at = null)} @keydown=${key}>
        ${slots.map((s, i) => {
          const state = slotState(s);
          return html`<i class="${state} ${i === at ? "on" : ""}">${state === "part" ? html`<b style="height:${Math.round((100 * s.down) / s.watched)}%"></b>` : nothing}</i>`;
        })}</div>
      <div class="ends"><span>${this.label(slots[0])}</span><span>Now</span></div>
      ${slot
        ? html`<div class="tip" style=${at! > slots.length / 2 ? `right:${100 - ((at! + 1) * 100) / slots.length}%` : `left:${(at! * 100) / slots.length}%`}>
            <b>${WORD[slotState(slot)]}</b>${this.label(slot)}${slot.down ? html`<br />Down ${duration(slot.down)}, up ${percent((100 * (slot.watched - slot.down)) / slot.watched)}` : nothing}</div>`
        : nothing}`;
  }
}
