<template>
  <div class="phrase-shelf">
    <PatternReel
      class="phrase-shelf__reel"
      :items="reelItems"
      :selected-id="deskItemId"
      :entry-signal="entrySignal"
      :cyclic="false"
      label="Phrase reel. The selected strip is what you play into. Up and down arrows load older phrases; the front slot starts a new take."
      @commit="choose"
      @delete="deletePhrase"
      @open-strudel="openInStrudel"
      @share="sharePhrase"
      @rename="renamePhrase"
      @interaction-change="reelInteraction"
    />
    <!-- Floats above the deck's top edge, over the Stage. Not an occlusion
         part: a passing notice must not resize the Stage's composition. -->
    <ShelfNotice
      v-if="shownNotice"
      class="phrase-shelf__notice"
      :state="shownNotice"
      :oldest-title="oldestRecent ? phraseTitle(oldestRecent) : undefined"
      :busy="reelBusy"
      @dismiss="dismissedNotice = shownNotice"
    />
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import ShelfNotice from "@/components/patterns/ShelfNotice.vue";
import PatternReel from "@/components/compounds/PatternReel.vue";
import type { PatternReelItem } from "@/components/compounds/PatternReel.vue";
import type {
  PatternStripAction,
  PatternStripTone,
} from "@/components/compounds/PatternStrip.vue";
import { instrumentIconFor } from "@/components/primatives/instrumentIcon";
import { useMusicColor } from "@/composables/useMusicColor";
import { useCodeStripStrudel } from "@/composables/useCodeStripStrudel";
import { toStrudelSound } from "@/composables/useStrudel";
import { CHROMATIC_NOTES } from "@/data";
import { displayInstrumentName } from "@/data/instruments";
import {
  phraseContour,
  phraseStamp,
  phraseTitle,
  untouchedCopySource,
  type ReelEntry,
} from "@/domain/phraseBook";
import { logNotesToStrudel } from "@/services/StrudelNotation";
import {
  announceSharedPhrase,
  copyPhraseLink,
  dismissSharedPhraseNotice,
} from "@/composables/useSharedPhraseLink";
import { phraseShareUrl } from "@/services/phraseShare";
import { loopLengthMs } from "@/services/recordedTiming";
import { strudelUrl } from "@/services/strudelLink";
import { chromaticPitchHeight } from "@/services/scalePitch";
import { looperDialProps } from "@/components/patterns/looperDial";
import { useKeyboardDrawerStore } from "@/stores/keyboardDrawer";
import { useLooperStore } from "@/stores/looper";
import { useMusicStore } from "@/stores/music";
import { usePhrasesStore } from "@/stores/phrases";
import { useVisualConfigStore } from "@/stores/visualConfig";
import type { LogNote, PatternNote } from "@/types/patterns";
import type { Phrase } from "@/types/phrases";

type PatternControl = "key" | "mode" | "bpm" | "octave";

const emit = defineEmits<{
  contextChange: [controls: PatternControl[]];
  interactionChange: [active: boolean];
}>();

const phrasesStore = usePhrasesStore();
const looperStore = useLooperStore();
const keyboardStore = useKeyboardDrawerStore();
const musicStore = useMusicStore();
const visualConfigStore = useVisualConfigStore();
const { currentCode, hasPlayableCode } = useCodeStripStrudel();
const {
  getStaticPrimaryColorByScaleIndex,
  getStaticPrimaryColorByPitchClass,
} = useMusicColor();

const oldestRecent = computed(() => phrasesStore.releaseCandidates[0]);
// While the reel scrolls, its wheel unwinds upward into the notice's place.
const reelBusy = ref(false);
function reelInteraction(active: boolean) {
  reelBusy.value = active;
  emit("interactionChange", active);
}
// A swipe puts the notice away until the shelf's state changes (a warning
// that becomes a failure, or the next time the shelf fills), or until the next
// refused save: what is not being saved is never quietly hidden.
const dismissedNotice = ref<typeof phrasesStore.shelfNotice>(null);
watch(() => phrasesStore.shelfNotice, (state) => {
  if (state !== dismissedNotice.value) dismissedNotice.value = null;
});
watch(() => phrasesStore.refusedSaves, () => { dismissedNotice.value = null; });
const shownNotice = computed(() =>
  phrasesStore.shelfNotice !== dismissedNotice.value ? phrasesStore.shelfNotice : null);

// Desktop browsers also expose Web Share. Reserve the native sheet for
// touch-first devices without a mouse, including when a pointer is attached later.
const touch = window.matchMedia?.("(pointer: coarse) and (hover: none)");
const mouse = window.matchMedia?.("(any-pointer: fine)");
const useShareSheet = ref(false);
function updateShareMethod() {
  useShareSheet.value = typeof navigator.share === "function" && !!touch?.matches && !mouse?.matches;
}
updateShareMethod();
touch?.addEventListener?.("change", updateShareMethod);
mouse?.addEventListener?.("change", updateShareMethod);

const linkCopiedId = ref<string | null>(null);
const deleteArmedId = ref<string | null>(null);
const now = ref(Date.now());
let shareRequest = 0;
let linkTimer: ReturnType<typeof setTimeout> | undefined;
let deleteTimer: ReturnType<typeof setTimeout> | undefined;
const clockTimer = setInterval(() => { now.value = Date.now(); }, 30_000);

onBeforeUnmount(() => {
  shareRequest++;
  touch?.removeEventListener?.("change", updateShareMethod);
  mouse?.removeEventListener?.("change", updateShareMethod);
  clearTimeout(linkTimer);
  clearTimeout(deleteTimer);
  clearInterval(clockTimer);
});

// ─── The desk ────────────────────────────────────────────────────────────────
// Whatever the reel is on is on the desk: scrolling loads. A phrase you only
// look at stays in its own place, so scrolling never reorders the reel; the
// first note you play onto it makes a copy that moves to the front.
const BLANK_ID = "phrase-shelf-blank";
const entrySignal = ref(0);

// The reel is always on the desk, wherever the desk is drawn.
const deskItemId = computed(() => phrasesStore.takeId);

/** The take being played into sits at the front (not merely looked at). */
const deskAtFront = computed(() => {
  const front = phrasesStore.reel[phrasesStore.reel.length - 1];
  return front.role === "desk" && Boolean(front.phrase?.notes.length);
});

// Return, or a silence that splits the take: a fresh take arrives from below
// and pushes the deck back. Scrolling to the blank slot needs no entrance.
watch(
  () => ({ id: phrasesStore.takeId, front: deskAtFront.value }),
  (next, previous) => {
    if (next.id === previous.id || !previous.front) return;
    if (!phrasesStore.take.derivedFrom && phrasesStore.take.notes.length <= 1) {
      entrySignal.value += 1;
    }
  },
);

function choose(id: string) {
  if (id === BLANK_ID) phrasesStore.startBlankTake();
  else if (id !== phrasesStore.takeId) loadPhrase(id);
}

// ─── Presentation ────────────────────────────────────────────────────────────
function noteColor(note: PatternNote, phrase: Phrase) {
  const { mode, key } = phrase.context;
  return typeof note.pitchClassIndex === "number" && Number.isInteger(note.pitchClassIndex)
    ? getStaticPrimaryColorByPitchClass(note.pitchClassIndex, mode, key, note.octave)
    : getStaticPrimaryColorByScaleIndex(note.scaleIndex, mode, key, note.octave);
}

function age(stamp: number | undefined) {
  if (!stamp) return "";
  const minutes = Math.floor(Math.max(0, now.value - stamp) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}

/**
 * One short word for where it lives. The reel's position says "on the desk".
 * Your phrases (Recent and Kept) read as one timeline, so they show their age.
 */
function shelfTag(phrase: Phrase, inPlace: boolean) {
  if (phrase.shelf === "take" && !inPlace) return phrase.derivedFrom ? "Copy" : "Now";
  const origin = phrase.shelf === "take" ? phrasesStore.book.recorder.origin : phrase.shelf;
  if (origin === "library") return "Library";
  // A looked-at Kept copy shows its source's age.
  const dated = phrase.shelf === "take" && origin === "kept" && phrase.derivedFrom
    ? phrasesStore.findPhrase(phrase.derivedFrom.id) ?? phrase
    : phrase;
  const when = age(phraseStamp(dated));
  return when === "just now" ? when : `${when} ago`;
}

function stateLabel(inPlace: boolean, isDesk: boolean) {
  if (!isDesk) return undefined;
  if (!inPlace) return "on the desk, yours";
  return untouchedCopySource(phrasesStore.book, phrasesStore.isTakeTouched)
    ? "on the desk; playing makes a copy"
    : "on the desk";
}

/** "gm_acoustic_guitar_nylon" reads as "acoustic guitar nylon". */
function instrumentLabel(instrument: string) {
  return displayInstrumentName(instrument).replace(/_/g, " ");
}

function actionsFor(phrase: Phrase, title: string, inPlace: boolean): PatternStripAction[] {
  const armed = deleteArmedId.value === phrase.id;
  const isYourTake = phrase.shelf === "take" && !inPlace;
  const playable = isYourTake ? hasPlayableCode.value : phrase.notes.length > 0;
  const open: PatternStripAction = {
    kind: "open",
    label: `Open ${title} in Strudel`,
    disabled: !playable,
  };
  const linkCopied = linkCopiedId.value === phrase.id;
  const share: PatternStripAction = {
    kind: "share",
    label: linkCopied ? `Copied a link to ${title}`
      : useShareSheet.value ? `Share ${title} as a link` : `Copy link to ${title}`,
    done: linkCopied,
    disabled: !phrase.notes.length,
  };
  const origin = phrase.shelf === "take" && inPlace
    ? phrasesStore.book.recorder.origin
    : phrase.shelf;
  // Everything you play is kept; the library is built in. So the one
  // curating action is delete, armed by the first tap and confirmed by the second.
  if (origin === "library") return [share, open];
  const remove: PatternStripAction = {
    kind: "delete",
    label: armed
      ? `Confirm delete ${title}`
      : isYourTake ? `Delete this take` : `Delete ${title}`,
    done: armed,
    disabled: isYourTake && !phrase.notes.length,
  };
  return [remove, share, open];
}

function blankItem(): PatternReelItem {
  const { instrument } = phrasesStore.take.context;
  return {
    id: BLANK_ID,
    presentationKey: "blank",
    name: "New take",
    instrumentIcon: instrumentIconFor(instrument),
    instrumentLabel: instrumentLabel(instrument),
    rootLabel: "",
    spine: "var(--ink-5)",
    loopDial: [],
    stateLabel: "start a new take",
    canRename: false,
    actions: [],
  };
}

function reelItem(entry: ReelEntry, isFront: boolean): PatternReelItem {
  const phrase = entry.phrase;
  if (!phrase) return blankItem();
  const isDesk = entry.role === "desk";
  const inPlace = isDesk && !isFront;
  // A looked-at copy shows its source's current name (renames go to the source).
  const source = inPlace && phrase.derivedFrom
    ? phrasesStore.findPhrase(phrase.derivedFrom.id)
    : undefined;
  const contour = phrase.notes.length ? phraseContour(phrase, visualConfigStore.laBasedMinor) : "";
  // A stable title; the solfège contour lives on the meta line below it.
  const title = phrasesStore.book.libraryNames[source?.id ?? phrase.id]
    || source?.name || phraseTitle(phrase);
  const { key, mode, instrument, octave } = phrase.context;
  const ordered = [...phrase.notes].sort((left, right) => left.pressTime - right.pressTime);
  // A pattern playing in the Looper shows what its loop dial shows (the same
  // notes, length and place in the loop) and sweeps with it; one that is not
  // playing rests. On the desk an untouched copy stands for its source.
  const member = looperStore.viewFor(isDesk ? phrasesStore.deskPhraseId : phrase.id);
  const playing = member && looperDialProps(member, {
    byPitchClass: getStaticPrimaryColorByPitchClass,
    byScaleIndex: getStaticPrimaryColorByScaleIndex,
  });
  // The same loop the generated code plays: one 4/4 bar per cycle at the
  // phrase's tempo, notes at their onsets, authored trailing silence kept.
  return {
    id: phrase.id,
    presentationKey: entry.key,
    name: title,
    detail: contour && contour !== title ? contour : undefined,
    instrumentIcon: instrumentIconFor(instrument),
    instrumentLabel: instrumentLabel(instrument),
    rootLabel: `${key}${octave}`,
    spine: getStaticPrimaryColorByPitchClass(
      Math.max(0, CHROMATIC_NOTES.indexOf(key)),
      mode,
      key,
      octave,
    ),
    loopDial: playing ? playing.segments : ordered.map((note) => ({
      color: noteColor(note, phrase),
      startMs: note.pressTime,
      durationMs: note.duration,
      height: chromaticPitchHeight(note, { key, mode }),
    })),
    loopLengthMs: playing ? playing.lengthMs : loopLengthMs({
      ...phrase,
      notes: ordered.map((note) => ({ releaseTime: note.pressTime + Math.max(1, note.duration) })),
    }),
    loopBarMs: playing ? playing.barMs : phrase.context.bpm > 0 ? (60000 / phrase.context.bpm) * 4 : undefined,
    loopLive: Boolean(playing),
    ...(playing ? { loopOriginBars: playing.originBars, loopRate: playing.rate } : {}),
    tone: isDesk ? "take" : phrase.shelf as PatternStripTone,
    shelfTag: shelfTag(phrase, inPlace),
    lamp: isDesk ? (inPlace ? "armed" : "live") : undefined,
    deleteArmed: deleteArmedId.value === phrase.id,
    stateLabel: stateLabel(inPlace, isDesk),
    recording: isDesk && phrasesStore.isTakeSounding,
    canRename: true,
    actions: actionsFor(phrase, title, inPlace),
  };
}

/** Deepest first: Library, Kept, Recent, then the front slot. */
const reelItems = computed(() => {
  const reel = phrasesStore.reel;
  return reel.map((entry, index) => reelItem(entry, index === reel.length - 1));
});

// An armed delete means "delete what I armed". If the desk changes under it
// (a new take, or you played into it), that meaning no longer holds.
// Keep this watcher pre-flush (the default): on a confirmed delete of a deeper
// item the reel changes takeId before emitting delete, and the delete must run
// before this cancels the arm.
watch(
  () => [phrasesStore.takeId, phrasesStore.isTakeTouched],
  () => {
    clearTimeout(deleteTimer);
    deleteArmedId.value = null;
    deleteTargetId = null;
  },
);

watch([deleteArmedId, () => reelItems.value.map((item) => item.id)], ([armedId, ids]) => {
  if (!armedId || ids.includes(armedId)) return;
  clearTimeout(deleteTimer);
  deleteArmedId.value = null;
});

// ─── Actions ─────────────────────────────────────────────────────────────────
function loadPhrase(id: string) {
  const before = {
    key: musicStore.currentKey,
    mode: musicStore.currentMode,
    bpm: visualConfigStore.config.codeStrip.bpm,
    octave: keyboardStore.keyboardConfig.mainOctave,
  };
  if (!phrasesStore.openPhrase(id)) return;
  // A running loop owns key, mode and tempo: the phrase you scroll to is
  // re-skinned into them instead of dragging the whole loop to its own.
  if (looperStore.hasMembers) {
    musicStore.setKey(before.key);
    musicStore.setMode(before.mode);
    visualConfigStore.updateConfig("codeStrip", { bpm: before.bpm });
  }
  const changed: PatternControl[] = [];
  if (musicStore.currentKey !== before.key) changed.push("key");
  if (musicStore.currentMode !== before.mode) changed.push("mode");
  if (visualConfigStore.config.codeStrip.bpm !== before.bpm) changed.push("bpm");
  if (keyboardStore.keyboardConfig.mainOctave !== before.octave) changed.push("octave");
  if (changed.length) emit("contextChange", changed);
}

function renamePhrase(id: string, name: string) {
  phrasesStore.renamePhrase(id, name);
}

// What the armed delete will remove, resolved on the first tap. On confirm the
// reel moves to a neighbour (loading it) before it asks for the delete, and a
// copy you were only looking at is gone by then; its Kept source is the target.
let deleteTargetId: string | null = null;

function deletePhrase(id: string) {
  if (deleteArmedId.value !== id) {
    const copySource = untouchedCopySource(phrasesStore.book, phrasesStore.isTakeTouched);
    deleteArmedId.value = id;
    deleteTargetId = id === phrasesStore.takeId && copySource ? copySource : id;
    clearTimeout(deleteTimer);
    deleteTimer = setTimeout(() => {
      if (deleteArmedId.value === id) deleteArmedId.value = null;
    }, 2500);
    return;
  }
  clearTimeout(deleteTimer);
  deleteArmedId.value = null;
  phrasesStore.deletePhrase(deleteTargetId ?? id);
  deleteTargetId = null;
}

function notationFor(id: string) {
  if (id === phrasesStore.takeId) return hasPlayableCode.value ? currentCode.value : "";
  const phrase = phrasesStore.findPhrase(id);
  if (!phrase?.notes.length) return "";
  const { bpm, key, mode, instrument, shape } = phrase.context;
  return logNotesToStrudel(phrase.notes as unknown as LogNote[], {
    bpm,
    sourceBpm: bpm,
    notationType: "relative",
    scaleKey: key,
    scaleMode: mode,
    scaleOctave: keyboardStore.keyboardConfig.mainOctave,
    patternDurationMs: phrase.duration,
    sound: toStrudelSound(instrument ?? "sine"),
    shape,
  });
}

/**
 * The name a link carries: one you gave it, or its source's. "Take 7" is only
 * a number in your own book, so an unnamed take travels without one.
 */
function sharedName(phrase: Phrase) {
  const sourceId = phrase.id === phrasesStore.takeId
    ? untouchedCopySource(phrasesStore.book, phrasesStore.isTakeTouched)
    : undefined;
  const libraryName = phrasesStore.book.libraryNames[sourceId ?? phrase.id];
  if (libraryName) return libraryName;
  if (phrase.name) return phrase.name;
  const lineage = phrase.derivedFrom;
  if (!lineage || lineage.named === false) return undefined;
  return phrasesStore.book.libraryNames[lineage.id]
    ?? phrasesStore.findPhrase(lineage.id)?.name ?? lineage.name;
}

function shareTitle(name: string | undefined) {
  return name ?? "A phrase on EmotiTone";
}

/** Changes whenever the link a phrase would make changes. */
function shareSignature(phrase: Phrase) {
  const last = phrase.notes[phrase.notes.length - 1];
  return JSON.stringify([
    sharedName(phrase), phrase.notes.length, phrase.duration, last?.id, last?.releaseTime, phrase.context,
  ]);
}

// Links are built ahead of the tap: building one is async (compression), and
// a browser may only open the share sheet or write the clipboard while the
// tap that asked for it is still fresh. Safari is strict about that.
const preparedLinks = new Map<string, { signature: string; url: string }>();

async function buildLink(phrase: Phrase) {
  return phraseShareUrl({ ...phrase, name: sharedName(phrase) }, `${window.location.origin}/`);
}

/** Strips either side of the desk: the only ones whose buttons are in reach. */
const PREPARED_REACH = 3;

watch(
  () => {
    const items = reelItems.value;
    const desk = Math.max(0, items.findIndex((item) => item.id === deskItemId.value));
    return items.slice(Math.max(0, desk - PREPARED_REACH), desk + PREPARED_REACH + 1);
  },
  (nearDesk) => prepareLinks(nearDesk.map((item) => item.id)),
  { immediate: true },
);

function prepareLinks(ids: string[]) {
  const entries = ids
    .map((id) => phrasesStore.findPhrase(id))
    .filter((phrase): phrase is Phrase => Boolean(phrase?.notes.length))
    .map((phrase) => ({ phrase, signature: shareSignature(phrase) }));
  const keep = new Set(entries.map((entry) => entry.phrase.id));
  for (const id of preparedLinks.keys()) if (!keep.has(id)) preparedLinks.delete(id);
  for (const { phrase, signature } of entries) {
    if (preparedLinks.get(phrase.id)?.signature === signature) continue;
    void buildLink(phrase).then((url) => {
      // A newer edit may have landed while this one compressed.
      if (shareSignature(phrase) === signature) preparedLinks.set(phrase.id, { signature, url });
    }).catch(() => {
      // Precomputation is silent; a tap reports an unsupported phrase.
      if (shareSignature(phrase) === signature) preparedLinks.delete(phrase.id);
    });
  }
}

function showLinkCopied(id: string) {
  linkCopiedId.value = id;
  clearTimeout(linkTimer);
  linkTimer = setTimeout(() => {
    if (linkCopiedId.value === id) linkCopiedId.value = null;
  }, 1500);
}

async function sharePhrase(id: string) {
  const phrase = phrasesStore.findPhrase(id);
  if (!phrase?.notes.length) return;
  const request = ++shareRequest;
  // Retire the previous URL and any pending clipboard feedback before
  // compression. A successful native share has no notice to replace them.
  dismissSharedPhraseNotice();
  linkCopiedId.value = null;
  const title = shareTitle(sharedName(phrase));
  const prepared = preparedLinks.get(id);
  let url: string;
  try {
    // No await on a cache hit, so the tap is still fresh.
    url = prepared?.signature === shareSignature(phrase) ? prepared.url : await buildLink(phrase);
  } catch {
    if (request === shareRequest) {
      announceSharedPhrase("This phrase could not be shared as a link. It may be too large.");
    }
    return;
  }
  // An older compression must not overwrite a newer copy or open a share sheet.
  if (request !== shareRequest) return;
  if (useShareSheet.value) {
    try {
      await navigator.share({ title, url });
      return;
    } catch (error) {
      if (request !== shareRequest) return;
      if (error && typeof error === "object" && "name" in error && error.name === "AbortError") {
        announceSharedPhrase("Sharing cancelled.");
        return;
      }
    }
  }
  if (await copyPhraseLink(url) && request === shareRequest) showLinkCopied(id);
}

function openInStrudel(id: string) {
  const source = notationFor(id);
  if (!source) return;
  window.open(strudelUrl(source), "_blank", "noopener,noreferrer");
}
</script>

<style scoped>
.phrase-shelf {
  position: relative;
  width: 100%;
  min-width: 0;
}

/* An Edge Notice on the right edge, anchored to the deck's top edge and
   lifted clear of the reel's resting stack and the drawer handle's --hit-min
   touch, so it covers only Stage. The line sizes to its words; the left edge
   stays the dials'. */
.phrase-shelf__notice {
  position: absolute;
  z-index: 4;
  bottom: calc(100% + var(--hit-min));
  right: var(--s-5);
  max-inline-size: calc(100% - var(--hit-min) - var(--s-3) - var(--s-4) - var(--s-5));
}
</style>
