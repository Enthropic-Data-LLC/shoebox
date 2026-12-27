<p align="center"><img src="img/logo.svg" width="110" alt=""></p>

<h1 align="center">Shoebox</h1>

<p align="center"><em>Who's in that old family photo?</em><br>
Match the faces in a photo to the people in your family tree, in your browser.</p>

<p align="center">
<a href="LICENSE"><img alt="License: GPL-3.0" src="https://img.shields.io/badge/license-GPL--3.0-8a5a2b"></a>
<a href="https://github.com/Enthropic-Data-LLC/shoebox/actions/workflows/ci.yml"><img alt="Tests" src="https://github.com/Enthropic-Data-LLC/shoebox/actions/workflows/ci.yml/badge.svg"></a>
</p>

<p align="center"><strong><a href="https://shoebox.enthropicdata.com">Try it online: shoebox.enthropicdata.com</a></strong><br>
Free during the beta, with no account. It includes a made-up family to try.</p>

<p align="center"><a href="https://youtu.be/jCCWPOq0q4o">Watch the one-minute video</a> (made-up family, AI-generated photo, computer voice, real app)</p>

![Shoebox with a sample tree loaded](docs/screenshot.png)

Most families have a shoebox of prints with nothing written on the back. Shoebox finds the faces
in a scanned photo, estimates each person's age and sex, and ranks the people in your family tree
who could be them. It works out who was the right age in which year, who lived nearby, and who is
related to the people you've already recognised. Confirm one face and the others narrow down: the
photo gets a likely date, a place and an occasion, each with an honest measure of how sure it is.

Your photos, your tree and the faces it learns **stay on your computer**. The face reading runs in
the browser. The only thing that goes over the internet is an optional download from
FamilySearch, and, if you ask for them, pictures your tree file links to.

The online copy works the same way: your browser does the work, and the site never receives your photos or
tree. It handles single photos for now. For whole picture folders or FamilySearch, run your own copy as
described below.

## Features

- **Reads old photos.** Grainy, faded and small scans work. Faces are found automatically, and you
  can mark any the detector missed. Ages are given as ranges, not single numbers.
- **Matches with reasons.** Each candidate is listed with why they fit or don't: their age that
  year, their sex, where they lived, how they're related to the people already identified, and
  whether the face looks like ones you've confirmed before. "Someone not in this tree" is always an
  option, so a weak match looks weak.
- **Relative ages.** Faces in one photo share the same light, grain and camera, so the age gaps
  between them are more reliable than each age on its own. Shoebox uses those gaps to judge whole
  groups at once.
- **What the photo tells us.** As faces are confirmed, Shoebox fills in a likely date range, hard
  limits from births and deaths, the likely place, and possible occasions (a wedding, a funeral,
  a new baby). Each comes with a confidence level and a caption ready to copy.
- **Knows when families joined.** People connected only by a marriage aren't suggested for photos from
  before it, going by the recorded date or, failing that, the couple's first child or their ages. You can
  also include them always, or leave them out. Marking someone "not married yet" puts the photo before
  their wedding.
- **Occasions.** Tell it the photo is from a wedding and it looks for weddings in the family of the
  people you've identified, then favours the couple and their families.
- **Learns faces.** People you confirm are remembered (in your browser, and in your pictures folder if you open one), so they're spotted in
  your next photo. Each person keeps faces from different ages, so the years in between can link a child
  to the same person grown old. You can review and remove saved faces.
- **Tags kept beside your pictures.** Open a folder and names, face positions, dates and places are saved
  in small files next to the pictures. The pictures are never changed, and other photo programs can read
  the tags.
- **Gets better as you go.** Each person you confirm is looked for in every picture already read, and
  clicking a suggestion shows the pictures that person was already named in, beside the face you're
  deciding on.
- **Learns from your tree's pictures (optional).** *Known faces* can read the pictures attached to people
  in your tree, from the web or from a folder on your computer, and asks you to check each face first.
- **FamilySearch downloads (optional).** Log in and fetch a tree straight from
  [FamilySearch](https://www.familysearch.org/), or add relatives to the one you have. Confirming
  a face can "circle out" from that person to their brothers, sisters, cousins and in-laws, so the
  other faces have more people to match.
- **Standard input.** Any GEDCOM 5.5 / 5.5.1 file from Gramps, RootsMagic, Family Tree Maker,
  Ancestry, MyHeritage, FamilySearch and so on.

## Quick start

### In a container (recommended)

Needs [Podman](https://podman.io/) (Docker works the same way: use `docker` in place of `podman`).

```sh
git clone https://github.com/Enthropic-Data-LLC/shoebox.git
cd shoebox
./shoebox.sh build     # once, and again after updating
./shoebox.sh start     # then open http://localhost:8642/
```

`./shoebox.sh stop | restart | logs | status` manage it. Set `PORT=9000` to use another port. The
container listens on `127.0.0.1` only, because while you're logged in to FamilySearch it holds
your session.

### Without a container

Needs Node.js 20+ (only to fetch the face models) and Python 3.10+.

```sh
npm ci                              # face-model packages
python3 serve.py                    # http://localhost:8642/
```

For FamilySearch downloads too (on Debian and Ubuntu, `sudo apt install python3-venv` first):

```sh
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
.venv/bin/python serve.py
```

Without getmyancestors installed the app works normally and simply hides the FamilySearch button.

### Try it

Load [`test/fixtures/sample.ged`](test/fixtures/sample.ged), a small made-up family across four
generations, then add any photo of a few people.

## Using Shoebox

The page has a short guide built in ("How to use Shoebox"). In brief:

1. **Load your family tree**: a `.ged` file, or *Download from FamilySearch…*
2. **Add a photo**, or *Open a pictures folder…* to work through many: *Find the faces* reads them all,
   and your tags are saved beside them. Saving into a folder needs Chrome or Edge; other browsers
   download one catalog file for you to keep there. Use *＋ Mark a face* for faces it missed and *Look
   harder* for small ones.
3. **Say what you know**, even roughly: when (`1920s`, `about 1915`, `1945–1955`), where, and
   the occasion. If it's a wedding, a funeral or a new baby, also say whose: pick the bride's face, even if you
   don't know her name yet, or someone in the tree. A scan's file date is the scan date, so check the *When* box. *Married-in family* sets
   whether in-laws are suggested: always, once married, or not at all.
4. **Go through the faces.** Click a suggestion to see that person's other pictures, and drag those into
   age order. ✓ confirms a person, ✕ rules one out, *That's it* marks someone not in your tree. To name
   someone yourself, type a name or an ID number. You can also type an age for a face: `35`, `30–45`, `40s`, `late 30s`, `child`,
   `teen`, `elderly`, `60+`.
5. **Start with the face you're surest of.** One confirmed person pins down the date and puts their
   relatives first for the other faces.
6. **Read "What the photo tells us"** and copy the caption.
7. **Look in *Known faces*** for matches found in your other pictures, and say yes or no to each.

### Files kept with your pictures

| File | What's in it |
|---|---|
| `shoebox-catalog.json`, one per folder | Everything Shoebox needs to carry on: who is where, face fingerprints, age order, and what you changed when. Keep it private. |
| `NAME.jpg.xmp`, one per tagged picture | Names, FamilySearch IDs, face positions, date, place and caption, in the standard XMP form. People who may be living are left out unless you choose otherwise. |

Delete these files and the folder is as it was. Pictures are recognised by their contents, so renaming or
moving one inside the folder keeps its tags in the catalog; the `.xmp` file has to be moved with it.

**Back up the whole folder, not just the pictures.** Only `shoebox-catalog.json` can bring your work back:
Shoebox doesn't read tags from the `.xmp` files. A backup made by your family tree program may leave both
out. A Gramps `.gpkg`, for example, holds the tree and the pictures it uses, but not these files.

### How sure is it?

Shoebox gives chances, not answers. "Fairly sure" means the 90% range is within about 8 years;
"a rough guess" means it's wider than 20. Old photos are hard. Face models were trained mostly
on modern, sharp, colour photos, and age readings on faded prints can be off by a decade or more.
Typing an age you're confident of ("child", "about 60") usually beats the face reading. Treat every
suggestion as a lead to check against your records.

## FamilySearch

The download uses [getmyancestors](https://github.com/Linekio/getmyancestors) under the hood,
with settings suited to photo matching: no photos, sources or notes, and about 4 requests a second,
so FamilySearch rarely slows it down. Downloads show progress, can be cancelled, and change nothing
until they finish. A download can be added to the loaded tree; people are matched by FamilySearch ID.

- Your password goes only to the Shoebox server on your own computer, which passes it to
  FamilySearch. It's held in memory for that login and never written anywhere. Logging out,
  stopping the server, or two idle hours drop it.
- **Living people are private on FamilySearch.** You'll see only the living people you added
  yourself, so recent photos may have people Shoebox can't find. That's FamilySearch working as
  intended.
- Large downloads take time: six generations up from one person can be thousands of people and
  tens of minutes.
- Use it for your own family research, within FamilySearch's terms of use.

### getmyancestors on the command line

The container also carries command-line tools: getmyancestors, and Shoebox's own
`mergemyancestors`, which keeps every source with the right person and won't overwrite a file. They run in a throwaway
container that sees only the folder you're in, and write files as you. Use a folder just for your
trees: they won't run in your home folder, because the container could read everything there.

```sh
mkdir -p ~/family-trees && cd ~/family-trees
/path/to/shoebox/shoebox.sh getmyancestors -u USERNAME -i KWZX-123 -a 6 -d 2 -m --no-sources --no-notes -o tree.ged
/path/to/shoebox/shoebox.sh mergemyancestors -i tree1.ged tree2.ged -o combined.ged
```

Leave out `-p` and you'll be asked for the password, so it isn't saved in your shell history. To keep
the usual command names, put a two-line script named `getmyancestors` on your `PATH` that runs
`exec /path/to/shoebox/shoebox.sh getmyancestors "$@"`. If getmyancestors is stopped part-way it
still writes what it has: the people fetched last come out with no family links.

## Privacy

| What | Where it's kept |
|---|---|
| Photos | Never uploaded or changed. Shoebox keeps only a small copy, to show beside other faces (see the next row). |
| Your tags, face fingerprints and small copies of your pictures | Your browser's storage. If you open a folder: also `shoebox-catalog.json` and `.xmp` files in that folder. |
| Family tree | Your browser's storage (IndexedDB), if *Remember this tree* is on. |
| Confirmed faces (face fingerprints and a small thumbnail) | Your browser's storage, if *Remember my pictures' tags and learn faces I confirm* is on. You can review them under *Known faces*. |
| Faces read from your tree's pictures, waiting for your yes | Your browser's storage, only if you press the button in *Known faces*. The websites that hold the pictures see your internet address and which ones were asked for. |
| FamilySearch password | The local server's memory during a login. Never saved. |
| FamilySearch login token, last IDs used, people already searched around | Your browser's storage; the token goes when the tab closes. |

*Forget everything* in the footer clears all of it and logs out of FamilySearch; only your on/off
choices stay. The face models are served from your own copy, so the page makes no requests to other
sites unless you turn on *Show portraits linked in the tree*. Those sites can then see your internet
address and which pictures were asked for.

**Before sharing a folder of pictures, leave out `shoebox-catalog.json`.** It holds face fingerprints and
the names of everyone you tagged, living people included. *Forget everything* clears this browser, not the
files in your folders; delete those yourself.

## How it works

```
photo ──► faces.js ──► face boxes, age ranges, sex, fingerprints ──┐
                                                                   ├─► match.js ──► ranked people per face
tree.ged ──► gedcom.js ──► people, families, dated & placed events ┘        │      photo year estimate
                                                                            ▼
                                                            facts.js ──► date, limits, place, occasion
```

- **`js/faces.js`**: finds faces with [Human](https://github.com/vladmandic/human) and reads
  age and sex with [face-api](https://github.com/vladmandic/face-api), whose ages are finer than
  Human's. Each face is read at three framings, each also mirrored, and the readings averaged.
  Grainy photos get extra scans (lightly and strongly smoothed), and faces are smoothed before the
  age reading in proportion to the grain, because grain looks like wrinkles. Each face gets a
  quality score that sets how wide its age range is.
- **`js/gedcom.js`**: parses GEDCOM, including partial and approximate dates in many formats,
  places and coordinates. It estimates missing birth years from parents, spouses and children,
  and names relationships ("first cousin", "great-grandson").
- **`js/match.js`**: a Bayesian match over a grid of possible photo years. For each person and
  year it weighs: alive then; age inside the face's range (soft edges); sex; lived near the
  place; how close a relative they are to people already confirmed; and how much the face looks
  like faces confirmed before. A beam search then scores whole groups (face 1 = A, face 2 = B…) on
  one shared year and on how the age gaps fit. Occasions add weight to the years of family
  weddings, deaths or births.
- **`js/occasion.js`**: whose occasion it is. A marked face is matched to people whose own wedding or birth fits
  each year; a named person's own event dates the photo.
- **`js/catalog.js`**: the catalog of known faces: up to 24 fingerprints per person, chosen to keep a
  spread of ages, compared one by one. It also decides who is who in a linked picture, and leaves
  unclear ones out. Young children and poor readings count for less, because the model confuses them.
- **`js/album.js`, `js/folder.js`, `js/compare.js`**: a record for each picture, known by its contents so
  that renaming is safe; the look-back; the files kept in the folder; and the compare view. Looking back
  needs a stronger likeness than a tagged picture does, and holds off if a relative fits about as well.
  A catalog that can't be read, or an `.xmp` file from another program, is never overwritten.
- **`js/marriages.js`**: tells blood relatives from family by marriage, and dates the marriage that joined
  them. With several marriages in between, the latest counts. The chance is worked out for each possible
  year of the photo, so an uncertain date gives an in-between answer, not a yes or no.
- **`js/ageorder.js`**: puts a person's pictures in age order. Once you've ordered them, each age becomes
  the closest one to the face reading that fits the order, and dated pictures count most.
- **`js/learn.js`, `portraits.py`**: read the tree's pictures. Browsers can't read other sites'
  pictures, so the local server fetches them: public websites only, never your own network, and only
  real picture files.
- **`js/facts.js`**: turns the year estimate and confirmed people into "what the photo tells us"
  with confidence levels.
- **`js/familysearch.js`, `fsjobs.py`, `serve.py`**: the FamilySearch dialog, download jobs, and a
  small standard-library HTTP server. The API answers only the Shoebox page on `localhost`: it
  checks the Host and Origin headers and accepts JSON only, so other websites can't use it.

No build step: the page loads the ES modules directly.

## Development

```sh
npm test                        # parser, matcher, server and simulated FamilySearch tests
npm run lint                    # code checks
npx playwright install chromium # once, for the browser tests
npm run test:browser            # privacy and face tests in a real browser (a minute or more)
python3 serve.py 8644           # a second copy on another port, with its own browser storage
python3 tools/make_art.py img   # redraw the logo and the mock photos
```

Tests use only invented people, plus one public-domain NASA photo for the face test. Nothing in them
goes online. The FamilySearch tests are skipped if getmyancestors isn't installed. Please keep real family data out of the repository and
out of issues; see [CONTRIBUTING.md](CONTRIBUTING.md).

```
index.html, css/, js/   the app (browser)
serve.py, fsjobs.py, portraits.py   local server, FamilySearch downloads, linked pictures
models/                 the fingerprint model (fetched by tools/get-models.mjs)
img/                    logo and mock photos (drawn by tools/make_art.py)
test/                   tests and the sample tree
Containerfile           image: face models + app + server, nothing else
```

## Credits

- [Human](https://github.com/vladmandic/human) and [face-api](https://github.com/vladmandic/face-api)
  by Vladimir Mandic (MIT), for face detection, age and sex.
- [SFace](https://github.com/opencv/opencv_zoo) from the OpenCV Zoo (Apache-2.0), for face fingerprints.
- [getmyancestors](https://github.com/Linekio/getmyancestors) by Giulio Genovese and contributors
  (GPL-3.0), for FamilySearch downloads. Shoebox's tree merging is adapted from its
  `mergemyancestors`.

See [THIRD_PARTY.md](THIRD_PARTY.md). Shoebox isn't affiliated with or endorsed by FamilySearch.

## License

Shoebox is a product of Enthropic Data LLC. Copyright © 2026 Enthropic Data LLC.

Shoebox is free software: you can redistribute it and/or modify it under the terms of the
[GNU General Public License](LICENSE), version 3 or (at your option) any later version. It is
distributed in the hope that it will be useful, but **without any warranty**.
