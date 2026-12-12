import { Network, NETWORK } from './networks';

/**
 * Coinbase maturity (eCash 1.4.0, Backbone 0.2.10): a coinbase mined at height h can be spent in a block at height H
 * when H - h >= coinbaseMaturity(h): Bitcoin's 100 below mainnet's block 987,840, 4,032 from it (betanet and testnet:
 * 100 throughout). It is immature while the chain has not reached that first block (as Bitcoin Core's wallet counts
 * it): matures at h + maturity, in (h + maturity - tip) blocks.
 */

export const BITCOIN_COINBASE_MATURITY = 100;

/** The confirmations a coinbase mined at `height` needs */
export function coinbaseMaturity(height: number, net: Network = NETWORK): number {
  const m = net.coinbaseMaturity;
  return m && height >= m.height ? m.blocks : BITCOIN_COINBASE_MATURITY;
}

/** The most any coinbase needs on this network (how far back an immature one can be) */
export function maxCoinbaseMaturity(net: Network = NETWORK): number {
  return Math.max(BITCOIN_COINBASE_MATURITY, net.coinbaseMaturity?.blocks ?? 0);
}

/** The first block that may spend a coinbase mined at `height` */
export function maturesAt(height: number, net: Network = NETWORK): number {
  return height + coinbaseMaturity(height, net);
}

/** Whether a block at `spendHeight` may spend a coinbase mined at `height` (the consensus check) */
export function canSpendCoinbase(height: number, spendHeight: number, net: Network = NETWORK): boolean {
  return spendHeight - height >= coinbaseMaturity(height, net);
}

/** A coinbase mined at `height` against the tip: immature, and the blocks until it matures (0 once mature) */
export function coinbaseState(height: number, tip: number, net: Network = NETWORK): { maturity: number; maturesAt: number; blocksLeft: number; immature: boolean } {
  const at = maturesAt(height, net);
  const blocksLeft = Math.max(0, at - tip);
  return { maturity: coinbaseMaturity(height, net), maturesAt: at, blocksLeft, immature: blocksLeft > 0 };
}

/** An unspent output of an immature coinbase */
export interface ImmatureOutput {
  txid: string;
  vout: number;
  value: number;
  height: number;
  maturesAt: number;
  blocksLeft: number;
}

/**
 * The immature coinbase outputs among an address's unspent outputs (`utxos`, as electrs lists them) at `tip`: those
 * of the last maxCoinbaseMaturity blocks whose transaction is their block's coinbase (`coinbaseTxid` of the block's
 * hash). Sorted by the block that may first spend them.
 */
export async function immatureOutputs(
  utxos: { txid: string; vout: number; value: number; status: { confirmed: boolean; block_height?: number; block_hash?: string } }[],
  tip: number,
  coinbaseTxid: (blockHash: string) => Promise<string>,
  net: Network = NETWORK,
): Promise<ImmatureOutput[]> {
  const recent = utxos.filter(u => u.status?.confirmed && u.status.block_height !== undefined && u.status.block_hash
    && coinbaseState(u.status.block_height, tip, net).immature);
  const hashes = [...new Set(recent.map(u => u.status.block_hash as string))];
  const coinbases = new Map<string, string>();
  for (let i = 0; i < hashes.length; i += 8) {
    const batch = hashes.slice(i, i + 8);
    const txids = await Promise.all(batch.map(h => coinbaseTxid(h)));
    batch.forEach((h, j) => coinbases.set(h, txids[j]));
  }
  return recent.filter(u => coinbases.get(u.status.block_hash as string) === u.txid).map(u => {
    const s = coinbaseState(u.status.block_height as number, tip, net);
    return { txid: u.txid, vout: u.vout, value: u.value, height: u.status.block_height as number, maturesAt: s.maturesAt, blocksLeft: s.blocksLeft };
  }).sort((a, b) => a.maturesAt - b.maturesAt || a.txid.localeCompare(b.txid) || a.vout - b.vout);
}
