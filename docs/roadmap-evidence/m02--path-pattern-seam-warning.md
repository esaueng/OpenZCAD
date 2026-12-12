---
row: M02
---

On a closed path, a Path pattern whose last copy comes back round onto the original (Count n + 1 at a spacing of the loop over n, within the fit's 1e-9-of-length slack) still refuses Done, and the command bar now says so in place of the exact preview's refusal: "Copy 9 would land on the original where the path starts: … Count includes the original. Use 8 copies, or a spacing of 22.852 for 9." (the suggested spacing is printed fine enough to fit as typed). A path too short by less than the third decimal shows its reach and length to as many places as tell them apart (`test/path-pattern.test.ts`, `apps/web/src/lib/inPlace/tools.test.ts`, `apps/web/src/hooks/useInPlaceCommand.test.tsx`, #2140).
