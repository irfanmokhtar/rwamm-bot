# hedge/ — reserved (v1 stub, not wired)

v1 ships **no** hedging / perp leg. This folder holds only the `HedgeProvider` interface so a delta-hedge
module can be added later (short perp against LP base exposure) without touching the engine.

Nothing imports `hedge/` in v1. Do not add a live hedge path here without its own milestone, gating, and
risk review — a perp leg introduces liquidation, funding, and cross-venue settlement risk not modeled elsewhere.
