import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { NETWORKS } from '../../chain/networks';
import {
  asertNextBits, asertScheduledTime, asertState, bitsToDifficulty, calculateASERTTarget, compactToTarget, POW_LIMIT,
  targetToCompact,
} from '../../chain/retarget';

// eCash's ASERT (aserti3-2d, Backbone 0.2.9's CalculateASERTTarget) against Bitcoin Cash Node's test vectors
// (download.bitcoincashnode.org/misc/data/asert/test_vectors/run01..run12) and against the C++ function itself.

const DIR = join(__dirname, 'asert');
const main = NETWORKS.ecash;

describe('aserti3-2d, bit for bit', () => {
  const runs = readdirSync(DIR).filter(f => /^run\d+$/.test(f)).sort();

  test('all twelve vector files are here', () => {
    expect(runs.length).toBe(12);
  });

  for (const run of runs) {
    test(`Bitcoin Cash Node's vectors: ${run}`, () => {
      const lines = readFileSync(join(DIR, run), 'utf8').split('\n');
      const header = (re: RegExp): string => {
        const l = lines.find(x => re.test(x));
        if (!l) {
          throw new Error(`${run}: no ${re}`);
        }
        return l.split(':')[1].trim();
      };
      const anchorHeight = BigInt(header(/^##\s+anchor height:/));
      const parentTime = BigInt(header(/^##\s+anchor (ancestor|parent) time:/));
      const anchorBits = parseInt(header(/^##\s+anchor nBits:/), 16);
      let rows = 0;
      for (const l of lines) {
        if (!l.trim() || l.startsWith('#')) {
          continue;
        }
        const [, height, time, target] = l.trim().split(/\s+/);
        const bits = calculateASERTTarget(anchorBits, BigInt(time) - parentTime, BigInt(height) - anchorHeight);
        if (bits !== parseInt(target, 16)) {
          throw new Error(`${run}: height ${height} time ${time}: ${bits.toString(16)}, expected ${target}`);
        }
        rows++;
      }
      expect(rows).toBeGreaterThan(0);
    });
  }

  test('Backbone\'s C++ CalculateASERTTarget on 400 inputs (anchors, invalid ones, the 256 half-life bounds)', () => {
    const cases = readFileSync(join(DIR, 'cpp-cases.txt'), 'utf8').split('\n').filter(l => l.trim() && !l.startsWith('#'));
    expect(cases.length).toBe(400);
    for (const c of cases) {
      const [bits, td, hd, out] = c.split(' ');
      expect(`${c}: ${calculateASERTTarget(parseInt(bits, 16), BigInt(td), BigInt(hd)).toString(16).padStart(8, '0')}`).toBe(`${c}: ${out}`);
    }
  });

  test('compact bits round trip as arith_uint256 does', () => {
    expect(targetToCompact(POW_LIMIT)).toBe(0x1d00ffff);
    expect(targetToCompact(1n)).toBe(0x01010000);
    expect(targetToCompact(0x80n)).toBe(0x02008000);
    expect(targetToCompact(compactToTarget(0x1901a6e1).target)).toBe(0x1901a6e1);
    expect(compactToTarget(0x04923456).negative).toBe(true);
  });
});

describe('eCash\'s ASERT from block 987,840', () => {
  // the anchor: block 987,839, its parent's time T0
  const T0 = 1_800_000_000;
  const anchor = { height: 987839, bits: 0x1901a6e1, parentTime: T0 };

  test('on schedule, the anchor\'s bits; a half-life behind, half the difficulty; ahead, double', () => {
    // the anchor itself on time (600 s after its parent): the first ASERT block keeps its bits
    expect(asertNextBits(anchor, { height: 987839, time: T0 + 600 }, main)).toBe(anchor.bits);
    expect(asertScheduledTime(anchor, 987839)).toBe(T0 + 600);
    expect(asertScheduledTime(anchor, 987940)).toBe(T0 + 600 * 102);
    const d = bitsToDifficulty(anchor.bits);
    const late = asertNextBits(anchor, { height: 987900, time: asertScheduledTime(anchor, 987900) + 172800 }, main);
    expect(bitsToDifficulty(late) / d).toBeCloseTo(0.5, 4);
    const early = asertNextBits(anchor, { height: 987900, time: asertScheduledTime(anchor, 987900) - 172800 }, main);
    expect(bitsToDifficulty(early) / d).toBeCloseTo(2, 4);
  });

  test('the state after a tip: next bits, the schedule, the recent pace and the projection', () => {
    // 288 blocks after the anchor at 12 minutes a block: 288 x 120 s = 9.6 h behind
    const tip = { height: 987839 + 288, time: T0 + 600 + 288 * 720, bits: 0 };
    tip.bits = asertNextBits(anchor, { height: tip.height - 1, time: tip.time - 720 }, main);
    const from = { height: tip.height - 144, time: tip.time - 144 * 720, bits: asertNextBits(anchor, { height: tip.height - 145, time: tip.time - 145 * 720 }, main) };
    const s = asertState(anchor, tip, from, main);
    expect(s.active).toBe(true);
    expect(s.activationHeight).toBe(987840);
    expect(s.nextHeight).toBe(tip.height + 1);
    expect(s.nextBits).toBe(asertNextBits(anchor, tip, main));
    expect(s.scheduleOffsetSeconds).toBe(288 * 120);
    expect(s.scheduleOffsetHours).toBeCloseTo(9.6, 10);
    // behind schedule: easier, by about 2^(-9.6/48) - 1 = -12.9% since the anchor
    expect(s.nextDifficulty / bitsToDifficulty(anchor.bits)).toBeCloseTo(Math.pow(2, -9.6 / 48), 3);
    expect(s.nextChange).toBeLessThan(0);
    expect(s.changePerHour).toBeCloseTo((Math.pow(2, -1 / 48) - 1) * 100, 10);
    expect(s.recent!.pace).toBe(720);
    expect(s.recent!.change).toBeLessThan(0);
    // 144 more blocks at 720 s: 4.8 h more behind
    expect(s.projection!.height).toBe(tip.height + 145);
    expect(s.projection!.difficulty / bitsToDifficulty(anchor.bits)).toBeCloseTo(Math.pow(2, -14.4 / 48), 3);
  });
});
