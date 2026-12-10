---
row: AS02
---

A viewport drag blocked only because the view sees the joint's turn plane edge-on (or its slide axis end-on) now says "Edge-on here — orbit or switch views to drag" instead of "No movable joint", which stays for parts with no usable joint (#2378): the press records why it was blocked, and the blocked attempt leaves the pose untouched. Test: the same revolute refused in a grazing orthographic Right view, a grounded part keeping "Grounded" there, and the joint dragging in Top view (`apps/web/src/components/viewer/assemblyViewport.test.ts`, "tells an edge-on view from a part with no movable joint (#2378)").
