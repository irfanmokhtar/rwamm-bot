import { describe, expect, test, vi } from "vitest";
import { selectExecutor } from "../src/runtime/select-executor.js";
import { resolveGate } from "../src/executor/index.js";
import { ObserveExecutor } from "../src/executor/index.js";

function deps(makeLive = vi.fn()) {
  return {
    makePaper: vi.fn(() => new ObserveExecutor() as never),
    makeLive,
    warn: vi.fn(),
  };
}

describe("selectExecutor (gate wiring)", () => {
  test("LIVE denied -> OBSERVE, LIVE builder (keypair load) never invoked, loud warning", () => {
    const gate = resolveGate({
      configMode: "LIVE", cliLiveFlag: false,
      envConfirmationPhrase: "p", configConfirmationPhrase: "p",
    });
    const d = deps();
    const exec = selectExecutor(gate, d);
    expect(exec.mode).toBe("OBSERVE");
    expect(d.makeLive).not.toHaveBeenCalled();
    expect(d.warn).toHaveBeenCalled();
  });

  test("PAPER -> paper builder", () => {
    const gate = resolveGate({ configMode: "PAPER", cliLiveFlag: false, envConfirmationPhrase: undefined, configConfirmationPhrase: undefined });
    const d = deps();
    selectExecutor(gate, d);
    expect(d.makePaper).toHaveBeenCalledOnce();
    expect(d.makeLive).not.toHaveBeenCalled();
  });

  test("LIVE fully gated -> LIVE builder invoked (keypair load happens only here)", () => {
    const gate = resolveGate({ configMode: "LIVE", cliLiveFlag: true, envConfirmationPhrase: "p", configConfirmationPhrase: "p" });
    const live = vi.fn(() => new ObserveExecutor() as never); // stand-in; real thunk builds LiveExecutor
    const d = deps(live);
    selectExecutor(gate, d);
    expect(live).toHaveBeenCalledOnce();
  });
});
