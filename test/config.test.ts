import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { ConfigSchema } from "../src/config/schema.js";
import { loadConfigFromObject, type Secrets } from "../src/config/loader.js";

const here = dirname(fileURLToPath(import.meta.url));
const configsDir = resolve(here, "..", "configs");

const noSecrets: Secrets = {
  rpcUrlOverride: undefined,
  walletKeypairPath: undefined,
  walletPubkey: undefined,
  liveConfirmationPhrase: undefined,
  telegramBotToken: undefined,
};

function readJson(name: string): unknown {
  return JSON.parse(readFileSync(resolve(configsDir, name), "utf8"));
}

describe("config schema + loader", () => {
  it("parses the MU example config", () => {
    const cfg = ConfigSchema.parse(readJson("mu.observe.example.json"));
    expect(cfg.ticker).toBe("MU");
    expect(cfg.executionMode).toBe("OBSERVE"); // ships inert
    expect(cfg.mint.tokenProgram).toBe("token-2022");
    expect(cfg.engine.offHoursPolicy).toBe("reduce");
  });

  it("parses the SPCX example config (ticker-agnostic)", () => {
    const cfg = ConfigSchema.parse(readJson("spcx.observe.example.json"));
    expect(cfg.ticker).toBe("SPCX");
    expect(cfg.executionMode).toBe("OBSERVE");
  });

  it("defaults executionMode to OBSERVE when omitted", () => {
    const raw = readJson("mu.observe.example.json") as Record<string, unknown>;
    delete raw.executionMode;
    const cfg = ConfigSchema.parse(raw);
    expect(cfg.executionMode).toBe("OBSERVE");
  });

  it("defaults paper.assumedFeeAprBps and rejects negatives", () => {
    const cfg = ConfigSchema.parse(readJson("mu.observe.example.json"));
    expect(cfg.paper.assumedFeeAprBps).toBe(5000);
    const raw = readJson("mu.observe.example.json") as Record<string, unknown>;
    raw.paper = { assumedFeeAprBps: -1 };
    expect(() => ConfigSchema.parse(raw)).toThrow();
  });

  it("rejects unknown top-level keys (strict schema)", () => {
    const raw = readJson("mu.observe.example.json") as Record<string, unknown>;
    raw.bogusKey = true;
    expect(() => ConfigSchema.parse(raw)).toThrow();
  });

  it("rejects a non-token-2022 mint program", () => {
    const raw = readJson("mu.observe.example.json") as Record<string, unknown>;
    (raw.mint as Record<string, unknown>).tokenProgram = "spl-token";
    expect(() => ConfigSchema.parse(raw)).toThrow();
  });

  it("substitutes {ticker} in the sqlite db path", () => {
    const cfg = loadConfigFromObject(readJson("mu.observe.example.json"), noSecrets);
    expect(cfg.ledger.dbPath).toBe("./data/MU.sqlite");
  });

  it("applies RPC_URL env override", () => {
    const cfg = loadConfigFromObject(readJson("mu.observe.example.json"), {
      ...noSecrets,
      rpcUrlOverride: "https://private.rpc.example.com",
    });
    expect(cfg.rpc.url).toBe("https://private.rpc.example.com");
  });

  it("fills read-only pubkey from env when config omits it", () => {
    const cfg = loadConfigFromObject(readJson("mu.observe.example.json"), {
      ...noSecrets,
      walletPubkey: "SomeReadOnlyPubkey1111111111111111111111111",
    });
    expect(cfg.wallet.pubkey).toBe("SomeReadOnlyPubkey1111111111111111111111111");
  });
});
