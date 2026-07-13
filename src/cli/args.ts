// Responsibility: tiny CLI arg parser — extracts --config, the LIVE flag, and positional args.

export interface ParsedArgs {
  command: string | undefined;
  configPath: string | undefined;
  liveFlag: boolean; // --i-understand-live-trading
  clear: boolean; // --clear (kill)
  maxTicks: number | undefined; // --max-ticks N (bounded run for testing)
  positionals: string[];
}

export function parseArgs(argv: string[]): ParsedArgs {
  const args = argv.slice(2);
  const command = args[0];
  let configPath: string | undefined;
  let liveFlag = false;
  let clear = false;
  let maxTicks: number | undefined;
  const positionals: string[] = [];

  for (let i = 1; i < args.length; i++) {
    const a = args[i];
    if (a === "--config" || a === "-c") {
      configPath = args[++i];
    } else if (a === "--i-understand-live-trading") {
      liveFlag = true;
    } else if (a === "--clear") {
      clear = true;
    } else if (a === "--max-ticks") {
      const n = Number(args[++i]);
      maxTicks = Number.isFinite(n) && n > 0 ? Math.floor(n) : undefined;
    } else if (a !== undefined && !a.startsWith("-")) {
      positionals.push(a);
    }
  }

  return { command, configPath, liveFlag, clear, maxTicks, positionals };
}
