# Third-party software

Shoebox's own code is GPL-3.0-or-later (see [LICENSE](LICENSE)). It uses:

| Package | Version | License | Used for | How it's included |
|---|---|---|---|---|
| [@vladmandic/human](https://github.com/vladmandic/human) | 3.3.6 | MIT, © Vladimir Mandic | face detection and landmarks | `npm ci`; copied into the container image with its models |
| [@vladmandic/face-api](https://github.com/vladmandic/face-api) | 1.7.15 | MIT, © Vladimir Mandic | age and sex readings | `npm ci`; copied into the container image with its age/gender model |
| [SFace](https://github.com/opencv/opencv_zoo/tree/main/models/face_recognition_sface) (OpenCV Zoo) | 2021dec | Apache-2.0, contributed by Yaoyao Zhong | face fingerprints | fetched by `tools/get-models.mjs` at a fixed commit and checked; copied into the container image, unmodified |
| [ONNX Runtime Web](https://github.com/microsoft/onnxruntime) | 1.31.1 | MIT, © Microsoft | runs SFace in the browser | `npm ci`; copied into the container image |
| [getmyancestors](https://github.com/Linekio/getmyancestors) | 1.2.0 | GPL-3.0-or-later, © 2014-2021 Giulio Genovese and contributors | FamilySearch downloads | `pip install`; imported by `fsjobs.py`. `fsjobs.merge()` is adapted from its `mergemyancestors`. |
| [Playwright](https://github.com/microsoft/playwright) | 1.65.2 | Apache-2.0, © Microsoft | browser tests | development only; not in the container image |

`test/fixtures/apollo11.jpg` is cropped from NASA's 1969 Apollo 11 crew portrait (S69-31739), which is in
the public domain. NASA doesn't endorse Shoebox.

The neural-network models shipped inside the Human and face-api packages come from various
upstream projects, each under its own license; see those packages' documentation. They are not
modified here.

FamilySearch is a trademark of Intellectual Reserve, Inc. Shoebox is not affiliated with or
endorsed by FamilySearch.
