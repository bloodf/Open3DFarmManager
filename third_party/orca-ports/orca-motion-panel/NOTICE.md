# Motion panel source notice

Ported from bloodf/orca-ui-foundation@f665bded26366b1ca5b23906f5d4b7ba83570723

Copyright (c) 2026 bloodf. MIT License, retained in LICENSE.

Source files:

- src/components/OuiControlRow.vue: labelled grid rows with a separate current reading.
- src/components/OuiSetpoint.vue: immediate draft validation, disabled controls, error descriptions and finite readouts.

Adaptations use existing Vue, native inputs and farm Button. No PrimeVue, icons,
fonts, assets or new dependencies are copied. Range rejection and integer factors
preserve farm behavior rather than silently clamping a command. The existing
page confirmation controller and Connector safety checks remain authoritative.
No upstream NOTICE file was present at this commit. The upstream LICENSE's
third-party notice is retained verbatim; none of those third-party sources were copied.

Fixtures are synthetic and source-derived. They are not hardware captures.
