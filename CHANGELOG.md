# Changelog

## Unreleased

- Combining trees no longer gives people each other's sources. Each file numbers its sources from 1,
  and those numbers clashed. Every merge is now checked, and stops if any source would move. Trees
  combined by 0.1.0 can't be fully repaired: citations that can't be told apart are left out, so
  combine the original downloads again if you have them.
- `shoebox.sh mergemyancestors` uses Shoebox's merge, and never overwrites a file.
- Adding a FamilySearch download to your tree no longer repeats events and other names that were
  already there. Adding another download also clears repeats made by earlier versions.
- Adding a FamilySearch download to your tree no longer drops people when the tree file has blank
  lines. If people in the tree have no FamilySearch ID, Shoebox now says so and leaves the tree
  alone; before, all of them were folded into one person.
- A download whose FamilySearch login ends part-way now stops with a message instead of showing
  "running" forever.
- Damaged tree files and photo data no longer cause errors, and impossible photo dates are ignored.
- The local server answers malformed requests with a clear error.
- New tests: simulated FamilySearch, malformed input, and the page in a real browser.
- An idle FamilySearch login, with its password, is now dropped after two hours; before, it stayed
  in memory until the next login. Finished downloads are dropped after an hour the same way.
- Portraits linked in a tree file are no longer loaded from other websites unless you turn on
  *Show portraits linked in the tree*.
- *Forget everything* also logs out of FamilySearch and clears saved FamilySearch IDs and searches.
- The command-line tools refuse to run in the home folder, which the container could read in full.
- `shoebox.sh getmyancestors` and `shoebox.sh mergemyancestors` run getmyancestors' command-line
  tools from the container, in the current folder.

## 0.1.0 (2026-12-25)

First public release.

- Face detection, age ranges and sex in the browser, tuned for grainy and faded scans.
- GEDCOM 5.5 / 5.5.1 import with approximate dates, places and estimated birth years.
- Bayesian matching of faces to people: age that year, alive then, sex, place, kinship to confirmed
  people, likeness to saved faces, and "someone not in this tree".
- Relative ages across the faces in one photo.
- "What the photo tells us": date range, birth and death limits, place and occasion, with confidence levels.
- Occasions: wedding, funeral, new baby.
- Known faces, kept in the browser, with review and removal.
- Optional FamilySearch downloads, merging into the loaded tree, and circling out from confirmed people.
- Podman container listening on localhost only.
