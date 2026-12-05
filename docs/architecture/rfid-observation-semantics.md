# RFID observation semantics

An RFID offer is an advisory unique match among active rows observed during a successful, bounded, exhausted inventory traversal. The provider supplies `observed-exhaustive` only for a fresh read interval with no locally known invalidation. Stale, incomplete, or unavailable observations cannot produce an offer.

The observation describes what the traversal returned during its read interval. It does not guarantee a remote snapshot, global uniqueness, or that inventory has not changed since the read. An RFID tag also does not prove physical installation. Scope and service identity remain part of the offer.

An operator must independently confirm the spool before any assignment. An offer does not automatically assign a spool or influence printer commands.
