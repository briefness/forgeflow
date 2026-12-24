/** ForgeFlow Token-Driven UI Component Primitives Stylesheet (`public/ui-kit.css`). */
export function buildUiKitCss(): string {
  return `/**
 * ForgeFlow UI Component Primitives (public/ui-kit.css)
 * Token-themed & accessible, wrapped in @layer ff-kit so author styles always win the cascade.
 */
@layer ff-kit {
:root {
  --ff-z-bg: -1; --ff-z-base: 1; --ff-z-sticky: 35; --ff-z-nav: 50; --ff-z-dropdown: 70; --ff-z-overlay: 140; --ff-z-toast: 160;
  --ff-radius-outer: var(--ff-radius, 14px);
  --ff-radius-inner: max(4px, calc(var(--ff-radius-outer, 14px) - 6px));
  --ff-surface-1: color-mix(in srgb, var(--ff-color-surface, #111318) 96%, var(--ff-color-bg, #090a0d));
  --ff-surface-2: color-mix(in srgb, var(--ff-color-surface, #111318) 90%, var(--ff-color-text, #f8fafc) 4%);
  --ff-surface-elevated: color-mix(in srgb, var(--ff-color-surface, #111318) 86%, var(--ff-color-text, #f8fafc) 8%);
  --ff-rim-light: inset 0 1px 0 color-mix(in srgb, var(--ff-color-text, #f8fafc) 9%, transparent);
  --ff-shadow-ambient: 0 1px 2px color-mix(in srgb, #000000 18%, transparent), 0 8px 24px -10px color-mix(in srgb, #000000 28%, transparent);
  --ff-shadow-elevated: 0 2px 6px color-mix(in srgb, #000000 20%, transparent), 0 20px 44px -16px color-mix(in srgb, #000000 38%, transparent);
  accent-color: var(--ff-color-primary, #38bdf8);
}
@media (prefers-color-scheme: light) {
  :root {
    --ff-rim-light: inset 0 1px 0 rgba(255, 255, 255, 0.72);
    --ff-shadow-ambient: 0 1px 2px rgba(15, 23, 42, 0.05), 0 8px 22px -12px rgba(15, 23, 42, 0.12);
    --ff-shadow-elevated: 0 2px 6px rgba(15, 23, 42, 0.06), 0 18px 38px -16px rgba(15, 23, 42, 0.16);
  }
}
h1, h2, h3 { text-wrap: balance; }
.ff-tabular, [data-ff-odometer], [data-ff-ticker] { font-variant-numeric: tabular-nums; }
.ff-surface-1 { background: var(--ff-surface-1); border: 1px solid var(--ff-color-border, rgba(148, 163, 184, 0.16)); box-shadow: var(--ff-rim-light); }
.ff-surface-2 { background: var(--ff-surface-2); border: 1px solid var(--ff-color-border, rgba(148, 163, 184, 0.18)); box-shadow: var(--ff-rim-light), var(--ff-shadow-ambient); }
.ff-surface-elevated { background: var(--ff-surface-elevated); border: 1px solid var(--ff-color-border, rgba(148, 163, 184, 0.22)); box-shadow: var(--ff-rim-light), var(--ff-shadow-elevated); }
input, select, textarea { color-scheme: inherit; accent-color: var(--ff-color-primary, #38bdf8); }
select option, select optgroup { background-color: var(--ff-color-surface, #111318); color: var(--ff-color-text, #f8fafc); }

.ff-btn {
  display: inline-flex; align-items: center; justify-content: center; gap: 8px;
  min-height: 40px; padding: 0 16px; border-radius: var(--ff-radius-inner, 8px);
  border: 1px solid var(--ff-color-border, rgba(148, 163, 184, 0.22));
  background: var(--ff-color-surface, #111318); color: var(--ff-color-text, #f8fafc);
  font-weight: 600; font-size: 14px; line-height: 1; cursor: pointer; user-select: none; text-decoration: none;
  transition: transform var(--ff-duration-fast, 140ms) var(--ff-ease, cubic-bezier(0.22, 1, 0.36, 1)), background-color var(--ff-duration-fast, 140ms) var(--ff-ease, cubic-bezier(0.22, 1, 0.36, 1)), border-color var(--ff-duration-fast, 140ms) var(--ff-ease, cubic-bezier(0.22, 1, 0.36, 1)), opacity var(--ff-duration-fast, 140ms) var(--ff-ease, cubic-bezier(0.22, 1, 0.36, 1));
}
.ff-btn:hover { border-color: color-mix(in srgb, var(--ff-color-primary, #38bdf8) 55%, var(--ff-color-border, #334155)); }
.ff-btn:active { transform: scale(var(--ff-press-scale, 0.96)); }
.ff-btn:focus-visible { outline: 2px solid var(--ff-color-primary, #38bdf8); outline-offset: 2px; }
.ff-btn:disabled, .ff-btn[aria-disabled="true"] { opacity: 0.52; cursor: not-allowed; transform: none; }
.ff-btn-primary { background: var(--ff-color-primary, #38bdf8); color: var(--ff-color-on-primary, #041016); border-color: transparent; }
.ff-btn-primary:hover { background: color-mix(in srgb, var(--ff-color-primary, #38bdf8) 88%, #ffffff); }
.ff-btn-ghost { background: transparent; border-color: transparent; }
.ff-btn-ghost:hover { background: color-mix(in srgb, var(--ff-color-text, #ffffff) 7%, transparent); }
.ff-btn-outline { background: transparent; }
.ff-btn-danger { background: color-mix(in srgb, #f43f5e 16%, transparent); color: #fb7185; border-color: color-mix(in srgb, #f43f5e 40%, transparent); }
.ff-btn-sm { min-height: 32px; padding: 0 11px; font-size: 12.5px; }
.ff-btn-icon { width: 36px; min-height: 36px; padding: 0; }

.ff-card {
  background: var(--ff-surface-1, var(--ff-color-surface, #0f1115));
  border: 1px solid var(--ff-color-border, rgba(148, 163, 184, 0.16));
  border-radius: var(--ff-radius-outer, 14px); padding: var(--ff-space-card, 24px);
  box-shadow: var(--ff-rim-light), var(--ff-shadow-card, var(--ff-shadow-ambient));
}

.ff-badge {
  display: inline-flex; align-items: center; gap: 6px; padding: 4px 10px; border-radius: 999px;
  font-size: 12px; font-weight: 600; line-height: 1.2;
  border: 1px solid var(--ff-color-border, rgba(148, 163, 184, 0.2));
  background: color-mix(in srgb, var(--ff-color-surface, #111318) 84%, transparent);
  color: var(--ff-color-text-muted, #94a3b8);
}
.ff-badge-primary { color: var(--ff-color-primary, #38bdf8); background: color-mix(in srgb, var(--ff-color-primary, #38bdf8) 12%, transparent); border-color: color-mix(in srgb, var(--ff-color-primary, #38bdf8) 32%, transparent); }
.ff-badge-success { color: #34d399; background: rgba(16, 185, 129, 0.12); border-color: rgba(16, 185, 129, 0.3); }
.ff-badge-danger { color: #fb7185; background: rgba(244, 63, 94, 0.12); border-color: rgba(244, 63, 94, 0.3); }

.ff-input, .ff-select {
  width: 100%; min-height: 40px; padding: 0 12px; border-radius: var(--ff-radius-inner, 8px);
  border: 1px solid var(--ff-color-border, rgba(148, 163, 184, 0.22));
  background: color-mix(in srgb, var(--ff-color-bg, #090a0d) 72%, var(--ff-color-surface, #111318));
  color: var(--ff-color-text, #f8fafc); font: inherit; outline: none;
  transition: border-color var(--ff-duration-fast, 140ms) var(--ff-ease, cubic-bezier(0.22, 1, 0.36, 1)), box-shadow var(--ff-duration-fast, 140ms) var(--ff-ease, cubic-bezier(0.22, 1, 0.36, 1));
}
.ff-select, select:not([multiple]):not([size]) {
  appearance: none; -webkit-appearance: none; padding-right: 38px !important;
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='16' height='16' viewBox='0 0 24 24' fill='none' stroke='%2394a3b8' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E");
  background-repeat: no-repeat; background-position: right 12px center; background-size: 15px 15px;
}
.ff-input:focus, .ff-select:focus { border-color: var(--ff-color-primary, #38bdf8); box-shadow: 0 0 0 3px color-mix(in srgb, var(--ff-color-primary, #38bdf8) 18%, transparent); }
.ff-search-field { position: relative; display: flex; align-items: center; flex: 1 1 260px; min-width: 200px; max-width: 460px; }
.ff-search-field > [data-ff-icon], .ff-search-field > [data-icon], .ff-search-field > svg {
  position: absolute; left: 13px; top: 50%; transform: translateY(-50%); pointer-events: none; color: var(--ff-color-text-muted, #94a3b8);
}
.ff-search-field > .ff-input, .ff-search-field > input { padding-left: 38px; }
.ff-toolbar { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; margin-bottom: 18px; }
.ff-toolbar-group { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.ff-select-compact { width: auto; min-width: 124px; flex-shrink: 0; }
.ff-select-wrap { position: relative; display: block; width: 100%; min-width: 0; }
.ff-select-wrap-inline { display: inline-block; width: auto; min-width: 124px; flex-shrink: 0; }
.ff-select-native-proxy {
  position: absolute !important; inset: 0 !important; width: 100% !important; height: 100% !important;
  margin: 0 !important; padding: 0 !important; opacity: 0 !important; z-index: 2 !important; cursor: pointer !important;
}
.ff-select-native-proxy:disabled { cursor: not-allowed !important; }
.ff-select-display {
  position: relative; z-index: 1; display: flex; align-items: center; width: 100%;
  min-height: var(--ff-sel-h, 40px); padding: 0 38px 0 12px;
  border-radius: var(--ff-sel-r, var(--ff-radius-inner, 8px));
  border: var(--ff-sel-bd, 1px solid var(--ff-color-border, rgba(148, 163, 184, 0.22)));
  background-color: var(--ff-sel-bg, color-mix(in srgb, var(--ff-color-bg, #090a0d) 72%, var(--ff-color-surface, #111318)));
  color: var(--ff-sel-fg, var(--ff-color-text, inherit)); font-size: var(--ff-sel-fs, inherit);
  pointer-events: none; user-select: none; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.ff-select-display.is-placeholder { color: var(--ff-color-text-muted, #94a3b8); }
.ff-select-display.ff-select-has-custom-caret, .ff-select-display.ff-select-has-kit-caret { background-image: none !important; }
.ff-select-caret {
  position: absolute; right: 12px; top: 50%; transform: translateY(-50%); pointer-events: none;
  display: inline-flex; align-items: center; justify-content: center;
  color: var(--ff-color-text-muted, currentColor); opacity: 0.78;
  transition: transform var(--ff-duration-fast, 140ms) var(--ff-ease, cubic-bezier(0.22, 1, 0.36, 1));
}
.ff-select-wrap.is-open .ff-select-caret { transform: translateY(-50%) rotate(180deg); }
.ff-select-wrap:focus-within .ff-select-display, .ff-select-wrap.is-open .ff-select-display {
  border-color: var(--ff-color-primary, #38bdf8);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--ff-color-primary, #38bdf8) 18%, transparent);
}
.ff-select-wrap.is-disabled .ff-select-display { opacity: 0.52; }
.ff-select-menu {
  position: fixed; z-index: 155; min-width: 160px; max-height: min(280px, 46vh); overflow-y: auto; overscroll-behavior: contain;
  padding: 5px; border-radius: var(--ff-radius-inner, 10px);
  background: var(--ff-color-surface, #111318); color: var(--ff-color-text, #f8fafc);
  border: 1px solid var(--ff-color-border, rgba(148, 163, 184, 0.22));
  box-shadow: 0 18px 42px -12px rgba(0, 0, 0, 0.55), 0 4px 12px -4px rgba(0, 0, 0, 0.28);
  backdrop-filter: blur(16px); -webkit-backdrop-filter: blur(16px);
  opacity: 0; transform: translate3d(0, -4px, 0) scale(0.985); transform-origin: top center;
  transition: opacity 140ms var(--ff-ease, cubic-bezier(0.22, 1, 0.36, 1)), transform 140ms var(--ff-ease, cubic-bezier(0.22, 1, 0.36, 1));
}
.ff-select-menu.is-up { transform: translate3d(0, 4px, 0) scale(0.985); transform-origin: bottom center; }
.ff-select-menu.is-open { opacity: 1; transform: translate3d(0, 0, 0) scale(1); }
.ff-select-option {
  display: flex; align-items: center; justify-content: space-between; gap: 10px; width: 100%;
  padding: 9px 11px; border: 0; border-radius: calc(var(--ff-radius-inner, 10px) - 3px);
  background: transparent; color: var(--ff-color-text, inherit);
  font: inherit; font-size: 13px; line-height: 1.35; text-align: left; cursor: pointer;
  transition: background-color 110ms ease, color 110ms ease;
}
.ff-select-option:hover, .ff-select-option.is-active { background: color-mix(in srgb, var(--ff-color-primary, #38bdf8) 14%, transparent); }
.ff-select-option[aria-selected="true"] {
  color: var(--ff-color-primary, #38bdf8);
  background: color-mix(in srgb, var(--ff-color-primary, #38bdf8) 10%, transparent); font-weight: 600;
}
.ff-select-option[aria-disabled="true"] { opacity: 0.45; cursor: not-allowed; }
.ff-select-group-label {
  padding: 6px 11px 4px; font-size: 11px; font-weight: 600; letter-spacing: 0.06em;
  text-transform: uppercase; color: var(--ff-color-text-muted, #94a3b8);
}

.ff-table-wrap { width: 100%; overflow-x: auto; border: 1px solid var(--ff-color-border, rgba(148, 163, 184, 0.16)); border-radius: var(--ff-radius, 12px); }
table.ff-table { display: table; width: 100%; border-collapse: collapse; font-size: 14px; }
.ff-table { width: 100%; border-collapse: collapse; font-size: 14px; }
.ff-table th, .ff-table td { padding: 13px 16px; text-align: left; border-bottom: 1px solid var(--ff-color-border, rgba(148, 163, 184, 0.12)); font-variant-numeric: tabular-nums; }
.ff-table th { font-size: 12px; font-weight: 600; color: var(--ff-color-text-muted, #94a3b8); letter-spacing: 0.04em; }
.ff-table tbody tr:last-child td { border-bottom: 0; }
.ff-table tbody tr:hover { background: color-mix(in srgb, var(--ff-color-text, #ffffff) 3.5%, transparent); }

.ff-kpi { padding: 16px 18px; border-radius: var(--ff-radius-inner, 8px); border: 1px solid var(--ff-color-border, rgba(148, 163, 184, 0.16)); background: var(--ff-color-surface, #0f1115); }
.ff-kpi-value { display: block; font-size: 22px; font-weight: 700; font-variant-numeric: tabular-nums; line-height: 1.25; }
.ff-kpi-label { display: block; margin-top: 4px; font-size: 12px; color: var(--ff-color-text-muted, #94a3b8); }
.ff-empty { padding: 40px 24px; text-align: center; border: 1px dashed var(--ff-color-border, rgba(148, 163, 184, 0.25)); border-radius: var(--ff-radius, 12px); color: var(--ff-color-text-muted, #94a3b8); }
.ff-kbd { display: inline-flex; align-items: center; padding: 2px 6px; font-family: var(--ff-font-mono, ui-monospace, monospace); font-size: 11px; border-radius: 5px; border: 1px solid var(--ff-color-border, rgba(148, 163, 184, 0.25)); border-bottom-width: 2px; background: var(--ff-color-surface, #111318); }

.ff-icon { display: inline-block; width: 1em; height: 1em; vertical-align: -0.125em; flex-shrink: 0; }
[data-ff-icon], [data-icon] { display: inline-flex; align-items: center; justify-content: center; vertical-align: -0.125em; line-height: 1; flex-shrink: 0; }
[data-ff-icon] > svg, [data-icon] > svg { display: block; flex-shrink: 0; max-width: 100%; max-height: 100%; }
[data-ff-icon]::before, [data-ff-icon]::after, [data-icon]::before, [data-icon]::after { content: none !important; display: none !important; border: 0 !important; }

.ff-toast-stack { position: fixed; right: 18px; bottom: 18px; z-index: 160; display: grid; gap: 10px; width: min(360px, calc(100vw - 32px)); pointer-events: none; }
.ff-toast {
  pointer-events: auto; display: flex; align-items: center; justify-content: space-between; gap: 12px;
  padding: 12px 14px; border-radius: var(--ff-radius, 10px);
  border: 1px solid var(--ff-color-border, rgba(148, 163, 184, 0.22));
  background: var(--ff-color-surface, #101218); color: var(--ff-color-text, #f8fafc); font-size: 13px;
  box-shadow: 0 18px 40px -16px rgba(0, 0, 0, 0.65); opacity: 0; transform: translate3d(0, 10px, 0);
  transition: opacity var(--ff-duration-base, 200ms) var(--ff-ease, cubic-bezier(0.22, 1, 0.36, 1)), transform var(--ff-duration-base, 200ms) var(--ff-ease, cubic-bezier(0.22, 1, 0.36, 1));
}
.ff-toast.is-open { opacity: 1; transform: translate3d(0, 0, 0); }
.ff-toast[data-type="success"] { border-color: rgba(52, 211, 153, 0.45); }
.ff-toast[data-type="error"] { border-color: rgba(251, 113, 133, 0.45); }

.ff-drawer-backdrop, .ff-modal-backdrop {
  position: fixed; inset: 0; z-index: 140; background: rgba(0, 0, 0, 0.62); backdrop-filter: blur(4px);
  display: flex; opacity: 0; pointer-events: none;
  transition: opacity var(--ff-duration-base, 200ms) var(--ff-ease, cubic-bezier(0.22, 1, 0.36, 1));
}
.ff-modal-backdrop { align-items: center; justify-content: center; padding: 20px; }
.ff-drawer-backdrop { justify-content: flex-end; }
.ff-drawer-backdrop.is-open, .ff-modal-backdrop.is-open { opacity: 1; pointer-events: auto; }
.ff-drawer-panel {
  width: min(460px, 100%); height: 100%; background: var(--ff-color-surface, #0e1015);
  border-left: 1px solid var(--ff-color-border, rgba(148, 163, 184, 0.2)); padding: 24px; overflow-y: auto;
  transform: translate3d(100%, 0, 0); transition: transform var(--ff-duration-slow, 280ms) var(--ff-ease, cubic-bezier(0.22, 1, 0.36, 1));
}
.ff-drawer-backdrop.is-open .ff-drawer-panel { transform: translate3d(0, 0, 0); }
.ff-modal-panel {
  width: min(500px, 100%); background: var(--ff-color-surface, #0e1015);
  border: 1px solid var(--ff-color-border, rgba(148, 163, 184, 0.22)); border-radius: var(--ff-radius, 12px); padding: 24px;
  transform: translate3d(0, 10px, 0) scale(0.97); transition: transform var(--ff-duration-base, 200ms) var(--ff-ease, cubic-bezier(0.22, 1, 0.36, 1));
}
.ff-modal-backdrop.is-open .ff-modal-panel { transform: translate3d(0, 0, 0) scale(1); }

[data-ff-accordion] .ff-accordion-panel { display: none; }
[data-ff-accordion][aria-expanded="true"] .ff-accordion-panel { display: block; }

.ff-container { width: min(1180px, calc(100% - 40px)); margin-inline: auto; }
.ff-nav-frosted {
  position: sticky; top: 0; z-index: 50;
  background: color-mix(in srgb, var(--ff-color-bg, #07090e) 78%, transparent);
  backdrop-filter: blur(16px); -webkit-backdrop-filter: blur(16px);
  border-bottom: 1px solid var(--ff-color-border, rgba(148, 163, 184, 0.14));
}
.ff-icon-box {
  display: inline-grid; place-items: center; width: 38px; height: 38px; border-radius: var(--ff-radius-inner, 10px);
  color: var(--ff-color-primary, #38bdf8); background: color-mix(in srgb, var(--ff-color-primary, #38bdf8) 12%, transparent);
  border: 1px solid color-mix(in srgb, var(--ff-color-primary, #38bdf8) 26%, transparent);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.1); flex-shrink: 0;
}
.ff-status-dot { display: inline-block; width: 8px; height: 8px; border-radius: 999px; background: #34d399; box-shadow: 0 0 0 4px rgba(52, 211, 153, 0.16); flex-shrink: 0; }
.ff-window {
  border-radius: var(--ff-radius, 18px); background: var(--ff-color-surface, #0f131c);
  border: 1px solid var(--ff-color-border, rgba(148, 163, 184, 0.16));
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.09), 0 28px 68px -22px rgba(0, 0, 0, 0.55); overflow: hidden;
}
.ff-window-bar {
  display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 10px 16px;
  border-bottom: 1px solid var(--ff-color-border, rgba(148, 163, 184, 0.14));
  background: color-mix(in srgb, var(--ff-color-bg, #07090e) 45%, var(--ff-color-surface, #0f131c));
}
.ff-window-dots { display: inline-flex; gap: 6px; }
.ff-window-dots > span { width: 9px; height: 9px; border-radius: 999px; background: color-mix(in srgb, var(--ff-color-text-muted, #94a3b8) 34%, transparent); }
.ff-window-title { font-family: var(--ff-font-mono, ui-monospace, monospace); font-size: 12px; color: var(--ff-color-text-muted, #94a3b8); }
.ff-window-body { padding: var(--ff-space-card, 24px); }
.ff-stack { display: flex; flex-direction: column; gap: var(--ff-gap, 14px); }
.ff-row { display: flex; align-items: center; gap: var(--ff-gap, 10px); flex-wrap: wrap; }
.ff-between { display: flex; align-items: center; justify-content: space-between; gap: var(--ff-gap, 12px); flex-wrap: wrap; }
.ff-grid-2 { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: var(--ff-gap, 18px); }
.ff-grid-3 { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: var(--ff-gap, 18px); }
.ff-muted { color: var(--ff-color-text-muted, #94a3b8); }
.ff-sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0; }

.ff-cmdk-panel { width: min(560px, 100%); padding: 0; overflow: hidden; }
.ff-cmdk-head { display: flex; align-items: center; gap: 10px; padding: 12px 16px; border-bottom: 1px solid var(--ff-color-border, rgba(148, 163, 184, 0.16)); }
.ff-cmdk-input { flex: 1; min-height: 32px; border: 0; background: transparent; color: var(--ff-color-text, #f8fafc); font: inherit; outline: none; }
.ff-cmdk-list { max-height: 320px; overflow-y: auto; padding: 8px; display: grid; gap: 4px; }
.ff-cmdk-item {
  width: 100%; display: flex; align-items: center; justify-content: space-between; gap: 10px;
  padding: 9px 12px; border: 0; border-radius: var(--ff-radius-inner, 8px); background: transparent;
  color: var(--ff-color-text, #f8fafc); font: inherit; font-size: 13.5px; text-align: left; cursor: pointer;
}
.ff-cmdk-item:hover, .ff-cmdk-item.is-active { background: color-mix(in srgb, var(--ff-color-primary, #38bdf8) 14%, transparent); color: var(--ff-color-primary, #38bdf8); }

:where([class*="feedback"], [class*="empty-state"]):empty { display: none; }

@media (prefers-reduced-motion: reduce) {
  .ff-btn, .ff-toast, .ff-drawer-backdrop, .ff-drawer-panel, .ff-modal-backdrop, .ff-modal-panel, .ff-select-menu { transition: none !important; }
}
}
`;
}
