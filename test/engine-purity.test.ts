import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

// Guardrail: the decision engine must stay pure. It may import ONLY shared types and the config type.
// Any import of an I/O module (oracle, pool, ledger, executor, risk, alerts, runtime, calendar, signals)
// or a Node builtin (node:fs, node:crypto, etc.) breaks replayability and fails this test.

const here = dirname(fileURLToPath(import.meta.url));
const engineDir = resolve(here, "..", "src", "engine");

const ALLOWED_IMPORT_PREFIXES = ["../types", "../config/schema"];

function importSpecifiers(source: string): string[] {
  const specs: string[] = [];
  const re = /(?:import|export)\s+(?:type\s+)?[^"']*?from\s+["']([^"']+)["']/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(source)) !== null) {
    if (m[1]) specs.push(m[1]);
  }
  return specs;
}

describe("engine purity", () => {
  it("engine imports only shared types + config type", () => {
    const files = readdirSync(engineDir).filter((f) => f.endsWith(".ts"));
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const src = readFileSync(resolve(engineDir, file), "utf8");
      for (const spec of importSpecifiers(src)) {
        const allowed = ALLOWED_IMPORT_PREFIXES.some((p) => spec.startsWith(p));
        expect(allowed, `${file} imports disallowed module '${spec}'`).toBe(true);
      }
    }
  });
});
