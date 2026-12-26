# Security policy

Shoebox is meant to run on your own computer, reachable only from it. The local server can hold
a logged-in FamilySearch session, so anything that lets another website or another machine use
that server is a security problem.

## Reporting

Please report problems privately through GitHub's
[private vulnerability reporting](https://github.com/Enthropic-Data-LLC/shoebox/security/advisories/new),
not as a public issue. We aim to reply within a week.

Things we especially want to hear about:

- another website reaching the local API (bypassing the Host, Origin or JSON checks in `serve.py`);
- a FamilySearch password or session token being written to disk, logged, or sent anywhere but
  FamilySearch;
- a tree file making the local server reach this computer, the home network or anything but a public
  website's pictures (`portraits.py`);
- a crafted GEDCOM file, photo or `shoebox-catalog.json` running script in the page;
- Shoebox changing a picture, or a file in a pictures folder that it didn't make;
- the page sending photos, trees or face data anywhere.

## Supported versions

Only the latest release on `main` gets fixes.

## Running it safely

- Keep the published port on `127.0.0.1` (as `shoebox.sh` does). Don't expose Shoebox on a network.
  `SHOEBOX_HOSTS` exists for unusual local setups, not for sharing it.
- Log out of FamilySearch when you've finished downloading.
