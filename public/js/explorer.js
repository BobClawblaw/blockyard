// THE EXPLORER (operator, 2026-09-11: "we need to completely rip off the mempool space block and
// transaction explorers. I want us to be a complete superior replacement for mempool space"; then,
// 2026-11-28: "How do we improve our block explorer to exceed mempool.space in terms of
// presentation and functionality? Do all of it!").
//
// Our own implementation over this node's RPC (server/http/explorer.js) + BlockYard's 3D/2D
// block-space engines, chart kit, and ISO/IEC 18004 QR encoder. Every route lives in the URL:
//   #explorer                                  live mempool→chain timeline + search + latest blocks
//   #explorer/block/<height|hash>[/<page>]     anatomy bars, audit, 3D/2D X-Ray board, filter/sort txs
//   #explorer/tx/<txid>                        mempool ETA/CPFP, heuristics, bidirectional Sankey flow, script/OP_RETURN decoder
//   #explorer/address/<address>[/<page>]       scannable QR, balance history chart, filter/CSV, UTXOs
//   #explorer/pool/<name>                      miner/pool attribution stats & recent blocks
// Pure HTML builders stay importable under node:test; zero inline style attributes (CSP).

import { block3d } from './details3d.js';
import { blockTreemap } from './goggles.js';
import { lineChart, COL } from './charts.js';
import { loadSettings, spaceOptions } from './settings.js';
import { encodeQr, drawQr } from './qr.js';

const X = {
  key: null, data: null, error: null, loading: false, shown: null, bound: false,
  // Interactive view state (preserved across 1 Hz renders without re-fetching)
  blockSort: 'order', blockFilter: 'all',
  xrayMode: '3d', xrayFilter: 'all',
  txDetails: false, addrFilter: 'all',
  compare: null, compareKey: null, compareLoading: false,
  unconfTimer: 0,
};

const RECENT_KEY = 'blockyard.xRecent';
function getRecent() {
  try {
    const arr = JSON.parse(globalThis.localStorage?.getItem(RECENT_KEY) || '[]');
    return Array.isArray(arr) ? arr.slice(0, 6) : [];
  } catch { return []; }
}
function addRecent(item) {
  try {
    const list = getRecent().filter((r) => !(r.type === item.type && r.id === item.id));
    list.unshift({ type: item.type, id: item.id, label: item.label ?? item.id });
    globalThis.localStorage?.setItem(RECENT_KEY, JSON.stringify(list.slice(0, 6)));
  } catch { /* storage refused */ }
}

const decodePart = (x) => { try { return decodeURIComponent(x); } catch { return null; } };
export function parseRoute(r) {
  const parts = String(r ?? '').split('/').filter((x) => x !== '').map(decodePart);
  if (parts.includes(null)) return { kind: 'home' };
  const [kind, id, page] = parts;
  if ((kind === 'block' || kind === 'address') && id) return { kind, id, page: Math.max(0, Math.floor(Number(page) || 0)) };
  if ((kind === 'tx' || kind === 'pool') && id) return { kind, id };
  return { kind: 'home' };
}

const enc = encodeURIComponent;
const mid = (s, a = 14, b = 8) => (String(s).length > a + b + 1 ? `${String(s).slice(0, a)}…${String(s).slice(-b)}` : String(s));
const blockLink = (id, label) => `<a href="#explorer/block/${enc(id)}">${label}</a>`;
const txLink = (fmt, txid, label = null) => `<a class="xmono" href="#explorer/tx/${enc(txid)}">${label ?? fmt.esc(fmt.hash(txid, 8))}</a>`;
const addrLink = (fmt, a, short = false) => `<a class="xmono xaddr" href="#explorer/address/${enc(a)}" title="${fmt.esc(a)}">${fmt.esc(short ? mid(a) : a)}</a>`;
const poolLink = (fmt, name) => (name ? `<a class="xpool-link" href="#explorer/pool/${enc(name)}">${fmt.esc(name)}</a>` : '–');
const sats = (fmt, s) => (s == null ? '–' : `${fmt.num(s)} <small>sats</small>`);
const btcv = (fmt, s) => (s == null ? '–' : `${fmt.btc(s)} <small>BTC</small>`);
const usdOf = (s, usd) => (s == null || !usd ? null : (s / 1e8) * usd);
const dollars = (v) => (v >= 100 ? Math.round(v).toLocaleString('en-US') : v.toFixed(2));
const usdFmt = (v) => (v == null ? '' : `<b class="xusd">$${dollars(v)}</b>`);
const rate = (v) => (v == null ? '–' : `${v >= 10 ? Math.round(v) : v.toFixed(2)} <small>sat/vB</small>`);
const rateNum = (v) => (v == null ? '–' : v === 0 ? '0' : v < 1 ? v.toFixed(2) : v < 10 ? (Number.isInteger(v) ? String(v) : v.toFixed(1)) : String(Math.round(v)));
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const FEAT = { segwit: 'SegWit', taproot: 'Taproot', rbf: 'RBF', consolidation: 'Consolidation', op_return: 'OP_RETURN' };
const feats = (list) => (list ?? []).map((f) => `<span class="xf xf-${f}">${FEAT[f] ?? f}</span>`).join('');
const when = (fmt, t) => (t ? `${new Date(t * 1000).toISOString().replace('T', ' ').slice(0, 16)} <small>UTC</small><span class="xago">${fmt.ago(t * 1000)}</span>` : '–');
const panel = (rows) => `<div class="xpanel">${rows.filter(Boolean).map(([k, v]) => `<div class="xrow"><span class="xk">${k}</span><span class="xv">${v}</span></div>`).join('')}</div>`;
const cards = (left, right) => `<div class="xcards">${panel(left)}${panel(right)}</div>`;
const ICON_COPY = '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="5" y="5" width="9" height="9" rx="1.6"/><path d="M11 3.5V3a1 1 0 0 0-1-1H3a1 1 0 0 0-1 1v7a1 1 0 0 0 1 1h.5"/></svg>';
const ARROW = '<svg class="xico" viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="9.5"/><path d="M5.5 10h8M10 6l4 4-4 4"/></svg>';
const copyBtn = (fmt, v) => `<button type="button" class="xcopy" data-copy="${fmt.esc(v)}" title="copy" aria-label="copy">${ICON_COPY}</button>`;
const hero = (title, sub, pill = '') => `<div class="xhero"><h1>${title}</h1>${sub}<span class="xgrow"></span>${pill}</div>`;
const section = (title, extra = '') => `<div class="xsect"><h2>${title}</h2>${extra}</div>`;
const crumbs = (items) => `<nav class="xcrumbs" aria-label="Breadcrumb">${items.map(([lbl, href], i) => (href && i < items.length - 1 ? `<a href="${href}">${lbl}</a>` : `<span>${lbl}</span>`)).join('<i aria-hidden="true">›</i>')}</nav>`;
const confPill = (fmt, n) => (n > 0 ? `<span class="xpill ok">${plural(fmt.num(n), 'confirmation').replace(/^(\S+) confirmations?$/, (m) => m)}</span>` : n < 0 ? '<span class="xpill warn">Stale — off the best chain</span>' : '<span class="xpill warn">Unconfirmed</span>');
const pager = (base, page, pages) => (pages > 1 ? `<div class="xpager">
  ${page > 0 ? `<a href="#explorer/${base}/${page - 1}">‹ newer</a>` : '<span class="xdim">‹ newer</span>'}
  <span class="xdim">page ${page + 1} of ${pages}</span>
  ${page + 1 < pages ? `<a href="#explorer/${base}/${page + 1}">older ›</a>` : '<span class="xdim">older ›</span>'}</div>` : '');

const skeletonHtml = (kind) => `<div class="xskel" aria-busy="true">
  <div class="xskel-bar lg"></div>
  <div class="xskel-grid"><div class="xskel-card"></div><div class="xskel-card"></div></div>
  <div class="xskel-bar md"></div>
  <div class="xskel-card tall"></div>
  <div class="note tiny faint">asking the node for ${kind}…</div>
</div>`;

/** Render multi-node parity results panel (Core vs bmc). */
export function compareHtml(c, fmt) {
  if (!c) return '';
  if (!c.ok) return `<div class="caveat tiny">${fmt.esc(c.error?.message ?? 'comparison unavailable')}</div>`;
  const badge = c.agreed
    ? '<span class="xpill sm ok">Nodes agree</span>'
    : '<span class="xpill sm warn">Difference / partial answer</span>';
  const rows = (c.nodes ?? []).map((n) => `<tr>
    <td><b>${fmt.esc(n.label ?? n.id)}</b></td>
    <td class="${n.ok ? 'ok' : 'bad'}">${n.ok ? 'answered' : fmt.esc(n.error ?? 'error')}</td>
    <td class="r">${n.ms != null ? `${n.ms} ms` : '–'}</td>
    <td class="r">${c.kind === 'block' ? (n.hash ? fmt.esc(mid(n.hash, 8, 8)) : '–') : (n.confirmations != null ? fmt.num(n.confirmations) + ' conf' : '–')}</td>
    <td class="r">${c.kind === 'block' ? (n.nTx != null ? fmt.num(n.nTx) + ' txs' : '–') : (n.vsize != null ? fmt.num(n.vsize) + ' vB' : '–')}</td>
    <td class="r">${c.kind === 'block' ? (n.totalfee != null ? btcv(fmt, n.totalfee) : '–') : (n.feeSat != null ? sats(fmt, n.feeSat) : '–')}</td>
  </tr>`).join('');
  return `<div class="xcmp-card">
    <div class="xcmp-head"><b>Multi-node parity check</b>${badge}</div>
    <table class="xtable"><thead><tr><th>node</th><th>status</th><th class="r">latency</th><th class="r">${c.kind === 'block' ? 'hash' : 'status'}</th><th class="r">${c.kind === 'block' ? 'txs' : 'size'}</th><th class="r">fee</th></tr></thead><tbody>${rows}</tbody></table>
  </div>`;
}

// ------------------------------------------------------------------ BLOCK PAGE

function blockAnatomyHtml(b, st, fmt) {
  const weight = b.weight ?? null;
  const pct = Array.isArray(st?.feerate_percentiles) ? st.feerate_percentiles : null;
  if (weight == null && !pct) return '';
  let weightBar = '';
  if (weight != null) {
    const cap = 4_000_000;
    const baseW = b.strippedsize != null ? Math.min(weight, b.strippedsize * 4) : weight;
    const witW = Math.max(0, weight - baseW);
    const basePct = Math.min(100, (baseW / cap) * 100);
    const witPct = Math.min(100 - basePct, (witW / cap) * 100);
    const totalPct = Math.min(100, (weight / cap) * 100);
    weightBar = `<div class="xanat-box">
      <div class="xanat-h"><b>Block weight &amp; SegWit composition</b><span class="xmono">${(weight / 1e6).toFixed(2)} / 4.00 MWU (${totalPct.toFixed(1)}%)</span></div>
      <div class="xsegbar" title="Base transaction weight vs. SegWit witness data against the 4 MWU consensus limit">
        <span class="xseg-base" data-w="${basePct.toFixed(2)}"></span>
        <span class="xseg-wit" data-w="${witPct.toFixed(2)}"></span>
      </div>
      <div class="xanat-leg">
        <span><i class="sw base"></i>Base ${b.strippedsize != null ? fmt.bytes(b.strippedsize, 1) : '–'}</span>
        <span><i class="sw wit"></i>Witness ${b.size != null && b.strippedsize != null ? fmt.bytes(Math.max(0, b.size - b.strippedsize), 1) : '–'}</span>
        <span><i class="sw free"></i>Free ${(Math.max(0, cap - weight) / 1e6).toFixed(2)} MWU</span>
      </div>
    </div>`;
  }
  let feeBar = '';
  if (pct || st?.minfeerate != null) {
    const labels = [
      ['min', st?.minfeerate],
      ['p10', pct?.[0]],
      ['p25', pct?.[1]],
      ['p50', pct?.[2]],
      ['p75', pct?.[3]],
      ['p90', pct?.[4]],
      ['max', st?.maxfeerate],
    ].filter(([, v]) => v != null);
    feeBar = `<div class="xanat-box">
      <div class="xanat-h"><b>Fee rate spectrum</b><span class="xdim">sat/vB across block</span></div>
      <div class="xfeepills">${labels.map(([k, v]) => `<span class="xfeepill f${feeBand(v)}"><i>${k}</i><b>${rateNum(v)}</b></span>`).join('')}</div>
    </div>`;
  }
  return `<div class="xanat">${weightBar}${feeBar}</div>`;
}

function blockAuditHtml(a, fmt) {
  if (!a) return '';
  const tone = a.matchPct >= 90 ? 'ok' : a.matchPct >= 70 ? 'warn' : 'bad';
  const feeSign = a.feeDeltaPct > 0 ? '+' : '';
  const unexp = a.unexpected?.length
    ? `<div class="xaudit-list"><span class="xdim">Unexpected / out-of-band (${fmt.num(a.unexpectedCount)}):</span> ${a.unexpected.slice(0, 6).map((id) => txLink(fmt, id)).join(' ')}</div>`
    : '';
  const miss = a.missing?.length
    ? `<div class="xaudit-list"><span class="xdim">Omitted high-fee (${fmt.num(a.missingCount)}):</span> ${a.missing.slice(0, 6).map((t) => `${txLink(fmt, t.txid)} <small class="xdim">(${rateNum(t.rate)} s/vB)</small>`).join(' ')}</div>`
    : '';
  return `<div class="xaudit">
    <div class="xaudit-top">
      <div class="xaudit-score ${tone}"><b>${a.matchPct.toFixed(1)}%</b><span>template match</span></div>
      <div class="xaudit-meta">
        <div class="xaudit-bar"><span class="${tone}" data-w="${Math.min(100, a.matchPct).toFixed(1)}"></span></div>
        <div class="xaudit-facts">
          <span><b>${fmt.num(a.matchedCount)}</b> / ${fmt.num(a.expectedCount)} expected txs mined</span>
          <span><b>${fmt.num(a.unexpectedCount)}</b> unexpected</span>
          <span><b>${fmt.num(a.missingCount)}</b> omitted</span>
          ${a.feeDeltaPct != null ? `<span>fees vs template: <b class="${a.feeDeltaPct >= 0 ? 'xpos' : 'xneg'}">${feeSign}${a.feeDeltaPct.toFixed(1)}%</b></span>` : ''}
        </div>
      </div>
    </div>
    ${unexp}${miss}
  </div>`;
}

export function blockHtml(d, fmt, opts = {}) {
  const b = d.block, st = d.stats ?? {}, usd = d.usd ?? null;
  const pct = Array.isArray(st.feerate_percentiles) ? st.feerate_percentiles : null;
  const prev = b.height > 0 ? `<a class="xnav" href="#explorer/block/${b.height - 1}" title="previous block ([)">‹</a>` : '';
  const next = d.tip != null && b.height < d.tip ? `<a class="xnav" href="#explorer/block/${b.height + 1}" title="next block (])">›</a>` : '';
  const reward = st.subsidy != null && st.totalfee != null ? st.subsidy + st.totalfee : null;
  const poolName = d.pool?.label ?? d.pool?.tag ?? null;
  const left = [
    ['Hash', `<span class="xid sm">${fmt.esc(mid(b.hash, 18, 18))}</span>${copyBtn(fmt, b.hash)}`],
    ['Timestamp', when(fmt, b.time)],
    ['Size', `${fmt.bytes(b.size)} <span class="xdim">· ${b.weight != null ? `${(b.weight / 1e6).toFixed(2)} MWU` : '–'}</span>`],
    ['Transactions', fmt.num(b.nTx)],
    ['Miner', poolName ? poolLink(fmt, poolName) : '–'],
    d.viaPeer ? ['Relayed by', `<span class="xmono">${fmt.esc(d.viaPeer)}</span>`] : null,
    ['Merkle root', `<span class="xmono xdim">${fmt.esc(mid(b.merkleroot ?? '–', 12, 12))}</span>${b.merkleroot ? copyBtn(fmt, b.merkleroot) : ''}`],
  ];
  const right = [
    ['Median fee rate', pct ? rate(pct[2]) : '–'],
    ['Fee span', st.minfeerate != null ? `${rateNum(st.minfeerate)} – ${rateNum(st.maxfeerate)} <small>sat/vB</small>` : '–'],
    ['Total fees', `${btcv(fmt, st.totalfee)}${usdFmt(usdOf(st.totalfee, usd))}`],
    ['Subsidy + fees', `${btcv(fmt, reward)}${usdFmt(usdOf(reward, usd))}`],
    ['Difficulty', `${b.difficulty != null ? fmt.short(b.difficulty) : '–'} <span class="xdim">· nonce ${b.nonce ?? '–'}</span>`],
    ['Version · bits', `<span class="xmono">${fmt.esc(b.versionHex ?? String(b.version ?? '–'))}</span> <span class="xdim">· ${fmt.esc(b.bits ?? '–')}</span>`],
  ];
  const sort = opts.sort ?? d.sort ?? 'order';
  const filter = opts.filter ?? d.filter ?? 'all';
  const xrayMode = opts.xrayMode ?? '3d';
  const xrayFilter = opts.xrayFilter ?? 'all';
  const hasVisual = Array.isArray(d.visual) && d.visual.length > 0;
  const xrayBtns = [
    ['all', 'All'], ['taproot', 'Taproot'], ['segwit', 'SegWit'], ['rbf', 'RBF'], ['op_return', 'OP_RETURN'], ['consolidation', 'Consolidation'],
    ...(d.audit ? [['unexpected', 'Unexpected']] : []),
  ];
  const xrayMatchCount = hasVisual && xrayFilter !== 'all'
    ? d.visual.filter((c) => (xrayFilter === 'unexpected' ? !!c.unexpected : (c.features ?? []).includes(xrayFilter))).length
    : null;
  const xrayCard = hasVisual ? `${section('Block X-Ray', `<span class="xdim">${fmt.num(d.visual.length)} ${d.visualScope === 'block' ? 'mined transactions (template-matched)' : 'transactions on this page'}${xrayMatchCount != null ? ` · <b>${fmt.num(xrayMatchCount)}</b> matching ${FEAT[xrayFilter] ?? xrayFilter}` : ''} · click any stone to inspect</span>`)}
    <div class="xxray-card">
      <div class="xxray-bar">
        <span class="mkgrp">
          <button type="button" class="mkbtn${xrayMode === '3d' ? ' on' : ''}" data-xray-mode="3d">3D</button>
          <button type="button" class="mkbtn${xrayMode === '2d' ? ' on' : ''}" data-xray-mode="2d">2D Goggles</button>
        </span>
        <span class="mkgrp">
          ${xrayBtns.map(([k, l]) => `<button type="button" class="mkbtn${xrayFilter === k ? ' on' : ''}" data-xray-filter="${k}">${l}</button>`).join('')}
        </span>
      </div>
      <div class="treemapwrap xxray-wrap">
        <canvas class="treemap" id="xBlockViz"></canvas>
        <div class="goggles-tip hidden"></div>
      </div>
    </div>` : '';
  const txRows = d.txs.map((t) => (t.missing
    ? `<tr><td>${txLink(fmt, t.txid)}</td><td colspan="6" class="xdim">not decoded</td></tr>`
    : `<tr><td>${txLink(fmt, t.txid)}</td>
      <td class="r">${t.coinbase ? '<span class="xf xf-cb">coinbase</span>' : rate(t.feerate)}</td>
      <td class="r">${t.fee == null ? '–' : sats(fmt, t.fee)}</td>
      <td class="r">${fmt.num(t.vsize)} <small>vB</small></td>
      <td class="r">${btcv(fmt, t.outSat)}</td>
      <td class="r">${t.inCount} → ${t.outCount}</td>
      <td>${feats(t.features)}</td></tr>`)).join('');
  const cmpBtn = opts.multiNode ? `<button type="button" class="btn tiny-btn" data-xcmp="block:${b.height}" title="Compare this block across all configured nodes">compare nodes</button>` : '';
  const filterBar = `<div class="xtx-ctl">
    <span class="mkgrp">
      ${[['all', 'All'], ['taproot', 'Taproot'], ['segwit', 'SegWit'], ['rbf', 'RBF'], ['op_return', 'OP_RETURN'], ['consolidation', 'Consolidation']]
        .map(([k, l]) => `<button type="button" class="mkbtn${filter === k ? ' on' : ''}" data-bfilter="${k}">${l}</button>`).join('')}
    </span>
    <span class="mkgrp">
      ${[['order', 'Block order'], ['feerate', 'Fee rate'], ['fee', 'Fee'], ['value', 'Value'], ['vsize', 'Size']]
        .map(([k, l]) => `<button type="button" class="mkbtn${sort === k ? ' on' : ''}" data-bsort="${k}">${l}</button>`).join('')}
    </span>
  </div>`;
  return `${crumbs([['Explorer', '#explorer'], [`Block #${fmt.num(b.height)}`, null]])}
    ${hero(`Block ${prev}<span class="xh">${fmt.num(b.height)}</span>${next}`, '', `${cmpBtn}${confPill(fmt, b.confirmations)}`)}
    ${opts.compare ? compareHtml(opts.compare, fmt) : ''}
    ${blockAnatomyHtml(b, st, fmt)}
    ${blockAuditHtml(d.audit, fmt)}
    ${cards(left, right)}
    ${xrayCard}
    ${section('Transactions', `<span class="xdim">${fmt.num(b.nTx)} total${filter !== 'all' ? ` · ${fmt.num(d.txs.length)} matching ${FEAT[filter] ?? filter} on this page` : ''}</span>`)}
    ${filterBar}
    <div class="xtablecard"><table class="xtable"><thead><tr><th>transaction</th><th class="r">fee rate</th><th class="r">fee</th><th class="r">size</th><th class="r">value out</th><th class="r">in → out</th><th>features</th></tr></thead><tbody>${txRows || '<tr><td colspan="7" class="xdim">no transactions on this page match this filter</td></tr>'}</tbody></table></div>
    ${pager(`block/${b.height}`, d.page, d.pages)}`;
}

// ------------------------------------------------------------ TRANSACTION PAGE

function mempoolBannerHtml(mp, fmt) {
  if (!mp) return '';
  const proj = mp.projectedBlock === 0 ? 'Next block (in current template)'
    : mp.projectedBlock != null ? `Projected +${mp.projectedBlock} block${mp.projectedBlock > 1 ? 's' : ''}`
      : 'Queued in mempool';
  const deps = (mp.depends ?? []).length
    ? `<div class="xmp-rel"><span class="xdim">Unconfirmed parents (${mp.depends.length}):</span> ${mp.depends.map((id) => txLink(fmt, id)).join(' ')}</div>` : '';
  const kids = (mp.spentby ?? []).length
    ? `<div class="xmp-rel"><span class="xdim">Unconfirmed children (${mp.spentby.length}):</span> ${mp.spentby.map((id) => txLink(fmt, id)).join(' ')}</div>` : '';
  return `<div class="xmp-banner">
    <div class="xmp-top">
      <span class="xmp-proj">${proj}</span>
      ${mp.effectiveFeerate != null ? `<span>effective CPFP rate: <b>${rate(mp.effectiveFeerate)}</b></span>` : ''}
      ${mp.firstSeen ? `<span>first seen: <b>${fmt.ago(mp.firstSeen)}</b></span>` : ''}
      ${mp.bip125Replaceable ? '<span class="xf xf-rbf">BIP125 RBF</span>' : ''}
      ${mp.ancestorCount > 1 ? `<span>package: <b>${mp.ancestorCount} ancestors</b> (${fmt.num(mp.ancestorSize)} vB)</span>` : ''}
      ${mp.descendantCount > 1 ? `<span><b>${mp.descendantCount} descendants</b></span>` : ''}
    </div>
    ${deps}${kids}
  </div>`;
}

function heuristicsHtml(h) {
  if (!h) return '';
  const pills = [];
  if (h.segwitSavingsPct > 0) pills.push(`<span class="xhpill ok" title="Virtual size discount compared to raw byte size">SegWit saves ${h.segwitSavingsPct}% weight</span>`);
  if (h.changeGuess != null) pills.push(`<span class="xhpill info" title="Heuristic based on round payment amounts or script-type match; not certainty">Likely change: output #${h.changeGuess}</span>`);
  if (h.batchPayment) pills.push('<span class="xhpill info" title="Many outputs from few inputs">Batch payment</span>');
  if (h.addressReuse) pills.push('<span class="xhpill warn" title="An output pays back to an input address">Address reuse</span>');
  if (h.dustOutputs > 0) pills.push(`<span class="xhpill warn" title="Outputs at or below 546 sats">${h.dustOutputs} dust output${h.dustOutputs > 1 ? 's' : ''}</span>`);
  if (!pills.length) return '';
  return `<div class="xheur">${pills.join('')}</div>`;
}

export function txHtml(d, fmt, opts = {}) {
  const t = d.tx, usd = d.usd ?? null;
  const showDetails = !!opts.txDetails;
  const inBlock = t.confirmations > 0
    ? (t.height != null ? blockLink(t.height, fmt.num(t.height)) : blockLink(t.blockhash, fmt.esc(fmt.hash(t.blockhash, 8))))
    : null;
  const left = [
    ['Status', inBlock ? `Confirmed in block ${inBlock}` : 'In the mempool (auto-refreshing)'],
    ['Timestamp', when(fmt, t.time)],
    ['Features', feats(t.features) || '<span class="xdim">none</span>'],
    ['Size', `${fmt.num(t.vsize)} <small>vB</small> <span class="xdim">· ${fmt.num(t.size)} B · ${fmt.num(t.weight)} WU</span>`],
    d.viaPeer ? ['Block relayed by', `<span class="xmono">${fmt.esc(d.viaPeer)}</span>`] : null,
  ];
  const right = t.coinbase ? [
    ['Block reward', `${btcv(fmt, t.outSat)}${usdFmt(usdOf(t.outSat, usd))}`],
    ['Fee', '<span class="xdim">none — a coinbase pays the miner</span>'],
    ['Inputs → outputs', `${fmt.num(t.vin.length)} → ${fmt.num(t.vout.length)}`],
    ['Version · locktime', `${t.version ?? '–'} · ${fmt.esc(t.locktimeInfo ?? String(t.locktime ?? 0))}`],
  ] : [
    ['Fee', `${sats(fmt, t.fee)}${usdFmt(usdOf(t.fee, usd))}`],
    ['Fee rate', `${rate(t.feerate)}${d.mempool?.effectiveFeerate != null && d.mempool.effectiveFeerate !== t.feerate ? ` <span class="xdim">· eff ${rate(d.mempool.effectiveFeerate)}</span>` : ''}`],
    ['Total in → out', `${btcv(fmt, t.inSat)} <span class="xdim">→</span> ${btcv(fmt, t.outSat)}`],
    ['Version · locktime', `${t.version ?? '–'} · ${fmt.esc(t.locktimeInfo ?? String(t.locktime ?? 0))}`],
  ];
  const ins = t.vin.map((v, idx) => {
    const det = showDetails ? `<div class="xdet">
      ${v.coinbase ? (v.coinbaseText ? `<div><i>coinbase text</i> <code>${fmt.esc(v.coinbaseText)}</code></div>` : '') + (v.coinbaseHex ? `<div><i>coinbase hex</i> <code class="xbreak">${fmt.esc(v.coinbaseHex)}</code></div>` : '')
        : `<div><i>outpoint</i> <code class="xbreak">${fmt.esc(v.txid ?? '–')}:${v.vout ?? '?'}</code>${v.height != null ? ` · block ${blockLink(v.height, fmt.num(v.height))}` : ''}</div>
          <div><i>type</i> ${fmt.esc(v.type ?? 'unknown')}${v.taprootPath ? ` · <span class="xf xf-taproot">${v.taprootPath}</span>` : ''} · <i>nSequence</i> <code>0x${Number(v.sequence ?? 0).toString(16).padStart(8, '0')}</code></div>
          ${v.scriptSigAsm ? `<div><i>scriptSig</i> <code class="xbreak">${fmt.esc(v.scriptSigAsm)}</code></div>` : ''}
          ${v.witnessCount ? `<div><i>witness (${v.witnessCount})</i> <code class="xbreak">${fmt.esc((v.witnessPreview ?? []).join(' '))}</code></div>` : ''}`}
    </div>` : '';
    return v.coinbase
      ? `<div class="xitem" data-io="in-${idx}"><span class="xico-wrap cb" title="new coins">${ARROW}</span><span class="xlabel"><span class="xf xf-cb">coinbase</span> ${v.coinbaseText ? `<span class="xdim">${fmt.esc(v.coinbaseText.slice(0, 38))}</span>` : 'new coins'}</span><span class="xamt">${btcv(fmt, t.outSat)}</span>${det}</div>`
      : `<div class="xitem" data-io="in-${idx}"><a class="xico-wrap in" href="#explorer/tx/${enc(v.txid)}" title="spends ${fmt.esc(v.txid)}:${v.vout}">${ARROW}</a>`
        + `<span class="xlabel">${v.address ? addrLink(fmt, v.address, true) : `<span class="xdim">${fmt.esc(v.type ?? 'unknown script')}</span>`}</span>`
        + `<span class="xamt">${btcv(fmt, v.value)}</span>${det}</div>`;
  }).join('');
  const shown = Math.min(t.vout.length, d.outputsShown ?? t.vout.length);
  const outs = t.vout.slice(0, shown).map((o, idx) => {
    const opBadge = o.opReturnText ? ` <span class="xopret" title="Decoded OP_RETURN text">${fmt.esc(o.opReturnText.slice(0, 64))}</span>` : '';
    const chgTag = t.heuristics?.changeGuess === o.n ? ' <span class="xchg" title="Heuristic change output">change?</span>' : '';
    const det = showDetails ? `<div class="xdet">
      <div><i>output #${o.n}</i> · <i>type</i> ${fmt.esc(o.type ?? '–')}</div>
      ${o.opReturnText ? `<div><i>OP_RETURN text</i> <code>${fmt.esc(o.opReturnText)}</code></div>` : ''}
      ${o.scriptAsm ? `<div><i>scriptPubKey</i> <code class="xbreak">${fmt.esc(o.scriptAsm)}</code></div>` : ''}
    </div>` : '';
    return `<div class="xitem" data-io="out-${idx}">`
      + `<span class="xlabel">${o.address ? addrLink(fmt, o.address, true) : `<span class="xdim">${o.type === 'nulldata' ? 'OP_RETURN · unspendable' : fmt.esc(o.type ?? '–')}</span>`}${opBadge}${chgTag}</span>`
      + `<span class="xamt">${btcv(fmt, o.value)}</span>`
      + (o.spentBy ? `<a class="xico-wrap out xspent" href="#explorer/tx/${enc(o.spentBy.txid)}" title="spent by ${fmt.esc(o.spentBy.txid)}">${ARROW}</a>`
        : o.type === 'nulldata' ? '<span class="xico-wrap none" title="unspendable"></span>'
          : '<span class="xico-wrap unspent" title="unspent"><i></i></span>')
      + `${det}</div>`;
  }).join('');
  const totUsd = usdOf(t.outSat, usd);
  const cmpBtn = opts.multiNode ? `<button type="button" class="btn tiny-btn" data-xcmp="tx:${t.txid}" title="Compare this transaction across all configured nodes">compare nodes</button>` : '';
  const crumbTrail = [['Explorer', '#explorer']];
  if (t.height != null) crumbTrail.push([`Block #${fmt.num(t.height)}`, `#explorer/block/${t.height}`]);
  else crumbTrail.push(['Mempool', '#mempool']);
  crumbTrail.push([`Tx ${fmt.hash(t.txid, 6)}`, null]);
  return `${crumbs(crumbTrail)}
    ${hero('Transaction', `<span class="xid">${fmt.esc(t.txid)}</span>${copyBtn(fmt, t.txid)}`, `${cmpBtn}${confPill(fmt, t.confirmations)}`)}
    ${opts.compare ? compareHtml(opts.compare, fmt) : ''}
    ${mempoolBannerHtml(d.mempool, fmt)}
    ${heuristicsHtml(t.heuristics)}
    ${cards(left, right)}
    ${section('Flow', `<span class="xdim">${plural(t.vin.length, 'input')} → ${plural(t.vout.length, 'output')} · hover any band or row to highlight</span>`)}
    <div class="xflowcard">${flowSvg(t, fmt)}</div>
    ${section('Inputs &amp; Outputs', `<span class="xgrow"></span><button type="button" class="btn tiny-btn${showDetails ? ' on' : ''}" data-tx-details="1">${showDetails ? 'Hide details' : 'Details (scripts & witness)'}</button><button type="button" class="btn tiny-btn" data-tx-json="1">Copy JSON</button>`)}
    <div class="xiocard">
      <div class="xio2">
        <div class="xiocol"><div class="xiohead">Inputs <span>${fmt.num(t.vin.length)}</span></div>${ins}</div>
        <div class="xiocol"><div class="xiohead">Outputs <span>${fmt.num(t.vout.length)}</span></div>${outs}${shown < t.vout.length ? `<div class="xdim xmore">the first ${fmt.num(shown)} of ${fmt.num(t.vout.length)}</div>` : ''}</div>
      </div>
      <div class="xtotals"><span class="xtot">${t.coinbase ? 'a coinbase: new coins' : `fee ${sats(fmt, t.fee)}`}</span><span class="xtotpill">${btcv(fmt, t.outSat)}${totUsd != null ? `<span class="xtotusd">$${dollars(totUsd)}</span>` : ''}</span></div>
    </div>`;
}

// --------------------------------------------------------------- ADDRESS PAGE

export function addressHtml(d, fmt, opts = {}) {
  const bal = d.balance ?? {}, usd = d.usd ?? null;
  const sent = bal.received != null && bal.balance != null ? bal.received - bal.balance : null;
  const noIndex = d.indexed === false;
  const unknown = '<span class="xdim">not indexed</span>';
  const local = d.source === 'local-index';
  const addrFilter = opts.addrFilter ?? 'all';
  const left = [
    ['Type', fmt.esc(d.type ?? '–')],
    ['Transactions', noIndex ? unknown : fmt.num(d.txCount)],
    ['Unspent outputs', bal.utxos != null ? fmt.num(bal.utxos) : local ? `<span class="xdim">${fmt.esc(d.utxoNote ?? 'not tracked')}</span>` : unknown],
  ];
  const right = [
    ['Balance', bal.balance != null ? `${btcv(fmt, bal.balance)}${usdFmt(usdOf(bal.balance, usd))}` : unknown],
    ['Total received', bal.received != null ? btcv(fmt, bal.received) : unknown],
    ['Total sent', sent != null ? btcv(fmt, sent) : unknown],
  ];
  const filteredTxs = (d.txs ?? []).filter((t) => (addrFilter === 'in' ? t.delta > 0 : addrFilter === 'out' ? t.delta < 0 : true));
  const txRows = filteredTxs.map((t) => (t.missing
    ? `<tr><td>${txLink(fmt, t.txid)}</td><td colspan="3" class="xdim">not decoded</td></tr>`
    : `<tr><td>${txLink(fmt, t.txid)}</td>
      <td>${t.height != null ? blockLink(t.height, fmt.num(t.height)) : '<span class="xdim">mempool</span>'}</td>
      <td class="r ${t.delta > 0 ? 'xpos' : t.delta < 0 ? 'xneg' : ''}">${t.delta > 0 ? '+' : ''}${fmt.btc(t.delta)} <small>BTC</small></td>
      <td class="r">${t.coinbase ? '<span class="xf xf-cb">coinbase</span>' : rate(t.feerate)}</td></tr>`)).join('');
  const hasHistory = Array.isArray(d.history) && d.history.length >= 2;
  const historyCard = hasHistory ? `${section('Balance history', `<span class="xdim">${fmt.num(d.history.length)} checkpoints across confirmed history</span>`)}
    <div class="xchartcard"><canvas class="chart xbalchart" id="xAddrChart"></canvas></div>` : '';
  const addrControls = !noIndex && (d.txs ?? []).length ? `<div class="xtx-ctl">
    <span class="mkgrp">
      ${[['all', 'All'], ['in', 'Received (+)'], ['out', 'Sent (−)']].map(([k, l]) => `<button type="button" class="mkbtn${addrFilter === k ? ' on' : ''}" data-afilter="${k}">${l}</button>`).join('')}
    </span>
    <span class="xgrow"></span>
    <button type="button" class="btn tiny-btn" data-addr-csv="1">Export CSV</button>
  </div>` : '';
  return `${crumbs([['Explorer', '#explorer'], [`Address ${mid(d.address, 10, 8)}`, null]])}
    <div class="xaddr-hero">
      <div class="xaddr-head">
        ${hero('Address', `<span class="xid">${fmt.esc(d.address)}</span>${copyBtn(fmt, d.address)}`)}
        ${cards(left, right)}
      </div>
      <div class="xqr-box" title="Scan Bitcoin address QR"><canvas class="xqr" id="xAddrQr" data-qr="bitcoin:${fmt.esc(d.address)}"></canvas><span>scan address</span></div>
    </div>
    ${historyCard}
    ${section('Transactions', '<span class="xdim">newest first</span>')}
    ${addrControls}
    ${local && d.index.stale ? `<div class="caveat bad tiny"><b>The address index has stopped following the chain.</b> ${fmt.esc(d.index.stale)}</div>` : ''}
    ${local && d.index.postTip ? `<div class="caveat tiny"><b>${fmt.num(d.index.postTip)} transaction${d.index.postTip === 1 ? '' : 's'} in blocks the node no longer has</b> are left out of the figures: the chain reorganised and the index is catching up.</div>` : ''}
    ${local ? `<div class="note tiny">From the local address index, complete through block ${blockLink(d.index.tip, fmt.num(d.index.tip))}${d.index.behind ? ` — <b>${fmt.num(d.index.behind)} newer block${d.index.behind === 1 ? '' : 's'} not yet included</b>${d.index.following ? ', catching up' : ''}` : ''}. Unconfirmed transactions are not included. Received and sent add up each transaction's net effect on this address.</div>` : ''}
    ${noIndex && d.indexBuilding ? `<div class="note tiny"><b>The address index is being built</b>: ${fmt.esc(d.indexBuilding.phase ?? 'starting')}${d.indexBuilding.total ? ` ${fmt.num(d.indexBuilding.done)} of ${fmt.num(d.indexBuilding.total)} (${Math.round((100 * d.indexBuilding.done) / d.indexBuilding.total)}%)` : ''}${d.indexBuilding.rows ? `, ${fmt.num(d.indexBuilding.rows)} rows so far` : ''}${d.indexBuilding.eta ? `, about ${fmt.esc(d.indexBuilding.eta)} left` : ''}. The Overview shows its progress, and a notification says when it is done; this page fills in then.</div>` : ''}
    ${noIndex && !d.indexBuilding ? `<div class="note tiny">This node keeps <b>no address index</b>, so an address's balance and history have no source here — the address above is confirmed valid and nothing more is claimed. Bitcoin Core has never had <span class="mono">getaddressbalance</span> or <span class="mono">getaddresstxids</span>; they belong to insight-style forks. Transaction and block lookups are unaffected: those use the node's <span class="mono">txindex</span>, which is synced.</div>` : ''}
    <div class="xtablecard"><table class="xtable"><thead><tr><th>transaction</th><th>block</th><th class="r">change</th><th class="r">fee rate</th></tr></thead><tbody>${txRows || `<tr><td colspan="4" class="xdim">${noIndex ? 'no address index on this node — history cannot be listed' : 'no transactions match'}</td></tr>`}</tbody></table></div>
    ${noIndex ? '' : pager(`address/${enc(d.address)}`, d.page, d.pages)}
    ${Array.isArray(d.utxos) ? `${section('Unspent outputs', `<span class="xdim">${fmt.num(d.utxos.length)} · as the node's UTXO set has them, less what the mempool already spends</span>`)}
    <div class="xtablecard"><table class="xtable"><thead><tr><th>output</th><th>block</th><th class="r">value</th></tr></thead><tbody>${d.utxos.length
    ? d.utxos.map((u) => `<tr><td>${txLink(fmt, u.txid)}<span class="xdim">:${u.n}</span></td><td>${u.height != null ? blockLink(u.height, fmt.num(u.height)) : '<span class="xdim">–</span>'}</td><td class="r">${fmt.btc(u.value)} <small>BTC</small></td></tr>`).join('')
    : '<tr><td colspan="3" class="xdim">nothing unspent</td></tr>'}</tbody></table></div>` : ''}`;
}

// ------------------------------------------------------------------ POOL PAGE

export function poolHtml(d, fmt) {
  const p = d.pool ?? {}, usd = d.usd ?? null;
  const left = [
    ['Blocks in window', `${fmt.num(p.blocks)} <span class="xdim">of ${fmt.num(p.windowBlocks)}</span>`],
    ['Observed share', p.sharePct != null ? `${p.sharePct}%` : '–'],
    ['Coinbase tags', (p.tags ?? []).length ? p.tags.map((t) => `<code class="xtag">${fmt.esc(t)}</code>`).join(' ') : '–'],
  ];
  const right = [
    ['Total fees earned', `${btcv(fmt, p.totalFeeSat)}${usdFmt(usdOf(p.totalFeeSat, usd))}`],
    ['Average fee / block', p.avgFeeSat != null ? btcv(fmt, p.avgFeeSat) : '–'],
    ['Avg weight · median rate', `${p.avgWeight != null ? `${(p.avgWeight / 1e6).toFixed(2)} MWU` : '–'} · ${p.avgMedianFeerate != null ? rate(p.avgMedianFeerate) : '–'}`],
  ];
  const rows = (d.recent ?? []).map((b) => `<tr>
    <td>${blockLink(b.height, fmt.num(b.height))}</td>
    <td>${b.time ? fmt.ago(b.time * 1000) : '–'}</td>
    <td class="r">${fmt.num(b.txs)}</td>
    <td class="r">${b.weight != null ? `${(b.weight / 1e6).toFixed(2)} <small>MWU</small>` : '–'}</td>
    <td class="r">${b.totalfee != null ? btcv(fmt, b.totalfee) : '–'}</td>
    <td class="r">${b.medianFeerate != null ? rate(b.medianFeerate) : '–'}</td>
    <td class="xmono xdim">${fmt.esc(b.tag ?? '–')}</td>
  </tr>`).join('');
  return `${crumbs([['Explorer', '#explorer'], [`Pool · ${p.name}`, null]])}
    ${hero(fmt.esc(p.name), '', `<span class="xpill ok">${p.sharePct != null ? `${p.sharePct}% share` : `${fmt.num(p.blocks)} blocks`}</span>`)}
    ${cards(left, right)}
    ${section('Recent blocks', `<span class="xdim">${fmt.num(d.recent?.length ?? 0)} attributed blocks</span>`)}
    <div class="xtablecard"><table class="xtable"><thead><tr><th>height</th><th>mined</th><th class="r">transactions</th><th class="r">weight</th><th class="r">fees</th><th class="r">median rate</th><th>coinbase tag</th></tr></thead><tbody>${rows || '<tr><td colspan="7" class="xdim">no blocks</td></tr>'}</tbody></table></div>`;
}

// ------------------------------------------------------------------ HOME PAGE

export const feeBand = (r) => (r == null ? 0 : r < 2 ? 1 : r < 4 ? 2 : r < 8 ? 3 : r < 16 ? 4 : r < 32 ? 5 : r < 64 ? 6 : 7);

export function homeHtml(s, fmt, opts = {}) {
  const recent = s?.blocks?.recent ?? [];
  const pools = new Map((s?.attribution?.recent ?? []).map((r) => [r.height, r.poolLabel ?? r.tagText ?? null]));
  const med = (b) => (Array.isArray(b.p) ? b.p[2] : b.avgFeerate ?? null);
  const tipH = s?.tip?.height ?? recent[0]?.height ?? null;
  const nb = opts.nextBlock ?? s?.nextBlock ?? null;
  const projected = Array.isArray(s?.projected) ? s.projected.slice(0, 2).reverse() : [];
  // Pending cubes on the left: projected +2, +1 and live block being built
  const pendingCubes = [
    ...projected.map((p, i) => {
      const n = projected.length - i;
      return `<a class="xblk xblk-pend f${feeBand(p.medianRate ?? p.minRate)}" href="#space" title="Projected mempool block +${n}">
        <span class="xblk-h">+${n}</span>
        <span class="xblk-face"><b>~${rateNum(p.medianRate ?? p.minRate)} sat/vB</b><small>${p.minRate != null ? `${rateNum(p.minRate)} – ${rateNum(p.maxRate)} sat/vB` : ''}</small><em>${p.txCount != null ? `${fmt.num(p.txCount)} tx` : '–'}</em><small>${p.feeSat != null ? `${(p.feeSat / 1e8).toFixed(4)} BTC` : ''}</small><small>in ~${n * 10} min</small></span>
        <span class="xblk-pool">projected</span></a>`;
    }),
    nb && !nb.unavailable ? `<a class="xblk xblk-next f${feeBand(nb.medianFeerate ?? nb.minFeerate)}" href="#space" title="Block currently being assembled from the mempool">
      <span class="xblk-h">${tipH != null ? `#${fmt.num(tipH + 1)}` : 'Next'}</span>
      <span class="xblk-face"><b>~${rateNum(nb.medianFeerate ?? nb.minFeerate)} sat/vB</b><small>${nb.weightPct != null ? `${nb.weightPct.toFixed(1)}% full` : 'assembling'}</small><em>${nb.txCount != null ? `${fmt.num(nb.txCount)} tx` : '–'}</em><small>${nb.totalFeeSat != null ? `${(nb.totalFeeSat / 1e8).toFixed(4)} BTC` : ''}</small><small>being built</small></span>
      <span class="xblk-pool">mempool</span></a>` : '',
  ].filter(Boolean).join('');
  const divider = pendingCubes ? '<div class="xblk-div" aria-hidden="true"><span></span><b>⇄</b><span></span></div>' : '';
  const cubes = recent.slice(0, 8).map((b) => {
    const pName = pools.get(b.height) ?? '';
    return `<div class="xblk-wrap"><a class="xblk f${feeBand(med(b))}" href="#explorer/block/${b.height}">
      <span class="xblk-h">${fmt.num(b.height)}</span>
      <span class="xblk-face"><b>~${rateNum(med(b))} sat/vB</b>${Array.isArray(b.p) ? `<small>${rateNum(b.p[0])} – ${rateNum(b.p[4])} sat/vB</small>` : '<small></small>'}<em>${b.size != null ? fmt.bytes(b.size, 1) : '–'}</em><small>${fmt.num(b.txs)} transactions</small><small>${b.time ? fmt.ago(b.time * 1000) : ''}</small></span>
    </a>${pName ? `<a class="xblk-pool" href="#explorer/pool/${enc(pName)}">${fmt.esc(pName)}</a>` : ''}</div>`;
  }).join('');
  const rows = recent.slice(0, 15).map((b) => {
    const pName = pools.get(b.height) ?? null;
    return `<tr><td>${blockLink(b.height, fmt.num(b.height))}</td>
      <td>${b.time ? fmt.ago(b.time * 1000) : '–'}</td><td>${pName ? poolLink(fmt, pName) : '–'}</td>
      <td class="r">${fmt.num(b.txs)}</td><td class="r">${b.weight != null ? `${(b.weight / 1e6).toFixed(2)} <small>MWU</small>` : '–'}</td>
      <td class="r">${b.totalfee != null ? btcv(fmt, b.totalfee) : '–'}</td></tr>`;
  }).join('');
  const recents = opts.recentSearches ?? [];
  const quickBar = `<div class="xquick">
    <span class="xdim">Jump:</span>
    ${tipH != null ? `<a class="xqpill" href="#explorer/block/${tipH}">Tip #${fmt.num(tipH)}</a>` : ''}
    <a class="xqpill" href="#explorer/block/0">Genesis</a>
    <a class="xqpill" href="#explorer/block/840000">Halving #4</a>
    <a class="xqpill" href="#explorer/block/709632">Taproot</a>
    ${recents.length ? `<span class="xdim xqsep">Recent:</span>${recents.map((r) => `<a class="xqpill" href="#explorer/${enc(r.type)}/${enc(r.id)}">${fmt.esc(r.label)}</a>`).join('')}` : ''}
    <span class="xgrow"></span>
    <span class="xdim tiny"><kbd>/</kbd> search</span>
  </div>`;
  return `${quickBar}
    ${hero('Latest blocks', '')}
    <div class="xblocks">${pendingCubes}${divider}${cubes}</div>
    <div class="xtablecard"><table class="xtable"><thead><tr><th>height</th><th>mined</th><th>pool</th><th class="r">transactions</th><th class="r">weight</th><th class="r">fees</th></tr></thead><tbody>${rows || '<tr><td colspan="6" class="xdim">no blocks seen yet</td></tr>'}</tbody></table></div>`;
}

export function errorHtml(d, fmt) {
  return `<div class="caveat bad"><b>${fmt.esc(d?.error?.message ?? 'the node refused')}</b>${d?.hint ? `<div class="tiny">${fmt.esc(d.hint)}</div>` : ''}</div>`;
}

// ------------------------------------------------------------------ BROWSER INTERACTIONS

function copyText(text) {
  if (globalThis.navigator?.clipboard && globalThis.isSecureContext) return navigator.clipboard.writeText(text);
  return new Promise((resolve, reject) => {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.className = 'xclip';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand?.('copy');
    ta.remove();
    if (ok) resolve(); else reject(new Error('copy refused'));
  });
}

function downloadCsv(filename, rows) {
  const csv = rows.map((r) => r.map((v) => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',')).join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function paintBlockViz(body, d) {
  const cv = body.querySelector('#xBlockViz');
  if (!cv || !Array.isArray(d?.visual) || !d.visual.length) return;
  const f = X.xrayFilter;
  const cells = d.visual.map((c) => {
    const match = f === 'all' ? true : f === 'unexpected' ? !!c.unexpected : (c.features ?? []).includes(f);
    return {
      txid: c.txid,
      vbytes: Math.max(1, c.vbytes),
      rate: match ? (c.rate ?? 0) : 0.05,
      dim: !match,
      label: `${c.txid.slice(0, 12)}… · ${rateNum(c.rate)} sat/vB · ${c.vbytes} vB${c.features?.length ? ` · ${c.features.join(', ')}` : ''}`,
    };
  });
  const totalVsize = cells.reduce((a, c) => a + c.vbytes, 0);
  const wl = d.visualScope === 'block' ? Math.max(4_000_000, totalVsize * 4) : Math.max(4000, totalVsize * 4);
  if (X.xrayMode === '2d') {
    blockTreemap(cv, { cells, totalVbytes: totalVsize }, { remainingWeight: 0 }, { weightLimit: wl });
  } else {
    block3d(cv, { cells, totalVsize }, null, { ...spaceOptions(loadSettings()), idleFx: false, weightLimit: wl });
  }
}

function paintAddressWidgets(body, d, fmt) {
  const qrc = body.querySelector('#xAddrQr');
  if (qrc && d?.address) {
    try { drawQr(qrc, encodeQr(`bitcoin:${d.address}`), { scale: 4, quiet: 3 }); } catch { /* ignore */ }
  }
  const ch = body.querySelector('#xAddrChart');
  if (ch && Array.isArray(d?.history) && d.history.length >= 2) {
    const pts = d.history.map((p) => ({ t: p.height, v: p.balance / 1e8 }));
    lineChart(ch, [{ label: 'balance (BTC)', color: COL.accent, points: pts, area: true }], {
      fmtX: (h) => `#${Math.round(h).toLocaleString('en-US')}`,
      fmtTipX: (h) => `block #${Math.round(h).toLocaleString('en-US')}`,
      fmtY: (v) => (v >= 10 ? v.toFixed(1) : v.toFixed(4)),
      fmtTip: (v) => `${v.toFixed(8)} BTC`,
      legend: false,
    });
  }
}

function bindSearch(h) {
  if (X.bound) return;
  const form = document.getElementById('xSearch');
  const input = document.getElementById('xQuery');
  const body = document.getElementById('xBody');
  if (!form || !input) return;
  X.bound = true;
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const q = input.value.trim();
    if (!q) return;
    const node = h.state.node ? `&node=${enc(h.state.node)}` : '';
    try {
      const d = await h.api(`/api/x/search?q=${enc(q)}${node}`);
      if (d.ok) {
        addRecent({ type: d.type, id: d.id, label: d.type === 'block' ? `#${d.id}` : d.type === 'pool' ? d.id : mid(d.id, 6, 4) });
        location.hash = `#explorer/${d.type}/${enc(d.id)}`;
        input.value = '';
      } else h.toast?.(d.error?.message ?? 'nothing found', 'bad');
    } catch (err) { h.toast?.(err.message, 'bad'); }
  });
  body?.addEventListener('click', (e) => {
    const btn = e.target.closest?.('[data-copy]');
    if (btn) {
      copyText(btn.dataset.copy)
        .then(() => { btn.classList.add('done'); setTimeout(() => btn.classList.remove('done'), 1200); h.toast?.('copied', 'ok'); })
        .catch(() => h.toast?.('the browser refused to copy', 'bad'));
      return;
    }
    const bsort = e.target.closest?.('[data-bsort]');
    if (bsort) { X.blockSort = bsort.dataset.bsort; X.key = null; h.render(); return; }
    const bfilter = e.target.closest?.('[data-bfilter]');
    if (bfilter) { X.blockFilter = bfilter.dataset.bfilter; X.key = null; h.render(); return; }
    const xmode = e.target.closest?.('[data-xray-mode]');
    if (xmode) { X.xrayMode = xmode.dataset.xrayMode; X.shown = null; h.render(); return; }
    const xfilt = e.target.closest?.('[data-xray-filter]');
    if (xfilt) { X.xrayFilter = xfilt.dataset.xrayFilter; X.shown = null; h.render(); return; }
    const txDet = e.target.closest?.('[data-tx-details]');
    if (txDet) { X.txDetails = !X.txDetails; X.shown = null; h.render(); return; }
    const txJson = e.target.closest?.('[data-tx-json]');
    if (txJson && X.data?.tx) {
      copyText(JSON.stringify(X.data.tx, null, 2))
        .then(() => h.toast?.('transaction JSON copied', 'ok'))
        .catch(() => h.toast?.('the browser refused to copy', 'bad'));
      return;
    }
    const af = e.target.closest?.('[data-afilter]');
    if (af) { X.addrFilter = af.dataset.afilter; X.shown = null; h.render(); return; }
    const csvBtn = e.target.closest?.('[data-addr-csv]');
    if (csvBtn && X.data?.txs) {
      const rows = [['txid', 'height', 'delta_btc', 'feerate_sat_vb'], ...X.data.txs.map((t) => [t.txid, t.height ?? 'mempool', t.delta != null ? (t.delta / 1e8).toFixed(8) : '', t.feerate ?? ''])];
      downloadCsv(`${X.data.address}.csv`, rows);
      h.toast?.('exported CSV', 'ok');
      return;
    }
    const cmp = e.target.closest?.('[data-xcmp]');
    if (cmp && !X.compareLoading) {
      const [kind, id] = cmp.dataset.xcmp.split(':');
      X.compareLoading = true;
      h.api(`/api/x/compare?kind=${enc(kind)}&id=${enc(id)}`)
        .then((res) => { X.compare = res; X.compareKey = X.key; X.shown = null; h.render(); })
        .catch((err) => h.toast?.(err.message, 'bad'))
        .finally(() => { X.compareLoading = false; });
    }
  });
  // Bidirectional hover sync between Sankey flow bands and Input/Output rows
  const setHover = (io, on) => {
    if (!io) return;
    body?.querySelectorAll?.(`[data-io="${io}"]`)?.forEach((el) => el.classList.toggle('xhl', on));
  };
  body?.addEventListener('pointerover', (e) => {
    const el = e.target.closest?.('[data-io]');
    if (el) setHover(el.dataset.io, true);
  });
  body?.addEventListener('pointerout', (e) => {
    const el = e.target.closest?.('[data-io]');
    if (el) setHover(el.dataset.io, false);
  });
  // Keyboard ergonomics on Explorer: '/' focuses search, '[' and ']' step prev/next block
  if (typeof document?.addEventListener === 'function') {
    document.addEventListener('keydown', (e) => {
      if (h.state.page !== 'explorer') return;
      const tag = document.activeElement?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
        if (e.key === 'Escape') document.activeElement.blur();
        return;
      }
      if (e.key === '/' && !e.metaKey && !e.ctrlKey) { e.preventDefault(); input.focus(); input.select(); }
      else if (e.key === '[' || e.key === ']') {
        const navs = [...(body?.querySelectorAll?.('.xhero a.xnav') ?? [])];
        const target = e.key === '[' ? navs.find((a) => a.textContent.trim() === '‹') : navs.find((a) => a.textContent.trim() === '›');
        if (target) { e.preventDefault(); location.hash = target.getAttribute('href'); }
      }
    });
  }
}

async function load(route, key, h) {
  X.loading = true; X.key = key; X.data = null; X.error = null;
  if (X.compareKey !== key) { X.compare = null; X.compareKey = null; }
  const node = h.state.node ? `&node=${enc(h.state.node)}` : '';
  const url = route.kind === 'block' ? `/api/x/block?id=${enc(route.id)}&page=${route.page}&sort=${enc(X.blockSort)}&filter=${enc(X.blockFilter)}${node}`
    : route.kind === 'tx' ? `/api/x/tx?txid=${enc(route.id)}${node}`
      : route.kind === 'pool' ? `/api/x/pool?name=${enc(route.id)}${node}`
        : `/api/x/address?addr=${enc(route.id)}&page=${route.page}${node}`;
  try {
    const d = await h.api(url);
    if (X.key !== key) return;
    if (d.ok) X.data = d; else X.error = d;
  } catch (err) {
    if (X.key === key) X.error = { error: { message: err.message } };
  } finally {
    if (X.key === key) X.loading = false;
    h.render();
  }
}

export function renderExplorer(s, state, h) {
  const body = document.getElementById('xBody');
  if (!body) return;
  bindSearch(h);
  const route = parseRoute(state.xroute);
  const key = `${route.kind}|${route.id ?? ''}|${route.page ?? 0}|${state.node ?? ''}|${route.kind === 'block' ? `${X.blockSort}:${X.blockFilter}` : ''}`;
  if (route.kind !== 'home' && X.key !== key && !(X.loading && X.key === key)) {
    X.addrFilter = 'all';
    load(route, key, h);
  }
  // Auto-refresh an unconfirmed transaction every 10s so it transitions to Confirmed live
  if (route.kind === 'tx' && X.key === key && X.data?.tx?.confirmations === 0 && !X.loading) {
    const now = Date.now();
    if (now - X.unconfTimer > 10_000) { X.unconfTimer = now; load(route, key, h); }
  }
  const fmt = h.fmt;
  const multiNode = (state.nodes?.length ?? 0) > 1;
  const compare = X.compareKey === key ? X.compare : null;
  const html = route.kind === 'home' ? homeHtml(s, fmt, { nextBlock: state.nextBlock, recentSearches: getRecent() })
    : X.key === key && X.data ? (
      route.kind === 'block' ? blockHtml(X.data, fmt, { sort: X.blockSort, filter: X.blockFilter, xrayMode: X.xrayMode, xrayFilter: X.xrayFilter, multiNode, compare })
        : route.kind === 'tx' ? txHtml(X.data, fmt, { txDetails: X.txDetails, multiNode, compare })
          : route.kind === 'pool' ? poolHtml(X.data, fmt)
            : addressHtml(X.data, fmt, { addrFilter: X.addrFilter })
    )
      : X.key === key && X.error ? errorHtml(X.error, fmt)
        : skeletonHtml(route.kind);
  if (html !== X.shown) {
    body.innerHTML = html;
    X.shown = html;
    h.applyDataSizes?.(body);
    if (route.kind === 'block' && X.data) paintBlockViz(body, X.data);
    if (route.kind === 'address' && X.data) paintAddressWidgets(body, X.data, fmt);
  }
}

// ------------------------------------------------------------------ SANKEY FLOW

export const FLOW_MAX = 24;
const r1 = (v) => Math.round(v * 10) / 10;

function flowDefs(W) {
  const g = (id, stops, x1 = 0, x2 = W) => `<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${x1}" y1="0" x2="${x2}" y2="0">${stops.map(([o, c, a = 1]) => `<stop offset="${o}" stop-color="${c}" stop-opacity="${a}"/>`).join('')}</linearGradient>`;
  return `<defs>${[
    g('xg-flow', [[0, '#3b1a78', 0.25], [0.06, '#8f3cf2'], [0.3, '#6a4cf6'], [0.5, '#1d8fff'], [0.7, '#6a4cf6'], [0.94, '#9a45f5'], [1, '#b56cff']]),
    g('xg-cb', [[0, '#6b4a00', 0.3], [0.06, '#f5b400'], [0.3, '#e0913a'], [0.5, '#1d8fff']]),
    g('xg-nul', [[0.5, '#1d8fff'], [0.75, '#6c7686'], [1, '#8a93a1']]),
    g('xg-more', [[0, '#39414d', 0.3], [0.08, '#6c7686'], [0.5, '#1d8fff'], [0.92, '#6c7686'], [1, '#8a93a1']]),
    g('xg-fee', [[0, '#1d8fff'], [0.45, '#ffb13d'], [1, '#ffb13d', 0]], W / 2, W * 0.97),
  ].join('')}</defs>`;
}

export function flowSvg(t, fmt, W = 1000) {
  const fold = (items) => (items.length <= FLOW_MAX ? items : [...items.slice(0, FLOW_MAX - 1), {
    kind: 'more', value: items.slice(FLOW_MAX - 1).reduce((a, x) => a + (x.value ?? 0), 0),
    title: `${fmt.num(items.length - FLOW_MAX + 1)} more`,
    short: `+${fmt.num(items.length - FLOW_MAX + 1)} more`,
  }]);
  const left = fold(t.vin.map((v, idx) => (v.coinbase
    ? { kind: 'cb', io: `in-${idx}`, value: t.outSat, title: 'coinbase: the subsidy and the block\'s fees', short: `coinbase · ${fmt.btc(t.outSat)}` }
    : { kind: 'in', io: `in-${idx}`, value: v.value, href: `#explorer/tx/${enc(v.txid)}`, title: `${v.address ?? v.type ?? 'input'} · ${fmt.btc(v.value)} BTC`, short: `${v.address ? mid(v.address, 6, 4) : (v.type ?? 'input')} · ${v.value != null ? (v.value / 1e8).toFixed(4) : '–'}` })));
  const right = fold(t.vout.map((o, idx) => ({
    kind: o.type === 'nulldata' ? 'nul' : 'out', io: `out-${idx}`, value: o.value,
    href: o.address ? `#explorer/address/${enc(o.address)}` : null,
    title: `${o.address ?? (o.type === 'nulldata' ? 'OP_RETURN' : o.type ?? 'output')} · ${fmt.btc(o.value)} BTC`,
    short: `${o.address ? mid(o.address, 6, 4) : (o.type === 'nulldata' ? 'OP_RETURN' : o.type ?? 'out')} · ${o.value != null ? (o.value / 1e8).toFixed(4) : '–'}`,
  })));
  const fee = !t.coinbase && t.fee > 0 ? { kind: 'fee', value: t.fee, title: `fee · ${fmt.num(t.fee)} sat`, short: `fee ${fmt.num(t.fee)} sat` } : null;

  const T = 150, MIN = 2, GAP = 14, PAD = 16;
  const known = [...left, ...right].every((x) => Number.isFinite(x.value));
  const total = known ? Math.max(1, left.reduce((a, x) => a + x.value, 0), right.reduce((a, x) => a + x.value, 0) + (fee?.value ?? 0)) : 1;
  const thick = (x, n) => Math.max(MIN, known ? (x.value / total) * T : T / n);
  const sum = (xs) => xs.reduce((a, x) => a + x.h, 0);
  const L0 = left.map((x) => ({ ...x, h: thick(x, left.length) }));
  const R0 = right.map((x) => ({ ...x, h: thick(x, right.length) }));
  const F0 = fee ? { ...fee, h: Math.max(1.5, known ? (fee.value / total) * T : 2) } : null;

  const sumL0 = sum(L0), sumR0 = sum(R0) + (F0?.h ?? 0);
  const trunk = Math.max(sumL0, sumR0);
  const kL = sumL0 > 0 ? trunk / sumL0 : 1, kR = sumR0 > 0 ? trunk / sumR0 : 1;
  const L = L0.map((x) => ({ ...x, h: x.h * kL }));
  const Rt = R0.map((x) => ({ ...x, h: x.h * kR }));
  const F = F0 ? { ...F0, h: F0.h * kR } : null;
  const span = (xs) => sum(xs) + GAP * Math.max(0, xs.length - 1);
  const feeRoom = F ? F.h + GAP * 2 : 0;
  const H = Math.ceil(Math.max(span(L), span(Rt) + feeRoom, T + 40) + PAD * 2);

  const xm = W / 2, xb = W * 0.44, xa = W * 0.17, xb2 = W * 0.56, xa2 = W * 0.83;
  const cxL = (xa + xb) / 2, cxR = (xb2 + xa2) / 2;
  const band = (x, d, fill, lbl = '') => {
    const ioAttr = x.io ? ` data-io="${x.io}"` : '';
    const path = `<path class="xb-${x.kind}" d="${d}" fill="${fill}"${ioAttr}><title>${fmt.esc(x.title)}</title></path>${lbl}`;
    return x.href ? `<a href="${x.href}">${path}</a>` : path;
  };
  const fillOf = (k) => (k === 'cb' ? 'url(#xg-cb)' : k === 'nul' ? 'url(#xg-nul)' : k === 'more' ? 'url(#xg-more)' : 'url(#xg-flow)');

  let y = (H - span(L)) / 2, c = (H - trunk) / 2;
  const ins = L.map((x) => {
    const n = Math.min(14, x.h / 2 + 3);
    const d = `M0 ${r1(y)}L${r1(xa)} ${r1(y)}C${r1(cxL)} ${r1(y)} ${r1(cxL)} ${r1(c)} ${r1(xb)} ${r1(c)}L${r1(xm)} ${r1(c)}`
      + `L${r1(xm)} ${r1(c + x.h)}L${r1(xb)} ${r1(c + x.h)}C${r1(cxL)} ${r1(c + x.h)} ${r1(cxL)} ${r1(y + x.h)} ${r1(xa)} ${r1(y + x.h)}`
      + `L0 ${r1(y + x.h)}L${r1(n)} ${r1(y + x.h / 2)}Z`;
    const lbl = x.h >= 16 && x.short ? `<text class="xflow-lbl" x="${r1(n + 10)}" y="${r1(y + x.h / 2 + 3.5)}">${fmt.esc(x.short)}</text>` : '';
    y += x.h + GAP; c += x.h;
    return band(x, d, fillOf(x.kind), lbl);
  }).join('');

  let cr = (H - trunk) / 2;
  let feePath = '';
  if (F) {
    const top = PAD, xe = W * 0.97;
    const d = `M${r1(xm)} ${r1(cr)}L${r1(xb2)} ${r1(cr)}C${r1(W * 0.7)} ${r1(cr)} ${r1(W * 0.72)} ${r1(top)} ${r1(xe)} ${r1(top)}`
      + `L${r1(xe)} ${r1(top + F.h)}C${r1(W * 0.72)} ${r1(top + F.h)} ${r1(W * 0.7)} ${r1(cr + F.h)} ${r1(xb2)} ${r1(cr + F.h)}L${r1(xm)} ${r1(cr + F.h)}Z`;
    feePath = band(F, d, 'url(#xg-fee)');
    cr += F.h;
  }
  let yr = PAD + feeRoom + ((H - PAD * 2 - feeRoom) - span(Rt)) / 2;
  const outs = Rt.map((x) => {
    const tip = Math.min(22, x.h / 2 + 4);
    const d = `M${r1(xm)} ${r1(cr)}L${r1(xb2)} ${r1(cr)}C${r1(cxR)} ${r1(cr)} ${r1(cxR)} ${r1(yr)} ${r1(xa2)} ${r1(yr)}`
      + `L${r1(W - tip)} ${r1(yr)}L${r1(W)} ${r1(yr + x.h / 2)}L${r1(W - tip)} ${r1(yr + x.h)}L${r1(xa2)} ${r1(yr + x.h)}`
      + `C${r1(cxR)} ${r1(yr + x.h)} ${r1(cxR)} ${r1(cr + x.h)} ${r1(xb2)} ${r1(cr + x.h)}L${r1(xm)} ${r1(cr + x.h)}Z`;
    const lbl = x.h >= 16 && x.short ? `<text class="xflow-lbl r" x="${r1(W - tip - 8)}" y="${r1(yr + x.h / 2 + 3.5)}" text-anchor="end">${fmt.esc(x.short)}</text>` : '';
    yr += x.h + GAP; cr += x.h;
    return band(x, d, fillOf(x.kind), lbl);
  }).join('');

  return `<svg class="xflow" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" height="${H}" role="img" aria-label="${fmt.esc(`${t.vin.length} inputs to ${t.vout.length} outputs`)}">`
    + `${flowDefs(W)}${ins}${feePath}${outs}</svg>`;
}
