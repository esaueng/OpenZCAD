---
row: AS09
---

A passive limit that binds before a fold is no longer called `loop:singular` when the walk's refused attempt crosses the fold (#3041): the freed trial step that tests the push is halved, down to the finite-difference step, until it closes on the branch short of the fold, and a limit the stop itself rests on is tried even when the refused attempt never reached it. Tests: the 10/2/3.1961507722608067/5 mm four-bar on branch −1 from a crank of 10°, its rocker floored at its starting angle, names the rocker's minimum for a request to 20° with one refused attempt; a property sweep over four-bars resting on a rocker limit (first- and second-order pushes, both branches and directions, one to eight refused attempts, requests past the fold) names the limit whenever the circle-intersection oracle crosses it before the fold and never when it does not (`test/assembly-loop-solver.test.ts`, "#3041").
