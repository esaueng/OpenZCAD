---
row: I04
---

DXF export appends polyline vertices directly to the output, avoiding the
JavaScript argument limit on detailed curves (`dxf-writer.test.ts`, 20,000 vertices).
