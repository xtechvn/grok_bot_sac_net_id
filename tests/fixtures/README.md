# Test fixtures

| File | Source / licence |
|---|---|
| `portrait-woman.jpg` (also `public/sample-portrait.jpg`) | Synthetic photorealistic portrait generated for this project (not a real person, no likeness rights). Free to use. |
| `portrait-man.jpg` | Synthetic photorealistic portrait generated for this project (busy home-office background). Free to use. |
| `portrait-nasa-public-domain.jpg` | NASA official astronaut portrait (Jonny Kim, 2017) — work of the U.S. federal government, **public domain** (Wikimedia Commons: `Jonny_Kim_official_portrait.jpg`). Real human photo with a busy flag background. |

All three must pass the real YuNet face detector and MODNet segmentation (see `tests/vision.test.ts`).
