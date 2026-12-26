# Contributing to Shoebox

Thanks for helping. Bug reports, ideas and pull requests are all welcome.

## Keep family data private

Family photos and trees are personal, and often about living people who never agreed to be
online. **Please don't attach real photos, GEDCOM files, names or FamilySearch IDs** to issues,
pull requests or tests.

- To show a matching problem, describe it ("a 1950s wedding photo, 6 faces, the bride is matched
  to her grandmother"), or rebuild it with the made-up people in `test/fixtures/sample.ged`.
- Screenshots: use the sample tree, or blur faces and names.
- `.gitignore` keeps `*.ged` (except the fixtures) and photos out of commits. Don't force-add them.

## Setting up

```sh
npm ci                              # face-model packages
python3 -m venv .venv               # optional, for FamilySearch downloads and their tests
. .venv/bin/activate
pip install -r requirements.txt
python3 serve.py 8644               # http://localhost:8644/
npm test                            # must pass before a pull request
npm run lint                        # so must this
pipx run ruff check                 # and this, for Python
npx playwright install chromium     # once, for the browser tests
npm run test:browser                # if you changed the page; also runs on every pull request
```

There's no build step: edit `js/`, `css/` or `index.html` and reload. Each port is a separate
site to the browser, so a second copy on another port won't see the trees or faces saved in your
main one.

## Guidelines

- **`main` takes only changes whose tests passed.** Push a branch and open a pull request; a direct push is refused.
- **Small, focused pull requests**, each with a clear description of what changes for the user.
- **Tests for behaviour changes**: parser and matcher tests go in `test/*.test.mjs` (Node's built-in
  test runner), server tests in `test/test_serve.py` and FamilySearch tests in `test/test_fsjobs.py`
  (unittest, with FamilySearch simulated), and page tests in `test/browser/`. New fixture people must be invented.
- **No new network calls from the page.** Everything the page loads comes from the local server.
  FamilySearch is the only outside service, and the user must start it.
- **No new runtime dependencies** without discussion. The server uses only the Python standard
  library, plus getmyancestors for downloads.
- **Plain language in the interface.** Write for a family historian, not a programmer: "a rough
  guess", not "low posterior confidence".
- New source files start with the SPDX header:
  `// SPDX-License-Identifier: GPL-3.0-or-later`.

By contributing you agree that your contribution is licensed under GPL-3.0-or-later.

## Reporting security problems

See [SECURITY.md](SECURITY.md). Please don't open a public issue for those.
