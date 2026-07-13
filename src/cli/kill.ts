// Responsibility: `rwamm kill` — trip or clear the kill-switch file. While the file exists the engine
// emits EMERGENCY_EXIT every tick (OBSERVE logs the would-be exit; PAPER/LIVE act). No RPC.

import { existsSync, rmSync, writeFileSync } from "node:fs";
import { loadConfig } from "../config/loader.js";

export function writeKillSwitch(path: string, reason: string): void {
  writeFileSync(path, `KILL ${new Date().toISOString()} — ${reason}\n`);
}

export function clearKillSwitch(path: string): void {
  if (existsSync(path)) rmSync(path);
}

export async function runKill(configPath: string, opts: { clear?: boolean } = {}): Promise<void> {
  const { config } = loadConfig(configPath);
  const path = config.risk.killSwitchFile;
  const out = (s: string): void => void process.stdout.write(s + "\n");
  if (opts.clear) {
    clearKillSwitch(path);
    out(`kill switch cleared: ${path}`);
  } else {
    writeKillSwitch(path, "cli kill");
    out(`kill switch ENGAGED: ${path} — bot will EXIT_TO_STABLE (PAPER/LIVE) / log would-be (OBSERVE)`);
  }
}
