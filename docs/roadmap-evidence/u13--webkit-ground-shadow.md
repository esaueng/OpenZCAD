---
row: U13
---

The iPhone and iPad simulators showed a dark rectangle covering the light's
entire shadow area. Switching away from hardware depth comparison cleared it.
Apple touch devices now render a `BasicShadowMap` (`groundShadowMapType`,
`isAppleTouchDevice`) and the shadow catcher filters it in its own shader with
the same five Vogel-disk taps, radius and per-tap bilinear four-texel
comparison as hardware PCF, so the shadow stays soft and the floor outside it
clear. Desktop keeps `PCFShadowMap` and an unchanged shader.
`packages/viewport/src/render/groundShadow.test.ts` preprocesses the catcher's
fragment shader per shadow-map type (desktop identical to three's, Basic with
one soft `getShadow` and no compare sampler) and
`test/ground-shadow-apple-touch.test.ts` pins the viewer's per-device choice.
Verified with matching before and after captures of the mounting bracket on
the iPhone 17 Pro Max simulator in dark mode and the 11-inch iPad Pro
simulator in light mode with History open.

The `@ci-smoke` case in `test/e2e/touch-navigation.spec.ts` emulates iPadOS
device detection in Chromium. It checks shader errors and measures pixels
before and after the shadow draw for a raised block, covering the shadow
interior, filtered edge and clear grid.
