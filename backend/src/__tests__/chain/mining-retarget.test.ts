// The mining page's retarget view (chain/mining.ts retargetState) on mainnet, around ASERT's first block (987,840)
jest.mock('../../config', () => {
  const actual = jest.requireActual('../../config').default;
  return { __esModule: true, default: { ...actual, CHAIN: { ...actual.CHAIN, NETWORK: 'ecash' } } };
});

import { retargetState } from '../../chain/mining';
import { asertNextBits, bitsToDifficulty } from '../../chain/retarget';

const A = 987840;
const T0 = 1_800_000_000;
const BITS = 0x1901a6e1;
const p = { minDifficultyBlocks: false };

describe('mining retarget view around ASERT', () => {
  test('the last window: ASERT starts at 987,840, no dampened retarget there', () => {
    const r = retargetState(p, { height: 987700, time: T0, difficulty: 1e15 }, { height: 987552, time: T0 - 148 * 400 });
    expect(r.rule).toBe('asert-start');
    expect(r.nextRetarget).toBe(A);
    expect(r.asertHeight).toBe(A);
    expect(r.blocksLeft).toBe(140);
    expect(r.change).toBe(0);
    expect(r.nextDifficulty).toBe(1e15);
    expect(r.eta).toBe(T0 + 140 * 400);
  });

  test('an earlier window: dampened as before', () => {
    const r = retargetState(p, { height: 987400, time: T0, difficulty: 1e15 }, { height: 987264, time: T0 - 136 * 600 });
    expect(r.rule).toBe('dampened');
    expect(r.nextRetarget).toBe(987552);
  });

  test('under ASERT: the next block\'s exact difficulty; without the anchor, none foreseen', () => {
    const anchor = { height: A - 1, bits: BITS, parentTime: T0 };
    const tip = { height: A + 10, time: T0 + 600 * 12 + 3600, bits: BITS };
    const r = retargetState(p, { height: tip.height, time: tip.time, difficulty: bitsToDifficulty(BITS) }, null,
      { anchor, tipBits: BITS, from: { height: A - 1, time: T0 + 600, bits: BITS } });
    expect(r.rule).toBe('asert');
    expect(r.nextRetarget).toBe(A + 11);
    expect(r.blocksLeft).toBe(1);
    expect(r.asert.nextBits).toBe(asertNextBits(anchor, tip));
    expect(r.asert.scheduleOffsetSeconds).toBe(3600);
    expect(r.nextDifficulty).toBe(bitsToDifficulty(asertNextBits(anchor, tip)));
    expect(r.change).toBeLessThan(0);
    const none = retargetState(p, { height: tip.height, time: tip.time, difficulty: 1 }, null, { anchor: null, tipBits: BITS, from: null });
    expect(none.rule).toBe('asert');
    expect(none.change).toBeNull();
  });
});
