import { describe, expect, test } from "vitest";
import { resolveGate, type GateInputs } from "../src/executor/index.js";

const base: GateInputs = {
  configMode: "LIVE",
  cliLiveFlag: true,
  envConfirmationPhrase: "GO-LIVE-MU",
  configConfirmationPhrase: "GO-LIVE-MU",
};

describe("resolveGate — triple gate", () => {
  test("all three gates pass -> LIVE", () => {
    const r = resolveGate(base);
    expect(r.effectiveMode).toBe("LIVE");
    expect(r.liveDenied).toBe(false);
  });

  // Enumerate the 7 non-passing combinations of (cliLiveFlag, envPhrase present, phrase matches)
  // while configMode stays LIVE. Every one must force OBSERVE with liveDenied.
  const combos: Array<Partial<GateInputs>> = [
    { cliLiveFlag: false },
    { envConfirmationPhrase: undefined },
    { envConfirmationPhrase: "" },
    { configConfirmationPhrase: "different" },
    { cliLiveFlag: false, envConfirmationPhrase: undefined },
    { cliLiveFlag: false, configConfirmationPhrase: "different" },
    { envConfirmationPhrase: "x", configConfirmationPhrase: "y" },
  ];

  test.each(combos)("LIVE denied when %o", (over) => {
    const r = resolveGate({ ...base, ...over });
    expect(r.effectiveMode).toBe("OBSERVE");
    expect(r.liveDenied).toBe(true);
    expect(r.reasons.length).toBeGreaterThan(0);
  });

  test("PAPER passes through, not denied", () => {
    const r = resolveGate({ ...base, configMode: "PAPER" });
    expect(r.effectiveMode).toBe("PAPER");
    expect(r.liveDenied).toBe(false);
  });

  test("OBSERVE passes through, not denied", () => {
    const r = resolveGate({ ...base, configMode: "OBSERVE" });
    expect(r.effectiveMode).toBe("OBSERVE");
    expect(r.liveDenied).toBe(false);
  });
});
