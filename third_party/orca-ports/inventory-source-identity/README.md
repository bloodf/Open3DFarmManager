# Inventory source identity

This pure port defaults unknown source selections to Spoolman, as the reference does. It returns the reference display name and source key: `bambu` for Bambu Cloud or the supplied Spoolman address. Identity construction requires a nonempty Spoolman key and a positive safe integer spool number. Keys and selection strings are limited to 2048 UTF-16 code units. A JSON tuple includes both provider and source key, so Bambu and a Spoolman address named `bambu` cannot collide. This tuple is an OpenFarm identity, not the reference's raw source key.

The address is an opaque identifier, not a validated URL. Callers must not pass credentials or other secrets in it. The result does not grant access or establish connectivity. No runtime or UI integration is included. Integration, database, browser and hardware acceptance remain pending.
