---
row: U13
---

Tablet's panel rail and mode trays are fixed-size icons, and the inspection
palette joins them on iPhone and iPad. Names are text beside each control
with a background halo and no box: shown after 250 ms of hover (Apple
Pencil included), for 1.2 s after a tap that runs at once, and on a hold
that runs nothing, fading and sliding 3 px unless motion is reduced.
Settings › Controls › Tool names offers Always show, per device, without
growing buttons. `ToolNames.test.tsx`, `SettingsPage.test.tsx` and
`compact-inspect-palette.spec.ts`. Tablet remains opt-in.
