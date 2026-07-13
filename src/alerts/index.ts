// Responsibility: alert delivery. Telegram notifier (token from env, feature-flagged off by default),
// a no-op sink when disabled, and a filtering/dedup wrapper so an active kill switch or repeated
// breach does not alert every tick. notify() is best-effort and NEVER throws — alerts must not crash
// the tick loop.

export type AlertLevel = "info" | "warn" | "critical";

export interface Notifier {
  notify(level: AlertLevel, message: string): Promise<void>;
}

const RANK: Record<AlertLevel, number> = { info: 0, warn: 1, critical: 2 };

export class NoopNotifier implements Notifier {
  async notify(_level: AlertLevel, _message: string): Promise<void> {
    /* intentionally nothing */
  }
}

export class TelegramNotifier implements Notifier {
  constructor(
    private readonly botToken: string,
    private readonly chatId: string,
  ) {}

  async notify(level: AlertLevel, message: string): Promise<void> {
    const url = `https://api.telegram.org/bot${this.botToken}/sendMessage`;
    try {
      await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ chat_id: this.chatId, text: `[${level.toUpperCase()}] ${message}` }),
      });
    } catch {
      // Best-effort: a down network must never break the loop. (Caller may log separately.)
    }
  }
}

export interface FilterOptions {
  minLevel: AlertLevel;
  cooldownMs: number;
  now?: () => number;
}

/** Drops below-threshold levels and suppresses a repeat of the same (level,message) within cooldown. */
export class FilterNotifier implements Notifier {
  private readonly lastSent = new Map<string, number>();
  private readonly now: () => number;

  constructor(
    private readonly inner: Notifier,
    private readonly opts: FilterOptions,
  ) {
    this.now = opts.now ?? Date.now;
  }

  async notify(level: AlertLevel, message: string): Promise<void> {
    if (RANK[level] < RANK[this.opts.minLevel]) return;
    const key = `${level}:${message}`;
    const t = this.now();
    const last = this.lastSent.get(key);
    if (last !== undefined && t - last < this.opts.cooldownMs) return;
    this.lastSent.set(key, t);
    await this.inner.notify(level, message);
  }
}
