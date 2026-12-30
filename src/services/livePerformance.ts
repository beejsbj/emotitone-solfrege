import type { LiveConfig, LiveInputNote, LiveRenderer, LiveVoiceEvent } from '@/audio/liveRenderer'
import type { LiveClockBoundary } from '@/services/liveAudioClock'
import { subscribeLivePlayback } from '@/services/livePlayback'

/** Window event carrying each live voice to the MIDI output mirror (useMidiControls). */
export const SCHEDULED_LIVE_MIDI_EVENT = 'scheduled-live-midi-note'

function snapshotEvent(event: LiveVoiceEvent): LiveVoiceEvent {
  return { ...event, articulation: event.articulation ? { ...event.articulation } : undefined }
}

/** Owns prepared live input independently of musical state and renderer choice. */
export function createLivePerformance<T>(callbacks: {
  now(): number
  onEvent(event: LiveVoiceEvent, metadata: T, boundary?: LiveClockBoundary): void
  onExpression?(noteId: string, cents: number, at: number): void
  onGainExpression?(noteId: string, gain: number, at: number): void
  onMirror(event: LiveVoiceEvent, metadata: T, phase: 'attack' | 'release' | 'cancel'): void
  onOwnerClosed(ownerId: string): void
  onError(error: Error): void
  onLoadError?(instrumentId: string, reason: string): void
}) {
  const owners = new Map<string, { ownerId: string; metadata: T; renderer: LiveRenderer; held: boolean;
    cents?: number; expressionAt?: number; gain?: number; gainExpressionAt?: number }>()
  const currentOwners = new Map<string, string>()
  let ownerSerial = 0
  let closed = false
  const active = new Map<string, LiveVoiceEvent>()
  const expressionOwners = new Map<string, string>()
  const pitchTimes = new Map<string, number>()
  const gainTimes = new Map<string, number>()
  function publishExpression(noteId: string, cents: number, at: number) {
    const previous = pitchTimes.get(noteId)
    const orderedAt = previous !== undefined && at < previous ? previous + .000001 : at
    pitchTimes.set(noteId, orderedAt)
    callbacks.onExpression?.(noteId, cents, orderedAt)
  }
  function publishGain(noteId: string, gain: number, at: number) {
    const previous = gainTimes.get(noteId)
    const orderedAt = previous !== undefined && at < previous ? previous + .000001 : at
    gainTimes.set(noteId, orderedAt)
    callbacks.onGainExpression?.(noteId, gain, orderedAt)
  }
  function orderedOwnerTime(previous: number | undefined, at: number) {
    return previous !== undefined && at < previous ? previous + .000001 : at
  }
  const plans = new Map<string, LiveVoiceEvent>()
  // A plan is already a MIDI submission. Keep its receipt until the matching
  // audio lifecycle arrives, even as newer plan snapshots drop elapsed edges.
  const mirrored = new Map<string, LiveVoiceEvent>()
  const key = (event: LiveVoiceEvent) => `${event.noteId}:${event.phase}`
  const same = (a: LiveVoiceEvent | undefined, b: LiveVoiceEvent) => a?.at === b.at && a.pitch === b.pitch
    && a.velocity === b.velocity && a.instrumentId === b.instrumentId && a.ownerId === b.ownerId && a.style === b.style
  function mirror(event: LiveVoiceEvent, phase = event.phase as 'attack' | 'release' | 'cancel') {
    const owner = owners.get(event.ownerId)
    if (owner) callbacks.onMirror({ ...event, ownerId: owner.ownerId }, owner.metadata, phase)
  }
  function cancel(event: LiveVoiceEvent, at = callbacks.now()) {
    mirror({ ...event, at }, 'cancel')
    mirrored.delete(`${event.noteId}:attack`)
    mirrored.delete(`${event.noteId}:release`)
  }
  function submit(event: LiveVoiceEvent) {
    if (same(mirrored.get(key(event)), event)) return
    mirror(event)
    mirrored.set(key(event), event)
  }
  function close(boundary?: LiveClockBoundary) {
    closed = true
    const at = boundary?.audioTime ?? callbacks.now()
    const cancelled = new Set<string>()
    for (const event of [...plans.values(), ...active.values()]) {
      if (!cancelled.has(event.noteId)) cancel(event, at)
      cancelled.add(event.noteId)
    }
    for (const event of active.values()) {
      const ended = { ...event, phase: 'release' as const, at }
      const owner = owners.get(event.ownerId)
      if (owner) callbacks.onEvent({ ...ended, ownerId: owner.ownerId }, owner.metadata, boundary)
    }
    active.clear()
    expressionOwners.clear()
    pitchTimes.clear()
    gainTimes.clear()
    plans.clear()
    mirrored.clear()
    for (const ownerId of currentOwners.keys()) callbacks.onOwnerClosed(ownerId)
    currentOwners.clear()
    owners.clear()
  }
  const unsubscribe = subscribeLivePlayback({
    onEvent(event) {
      const owner = owners.get(event.ownerId)
      if (!owner) return
      event = snapshotEvent(event)
      submit(event)
      plans.delete(key(event))
      if (event.phase === 'attack') {
        active.set(event.noteId, event)
        expressionOwners.set(event.noteId, event.ownerId)
      }
      else {
        active.delete(event.noteId)
        expressionOwners.delete(event.noteId)
        pitchTimes.delete(event.noteId)
        gainTimes.delete(event.noteId)
        mirrored.delete(`${event.noteId}:attack`)
        mirrored.delete(`${event.noteId}:release`)
      }
      callbacks.onEvent({ ...event, ownerId: owner.ownerId }, owner.metadata)
      if (event.phase === 'attack' && owner.cents) {
        publishExpression(event.noteId, owner.cents, Math.max(event.at, owner.expressionAt ?? event.at))
      }
      if (event.phase === 'attack' && owner.gain !== undefined && owner.gain !== 1) {
        publishGain(event.noteId, owner.gain, Math.max(event.at, owner.gainExpressionAt ?? event.at))
      }
    },
    onPlan(events) {
      const next = new Map(events.filter(event => owners.has(event.ownerId))
        .map(event => [key(event), snapshotEvent(event)]))
      for (const [id, old] of plans) {
        // Both renderers deliver elapsed lifecycle before the snapshot that
        // drops it (the worklet uses one FIFO port). A missing, still-inactive
        // attack therefore represents cancellation, even after a UI stall.
        if (old.phase === 'attack' && !active.has(old.noteId) && (!next.has(id) || !same(old, next.get(id)!))) {
          cancel(old)
        }
      }
      for (const event of next.values()) submit(event)
      plans.clear()
      next.forEach((event, id) => plans.set(id, event))
    },
    onExpressionOwner(change) {
      const event = active.get(change.noteId)
      const owner = owners.get(change.ownerId)
      if (!event || !owner) return
      expressionOwners.set(change.noteId, change.ownerId)
      const expressionAt = Math.max(event.at, change.at)
      publishExpression(change.noteId, change.cents, expressionAt)
      publishGain(change.noteId, change.gain, expressionAt)
      // A gesture posted after release can be queued behind the handoff even
      // when the two clocks report the same time. Different values prove the
      // worklet snapshot predates it; keep recording timestamps monotonic.
      if ((owner.cents ?? 0) !== change.cents) {
        publishExpression(change.noteId, owner.cents ?? 0,
          Math.max(expressionAt, owner.expressionAt ?? expressionAt))
      }
      if ((owner.gain ?? 1) !== change.gain) {
        publishGain(change.noteId, owner.gain ?? 1,
          Math.max(expressionAt, owner.gainExpressionAt ?? expressionAt))
      }
    },
    onOwnerEnded(rendererOwnerId) {
      const owner = owners.get(rendererOwnerId)
      if (!owner) return
      owners.delete(rendererOwnerId)
      if (currentOwners.get(owner.ownerId) === rendererOwnerId) currentOwners.delete(owner.ownerId)
      for (const [id, event] of mirrored) if (event.ownerId === rendererOwnerId) mirrored.delete(id)
    },
    onRendererReset() {
      // A context replacement can retire the renderer without an error.
      if (owners.size) close()
    },
    onError(error) { close(); callbacks.onError(error) },
    onLoadError(instrumentId, reason) { callbacks.onLoadError?.(instrumentId, reason) },
  })
  function release(ownerId: string, cancel = false) {
    const rendererOwnerId = currentOwners.get(ownerId)
    const owner = rendererOwnerId === undefined ? undefined : owners.get(rendererOwnerId)
    if (!owner) return false
    owner.held = false
    if (cancel) owner.renderer.release(rendererOwnerId!, true)
    else owner.renderer.release(rendererOwnerId!)
    return true
  }
  /**
   * A stop, not lifted fingers: notes that have not started yet are dropped,
   * including those of touches already let go and waiting for their first note
   * (BJS-597). Each is cancelled by its own renderer owner id, never through the
   * physical id, which a successor may hold.
   */
  function releaseAll() {
    for (const [rendererOwnerId, owner] of owners) {
      owner.held = false
      owner.renderer.release(rendererOwnerId, true)
    }
  }
  return {
    press(ownerId: string, notes: LiveInputNote[], metadata: T, renderer: LiveRenderer, config: LiveConfig) {
      // A reused physical owner can still have delayed events from its last
      // press. Keep that lifetime and metadata separate from its successor.
      const previous = currentOwners.get(ownerId)
      const rendererOwnerId = closed || previous !== undefined || owners.has(ownerId) ? `${ownerId}:performance-${++ownerSerial}` : ownerId
      if (previous !== undefined && owners.get(previous)?.held) release(ownerId)
      // Native renderers can emit synchronously from press/configure.
      owners.set(rendererOwnerId, { ownerId, metadata, renderer, held: true })
      currentOwners.set(ownerId, rendererOwnerId)
      renderer.configure(config)
      renderer.press(rendererOwnerId, notes)
    },
    setPitchBend(ownerId: string, cents: number, at?: number) {
      const rendererOwnerId = currentOwners.get(ownerId)
      const owner = rendererOwnerId === undefined ? undefined : owners.get(rendererOwnerId)
      if (!owner?.held || !owner.renderer.setPitchBend || !Number.isFinite(cents)) return false
      const value = Math.max(-50, Math.min(50, cents))
      if ((owner.cents ?? 0) === value) return true
      owner.cents = value
      owner.expressionAt = orderedOwnerTime(owner.expressionAt,
        at !== undefined && Number.isFinite(at) ? at : callbacks.now())
      owner.renderer.setPitchBend(rendererOwnerId!, value)
      for (const event of active.values()) if (expressionOwners.get(event.noteId) === rendererOwnerId) {
        publishExpression(event.noteId, value, Math.max(event.at, owner.expressionAt))
      }
      return true
    },
    setGain(ownerId: string, gain: number, at?: number) {
      const rendererOwnerId = currentOwners.get(ownerId)
      const owner = rendererOwnerId === undefined ? undefined : owners.get(rendererOwnerId)
      if (!owner?.held || !owner.renderer.setGain || !Number.isFinite(gain)) return false
      const value = Math.max(.25, Math.min(1.75, gain))
      if ((owner.gain ?? 1) === value) return true
      owner.gain = value
      owner.gainExpressionAt = orderedOwnerTime(owner.gainExpressionAt,
        at !== undefined && Number.isFinite(at) ? at : callbacks.now())
      owner.renderer.setGain(rendererOwnerId!, value)
      for (const event of active.values()) if (expressionOwners.get(event.noteId) === rendererOwnerId) {
        publishGain(event.noteId, value, Math.max(event.at, owner.gainExpressionAt))
      }
      return true
    },
    release,
    releaseAll,
    configure(config: Partial<LiveConfig>) {
      new Set([...owners.values()].map(owner => owner.renderer)).forEach(renderer => renderer.configure(config))
    },
    isActive: (noteId: string) => active.has(noteId),
    close,
    dispose() { releaseAll(); close(); unsubscribe() },
  }
}
