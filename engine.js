// DBC Launch Designer: curve engine, goal parser and SDK config builder.
// Curve configs and first-buy quotes come from the official @meteora-ag/dynamic-bonding-curve-sdk
// (bundled in vendor/dbc-sdk.js). Multi-step simulations walk the same curve math in floating point.
import * as SDK from './vendor/dbc-sdk.js';

export const Q64 = 2 ** 64;
export const FEE_DENOM = 1e9;
export const QUOTES = {
  SOL: { symbol: 'SOL', decimals: 9, mint: 'So11111111111111111111111111111111111111112', label: 'SOL' },
  USDC: { symbol: 'USDC', decimals: 6, mint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', label: 'USDC' },
};

export const SHAPES = {
  soft:   { label: 'Soft start', ratio: 1 / 1.22, text: 'More liquidity in the early segments, so the first buys move the price less.' },
  even:   { label: 'Even', ratio: 1, text: 'Equal liquidity weight in all 16 segments.' },
  steep:  { label: 'Steep start', ratio: 1.22, text: 'Less liquidity early, so the price discovers faster and early buyers get more upside.' },
};

export function weightsFor(shape, customRatio) {
  const r = customRatio ?? (SHAPES[shape] ?? SHAPES.even).ratio;
  return Array.from({ length: 16 }, (_, i) => Number((r ** i).toPrecision(6)));
}

export const DEFAULTS = {
  quote: 'SOL',
  totalSupply: 1_000_000_000,
  baseDecimals: 6,
  initialMarketCap: 30,
  migrationMarketCap: 420,
  shape: 'soft',
  shapeRatio: null,
  raiseTarget: null,
  feeMode: 'exponential',
  cliffFeePct: 50,
  floorFeePct: 1,
  periods: 10,
  durationSec: 120,
  activationType: 'timestamp',
  creatorFeePct: 50,
  lp: 'locked',
  dynamicFee: false,
};

function baseParams(p, leftover) {
  const fixed = p.feeMode === 'fixed' || p.cliffFeePct <= p.floorFeePct;
  const startBps = Math.round(p.cliffFeePct * 100);
  const endBps = fixed ? startBps : Math.round(p.floorFeePct * 100);
  const lp = p.lp === 'creator'
    ? { partnerLiquidityPercentage: 0, partnerPermanentLockedLiquidityPercentage: 0, creatorLiquidityPercentage: 0, creatorPermanentLockedLiquidityPercentage: 100 }
    : p.lp === 'split'
    ? { partnerLiquidityPercentage: 0, partnerPermanentLockedLiquidityPercentage: 50, creatorLiquidityPercentage: 0, creatorPermanentLockedLiquidityPercentage: 50 }
    : { partnerLiquidityPercentage: 0, partnerPermanentLockedLiquidityPercentage: 100, creatorLiquidityPercentage: 0, creatorPermanentLockedLiquidityPercentage: 0 };
  return {
    token: {
      tokenType: 0,
      tokenBaseDecimal: p.baseDecimals,
      tokenQuoteDecimal: QUOTES[p.quote].decimals,
      tokenAuthorityOption: 1,
      totalTokenSupply: p.totalSupply,
      leftover,
    },
    fee: {
      baseFeeParams: {
        baseFeeMode: p.feeMode === 'exponential' && !fixed ? 1 : 0,
        feeSchedulerParam: {
          startingFeeBps: startBps,
          endingFeeBps: endBps,
          numberOfPeriod: fixed ? 0 : p.periods,
          totalDuration: fixed ? 0 : Math.round(p.durationSec),
        },
      },
      dynamicFeeEnabled: !!p.dynamicFee,
      collectFeeMode: 0,
      creatorTradingFeePercentage: Math.round(p.creatorFeePct),
      poolCreationFee: 0,
      enableFirstSwapWithMinFee: false,
    },
    migration: {
      migrationOption: 1,
      migrationFeeOption: 2,
      migrationFee: { feePercentage: 0, creatorFeePercentage: 0 },
    },
    liquidityDistribution: lp,
    lockedVesting: { totalLockedVestingAmount: 0, numberOfVestingPeriod: 0, cliffUnlockAmount: 0, totalVestingDuration: 0, cliffDurationFromMigrationTime: 0 },
    activationType: p.activationType === 'slot' ? 0 : 1,
  };
}

export function buildConfig(p) {
  const weights = weightsFor(p.shape, p.shapeRatio);
  let leftover = 1;
  let lastErr;
  for (let attempt = 0; attempt < 8; attempt++) {
    try {
      const params = { ...baseParams(p, leftover), initialMarketCap: p.initialMarketCap, migrationMarketCap: p.migrationMarketCap, liquidityWeights: weights };
      const config = SDK.buildCurveWithLiquidityWeights(params);
      return { config, params, weights, leftover };
    } catch (e) {
      lastErr = e;
      if (/leftover/i.test(e.message)) { leftover = leftover === 1 ? 1000 : leftover * 100; continue; }
      throw e;
    }
  }
  throw lastErr;
}

export function quoteThreshold(config, p) {
  return Number(config.migrationQuoteThreshold) / 10 ** QUOTES[p.quote].decimals;
}

export function fitRaise(p, target) {
  let k = 1;
  let res;
  let trial = p;
  for (let i = 0; i < 40; i++) {
    trial = { ...p, initialMarketCap: p.initialMarketCap * k, migrationMarketCap: p.migrationMarketCap * k };
    res = buildConfig(trial);
    const thr = quoteThreshold(res.config, trial);
    if (Math.abs(thr - target) / target < 0.002) return { p: trial, res, threshold: thr };
    k *= target / thr;
  }
  return { p: trial, res, threshold: quoteThreshold(res.config, trial) };
}

export function curveModel(config, p) {
  const bd = p.baseDecimals, qd = QUOTES[p.quote].decimals;
  const segs = [];
  let lo = Number(config.sqrtStartPrice) / Q64;
  for (const c of config.curve) {
    const hi = Number(c.sqrtPrice) / Q64;
    const L = Number(c.liquidity) / Q64;
    segs.push({ lo, hi, L });
    lo = hi;
  }
  const priceOf = (sp) => sp * sp * 10 ** (bd - qd);
  const migSp = segs[segs.length - 1].hi;
  return {
    segs, bd, qd, priceOf,
    startSp: segs[0].lo,
    migSp,
    threshold: quoteThreshold(config, p),
    supply: p.totalSupply,
    startPrice: priceOf(segs[0].lo),
    migPrice: priceOf(migSp),
  };
}

export function buyNet(m, sp, netQuote) {
  let remaining = netQuote, out = 0, quoteUsed = 0;
  for (const s of m.segs) {
    if (sp >= s.hi) continue;
    if (sp < s.lo) sp = s.lo;
    const cap = s.L * (s.hi - sp);
    if (remaining < cap) {
      const nsp = sp + remaining / s.L;
      out += s.L * (1 / sp - 1 / nsp);
      quoteUsed += remaining;
      sp = nsp; remaining = 0;
      break;
    }
    out += s.L * (1 / sp - 1 / s.hi);
    quoteUsed += cap;
    remaining -= cap;
    sp = s.hi;
    if (sp >= m.migSp) break;
  }
  return { sp, out, quoteUsed, left: Math.max(0, remaining), done: sp >= m.migSp * (1 - 1e-12) };
}

export function quoteRaisedAt(m, sp) {
  let q = 0;
  for (const s of m.segs) {
    if (sp <= s.lo) break;
    q += s.L * (Math.min(sp, s.hi) - s.lo);
  }
  return q / 10 ** m.qd;
}
export function baseSoldAt(m, sp) {
  let b = 0;
  for (const s of m.segs) {
    if (sp <= s.lo) break;
    b += s.L * (1 / s.lo - 1 / Math.min(sp, s.hi));
  }
  return b / 10 ** m.bd;
}

export function feeNumeratorAt(config, elapsed) {
  const bf = config.poolFees.baseFee;
  const cliff = Number(bf.cliffFeeNumerator);
  const n = Number(bf.firstFactor), freq = Number(bf.secondFactor), red = Number(bf.thirdFactor);
  if (!freq || !n) return cliff;
  const passed = Math.min(Math.floor(elapsed / freq), n);
  if (bf.baseFeeMode === 0) return Math.max(0, cliff - passed * red);
  if (passed === 0) return cliff;
  return cliff * (1 - red / 10000) ** passed;
}
export function feePctAt(config, elapsed) { return feeNumeratorAt(config, elapsed) / FEE_DENOM * 100; }


const NUM = '(\\d+(?:[.,]\\d+)?)\\s*(k|m|b|万|千|亿)?';
function num(v, suffix) {
  let x = parseFloat(String(v).replace(',', '.'));
  const s = (suffix || '').toLowerCase();
  if (s === 'k' || s === '千') x *= 1e3;
  if (s === 'm') x *= 1e6;
  if (s === 'b' || s === '亿') x *= 1e8;
  if (s === '万') x *= 1e4;
  return x;
}
const has = (t, re) => re.test(t);

export function parseGoal(text) {
  const t = (text || '').toLowerCase();
  const p = { ...DEFAULTS };
  const reasons = {};
  const notes = [];

  if (has(t, /usdc|stable\s?coin|稳定币/)) {
    p.quote = 'USDC';
    reasons.quote = 'You mentioned USDC or a stablecoin, so the curve is priced in USDC (6 decimals).';
  } else {
    reasons.quote = has(t, /\bsol\b|solana/) ? 'SOL is the quote token.' : 'No quote token named, so SOL is the default quote token.';
  }

  const album = has(t, /album|music|musician|artist|band|song|专辑|音乐|乐队|歌手/);
  if (album) {
    p.creatorFeePct = 80;
    p.lp = 'creator';
    notes.push('Artist / album launch detected: fans get a gentle early curve, and most trading fees plus the migrated LP go to the creator.');
  }

  let raise = null;
  const unit = '(sol|usdc|usd|美元)';
  let m = t.match(new RegExp('(?:raise|raising|target|goal|fund|funding|collect|募集|融资|筹集|目标)\\D{0,12}?' + NUM + '\\s*' + unit + '?'));
  if (!m) m = t.match(new RegExp(NUM + '\\s*' + unit));
  if (m) {
    const before = t.slice(Math.max(0, m.index - 18), m.index);
    if (!/market\s*cap|mcap|市值/.test(before)) {
      raise = num(m[1], m[2]);
      if (m[3] && m[3].startsWith('usdc')) { p.quote = 'USDC'; reasons.quote = 'The raise is in USDC, so USDC is the quote token.'; }
    }
  }

  const imc = t.match(/(?:initial|start(?:ing)?)\s*(?:market\s*cap|mcap|mc|valuation)|(?:初始|起始)市值/);
  if (imc) {
    const mm = t.slice(imc.index + imc[0].length).match(new RegExp('^\\D{0,6}' + NUM));
    if (mm) { p.initialMarketCap = num(mm[1], mm[2]); reasons.initialMarketCap = 'Initial market cap taken from your goal: ' + p.initialMarketCap.toLocaleString('en-US') + ' ' + p.quote + '.'; }
  }
  const mmc = t.match(/(?:migration|graduation)\s*(?:market\s*cap|mcap|mc)|(?:迁移|毕业)市值/);
  if (mmc) {
    const mm = t.slice(mmc.index + mmc[0].length).match(new RegExp('^\\D{0,6}' + NUM));
    if (mm) { p.migrationMarketCap = num(mm[1], mm[2]); reasons.migrationMarketCap = 'Migration market cap taken from your goal: ' + p.migrationMarketCap.toLocaleString('en-US') + ' ' + p.quote + '.'; }
  }

  if (has(t, /steep|fast price|degen|moon|quick pump|暴涨|快速拉升|陡/)) {
    p.shape = 'steep';
    reasons.shape = 'You asked for fast price discovery, so early segments get less liquidity and the price moves faster at the start.';
  } else if (has(t, /even|flat curve|uniform|均匀|平均/)) {
    p.shape = 'even';
    reasons.shape = 'You asked for an even curve, so all 16 segments get the same liquidity weight.';
  } else if (has(t, /fair|community|soft|gentle|smooth|slow|stable|公平|社区|平缓|平稳|缓和|温和/) || album) {
    p.shape = 'soft';
    reasons.shape = album && !has(t, /fair|community|公平|社区/)
      ? 'Artist launches suit a soft start: more liquidity early, so fans buying in the first minutes are not hit by price spikes.'
      : 'A fair or community launch should soften early price spikes, so the 16 segments put more liquidity near the start (DBC supports up to 16 segments).';
  } else {
    p.shape = 'soft';
    reasons.shape = 'No curve preference found, so a soft start is used: more liquidity early keeps the first buys from spiking the price.';
  }

  const wantsAntiSniper = has(t, /snip|bot|anti|mev|front.?run|狙击|机器人|夹子|防/);
  const noAntiSniper = has(t, /no anti.?snipe|without (a )?fee scheduler|fixed fee|固定手续费|不需要防/);
  if (noAntiSniper) {
    p.feeMode = 'fixed';
    p.cliffFeePct = 1; p.floorFeePct = 1;
    reasons.fee = 'You asked for a fixed fee, so the scheduler is off and every trade pays 1%.';
  } else if (has(t, /linear|线性/)) {
    p.feeMode = 'linear';
    reasons.fee = 'Linear Fee Scheduler: the fee drops by the same amount each period, easy to publish as a countdown.';
  } else if (has(t, /exponential|expo|指数/)) {
    p.feeMode = 'exponential';
    reasons.fee = 'Exponential Fee Scheduler: the fee drops fastest right after launch, with strong protection early and quick relief after.';
  } else if (wantsAntiSniper) {
    p.feeMode = 'exponential';
    reasons.fee = 'Anti-sniper requested: a high cliff fee makes buying in the first moments expensive, then it decays exponentially to the floor.';
  } else {
    p.feeMode = 'linear';
    p.cliffFeePct = 10;
    reasons.fee = 'No sniper concern mentioned, so a mild linear scheduler starts at 10% and decays to 1%.';
  }
  const cliff = t.match(new RegExp('(?:cliff|opening)\\s*(?:fee)?\\D{0,8}?' + NUM + '\\s*%')) || t.match(new RegExp('(?:起始|开盘)手续费\\D{0,6}?' + NUM + '\\s*%'));
  if (cliff && p.feeMode !== 'fixed') { p.cliffFeePct = Math.min(99, Math.max(0.25, num(cliff[1]))); reasons.fee += ' Cliff fee set to ' + p.cliffFeePct + '% from your goal.'; }
  const floor = t.match(new RegExp('(?:floor|minimum|min)\\s*(?:fee)?\\D{0,8}?' + NUM + '\\s*%'));
  if (floor && p.feeMode !== 'fixed') { p.floorFeePct = Math.min(p.cliffFeePct, Math.max(0.25, num(floor[1]))); reasons.fee += ' Floor fee set to ' + p.floorFeePct + '% from your goal.'; }

  const dur = t.match(/(\d+(?:\.\d+)?)\s*(seconds?|secs?|s|minutes?|mins?|min|hours?|hrs?|h|秒|分钟|小时)(?![a-z])/);
  if (dur && p.feeMode !== 'fixed') {
    let d = parseFloat(dur[1]);
    const u = dur[2];
    if (/^(m|分钟)/.test(u)) d *= 60; else if (/^(h|小时)/.test(u)) d *= 3600;
    p.durationSec = Math.max(p.periods, Math.round(d));
    reasons.duration = 'Fee decay duration taken from your goal: ' + p.durationSec + ' s.';
  } else if (p.feeMode !== 'fixed') {
    reasons.duration = 'No duration given, so the fee decays over ' + p.durationSec + ' s in ' + p.periods + ' periods.';
  } else {
    reasons.duration = 'Fixed fee: no decay schedule.';
  }
  if (has(t, /\bslots?\b|插槽/)) { p.activationType = 'slot'; reasons.activation = 'Scheduler measured in slots, as requested.'; }
  else reasons.activation = 'Scheduler measured in seconds (timestamp activation).';

  const cf = t.match(new RegExp('creator\\D{0,20}?' + NUM + '\\s*%')) || t.match(new RegExp('(?:创作者|创建者|艺术家)\\D{0,10}?' + NUM + '\\s*%'));
  if (cf) { p.creatorFeePct = Math.min(100, num(cf[1])); reasons.creator = 'Creator trading-fee share set to ' + p.creatorFeePct + '% from your goal.'; }
  else if (album) reasons.creator = 'Artist launch: 80% of the non-protocol trading fee goes to the creator.';
  else if (has(t, /creator|artist|创作者|艺术家/)) { p.creatorFeePct = 80; reasons.creator = 'You mentioned the creator, so 80% of the non-protocol trading fee goes to the creator.'; }
  else reasons.creator = 'Default: the creator gets 50% of the non-protocol trading fee and the partner (you or your launchpad) gets 50%.';

  if (has(t, /lock|锁定|锁仓/)) { p.lp = 'locked'; reasons.lp = 'Locked liquidity requested: 100% of the migrated LP is permanently locked on the partner side.'; }
  else if (album) reasons.lp = 'Artist launch: the migrated LP is permanently locked and assigned to the creator, so it keeps earning fees for the artist.';
  else reasons.lp = 'Default: 100% of the migrated DAMM v2 liquidity is permanently locked (DBC requires at least 10% locked on day 1).';

  reasons.migration = has(t, /damm\s*v?1\b/) ? 'You mentioned DAMM v1, but DAMM v1 migration is deprecated for new DBC configs, so the design migrates to DAMM v2.' : 'Migrates to DAMM v2 once the quote reserve reaches the migration threshold.';

  const sup = t.match(new RegExp('(?:supply|供应量|总量)\\D{0,8}?' + NUM)) || t.match(new RegExp(NUM + '\\s*(?:token\\s*)?supply'));
  if (sup) { const s = num(sup[1], sup[2]); if (s >= 1e6) { p.totalSupply = s; reasons.supply = 'Total supply taken from your goal: ' + s.toLocaleString('en-US') + '.'; } }
  if (!reasons.supply) reasons.supply = 'Default total supply: 1,000,000,000 tokens with 6 decimals.';

  if (raise && raise > 0 && !reasons.migrationMarketCap) {
    p.raiseTarget = raise;
    const fit = fitRaise(p, raise);
    p.initialMarketCap = fit.p.initialMarketCap;
    p.migrationMarketCap = fit.p.migrationMarketCap;
    reasons.raise = 'Raise target ' + raise.toLocaleString('en-US') + ' ' + p.quote + ': initial and migration market caps were scaled together until the migration quote threshold is about ' + raise.toLocaleString('en-US') + ' ' + p.quote + '.';
    if (!reasons.initialMarketCap) reasons.initialMarketCap = 'Scaled together with the migration market cap to hit the raise target.';
    reasons.migrationMarketCap = 'Scaled so the curve collects about ' + raise.toLocaleString('en-US') + ' ' + p.quote + ' by migration.';
  } else {
    reasons.raise = raise ? 'Raise target noted, but market caps were given explicitly, so they were kept.' : 'No raise target found, so the default market caps are used.';
    if (!reasons.initialMarketCap) reasons.initialMarketCap = 'Default initial market cap ' + p.initialMarketCap + ' ' + p.quote + '.';
    if (!reasons.migrationMarketCap) reasons.migrationMarketCap = 'Default migration market cap ' + p.migrationMarketCap + ' ' + p.quote + '.';
  }
  p.initialMarketCap = round(p.initialMarketCap);
  p.migrationMarketCap = round(p.migrationMarketCap);
  if (p.migrationMarketCap <= p.initialMarketCap) p.migrationMarketCap = p.initialMarketCap * 2;
  return { params: p, reasons, notes, album };
}
function round(x) { return x >= 100 ? Math.round(x) : Math.round(x * 100) / 100; }

export function configToJson(config) {
  return JSON.stringify(config, (k, v) => (typeof v === 'bigint' ? v.toString() : v), 2);
}


export function tsSnippet(params, quote) {
  const j = (o, ind) => JSON.stringify(o, null, 2).split('\n').join('\n' + ind);
  const bp = params.fee.baseFeeParams;
  const mode = bp.baseFeeMode === 1 ? 'BaseFeeMode.FeeSchedulerExponential' : 'BaseFeeMode.FeeSchedulerLinear';
  const lp = params.liquidityDistribution;
  const L = [];
  L.push('// Generated by DBC Launch Designer (independent community tool)');
  L.push('// Uses @meteora-ag/dynamic-bonding-curve-sdk. Review every value before creating a config on-chain.');
  L.push('import {');
  L.push('  buildCurveWithLiquidityWeights,');
  L.push('  TokenType, TokenDecimal, TokenAuthorityOption,');
  L.push('  BaseFeeMode, CollectFeeMode, MigrationOption, MigrationFeeOption, ActivationType,');
  L.push('} from "@meteora-ag/dynamic-bonding-curve-sdk";');
  L.push('');
  L.push('const liquidityWeights = ' + JSON.stringify(params.liquidityWeights) + ';');
  L.push('');
  L.push('const curveParams = {');
  L.push('  token: {');
  L.push('    tokenType: TokenType.SPLToken,');
  L.push('    tokenBaseDecimal: TokenDecimal.SIX,');
  L.push('    tokenQuoteDecimal: ' + QUOTES[quote].decimals + ', // ' + quote);
  L.push('    tokenAuthorityOption: TokenAuthorityOption.Immutable,');
  L.push('    totalTokenSupply: ' + params.token.totalTokenSupply + ',');
  L.push('    leftover: ' + params.token.leftover + ',');
  L.push('  },');
  L.push('  fee: {');
  L.push('    baseFeeParams: {');
  L.push('      baseFeeMode: ' + mode + ',');
  L.push('      feeSchedulerParam: ' + j(bp.feeSchedulerParam, '      ') + ',');
  L.push('    },');
  L.push('    dynamicFeeEnabled: ' + params.fee.dynamicFeeEnabled + ',');
  L.push('    collectFeeMode: CollectFeeMode.QuoteToken,');
  L.push('    creatorTradingFeePercentage: ' + params.fee.creatorTradingFeePercentage + ',');
  L.push('    poolCreationFee: 0,');
  L.push('    enableFirstSwapWithMinFee: false,');
  L.push('  },');
  L.push('  migration: {');
  L.push('    migrationOption: MigrationOption.MET_DAMM_V2,');
  L.push('    migrationFeeOption: MigrationFeeOption.FixedBps100,');
  L.push('    migrationFee: { feePercentage: 0, creatorFeePercentage: 0 },');
  L.push('  },');
  L.push('  liquidityDistribution: {');
  L.push('    partnerLiquidityPercentage: ' + lp.partnerLiquidityPercentage + ',');
  L.push('    partnerPermanentLockedLiquidityPercentage: ' + lp.partnerPermanentLockedLiquidityPercentage + ',');
  L.push('    creatorLiquidityPercentage: ' + lp.creatorLiquidityPercentage + ',');
  L.push('    creatorPermanentLockedLiquidityPercentage: ' + lp.creatorPermanentLockedLiquidityPercentage + ',');
  L.push('  },');
  L.push('  lockedVesting: { totalLockedVestingAmount: 0, numberOfVestingPeriod: 0, cliffUnlockAmount: 0, totalVestingDuration: 0, cliffDurationFromMigrationTime: 0 },');
  L.push('  activationType: ' + (params.activationType === 0 ? 'ActivationType.Slot' : 'ActivationType.Timestamp') + ',');
  L.push('  initialMarketCap: ' + params.initialMarketCap + ',');
  L.push('  migrationMarketCap: ' + params.migrationMarketCap + ',');
  L.push('  liquidityWeights,');
  L.push('};');
  L.push('');
  L.push('const configParameters = buildCurveWithLiquidityWeights(curveParams);');
  L.push('// quoteMint: ' + QUOTES[quote].mint + ' (' + quote + ')');
  L.push('');
  return L.join('\n');
}
