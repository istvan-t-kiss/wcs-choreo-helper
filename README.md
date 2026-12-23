# 💃 Choreo Helper

A static web app for **dance choreography ideation and progress tracking**. It runs straight
from disk: open `index.html` in a browser, with no install, build step or web server.

- **Lyrics on musical counts.** Paste or open lyrics. They are laid out line by line over count boxes
  (default 4/4, 8 counts per line, 4 lines per verse). You can change the meter, counts per line,
  lines per verse, how many verses are shown, and the count labels.
- **Sections.** Intro, outro, bridge, chorus/refrain, break and so on. Each section can have its own
  meter, counts, lines, tempo and repeats.
- **Song player.** Plays YouTube, Vimeo, Spotify, a direct audio/video link, or a **local file**.
  With the tempo set, the current count lights up smoothly as the song plays, and the lyrics
  follow along. Click any count to jump there. **Automatic beat detection** handles songs whose
  tempo changes, and you can refine it by ear (anchors, tap along). There is also a metronome
  click and a speed control.
- **Ideas pane.** Ideas can be text notes, pictures (upload, paste or drop), or video clips
  (YouTube, Vimeo, direct link or local file) **cropped to a start and end time**, with optional
  looping. Ideas can be **nested** (drag ⠿ onto another idea, or use "Nested under"). Each idea has
  a status (💡 idea / 🧪 trying / ✅ keep / 🗑 dropped) so you can track progress.
- **Linking ideas.** Select any words in the lyrics, then choose *New idea* or *Link existing*.
  You can also shift‑click two counts to link a time range, or type song timestamps in the idea
  editor. Linked words are underlined like hyperlinks; clicking one shows its ideas on the right,
  and snippets play from there.
- **Projects** are plain folders with YAML and text files, and each one has its **own git
  repository**: save version, restore, fork a variant, merge variants, and a history graph.
- **Storage on your computer.** When you create, open or *save as* a project, you choose its
  folder with the browser's folder picker. That always happens on the computer running the
  browser, even when the app is served from a web server.
- **Cloud.** You can keep project folders in a Dropbox/Drive sync folder, or upload and download
  project bundles directly to Dropbox or Google Drive.

## Getting started

1. Open `index.html` by double‑clicking it, or drag it into a browser window.
2. Click **＋ New project…** (or **✨ Example project**), then choose the **folder on your
   computer** where the project should be stored. The project and all its media live in that
   folder. If you pick an empty folder, it's used as is. If the folder isn't empty, a new
   sub‑folder named after the project is created inside it.
3. Next time, use **📂 Open project folder…** or the **Recent project folders** list. If you pick a
   folder that contains several projects, the app lets you choose one. **🗜 Open .zip file…**
   unpacks a project bundle into a folder you choose.
4. Load the song (a link or **📂 Local file…**) and set the tempo:
   - **🎯 Detect** finds the beats automatically (local files and direct audio links), including
     songs whose tempo changes.
   - Or type the **BPM** or tap it (*Tap tempo*, key `t`). Then set **Count 1 at**: play the song
     and press *⏱ = now* on the first count of the first line.
   - Refine while listening: press **A** (⚓) when you hear a count. Use **⇠ ⇢** if count 1 is on
     the wrong beat, and − / + to nudge all counts. See *Tempo and timing* below.

Keyboard shortcuts: `Space` play/pause · `t` tap tempo · `a` anchor the count you hear now ·
`Ctrl/Cmd+S` save a version.

### Tempo and timing

- **Steady or variable tempo.** A steady song needs only **BPM** and **Count 1 at**. Songs that
  speed up or slow down get a **tempo map**: anchors "count *n* is at time *t*" in `project.yaml`
  (`song.tempoMap`, one `{beat, time}` per line). Between anchors the counts are spread evenly.
  The top bar shows *〰 tempo map* and the tempo at the current position (♩).
- **🎯 Detect** analyses the song's audio in the browser, so nothing is uploaded. It measures
  where the sound gets louder, estimates the tempo (with the project's meter in mind, so
  syncopated songs aren't read at the wrong tempo), follows tempo changes, and stores a steady BPM
  or a compact tempo map. It needs the audio itself: a local audio or video file, or a direct
  audio link. YouTube, Spotify and Vimeo don't give web pages access to their audio, so use tap
  along or anchors there.
- **Refine by ear**, all while the song plays:
  - **A** or **⚓**: the nearest count is *now*. The first anchor after count 1 corrects the BPM;
    more anchors follow tempo changes.
  - **Ctrl/⌘+click a count** that is playing: that count is now.
  - **⇠ / ⇢**: all counts one beat earlier or later, when count 1 landed on the wrong beat.
  - **− / +**: all counts 0.02 s earlier or later.
  - **♩ Tempo… → ⏺ Tap along**: tap `t` on every beat for a while; the taps become anchors for
    that part of the song.
- **Fine-tune per line.** In **♩ Tempo… → Fine-tune per line**, every line shows when it starts
  and its tempo. With a tempo map, each lyrics line also has a **♩ tempo badge**; click it to jump
  to that line in the dialog.
  - **− / +** makes the line slower or faster by the chosen step (0.1, 0.25, 0.5, 1 or 2 BPM). You
    can also type an exact tempo.
  - **◂ ▸** moves where the line starts by 0.02 s, and the line before it adapts.
  - **Later lines stay in place** (the default): the music after the line keeps its timing, and
    the next line becomes a little faster or slower to make up for it. Use this when the detection
    was only off locally.
  - **Later lines move along**: everything after the line shifts in time and keeps its own tempo.
    Use this when a whole passage was a bit too fast or too slow.
  - Tempo changes inside a line are scaled with it. Tuning a line of a steady-tempo song turns the
    song into a tempo map that changes only that line.
  - The collapsible **Anchors** list shows the points the map is made of, with their local tempo;
    you can edit their times or remove them.
- **Smooth timing.** The count highlight follows a playback clock that is updated on every screen
  frame and follows the player closely. The **Click** metronome is scheduled ahead on the audio
  clock, so it's sample‑accurate. Players report their position only a few times per second, so
  following those reports directly made the highlight jump unevenly.
- Section `bpm=` overrides in the lyrics apply to steady tempo. With a tempo map, the map
  defines all timing.

### Structure & mapping (🔗 tab): automatic or manual structure

There are two ways to build the musical structure: the sections, their lines of counts, verses,
meters and tempo. You choose one in the **🔗 Structure & mapping** tab.

- **Automatic** (the default, as before): every lyrics line becomes a line of counts, blank
  lines start verses, and `[Section | options]` headers set the timing.
- **Manual:** you build the structure yourself and then map the lyrics onto it.
  - **Building the structure** works the same as before (sections, meter, counts per line,
    lines per verse, tempo, repeats), but each section's number of lines is set explicitly with
    `lines=`. In manual mode every section header has **− line / ＋ line** buttons.
  - **Mapping** happens in a split view: the lyrics on the left, the counts on the right. The
    counts view is the same one as in the choreography tab, so all the word tools work there
    too.
    - Drag a **lyrics line** onto a count, and its first word lands on that count (the right
      half of a count means "&").
    - Drag a **single word** onto any count, in any line or section.
    - Or press **⇥** (double‑click for a single word) and then click a count.
    - **↩** or dropping a line on the *Unmapped lyrics* list unmaps it.
    - **＋ Add lyrics…** adds pasted lines as unmapped lyrics; **⇣ Auto‑map unmapped** places
      them, in order, on the next free lines.
    - Lines can go on any line of counts, several lyrics lines can share one, and lines of
      counts may stay empty, for instance for an instrumental passage.
  - **Opening a lyrics file** in manual mode adds its lines as unmapped lyrics; the structure is
    kept.
- **Switching** from automatic to manual is lossless: every section gets `lines=` for its
  current number of lines, and every lyrics line stays exactly where it was. Switching back
  fills the lines of each section in order again. Both switches save a version first.

In `lyrics.txt`, a mapped line starts with `{L3}`, meaning row 3 of its section. Lyrics that
aren't placed yet are listed under `[Unmapped lyrics]`, which never takes part in the
timeline:

```text
[Chorus | lines=4]
{L1} Send me your midnight signals
{L3} {5}Every pulse a little louder        ← line 3, starting on count 5; line 2 stays empty

[Unmapped lyrics]
A line that is not placed yet
```

### Metronome (♩ Metronome tab)

The metronome has its own tab, so the choreography view stays uncluttered. Tabs below the player
bar switch between **💃 Choreography** (lyrics and ideas) and **♩ Metronome**.

- **Time signature:** 2/4, 3/4, **4/4** (the default), 5/4, 6/8, 7/8, 9/8, 12/8, 2/2, 3/8, or
  any other you type in.
- **Subdivisions per beat:** each beat has its own note value for its clicks:
  - ♩ quarter: one click per beat in 4/4;
  - ♪ eighth: two clicks;
  - ♬ sixteenth: four clicks;
  - ½ half: one click that also holds the next beat, which is shown greyed out.
  In x/8 time signatures the values are relative to the eighth‑note beat.
- **A sound for every click:** accent beep, beep, low beep, kick drum, snare, hi‑hat, open
  hi‑hat, rim click, clap, cowbell, or silence. All sounds are synthesized, so they work offline.
  Changing a sound plays it once.
- **Presets:** classic beeps, beeps with eighth hi‑hats, a drum pattern (kick on 1 and 3, snare on
  2 and 4, eighth hats), West Coast Swing (snare on 2 and 4, rim on 1 and 3), and sixteenth hats.
- **With the song:** switch on **Click** in the player bar, or *Click along with the song* in the
  tab. The pattern then follows the song's tempo or tempo map, and beat 1 of the bar is count 1
  of every lyrics line.
- **On its own:** **▶ Start** plays at the tab's own tempo (**= song** copies the song's BPM).
  The playing beat and click light up.
- Settings are stored with the project in `project.yaml` under `metronome:`, with one
  `{sub, sounds}` entry per beat.

### Where projects are stored

- Every project is **its own folder on the computer that runs the browser**. You choose it with
  the browser's folder picker when you create, open or **📁 Save as…** a project. Changes are
  saved there automatically, about a second after each edit.
- This uses the browser's File System Access API, so it works the same whether you open
  `index.html` from disk or the app is **hosted on a web server**: files are only ever written
  to the user's own machine and nothing is uploaded. Hosting needs `https://` (or `localhost`),
  because browsers allow folder access only on secure pages.
- **📁 Save as…** (top bar) copies the whole project to another folder, including its files,
  media and version history, and continues working there. Use it to make a copy or to move a
  project to a USB stick or a synced cloud folder.
- The top bar shows where the open project lives (📁 *folder name*); click it to open the
  project browser. **Recent project folders** remembers folders you opened. After the browser
  restarts, it may ask you once more to allow access when you click *Open*.
- **⬇ Save .zip** saves a project bundle, for backups or for sharing. The suggested file name
  ends with today's date from your computer, for example `my-choreo.choreo.20261222.zip`. You can
  edit the name or delete the date part in the save dialog. Where the browser supports it, its own
  "Save as" dialog opens so you can choose the location; otherwise the file goes to your downloads.
- **Browsers without folder access** (Firefox, Safari, or the app served over plain `http://`)
  keep projects inside the browser's storage. Use **⬇ Save .zip** to store them as files and
  **🗜 Open .zip file…** to load them again. When folder access is available, projects stored in
  the browser can be moved with **📁 Save to folder…**.

## Lyrics format (`lyrics.txt`)

```text
[Intro | lines=2]                 ← instrumental intro, 2 lines of 8 counts

[Verse 1]
{1}City lights are {5}humming      ← {n} pins a word to count n (Alt+drag does this for you)
Underneath my window pane
                                   ← a blank line starts a new verse
[Bridge | meter=3/4 beats=6 verse=2 bpm=90]
…
[Chorus | repeat=2]
…
[Outro | lines=4]
```

### Word timing markers

| marker          | meaning                                                                           |
|-----------------|-----------------------------------------------------------------------------------|
| `{3}word`       | word starts on count 3 of its line; `{3.5}` = "3&", `{3.25}` / `{3.75}` = "e" / "a" |
| `{+1:3}word`    | word starts on count 3 of the **next** row (`-1` = previous, `+2` …). Rows are counted across verses and sections, so a word can be placed anywhere: pickups into the previous line, words spilling over a section border |
| `{3~4}word`     | starts on count 3 and is **held for 4 counts** (melisma)                          |
| `{~2}word`      | held for 2 counts, start flows automatically                                      |
| `{3!}word`      | **locked** on count 3. Any marker with a count can end in `!`, e.g. `{+1:5~2!}`. Locked words keep their beat when other words move, ignore line shifts, and stop a ripple |
| `{@+2}`         | at the start of a line: shifts the whole line by 2 counts (negative and fractional values allowed). Ripple moves write this for you |

Words without a marker flow evenly between the pinned ones; held words push the following
words back.

You rarely need to type markers. **Select any words in the lyrics, even across lines and
sections,** and the popup offers these actions:

- **⇥ Move to count**: click the count where the phrase should start. The words keep their
  spacing. Clicking the right half of a count box means "&".
- **↔ Stretch to count**: click the count where the phrase should end. The words are spread
  over that span and held, which marks them as a melisma.
- **⇲ Squeeze to count**: click the count where the phrase should end. The phrase is scaled in
  time, so its rhythm and holds shrink (or grow) proportionally to fit. This works to expand a
  phrase too. The Timing dialog offers the same as *Squeeze / expand … into N counts*.
- **⏱ Timing…**: set the start line and count precisely, and choose *move*, *spread evenly over
  N counts*, *stretch (melisma) over N counts* or *hold* (keep the starts and hold up to N counts).
- **↺**: remove the manual timing from the selection.
- **🔒 Lock / 🔓 Unlock**: locks the selected words on the beats they're on now, or unlocks them.
  Use this for parts that must stay where they are, such as a chorus hit on a musical accent.
  Locking or unlocking never moves a word.

**Ripple (⇉ in the toolbar, on by default; also a checkbox in the Timing dialog).** When a
selection is moved or stretched by *n* counts, every word after it shifts by the same *n*
counts, across lines and sections. The ripple stops at the next locked word: the words before
it move, and the locked word and everything after it stay put. If the shifted words would run into the
locked word, they are squeezed to fit in front of it. Whole lines are shifted with a single `{@+n}` marker, shown as a
⇉ badge next to the line. Re-timing never moves locked words that are inside a selection; you
get a message telling you which ones were skipped. The ↺ reset buttons keep locked words.

**Words never overlap.** Every word starts no earlier than the end of the word before it: the end
of its hold, or ⅛ count after its start. If an edit or a hand‑written marker would make words
overlap, the following words are pushed later just as far as needed. If they would then run
into a locked word, they are squeezed proportionally to fit in front of it, and holds get
shorter. A ripple that would hit a locked word squeezes the rippled words into the gap left in
front of it. After every timing edit the corrected positions are written back to `lyrics.txt`,
so the file always matches what you see. Words moved by hand‑written markers that haven't been
written back yet get a dotted orange underline. Two locked words on the same beat can't be
fixed automatically, so they're shown in red; unlock one of them.

A single word can also be moved with **Alt+drag** onto any count, in any line or section; ripple and locks apply. A plain mouse drag always selects text.

How held words (melismas) look: the word is shown in an *italic, coloured font with a ⌒ mark*.
A hatched band runs under the counts it's held over, and those count boxes are tinted. If the
hold runs into the next lines or sections, the band continues there with "⌒ word". Words shown
outside their own lyrics line get a dashed outline.

**Counts are a fixed ruler.** Every count box has the same width throughout the song, and a
6‑count line is simply shorter than an 8‑count line. Words and held‑word bands are placed at
their exact, possibly fractional, position on the ruler. Changing word timing never widens or
narrows a count. When words are too close for their text to fit side by side, they're stacked
on an extra text line.

### Adding lyrics and annotations

You can add text that isn't in the original lyrics to any count of any line. This includes empty
lines of an instrumental intro, a bridge or a chorus, and spots between existing words.

- **＋ Added lyrics** are sung text the original lyrics don't have, such as backing vocals,
  ad‑libs or a chant over an instrumental part. They are timed like words (holds, ripple, locks
  and the no‑overlap rule apply) and are shown in green with a small "+".
- **✎ Annotations** are notes that aren't sung: cues, accents, moves ("hit", "turn on 5"). They
  are shown as grey labels, may sit on the same count as a word, and never push words aside.

To add one, **double‑click on the line at the count you want**: the left or right half of a count
picks the count or its "&". You can also use the **＋** button next to a line, which appears when
you hover over it. Double‑click an addition to change its text, type or hold, or to remove it.
Move it like a word: select it and use *Move to count*, or Alt+drag it.

Additions never move the existing words. Only an addition placed exactly on an occupied count
moves aside to the next free spot. In a section without original lyrics, such as an
instrumental intro, additions use the section's existing lines and never change its length.

In `lyrics.txt` they're stored so they can always be told apart from the original lyrics, inside
the line where they belong in time:

```text
[Intro | lines=2]
{5}<#walk in from opposite sides> {+1:7}<+hey!>     ← a line of additions over the instrumental intro

[Chorus]
Send me {4}<+oh> your midnight signals {8}<#hit>
```

`<+text>` is added lyrics and `<#text>` is an annotation. Both can contain spaces and take the
usual timing markers. Quotes of idea links ignore additions, so adding "oh" inside a linked phrase
doesn't break the link.

### Section options

| option   | meaning                                                   |
|----------|-----------------------------------------------------------|
| `meter`  | time signature of the section, e.g. `3/4`, `6/8`         |
| `beats`  | counts per line                                           |
| `verse`  | lines per verse                                           |
| `lines`  | minimum number of lines (empty lines for instrumentals)   |
| `bpm`    | tempo override for the section                            |
| `repeat` | play the section n times (e.g. a refrain)                 |
| `counts` | `line` (1…8) or `bar` (1…4 1…4) count labels              |

Sections named *Verse*, and any text before the first header, are the main body and use the
song‑wide timing from the toolbar. Every other section can be configured on its own, either with
⚙ on the section or with **＋ Section**. Words without a `{n}` marker are spread evenly over the
counts of their line.

## Project folder layout

```
my-choreo/           ← the folder you chose for the project
  project.yaml     title, song source, BPM, count‑1 offset, timing defaults, notes
  lyrics.txt       lyrics + sections + {beat} markers
  ideas.yaml       ideas (tree via `parent`), status, tags, media, links to lyrics/time
  media/           pictures and small clips (versioned)
  media/large/     song files and big videos (≥ 15 MB). Git‑ignored, but kept in the folder and in exports
  .git/            the history
```

Every file is plain text and diff‑friendly, so you can edit it by hand. Use **☰ Projects → Open**
to reload a project after editing it outside the app.

A lyric link is stored as a word range plus the quoted text. When the lyrics change, the app
searches for the quote again; if it can't find it, the link turns *stale* (shown dashed and
struck through).

## History, variants and merging

- **Autosave**: files are written about a second after each change. A snapshot commit is made
  every *N* minutes of work (Settings; default 10, 0 = off) and before risky operations.
- **💾 Save version** (`Ctrl+S`): a named commit.
- **🕘 History** shows a graph of all versions and variants:
  - **Restore** brings an old version back as a *new* commit, so nothing is lost.
  - **Fork variant** creates a git branch from any version so you can try an alternative.
  - **Switch variant** and **Merge variant**. Merging is semantic: ideas are merged one by one by
    id, and YAML settings are merged field by field. When both sides changed the same thing, the
    side you prefer wins, and the app lists those decisions afterwards.

**Advanced users:** every project folder is a normal git repository (default branch
`main`), so `git log`, `git diff`, GitHub Desktop, pushing to a remote and so on all work. Commit
or switch branches with the app closed, or reload the project afterwards. Browser‑storage
projects contain the same repository, and **⬇ Save .zip** (with history) gives you a zip of it.

## Cloud storage

**Easiest: no setup.** Store your project folders *inside* your Dropbox, Google Drive or OneDrive
desktop sync folder. Everything, including the history, syncs automatically.

**Direct upload/download of bundles** (☰ Projects → ☁ Upload / ☁ Cloud; a downloaded bundle is unpacked into a folder you choose). A page opened from
`file://` can't complete an OAuth sign‑in redirect, so paste an access token in **⚙ Settings**.
The token is stored only in this browser.

- **Dropbox:** go to <https://www.dropbox.com/developers/apps>, choose *Create app* → *Scoped access* →
  *App folder*. Under *Permissions*, enable `files.content.write` and `files.content.read`. Then,
  on the *Settings* tab, click *Generate access token*. Bundles are stored in
  `Apps/<your app>/ChoreoHelper/`.
- **Google Drive:** go to <https://developers.google.com/oauthplayground>. Select the scope
  `https://www.googleapis.com/auth/drive.file`, authorize, then click *Exchange authorization code
  for tokens* and copy the *access token*. Google tokens expire after about an hour; paste a new
  one when uploads start failing with 401.

Cloud bundles are `<project>.choreo.zip` files (no date, so an upload replaces the previous one). Like saved bundles, they contain the whole project folder, including its
history. **⬇ Download & open…** unpacks one into a folder you choose and opens it. In browsers
without folder access, it's stored in the browser instead, as a copy or replacing the existing
project.

## Notes and limitations

- **YouTube from `file://`:** YouTube sometimes refuses embedded playback on pages without a web
  origin ("Error 153"). If that happens, you have three options:
  1. Use the *Open on YouTube* link and the count highlighting with a local copy of the audio.
  2. Use a local audio or video file.
  3. Serve the folder locally. This is optional and only needed for this case: run
     `python3 -m http.server 8000` in this folder and open <http://localhost:8000>. Note that
     browser storage is separate per address.
- **Spotify** embeds play 30‑second previews unless you're signed in to Spotify in the same
  browser. Seeking and position tracking come from Spotify's embed API.
- **Other streaming sites** that can't be embedded open in a new tab, and a manual clock drives the counts.
- **Project folders** need the File System Access API, which Chromium‑based browsers (Chrome,
  Edge, Brave, Opera) support on secure pages (`https://`, `localhost` or `file://`). Other
  browsers use browser storage with .zip save and open.
- After a browser restart, opening a recent project may ask you once to allow access to its folder
  again. This is a browser security rule. Browsers refuse a few protected locations,
  such as system folders, and the picker tells you when that happens. Pick or create a
  sub‑folder instead.

## Tech

Plain HTML, CSS and JavaScript with classic scripts, so it works from `file://`. There are no build
tools. The libraries are vendored in `vendor/` (see `vendor/VERSIONS.txt`):
[isomorphic-git](https://isomorphic-git.org) (git in the browser),
[LightningFS](https://github.com/isomorphic-git/lightning-fs) (IndexedDB file system),
[js-yaml](https://github.com/nodeca/js-yaml), [JSZip](https://stuk.github.io/jszip/) and
[buffer](https://github.com/feross/buffer). YouTube, Vimeo and Spotify player APIs load from their
sites only when you use them.

```
index.html
css/app.css
js/util.js         helpers, dialogs, IndexedDB key-value store
js/fs.js           File System Access adapter + browser storage, both with an fs API that git uses
js/vcs.js          git: commit, history graph, restore, fork, switch, semantic merge
js/tempo.js        tempo maps, beat detection from audio, tap and anchor fitting
js/metronome.js    metronome: time signature, per-beat subdivisions, synthesized sounds, scheduler
js/mapping.js      structure & mapping tab: automatic / manual structure, lyrics → counts mapping
js/lyrics.js       lyrics parser, sections, verse/line/beat layout, timing
js/project.js      project files, media, import/export; settings
js/players.js      YouTube / Vimeo / Spotify / HTML5 / link players behind one interface
js/cloud.js        Dropbox & Google Drive bundles
js/lyricsView.js   left pane
js/ideasView.js    right pane + idea editor
js/historyView.js  history graph & version operations
js/browser.js      project browser, settings
js/app.js          wiring, song bar, autosave
```
