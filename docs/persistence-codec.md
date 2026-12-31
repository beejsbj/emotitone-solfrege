# Persistence codec

Saved player data is the one place in EmotiTone where a mistake can't be
undone by a revert. This is the contract every saved store follows. Code:
`src/services/persistenceCodec.ts`. First user: the instrument store
(`src/services/instrumentPersistence.ts`). Spec: W6 in
`docs/retrospective-spec.md`.

Signed off by Burooj 2026-10-15 (BJS-511). Later migrations are
ordinary PRs with a second-model review, tested on captured payloads. A
change that drops a backup or changes the backup rule needs his sign-off
again.

## The codec

A store describes its saved format once:

| Field | Meaning |
| --- | --- |
| `key` | The localStorage key. |
| `version` | The current format version, an integer from 1. |
| `defaults()` | The state to run on when nothing usable is stored. |
| `decode(data)` | Current-version data → state. It cleans up field by field (an instrument the catalog no longer has is dropped). It throws only when the data is unusable as a whole. |
| `encode(state)` | State → current-version data. Optional (identity if absent). It may throw. |
| `migrations` | Keyed by from-version: `migrations[n]` turns version-n data into version n+1. `migrations[0]` lifts data saved before codecs existed. `defineCodec` refuses gaps in the table. |
| `backupRetention` | Optional per-store override of how many version-labelled migration backups to keep. |
| `beforeRepair(stored, next)` | Optional. For a partially readable payload, carry the damaged field through an unrelated write or request an unreadable backup before replacing it. |
| `merge(base, ours, theirs)` | Optional. Reconciles with bytes another tab wrote, instead of writing over them; needs `adopt` on the binding. See "Two tabs". |
| `shared(data)` | Optional, with `merge`. The part every tab shares; a save that changes none of it is skipped. |

The binding takes `adopt` for a merging codec and, for one whose store saves
only on a tap, `saveOlderBytes` (see "Named appearance presets merge too").

The stored string is an envelope, `{"$version":1,"data":{…}}`. A payload
with no `$version` field is version 0, which means unversioned. A
`$version` that is not an integer from 1 counts as unreadable.

## Reading: what each case does

| Stored payload | In memory | Stored payload |
| --- | --- | --- |
| Nothing | defaults | written on the first save |
| Current version | decoded | rewritten by ordinary saves |
| Older version (incl. unversioned) | migrated, then decoded | **backed up, then rewritten at once** (eager, at hydration). If the backup can't be written, nothing is rewritten; see below |
| Newer version than this app knows | defaults | **never written** by this page; every save is refused and reported as "Can't save — reload to update" |
| Unreadable (bad JSON, bad envelope, a migration or decode that throws) | defaults | **backed up first**; ordinary saves may replace it only after the backup is stored |
| Storage can't be read at all | defaults | never written by this page |

Writes go through `safeStorage` (BJS-510), so any failed write raises the
"Can't save" Sticker. pinia-plugin-persistedstate swallows serializer errors
before storage, so the codec reports an encode that throws through
`reportSaveFailure` itself, and a refused write is reported before the
serializer stops it.

## The backup rule

1. Before any rewrite of stored bytes the app did not just write itself (a
   migration, replacing an unreadable payload, or a restore), the prior raw
   bytes are copied to `<key>.backup.<label>.<YYYY-MM-DD>`.
   - `label` is `v<n>` (the version the bytes were read as), `unreadable`,
     or `pre-restore`.
   - The date is UTC.
   - If that key already holds the same bytes, it is reused. If it holds
     different bytes, `.2`, `.3` and so on are appended, so a backup is never
     overwritten.
2. **If the backup can't be written** (quota, or storage refusing writes),
   nothing is migrated or overwritten.
   - The page runs on the old payload's content in memory and reports the
     failure ("Can't save — storage full").
   - Every later save tries the backup again. Once it fits, the backup is
     written first and then the save.
3. Pruning happens only after a new backup is safely stored. Each key keeps
   its newest `BACKUP_RETENTION` version-labelled migration backups (2), and
   the one just written is never pruned. `unreadable` and `pre-restore`
   backups are never auto-pruned and do not count toward that limit.
   A payload rejected by migration or decode is labelled `unreadable` too,
   even when its version can be read. Backups are never deleted to make room.

## Restore (support path)

`emotitoneBackups` is installed on `window` in every build:

```js
emotitoneBackups.list()            // [{ backupKey, of, label, date, sequence, bytes }], newest first
emotitoneBackups.read(backupKey)   // the raw bytes, e.g. copy(emotitoneBackups.read(k)) to send them
emotitoneBackups.restore(backupKey)
```

`restore` first backs up what is stored now (`pre-restore`), so a restore can
itself be undone. If that copy fails, nothing is restored. It then writes the
backup back under its store key and stops the running page from overwriting
it. Every other open tab stops too: before the bytes go back, the restore
stamps `<key>.restored`, and a tab that sees a stamp it did not load with holds
writes and says "Can't save — reload to update" (BJS-575). Without the stamp, another
tab would merge its own state back over the restore. Every open tab must then be reloaded.
If the bytes can't be written back (quota), nothing changed: the stamp is taken
back and the restoring tab saves again. A tab that saw the stamp in between
says "reload to update"; reloading is safe. If even the stamp can't be taken
back, every tab says so. On reload the restored bytes are read like
any other payload, so an old version is migrated again, under the backup rule.

The support step:

1. Open the console. On a phone, use Safari Web Inspector from a Mac, or
   `chrome://inspect` for Android.
2. Run `emotitoneBackups.list()`.
3. Read or copy the backup out if it's needed for a bug report.
4. Run `restore(...)`, then reload.

There is no in-app UI for this.

## Fitting the stores still to come

- **Keyboard drawer, music:** small codecs whose `migrations[0]` is the
  identity, as for the instrument store.
- **Phrase book (BJS-513):** v1 is `{ book, isRecordingEnabled }` inside
  the envelope; v2 (BJS-575) is the same shape, written only by builds that
  merge with other tabs (see "Two tabs"). The v0 and v1 migrations preserve the
  book; decode repairs this page's take, leaves other tabs' takes alone, and
  resets dead wall-clock anchors. The separate legacy `patterns` import
  remains a store-level read and leaves its original key untouched.
  A note may carry `gated: true` (BJS-649): a Repeat or Arp pulse, whose
  release a re-skin leaves alone. It is optional and additive, so it is not a
  new version and needs no migration or backup: a phrase without it loads and
  re-skins as before, and an older v2 build keeps it, since every path that
  copies a note spreads it, the cross-tab merge included (tested in
  `phrasesCrossTab.test.ts`).
  - **Accepted cost.** An older v2 build (a tab open across the deploy) keeps
    the mark but doesn't honour it. It still moves a marked pulse's release by
    value, and leaves the mark on.
  - If the player then plays into that copy in the old tab, the phrase becomes
    theirs with the pulse at the moved release, still marked. From then on,
    this build holds that moved release through every re-skin.
  - The window is one deploy's mixed-build period, and the result is what the
    old tab played, so there is no code for it.

### Phrase shelf budget and backups

`src/services/phrasePersistence.ts` owns the 3,000,000-byte budget. It measures
**UTF-16 bytes** (`encoded.length * 2`) of the entire saved envelope, matching
localStorage's DOMString representation and reserving room for other keys.
This is deliberately more conservative than UTF-8 file size.

**The budget warns; it never refuses** (Burooj, 2026-10-17). Above 3 MB every
save still goes ahead: new takes, Keeps, renames and deletes all reach storage.
The one rule is `shelfOverBudget(bytes)`, and it only decides when the shelf
notice appears. A save is refused only when the browser's storage itself
fails: a `QuotaExceededError` or any other failed `setItem` of the shelf, or a
failed IndexedDB backup that a rewrite waits on. Then the previous stored
payload and every in-memory phrase stay as they were, the shelf notice says
so, and the next successful write clears it. A failed read of the shelf counts
too. The phrase store claims these failures (`claimSaveFailureNotice`), so the
shared "Can't save" Sticker does not repeat them; other saved data keeps the
Sticker, and a newer app version's data still raises "reload to update".

Both pitch and gain curves, including `modeBase` copies, are reduced only in
the encoded snapshot. Samples are picked at uniform time targets, at least 10 ms
apart and capped at 100 points per second (rounded up for a partial second).
Both endpoints always survive, including on very short curves.
Live state is unchanged. Reduction is lossy;
no new smoothing or playback behavior is introduced.

There is no default phrase-count cap. The store's `shelfNotice` has two honest
states, shown as an Edge Notice: one right-aligned line of text on the Stage's
right edge, above the Performance Deck (not a Stage occluder), with no key of
its own (PR #202). The states differ by a small Brass lamp and the words:

- **over budget**, unlit lamp: "Shelf full · still saving".
- **failed**, lit lamp: "Not saving. Delete old takes." New sketches stay in
  this tab until a write succeeds.

A swipe to the right puts the notice away until its state changes, and a
failure comes back on the next refused save (`refusedSaves`). Deleting is the
reel's own two-tap delete. The notice names the oldest Recent phrase for screen
readers, from `releaseCandidates`: sorted by `closedAt`, falling back to
`createdAt`, and never Kept, Library, the open take, a protected id
(`setProtectedIds`, the Looper's playing set) or a saved Loop's member. When no
Recent remain it explains the manual copy/delete path instead. An oversized
shelf is loaded intact; it is never automatically trimmed.

On load, `decode` drops any phrase without `notes` or an object `context` (and
a `modeBase` without a `notes` array, which could not be saved) and keeps the
rest of the shelf. Each phrase's Shape, and its `modeBase`'s, is repaired as it
is read (BJS-650): a missing or invalid field falls back to its neutral value,
knobs are clamped to their ranges, and a healthy Shape is unchanged. A merge
reads the other tab's bytes and the agreed base the same way. Only the read
changes; stored bytes are rewritten by the next ordinary save. `decode` throws
(unreadable, backed up first) only when there is no book at all. A save skips the re-read and re-decode of stored bytes when
they equal the payload this binding last produced; bytes from anywhere else
get the full check. The payload is built as plain data (no JSON round-trip).
An IndexedDB open that has not settled within 10 s is a failed backup: it
reports a save failure and the stored shelf stays as it was. The first
accepted save asks the browser, best effort, for persistent storage.

**Measurement (generated data, 2026-10-16):** the regression fixture uses 200
phrases adapted from a real built-in pattern, eight notes per phrase, 50 Kept,
and one one-second note per phrase carrying both pitch and gain at 240 Hz.
The whole envelope is **9,145,426 UTF-16 bytes** before reduction and
**3,037,026 bytes** after, so it shows the over-budget warning and still saves.
Expression-heavy shelves can pass the budget before 200 phrases. This is not a
capture from Burooj's phone. Because the figure only times a warning, it is
provisional: re-measuring on his real shelf, and the browser's actual quota
headroom, remains a follow-up.

A missing or non-array `recorder.liveNoteIds` on an existing recorder reads as
an empty list. The take retains its notes, origin, edit flag and base duration.
The app cannot infer which notes were played from the notes alone. Unrelated
edits keep the stored field intact. When a new live ID or another take
replaces it, the exact preceding shelf goes to the usual `unreadable` backup
first. An older format already gets its migration backup. Healthy lists keep
their release order and use the existing v2 format.

As decided by Burooj on 2026-10-15, phrase **backups go to IndexedDB**, database
`emotitone-phrase-backups`, object store `backups`. The active shelf stays in
localStorage. Exact prior bytes, dated names, same-byte reuse, two routine
migration copies and permanent recovery copies follow the codec rule above.
Insertion and pruning share one transaction; no rewrite proceeds until its
commit. A failed or unavailable IndexedDB holds saves and reports a failure;
a later edit/save retries. While a backup is pending, the latest save request
wins in memory. A save of new work queued behind it is not on disk yet, so it
arms the leave-page guard (without the failure notice, since nothing failed)
until the queued write lands; every player meets this window once, on the
first load after a format bump. The holds that never write again keep their
own rules: "newer" and "unread" are failures (notice and guard), a restore's
hold asks for a reload and arms neither. After commit the codec rereads the live key before retrying,
so a newer-version write from another tab is protected. Disposal cancels the
queued rewrite while allowing the recovery copy to finish.

Phrase support uses an asynchronous console handle (the existing
`emotitoneBackups` handle still serves the small localStorage-backed stores):

```js
await emotitonePhraseBackups.list()
await emotitonePhraseBackups.read(backupKey)
await emotitonePhraseBackups.restore(backupKey)
```

Restore backs up current bytes to IndexedDB first and rechecks that the shelf
has not changed during the transaction. On success it holds saves until reload.
An older backup (v1, v0) goes back lifted into a current (v2) envelope, data
untouched, and the backup itself keeps its original bytes. The live shelf never
drops below v2, so a tab still running an older build keeps meeting the "newer"
hold (BJS-575).
Backups themselves do not count toward the active shelf budget.

## Visual config and performance settings (BJS-512)

`emotitone-visual-config` v1 stores sparse overrides, plus the non-default
`visualsEnabled` and `laBasedMinor` preferences. Decode fills omitted fields
from today's defaults; returning a setting to its default removes its override.
Explicitly saved named presets remain snapshots, on their existing keys. Since
BJS-579 each list is a versioned payload of its own that merges with other tabs
(see "Named appearance presets merge too").

The v0 migration removes values equal to any historical default before legacy
field conversions, then saves only remaining overrides. The checked-in table
in `src/data/visual-config-default-history.ts` is generated from the full Git
history of `src/data/visual-config-metadata.ts` (including merged histories),
covering every historical value per field, including retired fields. Regenerate
from a checkout with full history using:

```sh
node scripts/generate-visual-default-history.mjs
```

Reconciliation runs only once, with the codec's exact-byte backup. **Accepted
pre-v1 cost:** a deliberate choice equal to any historical default is treated
as untouched. Choosing that old value again after migration persists it
normally. Reconciliation precedes conversions so a historical `connectionMode:
"off"` does not manufacture zero-strength overrides. No full-config reset is
used.

Three small stores now own BPM, octave and drawer rows, under
`emotitone-tempo`, `emotitone-octave` and `emotitone-drawer-rows`. Each has a
v1 codec and stores `{ value }`. Missing keys import their values from the
legacy visual config before its eager rewrite; existing keys always win.
If a destination write fails but the visual migration succeeds, a missing
destination recovers from the newest v0 visual-config backup at next load,
including when the live visual-config envelope has a later version.
The backup rule and retention are unchanged.

For existing callers, `config.codeStrip.bpm`, `config.keyboard.mainOctave`
and `config.keyboard.rowCount` remain reactive read/write accessors to those
stores. They are absent from visual persistence and do not trigger its
save debounce. Loading or resetting an appearance preset leaves all three
performance settings alone. Explicit JSON import restores BPM, octave and
drawer rows to their owners, matching the exported snapshot. Small-store
saves debounce for 500 ms and flush on page hide, tab hide and store disposal;
ephemeral stores cancel pending saves. New consumers can use the small stores
directly. Ephemeral and disposed bindings leave the support restore registry,
so opening a style-guide specimen cannot steal the player's restore hold.

## Captured payloads

`src/__tests__/fixtures/persistence/` holds exact bytes as a store wrote them.
Never edit a capture; add a new file.

- `instrument.v0.store-capture.json`: the real instrument store and its
  pre-codec serializer (`JSON.stringify` through the plugin), driven over four
  shaped instruments. Captured 2026-10-10 from origin/main `10717555`.
- `visual-config.v0.store-capture.json`: exact output from the pre-codec visual store at `d85d9a02`, captured 2026-10-15 with customized blob size, BPM, octave, drawer rows and La preference. This is a store-driven capture, not a phone/browser-profile capture.
- `saved-stage-looks.v0.store-capture.json` and
  `saved-configs.v0.store-capture.json`: the exact bytes the pre-codec visual
  store wrote for two Stage Looks and two legacy full configurations (a bare
  JSON array each), captured 2026-11-02 from origin/main `9684cede` with the
  clock held still. A store-driven capture, not a browser-profile one.
- `instrument.v0.headless-chrome.json`: read out of a real Chrome profile's
  Local Storage after an audio-lab run (default state).
- `phrases.v2.store-capture.json`: the exact bytes the phrase store on
  origin/main `76d28df4` saved after two Kept takes on the real worklet core,
  each a Together note then Repeat (release knob at 0.03) or Arp (at 0.4)
  pulses, captured 2026-11-09 with the clock held still. It predates the
  optional `gated` note field (BJS-649), so it pins how such phrases re-skin.
  A store-driven capture, not a browser-profile one.
- Still wanted: payloads from Burooj's own phone and laptop, from
  `localStorage.getItem("emotitone-instrument")` before this ships.

## For Burooj: the decision

You are signing off on the envelope, the read table above, the backup rule,
and the restore path. Four points are real choices:

1. **How many routine migration backups to keep per key.**
   - (a) 1, the spec's "kept for one version".
   - (b) **2 (implemented).**
   - (c) All, until removed by hand.

   One can lose the only good copy after a bad migration followed by a second
   one before anyone notices. Unreadable and pre-restore copies are retained
   independently, so reloads and later migrations cannot prune them.

   Small stores cost a few hundred bytes per backup. The phrase book is
   different; see the cost below.
2. **When to migrate.**
   - (a) **Eagerly, at the store's first load (implemented).** The backup
     and rewrite happen on the first page load after an update.
   - (b) Lazily, at the first save. In practice this is almost the same
     moment with this plugin, but harder to reason about.
   - (c) A central boot pass over every saved key, which reads stores the
     page may never open.
3. **Unreadable payloads.**
   - (a) **Back up the raw bytes, then let saves resume on defaults
     (implemented).**
   - (b) Refuse every save on that key until support restores or clears it.

   (b) is the stricter reading of "never overwrite until a successful
   migrate and backup". But it leaves the player on "Can't save" on that
   device indefinitely, and the raw bytes are already kept in (a).
4. **Newer-version payloads.** These are never overwritten, and that isn't
   a choice. The page runs on defaults and says "Can't save — reload to
   update". The alternative, reading newer data on a best-effort basis, is
   rejected: an old app can't know what it would drop.

## Costs and boundaries

- On the first load after this ships, every returning device backs up and
  rewrites `emotitone-instrument` once (about 500 bytes).
- Unreadable and pre-restore backups accumulate until removed manually;
  this preserves recovery copies but consumes storage beyond the two routine
  migration backups.
- Sanitising within a version is not a migration and takes no backup. For
  example, a Shape for an instrument the catalog dropped is lost on the next
  save. This is today's behaviour.
- **Phrase book and quota:** its backups use IndexedDB, so a full shelf does
  not need another full copy in localStorage. IndexedDB denial or a failed
  transaction still prevents replacement; the backup-first rule is unchanged.
- Before every save or prepare, the binding rereads the stored
  payload and classifies it again. Older or unreadable bytes are backed up
  before saving; this parses and decodes the small instrument payload on each save.
  If a newer tab has written a higher version, the older tab holds writes until reload and
  reports "Can't save — reload to update" as soon as it detects the newer
  version, including at load. Dismissing a warning hides repeats of the same
  failure. A different failure on that key opens the notice again.
  A failed initial read holds writes until reload. After a successful load,
  a failed pre-save read blocks only that attempt. The next save reads again
  and retries any pending backup. The check and write are separate
  storage operations; they do not make concurrent writes atomic. Two tabs of
  the same version: see below.

## Two tabs (BJS-575)

Every open tab of the app saves to the same localStorage keys. Before this,
nothing listened for another tab's writes and a save went straight over
bytes another tab had written at the current version, so tab A's next save
erased a sketch tab B had just saved.

### The phrase shelf merges

A codec may declare `merge(base, ours, theirs)`. The binding keeps the stored
bytes it last agreed with (loaded, wrote, or merged in): the **base**. Bytes in
storage that are neither that base nor this binding's own last write came from
another tab, and are merged in, never written over:

- **before every write** (the safety net, needing no event), and
- **on the `storage` event** (`binding.listen`), so the other tab's sketch
  shows up on this tab's shelves at once.

Merged state is handed to the store (`adopt`) before it is written. Older
formats are backed up first as before, then lifted and merged with no base (see
below); unreadable or
unmergeable bytes are backed up, then replaced (the unreadable rule); a newer
version holds writes and now says so at the event, not only at the next save.
Empty storage (cleared site data) is not read as "every phrase released": the
tab writes what it holds. A save that would change nothing every tab shares
(`shared`: the book minus `takeId` and `recorder`) is skipped, so two tabs never
trade writes that differ only in their own desks.

**Why merge, not refuse:** the shelf's promise is that everything played is
kept with no record button. Refusing would put a "can't save" in front of the
player for the ordinary act of having two tabs open. Merging keeps both tabs'
sketches with no friction, and every case below resolves without losing a
note.

The rules, by phrase id against the base (`src/services/phraseMerge.ts`):

| Case | Result |
| --- | --- |
| New in either tab | Kept. |
| Changed in one tab only | That change wins. |
| Released (deleted, or expired from Recent) in one tab, untouched in the other | **The release holds**, in every tab. |
| Released in one tab, changed in the other since they last agreed | **Comes back** with the change: an edit beats a concurrent release. Resurrection is the safer failure; it only happens to a phrase someone touched. |
| Changed in the other tab only | Field by field and note by note: what the other tab changed comes in, and every note it did not change keeps this tab's live object (saved curves are thinned; this tab's live curves are not swapped for them). A `modeBase` the other tab wrote (it changed key, mode or instrument on a shared take) merges its notes the same way, so the next control change here does not rebuild the take from thinned curves. |
| Changed in both | Field by field. Notes join by note id (nothing played in either tab is lost; duration grows to cover them). Kept beats any other shelf (a Keep is never silently undone). Any other field, such as a name: the tab that saves last wins, and the other takes it in from the event. |
| A protected id (`setProtectedIds`, the Looper's playing set) or a member of a saved Loop that survives the merge | Never released by a merge, whichever tab released it. A Loop the other tab deleted no longer holds its members. |
| Saved Loops (`book.loops`, BJS-493) | Merged by id like phrases, field by field, this tab winning a conflict. When both tabs changed a Loop's members and both kept as many as they agreed on, the members merge slot by slot (BJS-572): a pointer swapped by Replace in Loop in one tab and another swapped in the other both hold, and a slot both swapped is the last saver's. Members added or taken away, or two slots that would point at one phrase, keep this tab's members whole. Nothing here depends on the Loop shape beyond `id` and `members[].phraseId`; a book without `loops` merges without one. |
| `libraryNames` | Per library id, as above. |
| `takeCounter` | The larger, so neither tab hands out a number the other has used from then on. Two tabs numbering takes in the same moment can still both say "Take 7". |
| `isRecordingEnabled` | As a single field. |

**Only bytes that follow this protocol have a base.** Reading a missing phrase
as a release is only sound when the other writer kept the same base. A tab
still running a v1 build (open across the deploy) writes the whole shelf over,
last-write-wins. So the phrase format is **v2** (`PHRASE_FORMAT_VERSION`). It
has v1's shape, with an identity step from 1. From the first v2 write, an
old-build tab meets the "newer" hold instead of writing. Bytes from any other
version (v1 from an old tab, v0) are backed up first, then merged with **no
base**: a plain union in which nothing is read as released. A tab that hears
such bytes (or unreadable ones) on the `storage` event forgets its base too:
the v1 that a current tab then writes from them descends from them, not from
what this tab agreed on, so it merges with no base as well (BJS-579).
Upgrading a device backs up the v1 shelf to IndexedDB once (the usual
migration rule).

**The open take is per tab.** `takeId` and `recorder` are never merged. A tab's
take keeps its own object, notes and recorder through a merge. A merge never
releases it, and never moves it off the desk: if another tab sharing it closed
or shelved it, this tab writes it back as its take. The one exception is a
**Keep** from a tab sharing the take. Honouring it is the only way it survives,
since this tab would otherwise close the take into Recent later and undo the
Keep. Then this tab opens a fresh take. Another tab's open take is stored with
shelf `take`, so it sits in this tab's book on no shelf, and appears in Recent
when that tab moves on. A second tab opens on the take stored last, as a reload
would. While two tabs share one take, notes played in either land in it.

**Takes left behind.** Load (decode) leaves every other tab's take alone: a
reload or a third tab never shelves a take that a playing tab is sketching
into. To tell a live desk from one left by a closed tab, each tab holds a Web
Lock (`emotitone-desk:<takeId>`) on its open take (`src/services/deskClaims.ts`).
The browser releases it when the tab closes or crashes. After load, the store
shelves any other tab's take that no tab holds: into Recent if it has notes,
dropped if it is empty. Without the Web Locks API it falls back to age: another
tab's fresh take opened more than a day ago (or longer than the Recent
retention, if that is shorter) counts as left behind. A Recent phrase reopened
on another desk carries its old dates, so it is left alone; without Web Locks it
stays stored, off the shelves, until a tab moves it. Only the shelf changes
(modeBase and the rest are kept), so misjudging a live take is harmless: a
merge never moves a tab's own take off its desk, and its tab gets it back
whole. If another tab's restore stamp is taken back (a failed restore), a tab
that held for it saves again, including a save the hold parked (an edit made
under the stamp, or one waiting on the migration backup). That parked save,
and the leave-page prompt for it, stay until the restore lands (its payload
shows up under the stamp, or `restoreLanded` after this tab's own restore).
A page reads the stamp before the shelf, so a restore landing between the two
reads holds it.

Lock lifetime, accepted:

- **Reload race.** A tab that reloads releases its lock for a moment. A tab
  loading in that moment can shelve the reloading tab's take to Recent. The
  sketch is kept; the reloaded tab opens on the stored take, as any reload does.
- **iOS discarding a background tab** releases its lock like a close. Its take
  goes to Recent in the next tab that loads, and nothing is lost.
- **Back/forward cache.** A page holding a Web Lock is not kept in the
  back/forward cache, so going back reloads it. That is harmless here: the app
  is a single page, and a reload restores the shelf.

**The read-then-write race.** The check before a write and the write are two
storage operations. If another tab writes between them, this tab writes over
that write, and the other tab can later read what it lost as a release.
localStorage gives no compare-and-swap. The base therefore also moves on this
tab's own writes: without that, a sketch this tab saved and then released would
come back from any tab that had only taken it in (a test covers this). The race
window is a synchronous read and write in one task, far shorter than any player
action.

A storage event's read only looks for another tab's work, so a failed read
there is no save failure: it neither lights the shelf notice nor arms the
leave-page guard.

What is not covered: a tab's reload restores the take stored last, which can be
the other tab's desk (its own take stays its own: on no shelf while its tab
holds it, in Recent once that tab is gone). Merging costs a parse of the base
and the stored shelf whenever another tab has written; the own-write fast path
is unchanged.

### Other stores are last-write-wins, deliberately

| Store | Key | Why last-write-wins is safe |
| --- | --- | --- |
| Instrument (codec) | `emotitone-instrument` | Settings: the current instrument and each instrument's remembered Shape. A stale tab can revert a Shape tweak made in another tab; the player can turn the knob again, and nothing they played is touched. Newer, older and unreadable bytes keep the hold and backup rules. |
| Visual config (codec) | `emotitone-visual-config` | Appearance and Learn preferences. Same reasoning. |
| Performance settings (codec) | `emotitone-tempo`, `emotitone-octave`, `emotitone-drawer-rows` | One value each; the last one set is the one wanted. |
| Music, keyboard drawer (plugin, unversioned) | `music`, `emotitone-keyboard-drawer` | Current key, mode and drawer state: settings. |

### Named appearance presets merge too (BJS-579)

`emotitone-saved-stage-looks` and `emotitone-saved-configs` (the legacy full
configurations) hold things the player made and named, so they follow the
phrase shelf's rule, not the table above. Each is a codec whose data is the
list of presets (`src/services/appearancePresetPersistence.ts`). The merge by
id against a base is the one the phrase shelf uses
(`src/services/listMerge.ts`, shared with `phraseMerge.ts`), and the binding
is the same: merge before every write, merge on the `storage` event, and
`adopt` the merged list into the store.

**What was wrong.** Nothing listened for another tab's save, and each explicit
save wrote the whole list from memory. A tab that loaded before another tab
saved a preset wrote its older list over it (the preset was lost), and a
preset deleted in one tab came back when the other tab's older list saved. Both
were reproduced with two real store instances before the change.

The rules, by preset `id` against the base:

| Case | Result |
| --- | --- |
| New in either tab | Kept. |
| Changed in one tab only (a rename) | That change wins. |
| Deleted in one tab, untouched in the other | **The delete holds**, in every tab. |
| Deleted in one tab, changed in the other since they last agreed | **Comes back** with the change: an edit beats a concurrent delete, as for a phrase. |
| Changed in both | Field by field. Where both changed one field (two different names), the tab that saves last wins and the other takes it in from the event. |
| Order | Not a change. Two tabs may list the same presets in different orders (`shared`), and a save that differs only in order writes nothing. |

Presets save only on a tap (there is no autosave), so taking another tab's
presets in writes nothing, and two tabs cannot trade writes.

**Ids.** A new preset's id is a UUID, not the millisecond clock: the merge keys
on the id, so two tabs naming a preset in the same millisecond would otherwise
share one and lose one.

**Format.** v0 is the bare JSON array this section's keys held before; v1 is
the same array inside the `$version` envelope, written only by builds that
merge with other tabs. `migrations[0]` is the identity. The first load of a
build with this codec backs the exact v0 bytes up (`<key>.backup.v0.<date>`),
then rewrites the key as v1, like every other codec. A newer app's list and an
unreadable list follow the usual hold and backup rules.

**A tab still on the build before this one** (open across the update) writes
its own list over the envelope, bare. It holds only what it knew. A tab on this
build that hears that write on the `storage` event does two things:

- It forgets its base. A missing preset is read as deleted only against bytes
  that follow the protocol, and the v1 that a new tab then writes from the old
  build's list descends from that list, not from what this tab agreed on. So
  that v1 merges with no base (a plain union), and nothing is read as deleted
  from it.
- It saves at once (`saveOlderBytes`): the old build's exact bytes are backed
  up (`v0`), then the union is written as v1. Presets save only on a tap, so
  waiting for the next save would leave what this tab holds, and the old build
  never knew, in memory only, and closing the tab would lose it. This is one
  write, not a loop: the old build never listens, and the tabs that hear the v1
  only merge.

Before this, a preset saved in a current tab after the update was lost for good
when an old-build tab wrote and then any new tab loaded: the new list never had
it, the tab read that as a delete elsewhere, and it was in no key and no
backup (found in the review of #289).

Not covered: a tab suspended through both the old build's write and a new tab's
migration of it (a background tab the browser froze) sees only the migrated
list when it wakes, and reads a preset it saved in between as deleted. The
window is the mixed-build period of one deploy.

**Rollback.** Rolling the app back to a build before this change is not
covered. That build reads the envelope as no presets (it keeps a list only if
it is a bare array), so the panel shows none, and nothing is written until the
player saves one. That save writes a one-item bare list over the envelope. From
then on:

- every preset saved after the update is gone, with no backup holding it;
- the presets from before the update survive only in the `v0` backup, which a
  console restore (`emotitoneBackups.restore`) brings back;
- that backup is pruned once two later version-labelled backups exist
  (retention is 2), and every old-build overwrite that a current tab later
  migrates or merges adds another `v0` backup.

An explicit save still answers at the tap: `createPresetPersistence` returns why
a save was not stored (`quota`, `unknown`, or `newer` while a hold refuses it),
and a failed save keeps the preset in memory for the next one to store.
