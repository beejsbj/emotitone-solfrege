export type VoiceAttack = (
  isCancelled: () => boolean,
) => Promise<string | null>;

interface VoiceGroup {
  /** Once released, late voice ids must use the same lift or cancellation. */
  finishVoice?: (voiceId: string) => void | Promise<void>;
  settled: boolean;
  resolvedVoiceIds: Set<string>;
  completion: Promise<string[]>;
}

export interface VoiceGroupLifecycle {
  attack(ownerId: string, voices: readonly VoiceAttack[]): Promise<string[]>;
  release(ownerId: string, cancel?: boolean): void;
  releaseAll(): void;
  hasOwner(ownerId: string): boolean;
}

/**
 * Gives every input owner its own independently articulated audio voices.
 * Duplicate/unison pitches are intentionally not coalesced: releasing one
 * contact can never silence a second contact that happens to share its pitch.
 */
export function createVoiceGroupLifecycle(
  releaseVoice: (voiceId: string, cancel?: boolean) => void | Promise<void>,
  onAttackError: (error: unknown) => void = () => undefined,
): VoiceGroupLifecycle {
  const groups = new Map<string, VoiceGroup>();

  function attack(ownerId: string, voices: readonly VoiceAttack[]) {
    const existing = groups.get(ownerId);
    if (existing && !existing.finishVoice) return existing.completion;

    const group: VoiceGroup = {
      settled: false,
      resolvedVoiceIds: new Set(),
      completion: Promise.resolve([]),
    };
    groups.set(ownerId, group);

    group.completion = Promise.all(voices.map(async (attackVoice) => {
      try {
        const voiceId = await attackVoice(() => Boolean(group.finishVoice));
        if (!voiceId) return null;

        if (group.finishVoice) {
          void group.finishVoice(voiceId);
        } else {
          group.resolvedVoiceIds.add(voiceId);
        }
        return voiceId;
      } catch (error) {
        onAttackError(error);
        return null;
      }
    })).then((voiceIds) => voiceIds.filter((voiceId): voiceId is string => Boolean(voiceId)))
      .finally(() => {
        group.settled = true;
        if (group.finishVoice && groups.get(ownerId) === group) {
          groups.delete(ownerId);
        }
      });

    return group.completion;
  }

  function release(ownerId: string, cancel = false) {
    const group = groups.get(ownerId);
    if (!group || group.finishVoice) return;

    group.finishVoice = cancel ? (id) => releaseVoice(id, true) : releaseVoice;
    for (const voiceId of group.resolvedVoiceIds) void group.finishVoice(voiceId);
    group.resolvedVoiceIds.clear();
    if (group.settled && groups.get(ownerId) === group) {
      groups.delete(ownerId);
    }
  }

  function releaseAll() {
    for (const ownerId of Array.from(groups.keys())) {
      release(ownerId);
    }
  }

  return {
    attack,
    release,
    releaseAll,
    hasOwner: (ownerId) => groups.has(ownerId) && !groups.get(ownerId)?.finishVoice,
  };
}
