import {
  calcAsertAdjustment,
  calcBitsDifference,
  calcDifficultyAdjustment,
  DifficultyAdjustment,
} from '../../api/difficulty-adjustment';
import { NETWORKS } from '../../chain/networks';
import { asertNextBits, bitsToDifficulty } from '../../chain/retarget';

describe('Mempool Difficulty Adjustment', () => {
  test('should calculate Difficulty Adjustments properly', () => {
    const dt = (dtString) => {
      return Math.floor(new Date(dtString).getTime() / 1000);
    };

    const vectors = [
      [ // Vector 1 (normal adjustment)
        [ // Inputs
          dt('2024-02-02T15:42:06.000Z'), // Last DA time (in seconds)
          dt('2024-02-08T14:43:05.000Z'), // timestamp of 504 blocks ago (in seconds)
          dt('2024-02-11T22:43:01.000Z'), // Current time (now) (in seconds)
          830027,                         // Current block height
          7.333505241141637,             // Previous retarget % (Passed through)
          'mainnet',                      // Network (if testnet, next value is non-zero)
          0,                              // Latest block timestamp in seconds (only used if difficulty already locked in)
        ],
        { // Expected Result
          progressPercent: 71.97420634920636,
          difficultyChange: 8.512745140778843,
          estimatedRetargetDate: 1708004001715,
          remainingBlocks: 565,
          remainingTime: 312620715,
          previousRetarget: 7.333505241141637,
          previousTime: 1706888526,
          nextRetargetHeight: 830592,
          timeAvg: 553311,
          adjustedTimeAvg: 553311,
          timeOffset: 0,
          expectedBlocks: 1338.0916666666667,
        },
      ],
      [ // Vector 2 (within quarter-epoch overlap)
        [ // Inputs
          dt('2022-08-18T11:07:00.000Z'), // Last DA time (in seconds)
          dt('2022-08-16T03:16:54.000Z'), // timestamp of 504 blocks ago (in seconds)
          dt('2022-08-19T14:03:53.000Z'), // Current time (now) (in seconds)
          750134,                         // Current block height
          0.6280047707459726,             // Previous retarget % (Passed through)
          'mainnet',                      // Network (if testnet, next value is non-zero)
          0,                              // Latest block timestamp in seconds (only used if difficulty already locked in)
        ],
        { // Expected Result
          progressPercent: 9.027777777777777,
          difficultyChange: 1.0420538959004633,
          estimatedRetargetDate: 1662009048328,
          remainingBlocks: 1834,
          remainingTime: 1091215328,
          previousRetarget: 0.6280047707459726,
          previousTime: 1660820820,
          nextRetargetHeight: 751968,
          timeAvg: 533038,
          adjustedTimeAvg: 594992,
          timeOffset: 0,
          expectedBlocks: 161.68833333333333,
        },
      ],
      [ // Vector 3 (testnet)
        [ // Inputs
          dt('2022-08-18T11:07:00.000Z'), // Last DA time (in seconds)
          dt('2022-08-16T03:16:54.000Z'), // timestamp of 504 blocks ago (in seconds)
          dt('2022-08-19T14:03:53.000Z'), // Current time (now) (in seconds)
          750134,                         // Current block height
          0.6280047707459726,             // Previous retarget % (Passed through)
          'testnet',                      // Network
          dt('2022-08-19T13:52:46.000Z'), // Latest block timestamp in seconds
        ],
        { // Expected Result is same other than timeOffset
          progressPercent: 9.027777777777777,
          difficultyChange: 1.0420538959004633,
          estimatedRetargetDate: 1662009048328,
          remainingBlocks: 1834,
          remainingTime: 1091215328,
          previousTime: 1660820820,
          previousRetarget: 0.6280047707459726,
          nextRetargetHeight: 751968,
          timeAvg: 533038,
          adjustedTimeAvg: 594992,
          timeOffset: -667000, // 11 min 7 seconds since last block (testnet only)
          // If we add time avg to abs(timeOffset) it makes exactly 1200000 ms, or 20 minutes
          expectedBlocks: 161.68833333333333,
        },
      ],
      [ // Vector 4 (mainnet lock-in (epoch ending 788255))
        [ // Inputs
          dt('2023-04-20T09:57:33.000Z'), // Last DA time (in seconds)
          dt('2022-08-16T03:16:54.000Z'), // timestamp of 504 blocks ago (in seconds)
          dt('2023-05-04T14:54:09.000Z'), // Current time (now) (in seconds)
          788255,                         // Current block height
          1.7220298879531821,             // Previous retarget % (Passed through)
          'mainnet',                      // Network (if testnet, next value is non-zero)
          dt('2023-05-04T14:54:26.000Z'), // Latest block timestamp in seconds
        ],
        { // Expected Result
          progressPercent: 99.95039682539682,
          difficultyChange: -1.4512637555574193,
          estimatedRetargetDate: 1683212658129,
          remainingBlocks: 1,
          remainingTime: 609129,
          previousRetarget: 1.7220298879531821,
          previousTime: 1681984653,
          nextRetargetHeight: 788256,
          timeAvg: 609129,
          adjustedTimeAvg: 609129,
          timeOffset: 0,
          expectedBlocks: 2045.66,
        },
      ],
    ] as [[number, number, number, number, number, string, number], DifficultyAdjustment][];

    for (const vector of vectors) {
      const result = calcDifficultyAdjustment(...vector[0]);
      // previousRetarget is passed through untouched
      expect(result.previousRetarget).toStrictEqual(vector[0][4]);
      expect(result).toStrictEqual(vector[1]);
    }
  });

  test('should calculate Difficulty change from bits fields of two blocks', () => {
    // Check same exponent + check min max for output
    expect(calcBitsDifference(0x1d000200, 0x1d000100)).toEqual(100);
    expect(calcBitsDifference(0x1d000400, 0x1d000100)).toEqual(300);
    expect(calcBitsDifference(0x1d000800, 0x1d000100)).toEqual(300); // Actually 700
    expect(calcBitsDifference(0x1d000100, 0x1d000200)).toEqual(-50);
    expect(calcBitsDifference(0x1d000100, 0x1d000400)).toEqual(-75);
    expect(calcBitsDifference(0x1d000100, 0x1d000800)).toEqual(-75); // Actually -87.5
    // Check new higher exponent
    expect(calcBitsDifference(0x1c000200, 0x1d000001)).toEqual(100);
    expect(calcBitsDifference(0x1c000400, 0x1d000001)).toEqual(300);
    expect(calcBitsDifference(0x1c000800, 0x1d000001)).toEqual(300);
    expect(calcBitsDifference(0x1c000100, 0x1d000002)).toEqual(-50);
    expect(calcBitsDifference(0x1c000100, 0x1d000004)).toEqual(-75);
    expect(calcBitsDifference(0x1c000100, 0x1d000008)).toEqual(-75);
    // Check new lower exponent
    expect(calcBitsDifference(0x1d000002, 0x1c000100)).toEqual(100);
    expect(calcBitsDifference(0x1d000004, 0x1c000100)).toEqual(300);
    expect(calcBitsDifference(0x1d000008, 0x1c000100)).toEqual(300);
    expect(calcBitsDifference(0x1d000001, 0x1c000200)).toEqual(-50);
    expect(calcBitsDifference(0x1d000001, 0x1c000400)).toEqual(-75);
    expect(calcBitsDifference(0x1d000001, 0x1c000800)).toEqual(-75);
    // Check error when exponents are too far apart
    expect(() => calcBitsDifference(0x1d000001, 0x1a000800)).toThrow(
      /Impossible exponent difference/
    );
    // Check invalid inputs
    expect(() => calcBitsDifference(0x7f000001, 0x1a000800)).toThrow(
      /Invalid bits/
    );
    expect(() => calcBitsDifference(0, 0x1a000800)).toThrow(/Invalid bits/);
    expect(() => calcBitsDifference(100.2783, 0x1a000800)).toThrow(
      /Invalid bits/
    );
    expect(() => calcBitsDifference(0x00800000, 0x1a000800)).toThrow(
      /Invalid bits/
    );
    expect(() => calcBitsDifference(0x1c000000, 0x1a000800)).toThrow(
      /Invalid bits/
    );
  });
});

// eCash mainnet: the dampened 288-block windows until block 987,840, then ASERT, a retarget every block
describe('eCash difficulty adjustment around ASERT (block 987,840)', () => {
  const main = NETWORKS.ecash;
  const A = 987840;
  const T0 = 1_800_000_000; // block 987,838's time
  const BITS = 0x1901a6e1;
  const anchor = { height: A - 1, bits: BITS, parentTime: T0 };

  test('an earlier window: the dampened retarget as before, and ASERT ahead', () => {
    // tip 987,400 in the window 987,264..987,551 at 500 s a block
    const start = T0 - 576 * 600;
    const da = calcDifficultyAdjustment(start, null, start + 136 * 500, 987400, 2, 'mainnet', start + 136 * 500, 1e15, main);
    expect(da.nextRetargetHeight).toBe(987552);
    expect(da.remainingBlocks).toBe(152);
    // the pace so far: 136 x 500 s over 137 blocks (upstream's measure), dampened: (6 x old + measured) / 7
    expect(da.difficultyChange).toBeCloseTo((7 / (6 + (136 * 500 / 137) / 600) - 1) * 100, 6);
    expect(da.asert).toEqual({ active: false, activationHeight: A, blocksLeft: 440, estimatedDate: (start + 136 * 500 + 440 * 500) * 1000, halfLife: 172800, spacing: 600 });
  });

  test('the last window: it ends at ASERT\'s first block, which makes no dampened retarget', () => {
    const start = T0 - 286 * 600; // block 987,552's time
    const now = start + 148 * 400; // tip 987,700, blocks every 400 s: a dampened retarget would raise the difficulty
    const da = calcDifficultyAdjustment(start, null, now, 987700, 1.5, 'mainnet', now, 1e15, main);
    expect(da.nextRetargetHeight).toBe(A);
    expect(da.remainingBlocks).toBe(140);
    expect(da.difficultyChange).toBe(0);
    expect(da.asert).toMatchObject({ active: false, activationHeight: A, blocksLeft: 140 });
    expect((da.asert as any).estimatedDate).toBe((now + 140 * 400) * 1000);
    // betanet: no ASERT
    expect(calcDifficultyAdjustment(start, null, now, 987700, 1.5, 'mainnet', now, 1e15, NETWORKS.ecashbeta).asert).toBeUndefined();
  });

  test('tip 987,839 (the anchor): block 987,840\'s exact bits', () => {
    const tip = { height: A - 1, time: T0 + 900, bits: BITS }; // 300 s late
    const da = calcAsertAdjustment(anchor, tip, 0x1901b000, null, T0 + 1000, main);
    const next = asertNextBits(anchor, tip, main);
    expect(da.asert).toMatchObject({ active: true, activationHeight: A, anchorHeight: A - 1, nextHeight: A, nextBits: next, scheduleOffsetSeconds: 300 });
    expect(next).not.toBe(BITS); // 300 s behind: a little easier
    expect(da.difficultyChange).toBeCloseTo((bitsToDifficulty(next) / bitsToDifficulty(BITS) - 1) * 100, 10);
    expect(da.difficultyChange).toBeCloseTo((Math.pow(2, -300 / 172800) - 1) * 100, 2);
    expect(da.remainingBlocks).toBe(1);
    expect(da.nextRetargetHeight).toBe(A);
    expect(da.previousTime).toBe(T0 + 900);
    expect(da.timeAvg).toBe(600000);
  });

  test('tip 987,840 and later: per block, the schedule, the recent pace', () => {
    // 987,840 on time: block 987,841 keeps the anchor's bits
    const t840 = { height: A, time: T0 + 1200, bits: asertNextBits(anchor, { height: A - 1, time: T0 + 600 }, main) };
    const d0 = calcAsertAdjustment(anchor, t840, BITS, { height: A - 1, time: T0 + 600, bits: BITS }, T0 + 1300, main);
    expect((d0.asert as any).nextBits).toBe(BITS);
    expect(d0.difficultyChange).toBe(0);
    expect((d0.asert as any).scheduleOffsetSeconds).toBe(0);
    expect(d0.nextRetargetHeight).toBe(A + 1);
    // 1,000 blocks on at 540 s a block: 1000 x 60 s = 16.7 h ahead, harder
    const h = A + 1000;
    const time = T0 + 600 + 1001 * 540;
    const tip = { height: h, time, bits: asertNextBits(anchor, { height: h - 1, time: time - 540 }, main) };
    const from = { height: h - 144, time: time - 144 * 540, bits: asertNextBits(anchor, { height: h - 145, time: time - 145 * 540 }, main) };
    const da = calcAsertAdjustment(anchor, tip, asertNextBits(anchor, { height: h - 2, time: time - 1080 }, main), from, time + 60, main);
    const s = da.asert as any;
    expect(s.scheduleOffsetSeconds).toBe(-1001 * 60);
    expect(s.nextBits).toBe(asertNextBits(anchor, tip, main));
    expect(da.difficultyChange).toBeGreaterThan(0);
    expect(da.previousRetarget).toBeGreaterThan(0);
    expect(s.recent).toMatchObject({ blocks: 144, fromHeight: h - 144, pace: 540 });
    expect(s.recent.change).toBeGreaterThan(0);
    expect(s.projection.difficulty).toBeGreaterThan(s.nextDifficulty);
    expect(da.timeAvg).toBe(540000);
    expect(da.remainingBlocks).toBe(1);
    expect(da.progressPercent).toBeCloseTo(10, 10);
  });
});

