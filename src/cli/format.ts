// Responsibility: small display helpers for CLI output (address redaction, number formatting).

import { redactAddress } from "../logging.js";

export function addr(a: string, redact: boolean): string {
  return redact ? redactAddress(a) : a;
}

export function num(n: number | undefined, digits = 2): string {
  if (n === undefined || Number.isNaN(n)) return "n/a";
  if (!Number.isFinite(n)) return n > 0 ? "∞" : "-∞";
  return n.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

export function bps(n: number | undefined): string {
  return n === undefined || Number.isNaN(n) ? "n/a" : `${num(n, 1)} bps`;
}

export function age(sec: number): string {
  if (!Number.isFinite(sec)) return "∞";
  if (sec < 90) return `${sec.toFixed(0)}s`;
  if (sec < 5400) return `${(sec / 60).toFixed(1)}m`;
  return `${(sec / 3600).toFixed(1)}h`;
}
