// Responsibility: isolate the @meteora-ag/dlmm CJS/anchor interop in ONE place.
// The SDK ships CJS built on anchor, which pure Node ESM cannot resolve (directory imports); loading it
// through createRequire uses the CJS `require` path where anchor works. Everything else stays clean ESM.

import { createRequire } from "node:module";
import type { Connection, PublicKey } from "@solana/web3.js";

const require = createRequire(import.meta.url);

// Minimal typed surface of the SDK we actually use. The runtime object is `any`; we pin the shape here.
export interface DlmmActiveBin {
  binId: number;
  price: string;
  pricePerToken: string;
}

export interface DlmmPositionData {
  lowerBinId: number;
  upperBinId: number;
  totalXAmount: string;
  totalYAmount: string;
  feeX: { toString(): string };
  feeY: { toString(): string };
}

export interface DlmmUserPosition {
  publicKey: PublicKey;
  positionData: DlmmPositionData;
}

export interface DlmmTokenReserve {
  publicKey: PublicKey; // the mint
  reserve: PublicKey; // the vault token account
  owner?: PublicKey; // token program owner
  mint?: { decimals: number };
  decimal?: number;
}

// Write surface used by the LIVE adapter (M4). UNVERIFIED: M1 exercised reads only, so these method
// names/signatures are best-effort and must be confirmed on-chain before any LIVE run
// (docs/verification.md, M4 task). Runtime objects are `any`; the shapes below are provisional.
export interface DlmmSwapQuote {
  outAmount: { toString(): string };
  minOutAmount: { toString(): string };
  priceImpact?: { toNumber(): number };
}

export interface DlmmWriteInstance extends DlmmInstance {
  initializePositionAndAddLiquidityByStrategy(params: unknown): Promise<unknown>;
  addLiquidityByStrategy(params: unknown): Promise<unknown>;
  removeLiquidity(params: unknown): Promise<unknown>;
  claimSwapFee(params: unknown): Promise<unknown>;
  swapQuote(params: unknown): DlmmSwapQuote;
  swap(params: unknown): Promise<unknown>;
  closePosition(params: unknown): Promise<unknown>;
}

export interface DlmmInstance {
  lbPair: {
    binStep: number;
    activeId: number;
    reserveX: PublicKey;
    reserveY: PublicKey;
    tokenXMint: PublicKey;
    tokenYMint: PublicKey;
  };
  tokenX: DlmmTokenReserve;
  tokenY: DlmmTokenReserve;
  getActiveBin(): Promise<DlmmActiveBin>;
  getPositionsByUserAndLbPair(user: PublicKey): Promise<{ userPositions: DlmmUserPosition[] }>;
}

interface DlmmStatic {
  create(connection: Connection, pool: PublicKey, opts?: unknown): Promise<DlmmInstance>;
}

let cached: DlmmStatic | undefined;

/** Lazily load the DLMM SDK's default export via the CJS require path. */
export function loadDlmm(): DlmmStatic {
  if (cached) return cached;
  const mod = require("@meteora-ag/dlmm") as { default?: DlmmStatic } & DlmmStatic;
  cached = (mod.default ?? mod) as DlmmStatic;
  return cached;
}
