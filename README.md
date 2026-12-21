# Stave: sheet music reader for iPad

An offline sheet music reader you install on your iPad from Safari. It is modeled on the workflow of dedicated score readers like forScore, but written from scratch. Everything stays on your device.

- **Library:** import PDFs, then browse and search by composer, genre, tag, label and key. Rate scores and mark their difficulty.
- **Reader:** full-screen pages, tap or swipe to turn, two pages side by side, half-page turns, crop, night mode, performance mode, Bluetooth pedals.
- **Annotate:** pressure-sensitive Apple Pencil, highlighter, shapes, text, about 50 musical stamps, presets, layers, undo.
- **Links and buttons:** jump to repeats with one tap and return; place action buttons on the page.
- **Bookmarks and setlists:** page turns flow from one piece straight into the next.
- **Tools:** metronome, tuner, pitch pipe, piano, linked audio tracks (speed change, A–B loop), recorder.
- **Play the score:** attach the score's MusicXML (.musicxml, .mxl) or MIDI file and Stave plays it with a recorded concert grand, following repeats, dynamics, pedal and articulations, and turns the PDF's pages with the music. Tempo from 25% to 150%.
- **Darkroom:** turn photos of paper music into clean PDFs.
- **Rearrange, export and backup:** reorder and extract pages, export PDFs with your annotations, back up the whole library to one .zip.

**Documents:**
- [docs/FEATURES.md](docs/FEATURES.md): the forScore feature research and what Stave covers.
- [docs/DEPLOY.md](docs/DEPLOY.md): how to put it on your iPad.

## Run locally
```bash
cd web && python3 -m http.server 8000   # then open http://localhost:8000
```
There is no build step: plain ES modules. Third-party libraries are bundled in `web/vendor/`: pdf.js (Apache-2.0) and pdf-lib (MIT).

Piano sounds: [Salamander Grand Piano V3](https://archive.org/details/SalamanderGrandPianoV3) by Alexander Holm (CC BY 3.0), processed into `web/audio/piano/` by `tools/build-piano-samples.py` (see `web/audio/piano/README.md`).

## Tests
```bash
node tests/playback/run.mjs   # score parser (MusicXML/MIDI): exact timings, repeats, real-world files
node tests/engine/run.mjs     # piano engine: timing, pitch, dynamics, clicks, pedal, limiter
```
