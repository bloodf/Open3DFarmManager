# Calculator redirect policy source notice

Ported from bloodf/orca_print_calculator@6c72bfbb161a3f6a34e0a970b5d88d45de6f44cc, `src/orca_print_calculator/core.py`, `_SameOriginRedirect.redirect_request` and `http_error_302`.

Copyright (c) 2026 bloodf. MIT License, retained verbatim in LICENSE.

This is a pure decision over supplied request, response and redirect-history snapshots. It does not open URLs, resolve DNS, consume a response, or authorize a network request. Effects describe the upstream response handling; callers remain responsible for enforcement. OpenFarm SSRF and Connector scope rules remain stricter and authoritative. This is not a completed runtime integration.

The port deliberately refuses malformed, non-HTTP(S), credential-bearing, non-ASCII or oversized URLs and malformed or oversized history rather than reproducing every urllib parser repair or exception. History keys preserve authority spelling and explicit ports as urllib does. Ambiguous encoded dot segments and absolute dot-segment references are refused. WHATWG URL resolution can still differ from Python urllib for unusual references, including empty query or fragment delimiters. Results omit URLs and headers to avoid disclosing private data; the selected input field identifies the location. Source method and status checks, same-origin checks, header precedence, and urllib's repeat and total limits are represented within this bounded subset. No parity is claimed outside it.
