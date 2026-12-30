import { toRaw } from "vue";
import { cloneNote, createPhraseBook } from "@/domain/phraseBook";
import { mergeById, mergeFields, mergeValue, type WithId } from "@/services/listMerge";
import { sameJson } from "@/services/persistenceCodec";
import { sanitizePhraseShape } from "@/services/shape";
import type { PatternNote } from "@/types/patterns";
import type { Phrase, PhraseBook, PhraseContext } from "@/types/phrases";

/**
 * Two tabs, one shelf (BJS-575). When another tab has saved since this tab
 * last agreed with storage, the two books are merged by id against that last
 * agreed copy (the base), so neither tab's sketches are written over. Rules in
 * docs/persistence-codec.md, "Two tabs":
 *
 *  - a phrase (or Loop, or note) new on either side is kept;
 *  - a change on one side wins over no change on the other;
 *  - a release on one side holds, unless the other side changed that phrase
 *    since (an edit beats a concurrent release: the sketch comes back), or this
 *    tab still needs it (a protected id, a saved Loop's member);
 *  - both sides changed one phrase: field by field. Notes are joined by note
 *    id, Kept beats any other shelf, and otherwise this tab's value wins (it
 *    saves last; the other tab takes it in from the next storage event);
 *  - the open take and its recorder are per tab and never merged. A merge
 *    never releases this tab's take or moves it off the desk, except for a
 *    Keep from a tab sharing it, which holds (this tab opens a fresh take);
 *  - `base` is null when the other tab's bytes came from another format
 *    version: then nothing is read as released, and the merge is a union.
 */

export interface PhraseStateData { book: PhraseBook; isRecordingEnabled: boolean }

export interface PhraseMergeOptions {
  /** A phrase as it would be saved, to compare with stored data. */
  savedPhrase: (phrase: Phrase) => unknown;
  /** A note as it would be saved. */
  savedNote: (note: PatternNote) => unknown;
  /** Ids this tab still points at (the Looper's playing set). Never released by a merge. */
  protectedIds: () => ReadonlySet<string>;
  library?: readonly Phrase[];
  /** Context for a fresh take, when the other tab moved this tab's take away. */
  context: () => PhraseContext;
  now: number;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * A note only the other tab edited (a remap, re-skin or shift): a field it
 * left alone, such as a curve, keeps this tab's live value rather than the
 * thinned saved one.
 */
function editedByOther(was: PatternNote | undefined, live: PatternNote, note: PatternNote): PatternNote {
  if (!was) return note;
  const before = was as unknown as Record<string, unknown>;
  const edited: Record<string, unknown> = { ...note };
  const own = toRaw(live) as unknown as Record<string, unknown>;
  for (const field of Object.keys(own)) {
    if (sameJson((note as unknown as Record<string, unknown>)[field], before[field])) edited[field] = own[field];
  }
  return edited as unknown as PatternNote;
}

function mergeNotes(base: unknown, ours: PatternNote[], theirs: PatternNote[], savedNote: (note: PatternNote) => unknown) {
  return mergeById(
    Array.isArray(base) ? base : undefined, ours, theirs, savedNote,
    (_base, mine) => mine, () => false,
    // Only the other tab edited this note (this tab edited others).
    editedByOther,
  // Ties (a chord) break by id, so both tabs join the same notes in the same order.
  ).sort((left, right) => left.pressTime - right.pressTime || left.id.localeCompare(right.id));
}

/**
 * One list of notes, merged against its base. Notes the other tab did not
 * change keep this tab's live objects: saved curves are thinned, so taking the
 * other tab's stored copy of an unchanged note would swap live curves for
 * lossy ones. `saved` is this tab's list as it would be saved.
 */
function mergeNoteList(
  before: unknown, ours: PatternNote[], saved: unknown, theirs: PatternNote[], options: PhraseMergeOptions,
): PatternNote[] {
  const base = Array.isArray(before) ? (before as PatternNote[]) : undefined;
  if (sameJson(saved, theirs) || (base && sameJson(theirs, base))) return ours;
  if (!base || !sameJson(saved, base)) return mergeNotes(base, ours, theirs, options.savedNote);
  // Only the other tab changed them: its notes, in its order, but each note
  // it did not change keeps this tab's live object.
  const mine = new Map(ours.map((note) => [note.id, note]));
  const was = new Map(base.map((note) => [note.id, note]));
  return theirs.map((note) => {
    const live = mine.get(note.id);
    if (!live || sameJson(options.savedNote(live), note)) return live ?? note;
    return editedByOther(was.get(note.id), live, note);
  });
}

type ModeBase = NonNullable<Phrase["modeBase"]>;
const isModeBase = (value: unknown): value is ModeBase => isRecord(value) && Array.isArray(value.notes);

/**
 * The other tab's `modeBase` (written by followControls when it changed key,
 * mode or instrument on a shared take), with its notes merged like the
 * phrase's own: a later control change here rebuilds the notes from it, so its
 * thinned curves must not replace this tab's live ones. Without a modeBase of
 * its own, this tab's live take notes are what the other tab captured from.
 */
function mergeModeBase(base: Phrase | undefined, ours: Phrase, theirs: ModeBase, options: PhraseMergeOptions): ModeBase {
  const own = toRaw(ours).modeBase;
  // A local release can race the arrival of the first snapshot. It belongs
  // in the take, never in the other desk's original control material.
  const captured = new Set(theirs.notes.map(note => note.id));
  const source = own?.notes ?? ours.notes.filter(note => captured.has(note.id));
  const notes = mergeNoteList(
    base?.modeBase?.notes ?? (own ? undefined : base?.notes),
    source, source.map(options.savedNote), theirs.notes, options,
  );
  return { ...theirs, notes: own ? notes : notes.map(note => cloneNote(toRaw(note))) };
}

/**
 * Merge a phrase field by field, when either or both tabs changed it. Fields
 * the other tab did not change keep this tab's live values, and notes (the
 * take's and its modeBase's) merge note by note (mergeNoteList).
 */
function mergePhrase(base: Phrase | undefined, ours: Phrase, theirs: Phrase, options: PhraseMergeOptions): Phrase {
  const live = toRaw(ours) as unknown as Record<string, unknown>;
  const saved = options.savedPhrase(ours) as Record<string, unknown>;
  const other = theirs as unknown as Record<string, unknown>;
  const before = base as unknown as Record<string, unknown> | undefined;
  const merged: Record<string, unknown> = {};
  // Both tabs changed the notes (or nothing is known): the joined notes may outrun either duration.
  const joinedNotes = !before
    || (!sameJson(saved.notes, before.notes) && !sameJson(other.notes, before.notes));
  for (const key of new Set([...Object.keys(live), ...Object.keys(other), ...Object.keys(before ?? {})])) {
    if (key === "notes") {
      merged.notes = mergeNoteList(before?.notes, ours.notes, saved.notes, theirs.notes, options);
      continue;
    }
    let value = mergeValue(Boolean(before), before?.[key], saved[key], live[key], other[key], () => {
      switch (key) {
        case "shelf":
          // A Keep is deliberate: never silently undone by the other tab.
          return ours.shelf === "kept" || theirs.shelf === "kept" ? "kept" : ours.shelf;
        case "duration":
          return Math.max(ours.duration, theirs.duration);
        default:
          return live[key];
      }
    });
    if (key === "modeBase" && value === other.modeBase && isModeBase(value)) value = mergeModeBase(base, ours, value, options);
    if (value !== undefined) merged[key] = value;
  }
  const phrase = merged as unknown as Phrase;
  if (joinedNotes && !sameJson(saved.notes, other.notes)) {
    phrase.duration = Math.max(phrase.duration ?? 0, ...phrase.notes.map((note) => note.releaseTime));
  }
  return phrase;
}

function mergeRecord(base: unknown, ours: Record<string, string>, theirs: unknown): Record<string, string> {
  const before = isRecord(base) ? base : undefined;
  const other = isRecord(theirs) ? (theirs as Record<string, string>) : {};
  const merged: Record<string, string> = {};
  for (const key of new Set([...Object.keys(ours), ...Object.keys(other), ...Object.keys(before ?? {})])) {
    const value = mergeValue(Boolean(before), before?.[key], ours[key], ours[key], other[key], () => ours[key]);
    if (value !== undefined) merged[key] = value;
  }
  return merged;
}

/** Stored data → a book the merge can use; drops phrases the app can't use. */
export function storedPhraseState(data: unknown): PhraseStateData {
  const state = data as PhraseStateData;
  if (!isRecord(state) || !isRecord(state.book) || !Array.isArray(state.book.phrases)) {
    throw new Error("Invalid phrase book");
  }
  return {
    ...state,
    book: {
      ...state.book,
      phrases: state.book.phrases
        .filter((phrase) => isRecord(phrase) && Array.isArray(phrase.notes) && isRecord(phrase.context))
        .map(withSanitizedShapes),
    },
  };
}

/**
 * A saved phrase read with a usable Shape (BJS-650): the phrase's own, and its
 * modeBase's, which a later control change restores. Only the read changes;
 * what is stored stays as it was until the next ordinary save.
 */
function withSanitizedShapes(phrase: Phrase): Phrase {
  const withShape = (context: PhraseContext): PhraseContext => ({ ...context, shape: sanitizePhraseShape(context.shape) });
  // A modeBase with no notes array can't be saved (encoding it throws, so
  // every save of the shelf would fail): it is dropped, like an unusable phrase.
  const { modeBase: base, ...rest } = phrase;
  return {
    ...rest,
    context: withShape(phrase.context),
    ...(isRecord(base) && Array.isArray(base.notes) && isRecord(base.context)
      ? { modeBase: { ...base, context: withShape(base.context) } }
      : {}),
  };
}

type LoopLike = WithId & { members?: Array<{ phraseId?: unknown }> };
const loopsOf = (book: unknown): LoopLike[] | undefined => {
  const loops = isRecord(book) ? book.loops : undefined;
  return Array.isArray(loops) ? loops.filter((loop): loop is LoopLike => isRecord(loop) && typeof loop.id === "string") : undefined;
};

/**
 * A saved Loop, field by field like any entry, except that when both tabs
 * changed its members and both kept as many as they agreed on, the members
 * merge slot by slot: a pointer swapped in one tab ("Replace in Loop",
 * BJS-572) and another swapped in the other both hold. A slot both changed is
 * this tab's. Anything else (members added or taken away, or two slots that
 * would point at one phrase) keeps this tab's members whole.
 */
function mergeLoop(base: LoopLike | undefined, ours: LoopLike, theirs: LoopLike): LoopLike {
  const merged = mergeFields(base, ours, theirs);
  const before = base?.members;
  const mine = toRaw(ours).members;
  const other = theirs.members;
  if (!Array.isArray(before) || !Array.isArray(mine) || !Array.isArray(other)) return merged;
  if (mine.length !== before.length || other.length !== before.length || sameJson(mine, other)) return merged;
  const members = mine.map((member, index) =>
    mergeValue(true, before[index], toRaw(member), member, other[index], () => member));
  const ids = members.map((member) => member?.phraseId);
  if (new Set(ids).size === ids.length) merged.members = members;
  return merged;
}

/**
 * Merge another tab's saved shelf into this tab's. `base` and `theirs` are
 * stored data at the current version; `ours` is the state in memory, which is
 * not changed (unchanged phrases are shared by reference with the result).
 */
export function mergePhraseStates(
  base: unknown,
  ours: PhraseStateData,
  theirs: unknown,
  options: PhraseMergeOptions,
): PhraseStateData {
  const other = storedPhraseState(theirs);
  let before: PhraseStateData | null = null;
  try {
    before = base === null ? null : storedPhraseState(base);
  } catch {
    // An unusable base only means nothing is known to be agreed: keep everything.
  }
  const mine = toRaw(ours.book);

  // Saved Loops (BJS-493) are pointers: merged like any entry, and a phrase a
  // Loop still points at is never released by a merge.
  const ourLoops = loopsOf(mine);
  const theirLoops = loopsOf(other.book);
  const loops = ourLoops || theirLoops
    ? mergeById(loopsOf(before?.book), ourLoops ?? [], theirLoops ?? [], (loop) => toRaw(loop), mergeLoop, () => false)
    : undefined;
  // Only Loops that survive the merge protect their members: a Loop the other
  // tab deleted must not hold on to the phrases it pointed at.
  const pointedAt = new Set(
    (loops ?? []).flatMap((loop) =>
      (loop.members ?? []).map((member) => member.phraseId).filter((id): id is string => typeof id === "string")),
  );
  const protectedIds = options.protectedIds();
  const fieldByField = (baseEntry: Phrase | undefined, entry: Phrase, theirsEntry: Phrase) =>
    mergePhrase(baseEntry, entry, theirsEntry, options);

  const book: PhraseBook = {
    ...mine,
    phrases: mergeById(
      before?.book.phrases, mine.phrases, other.book.phrases, options.savedPhrase,
      fieldByField,
      (id) => id === mine.takeId || protectedIds.has(id) || pointedAt.has(id),
      fieldByField,
    ),
    libraryNames: mergeRecord(before?.book.libraryNames, mine.libraryNames ?? {}, other.book.libraryNames),
    // Numbers are handed out by both tabs; never hand one out twice from here on.
    takeCounter: Math.max(mine.takeCounter ?? 0, Number(other.book.takeCounter) || 0),
    // The open take and its recorder are this tab's own.
    takeId: mine.takeId,
    recorder: mine.recorder,
  };
  // The merged entries are stored Loops, checked only as far as an id: the
  // codec owns their shape.
  if (loops) (book as unknown as { loops: unknown }).loops = loops;

  // This tab's open take stays on its desk: another tab sharing it (or one
  // that shelved it) never splits a sketch in progress. The one exception is
  // a Keep: honouring it is the only way it survives, since this tab would
  // otherwise close the take into Recent later and undo the Keep. Then this
  // tab opens a fresh take.
  const takeAt = book.phrases.findIndex((phrase) => phrase.id === book.takeId);
  const take = book.phrases[takeAt];
  // An untouched fork is normally disposable on navigation. Once another
  // tab adds or removes notes, the merged copy is no longer just its source.
  // Keep this tab's ownership and clocks, never the other tab's recorder.
  const { origin, edited, liveNoteIds } = mine.recorder;
  if (take && take.shelf !== "kept" && (origin === "kept" || origin === "library")) {
    const local = mine.phrases.find(phrase => phrase.id === take.id);
    if (local && local !== take) {
      const ids = new Set(local.notes.map(note => note.id));
      // Recent is already a saved edit, even if both desks undid the
      // same note or recording and Undo left the original IDs in place.
      // Reopening Recent moves it to the desk but retains closedAt.
      const changed = take.shelf === "recent" || take.closedAt !== undefined
        || local.notes.length !== take.notes.length || take.notes.some(note => !ids.has(note.id));
      // Retirement clears the other desk's snapshot, but this desk is
      // still open. Keep the original pitches of surviving loaded notes.
      // Before the first remap the loaded copy itself supplies that base.
      const incoming = other.book.phrases.find(phrase => phrase.id === take.id)?.modeBase;
      const snapshot = take.modeBase ?? local.modeBase ?? incoming ?? (changed ? local : undefined);
      if (snapshot) {
        // Edits beat concurrent Undo in the note merge. If the edited
        // note survived, recover its source from the desk that kept it.
        const originals = new Map(snapshot.notes.map(note => [note.id, note]));
        // Undo here plus retirement there can remove both snapshots.
        // The last agreed unedited fork still has the original pitches.
        const agreed = before?.book.phrases.find(phrase => phrase.id === take.id);
        const loaded = agreed?.modeBase ?? (before?.book.takeId === take.id
          && before.book.recorder?.edited === false ? agreed : undefined);
        // Saving Undo first can remove a note even from the agreed copy.
        // A fork shares note IDs with its immutable source. Use only that
        // source, in the same context, to fill surviving IDs below.
        const lineage = local.derivedFrom;
        const shelf = origin === "kept" ? mine.phrases : options.library;
        const original = lineage?.shelf === origin
          ? shelf?.find(phrase => phrase.shelf === origin && phrase.id === lineage.id)
          : undefined;
        for (const source of [local.modeBase, incoming, loaded, original]) {
          if (!source || source === snapshot || !sameJson(source.context, snapshot.context)) continue;
          for (const note of source.notes) if (!originals.has(note.id)) originals.set(note.id, note);
        }
        // Both desks can record before either hears the other. A local
        // release is no more part of the loaded source than a remote one.
        if (snapshot === local && Array.isArray(liveNoteIds)) {
          for (const id of liveNoteIds) originals.delete(id);
        }
        const notes = take.notes.flatMap(note => originals.get(note.id) ?? []);
        if (!take.modeBase || notes.length !== snapshot.notes.length
          || notes.some((note, i) => note !== snapshot.notes[i])) {
          take.modeBase = {
            context: { ...snapshot.context, shape: { ...snapshot.context.shape } },
            notes: notes.map(note => cloneNote(toRaw(note))),
          };
        }
      }
      if ((!edited || !liveNoteIds?.length) && changed) {
        // Remote Undo can shorten the loaded material again. The local
        // live session, if any, still owns its own base duration.
        book.recorder = { ...mine.recorder, edited: true,
          ...(!liveNoteIds?.length && { baseDuration: take.duration }) };
      }
    }
  }
  if (take && take.shelf !== "take" && take.shelf !== "kept") {
    book.phrases[takeAt] = { ...take, shelf: "take" };
  }
  if (!book.phrases.some((phrase) => phrase.id === book.takeId && phrase.shelf === "take")) {
    const fresh = createPhraseBook(options.context(), options.now);
    book.phrases.push(...fresh.phrases);
    book.takeId = fresh.takeId;
    book.recorder = fresh.recorder;
  }

  return {
    book,
    isRecordingEnabled: mergeValue(
      before !== null, before?.isRecordingEnabled, ours.isRecordingEnabled,
      ours.isRecordingEnabled, other.isRecordingEnabled !== false, () => ours.isRecordingEnabled,
    ),
  };
}
