# I10 native CAD translator qualification

Design and public-source review, 2026-12-04. [I10](../../ROADMAP.md#i10)
gates the native exchange directions in [I11–I14](../../ROADMAP.md#i11).
[The interoperability scope](file-format-interoperability.md) and
[Remus O5.6](https://github.com/esaueng/remus/pull/883) require independent
geometry evidence for each advertised direction. This note recommends an
evaluation order. The product may continue to accept STEP from a user's
existing exporter while native-format evaluation proceeds.

**Recommendation.** Start with an offline, part-only 3DM v8 reader
prototype using openNURBS bindings and a bounded Remus geometry mapping.
In parallel, establish a STEP comparison corpus for native formats whose
readers are less accessible. If native XT, ACIS or SolidWorks demand
justifies a commercial evaluation, try a user-operated local conversion
first, subject to permitted use. Consider an opt-in desktop adapter after
the geometry results and licence terms are known. The licence and hosting
decisions remain open.

## Decision matrix

The commercial names below identify the sources and candidates for
qualification. The public tables establish documented capabilities.
OpenZCAD has no measured translation results for these paths, and
approval to run or distribute a commercial component has yet to be obtained.

| Route | Execution and output | Licence and cost | Evidence and decision |
| --- | --- | --- | --- |
| Commercial SDK | Native process on the licensed platform. Use STEP plus explicit metadata and quality reporting as the first bridge, or map precise data directly if the bridge loses a required class. Published web viewing capability does not establish local browser parsing. | HOOPS Exchange uses a contract-bound key. Its distribution guide lists the runtime binaries, with no public production terms or price established here. CAD Exchanger SDK publishes a first-year development fee, annual maintenance and distribution fees per end-user machine, with format, platform and deployment choices affecting the quote. Desktop bundling, self-hosted projects, SaaS, build agents and fixture publication each need applicable terms. | Broadest advertised proprietary coverage. Require an exact package/platform pin and an affordable agreement permitting the intended distribution. [HOOPS key terms](https://docs.techsoft3d.com/exchange/2025.6.0/release_notes.html), [binary distribution](https://docs.techsoft3d.com/exchange/2025.6.0/distributing.html), [runtime platforms](https://docs.techsoft3d.com/hoops/exchange/start/supported-platforms.html), [CAD Exchanger SDK pricing](https://cadexchanger.com/products/sdk/pricing/) |
| Local desktop converter | User installs and runs the converter on their workstation, exports STEP and selects it in OpenZCAD. CAD Exchanger Lab documents macOS, Windows and Linux. Record actual platform, version, activation and network behavior. An automated Tauri helper would have its own permissions and packaging under [L06](../../ROADMAP.md#l06). | Lab has subscription and perpetual options. Its public pricing page gives no amount. The end-user EULA restricts passing through import/export functionality without written consent, and restricts evaluation use, including benchmarking. A user's desktop seat does not grant bundling or automated integration rights. | Lowest implementation effort when users already have a permitted tool. The manual workflow proves the STEP bridge on a specific converter build. It cannot establish a browser-native reader. [Lab](https://cadexchanger.com/products/gui/), [pricing](https://cadexchanger.com/products/gui/pricing/), [EULA §§1.2–1.4](https://cadexchanger.com/legal/) |
| Independent Remus reader or open-format adapter | In-process native or isolated WASM worker, with lazy loading in the browser. Use format-specific parsing and a bounded Remus arena mapping. For 3DM, prototype with the pinned openNURBS-based WASM package. | rhino3dm is MIT-licensed. Include the licence notice with redistributed copies and inspect notices in the actual package. No vendor runtime fee for this package under that licence. Engineering, bundle size, corpus maintenance and security updates are costs. Published XT documentation is an input to a separately scoped reader assessment. | Best local-first fit where specifications and fixtures are usable. I13 has an existing parser candidate. XT needs a separate assessment of specification and fixture rights, entity coverage and version drift. No independent ACIS or SolidWorks parser candidate is qualified by this review. [rhino3dm licence](https://github.com/mcneel/rhino3dm/blob/main/LICENSE), [WASM package](https://www.npmjs.com/package/rhino3dm/v/8.35.0), [Siemens XT and translator documentation](https://www.siemens.com/en-us/products/plm-components/parasolid/data-access-translation/) |

### Format, direction and version inventory

Read and write are separate qualifications. Commercial figures are vendor
claims for the cited documentation snapshot. Confirm them against the exact
licensed build before establishing an OpenZCAD support window. A dash means
no candidate capability established for that direction in this review.

| Roadmap direction | Commercial SDK inventory | Local converter inventory | Independent starting scope |
| --- | --- | --- | --- |
| [I11](../../ROADMAP.md#i11) Parasolid `.x_t` / `.x_b` | HOOPS public table lists read through v39 for text/binary and write as text v14.0. CAD Exchanger lists both extensions as read/write. | Lab product family lists text/binary read/write. Per-build reader floor, writer version and binary output need confirmation. | Consider one published XT text version and an analytic-solid reader only, contingent on fixture access and exact trim mapping. Binary and writing remain separate. |
| [I12](../../ROADMAP.md#i12) ACIS `.sat` / `.sab` | HOOPS lists read 1.3–35.0 and write 5.0 for SAT/SAB. CAD Exchanger lists text/binary read/write. | Lab product family lists text/binary read/write. Per-build minimum/maximum and output version need confirmation. | — |
| [I13](../../ROADMAP.md#i13) Rhino `.3dm` | HOOPS lists read v4–v8, with no 3DM writer in its export table. CAD Exchanger lists read/write. | Lab product family lists read/write. Per-build archive versions need confirmation. | Pin rhino3dm JS/WASM 8.35.0 for an evaluation. Read v8 first and evaluate v8 writing separately. Prove the supported members of the v8 object set and then independently qualify any older archive versions. |
| [I14](../../ROADMAP.md#i14) SolidWorks `.sldprt` / `.sldasm` | HOOPS lists 1997–2026 read. CAD Exchanger's format page lists 2004–2025 read. No writer is in I14 scope. | Lab product family documents the same 2004–2025 claim. Prove the installed build against chosen part versions before external-reference and configuration cases. | — |

Sources for table entries are the [HOOPS read/write tables](https://docs.techsoft3d.com/hoops/exchange/start/supported-formats.html),
[HOOPS 2026.8.0 Parasolid read update](https://docs.techsoft3d.com/hoops/exchange/release_notes/2026.8.0.html),
[CAD Exchanger product directions](https://cadexchanger.com/formats/),
[its SolidWorks version page](https://cadexchanger.com/solidworks/) and
[the rhino3dm API examples](https://github.com/mcneel/rhino3dm).
The public product-wide CAD Exchanger table does not pin numeric
XT, ACIS or 3DM limits to a build. Treat those endpoints as unknown
until documented and checked. A 3DM viewer rendering a tessellation
and a reader exposing B-rep objects each give a starting point. Exact
Remus trims, coedges and surface mapping still need proof.

## Qualification gate and sequence

1. **Record each run.** Record source producer, format/version/encoding,
   direction, translator package and digest, target platform, options and
   STEP AP/edition or arena contract. Record the Remus pin and actual
   packaged IO digest (the consumer manifest at review pins
   `a0640f4c1e27eb6fae2e1ad6fdd22f3e9c6a76d3`). Identify source and
   output units, representations, validation result, warnings, omitted
   objects and provenance. Version bounds stay explicit in both reader
   and writer UI. Test the oldest and newest supported versions and a
   refused one outside each chosen bound, separately for text and binary.
2. **Establish independent geometry evidence.** Use synthetic or explicitly
   redistributable fixtures authored independently of the translator under
   test. Obtain source invariants from analytic dimensions or an independent
   source tool, and compare both the STEP output and the final Remus model
   to localize errors. Where direct mapping is evaluated, compare it with
   the same source and STEP bridge. Prove mm/inch conversion, placements,
   solid and shell validity, volume/area, bounds, analytic surface and
   curve parameters, NURBS knots/weights, face trims, coedge sense and
   orientations. Include a through hole, a cavity, disconnected and
   transformed solids, and a trimmed rational surface. Use signed-off
   per-fixture tolerances in physical units and record measured deltas.
   For exports, re-read in an independent receiving tool and compare
   against the OpenZCAD source. A tool reading its own output supplements
   that evidence.
3. **Classify scope loss explicitly.** Start 3DM with v8 curves and one
   analytic or trimmed NURBS B-rep at a time, under [I01](../../ROADMAP.md#i01)
   and [K09](../../ROADMAP.md#k09) where needed. Reject or separately classify
   mesh and plugin objects. A bridge that approximates a required analytic
   surface or drops required metadata cannot qualify that claimed scope.
   Choose a narrower subset or qualify direct mapping. Report any allowed
   healing or approximation. Accept native SolidWorks parts before
   assemblies. For assemblies, prove nested transforms, repeated occurrence
   identity, names, colors and configurations with only explicitly supplied
   references. Missing references refuse a complete import and partial
   import needs an explicit choice and named omissions. Those cases depend
   on [I02](../../ROADMAP.md#i02), [U06](../../ROADMAP.md#u06),
   [AS01](../../ROADMAP.md#as01) and Remus O5.1/O5.4/O5.5.
4. **Prove operational bounds and replay.** On the shipping target, measure
   cold start, added compressed download, peak memory, warm processing time,
   and cancellation/cleanup at small and upper-bound fixture sizes. Publish
   input, entity, geometry and time ceilings before enabling a direction.
   Keep the translator off the default startup path. Contain its file
   access and use explicit user-selected input. Keep the validated neutral
   artifact and provenance needed for offline replay under existing source
   persistence rules. Validate before one atomic import. Cancellation,
   unsupported data and stale results preserve the prior document. Test
   offline save/reopen and rollback in the final package.
5. **Revisit optional integration with evidence.** Qualify each format
   independently. Use the STEP bridge first for XT/ACIS and SolidWorks
   when a permitted evaluator exists. If translated parts or assemblies
   fail the qualified metadata or geometry contract, stop that direction at
   the boundary. In parallel with the open 3DM prototype, scope a published
   XT text reader only after access, maintenance cost and target subset are
   established. Keep proprietary translators outside the default
   Apache-2.0 Remus build.

## Owner decisions for later evaluation

| Open decision | Recommendation and evidence needed |
| --- | --- |
| Is there enough demand to fund a commercial translator, and for which format/direction and deployment? | Defer purchase pending the 3DM and STEP baseline, then price a bounded part-first slice with demonstrated demand. Compare first-year and renewal fees, desktop seats or server nodes, activation, permitted CI and evaluation, redistribution, third-party notices and upgrade obligations. No signed terms or dollar amount were verified. |
| Should hosted conversion ever be offered after local qualification? | Keep conversion local by default. Consider a separate opt-in hosted worker only if local coverage is insufficient and licensing permits the target topology. Bring a concrete latency and cost budget, user consent before upload, region and retention choices, cancellation/deletion behavior and operating ownership. Hosting approval is independent of a licence purchase. |

## TEST-4 native-project SQLite qualification

The [14 October review](../reviews/project-review-2026-10-14.md) tracks a
separate gap in the existing SHAPR importer. Its contract remains
[L04](../../ROADMAP.md#l04) evidence-only. The importer uses SQLite for
the workspace schema and never passes embedded native geometry to a
translator. Existing [workspace parser tests](../../packages/io-shapr/src/schema-v269.test.ts)
use a substitute database, so they do not exercise the wrapper's SQLite
configuration. [The archive entry point](../../packages/io-shapr/src/parse.ts)
and [the SQLite wrapper](../../packages/io-shapr/src/sqlite.ts) are the
test boundaries.

| Guard | Synthetic fixture or assertion | Pass evidence |
| --- | --- | --- |
| Header and page bounds | Build a minimal checkpointed workspace and package it in the expected archive entry. Change one header property per case. Include undersize, bad signature, invalid page size and page bounds that exceed the entry. Exercise the caller-supplied size budget with a small configured limit. Use a clean control and cover the valid 64 KiB page-size encoding. | Named refusal before SQLite initialization for each rejected header, and a successful open for valid controls. An archive limit refusal and a direct SQLite header size refusal need their own assertions. |
| Connection configuration | Use the pinned SQLite WASM build to verify read-only open and effective connection settings on a valid generated fixture. Observe the seven DB configuration switches, query-only/trusted-schema pragmas and runtime limits before the first schema query. Add a narrow adapter-level check for fail-closed configuration errors and handle cleanup. | Guard assertions distinguish a missing configuration call from a SQLite default. The clean query succeeds, and failure closes the handle and returns no import result. [SQLite connection configuration reference](https://sqlite.org/c3ref/c_dbconfig_defensive.html) |
| SQL bytes | Exercise the internal wrapper with bounded, harmless read queries on a synthetic workspace. Compare ASCII and multibyte text at the byte boundary. Confirm the independent SQLite SQL-length limit on the configured handle. | Just-over-limit UTF-8 input receives the wrapper refusal before execution. At-limit input reaches the engine, whose boundary result is asserted separately. [SQLite runtime limit reference](https://sqlite.org/c3ref/limit.html) |

Generate all cases in tests using fictitious data and keep files free of
customer data or embedded native geometry. Treat each guard as covered
only when its assertion fails independently if that guard is missing.
The full slice still needs a real-WASM fixture harness and assertions for
the separate wrapper and connection layers. TEST-4 remains open after
this note. It can be delivered without a translation licence or native
format integration.
