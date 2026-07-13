// Responsibility: read Meteora DLMM pool state + our position via the SDK, and discover candidate
// MU/USDC-style pools on-chain (Meteora's public indexer does not list Sunrise-seeded pools).

import type { Connection} from "@solana/web3.js";
import { PublicKey } from "@solana/web3.js";
import type { PoolState, PositionState, PositionRange } from "../types/index.js";
import {
  DLMM_PROGRAM,
  DLMM_LBPAIR_DATA_SIZE,
  LBPAIR_MINT_X_OFFSET,
  LBPAIR_MINT_Y_OFFSET,
} from "../solana/connection.js";
import { loadDlmm, type DlmmInstance, type DlmmWriteInstance } from "./sdk.js";
import type { PoolReader, DiscoveredPool } from "./index.js";

function decimalsOf(reserve: { mint?: { decimals: number }; decimal?: number }): number {
  return reserve.mint?.decimals ?? reserve.decimal ?? 0;
}

export class MeteoraPoolReader implements PoolReader {
  private constructor(
    private readonly dlmm: DlmmInstance,
    private readonly poolAddress: string,
  ) {}

  static async create(connection: Connection, poolAddress: string): Promise<MeteoraPoolReader> {
    const DLMM = loadDlmm();
    const instance = await DLMM.create(connection, new PublicKey(poolAddress));
    return new MeteoraPoolReader(instance, poolAddress);
  }

  /** Raw SDK instance widened to the (unverified) write surface — for the LIVE adapter only (M4). */
  get writeInstance(): DlmmWriteInstance {
    return this.dlmm as unknown as DlmmWriteInstance;
  }

  get baseDecimals(): number {
    return decimalsOf(this.dlmm.tokenX);
  }
  get quoteDecimals(): number {
    return decimalsOf(this.dlmm.tokenY);
  }

  async getPoolState(): Promise<PoolState> {
    const active = await this.dlmm.getActiveBin();
    return {
      poolAddress: this.poolAddress,
      binStep: this.dlmm.lbPair.binStep,
      activeBinId: active.binId,
      activeBinPrice: Number(active.pricePerToken), // quote per base (decimal-adjusted by the SDK)
      baseMint: this.dlmm.tokenX.publicKey.toBase58(),
      quoteMint: this.dlmm.tokenY.publicKey.toBase58(),
    };
  }

  async getPositionState(owner: string | undefined): Promise<PositionState> {
    const empty: PositionState = {
      inPool: false,
      baseAmount: 0,
      quoteAmount: 0,
      unclaimedFeesBaseAmount: 0,
      unclaimedFeesQuoteAmount: 0,
      epochId: undefined,
      offHoursMode: false,
    };
    if (!owner) return empty; // OBSERVE with no wallet: no position to read

    const { userPositions } = await this.dlmm.getPositionsByUserAndLbPair(new PublicKey(owner));
    if (userPositions.length === 0) return empty;

    const baseDiv = 10 ** this.baseDecimals;
    const quoteDiv = 10 ** this.quoteDecimals;
    let lower = Number.POSITIVE_INFINITY;
    let upper = Number.NEGATIVE_INFINITY;
    let baseAmount = 0;
    let quoteAmount = 0;
    let feeBase = 0;
    let feeQuote = 0;

    for (const pos of userPositions) {
      const d = pos.positionData;
      lower = Math.min(lower, d.lowerBinId);
      upper = Math.max(upper, d.upperBinId);
      baseAmount += Number(d.totalXAmount) / baseDiv;
      quoteAmount += Number(d.totalYAmount) / quoteDiv;
      feeBase += Number(d.feeX.toString()) / baseDiv;
      feeQuote += Number(d.feeY.toString()) / quoteDiv;
    }

    const range: PositionRange = {
      lowerBinId: lower,
      upperBinId: upper,
      centerBinId: Math.round((lower + upper) / 2),
    };
    return {
      inPool: true,
      range,
      baseAmount,
      quoteAmount,
      unclaimedFeesBaseAmount: feeBase,
      unclaimedFeesQuoteAmount: feeQuote,
      epochId: undefined, // assigned by the ledger when we open an epoch (M3)
      offHoursMode: false, // runtime overlays the tracked mode
    };
  }
}

/**
 * Discover candidate DLMM pools whose base OR quote is `mint`, on-chain.
 * TVL is computed live from reserve balances (valued in quote units via the active-bin price).
 * 24h volume requires an off-chain indexer; when unavailable it is left undefined and pools are
 * ranked by TVL. Returns sorted by TVL desc, then 24h volume desc (undefined last).
 */
export async function discoverPools(
  connection: Connection,
  mint: string,
): Promise<DiscoveredPool[]> {
  const program = new PublicKey(DLMM_PROGRAM);
  const addresses = new Set<string>();
  for (const offset of [LBPAIR_MINT_X_OFFSET, LBPAIR_MINT_Y_OFFSET]) {
    const accs = await connection.getProgramAccounts(program, {
      filters: [{ dataSize: DLMM_LBPAIR_DATA_SIZE }, { memcmp: { offset, bytes: mint } }],
      dataSlice: { offset: 0, length: 0 },
    });
    for (const a of accs) addresses.add(a.pubkey.toBase58());
  }

  const DLMM = loadDlmm();
  const results: DiscoveredPool[] = [];
  for (const address of addresses) {
    try {
      const inst = await DLMM.create(connection, new PublicKey(address));
      const active = await inst.getActiveBin();
      const price = Number(active.pricePerToken);
      const [rx, ry] = await Promise.all([
        connection.getTokenAccountBalance(inst.lbPair.reserveX),
        connection.getTokenAccountBalance(inst.lbPair.reserveY),
      ]);
      const baseUi = rx.value.uiAmount ?? 0;
      const quoteUi = ry.value.uiAmount ?? 0;
      const tvlQuote = baseUi * price + quoteUi; // valued in quote units
      results.push({
        address,
        baseMint: inst.tokenX.publicKey.toBase58(),
        quoteMint: inst.tokenY.publicKey.toBase58(),
        binStep: inst.lbPair.binStep,
        tvlUsd: tvlQuote, // quote-denominated; USDC pools -> USD
        volume24hUsd: Number.NaN, // no on-chain source; sentinel for "unavailable"
      });
    } catch {
      // skip pools the SDK can't load (uninitialized / incompatible)
    }
  }

  results.sort((a, b) => {
    if (b.tvlUsd !== a.tvlUsd) return b.tvlUsd - a.tvlUsd;
    const av = Number.isNaN(a.volume24hUsd) ? -1 : a.volume24hUsd;
    const bv = Number.isNaN(b.volume24hUsd) ? -1 : b.volume24hUsd;
    return bv - av;
  });
  return results;
}
