// Responsibility: real TxExecutor — priority fee, sign, send, confirm, bounded retries over a live
// Connection. UNTESTED SEAM: needs a real chain + key; excluded from unit tests. LiveExecutor's logic
// is tested against a fake TxExecutor instead. Flagged for on-chain verification in docs/verification.md.

import { ComputeBudgetProgram } from "@solana/web3.js";
import type { Connection, Keypair, Transaction } from "@solana/web3.js";
import type { Config } from "../config/schema.js";
import type { TxExecutor } from "./tx-executor.js";
import type { TxBundle } from "./dlmm-client.js";

export class RealTxExecutor implements TxExecutor {
  constructor(
    private readonly conn: Connection,
    private readonly signer: Keypair,
    private readonly exec: Config["execution"],
  ) {}

  private async priorityFeeMicroLamports(): Promise<number> {
    if (this.exec.priorityFeeMode === "fixed") return this.exec.priorityFeeMicroLamports;
    try {
      const recent = await this.conn.getRecentPrioritizationFees();
      const fees = recent.map((r) => r.prioritizationFee).filter((n) => n > 0).sort((a, b) => a - b);
      if (fees.length === 0) return this.exec.priorityFeeMicroLamports;
      return fees[Math.floor(fees.length / 2)] ?? this.exec.priorityFeeMicroLamports;
    } catch {
      return this.exec.priorityFeeMicroLamports;
    }
  }

  async send(bundle: TxBundle, label: string): Promise<string> {
    const tx = bundle.tx as Transaction | undefined;
    if (!tx) throw new Error(`bundle "${label}" carries no transaction`);
    tx.instructions.unshift(
      ComputeBudgetProgram.setComputeUnitPrice({ microLamports: await this.priorityFeeMicroLamports() }),
    );

    let lastErr: unknown;
    for (let attempt = 0; attempt <= this.exec.maxRetries; attempt++) {
      try {
        const { blockhash, lastValidBlockHeight } = await this.conn.getLatestBlockhash();
        tx.recentBlockhash = blockhash;
        tx.feePayer = this.signer.publicKey;
        tx.sign(this.signer);
        const sig = await this.conn.sendRawTransaction(tx.serialize(), { maxRetries: 0 });
        const result = await this.conn.confirmTransaction(
          { signature: sig, blockhash, lastValidBlockHeight },
          this.conn.commitment,
        );
        if (result.value.err) throw new Error(`confirm error: ${JSON.stringify(result.value.err)}`);
        return sig;
      } catch (err) {
        lastErr = err;
        if (attempt < this.exec.maxRetries) {
          await new Promise((r) => setTimeout(r, this.exec.retryBackoffMs));
        }
      }
    }
    throw new Error(`tx "${label}" failed after ${this.exec.maxRetries + 1} attempts: ${(lastErr as Error).message}`);
  }
}
