# Spooler statistics projection port

`packages/shared/src/orca-spooler/statistics-projection.ts` ports the parts of
`stats_data` from
[`plugin/spooler/stats.py`](https://github.com/bloodf/spooler/blob/084e3da36b57d3cbe24fe173d6a4cb448cba7030/plugin/spooler/stats.py)
at commit `084e3da36b57d3cbe24fe173d6a4cb448cba7030` that the existing
`statsData` port does not cover: the local calendar read through
`time.localtime`/`time.mktime`, `str(period)`, `core.parse_low` for the
low-stock setting, and the history key reads that fail on hand-edited entries.
Time, time zone, settings, history and spools are injected; it has no I/O.

The upstream source is GPL-3.0-only. Its license and notice are reproduced here.
