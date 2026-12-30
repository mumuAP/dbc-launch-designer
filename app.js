import * as E from './engine.js';
import * as SDK from './vendor/dbc-sdk.js';

const $ = (id) => document.getElementById(id);
const EXAMPLES = [
  'fair launch for my community, raise ~80 SOL, stop snipers, migrate to DAMM v2',
  '社区公平发射，募集大约80 SOL，防止狙击手，迁移到 DAMM v2',
  'album launch for indie musicians, raise 20000 USDC, linear fee over 5 minutes',
  'degen launch, steep curve, 50 SOL, exponential, cliff fee 80%',
];

let state = { params: { ...E.DEFAULTS }, reasons: {}, goalParams: null, built: null, model: null };
let exportTab = 'ts';

const fmt = (x, d = 2) => {
  if (!isFinite(x)) return '–';
  if (Math.abs(x) >= 1e9) return (x / 1e9).toFixed(2) + 'B';
  if (Math.abs(x) >= 1e6) return (x / 1e6).toFixed(2) + 'M';
  if (Math.abs(x) >= 1e4) return x.toLocaleString('en-US', { maximumFractionDigits: 0 });
  return x.toLocaleString('en-US', { maximumFractionDigits: d });
};
const fmtPrice = (x) => x >= 0.001 ? x.toPrecision(4) : x.toExponential(3);
const unit = () => state.params.quote;

// ---------- controls ----------
const CONTROLS = [
  { key: 'quote', label: 'Quote token', type: 'select', options: [['SOL', 'SOL'], ['USDC', 'USDC']] },
  { key: 'initialMarketCap', label: 'Initial market cap', type: 'range', min: 1, max: 2000, baseMax: 2000, step: 1, log: true, suffix: () => ' ' + unit() },
  { key: 'migrationMarketCap', label: 'Migration market cap', type: 'range', min: 5, max: 20000, baseMax: 20000, step: 1, log: true, suffix: () => ' ' + unit() },
  { key: 'shapeRatio', label: 'Curve shape (soft start ← → steep start)', type: 'range', min: 0.7, max: 1.4, step: 0.01 },
  { key: 'feeMode', label: 'Fee Scheduler mode', type: 'select', options: [['exponential', 'Exponential decay'], ['linear', 'Linear decay'], ['fixed', 'Fixed fee']] },
  { key: 'cliffFeePct', label: 'Cliff (starting) fee', type: 'range', min: 0.25, max: 99, step: 0.25, suffix: () => '%' },
  { key: 'floorFeePct', label: 'Floor (ending) fee', type: 'range', min: 0.25, max: 20, step: 0.25, suffix: () => '%' },
  { key: 'durationSec', label: 'Decay duration', type: 'range', min: 10, max: 3600, step: 5, suffix: () => state.params.activationType === 'slot' ? ' slots' : ' s' },
  { key: 'periods', label: 'Scheduler periods', type: 'range', min: 1, max: 60, step: 1 },
  { key: 'activationType', label: 'Scheduler clock', type: 'select', options: [['timestamp', 'Seconds (timestamp)'], ['slot', 'Slots']] },
  { key: 'creatorFeePct', label: 'Creator share of trading fees', type: 'range', min: 0, max: 100, step: 1, suffix: () => '%' },
  { key: 'lp', label: 'Migrated LP (permanently locked)', type: 'select', options: [['locked', 'Partner 100%'], ['split', 'Partner 50% / Creator 50%'], ['creator', 'Creator 100%']] },
];

function ratioOf(p) { return p.shapeRatio ?? (E.SHAPES[p.shape] ?? E.SHAPES.even).ratio; }

function buildControls() {
  const box = $('controls');
  box.innerHTML = '';
  for (const c of CONTROLS) {
    const row = document.createElement('div');
    row.className = 'ctl';
    const lab = document.createElement('label');
    lab.textContent = c.label;
    lab.htmlFor = 'ctl-' + c.key;
    const out = document.createElement('output');
    out.id = 'out-' + c.key;
    row.append(lab, out);
    let input;
    if (c.type === 'select') {
      input = document.createElement('select');
      for (const [v, t] of c.options) { const o = document.createElement('option'); o.value = v; o.textContent = t; input.append(o); }
    } else {
      input = document.createElement('input');
      input.type = 'range';
      if (c.log) {
        input.min = 0; input.max = 1000; input.step = 1;
      } else { input.min = c.min; input.max = c.max; input.step = c.step; }
    }
    input.id = 'ctl-' + c.key;
    input.dataset.key = c.key;
    input.addEventListener('input', () => onControl(c, input));
    row.append(input);
    box.append(row);
  }
}

function logToVal(c, t) { const v = c.min * (c.max / c.min) ** (t / 1000); return v >= 100 ? Math.round(v) : Math.round(v * 100) / 100; }
function valToLog(c, v) { v = Math.min(c.max, Math.max(c.min, v)); return Math.round(1000 * Math.log(v / c.min) / Math.log(c.max / c.min)); }

function onControl(c, input) {
  const p = state.params;
  if (c.type === 'select') p[c.key] = input.value;
  else if (c.key === 'shapeRatio') { p.shapeRatio = parseFloat(input.value); p.shape = 'custom'; }
  else if (c.log) p[c.key] = logToVal(c, parseFloat(input.value));
  else p[c.key] = parseFloat(input.value);
  if (p.migrationMarketCap <= p.initialMarketCap) {
    if (c.key === 'initialMarketCap') p.migrationMarketCap = p.initialMarketCap * 1.5;
    else p.initialMarketCap = Math.max(0.5, p.migrationMarketCap / 1.5);
  }
  if (p.floorFeePct > p.cliffFeePct) p.floorFeePct = p.cliffFeePct;
  p.raiseTarget = null;
  recompute();
}

function syncControls() {
  const p = state.params;
  for (const c of CONTROLS) {
    const input = $('ctl-' + c.key), out = $('out-' + c.key);
    let v = c.key === 'shapeRatio' ? ratioOf(p) : p[c.key];
    if (c.type === 'select') input.value = v;
    else if (c.log) {
      // widen range if needed
      input.value = valToLog(c, v);
    } else input.value = v;
    if (c.type === 'select') out.textContent = '';
    else if (c.key === 'shapeRatio') out.textContent = v < 0.97 ? 'soft ×' + Number(v).toFixed(2) : v > 1.03 ? 'steep ×' + Number(v).toFixed(2) : 'even';
    else out.textContent = fmt(v, 2) + (c.suffix ? c.suffix() : '');
  }
}

// ---------- design ----------
function designFromGoal() {
  const text = $('goal').value;
  const r = E.parseGoal(text);
  state.params = r.params;
  state.goalParams = { ...r.params };
  state.reasons = r.reasons;
  state.notes = r.notes;
  renderReasons();
  recompute();
}

const REASON_LABELS = [
  ['quote', 'Quote token'], ['raise', 'Raise target'], ['initialMarketCap', 'Initial market cap'], ['migrationMarketCap', 'Migration market cap'],
  ['shape', 'Curve shape'], ['fee', 'Fee Scheduler'], ['duration', 'Decay duration'], ['activation', 'Scheduler clock'],
  ['creator', 'Creator fee share'], ['lp', 'Migrated liquidity'], ['migration', 'Migration target'], ['supply', 'Token supply'],
];
function renderReasons() {
  const ul = $('reasons');
  ul.innerHTML = '';
  for (const n of state.notes || []) { const li = document.createElement('li'); li.innerHTML = '<b>Use case</b>'; li.append(n); ul.append(li); }
  for (const [k, label] of REASON_LABELS) {
    if (!state.reasons[k]) continue;
    const li = document.createElement('li');
    const b = document.createElement('b'); b.textContent = label;
    li.append(b, state.reasons[k]);
    ul.append(li);
  }
  $('parse-notes').textContent = 'The parser matches keywords and numbers in your goal (English and Chinese). Adjust anything with the controls; the charts and export update live.';
}

function recompute() {
  try {
    const built = E.buildConfig(state.params);
    state.built = built;
    state.model = E.curveModel(built.config, state.params);
    $('engine-status').textContent = 'official SDK v3.0.1';
    $('engine-status').className = 'pill ok';
  } catch (e) {
    $('engine-status').textContent = 'config error: ' + e.message;
    $('engine-status').className = 'pill bad';
    return;
  }
  document.querySelectorAll('.q').forEach((el) => (el.textContent = unit()));
  syncControls();
  renderStats();
  drawAll();
  renderWeights();
  simulate();
  renderExport();
}

function renderStats() {
  const m = state.model, p = state.params, cfg = state.built.config;
  const sold = E.baseSoldAt(m, m.migSp);
  const items = [
    ['Migration threshold', fmt(m.threshold, 3) + ' ' + unit()],
    ['Initial market cap', fmt(m.startPrice * p.totalSupply, 2) + ' ' + unit()],
    ['Migration market cap', fmt(m.migPrice * p.totalSupply, 2) + ' ' + unit()],
    ['Start price', fmtPrice(m.startPrice) + ' ' + unit()],
    ['Tokens sold on curve', fmt(sold / p.totalSupply * 100, 1) + '%'],
    ['Fee', p.feeMode === 'fixed' || p.cliffFeePct <= p.floorFeePct ? p.cliffFeePct + '% fixed' : p.cliffFeePct + '% → ' + p.floorFeePct + '%'],
  ];
  $('stats').innerHTML = items.map(([k, v]) => '<div class="stat"><span>' + k + '</span><b>' + v + '</b></div>').join('');
}

function renderWeights() {
  const w = state.built.weights;
  const max = Math.max(...w);
  $('weights').innerHTML = w.map((x, i) => '<div style="height:' + Math.max(3, x / max * 100) + '%" title="Segment ' + (i + 1) + ': ' + x + '"><span>' + (i + 1) + '</span></div>').join('');
  const r = ratioOf(state.params);
  $('weights-note').textContent = (r < 0.97 ? 'Weights fall along the curve: more liquidity at low prices, so early buys move the price less. ' : r > 1.03 ? 'Weights rise along the curve: less liquidity at low prices, so early buys move the price more. ' : 'Equal weights: uniform liquidity across the 16 segments. ') + 'Segment 1 starts at the initial price; segment 16 ends at the migration price.';
}

// ---------- charts ----------
function setupCanvas(cv) {
  const dpr = window.devicePixelRatio || 1;
  const w = cv.clientWidth || cv.parentElement.clientWidth;
  const h = parseInt(cv.getAttribute('height'), 10);
  cv.style.height = h + 'px';
  cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
  const ctx = cv.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, w, h };
}
function niceTicks(min, max, n = 5) {
  const span = max - min || 1;
  const raw = span / n;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const norm = raw / mag;
  const step = (norm < 1.5 ? 1 : norm < 3 ? 2 : norm < 7 ? 5 : 10) * mag;
  const ticks = [];
  for (let v = Math.ceil(min / step) * step; v <= max + 1e-12; v += step) ticks.push(v);
  return ticks;
}
function logTicks(min, max) {
  const ticks = [];
  for (let e = Math.floor(Math.log10(min)); e <= Math.ceil(Math.log10(max)); e++) for (const mlt of [1, 2, 5]) { const v = mlt * 10 ** e; if (v >= min * 0.999 && v <= max * 1.001) ticks.push(v); }
  return ticks;
}
function drawFrame(ctx, w, h, pad, xr, yr, xfmt, yfmt, xlabel, ylabel, logy = false) {
  ctx.clearRect(0, 0, w, h);
  ctx.font = '11px system-ui, sans-serif';
  ctx.lineWidth = 1;
  const X = (x) => pad.l + (x - xr[0]) / (xr[1] - xr[0] || 1) * (w - pad.l - pad.r);
  const Y = logy
    ? (y) => h - pad.b - (Math.log(Math.max(y, yr[0])) - Math.log(yr[0])) / (Math.log(yr[1]) - Math.log(yr[0]) || 1) * (h - pad.t - pad.b)
    : (y) => h - pad.b - (y - yr[0]) / (yr[1] - yr[0] || 1) * (h - pad.t - pad.b);
  ctx.strokeStyle = '#1f2a37'; ctx.fillStyle = '#8fa0b3';
  for (const t of (logy ? logTicks(yr[0], yr[1]) : niceTicks(yr[0], yr[1]))) {
    const y = Y(t);
    ctx.beginPath(); ctx.moveTo(pad.l, y); ctx.lineTo(w - pad.r, y); ctx.stroke();
    ctx.textAlign = 'right'; ctx.fillText(yfmt(t), pad.l - 6, y + 4);
  }
  for (const t of niceTicks(xr[0], xr[1], w < 480 ? 4 : 6)) {
    const x = X(t);
    ctx.textAlign = 'center'; ctx.fillText(xfmt(t), x, h - pad.b + 16);
  }
  ctx.textAlign = 'center'; ctx.fillStyle = '#a9b8c8';
  ctx.fillText(xlabel, pad.l + (w - pad.l - pad.r) / 2, h - 4);
  ctx.save(); ctx.translate(12, pad.t + (h - pad.t - pad.b) / 2); ctx.rotate(-Math.PI / 2); ctx.fillText(ylabel, 0, 0); ctx.restore();
  return { X, Y };
}
function line(ctx, pts, X, Y, color, width = 2.5, dash = []) {
  ctx.save(); ctx.strokeStyle = color; ctx.lineWidth = width; ctx.setLineDash(dash); ctx.beginPath();
  pts.forEach(([x, y], i) => (i ? ctx.lineTo(X(x), Y(y)) : ctx.moveTo(X(x), Y(y))));
  ctx.stroke(); ctx.restore();
}
function legend(ctx, items, x, y) {
  ctx.font = '12px system-ui, sans-serif'; ctx.textAlign = 'left';
  for (const [label, color, dash] of items) {
    ctx.save(); ctx.strokeStyle = color; ctx.lineWidth = 3; ctx.setLineDash(dash || []); ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + 18, y); ctx.stroke(); ctx.restore();
    ctx.fillStyle = '#c3cfdb'; ctx.fillText(label, x + 24, y + 4);
    y += 17;
  }
}

function sampleCurve(n = 240) {
  const m = state.model;
  const pts = [];
  // sample evenly in sqrt-price
  for (let i = 0; i <= n; i++) {
    const sp = m.startSp + (m.migSp - m.startSp) * i / n;
    pts.push({ sp, price: m.priceOf(sp), sold: E.baseSoldAt(m, sp), raised: E.quoteRaisedAt(m, sp) });
  }
  return pts;
}

function drawCurve() {
  const { ctx, w, h } = setupCanvas($('chart-curve'));
  const pts = sampleCurve();
  const supply = state.params.totalSupply;
  const ymax = Math.max(...pts.map((p) => p.price)) * 1.15;
  const ymin = pts[0].price * 0.85;
  const pad = { l: 70, r: 16, t: 14, b: 38 };
  const { X, Y } = drawFrame(ctx, w, h, pad, [0, supply], [ymin, ymax], (v) => fmt(v, 0), fmtPrice, 'Tokens sold', 'Price (' + unit() + ', log scale)', true);
  // segment boundaries
  ctx.save(); ctx.strokeStyle = 'rgba(245,196,81,.25)'; ctx.setLineDash([3, 4]);
  let lo = state.model.startSp;
  for (const s of state.model.segs) { const x = X(E.baseSoldAt(state.model, s.hi)); ctx.beginPath(); ctx.moveTo(x, pad.t); ctx.lineTo(x, h - pad.b); ctx.stroke(); }
  ctx.restore();
  const grad = ctx.createLinearGradient(0, pad.t, 0, h - pad.b);
  grad.addColorStop(0, 'rgba(255,107,61,.28)'); grad.addColorStop(1, 'rgba(255,107,61,0)');
  ctx.fillStyle = grad; ctx.beginPath();
  pts.forEach((p, i) => (i ? ctx.lineTo(X(p.sold), Y(p.price)) : ctx.moveTo(X(p.sold), Y(p.price))));
  ctx.lineTo(X(pts[pts.length - 1].sold), Y(ymin)); ctx.lineTo(X(pts[0].sold), Y(ymin)); ctx.closePath(); ctx.fill();
  line(ctx, pts.map((p) => [p.sold, p.price]), X, Y, '#ff6b3d');
  for (const [p, label, color] of [[pts[0], 'launch', '#3dd6c4'], [pts[pts.length - 1], 'migration', '#f5c451']]) {
    ctx.fillStyle = color; ctx.beginPath(); ctx.arc(X(p.sold), Y(p.price), 4.5, 0, Math.PI * 2); ctx.fill();
  }
  legend(ctx, [['Price', '#ff6b3d'], ['Segment boundaries', 'rgba(245,196,81,.6)', [3, 4]]], pad.l + 12, pad.t + 12);
}

function drawMcap() {
  const { ctx, w, h } = setupCanvas($('chart-mcap'));
  const pts = sampleCurve();
  const supply = state.params.totalSupply;
  const xmax = state.model.threshold * 1.04;
  const ymax = state.model.migPrice * supply * 1.08;
  const pad = { l: 70, r: 16, t: 14, b: 38 };
  const { X, Y } = drawFrame(ctx, w, h, pad, [0, xmax], [0, ymax], (v) => fmt(v, 1), (v) => fmt(v, 0), unit() + ' raised (net of fees)', 'Market cap (' + unit() + ')');
  line(ctx, pts.map((p) => [p.raised, p.price * supply]), X, Y, '#3dd6c4');
  const xm = X(state.model.threshold);
  ctx.save(); ctx.strokeStyle = '#f5c451'; ctx.setLineDash([5, 4]); ctx.beginPath(); ctx.moveTo(xm, pad.t); ctx.lineTo(xm, h - pad.b); ctx.stroke(); ctx.restore();
  ctx.fillStyle = '#f5c451'; ctx.textAlign = 'right'; ctx.font = '12px system-ui, sans-serif';
  ctx.fillText('migrate at ' + fmt(state.model.threshold, 2) + ' ' + unit(), xm - 6, pad.t + 14);
  // progress markers from simulation
  if (state.sim) {
    for (const s of state.sim.steps) {
      ctx.fillStyle = s.kind === 'sniper' ? '#ff5d73' : '#ffffff';
      ctx.beginPath(); ctx.arc(X(s.raisedAfter), Y(s.mcapAfter), 4, 0, Math.PI * 2); ctx.fill();
    }
  }
}

function feeUnitSeconds() {
  // slot = 400 ms per SDK docs
  return state.params.activationType === 'slot' ? 'slots' : 's';
}
function drawFee() {
  const { ctx, w, h } = setupCanvas($('chart-fee'));
  const cfg = state.built.config;
  const bf = cfg.poolFees.baseFee;
  const total = Number(bf.firstFactor) * Number(bf.secondFactor);
  const xmax = Math.max(10, total * 1.25);
  const cliff = Number(bf.cliffFeeNumerator) / 1e7;
  const pad = { l: 60, r: 16, t: 14, b: 38 };
  const { X, Y } = drawFrame(ctx, w, h, pad, [0, xmax], [0, Math.max(5, cliff * 1.1)], (v) => fmt(v, 0), (v) => fmt(v, 1) + '%', 'Time since launch (' + feeUnitSeconds() + ')', 'Base fee');
  const pts = [];
  const N = 600;
  for (let i = 0; i <= N; i++) { const t = xmax * i / N; pts.push([t, E.feePctAt(cfg, t)]); }
  // step chart
  const step = [];
  pts.forEach(([t, f], i) => { if (i) step.push([t, pts[i - 1][1]]); step.push([t, f]); });
  line(ctx, step, X, Y, '#f5c451');
  if (state.sim) {
    for (const s of state.sim.steps) {
      const x = X(Math.min(s.time, xmax));
      ctx.fillStyle = s.kind === 'sniper' ? '#ff5d73' : '#3dd6c4';
      ctx.beginPath(); ctx.arc(x, Y(s.feePct), 4.5, 0, Math.PI * 2); ctx.fill();
    }
  }
  const mode = bf.baseFeeMode === 1 ? 'exponential' : (Number(bf.firstFactor) ? 'linear' : 'fixed');
  legend(ctx, [[mode + ' scheduler', '#f5c451'], ['sniper buy', '#ff5d73'], ['later buys', '#3dd6c4']], w - pad.r - 170, pad.t + 12);
}

// ---------- simulation ----------
function simulate() {
  const m = state.model, cfg = state.built.config;
  const sniper = Math.max(0, parseFloat($('sim-sniper').value) || 0);
  const later = Math.max(0, parseFloat($('sim-later').value) || 0);
  const count = Math.min(12, Math.max(1, parseInt($('sim-count').value, 10) || 1));
  const t0 = Math.max(0, parseFloat($('sim-time').value) || 0);
  const qd = 10 ** m.qd, bd = 10 ** m.bd;
  const slotMode = state.params.activationType === 'slot';
  $('sim-unit').textContent = slotMode ? 'slots' : 's';
  const steps = [];
  let sp = m.startSp;
  const buys = [{ kind: 'sniper', label: 'Sniper (launch moment)', time: 0, amount: sniper }];
  for (let i = 0; i < count; i++) buys.push({ kind: 'later', label: 'Buyer ' + (i + 1), time: t0 + i * (slotMode ? 5 : 2), amount: later });
  for (const b of buys) {
    const feePct = E.feePctAt(cfg, b.time);
    const gross = b.amount * qd;
    const fee = Math.ceil(gross * feePct / 100);
    const priceBefore = m.priceOf(sp);
    const res = E.buyNet(m, sp, gross - fee);
    sp = res.sp;
    const out = res.out / bd;
    const priceAfter = m.priceOf(sp);
    const used = (res.quoteUsed + fee * (res.left > 0 ? 0 : 1)) / qd;
    steps.push({
      ...b, feePct, feePaid: (gross - fee) >= 0 ? Math.min(fee, gross) / qd : 0,
      tokens: out, priceBefore, priceAfter,
      avgPrice: out > 0 ? (res.quoteUsed / qd) / out : 0,
      impactPct: (priceAfter / priceBefore - 1) * 100,
      refund: res.left / qd * (1 / (1 - feePct / 100)),
      raisedAfter: E.quoteRaisedAt(m, sp),
      mcapAfter: priceAfter * state.params.totalSupply,
      sp,
    });
    if (res.done) break;
  }
  // standalone comparison: same later buy if it were the first buy at launch
  state.sim = { steps };
  renderSimTable();
  drawSim();
  drawMcap();
  drawFee();
}

function renderSimTable() {
  const s = state.sim.steps;
  const u = unit();
  const head = '<tr><th>Buy</th><th>Time</th><th>Amount (' + u + ')</th><th>Fee %</th><th>Fee paid (' + u + ')</th><th>Tokens received</th><th>Avg price</th><th>Price impact</th><th>Raised after</th></tr>';
  const rows = s.map((x) => '<tr><td>' + x.label + '</td><td>' + (x.time === 0 ? 'launch' : '+' + fmt(x.time, 0) + ' ' + feeUnitSeconds()) + '</td><td>' + fmt(x.amount, 3) + '</td><td>' + fmt(x.feePct, 2) + '%</td><td>' + fmt(x.feePaid, 4) + '</td><td>' + fmt(x.tokens, 0) + '</td><td>' + fmtPrice(x.avgPrice) + '</td><td>+' + fmt(x.impactPct, 2) + '%</td><td>' + fmt(x.raisedAfter, 2) + ' ' + u + '</td></tr>').join('');
  $('sim-table').innerHTML = head + rows;
  const sn = s[0], b1 = s[1];
  let note = 'Each buy pays the base fee for its time; the fee is taken from the input, and the rest moves the curve. ';
  if (sn && b1) {
    const ratio = sn.tokens > 0 ? b1.tokens / sn.tokens : 0;
    note += 'Here the sniper pays ' + fmt(sn.feePct, 2) + '% (' + fmt(sn.feePaid, 3) + ' ' + u + ') and gets ' + fmt(sn.tokens, 0) + ' tokens, while buyer 1 pays ' + fmt(b1.feePct, 2) + '% (' + fmt(b1.feePaid, 3) + ' ' + u + '). ';
    note += 'Note that later buyers buy at a higher price, so compare tokens per ' + u + ' after fees: sniper ' + fmt(sn.tokens / Math.max(sn.amount - sn.refund, 1e-12), 0) + ', buyer 1 ' + fmt(b1.tokens / Math.max(b1.amount - b1.refund, 1e-12), 0) + '.';
  }
  const refunds = s.filter((x) => x.refund > 1e-9);
  if (refunds.length) note += ' The curve reached migration during the simulation; unused input is refunded.';
  $('sim-note').textContent = note;
}

function drawSim() {
  const { ctx, w, h } = setupCanvas($('chart-sim'));
  const m = state.model;
  const pts = sampleCurve();
  const supply = state.params.totalSupply;
  const xmax = supply;
  const ymax = m.migPrice * 1.15;
  const ymin = m.startPrice * 0.85;
  const pad = { l: 70, r: 16, t: 14, b: 38 };
  const { X, Y } = drawFrame(ctx, w, h, pad, [0, xmax], [ymin, ymax], (v) => fmt(v, 0), fmtPrice, 'Tokens sold', 'Price (' + unit() + ', log scale)', true);
  line(ctx, pts.map((p) => [p.sold, p.price]), X, Y, 'rgba(160,175,195,.55)', 2);
  let prevSp = m.startSp;
  state.sim.steps.forEach((s, i) => {
    const a = E.baseSoldAt(m, prevSp), b = E.baseSoldAt(m, s.sp);
    const color = s.kind === 'sniper' ? '#ff5d73' : '#3dd6c4';
    ctx.save(); ctx.strokeStyle = color; ctx.lineWidth = 6; ctx.lineCap = 'round'; ctx.globalAlpha = 0.9;
    ctx.beginPath(); ctx.moveTo(X(a), Y(m.priceOf(prevSp))); ctx.lineTo(X(b), Y(s.priceAfter)); ctx.stroke(); ctx.restore();
    ctx.fillStyle = color; ctx.beginPath(); ctx.arc(X(b), Y(s.priceAfter), 4, 0, Math.PI * 2); ctx.fill();
    ctx.font = '11px system-ui, sans-serif'; ctx.textAlign = 'left';
    ctx.fillText(s.kind === 'sniper' ? 'sniper' : 'B' + i, X(b) + 6, Y(s.priceAfter) - 6);
    prevSp = s.sp;
  });
  legend(ctx, [['Curve', 'rgba(160,175,195,.7)'], ['Sniper buy', '#ff5d73'], ['Later buys', '#3dd6c4']], pad.l + 12, pad.t + 12);
}

function drawAll() { drawCurve(); drawMcap(); drawFee(); if (state.sim) drawSim(); }

// ---------- export ----------
function renderExport() {
  const b = state.built;
  let text, valid = '';
  if (exportTab === 'ts') text = E.tsSnippet(b.params, state.params.quote);
  else text = E.configToJson(b.config);
  try { SDK.validateConfigParameters(b.config); valid = 'passes SDK validateConfigParameters'; $('valid-status').className = 'pill ok'; }
  catch (e) { valid = 'SDK validation: ' + e.message; $('valid-status').className = 'pill bad'; }
  $('valid-status').textContent = valid;
  $('export-code').textContent = text;
}

// ---------- devnet ----------
async function loadDevnet() {
  try {
    const r = await fetch('devnet.json', { cache: 'no-store' });
    if (!r.ok) return;
    const d = await r.json();
    const ex = (a, kind) => 'https://explorer.solana.com/' + kind + '/' + a + '?cluster=devnet';
    const rows = [
      ['Preset', d.preset],
      ['Network', 'Solana devnet'],
      ['DBC program', '<a target="_blank" rel="noopener" href="' + ex(d.program, 'address') + '">' + d.program + '</a>'],
      ['Config account', '<a target="_blank" rel="noopener" href="' + ex(d.config, 'address') + '">' + d.config + '</a>'],
      ['Create config tx', '<a target="_blank" rel="noopener" href="' + ex(d.configTx, 'tx') + '">' + d.configTx + '</a>'],
      ['Pool (virtual pool)', '<a target="_blank" rel="noopener" href="' + ex(d.pool, 'address') + '">' + d.pool + '</a>'],
      ['Base mint', '<a target="_blank" rel="noopener" href="' + ex(d.baseMint, 'address') + '">' + d.baseMint + '</a>'],
      ['Create pool tx', '<a target="_blank" rel="noopener" href="' + ex(d.poolTx, 'tx') + '">' + d.poolTx + '</a>'],
    ];
    if (d.swapTx) rows.push(['Example buy tx', '<a target="_blank" rel="noopener" href="' + ex(d.swapTx, 'tx') + '">' + d.swapTx + '</a>' + (d.swapNote ? ' <span class="muted">(' + d.swapNote + ')</span>' : '')]);
    rows.push(['Created', d.createdAt]);
    let html = '<dl class="kv">' + rows.map(([k, v]) => '<dt>' + k + '</dt><dd>' + v + '</dd>').join('') + '</dl>';
    if (d.summary) html += '<p class="fine">' + d.summary + '</p>';
    if (d.params) html += '<details class="fine-details"><summary>Preset parameters used</summary><pre class="code">' + JSON.stringify(d.params, null, 2).replace(/</g, '&lt;') + '</pre></details>';
    $('devnet-body').innerHTML = html;
    $('devnet').hidden = false;
    $('nav-devnet').hidden = false;
  } catch (e) { /* no devnet example */ }
}

// ---------- init ----------
function init() {
  buildControls();
  $('chips').innerHTML = EXAMPLES.map((e) => '<button class="chip" type="button"></button>').join('');
  [...$('chips').children].forEach((b, i) => { b.textContent = EXAMPLES[i]; b.addEventListener('click', () => { $('goal').value = EXAMPLES[i]; designFromGoal(); }); });
  $('design-btn').addEventListener('click', designFromGoal);
  $('goal').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); designFromGoal(); } });
  $('reset-btn').addEventListener('click', () => { if (state.goalParams) { state.params = { ...state.goalParams }; recompute(); } });
  for (const id of ['sim-sniper', 'sim-later', 'sim-count', 'sim-time']) $(id).addEventListener('input', () => { if (state.model) { simulate(); } });
  document.querySelectorAll('.tab').forEach((t) => t.addEventListener('click', () => {
    exportTab = t.dataset.tab;
    document.querySelectorAll('.tab').forEach((x) => x.classList.toggle('active', x === t));
    renderExport();
  }));
  $('copy-btn').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText($('export-code').textContent); $('copy-btn').textContent = 'Copied'; }
    catch { const r = document.createRange(); r.selectNodeContents($('export-code')); getSelection().removeAllRanges(); getSelection().addRange(r); $('copy-btn').textContent = 'Selected'; }
    setTimeout(() => ($('copy-btn').textContent = 'Copy'), 1400);
  });
  $('download-btn').addEventListener('click', () => {
    const blob = new Blob([$('export-code').textContent], { type: 'text/plain' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = exportTab === 'ts' ? 'dbc-launch-config.ts' : 'dbc-config-parameters.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });
  let rt;
  window.addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(() => { if (state.model) drawAll(); }, 120); });
  designFromGoal();
  loadDevnet();
  window.__dbc = { state, E, SDK };
}
init();
