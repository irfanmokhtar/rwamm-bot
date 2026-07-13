// Responsibility: the write surface of the DLMM pool that LiveExecutor drives, as an injectable
// interface. LiveExecutor depends ONLY on this interface (never on the SDK), so its logic is fully
// unit-testable against fakes. RealDlmmClient (the SDK adapter) implements it and is the one seam not
// unit-tested — it needs a live chain. See docs/verification.md (M4 write-method verification).

import type { PositionRange } from "../types/index.js";

/** An unsigned transaction ready for the TxExecutor to sign + send. Opaque to LiveExecutor. */
export interface TxBundle {
  description: string; // human label for logs/receipts; carries NO secrets
  // Real adapter attaches the actual VersionedTransaction/Transaction; tests ignore it.
  tx?: unknown;
}

export interface SwapQuote {
  inMint: string;
  amountIn: number;
  amountOut: number;
  minOut: number;
  impliedPrice: number; // quote per base implied by this quote
}

export interface DlmmClient {
  createPosition(range: PositionRange): Promise<TxBundle>;
  addLiquidity(range: PositionRange, sizeFraction: number): Promise<TxBundle>;
  removeLiquidity(fraction: number): Promise<TxBundle>;
  claimFees(): Promise<TxBundle>;
  swapQuote(inMint: string, amountIn: number): Promise<SwapQuote>;
  swap(quote: SwapQuote): Promise<TxBundle>;
  closePosition(): Promise<TxBundle>;
}
