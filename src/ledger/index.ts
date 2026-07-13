// Responsibility: SQLite state — decisions log, virtual/live fills, epochs, PnL snapshots, rebalances, meta.
// M2 uses the decisions log + query helpers the risk tracker needs. Fills/PnL land in M3 (paper trading).

import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { DecisionResult, MarketSnapshot, ExecutionMode } from "../types/index.js";

const SCHEMA_VERSION = 1;
const REBALANCE_DECISIONS = ["RECENTER", "SHIFT_ASYMMETRIC", "REDUCE_OFFHOURS"];
const VIRTUAL_USDC_KEY = "paper_usdc";

export interface DecisionRow {
  id: number;
  ts: number;
  tickSeq: number;
  decision: string;
  reason: string;
  mode: string;
}

export interface EpochRow {
  id: number;
  openedTs: number;
  closedTs: number | undefined;
  entryPrice: number;
  entryBase: number;
  entryQuote: number;
  closeReason: string | undefined;
}

export interface FillInput {
  ts: number;
  epoch: number;
  mode: ExecutionMode;
  side: "BUY" | "SELL";
  qty: number;
  price: number;
  slippageBps: number;
  feeUsdc: number;
}

export interface RebalanceInput {
  ts: number;
  epoch: number;
  fromRange: string;
  toRange: string;
  costEst: number;
  costActual: number;
}

export interface PnlSnapshotInput {
  ts: number;
  epoch: number;
  feesClaimed: number;
  ilRealized: number;
  swapCosts: number;
  priorityFees: number;
  net: number;
}

export interface PnlEpochRow {
  epochId: number;
  openedTs: number;
  closedTs: number | undefined;
  entryPrice: number;
  feesClaimed: number;
  ilRealized: number;
  swapCosts: number;
  priorityFees: number;
  net: number;
}

export class Ledger {
  private readonly db: Database.Database;

  constructor(dbPath: string) {
    mkdirSync(dirname(dbPath), { recursive: true });
    this.db = new Database(dbPath);
    this.db.pragma("journal_mode = WAL");
    this.migrate();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS decisions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ts INTEGER NOT NULL,
        tick_seq INTEGER NOT NULL,
        decision TEXT NOT NULL,
        reason TEXT NOT NULL,
        rule_trace TEXT NOT NULL,
        snapshot_json TEXT NOT NULL,
        mode TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_decisions_ts ON decisions(ts);
      CREATE INDEX IF NOT EXISTS idx_decisions_decision ON decisions(decision);

      CREATE TABLE IF NOT EXISTS epochs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        opened_ts INTEGER NOT NULL,
        closed_ts INTEGER,
        entry_price REAL,
        entry_base REAL,
        entry_quote REAL,
        close_reason TEXT
      );

      CREATE TABLE IF NOT EXISTS fills (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ts INTEGER NOT NULL,
        epoch INTEGER,
        mode TEXT NOT NULL,
        side TEXT NOT NULL,
        qty REAL NOT NULL,
        price REAL NOT NULL,
        slippage_bps REAL NOT NULL,
        fee_usdc REAL NOT NULL
      );

      CREATE TABLE IF NOT EXISTS pnl_snapshots (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ts INTEGER NOT NULL,
        epoch INTEGER,
        fees_claimed REAL NOT NULL,
        il_realized REAL NOT NULL,
        swap_costs REAL NOT NULL,
        priority_fees REAL NOT NULL,
        net REAL NOT NULL
      );

      CREATE TABLE IF NOT EXISTS rebalances (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ts INTEGER NOT NULL,
        epoch INTEGER,
        from_range TEXT,
        to_range TEXT,
        cost_est REAL,
        cost_actual REAL
      );

      CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    `);
    this.db
      .prepare("INSERT OR REPLACE INTO meta(key, value) VALUES ('schema_version', ?)")
      .run(String(SCHEMA_VERSION));
  }

  recordDecision(result: DecisionResult, snapshot: MarketSnapshot, mode: ExecutionMode): void {
    this.db
      .prepare(
        `INSERT INTO decisions(ts, tick_seq, decision, reason, rule_trace, snapshot_json, mode)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        snapshot.timestampMs,
        snapshot.tickSeq,
        result.decision,
        result.reason,
        JSON.stringify(result.trace),
        JSON.stringify(snapshot),
        mode,
      );
  }

  /** Timestamp of the most recent decision that would rebalance (RECENTER/SHIFT/REDUCE). */
  lastRebalanceTs(): number | undefined {
    const placeholders = REBALANCE_DECISIONS.map(() => "?").join(",");
    const row = this.db
      .prepare(`SELECT MAX(ts) AS ts FROM decisions WHERE decision IN (${placeholders})`)
      .get(...REBALANCE_DECISIONS) as { ts: number | null };
    return row.ts ?? undefined;
  }

  lastEnterTs(): number | undefined {
    const row = this.db
      .prepare("SELECT MAX(ts) AS ts FROM decisions WHERE decision = 'ENTER'")
      .get() as { ts: number | null };
    return row.ts ?? undefined;
  }

  /** Count of would-be rebalance decisions since a given epoch-ms boundary (start of ET day). */
  rebalancesSince(sinceMs: number): number {
    const placeholders = REBALANCE_DECISIONS.map(() => "?").join(",");
    const row = this.db
      .prepare(`SELECT COUNT(*) AS n FROM decisions WHERE ts >= ? AND decision IN (${placeholders})`)
      .get(sinceMs, ...REBALANCE_DECISIONS) as { n: number };
    return row.n;
  }

  recentDecisions(limit: number): DecisionRow[] {
    return this.db
      .prepare(
        `SELECT id, ts, tick_seq AS tickSeq, decision, reason, mode
         FROM decisions ORDER BY id DESC LIMIT ?`,
      )
      .all(limit) as DecisionRow[];
  }

  decisionCounts(): Record<string, number> {
    const rows = this.db
      .prepare("SELECT decision, COUNT(*) AS n FROM decisions GROUP BY decision")
      .all() as Array<{ decision: string; n: number }>;
    return Object.fromEntries(rows.map((r) => [r.decision, r.n]));
  }

  // ---------- Paper trading (M3) ----------

  getMeta(key: string): string | undefined {
    const row = this.db.prepare("SELECT value FROM meta WHERE key = ?").get(key) as
      | { value: string }
      | undefined;
    return row?.value;
  }

  setMeta(key: string, value: string): void {
    this.db.prepare("INSERT OR REPLACE INTO meta(key, value) VALUES (?, ?)").run(key, value);
  }

  deleteMeta(key: string): void {
    this.db.prepare("DELETE FROM meta WHERE key = ?").run(key);
  }

  virtualUsdc(): number | undefined {
    const row = this.db
      .prepare("SELECT value FROM meta WHERE key = ?")
      .get(VIRTUAL_USDC_KEY) as { value: string } | undefined;
    return row ? Number(row.value) : undefined;
  }

  setVirtualUsdc(amount: number): void {
    this.db
      .prepare("INSERT OR REPLACE INTO meta(key, value) VALUES (?, ?)")
      .run(VIRTUAL_USDC_KEY, String(amount));
  }

  openEpoch(e: { ts: number; entryPrice: number; entryBase: number; entryQuote: number }): number {
    const info = this.db
      .prepare(
        `INSERT INTO epochs(opened_ts, entry_price, entry_base, entry_quote)
         VALUES (?, ?, ?, ?)`,
      )
      .run(e.ts, e.entryPrice, e.entryBase, e.entryQuote);
    return Number(info.lastInsertRowid);
  }

  closeEpoch(epochId: number, c: { ts: number; reason: string }): void {
    this.db
      .prepare("UPDATE epochs SET closed_ts = ?, close_reason = ? WHERE id = ?")
      .run(c.ts, c.reason, epochId);
  }

  /** The single open epoch (closed_ts IS NULL), if any — used for startup reconstruction. */
  openEpochRow(): EpochRow | undefined {
    const row = this.db
      .prepare(
        `SELECT id, opened_ts AS openedTs, closed_ts AS closedTs, entry_price AS entryPrice,
                entry_base AS entryBase, entry_quote AS entryQuote, close_reason AS closeReason
         FROM epochs WHERE closed_ts IS NULL ORDER BY id DESC LIMIT 1`,
      )
      .get() as
      | {
          id: number;
          openedTs: number;
          closedTs: number | null;
          entryPrice: number;
          entryBase: number;
          entryQuote: number;
          closeReason: string | null;
        }
      | undefined;
    if (!row) return undefined;
    return {
      id: row.id,
      openedTs: row.openedTs,
      closedTs: row.closedTs ?? undefined,
      entryPrice: row.entryPrice,
      entryBase: row.entryBase,
      entryQuote: row.entryQuote,
      closeReason: row.closeReason ?? undefined,
    };
  }

  recordFill(f: FillInput): void {
    this.db
      .prepare(
        `INSERT INTO fills(ts, epoch, mode, side, qty, price, slippage_bps, fee_usdc)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(f.ts, f.epoch, f.mode, f.side, f.qty, f.price, f.slippageBps, f.feeUsdc);
  }

  recordRebalance(r: RebalanceInput): void {
    this.db
      .prepare(
        `INSERT INTO rebalances(ts, epoch, from_range, to_range, cost_est, cost_actual)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(r.ts, r.epoch, r.fromRange, r.toRange, r.costEst, r.costActual);
  }

  recordPnlSnapshot(p: PnlSnapshotInput): void {
    this.db
      .prepare(
        `INSERT INTO pnl_snapshots(ts, epoch, fees_claimed, il_realized, swap_costs, priority_fees, net)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(p.ts, p.epoch, p.feesClaimed, p.ilRealized, p.swapCosts, p.priorityFees, p.net);
  }

  /** Realized net across epochs active since `sinceMs` (opened or closed today, or still open). */
  dailyRealizedPnl(sinceMs: number): number {
    const row = this.db
      .prepare(
        `SELECT COALESCE(SUM(latest.net), 0) AS total FROM epochs e
         JOIN (
           SELECT s.epoch AS epoch, s.net AS net FROM pnl_snapshots s
           WHERE s.id = (SELECT id FROM pnl_snapshots WHERE epoch = s.epoch ORDER BY ts DESC, id DESC LIMIT 1)
         ) latest ON latest.epoch = e.id
         WHERE e.opened_ts >= ? OR e.closed_ts >= ? OR e.closed_ts IS NULL`,
      )
      .get(sinceMs, sinceMs) as { total: number };
    return row.total;
  }

  /** Per-epoch PnL: the latest snapshot for each epoch (zeros when none yet), ordered by epoch. */
  pnlByEpoch(): PnlEpochRow[] {
    const rows = this.db
      .prepare(
        `SELECT e.id AS epochId, e.opened_ts AS openedTs, e.closed_ts AS closedTs,
                e.entry_price AS entryPrice,
                COALESCE(s.fees_claimed, 0)  AS feesClaimed,
                COALESCE(s.il_realized, 0)   AS ilRealized,
                COALESCE(s.swap_costs, 0)    AS swapCosts,
                COALESCE(s.priority_fees, 0) AS priorityFees,
                COALESCE(s.net, 0)           AS net
         FROM epochs e
         LEFT JOIN pnl_snapshots s
           ON s.id = (SELECT id FROM pnl_snapshots WHERE epoch = e.id ORDER BY ts DESC, id DESC LIMIT 1)
         ORDER BY e.id`,
      )
      .all() as Array<PnlEpochRow & { closedTs: number | null }>;
    return rows.map((r) => ({ ...r, closedTs: r.closedTs ?? undefined }));
  }

  close(): void {
    this.db.close();
  }
}
