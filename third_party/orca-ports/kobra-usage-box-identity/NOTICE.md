# Kobra usage box identity

Ported from bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570,
`src/kobracontrol/ace.py` (`_indexed`, `aggregate_slots`) and
`src/kobracontrol/usage.py` (`Ledger.begin_use`, `UsageMixin._book`).
Author: bloodf. Licensed GPL-3.0-only. The exact upstream license is retained
at [../kobra-ace-box-mapping/LICENSE](../kobra-ace-box-mapping/LICENSE).
Existing project copyright and MIT notices remain in their original locations.

The facts parser retains unresolved identity provenance for usage accounting.
The Connector adaptation keeps explicit box/local-slot identity instead of
flattening it into the source's global slot number. Legacy first-box numeric
mappings remain supported; explicit box usage requires a `boxId:localSlot`
mapping and refuses unresolved identities. Duplicate identities are refused
conservatively. Consumption remains measured from start/end observations;
source slicer estimates are not introduced. An additive booking is reserved
before sending and an uncertain result is never retried automatically.
Synthetic behavior fixtures do not establish hardware or runtime integration.
