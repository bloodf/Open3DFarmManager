// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030, plugin/spooler/stats.py.
// Copyright (C) 2026 Dan J Moore
// Copyright (C) 2026 Heitor Ramon Ribeiro and Spooler contributors
// License and notices: third_party/orca-ports/history-period/.

// Reuse the history export's deterministic implementation and injected local clock.
export { period_start } from './spooler-history-export'
export type { LocalClock, LocalTime } from './spooler-history-export'
