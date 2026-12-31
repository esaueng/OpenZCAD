---
row: L16
---

Test tool for the start gate, not a slice: `pnpm build:mesher-bodies` builds the
OpenZCAD bodies of OpenFEA's qualification list, checks them and writes the same
bytes on every run ([docs](docs/mesher-bodies.md),
`test/mesher-bodies.test.ts`). The first 32 bodies are unchanged; 27 more cover
revolves, tapped and countersunk holes, variable and meeting fillets, draft,
ribs, patterns, shells, a spring, text, thin walls and tangent faces.
