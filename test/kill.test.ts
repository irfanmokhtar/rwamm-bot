import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeKillSwitch, clearKillSwitch } from "../src/cli/kill.js";

let dir: string;
let file: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "rwamm-kill-"));
  file = join(dir, ".KILL");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("kill switch helpers", () => {
  test("writeKillSwitch creates the file with the reason", () => {
    writeKillSwitch(file, "manual test");
    expect(existsSync(file)).toBe(true);
    expect(readFileSync(file, "utf8")).toContain("manual test");
  });

  test("clearKillSwitch removes the file and is idempotent", () => {
    writeKillSwitch(file, "x");
    clearKillSwitch(file);
    expect(existsSync(file)).toBe(false);
    expect(() => clearKillSwitch(file)).not.toThrow(); // already gone
  });
});
