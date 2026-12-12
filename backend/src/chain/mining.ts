import drivechain, { DrivechainBlock } from './drivechain';
import { BLOCK_SPACING, HALVING_INTERVAL, NETWORK, RETARGET_INTERVAL } from './networks';
import { normalizeTag } from './pools';
import {
  ASERT_HORIZON_BLOCKS, AsertAnchor, asertHeight, asertState, estimateFactor, forkDifficulty, interval, isAsert, isRetarget, nextRetarget,
  periodStart,
} from './retarget';

/**
 * Mining statistics of eCash, over a window of blocks of the drivechain index (which reads every coinbase): pools by
 * coinbase tag (DATUM pools with their miners), hashrate and difficulty, the retarget, block times, halving epochs.
 *
 * Difficulty (chain/retarget.ts): Bitcoin's, retargeting every 2016 blocks to 10-minute blocks (at most 4x either way),
 * up to the network's fork block, which resets it; from there mainnet's dampened retarget every 288 blocks, until
 * block 987,840, from which ASERT sets every block's (no windows). The next difficulty is estimated from the current
 * period's pace (the fork's is known); under ASERT it is exact.
 */

export interface RetargetParams {
  minDifficultyBlocks: boolean;
}

const BUCKETS = 60;
const TOP_POOLS = 7;
const HASHES_PER_DIFFICULTY = 2 ** 32;
const BLOCK_TIME_BINS = [60, 120, 300, 600, 900, 1200, 1800, 3600];

const median = (xs: number[]): number => {
  if (!xs.length) { return 0; }
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/**
 * Where the chain is in its retarget period after `tip`, and the difficulty the next retarget would set at the pace so
 * far. `start` is the first block of the period (periodStart), when indexed. `rule` names the next retarget's rule:
 * 'bitcoin', 'fork' (the fork block's reset to a fixed difficulty), 'dampened' (mainnet's from the fork),
 * 'asert-start' (the window ends at ASERT's first block: no retarget there, ASERT takes over from the current
 * difficulty) or 'asert' (ASERT sets the next block's: `asert` its state, exact with the anchor; one-block periods).
 * `asert`: under ASERT, its anchor, the tip's bits and a block up to 144 back (the recent pace).
 */
export function retargetState(p: RetargetParams, tip: { height: number; time: number; difficulty: number },
  start: { height: number; time: number } | null,
  asert?: { anchor: AsertAnchor | null; tipBits: number; from: { height: number; time: number; bits: number } | null }): any {
  const activation = asertHeight();
  if (isAsert(tip.height + 1)) {
    const state = asert?.anchor ? asertState(asert.anchor, { height: tip.height, time: tip.time, bits: asert.tipBits }, asert.from) : null;
    const pace = state?.recent && state.recent.pace > 0 ? state.recent.pace : null;
    return {
      periodStart: tip.height + 1, nextRetarget: tip.height + 1, interval: 1, rule: 'asert',
      forkHeight: NETWORK.fork?.height ?? null, asertHeight: activation, nextInterval: 1, blocksLeft: 1, progress: 0,
      avgBlockTime: pace, nextDifficulty: state ? state.nextDifficulty : null, change: state ? state.nextChange / 100 : null,
      eta: tip.time + (pace ?? BLOCK_SPACING), minDifficultyAfter: null, asert: state,
    };
  }
  const first = periodStart(tip.height);
  const next = nextRetarget(tip.height);
  const length = next - first;
  const done = tip.height - first; // block intervals in the period so far
  const pace = start && done > 0 ? (tip.time - start.time) / done : null;
  const fork = forkDifficulty(next);
  const factor = fork !== null || pace ? estimateFactor(next, pace ?? BLOCK_SPACING, tip.difficulty) : null;
  return {
    periodStart: first,
    nextRetarget: next,
    interval: length,
    rule: isAsert(next) ? 'asert-start' : fork !== null ? 'fork' : interval(next) !== RETARGET_INTERVAL ? 'dampened' : 'bitcoin',
    forkHeight: NETWORK.fork?.height ?? null,
    asertHeight: activation,
    nextInterval: interval(next),
    blocksLeft: next - tip.height,
    progress: done / length,
    avgBlockTime: pace,
    nextDifficulty: factor ? tip.difficulty * factor : null,
    change: factor ? factor - 1 : null,
    eta: tip.time + (next - tip.height) * (pace ?? BLOCK_SPACING),
    minDifficultyAfter: p.minDifficultyBlocks ? tip.time + 2 * BLOCK_SPACING : null,
  };
}

/**
 * Each pool's first block on this chain (from its fork block: before it the blocks are Bitcoin's), by coinbase tag:
 * read once, then the new blocks; again from the start when the block last read was replaced (a reorganisation)
 */
const firstSeen = new Map<string, { height: number; time: number }>();
let seenTo: { height: number; hash: string } | null = null;

function firstSeenOf(): Map<string, { height: number; time: number }> {
  const tip = drivechain.tipHeight();
  const start = Math.max(drivechain.firstHeight(), NETWORK.fork?.height ?? 0);
  if (seenTo && (seenTo.height > tip || drivechain.range(seenTo.height, seenTo.height)[0]?.hash !== seenTo.hash)) {
    firstSeen.clear();
    seenTo = null;
  }
  const blocks = drivechain.range(seenTo ? seenTo.height + 1 : start, tip);
  for (const b of blocks) {
    const tag = b.miner ? b.miner.tag ?? 'Unknown' : null;
    if (tag && !firstSeen.has(tag)) {
      firstSeen.set(tag, { height: b.height, time: b.time });
    }
  }
  const last = blocks[blocks.length - 1];
  if (last) {
    seenTo = { height: last.height, hash: last.hash };
  }
  return firstSeen;
}

export function miningStats(window: number, retarget: RetargetParams): any {
  const tip = drivechain.tipHeight();
  const from = window > 0 ? Math.max(drivechain.firstHeight(), tip - window + 1) : drivechain.firstHeight();
  const blocks = drivechain.range(from, tip).filter(b => b.miner);
  const n = blocks.length;
  const last = blocks[n - 1];

  // --- pools
  interface PoolAcc { tag: string; name: string | null; logo: string | null; datum: boolean; blocks: number; fees: number; reward: number; empty: number; weight: number; bmm: number; work: number; lastHeight: number; miners: Map<string, number>; firstHeight: number }
  const pools = new Map<string, PoolAcc>();
  let work = 0, datumBlocks = 0, minDiffBlocks = 0, emptyBlocks = 0, fees = 0, reward = 0;
  for (const b of blocks) {
    const m = b.miner!;
    const tag = m.tag ?? 'Unknown';
    const p = pools.get(tag) ?? { tag, name: m.name, logo: m.logo, datum: false, blocks: 0, fees: 0, reward: 0, empty: 0, weight: 0, bmm: 0, work: 0, lastHeight: 0, miners: new Map(), firstHeight: b.height };
    const w = (m.difficulty ?? 1) * HASHES_PER_DIFFICULTY;
    p.blocks++; p.fees += m.fees; p.reward += m.reward; p.weight += m.weight ?? 0; p.bmm += b.bmm.length; p.work += w; p.lastHeight = b.height;
    if (m.txCount <= 1) { p.empty++; emptyBlocks++; }
    if (m.datum) {
      p.datum = true;
      datumBlocks++;
      const miner = m.minerTag || '(no tag)';
      p.miners.set(miner, (p.miners.get(miner) ?? 0) + 1);
    }
    if (m.minDifficulty) { minDiffBlocks++; }
    work += w; fees += m.fees; reward += m.reward;
    pools.set(tag, p);
  }
  const span = n > 1 ? last.time - blocks[0].time : 0;
  const hashrate = span > 0 ? work / span : 0;
  const seen = firstSeenOf();
  const poolList = [...pools.values()].sort((a, b) => b.blocks - a.blocks).map(p => ({
    tag: p.tag, name: p.name ?? normalizeTag(p.tag) ?? 'Unknown', logo: p.logo,
    datum: p.datum, blocks: p.blocks, share: n ? p.blocks / n : 0, workShare: work ? p.work / work : 0,
    hashrate: work ? hashrate * p.work / work : 0, fees: p.fees, reward: p.reward, empty: p.empty,
    avgWeight: p.blocks ? p.weight / p.blocks : 0, bmmPerBlock: p.blocks ? p.bmm / p.blocks : 0, lastHeight: p.lastHeight,
    firstSeen: seen.get(p.tag) ?? null, // (its first block on the chain, whatever the window)
    miners: [...p.miners].sort((a, b) => b[1] - a[1]).map(([tag, count]) => ({ tag, name: normalizeTag(tag) ?? tag, blocks: count, share: n ? count / n : 0 })),
  }));
  const topTags = poolList.slice(0, TOP_POOLS).map(p => p.tag);

  // --- block times
  const gaps: number[] = [];
  for (let i = 1; i < n; i++) { gaps.push(blocks[i].time - blocks[i - 1].time); }
  const histogram = [...BLOCK_TIME_BINS, Infinity].map((hi, i) => {
    const lo = i ? BLOCK_TIME_BINS[i - 1] : -Infinity;
    return { from: i ? lo : 0, to: hi === Infinity ? null : hi, count: gaps.filter(g => g > lo && g <= hi).length };
  });

  // --- series
  const per = Math.max(1, Math.ceil(n / BUCKETS));
  const series: any[] = [];
  for (let i = 0; i < n; i += per) {
    const chunk = blocks.slice(i, i + per);
    const t0 = chunk[0].time, t1 = chunk[chunk.length - 1].time;
    const prev = i > 0 ? blocks[i - 1].time : null;
    const spanB = prev !== null ? t1 - prev : t1 - t0;
    const w = chunk.reduce((a, b) => a + (b.miner!.difficulty ?? 1) * HASHES_PER_DIFFICULTY, 0);
    const normal = chunk.filter(b => !b.miner!.minDifficulty).map(b => b.miner!.difficulty);
    const byPool: Record<string, number> = {};
    for (const b of chunk) {
      const tag = topTags.includes(b.miner!.tag ?? 'Unknown') ? (b.miner!.tag ?? 'Unknown') : 'Other';
      byPool[tag] = (byPool[tag] ?? 0) + 1;
    }
    series.push({
      from: chunk[0].height, to: chunk[chunk.length - 1].height, time: t1, blocks: chunk.length, pools: byPool,
      hashrate: spanB > 0 ? w / spanB : null,
      difficulty: normal.length ? normal.reduce((a, x) => a + x, 0) / normal.length : null,
      blockTime: prev !== null ? spanB / chunk.length : (chunk.length > 1 ? spanB / (chunk.length - 1) : null),
      minDifficulty: chunk.filter(b => b.miner!.minDifficulty).length,
      datum: chunk.filter(b => b.miner!.datum).length,
      fees: chunk.reduce((a, b) => a + b.miner!.fees, 0),
    });
  }

  // --- difficulty per block: every block of the window up to 1500, else every k-th (and the newest), always with
  // ASERT's first block (where the 288-block windows end) and, before it, each retarget's first block
  const k = Math.max(1, Math.ceil(n / 1500));
  const activation = asertHeight();
  const difficulty = blocks.filter((b, i) => k === 1 || i % k === 0 || i === n - 1 || b.height === activation
    || (!isAsert(b.height) && isRetarget(b.height)))
    .map(b => [b.height, b.miner!.difficulty, b.miner!.minDifficulty ? 1 : 0]);
  // the difficulty's change over the window: its first regular block to its last
  const firstRegular = blocks.find(b => !b.miner!.minDifficulty);
  const lastRegular = regular(blocks);

  // --- halving epochs
  const epoch = Math.floor(tip / HALVING_INTERVAL);
  const nextHalving = (epoch + 1) * HALVING_INTERVAL;

  return {
    window, from, to: tip, blocks: n,
    totals: {
      hashrate, work, span, avgBlockTime: n > 1 ? span / (n - 1) : 0, medianBlockTime: median(gaps),
      pools: poolList.length, datumBlocks, datumShare: n ? datumBlocks / n : 0,
      datumMiners: new Set(blocks.filter(b => b.miner!.datum).map(b => b.miner!.minerTag || '(no tag)')).size,
      minDifficultyBlocks: minDiffBlocks, emptyBlocks, fees, reward,
      difficulty: last?.miner?.difficulty ?? null, minDifficultyTip: last?.miner?.minDifficulty ?? false,
      // the last block at the regular difficulty (not a test network's min-difficulty block)
      regularDifficulty: lastRegular,
      difficultyChange: firstRegular && lastRegular ? lastRegular / firstRegular.miner!.difficulty - 1 : null,
    },
    // ASERT's first block (null: none on this network), whether the window crosses into it, its share of the window
    asert: activation === null ? null : { height: activation, inWindow: n > 0 && last.height >= activation, crosses: n > 0 && blocks[0].height < activation && last.height >= activation },
    pools: poolList,
    topTags,
    series,
    histogram,
    difficulty,
    retarget: last ? retargetState(retarget, { height: last.height, time: last.time, difficulty: regular(blocks) ?? last.miner!.difficulty },
      drivechain.range(periodStart(last.height), periodStart(last.height))[0] ?? null, asertInputs(last)) : null,
    halving: {
      epoch, subsidy: 50 / Math.pow(2, epoch), nextHalving, blocksLeft: nextHalving - tip,
      progress: (tip - epoch * HALVING_INTERVAL) / HALVING_INTERVAL, eta: last ? last.time + (nextHalving - tip) * BLOCK_SPACING : null,
    },
  };
}

/** Under ASERT, its anchor (block 987,839 and its parent's time), the tip's bits and the block 144 back, from the index */
function asertInputs(last: DrivechainBlock): Parameters<typeof retargetState>[3] {
  const activation = asertHeight();
  if (activation === null || !isAsert(last.height + 1)) {
    return undefined;
  }
  const [parent, anchor] = drivechain.range(activation - 2, activation - 1);
  const fromHeight = Math.max(activation - 1, last.height - ASERT_HORIZON_BLOCKS);
  const from = fromHeight < last.height ? drivechain.range(fromHeight, fromHeight)[0] : undefined;
  const bits = (b: DrivechainBlock | undefined): number | null => b?.miner?.bits ? parseInt(b.miner.bits, 16) : null;
  return {
    anchor: anchor?.height === activation - 1 && parent?.height === activation - 2 && bits(anchor) !== null && bits(last) !== null
      ? { height: anchor.height, bits: bits(anchor)!, parentTime: parent.time } : null,
    tipBits: bits(last) ?? 0,
    from: from && bits(from) !== null ? { height: from.height, time: from.time, bits: bits(from)! } : null,
  };
}

/** The difficulty of the newest block not mined at a test network's minimum */
function regular(blocks: DrivechainBlock[]): number | null {
  return [...blocks].reverse().find(b => !b.miner!.minDifficulty)?.miner?.difficulty ?? null;
}

export type { DrivechainBlock };
