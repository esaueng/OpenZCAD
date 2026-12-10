---
row: AS09
---

A typed loop value the loop refuses no longer stops a running Animate sweep or clears its pose (#2876): `JointDetails` asks `assemblyRuntime.setOverride` to end playback (`endPlayback`) instead of calling `stop()` first, and the runtime ends it only once the loop accepts the value, so a refused value changes only the loop notice, which a joint sweep's frames now keep while it plays. Test: a four-bar's closing pin typed past its reach while a wheel off the loop sweeps keeps the same playback, the sweep's frame and the notice over later frames, and a reachable value still stops the sweep and commits the loop (`apps/web/src/lib/assembly/loopDrive.test.ts`, "leaves a running sweep and its pose alone when a typed tie is refused (#2876)").
