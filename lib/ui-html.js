'use strict';

// Shared styles for HTML states shown by Admin. Colors follow the Admin theme:
// default values are for the light theme, the :has selector switches to the
// dark theme without relying on the host operating system preference.
const UI_STYLE =
  '<style>' +
  '.hk-ui{' +
  '--hk-surface:#ffffff;--hk-text:#1f2d24;--hk-muted:#526158;--hk-border:rgba(31,45,36,.2);' +
  '--hk-subtle:#f2f5f3;--hk-ok:#17643a;--hk-ok-bg:#e7f5ec;--hk-warn:#7a4a00;--hk-warn-bg:#fff4d6;' +
  '--hk-danger:#a5281b;--hk-danger-bg:#fdecea;--hk-info:#155a8a;--hk-info-bg:#e8f3fb;' +
  '--hk-neutral:#4b5563;--hk-neutral-bg:#edf0f2;color:var(--hk-text);line-height:1.4}' +
  'body:has(.iob-ani-theme-dark) .hk-ui,body:has(.iob-ani-theme-dark){' +
  '--hk-surface:#18212d;--hk-text:#e8edf5;--hk-muted:#aab6c5;--hk-border:rgba(232,237,245,.22);' +
  '--hk-subtle:#1e2936;--hk-ok:#86efac;--hk-ok-bg:#123522;--hk-warn:#fcd34d;--hk-warn-bg:#3b2d0b;' +
  '--hk-danger:#fca5a5;--hk-danger-bg:#3a1717;--hk-info:#93c5fd;--hk-info-bg:#132c45;' +
  '--hk-neutral:#cbd5e1;--hk-neutral-bg:#273241}' +
  '.hk-ui *{box-sizing:border-box}' +
  '.hk-ui img{max-width:100%;height:auto}' +
  'img[src^="data:image/jpeg"],img[src^="data:image/jpg"]{max-width:100%;height:auto}' +
  '.hk-card{width:100%;max-width:900px;background:var(--hk-surface);color:var(--hk-text);' +
  'border:1px solid var(--hk-border);border-radius:14px;padding:14px 16px;text-align:left}' +
  '.hk-card-omlet{max-width:520px}' +
  '.hk-card-automation{max-width:820px}' +
  '.hk-header{display:flex;justify-content:space-between;align-items:center;gap:10px 12px;flex-wrap:wrap;margin-bottom:10px}' +
  '.hk-title{font-size:19px;font-weight:700;overflow-wrap:anywhere}' +
  '.hk-connection{display:flex;gap:8px;align-items:center;flex-wrap:wrap;font-size:15px}' +
  '.hk-connection-item{white-space:nowrap}' +
  '.hk-door-state{display:flex;align-items:center;gap:10px;font-size:26px;font-weight:700;margin-bottom:10px;overflow-wrap:anywhere}' +
  '.hk-door-dot{display:inline-block;width:18px;height:18px;border-radius:3px;flex:0 0 auto}' +
  '.hk-door-dot-open{background:#b45309}.hk-door-dot-closed{background:#17643a}.hk-door-dot-unknown{background:#6b7280}' +
  'body:has(.iob-ani-theme-dark) .hk-door-dot-open{background:#fbbf24}' +
  'body:has(.iob-ani-theme-dark) .hk-door-dot-closed{background:#4ade80}' +
  'body:has(.iob-ani-theme-dark) .hk-door-dot-unknown{background:#94a3b8}' +
  '.hk-light-state{display:flex;align-items:center;gap:10px;font-size:19px;font-weight:600;margin-bottom:12px}' +
  '.hk-fault{font-size:14px;font-weight:700;color:var(--hk-danger);margin-bottom:10px;overflow-wrap:anywhere}' +
  '.hk-event{display:flex;align-items:center;gap:10px;background:var(--hk-subtle);border-radius:10px;' +
  'padding:10px 12px;font-size:14px;overflow-wrap:anywhere}' +
  '.hk-muted{color:var(--hk-muted)}' +
  '.hk-meta{display:flex;gap:8px 16px;flex-wrap:wrap;font-size:13px;color:var(--hk-muted)}' +
  '.hk-badge{display:inline-flex;align-items:center;font-size:12px;font-weight:700;padding:4px 10px;' +
  'border-radius:999px;max-width:100%;white-space:normal;overflow-wrap:anywhere}' +
  '.hk-badge-ok{background:var(--hk-ok-bg);color:var(--hk-ok)}' +
  '.hk-badge-warn{background:var(--hk-warn-bg);color:var(--hk-warn)}' +
  '.hk-badge-danger{background:var(--hk-danger-bg);color:var(--hk-danger)}' +
  '.hk-badge-info{background:var(--hk-info-bg);color:var(--hk-info)}' +
  '.hk-badge-neutral{background:var(--hk-neutral-bg);color:var(--hk-neutral)}' +
  '.hk-next{display:flex;gap:8px;align-items:flex-start;background:var(--hk-subtle);border:1px solid var(--hk-border);' +
  'border-radius:8px;padding:9px 11px;color:var(--hk-text);font-size:14px;font-weight:600;line-height:1.4;' +
  'margin-bottom:10px;overflow-wrap:anywhere}' +
  '.hk-next-warning{background:var(--hk-warn-bg);border-color:color-mix(in srgb,var(--hk-warn) 45%,transparent);color:var(--hk-warn)}' +
  '.hk-next-danger{background:var(--hk-danger-bg);border-color:color-mix(in srgb,var(--hk-danger) 45%,transparent);color:var(--hk-danger)}' +
  '.hk-light-line{font-size:13px;color:var(--hk-muted);margin-bottom:6px;overflow-wrap:anywhere}' +
  '.hk-disclosure{margin-top:10px}' +
  '.hk-disclosure>summary{cursor:pointer;font-size:13px;font-weight:600;color:var(--hk-info);width:fit-content;' +
  'padding:2px 0;border-bottom:1px dotted currentColor}' +
  '.hk-disclosure>summary:focus-visible{outline:2px solid var(--hk-info);outline-offset:3px;border-radius:2px}' +
  '.hk-detail-lines{margin-top:8px;font-size:13px;color:var(--hk-muted);min-width:0}' +
  '.hk-detail-lines>div{padding:2px 0;overflow-wrap:anywhere}' +
  '.hk-notice{display:flex;gap:10px;align-items:flex-start;max-width:900px;border-radius:8px;' +
  'padding:10px 12px;font-size:13px;line-height:1.45;border:1px solid var(--hk-border);margin-bottom:8px;overflow-wrap:anywhere}' +
  '.hk-notice-warning{background:var(--hk-warn-bg);border-color:color-mix(in srgb,var(--hk-warn) 45%,transparent);color:var(--hk-warn)}' +
  '.hk-notice-success{background:var(--hk-ok-bg);border-color:color-mix(in srgb,var(--hk-ok) 45%,transparent);color:var(--hk-ok)}' +
  '.hk-notice-info{background:var(--hk-info-bg);border-color:color-mix(in srgb,var(--hk-info) 45%,transparent);color:var(--hk-info)}' +
  '.hk-error{font-size:13px;line-height:1.4;font-weight:600;color:var(--hk-danger);overflow-wrap:anywhere}' +
  '.hk-model-groups{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(210px,100%),1fr));gap:10px;margin-top:10px}' +
  '.hk-group{border:1px solid var(--hk-border);border-radius:10px;padding:10px 12px;background:var(--hk-subtle);min-width:0}' +
  '.hk-group-title{font-size:12px;font-weight:700;color:var(--hk-muted);margin-bottom:8px;overflow-wrap:anywhere}' +
  '.hk-stats{display:flex;flex-wrap:wrap;gap:10px 22px}' +
  '.hk-stat{min-width:130px;flex:1 1 130px;max-width:100%}' +
  '.hk-stat-label{font-size:12px;color:var(--hk-muted);line-height:1.3;margin-bottom:2px;overflow-wrap:anywhere}' +
  '.hk-stat-value{font-size:15px;font-weight:700;line-height:1.35;color:var(--hk-text);overflow-wrap:anywhere}' +
  '.hk-stat-ok{color:var(--hk-ok)}.hk-stat-danger{color:var(--hk-danger)}.hk-stat-neutral{color:var(--hk-neutral)}' +
  '.hk-count-grid{display:flex;flex-wrap:wrap;align-items:flex-start;gap:4px 24px;width:100%;text-align:left}' +
  '.hk-count-metric{min-width:0}' +
  '.hk-count-label{font-size:12px;color:var(--hk-muted);line-height:1.3;overflow-wrap:anywhere}' +
  '.hk-count-value{display:inline-block;border-bottom:1px dotted var(--hk-muted);padding:2px 0;font-size:17px;line-height:1.5;font-weight:700}' +
  '.hk-count-status{font-size:17px;font-weight:700;line-height:1.5;padding:2px 0;overflow-wrap:anywhere;max-width:100%}' +
  '.hk-text-ok{color:var(--hk-ok)}.hk-text-danger{color:var(--hk-danger)}.hk-text-neutral{color:var(--hk-neutral)}' +
  '@media (max-width:480px){.hk-card{padding:12px}.hk-door-state{font-size:22px}.hk-title{font-size:17px}' +
  '.hk-meta{gap:6px 12px}.hk-badge{font-size:11px}.hk-disclosure>summary{min-height:44px;display:flex;align-items:center}}' +
  '</style>';

/**
 * Wrap an HTML state fragment with theme-aware styles.
 *
 * @param {string} html - trusted, already escaped HTML
 * @returns {string} styled fragment
 */
function uiWrap(html) {
  return `${UI_STYLE}<div class="hk-ui">${html}</div>`;
}

module.exports = { UI_STYLE, uiWrap };
