---
row: M02
---

An edit of a Path Pattern that picks the same guide curves again, in any
order, keeps their stored order, so the stored start stays the same physical
end and every copy stays put unless Start changes (#2128;
`test/path-pattern-pick-order.test.ts` on the exact build,
`apps/web/src/lib/inPlace/tools.test.ts`).
