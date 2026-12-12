import config from '../config';
import { l2Role, nodeSidechain } from '../chain/profile';
import * as retarget from '../chain/retarget';
import { Network, NETWORK } from '../chain/networks';
import { IDifficultyAdjustment } from '../mempool.interfaces';
import blocks from './blocks';

export interface DifficultyAdjustment {
  progressPercent: number;       // Percent: 0 to 100
  difficultyChange: number;      // Percent: -75 to 300
  estimatedRetargetDate: number; // Unix time in ms
  remainingBlocks: number;       // Block count
  remainingTime: number;         // Duration of time in ms
  previousRetarget: number;      // Percent: -75 to 300
  previousTime: number;          // Unix time in ms
  nextRetargetHeight: number;    // Block Height
  timeAvg: number;               // Duration of time in ms
  adjustedTimeAvg;               // Expected block interval with hashrate implied over last 504 blocks
  timeOffset: number;            // (Testnet) Time since last block (cap @ 20min) in ms
  expectedBlocks: number;         // Block count
  asert?: AsertInfo;             // eCash Explorer: ASERT (mainnet from block 987,840), absent on networks without it
}

/**
 * eCash Explorer: ASERT in the difficulty adjustment. Before its first block: when it starts (the last 288-block
 * window ends there, without a retarget of its own); from it (the next block's difficulty is ASERT's): its state
 * (chain/retarget.ts asertState), where the upstream fields describe the next block (remainingBlocks 1,
 * nextRetargetHeight the tip + 1, difficultyChange the next block's exact change)
 */
export type AsertInfo = retarget.AsertState | {
  active: false;
  activationHeight: number;
  /** blocks until ASERT sets a block's difficulty (that block included) */
  blocksLeft: number;
  /** unix ms of ASERT's first block at the current pace */
  estimatedDate: number;
  halfLife: number;
  spacing: number;
};

/**
 * Calculate the difficulty increase/decrease by using the `bits` integer contained in two
 * block headers.
 *
 * Warning: Only compare `bits` from blocks in two adjacent difficulty periods. This code
 * assumes the maximum difference is x4 or /4 (as per the protocol) and will throw an
 * error if an exponent difference of 2 or more is seen.
 *
 * @param {number} oldBits The 32 bit `bits` integer from a block header.
 * @param {number} newBits The 32 bit `bits` integer from a block header in the next difficulty period.
 * @returns {number} A floating point decimal of the difficulty change from old to new.
 *          (ie. 21.3 means 21.3% increase in difficulty, -21.3 is a 21.3% decrease in difficulty)
 */
export function calcBitsDifference(oldBits: number, newBits: number): number {
  // Must be
  // - integer
  // - highest exponent is 0x20, so max value (as integer) is 0x207fffff
  // - min value is 1 (exponent = 0)
  // - highest bit of the number-part is +- sign, it must not be 1
  const verifyBits = (bits: number): void => {
    if (
      Math.floor(bits) !== bits ||
      bits > 0x207fffff ||
      bits < 1 ||
      (bits & 0x00800000) !== 0 ||
      (bits & 0x007fffff) === 0
    ) {
      throw new Error('Invalid bits');
    }
  };
  verifyBits(oldBits);
  verifyBits(newBits);

  // No need to mask exponents because we checked the bounds above
  const oldExp = oldBits >> 24;
  const newExp = newBits >> 24;
  const oldNum = oldBits & 0x007fffff;
  const newNum = newBits & 0x007fffff;
  // The diff can only possibly be 1, 0, -1
  // (because maximum difficulty change is x4 or /4 (2 bits up or down))
  let result: number;
  switch (newExp - oldExp) {
    // New less than old, target lowered, difficulty increased
    case -1:
      result = ((oldNum << 8) * 100) / newNum - 100;
      break;
    // Same exponent, compare numbers as is.
    case 0:
      result = (oldNum * 100) / newNum - 100;
      break;
    // Old less than new, target raised, difficulty decreased
    case 1:
      result = (oldNum * 100) / (newNum << 8) - 100;
      break;
    default:
      throw new Error('Impossible exponent difference');
  }

  // Min/Max values
  return result > 300 ? 300 : result < -75 ? -75 : result;
}

export function calcDifficultyAdjustment(
  DATime: number,
  quarterEpochTime: number | null,
  nowSeconds: number,
  blockHeight: number,
  previousRetarget: number,
  network: string,
  latestBlockTimestamp: number,
  difficulty = 0,
  net: Network = NETWORK,
): DifficultyAdjustment {
  // eCash Explorer: the period the next block is in (chain/retarget.ts): Bitcoin's 2016 blocks, or mainnet's 288 from
  // its fork block; `difficulty` (the tip's) gives the change the fork block's fixed difficulty makes
  const EPOCH_BLOCK_LENGTH = blockHeight >= 0 ? retarget.nextRetarget(blockHeight, net) - retarget.periodStart(blockHeight, net) : 2016;
  const BLOCK_SECONDS_TARGET = 600; // Bitcoin mainnet
  const TESTNET_MAX_BLOCK_SECONDS = 1200; // Bitcoin testnet

  const diffSeconds = Math.max(0, nowSeconds - DATime);
  const blocksInEpoch = (blockHeight >= 0) ? blockHeight - retarget.periodStart(blockHeight, net) : 0;
  const progressPercent = (blockHeight >= 0) ? blocksInEpoch / EPOCH_BLOCK_LENGTH * 100 : 100;
  const remainingBlocks = EPOCH_BLOCK_LENGTH - blocksInEpoch;
  const nextRetargetHeight = (blockHeight >= 0) ? blockHeight + remainingBlocks : 0;
  const expectedBlocks = diffSeconds / BLOCK_SECONDS_TARGET;
  const actualTimespan = (blocksInEpoch === EPOCH_BLOCK_LENGTH - 1 ? latestBlockTimestamp : nowSeconds) - DATime;

  let difficultyChange = 0;
  let timeAvgSecs = blocksInEpoch ? diffSeconds / blocksInEpoch : BLOCK_SECONDS_TARGET;
  let adjustedTimeAvgSecs = timeAvgSecs;

  // eCash Explorer: the fork block's reset, or mainnet's dampened retarget: eCash's rule at the pace so far (none at
  // ASERT's first block, where the last window ends)
  const ecashRule = blockHeight >= 0 && (retarget.forkDifficulty(nextRetargetHeight, net) !== null || EPOCH_BLOCK_LENGTH !== 2016);
  if (ecashRule) {
    const pace = actualTimespan / (blocksInEpoch + 1);
    difficultyChange = (retarget.estimateFactor(nextRetargetHeight, pace, difficulty, net) - 1) * 100;
  } else if (quarterEpochTime && blocksInEpoch < 503) {
    // for the first 504 blocks of the epoch, calculate the expected avg block interval
    // from a sliding window over the last 504 blocks
    const timeLastEpoch = DATime - quarterEpochTime;
    const adjustedTimeLastEpoch = timeLastEpoch * (1 + (previousRetarget / 100));
    const adjustedTimeSpan = diffSeconds + adjustedTimeLastEpoch;
    adjustedTimeAvgSecs = adjustedTimeSpan / 503;
    difficultyChange = (BLOCK_SECONDS_TARGET / (adjustedTimeSpan / 504) - 1) * 100;
  } else {
    difficultyChange = (BLOCK_SECONDS_TARGET / (actualTimespan / (blocksInEpoch + 1)) - 1) * 100;
  }

  // Max increase is x4 (+300%) (eCash's rule has its own bounds)
  if (!ecashRule && difficultyChange > 300) {
    difficultyChange = 300;
  }
  // Max decrease is /4 (-75%)
  if (!ecashRule && difficultyChange < -75) {
    difficultyChange = -75;
  }

  // Testnet difficulty is set to 1 after 20 minutes of no blocks,
  // therefore the time between blocks will always be below 20 minutes (1200s).
  let timeOffset = 0;
  if (network === 'testnet') {
    if (timeAvgSecs > TESTNET_MAX_BLOCK_SECONDS) {
      timeAvgSecs = TESTNET_MAX_BLOCK_SECONDS;
    }

    const secondsSinceLastBlock = nowSeconds - latestBlockTimestamp;
    if (secondsSinceLastBlock + timeAvgSecs > TESTNET_MAX_BLOCK_SECONDS) {
      timeOffset = -Math.min(secondsSinceLastBlock, TESTNET_MAX_BLOCK_SECONDS) * 1000;
    }
  }

  const timeAvg = Math.floor(timeAvgSecs * 1000);
  const adjustedTimeAvg = Math.floor(adjustedTimeAvgSecs * 1000);
  const remainingTime = remainingBlocks * adjustedTimeAvg;
  const estimatedRetargetDate = remainingTime + nowSeconds * 1000;

  const da: DifficultyAdjustment = {
    progressPercent,
    difficultyChange,
    estimatedRetargetDate,
    remainingBlocks,
    remainingTime,
    previousRetarget,
    previousTime: DATime,
    nextRetargetHeight,
    timeAvg,
    adjustedTimeAvg,
    timeOffset,
    expectedBlocks,
  };
  // eCash Explorer: ASERT to come: its first block, at this period's pace from the tip
  const first = retarget.asertHeight(net);
  if (first !== null && blockHeight >= 0 && blockHeight + 1 < first) {
    const pace = blocksInEpoch > 0 ? diffSeconds / blocksInEpoch : BLOCK_SECONDS_TARGET;
    da.asert = {
      active: false, activationHeight: first, blocksLeft: first - blockHeight,
      estimatedDate: Math.floor((nowSeconds + (first - blockHeight) * pace) * 1000),
      halfLife: net.asert!.halfLife, spacing: BLOCK_SECONDS_TARGET,
    };
  }
  return da;
}

/**
 * eCash Explorer: the difficulty adjustment under ASERT (the next block's difficulty is ASERT's): the upstream fields
 * for the next block (every block retargets), and ASERT's state. `parentBits`: the tip's parent's (for the tip's
 * own change), `from`: a block up to 144 back (the recent pace).
 */
export function calcAsertAdjustment(
  anchor: retarget.AsertAnchor,
  tip: { height: number; time: number; bits: number },
  parentBits: number | null,
  from: { height: number; time: number; bits: number } | null,
  nowSeconds: number,
  net: Network = NETWORK,
): DifficultyAdjustment {
  const state = retarget.asertState(anchor, tip, from, net);
  const pace = state.recent && state.recent.pace > 0 ? state.recent.pace : 600;
  const timeAvg = Math.floor(pace * 1000);
  const sinceTip = Math.max(0, nowSeconds - tip.time);
  return {
    progressPercent: Math.min(100, sinceTip / 600 * 100),
    difficultyChange: state.nextChange,
    estimatedRetargetDate: nowSeconds * 1000 + timeAvg,
    remainingBlocks: 1,
    remainingTime: timeAvg,
    previousRetarget: parentBits ? retarget.bitsChange(parentBits, tip.bits) : 0,
    previousTime: tip.time,
    nextRetargetHeight: tip.height + 1,
    timeAvg,
    adjustedTimeAvg: timeAvg,
    timeOffset: 0,
    expectedBlocks: sinceTip / 600,
    asert: state,
  };
}

class DifficultyAdjustmentApi {
  public getDifficultyAdjustment(): IDifficultyAdjustment | null {
    const DATime = blocks.getLastDifficultyAdjustmentTime();
    const previousRetarget = blocks.getPreviousDifficultyRetarget();
    const blockHeight = blocks.getCurrentBlockHeight();
    const blocksCache = blocks.getBlocks();
    const latestBlock = blocksCache[blocksCache.length - 1];
    if (!latestBlock) {
      return null;
    }
    const nowSeconds = Math.floor(new Date().getTime() / 1000);
    const quarterEpochBlockTime = blocks.getQuarterEpochBlockTime();

    // eCash Explorer: ASERT sets the next block's difficulty: exactly, from its anchor (blocks.ts fetches it); until
    // the anchor is read, the window rule's view of a one-block period (no change foreseen)
    const asertBlocks = blocks.getAsertBlocks();
    const sidechain = l2Role() === 'full' || nodeSidechain();
    if (!sidechain && retarget.isAsert(blockHeight + 1) && asertBlocks.anchor && latestBlock.height === blockHeight) {
      const parent = blocksCache.find(b => b.height === blockHeight - 1);
      return calcAsertAdjustment(asertBlocks.anchor, { height: latestBlock.height, time: latestBlock.timestamp, bits: latestBlock.bits },
        parent?.bits ?? null, asertBlocks.from, nowSeconds);
    }

    const da = calcDifficultyAdjustment(
      DATime, quarterEpochBlockTime, nowSeconds, blockHeight, previousRetarget,
      config.MEMPOOL.NETWORK, latestBlock.timestamp, latestBlock.difficulty
    );
    // Chains Explorer: a sidechain has no difficulty (its blocks come with its BMM on eCash; the Core view gives
    // difficulty 1 throughout; Flush's are blocks of stake): the epoch's timing stays, no difficulty change is foreseen
    return sidechain ? { ...da, difficultyChange: 0, previousRetarget: 0, asert: undefined } : da;
  }
}

export default new DifficultyAdjustmentApi();
