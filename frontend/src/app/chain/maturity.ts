import { CHAIN_NETWORK, PROFILE } from '@app/chain/profiles';

/**
 * Coinbase maturity on eCash (backend/src/chain/maturity.ts; eCash 1.4.0, Backbone 0.2.10): a coinbase mined at
 * height h can be spent in a block at height H when H - h >= coinbaseMaturity(h): 100 below mainnet's block 987,840,
 * 4,032 from it (betanet and testnet: 100). Immature while the chain has not reached h + maturity. Only eCash's own
 * coinbases: a sidechain's explorer has none of these rules (null).
 */
export const MATURITY_SWITCH_HEIGHT = 987840;

export function coinbaseMaturity(height: number, network: string = CHAIN_NETWORK): number {
  return network === 'ecash' && height >= MATURITY_SWITCH_HEIGHT ? 4032 : 100;
}

export interface CoinbaseMaturityState {
  maturity: number;
  /** the first block that may spend it */
  maturesAt: number;
  blocksLeft: number;
  immature: boolean;
  /** unix ms, at 10 minutes a block */
  eta: number;
}

/** A coinbase mined at `height` against the tip `tip`; null on a sidechain's explorer or without heights */
export function coinbaseMaturityState(height: number | undefined | null, tip: number, network: string = CHAIN_NETWORK): CoinbaseMaturityState | null {
  if (PROFILE.kind !== 'l1' || height === undefined || height === null || !(tip >= 0)) {
    return null;
  }
  const maturity = coinbaseMaturity(height, network);
  const maturesAt = height + maturity;
  const blocksLeft = Math.max(0, maturesAt - tip);
  return { maturity, maturesAt, blocksLeft, immature: blocksLeft > 0, eta: Date.now() + blocksLeft * 600_000 };
}
