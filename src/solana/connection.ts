// Responsibility: build a read-only web3.js Connection from config (+ RPC_URL env override already applied).

import { Connection } from "@solana/web3.js";
import type { Config } from "../config/schema.js";

export function createConnection(config: Config): Connection {
  return new Connection(config.rpc.url, {
    commitment: config.rpc.commitment,
    confirmTransactionInitialTimeout: config.rpc.requestTimeoutMs,
  });
}

// Known program ids for these assets (verified on-chain in M1).
export const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
export const DLMM_PROGRAM = "LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo";
export const DLMM_LBPAIR_DATA_SIZE = 904;
// LbPair account: tokenXMint at byte offset 88, tokenYMint at 120 (verified via getProgramAccounts memcmp).
export const LBPAIR_MINT_X_OFFSET = 88;
export const LBPAIR_MINT_Y_OFFSET = 120;
