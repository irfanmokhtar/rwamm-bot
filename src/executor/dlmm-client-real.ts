// Responsibility: real DlmmClient — the SDK write adapter. UNTESTED, UNVERIFIED SEAM.
//
// M1 verified only READ paths against the live pool. The DLMM SDK's write method names, parameter
// shapes, and multi-transaction semantics have NOT been confirmed on-chain. Rather than fabricate
// plausible-but-unverified transaction construction (which would give false confidence and could
// build a malformed LIVE transaction), every write here FAILS LOUDLY at this boundary.
//
// Because the triple gate keeps this build in OBSERVE, this class is never constructed at runtime yet.
// When LIVE is genuinely enabled, complete each method against the verified SDK surface and record the
// findings in docs/verification.md (M4 write-method verification). Until then, a gated LIVE run that
// reaches a write will abort here with a clear message instead of signing anything.

import type { Connection, PublicKey } from "@solana/web3.js";
import type { DlmmWriteInstance } from "../pool/sdk.js";
import type { PositionRange } from "../types/index.js";
import type { DlmmClient, SwapQuote, TxBundle } from "./dlmm-client.js";

const UNVERIFIED = "LIVE DLMM write path is unverified — complete against the SDK and verify on-chain (docs/verification.md, M4) before enabling LIVE";

export class RealDlmmClient implements DlmmClient {
  // Params accepted for the future verified implementation; unused while writes fail loudly.
  constructor(_dlmm: DlmmWriteInstance, _owner: PublicKey, _conn: Connection) {}

  createPosition(_range: PositionRange): Promise<TxBundle> {
    throw new Error(UNVERIFIED);
  }
  addLiquidity(_range: PositionRange, _sizeFraction: number): Promise<TxBundle> {
    throw new Error(UNVERIFIED);
  }
  removeLiquidity(_fraction: number): Promise<TxBundle> {
    throw new Error(UNVERIFIED);
  }
  claimFees(): Promise<TxBundle> {
    throw new Error(UNVERIFIED);
  }
  swapQuote(_inMint: string, _amountIn: number): Promise<SwapQuote> {
    throw new Error(UNVERIFIED);
  }
  swap(_quote: SwapQuote): Promise<TxBundle> {
    throw new Error(UNVERIFIED);
  }
  closePosition(): Promise<TxBundle> {
    throw new Error(UNVERIFIED);
  }
}
