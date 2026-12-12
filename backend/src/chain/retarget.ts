import { BLOCK_SPACING, Network, NETWORK, RETARGET_INTERVAL } from './networks';

/**
 * eCash's difficulty retarget (ecash-com/bitcoin ecash-v1.1.0-core31.1, src/pow.cpp), per network:
 *
 *   below the fork block   Bitcoin's: every 2016 blocks, the measured timespan clamped to 1/4..4x of two weeks
 *   the fork block         the network's fork bits, whatever the measure (mainnet: difficulty 2.6e9, betanet: 1e9)
 *   from the fork block    mainnet: every 288 blocks, dampened: the new target is (6 x the old one + the measured one)
 *                          / 7, the measured timespan clamped to 1/4..4x of 288 blocks and taken from the last block
 *                          of the previous window (never before the fork block): from about -30% to +12% each time;
 *                          betanet: Bitcoin's
 *   from the ASERT block     mainnet, from 987,840 (eCash 1.3.0, ecash-com/bitcoin PR #6): aserti3-2d, Bitcoin Cash's
 *                          rule: every block's target is the anchor's (block 987,839) x 2^((time behind schedule) /
 *                          2 days); no windows from there (a period of one block here). calculateASERTTarget is
 *                          Backbone's CalculateASERTTarget (src/pow.cpp), bit for bit.
 */

/** The first block whose difficulty ASERT sets, or null (no ASERT on this network) */
export function asertHeight(net: Network = NETWORK): number | null {
  return net.asert?.height ?? null;
}

/** Whether ASERT sets the difficulty of the block at `height` */
export function isAsert(height: number, net: Network = NETWORK): boolean {
  return !!net.asert && height >= net.asert.height;
}

/** The retarget interval in force for the block at `height` (1 under ASERT: every block retargets) */
export function interval(height: number, net: Network = NETWORK): number {
  if (isAsert(height, net)) {
    return 1;
  }
  return net.fork?.interval && height >= net.fork.height ? net.fork.interval : RETARGET_INTERVAL;
}

/** Whether the block at `height` may change the difficulty (a retarget, or the fork's reset) */
export function isRetarget(height: number, net: Network = NETWORK): boolean {
  return height > 0 && height % interval(height, net) === 0;
}

/** The first block of the retarget period `height` is in */
export function periodStart(height: number, net: Network = NETWORK): number {
  return height - (height % interval(height, net));
}

/** The next retarget after the block at `height` (the fork block is one: a 2016-block boundary) */
export function nextRetarget(height: number, net: Network = NETWORK): number {
  return periodStart(height, net) + interval(height, net);
}

/** The difficulty of compact bits */
export function bitsToDifficulty(bits: number): number {
  const exp = bits >>> 24;
  const mantissa = bits & 0x007fffff;
  return (0xffff / mantissa) * Math.pow(256, 0x1d - exp);
}

/** The fork block's difficulty, if `height` is a network's fork block */
export function forkDifficulty(height: number, net: Network = NETWORK): number | null {
  return net.fork && height === net.fork.height ? bitsToDifficulty(net.fork.bits) : null;
}

/**
 * The difficulty change (new / old) the retarget at `next` makes when the blocks of its window come every `pace`
 * seconds on average; `difficulty` the current one (for the fork's reset)
 */
export function estimateFactor(next: number, pace: number, difficulty: number, net: Network = NETWORK): number {
  // ASERT's first block: no window's retarget, its difficulty is (all but) the anchor's, the current one
  if (isAsert(next, net)) {
    return 1;
  }
  const fork = forkDifficulty(next, net);
  if (fork !== null) {
    return difficulty > 0 ? fork / difficulty : 1;
  }
  const n = interval(next, net);
  const dampened = n !== RETARGET_INTERVAL;
  // the measured timespan over the expected one: Bitcoin's window has 2015 intervals, the dampened one 288 (287 for
  // the first, which starts at the fork block)
  const intervals = dampened ? (next - 1) - Math.max(next - 1 - n, net.fork!.height) : n - 1;
  const ratio = Math.max(0.25, Math.min(4, (pace * intervals) / (n * BLOCK_SPACING)));
  return dampened ? 7 / (6 + ratio) : 1 / ratio;
}

/**
 * The change of difficulty from compact bits to compact bits, in percent (21.3: 21.3% harder); any two bits, unlike
 * upstream's calcBitsDifference (one retarget of Bitcoin's apart): the fork's reset may cross several exponents
 */
export function bitsChange(oldBits: number, newBits: number): number {
  return (bitsToDifficulty(newBits) / bitsToDifficulty(oldBits) - 1) * 100;
}

/**
 * The blocks the difficulty adjustments (the database's, upstream's table and chart) record: before ASERT, the
 * retargets; from it every block changes the difficulty, so its first block and then one every 144 blocks (about a
 * day), with the change over those blocks
 */
export const ASERT_SUMMARY_BLOCKS = 144;

export function isRecordedAdjustment(height: number, net: Network = NETWORK): boolean {
  if (isAsert(height, net)) {
    return (height - net.asert!.height) % ASERT_SUMMARY_BLOCKS === 0;
  }
  return isRetarget(height, net);
}

/** The newest recorded adjustment (isRecordedAdjustment) at or below `height` */
export function lastRecordedAdjustment(height: number, net: Network = NETWORK): number {
  if (isAsert(height, net)) {
    const a = net.asert!.height;
    return a + Math.floor((height - a) / ASERT_SUMMARY_BLOCKS) * ASERT_SUMMARY_BLOCKS;
  }
  return periodStart(height, net);
}

// --- ASERT (aserti3-2d) -------------------------------------------------------------------------------------------

/** Bitcoin's (and eCash's) proof-of-work limit, 0x00000000ffff...ff */
export const POW_LIMIT = (1n << 224n) - 1n;

/** The number of significant bits (arith_uint256::bits) */
function bitLength(x: bigint): number {
  return x > 0n ? x.toString(2).length : 0;
}

/** arith_uint256::SetCompact */
export function compactToTarget(bits: number): { target: bigint; negative: boolean; overflow: boolean } {
  const size = bits >>> 24;
  let word = bits & 0x007fffff;
  let target: bigint;
  if (size <= 3) {
    word >>>= 8 * (3 - size);
    target = BigInt(word);
  } else {
    target = BigInt(word) << BigInt(8 * (size - 3));
  }
  return {
    target: BigInt.asUintN(256, target),
    negative: word !== 0 && (bits & 0x00800000) !== 0,
    overflow: word !== 0 && (size > 34 || (word > 0xff && size > 33) || (word > 0xffff && size > 32)),
  };
}

/** arith_uint256::GetCompact (of a non-negative target) */
export function targetToCompact(target: bigint): number {
  let size = Math.floor((bitLength(target) + 7) / 8);
  let compact = size <= 3
    ? Number(BigInt.asUintN(64, target << BigInt(8 * (3 - size))))
    : Number(BigInt.asUintN(64, target >> BigInt(8 * (size - 3))));
  if (compact & 0x00800000) {
    compact >>>= 8;
    size++;
  }
  return ((compact | (size << 24)) >>> 0);
}

/** pow.cpp's DeriveTarget: the target of compact bits, null when negative, zero, overflowing or above the limit */
function deriveTarget(bits: number, powLimit: bigint): bigint | null {
  const t = compactToTarget(bits);
  return t.negative || t.target === 0n || t.overflow || t.target > powLimit ? null : t.target;
}

const INT_MAX = 2147483647;

/**
 * aserti3-2d: the compact bits of the block after one `heightDiff` blocks above the anchor, `timeDiff` seconds after
 * the anchor's parent (Backbone 0.2.9's CalculateASERTTarget, src/pow.cpp, eCash's, verbatim in BigInt): the anchor's
 * target x 2^((timeDiff - spacing x (heightDiff + 1)) / halfLife), the power by a cubic in 16-bit fixed point. 0 (no
 * valid bits) for an invalid anchor or a negative height difference.
 */
export function calculateASERTTarget(anchorBits: number, timeDiff: number | bigint, heightDiff: number | bigint,
  spacing = BLOCK_SPACING, halfLife = 172800, powLimit: bigint = POW_LIMIT): number {
  const anchor = deriveTarget(anchorBits, powLimit);
  const dh = BigInt(heightDiff);
  if (anchor === null || dh < 0n || dh > BigInt(INT_MAX)) {
    return 0;
  }
  const dt = BigInt(timeDiff);
  const hl = BigInt(halfLife);
  const radix = 1n << 16n;
  const expected = BigInt(spacing) * (dh + 1n);
  // beyond 256 half-lives every positive 256-bit anchor reaches the same bound
  if (dt >= expected + 256n * hl) {
    return targetToCompact(powLimit);
  }
  if (dt <= expected - 256n * hl) {
    return targetToCompact(1n);
  }
  // BigInt division truncates toward zero, as C++'s; >> floors (an arithmetic shift), as the signed shift does
  const exponent = (dt - expected) * radix / hl;
  const frac = BigInt.asUintN(16, exponent);
  const factor = radix + (BigInt.asUintN(64, 195766423245049n * frac + 971821376n * frac * frac +
    5127n * frac * frac * frac + (1n << 47n)) >> 48n);
  // a compact target has at most 23 significant bits: its trailing zeros set aside
  const anchorShift = Math.max(0, bitLength(anchor) - 23);
  const mantissa = BigInt.asUintN(64, anchor >> BigInt(anchorShift));
  let target = BigInt.asUintN(64, mantissa * factor);
  const shift = Number(exponent >> 16n) + anchorShift - 16;
  if (shift < 0) {
    target >>= BigInt(-shift);
  } else {
    if (shift >= 256 || target > (powLimit >> BigInt(shift))) {
      return targetToCompact(powLimit);
    }
    target <<= BigInt(shift);
  }
  return targetToCompact(target < 1n ? 1n : target > powLimit ? powLimit : target);
}

/** ASERT's anchor: the block before the first ASERT block (its bits), and its parent's time */
export interface AsertAnchor {
  height: number;
  bits: number;
  parentTime: number;
}

/** The bits of the block after `prev` under ASERT */
export function asertNextBits(anchor: AsertAnchor, prev: { height: number; time: number }, net: Network = NETWORK): number {
  return calculateASERTTarget(anchor.bits, prev.time - anchor.parentTime, prev.height - anchor.height, BLOCK_SPACING,
    net.asert?.halfLife);
}

/** When ASERT's schedule wants the block at `height`: the anchor's parent's time + 10 minutes a block from it */
export function asertScheduledTime(anchor: AsertAnchor, height: number): number {
  return anchor.parentTime + BLOCK_SPACING * (height - anchor.height + 1);
}

/** The blocks the projection and the recent change span (a day of blocks) */
export const ASERT_HORIZON_BLOCKS = 144;

export interface AsertState {
  active: true;
  activationHeight: number;
  anchorHeight: number;
  anchorBits: number;
  anchorParentTime: number;
  halfLife: number;
  spacing: number;
  tipHeight: number;
  tipBits: number;
  tipDifficulty: number;
  /** the next block's height, its exact bits, difficulty, and its change from the tip's (percent) */
  nextHeight: number;
  nextBits: number;
  nextDifficulty: number;
  nextChange: number;
  /** the tip's time against ASERT's schedule: positive, the chain is behind it (blocks slower: easier) */
  scheduleOffsetSeconds: number;
  scheduleOffsetHours: number;
  /** the difficulty change (percent) for each hour more behind the schedule, and for each half-life */
  changePerHour: number;
  changePerHalfLife: number;
  /** the last ASERT_HORIZON_BLOCKS blocks (or since the anchor): their pace (s/block) and the difficulty's change */
  recent: { blocks: number; fromHeight: number; seconds: number; pace: number; change: number } | null;
  /** at the recent pace, ASERT_HORIZON_BLOCKS more blocks: the difficulty then and its change from the tip's */
  projection: { blocks: number; pace: number; height: number; bits: number; difficulty: number; change: number } | null;
}

/**
 * ASERT's view after `tip` (whose next block ASERT sets): the next block's exact difficulty, the chain against the
 * schedule, and what the recent pace implies. `from`: an earlier block (ideally ASERT_HORIZON_BLOCKS back) for the
 * pace and the recent change.
 */
export function asertState(anchor: AsertAnchor, tip: { height: number; time: number; bits: number },
  from: { height: number; time: number; bits: number } | null, net: Network = NETWORK): AsertState {
  const halfLife = net.asert?.halfLife ?? 172800;
  const tipDifficulty = bitsToDifficulty(tip.bits);
  const nextBits = asertNextBits(anchor, tip, net);
  const nextDifficulty = bitsToDifficulty(nextBits);
  const offset = tip.time - asertScheduledTime(anchor, tip.height);
  const n = from ? tip.height - from.height : 0;
  const recent = from && n > 0 ? {
    blocks: n, fromHeight: from.height, seconds: tip.time - from.time, pace: (tip.time - from.time) / n,
    change: (tipDifficulty / bitsToDifficulty(from.bits) - 1) * 100,
  } : null;
  let projection: AsertState['projection'] = null;
  if (recent) {
    const pace = Math.max(0, recent.pace);
    const blocks = ASERT_HORIZON_BLOCKS;
    const bits = asertNextBits(anchor, { height: tip.height + blocks, time: tip.time + Math.round(blocks * pace) }, net);
    const difficulty = bitsToDifficulty(bits);
    projection = { blocks, pace, height: tip.height + blocks + 1, bits, difficulty, change: (difficulty / tipDifficulty - 1) * 100 };
  }
  return {
    active: true,
    activationHeight: anchor.height + 1,
    anchorHeight: anchor.height,
    anchorBits: anchor.bits,
    anchorParentTime: anchor.parentTime,
    halfLife,
    spacing: BLOCK_SPACING,
    tipHeight: tip.height,
    tipBits: tip.bits,
    tipDifficulty,
    nextHeight: tip.height + 1,
    nextBits,
    nextDifficulty,
    nextChange: (nextDifficulty / tipDifficulty - 1) * 100,
    scheduleOffsetSeconds: offset,
    scheduleOffsetHours: offset / 3600,
    changePerHour: (Math.pow(2, -3600 / halfLife) - 1) * 100,
    changePerHalfLife: -50,
    recent,
    projection,
  };
}
