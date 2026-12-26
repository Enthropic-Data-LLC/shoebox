# Changelog

## Unreleased

- **Finding someone by name.** The name boxes have their own list, which stays open and narrows as you type any part
  of a name, and works the same in every browser and with trees of tens of thousands of people.
- **Whose occasion it is.** Next to *Occasion*, pick the bride's (or groom's, or baby's) face, even without knowing
  her name, or someone in the tree. A face is matched to people who married around the photo's date; a named
  person's own wedding, birth or death dates the photo, and their family is suggested first.
- **Weddings, births and deaths in every month count.** Those in autumn and winter were often ignored when dating a photo.
- **A failed FamilySearch login says why at once.** It could take over a minute, sent a wrong password five times,
  and blamed the password even when FamilySearch couldn't be reached.
- **Safer page.** The browser is told to run only Shoebox's own code, and the server hands out only the page's
  files, not everything in its folder. The container uses a `requests` without known holes.
- **Clear messages when it can't start**, such as when the port is already in use.
- **Captions that name someone who may be living** no longer reach the .xmp files when they're only a guess or the
  couple at a wedding, unless you chose to name living people there.
- **Closing the face popup** is easier: Close is a button that stays in view, Cancel sits under the face, and a
  click outside the popup closes it. None of them decides anything about the face.
- **Faces no longer end up in the wrong picture** when another one is opened while *Look harder* or *Mark a face*
  is still reading. Opening many pictures in a row also uses less memory.
- **Relative ages use birth dates** for the people identified. Before, a mother could be listed as younger
  than her son because of how the faces looked. Other faces are now placed around the known ones.
- **Married-in family.** Once someone in the photo is confirmed, their in-laws are suggested only from
  about the time of the marriage that joined the families, even if the photo's date is a guess. A switch
  beside the date can include them always, or leave them out and suggest only blood relatives.
- **Not married yet.** Each face can be marked "not married yet" or "married". For someone confirmed, that
  places the photo before or after their wedding, and keeps in-laws who weren't family yet down the list.
  For anyone else, it favours people whose marriages fit.
- **Your tags are kept with your pictures.** Open a folder of pictures and Shoebox saves who is where in
  small files beside them. The pictures themselves are never changed. `shoebox-catalog.json` brings
  everything back in another browser or on another computer; `NAME.jpg.xmp` holds names and face
  positions in the standard form other photo programs read. People who may be living are left out of the
  `.xmp` files unless you turn that on. In browsers that can't save into a folder, download the catalog.
- **Looks back.** When you confirm someone, every picture already read is checked again for them, and
  whatever is found waits for your yes. Saying ✕ is remembered too.
- **Compare.** Click a suggestion to see the pictures that person was already named in, beside the face
  you're deciding on. You can also fetch more of them from your tree, or point out which face is theirs in
  a group picture they're attached to.
- **Age order.** Those pictures run from youngest to oldest. Drag any that are out of place: the order is
  saved, corrects the ages read from the faces, and helps date the pictures around them.
- **ID numbers and birth dates.** People are shown with both, and can be picked by typing or pasting an
  ID. The `.xmp` files carry FamilySearch IDs as well as names.
- **Fairer percentages.** People already named in your pictures get a fair share of the chance, so a good
  face match no longer shows as "<1%" in a big tree when the photo has no date.
- Reopening a picture brings back its names, date, place and occasion.
- **Learns faces from your tree's pictures.** *Known faces* can read the pictures your tree links to
  (websites) or names (files in a folder you choose), and suggests whose face is whose. It works outward
  from the person you pick, and nothing is used until you say yes. Works with trees from any program,
  including pictures kept as separate records and faces marked in the tree (MyHeritage, GEDCOM 7).
- **Recognises people across the years.** Faces are compared with a better model (SFace), and each person
  keeps up to 24 different faces instead of the 12 most recent. A new face only has to match one of them,
  so every one you confirm helps with the ages around it. Confirming someone also looks for them in group
  pictures already read.
- Saved faces from older versions are read again from their little pictures. Any that can't be are marked
  in *Known faces*; confirm those people again in a photo.
- Reloading the page while the face models were still loading could stop faces from ever being found.
- Reloading the page right after a change could lose that change.
- Confirming the same choice twice no longer leaves the face saved after *Undo*.
- `npm ci` and the container build now also fetch the SFace model (38 MB, checked against a fixed
  fingerprint).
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
