// Responsibility: sign + send + confirm a transaction bundle, as an injectable interface. LiveExecutor
// depends only on this; RealTxExecutor (wraps Connection: priority fee, retries, confirm timeout) is
// the untested seam. `send` returns the confirmed signature or throws once retries are exhausted.

import type { TxBundle } from "./dlmm-client.js";

export interface TxExecutor {
  /** Sign, send, and confirm `bundle`. Returns the confirmed signature; throws on terminal failure. */
  send(bundle: TxBundle, label: string): Promise<string>;
}
