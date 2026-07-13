// Responsibility: `rwamm run` — start the tick loop. OBSERVE (inert), PAPER (virtual), or LIVE
// (triple-gated in buildContext; forced OBSERVE unless all gates pass). --i-understand-live-trading
// is one of the three LIVE gates and is threaded through here.

import { loadConfig } from "../config/loader.js";
import { buildContext, runLoop } from "../runtime/index.js";

export async function runRun(
  configPath: string,
  maxTicks: number | undefined,
  cliLiveFlag = false,
): Promise<void> {
  const { config, secrets } = loadConfig(configPath);
  const ctx = await buildContext(config, secrets, cliLiveFlag);
  await runLoop(ctx, maxTicks !== undefined ? { maxTicks } : {});
}
