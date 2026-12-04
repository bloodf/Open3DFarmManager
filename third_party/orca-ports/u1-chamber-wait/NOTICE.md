# Provenance

The chamber-wait preparation transform is ported from `src/u1control/gcode.py`,
`ensure_chamber_wait`, in bloodf/u1control at commit
`9a3e3e0f612c34488e9dee7792e705d7a7335bee`.
Source: https://github.com/bloodf/u1control/blob/9a3e3e0f612c34488e9dee7792e705d7a7335bee/src/u1control/gcode.py
Source SHA-256: `f3539b9499f8bc6ced1ef3a600e8af2eae70c018b5084590df913929bb004efc`.
The upstream GPL version 3 license is reproduced verbatim in LICENSE.
This port adds explicit opt-in and bounded input validation; it does not dispatch commands.
