import { afterEach, describe, expect, test, vi } from "vitest";
import { FilterNotifier, TelegramNotifier, NoopNotifier, type Notifier } from "../src/alerts/index.js";

class SpyNotifier implements Notifier {
  calls: Array<{ level: string; message: string }> = [];
  async notify(level: "info" | "warn" | "critical", message: string): Promise<void> {
    this.calls.push({ level, message });
  }
}

afterEach(() => vi.restoreAllMocks());

describe("FilterNotifier", () => {
  test("drops messages below minLevel", async () => {
    const spy = new SpyNotifier();
    const f = new FilterNotifier(spy, { minLevel: "warn", cooldownMs: 0 });
    await f.notify("info", "quiet");
    await f.notify("warn", "loud");
    expect(spy.calls.map((c) => c.message)).toEqual(["loud"]);
  });

  test("dedups the same message within the cooldown, passes it after", async () => {
    const spy = new SpyNotifier();
    let now = 1000;
    const f = new FilterNotifier(spy, { minLevel: "info", cooldownMs: 5000, now: () => now });
    await f.notify("warn", "same");
    await f.notify("warn", "same"); // within cooldown -> dropped
    now += 6000;
    await f.notify("warn", "same"); // after cooldown -> passes
    expect(spy.calls).toHaveLength(2);
  });

  test("different messages are not deduped against each other", async () => {
    const spy = new SpyNotifier();
    const f = new FilterNotifier(spy, { minLevel: "info", cooldownMs: 5000, now: () => 0 });
    await f.notify("warn", "a");
    await f.notify("warn", "b");
    expect(spy.calls).toHaveLength(2);
  });
});

describe("TelegramNotifier", () => {
  test("POSTs to the bot API with chat_id + text", async () => {
    const fetchMock = vi.fn(
      async (_url: string | URL | Request, _init?: RequestInit) => new Response("{}", { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const t = new TelegramNotifier("BOTTOKEN", "chat123");
    await t.notify("critical", "boom");
    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toContain("/botBOTTOKEN/sendMessage");
    const body = JSON.parse(init!.body as string);
    expect(body.chat_id).toBe("chat123");
    expect(body.text).toContain("boom");
  });

  test("swallows network failure (never throws)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string | URL | Request, _init?: RequestInit): Promise<Response> => {
        throw new Error("network down");
      }),
    );
    const t = new TelegramNotifier("T", "c");
    await expect(t.notify("critical", "x")).resolves.toBeUndefined();
  });
});

describe("NoopNotifier", () => {
  test("does nothing, never throws", async () => {
    await expect(new NoopNotifier().notify("critical", "x")).resolves.toBeUndefined();
  });
});
