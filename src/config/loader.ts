// Responsibility: read a config JSON file, apply env overrides + {ticker} substitution, validate via zod.
// Returns the validated Config plus the env-sourced secret handles (kept separate from Config on purpose).

import { readFileSync } from "node:fs";
import { ConfigSchema, type Config } from "./schema.js";

export interface Secrets {
  rpcUrlOverride: string | undefined; // RPC_URL
  walletKeypairPath: string | undefined; // WALLET_KEYPAIR_PATH (LIVE only)
  walletPubkey: string | undefined; // WALLET_PUBKEY (OBSERVE/PAPER)
  liveConfirmationPhrase: string | undefined; // LIVE_CONFIRMATION_PHRASE (gate #3)
  telegramBotToken: string | undefined; // TELEGRAM_BOT_TOKEN
}

export interface LoadedConfig {
  config: Config;
  secrets: Secrets;
}

export function readSecretsFromEnv(env: NodeJS.ProcessEnv = process.env): Secrets {
  return {
    rpcUrlOverride: env.RPC_URL,
    walletKeypairPath: env.WALLET_KEYPAIR_PATH,
    walletPubkey: env.WALLET_PUBKEY,
    liveConfirmationPhrase: env.LIVE_CONFIRMATION_PHRASE,
    telegramBotToken: env.TELEGRAM_BOT_TOKEN,
  };
}

/** Parse + validate a raw config object. Applies env overrides and {ticker} substitution post-validation. */
export function loadConfigFromObject(raw: unknown, secrets: Secrets): Config {
  const parsed = ConfigSchema.parse(raw);

  // env RPC_URL overrides the config default/value.
  if (secrets.rpcUrlOverride) {
    parsed.rpc.url = secrets.rpcUrlOverride;
  }
  // env WALLET_PUBKEY fills the read-only pubkey when config omits it.
  if (secrets.walletPubkey && !parsed.wallet.pubkey) {
    parsed.wallet.pubkey = secrets.walletPubkey;
  }
  // {ticker} placeholder in the sqlite path.
  parsed.ledger.dbPath = parsed.ledger.dbPath.replace("{ticker}", parsed.ticker);

  return parsed;
}

/** Load and validate from a JSON file path. */
export function loadConfig(path: string, env: NodeJS.ProcessEnv = process.env): LoadedConfig {
  const secrets = readSecretsFromEnv(env);
  const text = readFileSync(path, "utf8");
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    throw new Error(`Config file ${path} is not valid JSON: ${(err as Error).message}`);
  }
  const config = loadConfigFromObject(raw, secrets);
  return { config, secrets };
}
