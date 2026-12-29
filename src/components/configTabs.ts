import { STAGE_CONTROL_GROUPS } from "@/services/stageAppearance";
import MidiPermissionIcon from "./MidiPermissionIcon.vue";

const GLOBAL_TAB = {
  value: "global",
  label: "Global",
  shortLabel: "Global",
};

const STAGE_TAB = {
  value: "stage",
  label: "Stage",
  shortLabel: "Stage",
};

export const STAGE_DETAIL_TABS = [
  {
    value: "scope",
    label: "Scope",
    shortLabel: "Scope",
    description: "Shape the primary musical body and raw-waveform surface.",
    groups: [STAGE_CONTROL_GROUPS[0]],
  },
  {
    value: "bodies",
    label: "Note Bodies",
    shortLabel: "Bodies",
    description: "Tune the Circle-of-Fifths bodies and how simultaneous notes join.",
    groups: [STAGE_CONTROL_GROUPS[1]],
  },
  {
    value: "relations",
    label: "Relations",
    shortLabel: "Relations",
    description: "Choose what the Stage explains about simultaneous notes.",
    groups: [STAGE_CONTROL_GROUPS[4]],
  },
  {
    value: "layers",
    label: "Layers",
    shortLabel: "Layers",
    description: "Balance atmosphere and pitch strings.",
    groups: [
      STAGE_CONTROL_GROUPS[2],
      STAGE_CONTROL_GROUPS[3],
    ],
  },
];

const DECK_TAB = {
  value: "deck",
  label: "Deck",
  shortLabel: "Deck",
};

export const MIDI_TAB = {
  value: "midi",
  label: "MIDI",
  shortLabel: "MIDI",
  icon: MidiPermissionIcon,
};

export const CONFIG_TABS = [
  GLOBAL_TAB,
  STAGE_TAB,
  ...STAGE_DETAIL_TABS,
  DECK_TAB,
  MIDI_TAB,
];
