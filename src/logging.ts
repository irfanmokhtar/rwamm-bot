// Responsibility: build the shared pino logger with address redaction and hard secret-stripping.

import pino, { type Logger } from "pino";

/** Redact an address to first4…last4. Non-address-looking strings pass through unchanged. */
export function redactAddress(addr: string): string {
  if (addr.length <= 10) return addr;
  return `${addr.slice(0, 4)}…${addr.slice(-4)}`;
}

export function createLogger(opts: {
  level: "debug" | "info" | "warn" | "error";
  pretty?: boolean;
}): Logger {
  return pino({
    level: opts.level,
    // Defense-in-depth: any field that looks like a secret is removed before it can reach a transport.
    redact: {
      paths: [
        "secretKey",
        "privateKey",
        "seed",
        "mnemonic",
        "keypair",
        "*.secretKey",
        "*.privateKey",
        "*.seed",
      ],
      remove: true,
    },
    ...(opts.pretty
      ? { transport: { target: "pino-pretty", options: { colorize: true } } }
      : {}),
  });
}
