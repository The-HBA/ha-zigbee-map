/** The look: Home Assistant's theme variables, bordered groups, underline tabs, chips on a phone. */
import { css } from "lit";

export const shared = css`
  * { box-sizing: border-box; }
  :host {
    --r: var(--ha-card-border-radius, 12px);
    --ir: calc(var(--r) - 3px);
    --ctl: color-mix(in srgb, var(--disabled-color, #6f6f6f) 22%, transparent);
    --hov: color-mix(in srgb, var(--primary-text-color) 10%, transparent);
    --sel: color-mix(in srgb, var(--primary-color) 20%, transparent);
    --bg: var(--ha-card-background, var(--card-background-color));
    --t2: var(--secondary-text-color);
    --line: var(--divider-color);
    font: 14px/1.4 var(--ha-font-family-body, Roboto, system-ui, sans-serif);
    -webkit-font-smoothing: antialiased;
    color: var(--primary-text-color);
  }
  [hidden] { display: none !important; }
  button, input, select { font: inherit; color: inherit; }
  button { -webkit-tap-highlight-color: transparent; }
  :focus-visible { outline: 2px solid var(--primary-color); outline-offset: 2px; }
  svg { display: block; flex: none; }
  p { margin: 0; }
  a { color: var(--primary-color); }
  .muted { color: var(--t2); }
  .sm { font-size: 12px; }
  .num { font-variant-numeric: tabular-nums; }
  .grow { flex: 1; min-width: 0; }
  .wrap { overflow-wrap: anywhere; }

  .utabs { display: flex; gap: 4px; border-bottom: 1px solid var(--line); margin: 6px 0 16px; overflow-x: auto; scrollbar-width: none; }
  .utabs button { border: 0; background: none; height: 44px; padding: 0 14px; color: var(--t2); font-weight: 500; border-bottom: 2px solid transparent; cursor: pointer; white-space: nowrap; }
  .utabs button[aria-selected="true"] { color: var(--primary-color); border-bottom-color: var(--primary-color); }
  .ah h2 { font-size: 24px; font-weight: 400; margin: 0; }
  .ah p { color: var(--t2); font-size: 13px; margin-top: 2px; }
  :host([narrow]) .ah h2 { font-size: 20px; }

  .grp { background: var(--bg); border: 1px solid var(--line); border-radius: var(--r); padding: 12px 16px 8px; margin: 0 0 16px; min-width: 0; }
  .gh { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; min-height: 28px; margin-bottom: 4px; }
  .gt { font-size: 16px; font-weight: 500; display: flex; align-items: center; gap: 6px; }
  .gs { font-size: 12px; color: var(--t2); flex-basis: 100%; }
  .ga { margin-left: auto; display: flex; gap: 6px; align-items: center; }

  .row { display: flex; align-items: center; gap: 12px; min-height: 48px; padding: 6px 0; }
  .row + .row { border-top: 1px solid var(--line); }
  .row .lb { flex: 1; min-width: 0; display: flex; flex-direction: column; }
  .row .lb .t { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
  .row .lb .s { font-size: 12px; color: var(--t2); }
  .row .ct { flex: none; display: flex; align-items: center; gap: 8px; max-width: 100%; flex-wrap: wrap; justify-content: flex-end; }
  .row.under { flex-wrap: wrap; }
  .row.under .lb { flex-basis: 100%; }
  .row.under .ct { justify-content: flex-start; padding-bottom: 6px; }

  .seg { display: inline-flex; background: var(--ctl); border-radius: var(--ir); padding: 3px; gap: 2px; max-width: 100%; overflow-x: auto; scrollbar-width: none; }
  .seg button { border: 0; background: none; border-radius: calc(var(--ir) - 2px); min-height: 34px; padding: 0 12px; cursor: pointer; font-size: 13px; white-space: nowrap; flex: none; }
  .seg button:hover { background: var(--hov); }
  .seg button[aria-pressed="true"] { background: var(--sel); box-shadow: inset 0 0 0 2px var(--primary-color); font-weight: 500; }
  .sw { width: 40px; height: 22px; border-radius: 11px; border: 0; background: var(--switch-unchecked-track-color, var(--disabled-color)); position: relative; cursor: pointer; flex: none; padding: 0; }
  .sw::after { content: ""; position: absolute; top: 3px; left: 3px; width: 16px; height: 16px; border-radius: 50%; background: #fafafa; transition: left 0.15s; }
  .sw::before { content: ""; position: absolute; inset: -12px -6px; }
  .sw[aria-checked="true"] { background: var(--primary-color); }
  .sw[aria-checked="true"]::after { left: 21px; }
  .sel, .txt { height: 36px; border-radius: var(--ir); border: 0; background-color: var(--ctl); padding: 0 10px; min-width: 0; max-width: 100%; }
  .sel { padding-right: 28px; appearance: none; cursor: pointer; text-overflow: ellipsis;
    background-image: linear-gradient(45deg, transparent 50%, currentColor 50%), linear-gradient(135deg, currentColor 50%, transparent 50%);
    background-position: calc(100% - 15px) 16px, calc(100% - 10px) 16px; background-size: 5px 5px; background-repeat: no-repeat; }
  .sel option { background: var(--card-background-color); color: var(--primary-text-color); }
  .txt { width: 160px; }
  .txt::placeholder { color: var(--t2); }
  .txt.n { width: 84px; text-align: right; }
  :host([narrow]) .txt, :host([narrow]) .sel { font-size: 16px; }
  input[type="time"] { color-scheme: light dark; }
  .btn { min-height: 36px; border-radius: 18px; border: 1px solid var(--line); background: none; padding: 0 14px; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; gap: 6px; font-size: 13px; font-weight: 500; color: inherit; text-decoration: none; white-space: nowrap; }
  .btn:hover { background: var(--hov); }
  .btn.pri { background: var(--primary-color); border-color: var(--primary-color); color: var(--text-primary-color, #fff); }
  .btn.pri:hover { background: color-mix(in srgb, var(--primary-color) 86%, #000); }
  .btn.bad { color: var(--error-color); }
  .btn:disabled, .seg button:disabled, .sel:disabled, .txt:disabled, .sw:disabled { cursor: default; opacity: 0.5; }
  .ico { width: 40px; height: 40px; border-radius: 50%; border: 0; background: none; display: grid; place-items: center; cursor: pointer; color: var(--t2); flex: none; padding: 0; }
  .ico:hover { background: var(--hov); }
  .ico:disabled { opacity: 0.35; cursor: default; }
  .btns { display: flex; gap: 8px; flex-wrap: wrap; padding: 8px 0; }
  .chip { display: inline-flex; align-items: center; gap: 4px; min-height: 22px; padding: 0 8px; border-radius: 11px; background: var(--ctl); font-size: 12px; color: var(--t2); white-space: nowrap; }
  .chip.warn { background: color-mix(in srgb, var(--warning-color, #ffa600) 20%, transparent); color: var(--primary-text-color); }

  .hq { width: 20px; height: 20px; border-radius: 50%; border: 1px solid var(--line); background: none; color: var(--t2); font-size: 12px; font-weight: 600; line-height: 18px; padding: 0; cursor: pointer; flex: none; display: inline-grid; place-items: center; position: relative; }
  .hq::before { content: ""; position: absolute; inset: -10px; }
  .hq:hover, .hq[aria-expanded="true"] { color: var(--primary-color); border-color: var(--primary-color); }

  .note { display: flex; gap: 8px; align-items: flex-start; font-size: 13px; color: var(--t2); padding: 8px 0; }
  .note > span { min-width: 0; flex: 1; }
  .note.warn { color: var(--primary-text-color); background: color-mix(in srgb, var(--warning-color, #ffa600) 14%, transparent); border-radius: var(--ir); padding: 10px 12px; margin-bottom: 12px; align-items: center; flex-wrap: wrap; }
  .note.warn svg { color: var(--warning-color, #ffa600); }
  .empty { padding: 24px 12px; text-align: center; color: var(--t2); }
  .empty h3 { color: var(--primary-text-color); font-weight: 500; font-size: 18px; margin: 12px 0 6px; }
  .empty svg { margin: 0 auto; }
  .empty .btns { justify-content: center; }

  /* Link quality: a colour, a dash and a word, never the colour alone. */
  .q { display: inline-flex; align-items: center; gap: 6px; white-space: nowrap; }
  .q svg line { stroke-width: 3; }
  .stroke-good { stroke: var(--q-good); }
  .stroke-fair { stroke: var(--q-fair); stroke-dasharray: 9 4; }
  .stroke-weak { stroke: var(--q-weak); stroke-dasharray: 3 4; }
  .stroke-none { stroke: var(--t2); stroke-dasharray: 1 5; }

  .list { display: flex; flex-direction: column; }
  .item { display: flex; align-items: center; gap: 10px; border: 0; background: none; text-align: left; padding: 7px 8px; margin: 0 -8px; border-radius: 9px; min-height: 44px; cursor: pointer; }
  .item:hover { background: var(--hov); }
  .item[aria-current="true"] { background: var(--sel); }
  .item .im { flex: 1; min-width: 0; display: flex; flex-direction: column; }
  .item .in { font-weight: 500; overflow-wrap: anywhere; }
  .item .is { font-size: 12px; color: var(--t2); }
  table { width: 100%; border-collapse: collapse; font-size: 13px; }
  th { text-align: left; font-weight: 500; color: var(--t2); font-size: 12px; padding: 6px 10px 6px 0; white-space: nowrap; }
  td { padding: 8px 10px 8px 0; border-top: 1px solid var(--line); vertical-align: middle; }
  th.r, td.r { text-align: right; font-variant-numeric: tabular-nums; }
  .tablewrap { overflow-x: auto; }
  .kv { display: flex; justify-content: space-between; gap: 12px; padding: 5px 0; align-items: center; }
  .kv > span:first-child { color: var(--t2); display: flex; align-items: center; gap: 6px; flex: none; }
  .kv > b { font-weight: 500; text-align: right; min-width: 0; overflow-wrap: anywhere; }
`;
