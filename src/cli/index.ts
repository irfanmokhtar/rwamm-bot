// Responsibility: CLI entry — commands: run, status, pnl, kill, pools. Parses --config and the LIVE flag.
// M1 wires status + pools; run (M2), pnl (M3), kill (M5) print a not-yet-implemented notice.

import { parseArgs } from "./args.js";
import { runStatus } from "./status.js";
import { runPools } from "./pools.js";
import { runRun } from "./run.js";
import { runPnl } from "./pnl.js";
import { runKill } from "./kill.js";

const USAGE =
  `rwamm — Meteora DLMM LP bot (ships inert; OBSERVE default)\n` +
  `usage: rwamm <command> --config <path> [--i-understand-live-trading]\n` +
  `commands:\n` +
  `  status  --config <path>            read-only price/pool/position snapshot\n` +
  `  pools   <MINT> --config <path>     discover candidate DLMM pools for a mint\n` +
  `  run     --config <path>            run the tick loop (M2+)\n` +
  `  pnl     --config <path>            PnL report\n` +
  `  kill    --config <path> [--clear]  engage (or clear) the kill switch\n`;

function requireConfig(configPath: string | undefined): string {
  if (!configPath) {
    process.stderr.write("error: --config <path> is required\n");
    process.exit(2);
  }
  return configPath;
}

async function main(argv: string[]): Promise<void> {
  const args = parseArgs(argv);

  switch (args.command) {
    case "status":
      await runStatus(requireConfig(args.configPath));
      return;
    case "pools": {
      const mint = args.positionals[0];
      if (!mint) {
        process.stderr.write("error: pools requires a <MINT> argument\n");
        process.exit(2);
      }
      await runPools(requireConfig(args.configPath), mint);
      return;
    }
    case "run":
      await runRun(requireConfig(args.configPath), args.maxTicks, args.liveFlag);
      return;
    case "pnl":
      await runPnl(requireConfig(args.configPath));
      return;
    case "kill":
      await runKill(requireConfig(args.configPath), { clear: args.clear });
      return;
    default:
      process.stdout.write(USAGE);
      process.exit(args.command ? 1 : 0);
  }
}

main(process.argv).catch((err: unknown) => {
  process.stderr.write(`\nerror: ${(err as Error).message}\n`);
  process.exit(1);
});
