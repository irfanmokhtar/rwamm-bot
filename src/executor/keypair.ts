// Responsibility: load the LIVE wallet keypair from a file, ONLY when the triple gate has passed.
// The secret bytes are read here and handed to the executor; they are never logged or persisted.
// Not unit-tested (no key material in the repo); exercised only in a real gated LIVE run.

import { readFileSync } from "node:fs";
import { Keypair } from "@solana/web3.js";

/** Load a Solana keypair from a JSON secret-key array file (WALLET_KEYPAIR_PATH). */
export function loadKeypair(path: string): Keypair {
  const raw = readFileSync(path, "utf8");
  const bytes = JSON.parse(raw) as number[];
  if (!Array.isArray(bytes) || (bytes.length !== 64 && bytes.length !== 32)) {
    throw new Error("WALLET_KEYPAIR_PATH file is not a valid secret-key array");
  }
  return Keypair.fromSecretKey(Uint8Array.from(bytes));
}
