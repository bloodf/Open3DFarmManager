# Kobra direct LAN ports

Source: bloodf/kobracontrol, commit 94c76fd64d3600c7a43801a0540c799c0d6f9570.
Author: bloodf. Upstream pyproject.toml declares GPL-3.0-only and no dependencies.
The complete upstream LICENSE is retained alongside this notice. Existing project
copyright and MIT notices remain in their original locations.

Adapted source paths:

- src/kobracontrol/kobra.py, PRE_PRINT: additional preparation phases in
  facts.ts, gate.ts and status.ts. Preparation progress remains ignored.
- src/kobracontrol/kobra.py, LIST_DATA and file_details: native list pagination
  and local file-detail root in files.ts.
- src/kobracontrol/files.py, plan and _finite: layer_count and estimated_time_s
  in files.ts. Existing layers and print_time remain fallback fields; finite,
  nonnegative numeric values are required and booleans are refused.

Compared src/kobracontrol/mqtt.py and connection.py against the existing direct
LAN connection and request API. Kept existing pinned TLS identity, disabled
QoS-zero queue, report correlation and single-send outcomes. Reconnect remains
transport recovery, never a command replay. No Python MQTT stack or host service
was imported. Compared ace.py with existing box/slot facts and local gates;
parity is covered through those APIs without adding an alternate ACE driver.

The source-parity test fixtures are synthetic, not hardware captures. No hardware
qualification is claimed. No new dependencies or package changes were made.
