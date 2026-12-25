# Licenses and third-party notices

| Part | License |
|---|---|
| Rembrandt, including `engine/` and `brand/` (everything not listed below) | GNU GPL v3 or later — `LICENSE` |
| `src/vendor/flashraw/`, FlashRaw crate (desktop) | FlashRaw 0.7.0, MIT OR Apache-2.0 (see below) |
| `src/vendor/mediapipe/` | MediaPipe Tasks Vision 1.0.1, Apache-2.0 |
| `models/*.tflite` | MediaPipe / Google models, Apache-2.0 (see `models/README.md`) |
| `models/sr-general-x4.bin` | Real-ESRGAN compact general models, BSD-3-Clause (`models/LICENSE-Real-ESRGAN`) |
| `src/vendor/needle/`, `models/needle3.cact` | Needle 3 (Cactus Compute), engine 3.1.0 and weights, Apache-2.0 (`models/LICENSE-Needle`) |
| `src/vendor/ort/` | ONNX Runtime Web 1.22.0 (WebAssembly build), MIT, © Microsoft Corporation (`src/vendor/ort/LICENSE`) |
| `models/inpaint-migan.onnx` | MI-GAN inpainting (Picsart AI Research), MIT (`models/LICENSE-MI-GAN`) |
| `src/vendor/nsfw/` | TensorFlow.js 4.22.0, Apache-2.0; NSFWJS 4.3.0 model, MIT (see `src/vendor/nsfw/README.md`) |
| `src/fonts/` | Geist, Geist Mono, Antonio and Instrument Serif, SIL Open Font License 1.1 (`src/fonts/OFL.txt`) |
| `src/negs-looks/`, `src/negs-looks-data.js` | Baked 66³ look tables from Negs / spektrafilm (AGPL-3.0-or-later), Blender AgX data (GPL-3.0-or-later) and the Referent viewing LUT (Cullen Kelly Color); see below |

## Additional permission: app stores (GPL-3.0 section 7)
As an additional permission under section 7 of the GNU GPL version 3, you may convey Rembrandt, or a
work based on it, through an application store (such as Apple's App Store or Google Play) whose terms
of service or distribution add restrictions that would otherwise conflict with the GPL, provided that
the complete corresponding source code stays available under the GPL as the licence requires.
Contributions are accepted under the same terms, including this permission.

## FlashRaw 0.7.0 (MIT OR Apache-2.0)
© FlashRaw contributors (https://github.com/ybouane/flashraw). `src/vendor/flashraw/` holds the
`flashraw` npm package's browser WebAssembly build (unmodified `dist` files, licences beside
them). The desktop app compiles the same Rust crate from tag `v0.7.0`. Licensed under either the
MIT License or the Apache License 2.0 (`src/vendor/flashraw/LICENSE-MIT` and
`src/vendor/flashraw/LICENSE-APACHE`).

## MediaPipe Tasks Vision 1.0.1 and models (Apache-2.0)
© Google LLC. `src/vendor/mediapipe/` holds the unmodified `@mediapipe/tasks-vision` runtime
(source map reference removed); `models/` holds the unmodified model files listed in
`models/README.md`. Licensed under the Apache License 2.0 (`src/vendor/mediapipe/LICENSE`).

## TensorFlow.js 4.22.0 (Apache-2.0) and the NSFWJS model (MIT)
`src/vendor/nsfw/tf.min.js` is the unmodified TensorFlow.js browser bundle (source map reference removed), © Google LLC, licensed
under the Apache License 2.0 (`src/vendor/nsfw/LICENSE-tfjs`). `model.json` and
`group1-shard1of1.bin` are the MobileNetV2 model from NSFWJS 4.3.0, © 2019 Infinite Red, Inc.,
licensed under the MIT License (`src/vendor/nsfw/LICENSE-nsfwjs`), converted from the package's
JavaScript copies without changing the weights.

## Needle 3 (Apache-2.0)
The words box's language model: the Needle 3 WebAssembly engine (`src/vendor/needle/`) and weights
(`models/needle3.cact`), unmodified, from https://huggingface.co/Cactus-Compute/needle3. Copyright (c)
2026 Cactus Compute, Inc., licensed under the Apache License 2.0 (`models/LICENSE-Needle`).

## Negs / spektrafilm looks (`src/negs-looks/`, `scripts/bake-negs-looks.mjs`)
`src/negs-looks/` holds 66³ look tables baked by `scripts/bake-negs-looks.mjs`; `src/negs-looks-data.js` lists them:

- **AgX · Blender Base and AgX · Referent Hue**: a JavaScript port of the output look in
  [Negs](https://github.com/noahhaasis/negs) (DarkNegs) `crates/spektrafilm-core/src/agx_blender.rs`
  and `referent.rs`, using Blender v4.5.0's AgX colour-management data (GPL-3.0-or-later) and
  Cullen Kelly Color's free Referent viewing LUT (`Referent_LogC3_to_Rec709.cube`, 33³, unchanged;
  <https://cullenkellycolor.com/toolkit/referent>; attribution given, no endorsement claimed).
- **Portra 400, Pro 400H, Ektar 100, CineStill 800T, Velvia 50, HP5 Plus, Acros 100**: colour and
  tone tables baked by the Negs / spektrafilm film engine (`spektrafilm export-lut`) from the
  film and paper profiles in its `data/` folder. Grain, halation and other spatial effects are not
  in a per-pixel table. Each film look also has a **Referent + film** table: Referent AgX output
  first, then the film look on top.

Negs is licensed under AGPL-3.0-or-later. The baked tables are data produced with that engine
and shipped with attribution; check the combined-work terms before redistributing Rembrandt.

## Published methods used by the Rembrandt Engine
The engine is an independent implementation of published methods: sRGB (IEC 61966-2-1), ITU-R
BT.2020, CIE CAT16 (Li et al. 2017), Krystek's Planckian locus approximation (1985), Oklab
(B. Ottosson 2020, public domain), the dark channel prior (He, Sun & Tang 2009), the guided filter
(He, Sun & Tang 2010; He & Sun 2015) and Fritsch–Carlson monotone cubic interpolation (1980).

## Lensfun lens database (CC BY-SA 3.0)
`src/vendor/lensfun/lensfun.json` is converted from the Lensfun database (`data/db/*.xml`),
https://lensfun.github.io, © the Lensfun contributors, licensed under the Creative Commons
Attribution-ShareAlike 3.0 licence (https://creativecommons.org/licenses/by-sa/3.0/). The conversion
keeps the lens names, sensor sizes and the distortion, chromatic aberration and vignetting
calibrations, unchanged in value. The converted file is shared under the same licence. Only the
data is used; `src/lensfun.js` is our own code.

## RAWmakase (MIT)
Lens corrections (the built-in Fujifilm and Sony tables in `src/lens.js`, the radial model in
`engine/src/pipeline.js`) and spot removal (the Heal membrane, Clone and automatic source search in
`src/retouch.js`) are ported from RAWmakase, https://github.com/pch/rawmakase. The Rembrandt Color
profile's look (`engine/src/color.js`, `profileColor` in `engine/src/shaders.js`) follows RAWmakase Color.

> MIT License
>
> Copyright (c) 2026 RAWmakase contributors
>
> Permission is hereby granted, free of charge, to any person obtaining a copy of this software and
> associated documentation files (the "Software"), to deal in the Software without restriction,
> including without limitation the rights to use, copy, modify, merge, publish, distribute,
> sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is
> furnished to do so, subject to the following conditions:
>
> The above copyright notice and this permission notice shall be included in all copies or
> substantial portions of the Software.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT
> NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
> NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES
> OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN
> CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
