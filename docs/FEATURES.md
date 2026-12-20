# forScore: feature research, and what Stave includes

forScore (spelled "forScore", short for "for score") is a PDF sheet music reader for iPad, iPhone and Mac. Its design idea: the music fills the screen, the tools are a tap away, and then they fade out of the way.

**How this was researched.** The forScore website and third‑party review sites were not reachable from the build environment, which only allows a fixed list of sites. The list below comes from web search results that quote forScore's official user guides (versions 5 to 15.2), its knowledge base, its App Store listing and published reviews. Treat version-specific details as approximate.

Legend for the "Stave" column: ✅ built · 🟡 partly built · ❌ not built (the reason is given)

## 1. Library and organization

| forScore feature | What it does | Stave |
|---|---|---|
| PDF library | Import PDFs from Files, Mail and Safari and keep them in one library | ✅ Import from Files, or drag and drop |
| Metadata panel | Title, multiple composers, genres, tags, labels, key, rating, difficulty, time/duration, tempo, reference | ✅ All of these, plus notes |
| Suggestions while typing | Values already in your library are suggested as you type | ✅ |
| Rename fields across the library | Rename a composer, genre, tag or label everywhere at once | ✅ Rename from the browse lists |
| Browse menus | Browse by Composers, Genres, Tags and Labels | ✅ Also browse by Keys and Bookmarks |
| Sorting | Sort by title, date added, rating, difficulty, key or time. Composers sort by last name | ✅ Plus "Recently opened" |
| Search | Search the whole library | ✅ Accent-insensitive, matches every word |
| Multiple libraries | Fully separate collections, for example one per band | ❌ Not built. Labels or tags do the same job |
| Recently viewed | Quick access to recent scores | ✅ Sort by "Recently opened". The last score reopens on launch |
| Content stores | Buy music in the app from partners (Musicnotes, Virtual Sheet Music, Presto Music) | ❌ Needs commercial partner accounts. Import the PDFs you bought instead |

## 2. Viewing and page turning

| forScore feature | Stave |
|---|---|
| Full-screen pages with controls that hide | ✅ Tap the middle to show or hide the controls. They also hide when you turn a page |
| Tap zones and swipes to turn pages | ✅ Tap zone width is adjustable |
| Two pages side by side in landscape | ✅ Never, in landscape, or always |
| Half-page turns (see the top of the next page early) | ✅ The split point is adjustable |
| Performance mode (gestures locked, bigger forward zone) | ✅ Press and hold to exit |
| Bluetooth page-turner pedals and keyboards | ✅ Arrow keys, Page Up/Down and Space |
| Page thumbnails / seek bar | ✅ Thumbnail strip. Thumbnails load as you scroll and are cached |
| Crop margins | ✅ One page or all pages, with auto-detect |
| Night / sepia page colors | ✅ Paper, Warm, Night |
| Face gestures (Pro) | ❌ A web app can't reliably use the camera in the background. Use a pedal or the tap zones |
| Auto-turn with the metronome | 🟡 Timer-based auto-turn, with a suggested speed from the score's duration |

## 3. Annotation

| forScore feature | Stave |
|---|---|
| Pen, highlighter, eraser | ✅ The pen responds to Apple Pencil pressure. Nearly straight highlighter strokes snap level |
| Shapes (line, box, circle) and text | ✅ |
| Stamps (musical symbols) | ✅ About 50: dynamics, hairpins, articulations, fermata, bowings, fingerings, accidentals, segno/coda, repeats, tempo words, glasses |
| Drawing presets (add, edit, duplicate, delete) | ✅ |
| Annotation layers (show or hide) | ✅ Add, rename, hide, delete |
| Draw with Apple Pencil without entering annotation mode | ✅ "Draw with Pencil anytime" |
| Palm rejection (only Pencil draws) | ✅ |
| Undo / redo | ✅ Also ⌘Z / ⇧⌘Z |
| Lasso select and move | ❌ Not built. Use the eraser and undo |
| Page copy and paste (Pro) | ❌ Not built |

## 4. Links, buttons and bookmarks

| forScore feature | Stave |
|---|---|
| Links: jump from a repeat sign to the right page, with a return button | ✅ |
| Buttons: tappable spots that trigger an action | ✅ Go to page, metronome on/off, play audio, next setlist item, return from a jump |
| Bookmarks: named page ranges (movements, songs) that behave like separate scores | ✅ Can be added to setlists on their own |

## 5. Setlists

| forScore feature | Stave |
|---|---|
| Ordered setlists of scores and bookmarks | ✅ Drag to reorder |
| Placeholders for pieces not yet chosen | ✅ |
| Turning past the last page goes straight into the next piece | ✅ Works backward too |
| Setlist total duration | ✅ |
| Metronome picks up each piece's tempo | ✅ Saved tempo and time signature load when a score opens |

## 6. Music tools

| forScore feature | Stave |
|---|---|
| Metronome: audible and/or visual, accents, subdivisions, tap tempo | ✅ Scheduled on the audio clock so the beat stays steady. Three sounds. Screen flash |
| Tuner | ✅ Chromatic tuner from the microphone, adjustable A4 |
| Pitch pipe | ✅ 12 notes, octave selector, sustains until you tap again |
| Piano keyboard | ✅ Two octaves, several keys at once, octave shift |
| Audio tracks linked to scores | ✅ Play/pause, seek, speed change without pitch change, A–B loop |
| Recorder (recordings attach to the score) | ✅ |

## 7. Editing and creating scores

| forScore feature | Stave |
|---|---|
| Rearrange: reorder, duplicate, delete, split pages | ✅ Your original PDF is never changed. "Extract to new score" splits off pages |
| Merge scores | ❌ Not built |
| Darkroom: make PDFs from photos or the camera | ✅ Rotate, crop, Gray / Enhance / B&W filters, page order, then saved as a real PDF |
| Versions (snapshots of annotations) | ❌ Not built. A full backup does the same job |

## 8. Sync, backup and sharing

| forScore feature | Stave |
|---|---|
| Share or export PDFs with annotations | ✅ Annotations are flattened into the PDF, then shared with the iPad Share sheet |
| Backups and restore | ✅ One .zip with every score, annotation, setlist, bookmark, audio file and setting. Restore can merge or replace |
| iCloud sync between devices | ❌ Needs a server or account. Save the backup to iCloud Drive and restore it on another device |
| Cue: one device leads up to 15 others | ❌ Needs a network relay between devices |
| forScore Pro extras (profiles, ~400 extra stamps, Pencil hover/squeeze) | ❌ / 🟡 Stamps are built, the rest is not |

## Sources

- [forScore on the App Store](https://apps.apple.com/app/id363738376)
- [forScore 15.2 user guide (PDF)](https://forscore.co/forScore15-2.pdf) and the guides for earlier versions ([15.0](https://forscore.co/forScore15-0.pdf), [14.3](https://forscore.co/forScore14-3.pdf), [12.0](https://forscore.co/forScore12-0.pdf), [10.3](https://forscore.co/forScore10-3.pdf), [8.4](https://forscore.co/forScore8.pdf), [5](https://forscore.co/forScore5.pdf))
- [forScore 15 release notes](https://forscore.co/fifteen), [15.1](https://forscore.co/?p=2187), [15.2](https://forscore.co/?p=2208)
- [Editing information with the metadata panel](https://forscore.co/kb/editing-file-information-with-the-metadata-panel/)
- [Organization basics](https://forscore.co/kb/library-organization/)
- [Using Apple Pencil](https://forscore.co/?p=772)
- [forScore Pro documentation](https://forscore.co/documentation/forscore-pro)
- [forScore Cue](https://forscore.co/cue/) and its [App Store listing](https://apps.apple.com/us/app/forscore-cue/id824880320)
- Reviews: [sheetmusicapps.com](https://www.sheetmusicapps.com/reviews/forscore/), [Scoring Notes](https://www.scoringnotes.com/reviews/the-best-ipad-score-reader-for-most-people/), [Scoring Notes, forScore 11](https://www.scoringnotes.com/reviews/forscore-11/), [Trombone Geek](https://trombonegeek.com/forscore-review/), [Life from the Viola Section](https://lifefromtheviolasection.com/is-forscore-pro-worth-it/), [Hannah B Flute](https://hannahbflute.com/2020/01/06/forscore-beginner-guide/)

Stave is an independent app written from scratch. It does not use forScore's name, artwork or code.
