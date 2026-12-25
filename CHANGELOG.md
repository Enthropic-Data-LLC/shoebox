# Changelog

## Unreleased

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
