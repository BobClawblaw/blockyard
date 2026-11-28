// App core: session, SSE link, routing, the sync hero, and the Overview page.
// Chart pages live in panels.js.
// histogram/scatter/meter/stackedBars are named below in the `helpers.charts`
// object, which is module scope: an identifier that is referenced there but not
// imported throws while app.js is still evaluating -- before login, before the
// stream, before a single pixel. The page then shows nothing at all and the server
// log shows nothing either, because no request was ever made. Import them.
import { lineChart, histogram, scatter, meter, stackedBars, sparkline, paint, resetCanvas, COL } from './charts.js';
import * as F from './fmt.js';
import { renderMiningOverview, renderMining, renderBlockSpace, refreshLabel } from './mining.js';
import { viewerIdle } from './details3d.js';
import {
  loadSettings, setSetting, saveSettings, resetSettings, seedSettings, setSettingsPush, settingsPushPending, normalise as normaliseSettings,
  SETTINGS_KEY, PANEL as SETTINGS_PANEL, formatRangeValue, SKY_BOARDS, SKY_CHOICES,
  settingsMode, setSettingsMode, SETTINGS_MODES } from './settings.js';
// APPEARANCE (2026-09-16): the theme goes on <html> before the first paint, from the browser's copy
// of the settings, and follows every change after (followTheme); the cards' swatches are painted
// through the CSSOM because the CSP refuses a style attribute in markup
import { TAB_ROWS } from './settings.js';
import { followTheme, presetFace, resolveScheme, resolveTheme, PRESETS, BASE_KEYS } from './theme.js';
import { renderExplorer } from './explorer.js';
import { renderMarkets, summaryHtml as marketsSummaryHtml, REFRESH_MS as MARKETS_REFRESH_MS } from './markets.js';
import { renderKiosk } from './kiosk.js';
import { renderWeather, renderWeatherPage, tabShown as weatherTabShown } from './weather.js';
// THE GAMES LOAD WHEN THEY ARE OPENED (the outside review of 2026-09-16: "Move the DOOM/Wolfenstein/
// Quake emulator and 3D games into an optional, separately loadable module ... This reduces the
// attack and bug surface of the core monitor"). They were static imports, so the Overview of a node
// monitor fetched and evaluated twenty game modules -- a quarter of the app's code -- before it drew
// a chart. Each game is now an import() made the first time its page is opened; a monitor that is
// only ever used as a monitor never runs a line of them.
const GAMES = Object.freeze({
  tetrust: () => import('./tetrust.js').then((m) => m.renderTetrust),
  blockout: () => import('./blockout.js').then((m) => m.renderBlockout),
  blockanoid: () => import('./blockanoid.js').then((m) => m.renderBlockanoid),
  scorched: () => import('./scorchedyard.js').then((m) => m.renderScorchedYard),
  wolf3d: () => import('./wolf3d.js').then((m) => m.renderWolf3d),
  doom: () => import('./doom.js').then((m) => m.renderDoom),
  quake: () => import('./quake.js').then((m) => m.renderQuake),
});
const gameRenderers = new Map();
const gameLoads = new Map();
/** Draw a game's page, loading its module the first time; the page repaints once it has arrived. */
function renderGame(page, s) {
  const draw = gameRenderers.get(page);
  if (draw) { draw(s, state, helpers); return; }
  if (gameLoads.has(page)) return;
  gameLoads.set(page, GAMES[page]()
    .then((fn) => { gameRenderers.set(page, fn); if (state.page === page) render(); })
    .catch((e) => { gameLoads.delete(page); toast(`${page} could not be loaded: ${e.message}`, 'bad'); }));
}
import { renderAbout } from './about.js';
import { renderChain, renderMempool, renderPeers, renderNetwork, renderLogs, renderNode, renderAdmin, ensureLogsLoaded, init as initPanels, initChainDrill } from './panels.js';

followTheme();

// panels.js needs the formatters but must not import them from here (circular);
// they are injected once at module start instead.
initPanels(F);

export const state = {
  snap: null,
  // the Block space viewer's mode (mining.js VIEWER_MODES), remembered per browser
  viewerMode: (() => { try { return globalThis.localStorage?.getItem('blockyard.viewerMode') === '2' ? '2' : '1'; } catch { return '1'; } })(),
  denseBlock: null,
  series: null,
  events: [],
  // Liveness bookkeeping for the stream. Without these a dropped SSE leaves the page
  // looking exactly like a healthy one: frozen numbers, a badge stuck on
  // "reconnecting", and not a single line in any log.
  lastFrameAt: Date.now(),
  startedAt: Date.now(),
  streamFails: 0,
  user: null,
  // Whether the server has accounts at all. Default true so nothing flashes "open
  // access" before /api/me answers; boot() sets it from the server's own report.
  accounts: true,
  caps: null,
  cfg: null,
  nodes: [],
  node: null,
  page: 'overview',
  paused: false,
  pausedHard: false,
  seenSeq: 0,
  charts: {},
  // Per-node cache. Two reasons, both about honesty: switching nodes must never
  // leave the previous node's chart on screen, and a transient gap in the stream
  // must never blank a chart that already has data for the node you are looking
  // at. So data is kept per node, canvases are wiped only on a node switch, and
  // sampling happens in the background.
  byNode: new Map(),
  heroForced: false,
};

const nodeRec = (id) => {
  if (!id) return {};
  if (!state.byNode.has(id)) state.byNode.set(id, {});
  return state.byNode.get(id);
};

/** Every chart canvas currently in the document. */
const allCanvases = () => [...document.querySelectorAll('canvas.chart')];

/**
 * Write data-driven sizes through the CSSOM.
 *
 * CSP `style-src 'self'` refuses `style="width:42%"` inside injected HTML, which is
 * why this app spent a while with a `style-src-attr 'unsafe-inline'` allowance -- an
 * allowance that also permitted any injected markup to style itself however it
 * liked. The narrow fix is not to widen the policy: markup now carries
 * `data-w` / `data-left` / `data-h`, and the value lands on `el.style.width` here,
 * which CSP permits because it is not parsed markup. A string that never reaches an
 * HTML attribute cannot be an injection site.
 *
 * Numbers only. Anything that will not parse as a number is skipped and left at the
 * class default, so a malformed figure degrades to "no bar" rather than to "the
 * first string the node printed became CSS".
 */
export function applyDataSizes(root = document) {
  const set = (sel, prop, transform) => {
    let nodes = [];
    try { nodes = root.querySelectorAll(sel); } catch { return; } // the DOM stub answers nothing
    for (const el of nodes ?? []) {
      const raw = el.dataset?.[attrOf(sel)];
      if (raw == null || raw === '') continue;
      const n = Number(raw);
      if (!Number.isFinite(n)) continue;
      const v = transform(Math.max(0, Math.min(100, n)));
      try { el.style[prop] = v; } catch { /* a stub without a CSSOM has nothing to set */ }
    }
  };
  set('[data-w]', 'width', (n) => `${n}%`);
  set('[data-left]', 'left', (n) => `${n}%`);
  set('[data-h]', 'height', (n) => `${n}%`);
  return root;
}

const attrOf = (sel) => ({ '[data-w]': 'w', '[data-left]': 'left', '[data-h]': 'h' }[sel] ?? 'w');

/**
 * Wipe every chart. Called ONLY when the selected node changes: the pixels on
 * screen belong to a different daemon, and leaving them up while the header
 * names another node would be a straight lie.
 */
function resetAllCharts() {
  for (const c of allCanvases()) resetCanvas(c);
}

// ------------------------------------------------------------------ api

const csrf = () => {
  const m = /(?:^|;\s*)blockyard_csrf=([^;]+)/.exec(document.cookie);
  return m ? decodeURIComponent(m[1]) : null;
};

async function api(path, { method = 'GET', body } = {}) {
  const opt = { method, headers: {}, credentials: 'same-origin' };
  if (body !== undefined) {
    opt.headers['Content-Type'] = 'application/json';
    opt.headers['X-CSRF-Token'] = csrf() ?? '';
    opt.body = JSON.stringify(body);
  }
  const res = await fetch(path, opt);
  if (res.status === 401) {
    window.location.href = '/login';
    throw new Error('signed out');
  }
  let data = null;
  try { data = await res.json(); } catch { data = { error: { message: `HTTP ${res.status}` } }; }
  if (!res.ok) {
    const err = new Error(data?.error?.message ?? `HTTP ${res.status}`);
    err.status = res.status;
    err.payload = data;
    throw err;
  }
  return data;
}

function toast(msg, kind = '') {
  const box = document.getElementById('toast');
  const el = document.createElement('div');
  el.className = kind;
  el.textContent = msg;
  box.appendChild(el);
  setTimeout(() => { el.style.opacity = '0'; el.style.transition = 'opacity .4s'; }, kind === 'bad' ? 6500 : 3200);
  setTimeout(() => el.remove(), kind === 'bad' ? 7000 : 3700);
}

// ------------------------------------------------------------- sync hero

const STATE_BADGE = {
  synced: ['ok', 'Synced'], ibd: ['sync', 'Initial block download'],
  catching_up: ['sync', 'Catching up'], stalled: ['bad', 'Stalled'],
  reorg: ['warn', 'Reorganising'], unknown: ['muted', 'Unknown'],
};

/**
 * The sync viewer. One bar, two figures, never merged:
 *  - the fill is blocks held over announced headers (this node is headers-first,
 *    so it only reaches 100% when the last block has landed);
 *  - the blue tick is the node's own difficulty-weighted estimate.
 * ETA carries the rate it was computed from and whether that rate is falling,
 * because a decelerating sync's ETA is a number that is about to be wrong.
 */
/**
 * The sync viewer: one dense instrument row plus a hairline bar, for every state.
 *
 * It used to swap to a ~10-row hero whenever a sync was running, which pushed the
 * charts off screen at exactly the moment you want to see them, and spent ten
 * rows saying "100%" when nothing was running. Both cases now render the same row
 * of the node's own figures; `detail` expands the long-form explanation on demand.
 *
 * The node is named inside the row. "Synced" without saying which daemon is how a
 * monitor looks wrong while telling the truth about a different one.
 */
export function renderSyncHero(box, s) {
  if (!box) return;
  const sync = s?.sync ?? {};
  const [tone, label] = STATE_BADGE[sync.state] ?? STATE_BADGE.unknown;
  const moving = sync.state === 'ibd' || sync.state === 'catching_up';
  const pct = sync.pct;
  const width = pct == null ? 0 : Math.max(0.4, Math.min(100, pct));
  const vp = sync.verificationProgress;
  const done = sync.state === 'synced';
  const fillCls = sync.state === 'stalled' || sync.state === 'reorg' ? 'stall' : done ? 'done' : '';
  const others = (state.nodes ?? []).filter((n) => n.syncing && n.id !== (sync.node ?? state.node));
  const caveats = sync.caveats ?? [];

  const facts = (sync.strip ?? []).map((f) => `<span class="sf${f.tone ? ` ${F.esc(f.tone)}` : ''}"${f.title ? ` title="${F.esc(f.title)}"` : ''}><i>${F.esc(f.label)}</i><b>${F.esc(f.value)}</b></span>`).join('');
  // Two figures, never merged: the fill is blocks held over announced headers,
  // the marker is the node's own difficulty-weighted estimate.
  const pctTitle = `blocks held ÷ announced headers. The marker on the bar is the node's own estimate (${vp == null ? 'not reported' : vp.toFixed(3) + '%'}), kept separate because the two measure different things.`;

  box.className = 'sync';
  box.innerHTML = `
    <div class="strip">
      <span class="badge ${tone} ${moving ? 'pulse' : ''}"><span class="dot"></span>${F.esc(label)}</span>
      <span class="sf node" title="${F.esc(sync.endpoint ?? '')}"><b>${F.esc(sync.nodeLabel ?? s?.label ?? 'node')}</b></span>
      <span class="sf pct-big ${done ? 'ok' : 'accent'}" title="${F.esc(pctTitle)}"><b>${pct == null ? '–' : pct.toFixed(pct >= 99.995 ? 4 : 2)}%</b></span>
      ${facts}
      ${others.length ? others.map((n) => `<button class="sf jump" data-jump-node="${F.esc(n.id)}" title="Switch to this node"><i>also syncing</i><b>${F.esc(n.label)} ${n.pct == null ? '…' : n.pct.toFixed(0) + '%'}</b></button>`).join('') : ''}
      <span class="strip-tail">
        ${caveats.length ? `<span class="sf note-count ${caveats.some((c) => /LONGER|stall|backwards|hide the stall/.test(c)) ? 'bad' : 'warn'}" data-toggle-sync="1" title="${F.esc(caveats.join(' '))}"><i>${caveats.length} note${caveats.length > 1 ? 's' : ''}</i><b>show</b></span>` : ''}
        <button class="btn tiny-btn" data-toggle-hero="1" title="Show the full derivation, legend and notes">${state.heroForced ? 'compact' : 'detail'}</button>
      </span>
    </div>
    <div class="bar" role="progressbar" aria-valuenow="${pct ?? 0}" aria-valuemin="0" aria-valuemax="100" title="${F.esc(pctTitle)}">
      <div class="fill ${fillCls}" data-w="${width}"></div>
      ${vp != null && !done ? `<div class="vp-tick" data-left="${Math.min(100, vp)}"></div>` : ''}
    </div>
    ${state.heroForced ? expanded(s, sync, caveats) : ''}
    ${F.nodeWarnings(s?.warnings).length && !state.heroForced ? `<div class="caveat bad mt-6"><b>Node warnings:</b> ${F.esc(F.nodeWarnings(s.warnings).join('; '))}</div>` : ''}
  `;
  // The bar is drawn from data-w above; without this call the fill is 0 wide and
  // the strip reads as an empty bar on a node that is 96% synced.
  applyDataSizes(box);
}

/** The long-form view behind `detail`: derivation, legend, every caveat in full. */
function expanded(s, sync, caveats) {
  const ibd = s?.log?.ibd ?? {};
  const rows = [
    ['node', `${sync.nodeLabel ?? s?.label ?? '–'} @ ${sync.endpoint ?? '–'}`],
    ['chain / status', `${s?.chain ?? '–'} · ${sync.state ?? 'unknown'}`],
    ['height', sync.height == null ? '–' : F.num(sync.height)],
    ['announced headers', sync.headers == null ? 'not reported' : F.num(sync.headers)],
    ['behind', sync.behind == null ? '–' : F.num(sync.behind)],
    ['bar fill (blocks ÷ headers)', sync.pct == null ? 'not derivable' : `${sync.pct.toFixed(4)}%`],
    ['node estimate (verificationprogress)', sync.verificationProgress == null ? 'not reported' : `${sync.verificationProgress.toFixed(4)}%`],
    ['throughput', sync.blockRatePerSec == null ? 'measuring…' : `${sync.blockRatePerSec.toFixed(2)} blk/s (${(sync.blockRatePerSec * 60).toFixed(1)}/min)${sync.rateTrend && !['steady', 'unknown'].includes(sync.rateTrend) ? ` · ${sync.rateTrend}` : ''}`],
    ['rate windows', (sync.rateWindows ?? []).length ? sync.rateWindows.map((w) => `${w.blocksPerSec} blk/s over ${w.name}${w.spanSec ? ` (span ${w.spanSec}s)` : ''}`).join(' · ') : 'no window with enough history yet'],
    ['ETA', sync.eta ?? 'not available'],
    ['ETA basis', sync.etaBasis ?? '–'],
    ['ETA range', sync.etaWorst ? `${sync.etaBest} … ${sync.etaWorst} (node downloads in bursts)` : 'single window agrees'],
    ['tip age', sync.tipAgeSec == null ? '–' : F.ageSec(sync.tipAgeSec)],
    ['chain size', sync.sizeOnDisk == null ? '–' : F.bytes(sync.sizeOnDisk, 0)],
    ['utxos', sync.txouts == null ? '–' : F.num(sync.txouts)],
    ['peers', sync.peers == null ? '–' : F.num(sync.peers)],
    // ROWS ONLY WHERE THE FIGURE EXISTS (2026-09-14): these three are read from an experimental
    // node's log; Bitcoin Core prints none of them, and a row saying "not printed by this build"
    // was three lines of nothing on every Core install
    // THE FIELD NAMES THE MONITOR STORES (operator, 2026-09-19: "why are the stats at the bottom
    // blank?"). These two rows read `pct`, `total`, `etaText`, `blocksPerSec` and `eta` since the
    // first commit, and the monitor has always stored `storedPct`, `storedOf`, `nodeEtaMs`,
    // `blkPerSec` and `nodeEtaMs` (monitor.js, `dlc_progress` / `catchup`). Only `stored`
    // matched, so the rows read "– · 611521/? blocks" and "63.1% caught up" while the node's log
    // carried the target, the rates and both of the node's own ETAs.
    ...(ibd.nodeProgress == null ? [] : [['node\'s own progress ([dlc] ==)', (() => {
      const p = ibd.nodeProgress;
      const window = p.inFlight == null ? null
        : `${F.num(p.inFlight)} in flight${p.windowSize != null ? ` of ${F.num(p.windowSize)}` : ''}${p.oldestGapSec === 0 ? ', no gap' : p.oldestGapSec != null ? `, oldest gap ${F.ageSec(p.oldestGapSec)}` : ''}`;
      return [
        `${p.storedPct == null ? '–' : `${p.storedPct}%`} stored · ${p.stored == null ? '–' : F.num(p.stored)}/${p.storedOf == null ? '?' : F.num(p.storedOf)} blocks`,
        p.nodeEtaMs != null ? `their own eta ${F.eta(p.nodeEtaMs / 1000)}` : null,
        window,
        p.applied != null ? `applied ${F.num(p.applied)}${p.appliedLag != null ? ` (${F.num(p.appliedLag)} behind the stored tip)` : ''}` : null,
      ].filter(Boolean).join(' · ');
    })()]]),
    ...(ibd.nodeCatchup == null ? [] : [['applying thread ([utxo_live])', (() => {
      const c = ibd.nodeCatchup;
      return [
        `${c.pct == null ? '–' : `${c.pct}%`} caught up${c.height != null && c.of != null ? ` · ${F.num(c.height)}/${F.num(c.of)}` : ''}`,
        c.blkPerSec != null ? `${c.blkPerSec} blk/s${c.avgBlkPerSec != null ? ` (avg ${c.avgBlkPerSec})` : ''}` : null,
        c.nodeEtaMs != null ? `their own eta ${F.eta(c.nodeEtaMs / 1000)}` : null,
      ].filter(Boolean).join(' · ');
    })()]]),
    ...(ibd.applyRate == null ? [] : [['apply rate ([dl] updating utxo)',
      `${ibd.applyRate.perSec ?? '–'} tx/s over ${ibd.applyRate.windowSec ?? '?'}s`]]),
    // Deliberately separate rows: three different threads reporting three
    // different rates is information, and averaging them would be a fabrication
    // (rules 4 and 9). They stay out of the strip for the same reason -- the <=60px
    // budget has no room for a fourth figure, so they live here with their labels.
    ['reorg events seen', String(s?.blocks?.reorgs ?? 0)],
  ];
  return `<div class="expanded">
    <dl class="kv">${rows.map(([k, v]) => `<dt>${F.esc(k)}</dt><dd>${F.esc(v)}</dd>`).join('')}</dl>
    ${(sync.reason && sync.state === 'unknown') ? `<div class="caveat bad mt-8"><b>Why this is unknown:</b> ${F.esc(sync.reason)}</div>` : ''}
    ${caveats.map((c) => `<div class="caveat${/LONGER|stall|cut off|backwards|hide the stall/.test(c) ? ' bad' : ''} mt-5">${F.esc(c)}</div>`).join('')}
    ${F.nodeWarnings(s?.warnings).length ? `<div class="caveat bad mt-5"><b>Node warnings:</b> ${F.esc(F.nodeWarnings(s.warnings).join('; '))}</div>` : ''}
  </div>`;
}

// --------------------------------------------------------------- overview

// The last /api/markets reply, for the Overview price strip. Module scope rather than `state`
// because it is not node state and must not ride the SSE snapshot.
let overviewMarkets = null;

function renderOverview(s) {
  if (!s) return;
  document.querySelectorAll('[data-sync-hero]').forEach((box) => renderSyncHero(box, s));
  renderMiningOverview(s, state, helpers);

  // THE PRICE STRIP, between the sync hero and Block flow (operator, 2026-09-13: "We really need
  // to squeeze this line into the top of the Overview, between Sync status and Block Flow").
  //
  // Visibility only. NOTHING IS FETCHED HERE: render() runs on every SSE frame, about once a
  // second, and a fetch on that path would poll five exchanges at 1 Hz. The data arrives on its
  // own timer (see marketsStripTimer in boot), which is also where the setting gates the network.
  const stripOn = !!loadSettings().markets?.overviewSummary;
  const strip = document.getElementById('ovMkSummary');
  if (strip) {
    // and nothing to show while the feed is off (the default): the strip stays hidden
    const have = overviewMarkets && overviewMarkets.enabled !== false;
    strip.hidden = !stripOn || !have;
    if (stripOn && have) strip.innerHTML = marketsSummaryHtml(overviewMarkets, F);
  }

  // THE WEATHER RIBBON, above or below that strip (weather.js). Like the strip, nothing is fetched per frame: the
  // module asks the server at most every five minutes, and only while weather is on and a place is chosen.
  renderWeather('overview', helpers);

  const mp = s.mempool ?? {};
  setText('ovMpCount', mp.count == null ? '–' : F.num(mp.count));
  setText('ovMpBytes', mp.bytes != null
    ? `${F.bytes(mp.bytes)} · ${F.bytes(mp.usage)} of ${F.bytes(mp.maxUsage)}`
    : 'no byte figure reported');

  // "How much work is queued, in blocks?" -- the question the mempool number is
  // actually asked for. The divisor is the size of blocks that were really mined in the
  // window, not 1 MB or 4 MWU assumed; when attribution has not run, the card says so
  // instead of dividing by a constant nobody chose.
  const minedRows = (s.attribution?.recent ?? []).filter((r) => r.size != null);
  const avgBlock = minedRows.length ? Math.round(minedRows.reduce((n, r) => n + r.size, 0) / minedRows.length) : null;
  // No second count. `ovMpCount2` printed the same mp.count as `ovMpCount` one card away
  // under the label "waiting", so one measurement read as two. The queue-in-blocks line
  // is the figure that was actually missing, and it stays.
  setText('ovMpVsBlock', mp.bytes != null && avgBlock
    ? `≈ ${(mp.bytes / avgBlock).toFixed(1)} blocks at the ${F.bytes(avgBlock, 0)} average of the last ${minedRows.length} mined`
    : (mp.bytes == null ? 'no byte figure reported' : 'no mined block sizes in the window yet'));
  const avgWeight = minedRows.length ? Math.round(s.attribution.recent.reduce((n, r) => n + (r.weight ?? 0), 0) / minedRows.length) : null;
  setText('ovMpVsBlockKv', `<dl class="kv">
    <dt>queued</dt><dd>${mp.bytes != null ? F.bytes(mp.bytes) : '–'}</dd>
    <dt>avg block mined</dt><dd>${avgBlock != null ? `${F.bytes(avgBlock, 0)} · ${avgWeight != null ? F.num(avgWeight) : '–'} WU` : '<span class="warn">no attributed blocks in the window</span>'}</dd>
    <dt>inbound tx rate</dt><dd>${s.mempool?.ingestRate != null ? `${F.short(s.mempool.ingestRate)} tx/s` : '–'}</dd>
  </dl>`);

  // Throughput and peer counts live on the Network and Peers pages now, and so do the
  // writers. A card whose element is on another page and whose setText runs in
  // renderOverview only ever updates while you are looking at a different screen --
  // which is how the peer counts sat frozen at their boot values for a whole day.

  // fees
  const fees = s.fees ?? {};
  const feeRows = [[1, 'f1'], [2, 'f2'], [6, 'f6'], [24, 'f24'], [144, 'f144']]
    .map(([t, k]) => `<dt>in ${t} block${t > 1 ? 's' : ''}</dt><dd class="${fees[k] == null ? 'faint' : ''}">${fees[k] == null ? 'unset' : `${F.satPerVb(fees[k])} <span class="faint">sat/vB</span>`}</dd>`).join('');
  // Rewritten wholesale rather than patched field-by-field: the row count is fixed by
  // the estimator's targets, and this runs once a second.
  //
  // The card is addressed by id, not by walking up from its child. `closest()` is
  // answered `null` by the DOM stub, so that traversal made this card invisible to every
  // test -- it could and did render nothing in the browser while the suite stayed green,
  // because the tested path and the shipped path were not the same code.
  const feeCard = document.getElementById('ovFeesCard');
  if (feeCard) feeCard.innerHTML = `<h3>Fees <span class="sp"></span><span class="src">estimatesmartfee</span></h3>
    <div class="kv" id="ovFees">${feeRows}<dt>pool min</dt><dd>${mp.minFee != null ? `${F.satPerVb(mp.minFee)} <span class="faint">sat/vB</span>` : '–'}</dd></div>
    <canvas class="chart xs" id="ovFeeChart"></canvas>`;

  // overview mini charts
  const ser = state.series?.mempool ?? {};
  miniLine('ovMpChart', ser.hour, COL.accent);

  const feeS = state.series?.fees ?? {};
  paint(canvas('ovFeeChart'), {
    when: (feeS.f6 ?? []).length > 1 || (feeS.f2 ?? []).length > 1,
    draw: (c) => lineChart(c, [
      { label: 'next block', color: COL.accent, points: feeS.f1 ?? [] },
      { label: '6 blocks', color: COL.info, points: feeS.f6 ?? [] },
      { label: '144 blocks', color: COL.purple, points: feeS.f144 ?? [] },
    ], { fmtY: (v) => F.satPerVbAxis(v), fmtTip: (v) => F.satPerVb(v) + ' sat/vB', legend: true }),
    placeholder: 'the fee estimator has no data yet',
  });


  // blocks table
  const tb = document.querySelector('#ovBlocks tbody');
  if (tb) {
    const rows = (s.blocks?.recent ?? []).slice(0, 14);
    tb.innerHTML = rows.map((b) => `<tr>
      <td><a class="xlink" href="#explorer/block/${b.height}">${F.num(b.height)}</a></td>
      <td class="faint">${F.ageSec(Math.round((Date.now() - b.t) / 1000))}</td>
      <td class="${gapClass(b.gapSec)}">${b.gapSec == null ? '–' : F.ageSec(b.gapSec)}</td>
      <td class="r">${F.num(b.txs)}</td>
      <td class="r">${b.size == null ? '–' : F.bytes(b.size, 0)}</td>
      <td class="r">${b.weight == null ? '–' : F.bytes(Math.round(b.weight / 4), 0)}</td>
      <td class="r">${b.totalfee == null ? '–' : F.btc(b.totalfee)}</td>
      <td class="r">${b.p?.[1] == null ? '–' : F.feeRate(b.p[1]) + ' s/vB'}</td>
      <td class="w faint tiny">${b.viaPeer ? F.esc(b.viaPeer) : '<span class="faint">–</span>'}</td>
    </tr>`).join('') || `<tr><td colspan="9" class="faint">no block statistics loaded yet</td></tr>`;
  }

  const cav = document.getElementById('ovCaveats');
  if (cav) {
    const q = (s.health?.quality ?? []);
    cav.innerHTML = `<h3>What this panel cannot tell you <span class="sp"></span><span class="src">stated, not hidden</span></h3>`
      + (q.length ? q.map((x) => `<div class="caveat${x.severity === 'warn' ? ' bad' : ''}"><b>${F.esc(x.key)}</b> — ${F.esc(x.text)}</div>`).join('')
        : '<div class="note ok tiny">No known gaps: every panel is backed by a live figure from the node.</div>');
  }

  renderFeed('ovFeed', state.events.slice(0, 40));
}

function gapClass(g) {
  if (g == null) return 'faint';
  if (g > 3600) return 'bad';
  if (g > 1200) return 'warn';
  return '';
}

function miniLine(id, points, color, placeholder = 'no samples yet') {
  paint(canvas(id), {
    when: Array.isArray(points) && points.length > 1,
    draw: (c) => sparkline(c, points, { color }),
    placeholder,
  });
}

export function renderFeed(id, rows) {   // exported so the harness can exercise the
                                                       // real row builder, not a stub
  const el = document.getElementById(id);
  if (!el) return;
  const want = rows.filter((r) => !(r.kind === 'raw' && r.severity === 'info'));
  el.innerHTML = want.map((r) => `<div class="row ${r.severity ?? 'info'}">
      <span class="ts">${F.clock(r.ts)}</span>
      <span class="tag" title="${F.esc(r.tagBase ?? r.kind ?? '')}">${F.esc(r.tagBase ?? r.kind ?? '')}</span>
      <span class="txt">${F.esc(trimLine(r))}</span>
    </div>`).join('') || '<div class="row info"><span class="ts"></span><span class="tag"></span><span class="txt faint">no events yet</span></div>';
}

function trimLine(r) {
  const t = r.text ?? '';
  return t.length > 220 ? t.slice(0, 220) + '…' : t;
}

function canvas(id) { return document.getElementById(id); }
export function setText(id, v) {
  const el = document.getElementById(id);
  if (el && !el.classList.contains('no-auto')) el.innerHTML = v;
}

// -------------------------------------------------------------- dispatch

// THE HEADER UPTIME HOLDS ITS FIGURE (operator, 2026-09-13: "Uptime keeps blanking out and does
// not stay drawn. It should stay there until updated").
//
// It was not a dropped stream. `app` IS NOT IN AN SSE FRAME AT ALL: wireMonitor pushes
// `m.snapshot({})`, the bare node snapshot, about once a second, while the `app` block -- version,
// build, uptime, self telemetry -- is added by fullState, which only runs on the HTTP pull every
// 20 s. So the uptime was written once per pull and blanked by the very next stream frame a second
// later. What looked like a flickering value was a figure that is simply absent from 95% of the
// frames that render the header.
//
// Two ways to fix that, and the obvious one is wrong: putting the `app` block on every frame means
// calling app.selfTelemetry() once a second, and that is not a pure read -- it PUSHES A ROW into
// app.selfRing, a 5,000-row history sampled every 10 s. Filling it at frame rate would destroy the
// server's own telemetry history to keep a header field warm.
//
// So the value is held here instead: it changes when a new reading arrives and never otherwise, and
// `–` survives only until the first one. Monitor uptime is a property of THIS MONITOR, not of the
// node being watched, so holding it across a node switch stays correct -- which is exactly why the
// rpc latency beside it is left alone. That one is per node, and holding it would show one node's
// round trip under another node's name. It also never blanks, because health.rpc is in every frame.
let lastUptime = null;

export function render() {
  const s = state.snap;
  document.getElementById('rpcLat').textContent = s?.health?.rpc?.lastLatencyMs != null ? `${s.health.rpc.lastLatencyMs}ms` : '–';
  document.getElementById('rpcLat').className = s?.health?.rpc?.avgLatencyMs > 5000 ? 'bad' : '';
  // `s?.app ?` was also wrong on its own terms: an app block with a null uptimeSec multiplied to 0
  // and rendered "0m" -- a made-up figure rather than a missing one. The reading is the number.
  if (s?.app?.uptimeSec != null) lastUptime = F.uptime(s.app.uptimeSec * 1000);
  document.getElementById('appUp').textContent = lastUptime ?? '–';
  // the menu bar's badge: the rpc round trip and the uptime live in its tooltip (and on Node & RPC) since 2026-10-13
  const sseDot = document.getElementById('sseState');
  if (sseDot) sseDot.title = `the live stream: ${sseDot.textContent}`;
  const badge = document.getElementById('nodePick');
  if (badge) badge.title = `${badge.dataset.node ?? 'the node'} — rpc ${document.getElementById('rpcLat').textContent} · monitor up ${lastUptime ?? '–'} — click for Chain & Sync${badge.dataset.many ? ', where you can switch' : ''}`;
  document.getElementById('offline').classList.toggle('hidden', !!s?.online);
  if (s && !s.online) {
    document.getElementById('offline').innerHTML = `<b>${F.esc(s.label)} is not answering RPC.</b> `
      + F.esc(s.health?.rpc?.lastError?.message ?? 'no error detail yet')
      + ' — everything below is the last state we saw.';
  } else if (!s) {
    // No snapshot has ever arrived for the node this page is watching. Before this
    // branch the banner was *shown* (the toggle above opens it whenever online is not
    // truthy) but its text was only written when a snapshot existed -- so a tab left
    // pointing at a node that had been removed from the config displayed a strip of
    // dashes, an open red bar with nothing in it, and no explanation. A blank page
    // that does not say why is the failure this project exists to avoid.
    document.getElementById('offline').innerHTML = `<b>No data from ${F.esc(state.node ?? 'this node')}.</b> `
      + 'Nothing has arrived from it since this page opened, so every figure below is – rather than 0. '
      + 'Either the node is not answering, or it is no longer configured in this monitor.';
  }

  // the Weather tab is in the bar only while weather is on and the tab is wanted (settings.js weather.tab)
  const navWx = document.getElementById('navWeather');
  if (navWx) navWx.hidden = !weatherTabShown(loadSettings().weather);

  if (!state.pickerBusy) {
    state.pickerBusy = true;
    // Throttled: this fires on every frame, and the picker only needs to move
    // when a percentage or a state actually changed.
    setTimeout(() => { state.pickerBusy = false; state.refreshPicker?.(); }, 20000);
  }
  switch (state.page) {
    case 'overview': renderOverview(s); break;
    case 'space': renderBlockSpace(s, state, helpers); break;
    case 'chain': blockSamplesDetail(); renderChain(s, state, helpers); break;
    case 'mining': renderMining(s, state, helpers); break;
    case 'mempool': renderMempool(s, state, helpers); break;
    case 'peers': {
      // The peer table, every 15 s while this page is open (the server reads
      // getpeerinfo on its 15 s tier). The rows live on `state`, not on the
      // snapshot: the stream replaces the snapshot every second, and keying the
      // fetch on "this snapshot has no rows" re-fetched /api/peers on every frame.
      if (!peersFetching && Date.now() - peersFetchedAt >= 15_000) { peersFetching = true; peersDetail(true).then(() => { peersFetching = false; render(); }); }
      renderPeers(s, state, helpers);
      break;
    }
    case 'network': renderNetwork(s, state, helpers); break;
    case 'logs': renderLogs(state, helpers); break;
    case 'node': renderNode(s, state, helpers); break;
    case 'admin': renderAdmin(s, state, helpers); break;
    case 'explorer': renderExplorer(s, state, helpers); break;
    case 'markets': renderMarkets(s, state, helpers); break;
    case 'kiosk': renderKiosk(s, state, helpers); break;
    case 'weather': renderWeatherPage(helpers); break;
    case 'tetrust': case 'blockout': case 'blockanoid': case 'scorched': case 'wolf3d': case 'doom': case 'quake':
      renderGame(state.page, s);
      break;
    case 'about': renderAbout(s, state, helpers); break;
  }
}

const helpers = { api, toast, setText, canvas, renderFeed, applyDataSizes, state, fmt: F, nextBlock: nextBlockDetail, mempoolDetail: mempoolDetail,
  // paint/resetCanvas are exposed so panels never call charts.empty() directly:
  // a missing sample must mark a chart stale, never erase it.
  charts: { lineChart, histogram, scatter, meter, stackedBars, paint, resetCanvas, COL },
  render, refreshMempoolDetail, renderSyncHero, peersDetail,
  // may this browser start a street-map fetch? the settings-write right: open mode, or an admin (api.js configWriteAllowed)
  canBuild: () => !state.accounts || state.role === 'admin' };

// getpeerinfo's raw rows are deliberately not in the 1s snapshot (they are either
// empty on this build or large on others); the peers page pulls them itself.
let peersFetchedAt = 0;
async function peersDetail(force = false) {
  if (state.page !== 'peers') return;
  if (!force && Date.now() - peersFetchedAt < 15_000) return state.peerRows;
  peersFetchedAt = Date.now();
  const id = state.node;
  try {
    const d = await api(`/api/peers?node=${encodeURIComponent(id ?? '')}`);
    if (id !== state.node) return null;       // answered for the node we just left
    state.peerRows = d.rpcPeers ?? [];
    return state.peerRows;
  } catch { return null; }
}

let peersFetching = false;

// A SYNCING NODE'S BLOCK CHARTS draw the blocks the monitor has sampled across the sync so far
// (/api/blocks/sampled, monitor.js blockSamples), not the 40 newest: during initial sync those are
// clusters with days of block time between them. Fetched only on the Chain page, only for a node
// in initial sync, every 30 s; the answer names its node and is dropped on a switch.
let samplesFetchedAt = 0, samplesFetching = false;
async function blockSamplesDetail(force = false) {
  if (state.page !== 'chain' || state.snap?.ibd !== true) return state.blockSamples;
  if (samplesFetching || (!force && Date.now() - samplesFetchedAt < 30_000)) return state.blockSamples;
  samplesFetching = true; samplesFetchedAt = Date.now();
  const id = state.node;
  try {
    const d = await api(`/api/blocks/sampled?node=${encodeURIComponent(id ?? '')}&points=300`);
    if (id !== state.node) return state.blockSamples;
    state.blockSamples = d;
    render();
    return d;
  } catch { return state.blockSamples; } finally { samplesFetching = false; }
}

// The block being built right now. Fetched only while the Mining page is on screen, and
// only once every 20 s -- which is now OUR cost, not the node's: since 2026-09-13 the server
// assembles the template from the mempool it already reads (collect/gbt.js) rather than
// spending 1.3-1.5 s of the node's single RPC thread on getblocktemplate. The cadence stays
// because re-assembling an unchanged pool would produce an identical block for ~50 ms of CPU.
// The full pool distribution is 40-50 KB and belongs in neither the snapshot nor the
// 1 s stream (rule 5), so the Mining page asks for it on its own cadence and the cell
// list is drawn from wherever the newest answer came from.
let mempoolFetchedAt = 0;
// 2026-09-10: 20 s, not 60, and on BOTH pages that draw the pool viewer.
//
// Cost, measured on production rather than assumed: getrawmempool verbose
// answers in 0.08 s for a 2.2 MB payload over 12,555 transactions, against a
// node with 4 RPC threads. Three calls a minute is ~0.24 s of node RPC time
// per minute -- a 0.4% duty cycle -- and ~6.6 MB/min of JSON over loopback.
// The old 60 s gate was not paying for itself: it made the viewer's 5.4 s
// transition run once a minute, which is what "takes too long to update
// between animations" was.
//
// The page test used to be `!== 'mining'`, which meant the Overview copy of
// the viewer could never have data at all.
// 2026-09-11: 20 s -> 60 s. The viewer's transition is now 40 s end to end
// (operator: "increase the animation time to at least 40 seconds if it's
// refreshed every 60 seconds"), so a 20 s poll would hand it a new layout
// halfway through every flight; the renderer also parks a mid-flight layout
// until the running one lands. A third of the RPC cost, too.
// 2026-09-11 (again): 60 s -> 30 s ("Faster refresh"), with the server reading the
// pool every 20 s on its own tier and the transition cut to 20 s end to end, so
// the board spends as long at rest as moving.
const MEMPOOL_DETAIL_MS = 30_000;
// THE POOL, PUSHED (2026-09-30; server/collect/poolmirror.js). The server keeps the pool current from the
// node's own notifications and rebuilds the pool pictures every few seconds (poll.poolPushMs, 5 s); the
// snapshot frame it sends every second already carries the viewer's cells (mempool.dist), so a board takes
// a newer dist from the frame as soon as it arrives. On every renderer since the boards keep their layout
// (blockpack.js packExactStable / packStable): an update is a few arrivals and departures -- the Simple
// renderer's one-second slide, the 3D renderers' three-second trickle (blockscene3d.js TRICKLE). The
// Detailed board's list (every transaction in the next block's worth) is not in the frame: it is fetched
// when the frame says the pool changed, at most once per push.
function poolPushed(s) { return !!(s?.mempool?.push?.mode && s.mempool.dist?.at); }
let denseAsking = false;
// REFRESH EVERY (settings.js space.refreshEvery, 5-120 s; operator, 2026-09-30): the server pushes every 5 s, the
// board takes a new pool at most this often. The refresh button takes one at once (mempoolDetail(true)).
function refreshEveryMs(s) {
  let every = 5;
  try { every = Number(loadSettings().space.refreshEvery) || 5; } catch { /* the default */ }
  return Math.max(every * 1000, Number(s?.mempool?.push?.everyMs) || 0);
}
function adoptPushedPool(s) {
  if (!poolPushed(s) || !POOL_VIEWER_PAGES.has(state.page) || document.hidden) return;
  if (Date.now() - (state.poolAdoptedAt ?? 0) < refreshEveryMs(s) - 250) return;
  const d = s.mempool.dist;
  if (state.viewerMode === '2') {
    if (denseAsking || (state.denseAskedFor ?? 0) >= d.at) return;
    denseAsking = true;
    state.denseAskedFor = d.at;
    state.poolAdoptedAt = Date.now();
    const id = state.node;
    api(`/api/mempool/dense?node=${encodeURIComponent(id ?? '')}`)
      .then((x) => { if (x?.v && id === state.node) { state.denseBlock = { ...x, fetchedAt: Date.now() }; state.poolFetchedAt = Date.now(); render(); } })
      .catch(() => { /* the last picture stays up */ })
      .finally(() => { denseAsking = false; });
    return;
  }
  if (state.mempoolDist?.at && d.at <= state.mempoolDist.at) return;
  // the frame leaves the scatter out (rule 5): keep the one the last /api/mempool read brought
  state.mempoolDist = { ...d, scatter: state.mempoolDist?.scatter, count: s.mempool.count ?? d.count, fetchedAt: Date.now(), stale: false };
  state.poolFetchedAt = Date.now();
  state.poolAdoptedAt = Date.now();
}
const POOL_VIEWER_PAGES = new Set(['mining', 'overview', 'space', 'kiosk']);
async function mempoolDetail(force = false) {
  if (!POOL_VIEWER_PAGES.has(state.page) || document.hidden) return state.mempoolDist;
  if (!force && Date.now() - mempoolFetchedAt < MEMPOOL_DETAIL_MS) return state.mempoolDist;
  mempoolFetchedAt = Date.now();
  state.poolFetchedAt = mempoolFetchedAt;   // the panels count down from here
  const id = state.node;
  try {
    // (with the pool pushed, the board's pictures come by adoptPushedPool at the operator's interval; this poll only
    // keeps the scatter the frame leaves out -- unless the refresh button forced it)
    const pushed = !force && poolPushed(state.snap);
    if (state.viewerMode === '2' && !pushed) {
      api(`/api/mempool/dense?node=${encodeURIComponent(id ?? '')}`)
        .then((x) => { if (x?.v && id === state.node) { state.denseBlock = { ...x, fetchedAt: Date.now() }; render(); } })
        .catch(() => { /* the mode 1 picture stays up */ });
    }
    const d = await api(`/api/mempool?node=${encodeURIComponent(id ?? '')}`);
    if (id !== state.node) return state.mempoolDist;   // answered for the node we just left
    if (d?.dist && pushed && state.mempoolDist) {
      state.mempoolDist = { ...state.mempoolDist, scatter: d.dist.scatter };
    } else if (d?.dist) {
      state.mempoolDist = { ...d.dist, count: d.info?.count ?? d.dist.count, fetchedAt: Date.now(), stale: false };
      render();
    }
    return state.mempoolDist;
  } catch {
    if (state.mempoolDist) state.mempoolDist.stale = true;   // keep the picture, mark it
    return state.mempoolDist ?? null;
  }
}

let templateFetchedAt = 0;
const TEMPLATE_PAGES = new Set(['mining', 'overview', 'space', 'kiosk']);
async function nextBlockDetail(force = false) {
  // The block being built is asked for on both pages that draw it -- the Overview and
  // Mining -- and nowhere else, and never while the tab is hidden or updates are paused.
  // This used to cost the node 1.3-1.5 s of its single RPC thread per answer, and the
  // cadence was that price. The template is assembled from the mempool now and costs the
  // node nothing, but the cadence stands on its own: the pool tier only refreshes every
  // 20 s, so asking faster would re-assemble an identical block. 20 s on the page whose
  // whole subject is the template, 60 s on the landing page that shows a card of it; the
  // Block space page carries it in its own panel and pays the Mining rate.
  if (!TEMPLATE_PAGES.has(state.page)) return state.snap?.attribution?.nextBlock;
  if (document.hidden || state.paused) return state.snap?.attribution?.nextBlock ?? null;
  const freshMs = state.page === 'overview' ? 60_000 : 20_000;
  if (!force && Date.now() - templateFetchedAt < freshMs) return state.snap?.attribution?.nextBlock;
  templateFetchedAt = Date.now();
  const id = state.node;
  try {
    const d = await api(`/api/nextblock?node=${encodeURIComponent(id ?? '')}`);
    if (id !== state.node) return state.snap?.attribution?.nextBlock ?? null;   // for the node we just left
    if (state.snap?.attribution && d && !d.unavailable) { state.snap.attribution.nextBlock = d; render(); }
    return d;
  } catch { return state.snap?.attribution?.nextBlock ?? null; }
}

// The mempool scatter is deliberately kept out of the 1s snapshot; the mempool
// page pulls it on its own cadence instead.
let mpDetailTimer = null;
async function refreshMempoolDetail(force = false) {
  if (state.page !== 'mempool') return;
  // ...but never makes the viewer wait past its minute: the countdown in its
  // panel promises that moment, so the fetch goes as soon as it is due
  if (!force && mpDetailTimer && Date.now() - mpDetailTimer < 9000 && Date.now() < mempoolFetchedAt + MEMPOOL_DETAIL_MS) return;
  mpDetailTimer = Date.now();
  const id = state.node;
  try {
    const d = await api(`/api/mempool?node=${encodeURIComponent(id ?? '')}`);
    if (id !== state.node) return;             // answered for the node we just left
    state.mempoolDetail = d;
    // the page's own fetch also feeds its Block space viewer, so the Mempool
    // page does not poll /api/mempool twice -- but only once a minute, the
    // same beat as every other page's viewer and the one its countdown shows
    // (a new layout every 9 s landed in the middle of every 40 s flight)
    if (d?.dist && (!state.mempoolDist || Date.now() - mempoolFetchedAt >= MEMPOOL_DETAIL_MS)) {
      mempoolFetchedAt = Date.now();
      state.poolFetchedAt = mempoolFetchedAt;
      state.mempoolDist = { ...d.dist, count: d.info?.count ?? d.dist.count, fetchedAt: Date.now(), stale: false };
    }
    if (state.page === 'mempool') renderMempool(state.snap, state, helpers, d);
  } catch { /* the next tick will try again */ }
}

// ----------------------------------------------------------------- boot

function connect() {
  const es = new EventSource(`/api/stream${state.node ? `?node=${encodeURIComponent(state.node)}` : ''}`);
  const badge = document.getElementById('sseState');
  es.onopen = () => { badge.textContent = 'live'; badge.className = 'ok'; };
  es.onerror = () => {
    if (es !== state.es) return;   // a stream already replaced; its late errors are not news
    badge.textContent = 'reconnecting';
    badge.className = 'warn';
    // EventSource reconnects by itself -- but it reconnects to the SAME url. If the
    // node this tab chose has left the configuration, that is a 404 retried forever:
    // a page that never updates and never says why. Two consecutive failures with no
    // frame in between is the signal to re-resolve the node list rather than keep
    // knocking on a door that is gone.
    state.streamFails = (state.streamFails ?? 0) + 1;
    const quietFor = Date.now() - (state.lastFrameAt ?? 0);
    if (state.streamFails >= 2 && quietFor > 20_000) attemptStreamRecovery('the live link kept failing');
    // A CLOSED EventSource is one the browser has given up on: it retries a dropped
    // connection by itself, but after an answer it cannot use (anything but a 200
    // event-stream -- a restart's half-open moment, a 429, a proxy's error page) it
    // stops for good. 2026-11-14: a Mac's tab lost its stream in a 04:55 restart and
    // showed "Nothing has arrived for 2619s" with the server up the whole time. So the
    // page reopens it itself, backing off to 30 s.
    if (es.readyState === 2) reopenStream(Math.min(30_000, 2_000 * state.streamFails));
  };
  const noteFrame = () => { state.lastFrameAt = Date.now(); state.streamFails = 0; };
  es.addEventListener('snapshot', (ev) => {
    noteFrame();
    if (state.paused) return;
    const s = JSON.parse(ev.data);
    if (s.id && state.node && s.id !== state.node) return;
    const rec = nodeRec(s.id ?? state.node);
    rec.snap = s;
    rec.snapAt = Date.now();
    state.snap = s;
    adoptPushedPool(s);
    render();
  });
  es.addEventListener('series', (ev) => {
    if (state.paused) return;
    const p = JSON.parse(ev.data);
    const rec = nodeRec(state.node);
    // Merge, do not replace: a partial push must not drop the series that were
    // not in it, or the panel they feed would lose its chart.
    rec.series = { ...(rec.series ?? {}), ...(p.series ?? p) };
    rec.seriesAt = Date.now();
    state.series = rec.series;
    render();
  });
  es.addEventListener('events', (ev) => {
    noteFrame();
    const rows = JSON.parse(ev.data);
    if (state.pausedHard) return;
    for (const r of rows) {
      state.events.unshift(r);
      // the address index build is the one thing worth interrupting a page for: it takes half an hour
      if (r.kind === 'index') toast(r.text, r.severity === 'warn' ? 'bad' : 'ok');
    }
    // Bounded: an unbounded feed is a slow memory leak with a visible UI.
    if (state.events.length > 1500) state.events.length = 1500;
    if (state.page === 'logs' || state.page === 'overview' || state.page === 'peers') render();
  });
  state.es = es;
}

/**
 * The live link has been useless for a while: work out why, and say it.
 *
 * Two outcomes, and both have to be visible. Either the node this tab chose no longer
 * exists -- then re-resolve the list and switch, which is what recoverMissingNode does
 * -- or the node is still here and the stream is simply down, which is a *staleness*
 * claim and must be shown as one. The failure being designed against is the silent
 * kind: a page of frozen numbers, a badge stuck on "reconnecting", nothing in any log.
 */
let reopenTimer = null;
function reopenStream(delayMs) {
  if (reopenTimer) return;
  reopenTimer = setTimeout(() => {
    reopenTimer = null;
    state.es?.close();
    connect();
  }, delayMs);
}

let recovering = false;
async function attemptStreamRecovery(why) {
  if (recovering) return;
  recovering = true;
  try {
    const nodes = await api('/api/nodes').catch(() => null);
    const known = (nodes?.nodes ?? []).map((n) => n.id);
    if (nodes && state.node && !known.includes(state.node)) {
      await recoverMissingNode();
      return;
    }
    // Node still real: make the silence loud rather than pretty.
    const banner = document.getElementById('offline');
    const since = state.lastFrameAt ? Math.round((Date.now() - state.lastFrameAt) / 1000) : null;
    banner.innerHTML = `<b>${why}.</b> Nothing has arrived for ${since == null ? 'as long as this page has been open' : `${since}s`} `
      + '— the figures below are the last ones received, not current. Check the server log for `sse #` lines if this persists.';
    banner.classList.remove('hidden');
    // ...and do something about it. Saying so alone left a page frozen for 43 minutes.
    // A stream can be OPEN and still silent (a socket that died while a laptop slept), so
    // this does not ask the readyState: silence past the threshold is reason enough. The
    // watchdog's 15 s tick paces the retries; the banner clears with the first snapshot.
    reopenStream(0);
  } finally {
    recovering = false;
  }
}

/**
 * Change which node is being watched.
 *
 * The cache means returning to a node you have already looked at is instant and
 * its charts come back immediately. The canvas wipe is not optional: the pixels
 * on screen were measured on the other daemon, and a chart is not labelled with
 * its node the way the header is, so a stale one would silently misattribute
 * data. Anything we do not have for the new node shows a placeholder and fills
 * in from the background pull.
 */
// THE NODE YOU PICKED IS THE NODE YOU GET BACK (operator, 2026-09-13: "The selected option should
// stay sticky as the default"). Remembered per browser, like the viewer mode, and written ONLY
// here: switchNode is the single audited path a deliberate choice goes through (web-contract.test
// requires the switch be delegated to it), so a storage write anywhere else would be a second
// owner of the same fact.
//
// Wrapped, because storage does not merely return null when it is unavailable -- a private window
// THROWS on access, and an exception here would take the node switch down with it.
const NODE_KEY = 'blockyard.node';
const rememberNode = (id) => { try { globalThis.localStorage?.setItem(NODE_KEY, id); } catch { /* storage refused */ } };
export const rememberedNode = () => { try { return globalThis.localStorage?.getItem(NODE_KEY) || null; } catch { return null; } };

async function switchNode(id) {
  if (!id || id === state.node) return;
  state.node = id;
  rememberNode(id);
  const rec = nodeRec(id);
  resetAllCharts();
  state.snap = rec.snap ?? null;
  state.series = rec.series ?? null;
  state.events = [];
  // THE PAGE'S OWN DETAIL BELONGS TO THE NODE IT WAS FETCHED FOR. Peers, the pool
  // distribution and the dense block are not in the per-node cache; kept across a switch,
  // the new node's pages showed the old node's peers and pool until each one's own timer
  // (15-30 s) came round. They are dropped here and fetched for the new node below.
  state.peerRows = null; state.mempoolDist = null; state.denseBlock = null; state.mempoolDetail = null; state.blockSamples = null;
  state.es?.close();
  connect();
  render();
  // A STAT REFRESH, IMMEDIATELY (operator, 2026-09-18: "when we select another node from the
  // dropdown, we should force a stat refresh immediately after"). It used to happen only for
  // a node this tab had never shown (`if (!rec.snap)`), so switching BACK showed the cached
  // snapshot from whenever it was last seen until the stream or the 20 s pull caught up. The
  // cached one is still drawn first -- never a blank page -- and the fresh one replaces it.
  // The page's own detail is forced too; each loader returns at once if its page is not open.
  peersDetail(true); mempoolDetail(true); nextBlockDetail(true); refreshMempoolDetail(true);
  samplesFetchedAt = 0;   // the Chain page's sampled blocks: due at once for the new node
  await backgroundRefresh();
}

/**
 * The background collector.
 *
 * Charts are filled by SSE, but a reconnect, a proxy hiccup or a slow server
 * push must never show up as an empty panel -- so this pulls the full read model
 * (including every chart series) on its own timer, when the page is visible, and
 * merges it into the cache. The foreground renders whatever is known right now
 * and flags it as stale if it is old; it never waits and never clears itself.
 */
// ONE PULL PER NODE, NOT ONE PER TAB. A single `pulling` flag let a pull still in flight for
// the node just left swallow the new node's refresh (it returned at once), and then that
// old pull landed and was filed under whichever node was selected by then -- the new node
// briefly wore the old one's figures. Each pull now belongs to the node it asked about: it
// always updates that node's cache, and reaches the screen only if that node is still shown.
const pulling = new Set();
async function backgroundRefresh() {
  const id = state.node;
  if (!id || pulling.has(id)) return;
  pulling.add(id);
  try {
    const sn = await api(`/api/state?node=${encodeURIComponent(id)}`);
    const rec = nodeRec(id);
    rec.snap = sn;
    rec.snapAt = Date.now();
    // Merge rather than replace so a frame missing one series cannot erase a chart.
    rec.series = { ...(rec.series ?? {}), ...(sn.series ?? {}) };
    rec.seriesAt = Date.now();
    if (id !== state.node) return;          // kept for when it is shown again; not drawn now
    // A successful pull is liveness too, by any definition -- the watchdog below asks
    // "has anything arrived lately", and an HTTP refresh is exactly that.
    state.lastFrameAt = Date.now();
    state.streamFails = 0;
    state.snap = sn;
    state.series = rec.series;
    render();
  } catch (err) {
    // A node that is no longer configured is not a flaky link: retrying the same
    // request never recovers, and the page would sit showing dashes forever while the
    // header looked merely slow. Re-read the node list and land on a real one.
    // Seen for real when the benchmark node was removed from the config while a tab
    // was open on it: the tab kept asking for a node that no longer existed.
    if (err.status === 404 && id === state.node) await recoverMissingNode();
    // Otherwise silence is correct: the next tick retries, and the charts still show
    // what they showed before, marked stale. A toast every 20s on a flaky link would
    // be worse than the gap.
  } finally {
    pulling.delete(id);
  }
}

/**
 * The node this tab is watching has disappeared from the configuration.
 *
 * Re-resolve from the server rather than reloading blindly: the answer might be a
 * renamed node, a different primary, or genuinely nothing -- and "no nodes are
 * configured" must read as that, not as a monitor that is merely quiet.
 *
 * Deliberately does NOT touch state.snap / state.series or wipe canvases itself.
 * Nulling the cache between frames is the bug `test/never-blank.test.js` exists to
 * keep dead, and the canvas wipe belongs to exactly one code path. Switching to the
 * surviving node is a node switch, so it goes through switchNode() and inherits its
 * rules instead of quietly growing a second copy of them.
 */
async function recoverMissingNode() {
  const lost = state.node;
  try {
    const nodes = await api('/api/nodes');
    state.nodes = nodes.nodes ?? [];
    const next = (nodes.attention && nodes.attention[0]) || nodes.primary;
    if (!next) {
      // No node to switch to: leave whatever is on screen visible and say plainly
      // that nothing is being polled. Blankening it would trade an honest stale view
      // for an unexplained empty one.
      document.getElementById('offline').innerHTML = '<b>This monitor has no nodes configured.</b> '
        + 'Nothing is being polled, so any figure that reads – is – by design rather than by failure. '
        + 'Add a node under <span class="mono">nodes</span> in config/local.json and restart.';
      document.getElementById('offline').classList.remove('hidden');
      toast('no nodes configured in this monitor', 'bad');
      return;
    }
    toast(`${lost} is no longer configured; watching ${next}`, 'warn');
    state.node = null;          // switchNode no-ops on the same id; this one differs
    // This also REPLACES the remembered node, because switchNode remembers what it is given -- and
    // that is the behaviour wanted here rather than an accident of call order: the node someone
    // picked is genuinely gone, so keeping its id would make every future boot re-check a node that
    // no longer exists before falling back. The recovery's choice becomes the new default.
    await switchNode(next);
  } catch {
    // Signed out mid-recovery (api() redirects) or the node list is unreachable too.
    // Nothing further to do; the no-snapshot banner already says what is true.
    render();
  }
}

/**
 * Say which build this tab is running, and complain when it is not the current one.
 *
 * The page carries `data-blockyard-build`, stamped per response by the static layer, and
 * asks /api/build whether that string is still current. If it is not, this tab is
 * executing code that has been replaced -- and nothing else on screen would ever
 * reveal that. Every "did the fix land?" on 2026-09-08 cost fifteen minutes for want
 * of exactly this comparison.
 */
export async function checkBuild() {
  const served = document.documentElement?.dataset?.blockyardBuild ?? null;
  const verEl = document.getElementById('ver');
  const note = document.getElementById('buildNote');
  let info = null;
  try {
    info = await api(`/api/build${served ? `?build=${encodeURIComponent(served)}` : ''}`);
  } catch {
    if (verEl) verEl.textContent = served ? `build ${shortBuild(served)} (server unreachable)` : 'build unknown';
    return { served, current: null };
  }
  const now = shortBuild(info.build);
  if (verEl) verEl.textContent = `v${info.version} · ${now}`;
  const stale = info.matchesClient === false;
  if (note) {
    note.classList.toggle('hidden', !stale);
    const b = note.querySelector?.('b');
    if (b) b.textContent = stale ? 'stale build — reload' : 'build current';
    note.title = stale
      ? `this tab loaded build ${shortBuild(served)} and the server is now running ${now}; reload to execute the code that is actually on disk`
      : `this tab is running build ${now}`;
    if (stale && !state.buildWarned) {
      state.buildWarned = true;
      toast('the monitor was redeployed since this page loaded — reload to pick up the new build', 'bad');
    }
  }
  return { served: info.build, current: !stale };
}

/** `0.1.0-3faef7bb00` -> `3faef7bb00`: the part that distinguishes two builds. */
function shortBuild(build) {
  const s = String(build ?? '');
  const i = s.indexOf('-');
  return i > 0 ? s.slice(i + 1) : s;
}

// "explorer/tx/<txid>" -> the explorer page, subroute "tx/<txid>". Only the explorer has
// subroutes; they stay on the URL so every explorer page is a link.
// The games live behind the Diversions pop-down at the end of the nav; the menu shows as the
// active tab while one of them is open, since its own button is out of sight inside the popup.
const DIVERSION_PAGES = ['tetrust', 'blockout', 'blockanoid', 'scorched', 'wolf3d', 'doom', 'quake'];
// the Node menu's pages (2026-10-13): Peers, Network, Events, Node & RPC, behind one tab like the games
const NODE_PAGES = ['peers', 'network', 'logs', 'node'];

function setPage(route) {
  const [page, ...rest] = String(route).split('/');
  state.xroute = page === 'explorer' ? rest.join('/') : '';
  state.page = page;
  document.querySelectorAll('.page').forEach((el) => el.classList.toggle('on', el.dataset.page === page));
  // the menu bar: the item of this page is `on`, so is the title of the menu that holds it, and the bar names the page
  document.querySelectorAll('nav.pages button[data-page]').forEach((b) => b.classList.toggle('on', b.dataset.page === page));
  document.querySelectorAll('nav.pages .menu').forEach((m) => m.querySelector('.menu-title')?.classList.toggle('on', !!m.querySelector(`.menu-pop button[data-page="${page}"]`)));
  const named = document.querySelector(`nav.pages button[data-page="${page}"]`);
  const pageName = document.getElementById('pageName');
  if (pageName) pageName.textContent = named ? named.childNodes[0]?.textContent?.trim() ?? '' : page === 'about' ? 'About' : page;
  const want = `#${page}${state.xroute ? `/${state.xroute}` : ''}`;
  if (location.hash !== want) history.replaceState(null, '', want);
  if (page === 'mempool') refreshMempoolDetail(true);
  // Render the cache immediately, then top it up in the background. The user
  // never waits on a fetch to see a chart that already has data.
  backgroundRefresh();
  if (page === 'logs') ensureLogsLoaded(state, helpers);
  if (page === 'chain') initChainDrill(helpers);
  if (page === 'admin') renderAdmin(state.snap, state, helpers, true);
  if (page === 'wallet') state.adminSuite?.render();
  render();
}

async function boot() {
  let me = null;
  try {
    me = await api('/api/me');
  } catch {
    // Only reachable when accounts are on: with them off /api/me answers for the
    // anonymous viewer, so a redirect here would be a loop.
    window.location.href = '/login';
    return;
  }
  state.user = me.user;
  state.caps = me.capabilities;
  // `accounts` is reported by the server rather than inferred from a missing button:
  // the posture has to be stateable in words, and "we appear to have no login" is a
  // worse sentence than "this monitor is open to everyone who can reach it".
  state.accounts = me.accounts !== false;
  state.role = me.user?.role ?? null;
  const open = !state.accounts;
  document.getElementById('whoami').textContent = open
    ? 'no sign-in · read-only'
    : `${me.user.username} · ${me.user.role}`;
  // Sign out with no session is a button that does nothing, which is the kind of UI
  // that makes people reload the page and then report it as broken.
  const out = document.getElementById('btnLogout');
  if (out) out.hidden = open;
  const pill = document.getElementById('accessPill');
  if (pill) {
    pill.hidden = !open;
    const b = pill.querySelector?.('b');
    if (b) b.textContent = 'open access';
    pill.title = 'No account is required: anyone who can reach this monitor reads it as role "viewer" (reads only — user admin, the audit trail and node writes stay closed). Start the server with BLOCKYARD_AUTH=1 to require sign-in.';
  }
  document.getElementById('navAdmin').hidden = me.user.role !== 'admin';
  // THE ADMINISTRATIVE SUITE, if this build has it and its gates opened
  // (docs/PLAN-ADMIN-SUITE.md). An import() rather than a static import, for the same
  // reason the server side is a dynamic import: a monitor that is not running the suite
  // must not execute a line of it. On a read-only build the file is not on the server at
  // all and the fetch below 404s, which is the quiet, correct outcome.
  if (me.user.role === 'admin') {
    api('/api/admin/status')
      .then((st) => (st?.enabled ? import('./admin/suite.js') : null))
      .then((mod) => mod?.initAdminSuite({ api, toast, state }))
      .then((suite) => { if (suite) state.adminSuite = suite; })
      .catch(() => { /* not this build, or not this configuration */ });
  }
  // WHICH STORE THIS BROWSER READS (settings.js settingsMode/SETTINGS_MODES; operator, 2026-09-22:
  // "per-user options for storing configs on either the browser, or server ... allow per-user
  // settings also on server side"). 'account' needs a real signed-in identity to key by -- in open
  // mode there is none, so it quietly behaves as 'shared' rather than erroring on a mode a browser
  // picked before accounts were ever turned on.
  const activeSettingsMode = () => (settingsMode() === 'account' && !state.accounts ? 'shared' : settingsMode());
  const pushFor = (m) => (m === 'shared'
    ? (s) => api('/api/settings', { method: 'POST', body: { settings: s } })
    : m === 'account'
      ? (s) => api('/api/settings/mine', { method: 'POST', body: { settings: s } })
      : null);                    // 'browser': never leaves this device
  const bootMode = activeSettingsMode();
  const [nodes, cfg, saved, mine] = await Promise.all([
    api('/api/nodes'),
    api('/api/config'),
    // Display settings belong to the deployment, not to one browser: this is a server
    // app, so a phone and a desktop pointed at it see the same monitor. A server that
    // cannot answer still boots -- the browser's own settings stand in, which is
    // exactly the behaviour there was before the file existed. Fetched even off 'shared'
    // mode, cheaply, so switching back to it later has something to show immediately.
    api('/api/settings').catch(() => null),
    bootMode === 'account' ? api('/api/settings/mine').catch(() => null) : Promise.resolve(null),
  ]);
  state.nodes = nodes.nodes;
  // Land on a node that is doing something. Defaulting to config order meant a
  // fully-synced production node could open at "Synced 100%" and fill the hero
  // while a bench node sat at 72% -- the wrong node, at the wrong size.
  //
  // ...UNLESS SOMEONE HAS CHOSEN ONE (operator, 2026-09-13: "The selected option should stay sticky
  // as the default"). An explicit pick is stronger evidence of intent than the heuristic, so a
  // remembered node wins; the attention rule above still decides a FIRST visit, and still decides
  // it for anyone who has never touched the picker. That keeps "land on the work" for the case it
  // was written for without overriding someone who has already said otherwise.
  //
  // VALIDATED AGAINST THE LIVE LIST, never trusted on its own: a node can be removed from the
  // config between visits, and a remembered id that no longer exists would open the page on a node
  // that cannot answer -- a strip of dashes with no explanation, which is the failure this app
  // exists to avoid. An unknown id simply falls through to the heuristic.
  const remembered = rememberedNode();
  const known = (nodes.nodes ?? []).some((n) => n.id === remembered);
  state.node = (known ? remembered : null) || (nodes.attention && nodes.attention[0]) || nodes.primary;
  state.cfg = cfg;
  // Seed before the first paint: every later reader calls loadSettings(), so settings
  // applied after a render would show this browser's copy and then visibly swap it.
  // 'browser' mode seeds nothing here -- the local cache (this device's own last save, or the
  // shipped defaults if it has none) is already the answer, exactly as before the server had
  // any settings store at all.
  const bootSource = bootMode === 'account' ? mine : bootMode === 'shared' ? saved : null;
  if (bootSource?.stored && bootSource.settings) seedSettings(bootSource.settings);
  else if (bootSource && bootSource.stored === false) {
    // A FRESH SERVER STARTS AT THE SHIPPED DEFAULTS (operator, 2026-09-22, of a fresh clone on a laptop:
    // "Why are shadows and metallic checked by default. That should be off. We need to maximize
    // performance out of the box" -- and "Did enable market polling get defaulted to checked?!").
    // Since 2026-09-13 a server with no settings file took whatever the first browser to reach it
    // remembered from some EARLIER install, to spare re-picking; on that laptop the earlier install
    // had shadows, the sheen and market polling on, so a fresh server came up with all three -- and
    // with the one switch that makes an outbound connection, which nothing but a deliberate click
    // should turn on. The browser's copy is reset to the defaults instead, and nothing is uploaded
    // until someone changes a setting here. Same reasoning applies the first time an account has
    // never saved its own record.
    seedSettings(normaliseSettings(null));
  }
  // From here on every save reaches the active store too; settings.js debounces the push.
  setSettingsPush(pushFor(bootMode));
  await checkBuild();
  // Re-check on a timer, because the failure this exists for happens while the tab
  // is open: the operator deploys, the tab does not reload, and every subsequent
  // report describes code that is no longer on disk. Five minutes, because a
  // deploy is slower than that and a reload is cheaper than an hour of doubt.
  setInterval(() => { if (!document.hidden) checkBuild(); }, 300_000);
  // THE SETTINGS ARE RE-READ WHILE THE PAGE IS OPEN (operator, 2026-09-22: "Kiosk is not honoring market settings
  // selected in the market screen"). They live on the server so that every browser shows the same monitor -- but they
  // were fetched ONCE, at boot, so that was only true of a page opened afterwards. A Kiosk on a wall is never
  // reloaded: change the exchange or the range on a laptop and it went on showing the old one for days. Every
  // fifteen seconds, and when the tab comes back into view: never while the settings panel is open here or a local
  // change is still on its way up (the local edit is the newer one), and only when what came back actually differs.
  const refreshSettings = async () => {
    if (document.hidden || settingsPushPending() || document.getElementById('settingsWrap')?.classList?.contains('hidden') === false) return;
    const m = activeSettingsMode();
    if (m === 'browser') return;      // nothing on any server to have drifted from
    const got = await api(m === 'account' ? '/api/settings/mine' : '/api/settings').catch(() => null);
    if (!got?.stored || !got.settings || settingsPushPending()) return;
    const mine = JSON.stringify(loadSettings()), theirs = JSON.stringify(normaliseSettings(got.settings));
    if (mine !== theirs) { seedSettings(got.settings); render(); }
  };
  setInterval(refreshSettings, 15_000);
  // THE PAGE'S PULSE (app.css "THE TICKING PAGE"; theme.js data-motion="tick"): one attribute flipped every 1.3 s
  // stands in for six endless CSS animations, each of which had the page composited at every refresh of the screen
  setInterval(() => {
    const root = document.documentElement;
    if (document.hidden || root.dataset.motion !== 'tick') return;
    root.dataset.pulse = root.dataset.pulse === '1' ? '0' : '1';
  }, 1300);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshSettings(); });

  const pick = document.getElementById('nodePick');
  const STATE_DOT = { synced: 'ok', ibd: 'accent', catching_up: 'accent', stalled: 'bad', reorg: 'warn', unknown: 'faint' };
  const describe = (n) => `${n.label} — ${n.pct == null ? (n.online ? 'no data yet' : 'offline') : `${n.pct.toFixed(1)}%`}${n.syncing ? ' syncing' : ''}`;
  // THE BADGE AND THE PICKER (2026-10-13; operator: "move chain selection to 'Chain and Sync' panel"). The header keeps
  // a badge -- the current node's label, state-coloured -- on EVERY page, because a page's pixels belong to one daemon
  // (rule 8) and the reader must always see which; a click on it opens Chain & Sync, where the picker now lives, shown
  // only when there is more than one node to pick from.
  const chPick = document.getElementById('chNodePick');
  const renderPicker = (list) => {
    if (!list.length) return;
    const cur = list.find((n) => n.id === state.node) ?? list[0];
    pick.innerHTML = `<span class="${STATE_DOT[cur.syncState] ?? 'faint'}${list.length > 1 ? ' nodebadge' : ''}">${F.esc(cur.label)}</span>`;
    pick.dataset.node = `${describe(cur)} — ${cur.rpcUrl}`;
    if (list.length > 1) pick.dataset.many = '1'; else delete pick.dataset.many;
    if (!chPick) return;
    chPick.hidden = list.length < 2;
    if (list.length < 2) { chPick.innerHTML = ''; return; }
    // Every node visible with its own state, because picking a node blind is how
    // you end up watching the one that needs nothing.
    chPick.innerHTML = `<label for="nodeSel"><b>Node</b> <span class="faint">which daemon every page of this monitor shows</span></label><select class="f" id="nodeSel">${list.map((n) => `<option value="${F.esc(n.id)}"${n.id === state.node ? ' selected' : ''}>${F.esc(describe(n))}</option>`).join('')}</select>`;
    chPick.querySelector('select').addEventListener('change', (e) => switchNode(e.target.value));
  };
  pick.addEventListener('click', () => setPage('chain'));
  renderPicker(nodes.nodes);
  // Keep the picker's percentages honest without a reload: refresh it whenever a
  // snapshot arrives, but only if anything changed.
  state.refreshPicker = async () => {
    try {
      const n2 = await api('/api/nodes');
      const sig = JSON.stringify(n2.nodes.map((n) => [n.id, n.syncState, Math.round(n.pct ?? -1)]));
      if (sig !== state.pickerSig) { state.pickerSig = sig; renderPicker(n2.nodes); }
    } catch { /* keep the stale list */ }
  };

  // The compact hero's "detail" button: a user who wants the big view can have
  // it, without paying for it on every page load.
  // The hero's expand/collapse control. State lives in one flag and the renderer
  // re-reads it; the alternative (mutating the DOM in place) would be undone by
  // the very next snapshot frame, which overwrites this element's innerHTML.
  document.addEventListener('click', async (e) => {
    if (e.target.closest('[data-toggle-hero],[data-toggle-sync]')) {
      state.heroForced = !state.heroForced;
      render();
      return;
    }
    const jump = e.target.closest('[data-jump-node]');
    if (jump) await switchNode(jump.dataset.jumpNode);
  });
  // THE MENU BAR (2026-10-13, Finder-shaped; see index.html). One handler for every menu: a title click opens its
  // list (and closes the others); while one is open, hovering another title switches to it; an item click routes and
  // closes; Esc and a click elsewhere close; arrows move between titles and items; 1-9 jump to the pages whose items
  // show that digit, when nothing that takes typing has the focus.
  const bar = document.getElementById('nav');
  const menusOf = () => [...bar.querySelectorAll('.menu')];
  const openMenu = (m, on) => {
    if (!m) return;
    const title = m.querySelector('.menu-title'), pop = m.querySelector('.menu-pop');
    if (!title || !pop) return;
    if (on) for (const o of menusOf()) if (o !== m) openMenu(o, false);
    pop.classList.toggle('hidden', !on);
    title.setAttribute('aria-expanded', on ? 'true' : 'false');
    title.classList.toggle('open', on);
  };
  const openOne = () => menusOf().find((m) => !m.querySelector('.menu-pop')?.classList.contains('hidden')) ?? null;
  const closeAll = () => { for (const m of menusOf()) openMenu(m, false); };
  bar.addEventListener('click', (e) => {
    const item = e.target.closest('button[data-page]');
    if (item) { setPage(item.dataset.page); closeAll(); return; }
    const title = e.target.closest('.menu-title');
    if (title) { e.stopPropagation(); const m = title.closest('.menu'); openMenu(m, m.querySelector('.menu-pop').classList.contains('hidden')); }
  });
  // hovering across the bar with a menu open moves the open one, as a menu bar does
  bar.addEventListener('pointerover', (e) => {
    const title = e.target.closest('.menu-title');
    if (!title) return;
    const m = title.closest('.menu');
    if (openOne() && m && m !== openOne()) openMenu(m, true);
  });
  document.addEventListener('click', (e) => { if (!bar.contains(e.target)) closeAll(); });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { closeAll(); return; }
    const open = openOne();
    const typing = e.target.closest?.('input, select, textarea, [contenteditable]');
    if (open) {
      const items = [...open.querySelectorAll('.menu-pop button:not([hidden])')];
      const i = items.indexOf(document.activeElement);
      if (e.key === 'ArrowDown') { e.preventDefault(); (items[i + 1] ?? items[0])?.focus(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); (items[i - 1] ?? items.at(-1))?.focus(); }
      else if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        e.preventDefault();
        const all = menusOf(), k = all.indexOf(open);
        const next = all[(k + (e.key === 'ArrowRight' ? 1 : -1) + all.length) % all.length];
        openMenu(next, true); next.querySelector('.menu-pop button:not([hidden])')?.focus();
      }
      return;
    }
    if (typing || e.altKey || e.ctrlKey || e.metaKey) return;
    if (/^[1-9]$/.test(e.key)) {
      const kbd = [...bar.querySelectorAll('button[data-page]:not([hidden]) kbd')].find((k) => k.textContent === e.key);
      const b = kbd?.closest('button[data-page]');
      if (b) { e.preventDefault(); setPage(b.dataset.page); }
    }
  });
  // The monogram routes like a tab, but it lives OUTSIDE <nav> (it is the brand), and the handler
  // above is bound to the nav element -- so it needs its own listener rather than inheriting one.
  document.getElementById('brandAbout')?.addEventListener('click', () => setPage('about'));
  // DISPLAY SETTINGS (settings.js). The panel is built from PANEL, so a control and its value
  // cannot drift apart, and every change is saved and applied without a reload: the boards read
  // loadSettings() on their next paint, and a repaint is asked for immediately.
  const cfgWrap = document.getElementById('settingsWrap');
  const cfgBody = document.getElementById('cfgBody');
  const cfgGear = document.getElementById('btnSettings');
  // TABS (operator, 2026-09-12: "tabbed section panel in setup"). One tab per PANEL group: the
  // effects group alone is twenty-six switches, and a single scrolling column buried every other
  // setting under it. The open tab is remembered for the session, not persisted -- it is where you
  // were looking, not a preference.
  let cfgTab = SETTINGS_PANEL[0].group;
  const drawSettings = () => {
    const s = loadSettings();
    if (!SETTINGS_PANEL.some((g) => g.group === cfgTab)) cfgTab = SETTINGS_PANEL[0].group;
    // one row per TAB_ROWS entry, labelled, the games last (operator: "Diversions go at the very end")
    const tab = (g) => `<button type="button" class="cfgtab${g.group === cfgTab ? ' on' : ''}" role="tab" aria-selected="${g.group === cfgTab}" data-cfgtab="${g.group}">${g.title}</button>`;
    const tabs = `<div class="cfgtabs" role="tablist">${TAB_ROWS.map((row) =>
      `<div class="cfgtabrow"><span class="cfgtablbl">${row.label}</span>${row.groups.map((id) => SETTINGS_PANEL.find((g) => g.group === id)).filter(Boolean).map(tab).join('')}</div>`).join('')}</div>`;
    cfgBody.innerHTML = tabs + SETTINGS_PANEL.filter((g) => g.group === cfgTab).map((g) => {
      // ALL / NONE, on the groups that ask for it (the two effects tabs): twenty-eight switches is
      // a lot of clicking to answer "just show me the quiet board". This was "every row is a
      // toggle" until the no-repeat slider joined the effects group and silently took the buttons
      // with it.
      const bulk = g.bulk
        ? `<div class="cfgbulk"><button type="button" class="btn" data-cfgall="${g.group}">all on</button><button type="button" class="btn" data-cfgnone="${g.group}">all off</button></div>`
        : '';
      // THE SWITCH ROWS IN TWO COLUMNS, HINT AS THE TOOLTIP (2026-09-15, "same treatment on the
      // settings panel"): on the two effects tabs, thirty-odd switches with a line of hint each ran
      // to 2,600px of scrolling; as compact rows two across, with the hint on hover, the whole tab
      // is a screen. The sliders above them keep their hints in view.
      const compact = !!g.bulk;
      let open = false;
      const rowsHtml = g.rows.map((r) => {
      const v = s[g.group][r.key];
      const id = `cfg-${g.group}-${r.key}`;
      // THE APPEARANCE TAB'S OWN CONTROLS: the mode as a segmented row of buttons, the theme as cards
      // with a swatch strip and a line about each (the shape of every editor's appearance page),
      // and a "start Custom from this" button under the cards. The swatches' colours are set after
      // the markup lands (data-swatch), the one way the CSP lets a script colour an element.
      if (r.kind === 'segment') {
        const seg = `<span class="cfgseg" role="radiogroup" aria-label="${r.label}">${r.options.map(([val, label]) =>
          `<button type="button" class="cfgsegbtn${val === v ? ' on' : ''}" role="radio" aria-checked="${val === v}" data-cfgset="${g.group}.${r.key}" data-value="${val}">${label}</button>`).join('')}</span>`;
        return `<div class="cfgrow"><b><label>${r.label}</label></b><span>${seg}</span><i>${r.hint}</i></div>`;
      }
      // WHICH SKY, WHERE (docs/PLAN-SKIES.md): the table at the top of the Sky tab. One row per board
      // that has a sky, each a select on that board's own `sky` key -- the same setting the board's
      // tab shows, through the same data-cfg path, so a change in either place is one change.
      if (r.kind === 'skymap') {
        const rows = SKY_BOARDS.map((b) => {
          const cur = s[b.group]?.sky ?? 'galaxy';
          const sel = `<select data-cfg="${b.group}.sky" aria-label="${b.label}: sky">${SKY_CHOICES.map(([val, label]) => `<option value="${val}"${val === cur ? ' selected' : ''}>${label}</option>`).join('')}</select>`;
          return `<tr><th scope="row">${b.label}${b.note ? `<small>${b.note}</small>` : ''}</th><td>${sel}</td></tr>`;
        }).join('');
        return `<div class="cfgrow cfgskymap"><b><label>${r.label}</label></b><span><table class="skymap">${rows}</table></span><i>${r.hint}</i></div>`;
      }
      // a heading inside a group: the two skies of the Sky tab, each introducing its own rows
      if (r.kind === 'heading') {
        const close = open ? '</div>' : '';
        open = false;
        return `${close}<div class="cfghead"><b>${r.label}</b><i>${r.hint}</i></div>`;
      }
      if (r.kind === 'cards') {
        const scheme = resolveScheme(s.appearance);
        const cards = r.options.map(([val, label]) => {
          const face = val === 'custom' ? resolveTheme(s) : presetFace(val, scheme);
          const blurb = val === 'custom' ? 'Your own nine colours, below' : PRESETS[val].blurb;
          const sw = ['bg', 'panel', 'text', 'accent', 'ok', 'warn', 'bad'].map((k) => `<i data-swatch="${face[k]}" title="${k}"></i>`).join('');
          return `<button type="button" class="thcard${val === v ? ' on' : ''}" role="radio" aria-checked="${val === v}" data-cfgset="${g.group}.${r.key}" data-value="${val}" data-face-bg="${face.bg}" data-face-fg="${face.text}" data-face-line="${face.line}">`
            + `<span class="thsw">${sw}</span><b>${label}</b><small>${blurb}</small></button>`;
        }).join('');
        const from = v === 'custom' ? '' : `<button type="button" class="btn cfgcustomise" data-cfgcustomise="1" title="Copy this theme's colours into the nine pickers below and switch to Custom">customise ${PRESETS[v]?.label ?? 'this'} →</button>`;
        return `<div class="cfgrow cfgcards"><b><label>${r.label}</label></b><span>${from}</span><span class="thcards" role="radiogroup" aria-label="${r.label}">${cards}</span><i>${r.hint}</i></div>`;
      }
      // THE WEATHER'S LOCATION: what is chosen, and a search that goes through this server to Open-Meteo's geocoder
      // (GET /api/weather/places). A pick sets the name, the coordinates and the country together (the row `owns` them).
      if (r.kind === 'place') {
        const w = s[g.group];
        const sfx = r.key.replace('place', '');          // '' for the first place, '2' and '3' for the others (settings.js owns)
        const name = w[r.key], lat = w[`lat${sfx}`], lon = w[`lon${sfx}`], cc = w[`country${sfx}`];
        const cur = name
          ? `<b>${F.esc(name)}</b> <small class="faint">${lat.toFixed(2)}, ${lon.toFixed(2)}${cc ? ` · ${F.esc(cc)}` : ''}</small> <button type="button" class="btn" data-wxclear="${sfx}" title="Remove this place">×</button>`
          : '<span class="faint">none chosen yet</span>';
        const close = open ? '</div>' : '';
        open = false;
        return `${close}<div class="cfgrow cfgplace" data-wxrow="${sfx}"><b><label for="${id}">${r.label}</label></b><span><span>${cur}</span>`
          + `<span class="wxsearch"><input type="search" id="${id}" data-wxq="${sfx}" placeholder="city, town, postcode, or lat, lon" maxlength="80" autocomplete="off"><button type="button" class="btn" data-wxfind="${sfx}">find</button></span>`
          + `<span class="wxresults" data-wxresults="${sfx}"></span></span><i>${r.hint}</i></div>`;
      }
      // THE STREET MAP ROW (2026-10-13): the radius to fetch, what this server has, a Build / Rebuild / Cancel button and
      // the build's progress -- filled by refreshMapRow() from /api/weather/map, polled every 2 s while a build runs
      if (r.kind === 'mapbuild') {
        const sel = `<select id="${id}" data-cfg="${g.group}.${r.key}">${r.options.map(([val, label]) => `<option value="${val}"${val === v ? ' selected' : ''}>${label}</option>`).join('')}</select>`;
        const close = open ? '</div>' : '';
        open = false;
        setTimeout(refreshMapRow, 0);
        return `${close}<div class="cfgrow cfgmap${(typeof r.dimWhen === 'function' && r.dimWhen(s)) ? ' idle' : ''}"><b><label for="${id}">${r.label}</label></b><span><span class="wxmapctl">${sel}<button type="button" class="btn" data-wxbuild>build street map</button></span><span class="wxmapstatus" data-wxmapstatus>…</span></span><i>${r.hint}</i></div>`;
      }
      const ctl = r.kind === 'toggle'
        ? `<input type="checkbox" id="${id}" data-cfg="${g.group}.${r.key}"${v ? ' checked' : ''}>`
        : r.kind === 'choice'
          ? `<select id="${id}" data-cfg="${g.group}.${r.key}">${r.options.map(([val, label]) => `<option value="${val}"${val === v ? ' selected' : ''}>${label}</option>`).join('')}</select>`
          : r.kind === 'colour'
            ? `<input type="color" id="${id}" data-cfg="${g.group}.${r.key}" value="${v}">`
            : `<span class="cfgrange"><input type="range" id="${id}" data-cfg="${g.group}.${r.key}" min="${r.min}" max="${r.max}" step="${r.step}" value="${v}"><span class="val" data-val-for="${g.group}.${r.key}">${formatRangeValue(r.step, v)}</span></span>`;
      // (and the nine custom colours of the Appearance tab the same way: two across, hint as tooltip,
      // dimmed while another theme is chosen, so the tab is a screen)
      // A CONTROL THAT DOES NOTHING RIGHT NOW SAYS SO (operator, 2026-09-16: "It's counter
      // intuitive in the preferences to display a spiral galaxy for a night/day scene"). A row
      // whose `dimWhen` is true of the current settings is dimmed and says which sky it belongs
      // to, rather than being hidden: the setting is still there, and still remembered.
      const off = (r.custom && s.appearance.theme !== 'custom') || (typeof r.dimWhen === 'function' && r.dimWhen(s));
      const idle = off ? ' idle' : '';
      const note = off && r.dimNote ? ` <em>${r.dimNote}</em>` : '';
      if ((compact && r.kind === 'toggle') || r.custom) {
        const start = open ? '' : '<div class="cfgrows2">';
        open = true;
        return `${start}<div class="cfgrow compact${idle}" title="${String(off && r.dimNote ? `${r.dimNote} — ${r.hint}` : r.hint).replace(/"/g, '&quot;')}"><b><label for="${id}">${r.label}</label></b><span>${ctl}</span></div>`;
      }
      const close = open ? '</div>' : '';
      open = false;
      return `${close}<div class="cfgrow${idle}"><b><label for="${id}">${r.label}</label></b><span>${ctl}</span><i>${r.hint}${note}</i></div>`;
      }).join('') + (open ? '</div>' : '');
      // the Block Space effects tab says so while the Living sky has them off (settings.js spaceOptions)
      const held = g.group === 'effects' && s.sky.type === 'living' ? '<p class="cfgheld">Off while the sky is the Living sky (Sky tab): these play over space. Your switches are kept.</p>' : '';
      return `<div class="cfggroup"><h3>${g.title}</h3><p>${g.note}</p>${held}${bulk}${rowsHtml}</div>`;
    }).join('');
    for (const el of cfgBody.querySelectorAll('[data-swatch]')) el.style.setProperty('background', el.dataset.swatch);
    for (const el of cfgBody.querySelectorAll('.thcard')) {
      el.style.setProperty('--th-bg', el.dataset.faceBg); el.style.setProperty('--th-fg', el.dataset.faceFg); el.style.setProperty('--th-line', el.dataset.faceLine);
    }
  };
  // STORAGE MODE (operator, 2026-09-22: "per-user options for storing configs on either the
  // browser, or server ... allow per-user settings also on server side"). Drawn once above the
  // tabs, not inside PANEL/SETTINGS_PANEL -- it picks which store the settings above are read from
  // and pushed to, it is not itself one of them. "My account" only appears once accounts are on:
  // in open mode there is no account to key a per-user record by (server/http/api.js
  // ownSettingsAllowed says the same thing if it is ever reached anyway).
  const STORAGE_LABEL = { shared: 'Shared', browser: 'This browser', account: 'My account' };
  const STORAGE_HINT = {
    shared: 'Saved on the server for everyone who opens this monitor -- a Kiosk on a wall and your laptop see the same board. Changing it needs admin once accounts are on.',
    browser: 'Kept only in this browser. Never sent to the server, never seen from another device, and survives a server restart or reinstall exactly as much as any other local browser data does.',
    account: `Saved on the server under your own account (${me.user?.username ?? 'you'}). Follows you to any device you sign into here, and changes nobody else's view.`,
  };
  const cfgStorage = document.getElementById('cfgStorage');
  const drawStorage = () => {
    if (!cfgStorage) return;
    const m = activeSettingsMode();
    const modes = state.accounts ? SETTINGS_MODES : SETTINGS_MODES.filter((x) => x !== 'account');
    cfgStorage.innerHTML = `<div class="cfgrow"><b><label>Store settings</label></b><span class="cfgseg" role="radiogroup" aria-label="Store settings">${
      modes.map((mv) => `<button type="button" class="cfgsegbtn${mv === m ? ' on' : ''}" role="radio" aria-checked="${mv === m}" data-cfgstorage="${mv}">${STORAGE_LABEL[mv]}</button>`).join('')
    }</span><i>${STORAGE_HINT[m]}</i></div>`;
  };
  cfgStorage?.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-cfgstorage]');
    const prevMode = activeSettingsMode();
    if (!btn || btn.dataset.cfgstorage === prevMode) return;
    const m = btn.dataset.cfgstorage;
    // PULL BEFORE COMMITTING (2026-09-23; the operator asked whether a "This browser" edit
    // survives a switch to "Shared" -- it did not: this used to seed the newly active store's
    // value over the local cache unconditionally, discarding whatever was on screen with no
    // warning. 'browser' still pulls nothing -- it keeps the local cache exactly as it was,
    // the same as before this control existed -- so only 'shared'/'account' can lose anything.
    let pulled = null;
    if (m === 'shared' || m === 'account') {
      const got = await api(m === 'account' ? '/api/settings/mine' : '/api/settings').catch(() => null);
      pulled = got?.stored && got.settings ? normaliseSettings(got.settings) : normaliseSettings(null);
      if (JSON.stringify(loadSettings()) !== JSON.stringify(pulled)
        && !window.confirm(`Switch to "${STORAGE_LABEL[m]}"? This replaces what's on screen with that store's saved settings -- anything here that isn't saved anywhere else will be lost.`)) {
        return;
      }
    }
    setSettingsMode(m);
    setSettingsPush(pushFor(m));
    // Pull from the newly active store right away, so switching modes shows what THAT store
    // holds rather than waiting up to 15s for the next poll (or, for 'browser', polling never).
    if (pulled) seedSettings(pulled);
    drawStorage();
    drawSettings();
    render();
  });
  const openSettings = (open) => {
    cfgWrap.classList.toggle('hidden', !open);
    cfgGear.classList.toggle('on', open);
    cfgGear.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open) { drawStorage(); drawSettings(); }
  };
  cfgGear.addEventListener('click', () => openSettings(cfgWrap.classList.contains('hidden')));
  document.getElementById('cfgClose').addEventListener('click', () => openSettings(false));
  document.getElementById('settingsScrim').addEventListener('click', () => openSettings(false));
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !cfgWrap.classList.contains('hidden')) openSettings(false); });
  document.getElementById('cfgReset').addEventListener('click', () => {
    resetSettings();
    drawSettings();
    render();
    toast('display settings back to their defaults');
  });
  cfgBody.addEventListener('click', (e) => {
    const tab = e.target.closest?.('[data-cfgtab]');
    if (tab) { cfgTab = tab.dataset.cfgtab; drawSettings(); return; }
    // a segment button or a theme card: one value, then the tab redraws so the cards' swatches
    // show the face the new mode picks
    const pick = e.target.closest?.('[data-cfgset]');
    if (pick) { setSetting(loadSettings(), pick.dataset.cfgset, pick.dataset.value); drawSettings(); repaintSoon(); return; }
    // "customise this": the nine base colours of the theme on screen become the Custom pickers'
    // values, and Custom is selected, so the pickers start from a look rather than from the shipped one
    if (e.target.closest?.('[data-cfgcustomise]')) {
      const face = resolveTheme(loadSettings());
      let next = loadSettings();
      const keyOf = { bg: 'customBg', panel: 'customPanel', text: 'customText', muted: 'customMuted', accent: 'customAccent', line: 'customLine', ok: 'customOk', warn: 'customWarn', bad: 'customBad' };
      for (const k of BASE_KEYS) next = setSetting(next, `appearance.${keyOf[k]}`, face[k]);
      setSetting(next, 'appearance.theme', 'custom');
      drawSettings(); repaintSoon();
      return;
    }
    const find = e.target.closest?.('[data-wxfind]');
    if (find) { findPlace(find.dataset.wxfind ?? ''); return; }
    const clear = e.target.closest?.('[data-wxclear]');
    if (clear) {
      const cur = loadSettings(), sfx = clear.dataset.wxclear ?? '';
      saveSettings({ ...cur, weather: { ...cur.weather, [`place${sfx}`]: '', [`lat${sfx}`]: 0, [`lon${sfx}`]: 0, [`country${sfx}`]: '' } });
      drawSettings(); repaintSoon();
      return;
    }
    const pickPlace = e.target.closest?.('[data-wxpick]');
    if (pickPlace) {
      const cur = loadSettings();
      const d = pickPlace.dataset, sfx = pickPlace.closest('[data-wxrow]')?.dataset.wxrow ?? '';
      saveSettings({ ...cur, weather: { ...cur.weather, [`place${sfx}`]: d.name, [`lat${sfx}`]: Number(d.lat), [`lon${sfx}`]: Number(d.lon), [`country${sfx}`]: d.cc ?? '' } });
      drawSettings(); repaintSoon();
      return;
    }
    const bulk = e.target.closest?.('[data-cfgall], [data-cfgnone]');
    if (!bulk) return;
    const on = bulk.hasAttribute('data-cfgall');
    const group = bulk.dataset.cfgall ?? bulk.dataset.cfgnone;
    for (const r of SETTINGS_PANEL.find((g) => g.group === group)?.rows ?? []) {
      if (r.kind === 'toggle') setSetting(loadSettings(), `${group}.${r.key}`, on);
    }
    drawSettings();
    render();
  });
  // THE STREET MAP ROW'S STATUS (settings.js kind 'mapbuild'): what the server has, the build's progress, the button's
  // word. Polled every 2 s while a build runs and the row is on screen.
  let mapRowTimer = null;
  const refreshMapRow = async () => {
    clearTimeout(mapRowTimer); mapRowTimer = null;
    const out = cfgBody.querySelector('[data-wxmapstatus]'), btn = cfgBody.querySelector('[data-wxbuild]');
    if (!out || !btn) return;
    const w = loadSettings().weather;
    const d = await api(`/api/weather/map${w.place ? `?lat=${encodeURIComponent(w.lat)}&lon=${encodeURIComponent(w.lon)}` : ''}`).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
    if (d?.enabled === false) { out.innerHTML = `<span class="faint">${F.esc(d.note ?? 'weather is off')}</span>`; btn.disabled = true; return; }
    const b = d?.build, m = d?.map;
    const here = w.place && m?.extract && Math.abs(m.extract.lat - w.lat) < 0.011 && Math.abs(m.extract.lon - w.lon) < 0.011;
    let text;
    if (b?.running) {
      const pct = b.total ? Math.round((100 * b.done) / b.total) : 0;
      text = b.phase === 'tiles' ? `building: ${b.done.toLocaleString()} of ${b.total.toLocaleString()} tiles (${pct}%), ${(b.bytes / 1e6).toFixed(0)} MB${b.etaSec != null ? `, about ${b.etaSec} s to go` : ''}` : `building: ${b.phase}${b.key ? ` from ${b.key}` : ''}…`;
      btn.textContent = 'cancel'; btn.dataset.mode = 'cancel'; btn.disabled = false;
      mapRowTimer = setTimeout(refreshMapRow, 2000);
    } else {
      const last = b?.phase === 'failed' ? ` <b class="bad">last build failed: ${F.esc(b.error ?? '')}</b>` : b?.phase === 'cancelled' ? ' <span class="faint">(last build cancelled)</span>' : '';
      if (!w.place) { text = `no place chosen yet (Location, above)${last}`; btn.disabled = true; }
      else if (!m) { text = `no street map on this server yet${last}`; btn.textContent = `build street map for ${F.esc(w.place)}`; btn.dataset.mode = 'build'; btn.disabled = false; }
      else {
        const what = `${F.esc(m.file)}: ${(m.bytes / 1e6).toFixed(0)} MB, ${m.tiles.toLocaleString()} tiles to zoom ${m.maxZoom}${m.extract ? `, ${m.extract.radiusKm} km round ${m.extract.lat}, ${m.extract.lon}` : ''}${m.osmTime ? `, OpenStreetMap as of ${F.esc(m.osmTime.slice(0, 10))}` : ''}`;
        const others = (d.maps?.length ?? 1) > 1 ? ` · ${d.maps.length} maps on this server, ${(d.maps.reduce((n, x) => n + x.bytes, 0) / 1e6).toFixed(0)} MB in all (the fetch streets button and auto-fetch add one per view)` : '';
        text = here ? `<b class="ok">built for this place</b> · ${what}${others}${last}` : `<b class="warn">built for another place</b> · ${what}${others}${last}`;
        btn.textContent = here ? 'rebuild (newer data)' : `build for ${F.esc(w.place)}`; btn.dataset.mode = 'build'; btn.disabled = false;
      }
    }
    out.innerHTML = text;
  };
  cfgBody.addEventListener('click', async (e) => {
    const btn = e.target.closest?.('[data-wxbuild]');
    if (!btn) return;
    const w = loadSettings().weather;
    if (btn.dataset.mode === 'cancel') { await api('/api/weather/map/build/cancel', { method: 'POST' }).catch(() => {}); refreshMapRow(); return; }
    if (!w.place) return;
    const km = Number(w.mapRadius) || 60;
    if (!window.confirm(`Build a street map for ${w.place}?\n\nThis server will fetch the OpenStreetMap tiles within ${km} km from Protomaps (build.protomaps.com) -- roughly ${Math.round(150 * (km / 60) ** 2)} MB for a city, a minute or two -- and keep them in data/map/. It is the only time the monitor contacts them.`)) return;
    btn.disabled = true;
    const r = await api('/api/weather/map/build', { method: 'POST', body: { lat: w.lat, lon: w.lon, radiusKm: km, maxzoom: 15, name: w.place } }).catch((err) => ({ ok: false, error: String(err?.message ?? err) }));
    if (!r?.ok) toast(`the build did not start: ${r?.error ?? 'no answer'}`, 'bad');
    refreshMapRow();
  });
  // THE PLACE SEARCH (the Weather tab's Location row). "lat, lon" is taken as it stands and asks nobody; anything
  // else goes to the server's place search, which answers only while weather is switched on there.
  const findPlace = async (sfx = '') => {
    const box = cfgBody.querySelector(`[data-wxq="${sfx}"]`), out = cfgBody.querySelector(`[data-wxresults="${sfx}"]`);
    if (!box || !out) return;
    const q = box.value.trim();
    const pick = (name, lat, lon, cc, extra = '') => `<button type="button" class="btn" data-wxpick data-name="${F.esc(name)}" data-lat="${lat}" data-lon="${lon}" data-cc="${F.esc(cc)}">${F.esc(name)}${extra ? `<small>${F.esc(extra)}</small>` : ''}</button>`;
    const ll = /^\s*(-?\d{1,2}(?:\.\d+)?)\s*[,\s]\s*(-?\d{1,3}(?:\.\d+)?)\s*$/.exec(q);
    if (ll && Math.abs(+ll[1]) <= 90 && Math.abs(+ll[2]) <= 180) {
      const lat = Math.round(+ll[1] * 100) / 100, lon = Math.round(+ll[2] * 100) / 100;
      out.innerHTML = pick(`${lat}, ${lon}`, lat, lon, '', 'these coordinates');
      return;
    }
    if (q.length < 2) { out.innerHTML = '<span class="faint">type at least two letters</span>'; return; }
    out.innerHTML = '<span class="faint">searching…</span>';
    const r = await api(`/api/weather/places?q=${encodeURIComponent(q)}`).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
    if (r?.enabled === false) { out.innerHTML = `<span class="faint">${F.esc(r.note)}</span>`; return; }
    if (!r?.ok) { out.innerHTML = `<span class="faint">the search failed: ${F.esc(r?.error ?? 'no answer')}</span>`; return; }
    if (!r.results?.length) { out.innerHTML = `<span class="faint">no place called “${F.esc(q)}” found</span>`; return; }
    out.innerHTML = r.results.map((p) => pick([p.name, p.region, p.country].filter(Boolean).join(', '), p.lat, p.lon, p.cc, `${p.lat}, ${p.lon}`)).join('');
  };
  cfgBody.addEventListener('keydown', (e) => {
    const q = e.target.closest?.('[data-wxq]');
    if (e.key === 'Enter' && q) { e.preventDefault(); findPlace(q.dataset.wxq ?? ''); }
  });
  // ONE REPAINT PER FRAME, not one per input event (operator, 2026-09-12: "the grid intensity
  // slider jitters when I move it"). `render()` is not cheap -- it rewrites the header, toggles the
  // offline banner and then repaints the open page's canvases -- and dragging a slider fires an
  // `input` event per step. The grid intensity control has forty steps across its range AND
  // recolours a board on each one, so a drag queued forty synchronous repaints and the thumb
  // visibly stuttered behind the pointer. Every one of the twelve range controls had this; the new
  // one only made it obvious.
  // The VALUE is still stored and the readout still updates on every event -- those are cheap, and
  // the number beside the slider must track the thumb exactly. Only the repaint is coalesced, so at
  // most one runs per animation frame however fast the pointer moves.
  let repaintQueued = 0;
  const repaintSoon = () => {
    if (repaintQueued) return;
    repaintQueued = requestAnimationFrame(() => { repaintQueued = 0; render(); });
  };
  cfgBody.addEventListener('input', (e) => {
    const el = e.target.closest?.('[data-cfg]');
    if (!el) return;
    const value = el.type === 'checkbox' ? el.checked : el.type === 'range' ? Number(el.value) : el.value;
    setSetting(loadSettings(), el.dataset.cfg, value);
    const out = cfgBody.querySelector(`[data-val-for="${el.dataset.cfg}"]`);
    // fixed decimals from the slider's own step, so the number never changes width (formatRangeValue)
    if (out) out.textContent = el.type === 'range' ? formatRangeValue(el.step, value) : String(value);
    repaintSoon();     // the boards pick the new options up on their next paint
  });

  document.getElementById('btnPause').addEventListener('click', (e) => {
    state.paused = !state.paused;
    state.pausedHard = e.shiftKey ? true : state.paused ? state.pausedHard : false;
    const b = e.currentTarget;
    b.classList.toggle('paused', state.paused);
    b.title = state.paused ? 'Resume live updates' : 'Freeze live updates (hold Shift to also stop the event feed)';
    b.setAttribute('aria-label', state.paused ? 'Resume live updates' : 'Pause live updates');
    e.target.classList.toggle('primary', state.paused);
    toast(state.paused ? `updates frozen${state.pausedHard ? ' including the event feed' : ''}` : 'updates resumed');
  });
  document.getElementById('btnLogout').addEventListener('click', async () => {
    try { await api('/api/logout', { method: 'POST', body: {} }); } catch { /* session may already be gone */ }
    window.location.href = '/login';
  });

  // Background collection, not foreground waiting. 20s keeps the charts filling
  // even if every SSE frame is lost, and only while the tab is actually visible.
  setInterval(() => { if (!document.hidden && !state.paused) backgroundRefresh(); }, 20_000);
  // THE OVERVIEW PRICE STRIP'S OWN TIMER, and the one place its network cost is decided.
  //
  // GET /api/markets calls markets.touch() on the server, which is what starts the five-exchange
  // polling -- so this must not run unless the operator switched the strip on. Turning it off
  // stops asking, the server's feed parks itself after idleAfterMs, and the promise in
  // docs/SECURITY.md holds again. Same cadence as the Markets page, and only while the tab is
  // visible: a backgrounded tab has nobody reading the price.
  const pullMarketsStrip = () => {
    if (document.hidden || state.paused) return;
    if (!loadSettings().markets?.overviewSummary) return;
    if (state.page !== 'overview') return;      // Markets and Kiosk fetch their own
    api('/api/markets').then((d) => { overviewMarkets = d; if (state.page === 'overview') render(); }).catch(() => {});
  };
  setInterval(pullMarketsStrip, MARKETS_REFRESH_MS);
  pullMarketsStrip();
  // "Trigger Refresh Now" (operator, 2026-09-11: "a button for 'Trigger Refresh
  // Now' that is only enabled when the animation is idle"). A click makes the
  // viewer due at once and fetches; the ticker below keeps each button enabled
  // only while its own board is at rest (viewerIdle), updates are not paused
  // and no refresh is already under way. Checked again on click, since the
  // ticker runs once a second.
  let poolRefreshing = false;
  // a refresh button's board: through its control bar, which lives in the panel's heading now
  const viewerCanvasFor = (b) => b.closest('.viewer-ctl')?.__canvas ?? b.closest('.treemapwrap')?.querySelector('canvas') ?? null;
  document.addEventListener('click', async (e) => {
    const b = e.target.closest?.('[data-refresh-now]');
    if (!b || b.disabled || poolRefreshing || state.paused) return;
    if (!viewerIdle(viewerCanvasFor(b))) return;
    poolRefreshing = true;
    b.disabled = true;
    mempoolFetchedAt = 0;   // due now
    try { if (state.page === 'mempool') await refreshMempoolDetail(true); else await mempoolDetail(true); }
    finally { poolRefreshing = false; state.poolAdoptedAt = Date.now(); }   // (the next pushed pool waits a whole interval)
  });
  // The pool viewers' countdown to their next refresh (see refreshLabel), once
  // a second. Text and a CSS variable only -- nothing is re-rendered.
  setInterval(() => {
    if (document.hidden) return;
    // A COUNTDOWN, from the operator's own interval (settings.js space.refreshEvery; operator, 2026-09-30: "never counts
    // down from the new time"): with the pool pushed the next refresh is due refreshEvery after the last one taken
    // (state.poolAdoptedAt, which the refresh button restarts too), so it counts down from exactly that
    const pushed = poolPushed(state.snap);
    const every = pushed ? refreshEveryMs(state.snap) : MEMPOOL_DETAIL_MS;
    const lastAt = pushed ? (state.poolAdoptedAt ?? state.poolFetchedAt) : state.poolFetchedAt;
    const { text, frac } = refreshLabel(lastAt ? lastAt + every : NaN, Date.now(), { paused: state.paused, period: every });
    for (const el of document.querySelectorAll('[data-refresh]')) {
      if (el.textContent !== text) el.textContent = text;
      el.style.setProperty('--p', `${Math.round(frac * 100)}%`);
    }
    for (const b of document.querySelectorAll('[data-refresh-now]')) {
      const ok = !state.paused && !poolRefreshing && viewerIdle(viewerCanvasFor(b));
      if (b.disabled === ok) b.disabled = !ok;
      b.title = ok ? 'refresh the pool now' : state.paused ? 'updates are paused' : 'waits for the board to come to rest';
    }
  }, 1000);
  // Watchdog. A page can lose its stream without anything else noticing: the badge
  // says "reconnecting", the numbers stop moving, and no log line is written anywhere.
  // So every 15s, ask the blunt question -- has any frame arrived in the last 90s?
  setInterval(() => {
    if (document.hidden || state.pausedHard) return;
    const quietFor = Date.now() - (state.lastFrameAt ?? state.startedAt);
    if (quietFor > 90_000) attemptStreamRecovery('no live data has arrived');
    else if (state.lastFrameAt) {
      const rec = state.byNode.get(state.node);
      const age = Date.now() - (rec?.snapAt ?? 0);
      // Stale must be VISIBLY stale (rule 8): numbers that stopped moving look
      // identical to numbers that are current, which is the whole trap.
      const badge = document.getElementById('sseState');
      if (age > 90_000 && badge.textContent === 'live') { badge.textContent = 'stale'; badge.className = 'warn'; }
    }
  }, 15_000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) backgroundRefresh(); });
  window.addEventListener('resize', () => { clearTimeout(state.rt); state.rt = setTimeout(render, 220); });
  // VIEWER MODES: the switch in every Block space viewer's control bar (mining.js VIEWER_MODES)
  document.addEventListener('click', (e) => {
    const b = e.target.closest?.('[data-vmode]');
    if (!b) return;
    state.viewerMode = b.dataset.vmode;
    try { localStorage.setItem('blockyard.viewerMode', state.viewerMode); } catch { /* storage refused */ }
    mempoolDetail(true);
    render();
  });
  window.addEventListener('hashchange', () => {
    const p = location.hash.slice(1);
    if (p && p !== `${state.page}${state.xroute ? `/${state.xroute}` : ''}`) setPage(p);
  });

  // The node has to be on the URL. /api/state falls back to app.primary, so
  // selecting the attention node in `state.node` and then fetching without it
  // meant the page still opened on the synced production node -- the picker
  // looked right and the data underneath it was a different daemon.
  await backgroundRefresh();
  const ev = await api('/api/events?limit=200');
  state.events = ev.events ?? [];
  connect();
  setPage(location.hash.slice(1) || 'overview');
}

boot().catch((err) => {
  console.error(err);
  toast(`startup failed: ${err.message}`, 'bad');
});
