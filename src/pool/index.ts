// Responsibility: pool module surface — reader/discovery interfaces + Token-2022-aware mint helpers.

import type { PoolState, PositionState } from "../types/index.js";

export interface PoolReader {
  getPoolState(): Promise<PoolState>;
  getPositionState(owner: string | undefined): Promise<PositionState>;
}

export interface DiscoveredPool {
  address: string;
  baseMint: string;
  quoteMint: string;
  binStep: number;
  tvlUsd: number; // quote-denominated TVL from live reserves
  volume24hUsd: number; // NaN when no off-chain indexer is available
}

export { MeteoraPoolReader, discoverPools } from "./dlmm.js";
export {
  inspectMint,
  readMintSafety,
  assertPinnedMint,
  type MintInfo,
  type MintSafetyState,
  type PinnedMint,
} from "./mint.js";
