// Responsibility: Token-2022 mint inspection, pinned-mint safety assertion, and live issuer-control reads
// (scaled-UI multiplier, pause state, active transfer hook, permanent delegate) that feed the risk module.

import {
  getMint,
  getExtensionTypes,
  getScaledUiAmountConfig,
  getPausableConfig,
  getTransferHook,
  getPermanentDelegate,
  getDefaultAccountState,
  getTokenMetadata,
  ExtensionType,
  TOKEN_2022_PROGRAM_ID,
  AccountState,
} from "@solana/spl-token";
import type { Connection} from "@solana/web3.js";
import { PublicKey } from "@solana/web3.js";

const SYSTEM_PROGRAM = "11111111111111111111111111111111"; // zero address == "no hook set"

export interface MintInfo {
  address: string;
  programId: string; // must be the Token-2022 program for these assets
  decimals: number;
  extensions: string[]; // sorted extension-type names
  metadataName: string | undefined;
  metadataSymbol: string | undefined;
}

/** Live issuer-controlled state. Any of these can change at any tick, so read fresh — never assume. */
export interface MintSafetyState {
  scaledUiMultiplier: number; // raw amount is multiplied by this for real share terms; 1 == no scaling
  paused: boolean; // Pausable extension: issuer has halted transfers
  hookActive: boolean; // TransferHook set to a real (non-zero) program
  hookProgramId: string | undefined;
  permanentDelegate: string | undefined; // issuer can move/burn from any account
  defaultAccountFrozen: boolean; // new token accounts init frozen -> holding requires a thaw
}

function extensionNames(tlvData: Buffer): string[] {
  if (!tlvData || tlvData.length === 0) return [];
  return getExtensionTypes(tlvData)
    .map((n) => ExtensionType[n] ?? String(n))
    .sort();
}

/** Inspect a Token-2022 mint. Throws if the mint is not owned by the Token-2022 program. */
export async function inspectMint(connection: Connection, mint: string): Promise<MintInfo> {
  const pk = new PublicKey(mint);
  const info = await getMint(connection, pk, connection.commitment, TOKEN_2022_PROGRAM_ID);
  let name: string | undefined;
  let symbol: string | undefined;
  try {
    const md = await getTokenMetadata(connection, pk, connection.commitment, TOKEN_2022_PROGRAM_ID);
    name = md?.name;
    symbol = md?.symbol;
  } catch {
    // metadata is best-effort; absence is not fatal for inspection
  }
  return {
    address: mint,
    programId: TOKEN_2022_PROGRAM_ID.toBase58(),
    decimals: info.decimals,
    extensions: extensionNames(info.tlvData),
    metadataName: name,
    metadataSymbol: symbol,
  };
}

/** Read live issuer-controlled state for the risk module. */
export async function readMintSafety(connection: Connection, mint: string): Promise<MintSafetyState> {
  const pk = new PublicKey(mint);
  const info = await getMint(connection, pk, connection.commitment, TOKEN_2022_PROGRAM_ID);

  const scaled = getScaledUiAmountConfig(info);
  const pausable = getPausableConfig(info);
  const hook = getTransferHook(info);
  const permDelegate = getPermanentDelegate(info);
  const defaultState = getDefaultAccountState(info);

  const hookProgram = hook?.programId?.toBase58();
  const hookActive = hookProgram !== undefined && hookProgram !== SYSTEM_PROGRAM;

  return {
    scaledUiMultiplier: scaled ? Number(scaled.multiplier) : 1,
    paused: pausable?.paused ?? false,
    hookActive,
    hookProgramId: hookActive ? hookProgram : undefined,
    permanentDelegate: permDelegate?.delegate?.toBase58(),
    defaultAccountFrozen: defaultState?.state === AccountState.Frozen,
  };
}

export interface PinnedMint {
  address: string;
  decimals: number;
  pinnedExtensions: string[];
}

/**
 * Assert an inspected mint matches what was pinned at config time. Aborts (throws) on ANY mismatch:
 * wrong address, wrong token program, changed decimals, or a changed extension set. This is the
 * "reject any other mint claiming the ticker" guard — called at startup before any capital is at risk.
 */
export function assertPinnedMint(actual: MintInfo, pinned: PinnedMint): void {
  const problems: string[] = [];
  if (actual.address !== pinned.address) {
    problems.push(`address ${actual.address} != pinned ${pinned.address}`);
  }
  if (actual.programId !== TOKEN_2022_PROGRAM_ID.toBase58()) {
    problems.push(`token program ${actual.programId} is not Token-2022`);
  }
  if (actual.decimals !== pinned.decimals) {
    problems.push(`decimals ${actual.decimals} != pinned ${pinned.decimals}`);
  }
  const a = [...actual.extensions].sort().join(",");
  const p = [...pinned.pinnedExtensions].sort().join(",");
  if (a !== p) {
    problems.push(`extension set [${a}] != pinned [${p}]`);
  }
  if (problems.length > 0) {
    throw new Error(`MINT SAFETY ABORT: ${problems.join("; ")}`);
  }
}
