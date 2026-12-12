import { NETWORKS } from '../../chain/networks';
import { canSpendCoinbase, coinbaseMaturity, coinbaseState, maturesAt, maxCoinbaseMaturity } from '../../chain/maturity';

// eCash 1.4.0 (Backbone 0.2.10): coinbases from block 987,840 need 4,032 confirmations, older ones Bitcoin's 100

const main = NETWORKS.ecash;
const beta = NETWORKS.ecashbeta;
const A = 987840;

describe('coinbase maturity', () => {
  test('100 below block 987,840, 4,032 from it; betanet and testnet 100', () => {
    expect(coinbaseMaturity(A - 1, main)).toBe(100);
    expect(coinbaseMaturity(A, main)).toBe(4032);
    expect(coinbaseMaturity(A + 10000, main)).toBe(4032);
    expect(coinbaseMaturity(A, beta)).toBe(100);
    expect(coinbaseMaturity(A, NETWORKS.ecashtest)).toBe(100);
    expect(maxCoinbaseMaturity(main)).toBe(4032);
    expect(maxCoinbaseMaturity(beta)).toBe(100);
  });

  test('a coinbase at 987,839: spendable in block 987,939', () => {
    const h = A - 1;
    expect(maturesAt(h, main)).toBe(h + 100);
    expect(canSpendCoinbase(h, h + 99, main)).toBe(false);
    expect(canSpendCoinbase(h, h + 100, main)).toBe(true);
    expect(canSpendCoinbase(h, h + 101, main)).toBe(true);
    expect(coinbaseState(h, h + 98, main)).toEqual({ maturity: 100, maturesAt: h + 100, blocksLeft: 2, immature: true });
    expect(coinbaseState(h, h + 99, main)).toEqual({ maturity: 100, maturesAt: h + 100, blocksLeft: 1, immature: true });
    expect(coinbaseState(h, h + 100, main).immature).toBe(false);
  });

  test('a coinbase at 987,840: not at 100 confirmations, spendable in block 991,872', () => {
    const h = A;
    expect(maturesAt(h, main)).toBe(991872);
    expect(canSpendCoinbase(h, h + 100, main)).toBe(false);
    expect(canSpendCoinbase(h, h + 101, main)).toBe(false);
    expect(canSpendCoinbase(h, h + 4031, main)).toBe(false);
    expect(canSpendCoinbase(h, h + 4032, main)).toBe(true);
    expect(canSpendCoinbase(h, h + 4033, main)).toBe(true);
    expect(coinbaseState(h, h + 100, main)).toEqual({ maturity: 4032, maturesAt: 991872, blocksLeft: 3932, immature: true });
    expect(coinbaseState(h, h + 4031, main).blocksLeft).toBe(1);
    expect(coinbaseState(h, h + 4032, main)).toEqual({ maturity: 4032, maturesAt: 991872, blocksLeft: 0, immature: false });
    // betanet: Bitcoin's
    expect(canSpendCoinbase(h, h + 100, beta)).toBe(true);
  });
});

describe('an address\'s immature coinbase outputs', () => {
  const cb = (h: number) => 'c'.repeat(58) + String(h).padStart(6, '0');
  const hash = (h: number) => 'b'.repeat(58) + String(h).padStart(6, '0');
  const utxo = (txid: string, h: number, value = 1000, vout = 0) => ({ txid, vout, value, status: { confirmed: true, block_height: h, block_hash: hash(h) } });
  const coinbaseTxid = async (blockHash: string) => cb(Number(blockHash.slice(58)));

  test('only coinbases not yet mature; not a block\'s other transactions, not unconfirmed ones', async () => {
    const tip = A + 150;
    const utxos = [
      utxo(cb(A - 1), A - 1),             // 100 blocks: mature at A + 99
      utxo(cb(A - 60), A - 60, 5),        // mature
      utxo(cb(A), A, 2000),               // 4,032: immature until 991,872
      utxo(cb(A + 100), A + 100, 3000),
      utxo('d'.repeat(64), A + 100, 7),   // a transaction of that block, not its coinbase
      { txid: 'e'.repeat(64), vout: 0, value: 9, status: { confirmed: false } },
    ];
    const out = await (await import('../../chain/maturity')).immatureOutputs(utxos, tip, coinbaseTxid, main);
    expect(out.map(o => o.height)).toEqual([A, A + 100]);
    expect(out[0]).toEqual({ txid: cb(A), vout: 0, value: 2000, height: A, maturesAt: A + 4032, blocksLeft: 4032 - 150 });
    // a coinbase just before the switch, 99 blocks old: still immature, one block to go
    const out2 = await (await import('../../chain/maturity')).immatureOutputs([utxo(cb(A - 1), A - 1)], A + 98, coinbaseTxid, main);
    expect(out2).toEqual([{ txid: cb(A - 1), vout: 0, value: 1000, height: A - 1, maturesAt: A + 99, blocksLeft: 1 }]);
  });
});
