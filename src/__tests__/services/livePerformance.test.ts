import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { LiveRendererCallbacks, LiveVoiceEvent } from '@/audio/liveRenderer'

let listener: LiveRendererCallbacks
vi.mock('@/services/livePlayback', () => ({ subscribeLivePlayback: (next: LiveRendererCallbacks) => {
  listener = next
  return vi.fn()
} }))
import { createLivePerformance } from '@/services/livePerformance'
import { MAX_AUDIO_VOICES } from '@/audio/voicePolicy'
import { LiveAudioCore } from '@/audio/live/core'
import type { LiveResponse } from '@/audio/live/types'

const config = { style: 'repeat' as const, bpm: 120, rate: 16 as const }
const event = (ownerId: string, phase: 'attack' | 'release', at: number, pitch = 60): LiveVoiceEvent => ({
  ownerId, phase, at, pitch, noteId: 'voice', instrumentId: 'piano', style: 'repeat',
})
function setup() {
  const callbacks = { now: () => 1, onEvent: vi.fn(), onMirror: vi.fn(), onOwnerClosed: vi.fn(), onError: vi.fn(), onExpression: vi.fn(), onGainExpression: vi.fn() }
  const renderer = { setPitchBend: vi.fn(), setGain: vi.fn(), configure: vi.fn(), press: vi.fn(), release: vi.fn(), clear: vi.fn(), dispose: vi.fn(), forget: vi.fn() }
  const performance = createLivePerformance(callbacks)
  performance.press('hand', [{ instrumentId: 'piano', pitch: 60 }], { label: 'first' }, renderer, config)
  return { performance, renderer, callbacks }
}
beforeEach(() => vi.clearAllMocks())

describe('prepared performance MIDI ownership', () => {
  it('routes expression only to a held owner and records active or delayed note onsets', () => {
    const { performance, renderer, callbacks } = setup()
    expect(performance.setPitchBend('unknown', 20)).toBe(false)
    expect(performance.setPitchBend('hand', NaN)).toBe(false)
    expect(performance.setPitchBend('hand', 80)).toBe(true)
    expect(renderer.setPitchBend).toHaveBeenLastCalledWith('hand', 50)
    expect(callbacks.onExpression).not.toHaveBeenCalled()
    listener.onEvent(event('hand', 'attack', .9))
    expect(callbacks.onExpression).toHaveBeenLastCalledWith('voice', 50, 1)
    performance.setPitchBend('hand', -20)
    expect(callbacks.onExpression).toHaveBeenLastCalledWith('voice', -20, 1)
    performance.release('hand')
    expect(performance.setPitchBend('hand', 0)).toBe(false)
    expect(renderer.setPitchBend).toHaveBeenCalledTimes(2)
  })

  it('bounds gain, records it for delayed attacks, and does nothing for unsupported renderers', () => {
    const { performance, renderer, callbacks } = setup()
    expect(performance.setGain('unknown', 1)).toBe(false)
    expect(performance.setGain('hand', NaN)).toBe(false)
    expect(performance.setGain('hand', 2)).toBe(true)
    expect(renderer.setGain).toHaveBeenLastCalledWith('hand', 1.75)
    listener.onEvent(event('hand', 'attack', .9))
    expect(callbacks.onGainExpression).toHaveBeenLastCalledWith('voice', 1.75, 1)
    performance.release('hand')
    expect(performance.setGain('hand', 1)).toBe(false)

    const fallback = { ...renderer, setGain: undefined }
    performance.press('fallback', [{ instrumentId: 'piano', pitch: 62 }], {}, fallback, config)
    expect(performance.setGain('fallback', .5)).toBe(false)
    listener.onEvent(event('fallback', 'attack', 2, 62))
    expect(callbacks.onGainExpression).toHaveBeenCalledTimes(1)
  })

  it('records shared-voice handoff and later gestures without changing lifecycle ownership', () => {
    const { performance, renderer, callbacks } = setup()
    performance.press('second', [{ instrumentId: 'piano', pitch: 60 }], { label: 'second' }, renderer, config)
    listener.onEvent(event('hand', 'attack', .9))
    performance.setPitchBend('hand', 40)
    performance.setGain('hand', .25)
    performance.setPitchBend('second', -30)
    performance.setGain('second', 1.5)
    expect(callbacks.onExpression).toHaveBeenCalledTimes(1)
    expect(callbacks.onGainExpression).toHaveBeenCalledTimes(1)
    performance.release('hand')
    listener.onExpressionOwner?.({ noteId: 'voice', ownerId: 'second', at: 1, cents: -30, gain: 1.5 })
    expect(callbacks.onExpression).toHaveBeenLastCalledWith('voice', -30, 1)
    expect(callbacks.onGainExpression).toHaveBeenLastCalledWith('voice', 1.5, 1)
    performance.setPitchBend('second', 20)
    performance.setGain('second', .5)
    expect(callbacks.onExpression).toHaveBeenLastCalledWith('voice', 20, 1)
    expect(callbacks.onGainExpression).toHaveBeenLastCalledWith('voice', .5, 1)
    listener.onEvent(event('hand', 'release', 1.1))
    expect(callbacks.onEvent.mock.calls.map(([next, metadata]) => [next.phase, metadata.label])).toEqual([
      ['attack', 'first'], ['release', 'first'],
    ])
    expect(performance.isActive('voice')).toBe(false)
  })

  it('keeps the audio handoff state separate from a later queued gesture', () => {
    const { performance, renderer, callbacks } = setup()
    performance.press('second', [{ instrumentId: 'piano', pitch: 60 }], {}, renderer, config)
    listener.onEvent(event('hand', 'attack', .9))
    performance.setPitchBend('second', -30)
    performance.setGain('second', 1.5)
    listener.onExpressionOwner?.({ noteId: 'voice', ownerId: 'second', at: .95, cents: 0, gain: 1 })
    expect(callbacks.onExpression.mock.calls.map(([noteId, cents, at]) => [noteId, cents, at])).toEqual([
      ['voice', 0, .95], ['voice', -30, 1],
    ])
    expect(callbacks.onGainExpression.mock.calls.map(([noteId, gain, at]) => [noteId, gain, at])).toEqual([
      ['voice', 1, .95], ['voice', 1.5, 1],
    ])
  })

  it('replays queued gestures even when their clock does not exceed the handoff frame', () => {
    const { performance, renderer, callbacks } = setup()
    performance.press('second', [{ instrumentId: 'piano', pitch: 60 }], {}, renderer, config)
    listener.onEvent(event('hand', 'attack', .9))
    performance.setPitchBend('second', -30)
    performance.setGain('second', 1.5)
    listener.onExpressionOwner?.({ noteId: 'voice', ownerId: 'second', at: 1.05, cents: 0, gain: 1 })
    expect(callbacks.onExpression.mock.calls.map(([, cents, at]) => [cents, at])).toEqual([
      [0, 1.05], [-30, 1.05],
    ])
    expect(callbacks.onGainExpression.mock.calls.map(([, gain, at]) => [gain, at])).toEqual([
      [1, 1.05], [1.5, 1.05],
    ])
  })

  it('keeps late sample and handoff timestamps ordered while retaining each reversal', () => {
    const { performance, renderer, callbacks } = setup()
    performance.press('second', [{ instrumentId: 'piano', pitch: 60 }], {}, renderer, config)
    listener.onEvent(event('hand', 'attack', .9))
    performance.setPitchBend('hand', 30, 1.1)
    performance.setGain('hand', 1.5, 1.1)
    performance.setPitchBend('hand', -30, 1.05)
    performance.setGain('hand', .5, 1.05)
    performance.release('hand')
    performance.setPitchBend('second', 20, 1.02)
    performance.setGain('second', 1.25, 1.02)
    listener.onExpressionOwner?.({ noteId: 'voice', ownerId: 'second', at: 1, cents: 0, gain: 1 })
    for (const calls of [callbacks.onExpression.mock.calls, callbacks.onGainExpression.mock.calls]) {
      const times = calls.map(([, , at]) => at as number)
      expect(times).toEqual([...times].sort((a, b) => a - b))
      expect(new Set(times).size).toBe(times.length)
    }
    expect(callbacks.onExpression.mock.calls.map(([, value]) => value)).toEqual([30, -30, 0, 20])
    expect(callbacks.onGainExpression.mock.calls.map(([, value]) => value)).toEqual([1.5, .5, 1, 1.25])
  })

  it('does not replay a completed MIDI plan when stalled audio lifecycle callbacks arrive', () => {
    const { callbacks } = setup()
    const attack = event('hand', 'attack', .125), release = event('hand', 'release', .225)
    listener.onPlan!([attack, release])
    // MIDI has already delivered both timestamps while the main thread was blocked.
    listener.onEvent(attack)
    listener.onPlan!([release])
    listener.onEvent(release)
    listener.onPlan!([])
    expect(callbacks.onMirror.mock.calls.map(([next, , phase]) => [phase, next.at])).toEqual([
      ['attack', .125], ['release', .225],
    ])
    expect(callbacks.onEvent.mock.calls.map(([next]) => next)).toEqual([attack, release])
  })

  it.each(['batch', 'separate'])('mirrors only admitted live attacks in a same-frame %s burst', input => {
    const { callbacks, performance, renderer } = setup()
    const core = new LiveAudioCore(48000, message => {
      if (message.type === 'event') listener.onEvent(message.event)
      else if (message.type === 'plan') listener.onPlan!(message.events)
    })
    core.command({ type: 'prepare', requestId: 1, instrument: {
      kind: 'oscillator', instrumentId: 'piano', waveform: 'sine', gain: .01, attack: 0, decay: 0, sustain: 1, release: .03,
    } }, 0)
    const notes = Array.from({ length: MAX_AUDIO_VOICES + 1 }, (_, i) => ({ instrumentId: 'piano', pitch: 30 + i }))
    if (input === 'batch') core.command({ type: 'press', ownerId: 'hand', notes }, 0)
    else for (const note of notes) {
      const ownerId = 'key-' + note.pitch
      performance.press(ownerId, [note], {}, renderer, { ...config, style: 'together' })
      core.command({ type: 'press', ownerId, notes: [note] }, 0)
    }
    const output = [new Float32Array(128), new Float32Array(128)]
    core.render(output, 0)
    const played = callbacks.onEvent.mock.calls.filter(([note]) => note.phase === 'attack').map(([note]) => note.pitch)
    expect(played).toEqual(notes.slice(1).map(note => note.pitch))
    expect(output[0].some(sample => sample !== 0)).toBe(true)
    expect(callbacks.onMirror.mock.calls.map(([note, , phase]) => [note.pitch, phase, note.at]))
      .toEqual(played.map(pitch => [pitch, 'attack', 0]))
  })

  function repeatMirror() {
    const { callbacks, performance, renderer } = setup()
    const core = new LiveAudioCore(1000, message => {
      if (message.type === 'event') listener.onEvent(message.event)
      else if (message.type === 'plan') listener.onPlan!(message.events)
    })
    core.command({ type: 'prepare', requestId: 1, instrument: {
      kind: 'oscillator', instrumentId: 'piano', waveform: 'sine', gain: .01, attack: 0, decay: 0, sustain: 1, release: .03,
    } }, 0)
    core.command({ type: 'configure', config }, 0)
    return { core, callbacks, performance, renderer }
  }

  it('submits the first admitted Repeat before its next turn even if delivery stalls', () => {
    const { core, callbacks } = repeatMirror()
    core.command({ type: 'press', ownerId: 'hand', notes: [{ instrumentId: 'piano', pitch: 60 }] }, 0)
    core.render([new Float32Array(1)], 0)
    expect(callbacks.onMirror.mock.calls.map(([note, , phase]) => [note.at, phase])).toEqual([
      [0, 'attack'], [.1, 'release'], [.125, 'attack'], [.225, 'release'],
    ])
  })

  it('keeps announced Repeat survivors when a chord grows on its deadline', () => {
    const { core, callbacks, performance, renderer } = repeatMirror()
    const notes = Array.from({ length: MAX_AUDIO_VOICES }, (_, i) => ({ instrumentId: 'piano', pitch: 30 + i }))
    core.command({ type: 'press', ownerId: 'hand', notes }, 0)
    core.render([new Float32Array(1)], 0)
    core.render([new Float32Array(124)], 1)
    // The 150 ms lookahead has already announced two distinct turns.
    const displaced = callbacks.onMirror.mock.calls.filter(([note, , phase]) =>
      phase === 'attack' && note.pitch === 30 && note.at > 0).map(([note]) => note)
    expect(displaced.map(note => note.at)).toEqual([.125, .25])
    const added = [{ instrumentId: 'piano', pitch: 30 + MAX_AUDIO_VOICES }]
    performance.press('added', added, {}, renderer, config)
    core.command({ type: 'press', ownerId: 'added', notes: added }, 125)
    core.render([new Float32Array(1)], 125)
    const attacks = callbacks.onMirror.mock.calls.filter(([note, , phase]) => phase === 'attack' && note.at === .125)
    expect(attacks).toHaveLength(MAX_AUDIO_VOICES + 1)
    expect(new Set(attacks.map(([note]) => note.noteId)).size).toBe(attacks.length)
    expect(callbacks.onMirror.mock.calls.filter(([, , phase]) => phase === 'cancel').map(([note]) => note.noteId))
      .toEqual(displaced.map(note => note.noteId))
    expect(callbacks.onEvent.mock.calls.filter(([note]) => note.phase === 'attack' && note.at === .125)
      .map(([note]) => note.pitch)).toEqual([...notes.slice(1), ...added].map(note => note.pitch))
  })

  it('does not resubmit a displaced Repeat when two commands revise the same deadline', () => {
    const { core, callbacks, performance, renderer } = repeatMirror()
    const notes = Array.from({ length: MAX_AUDIO_VOICES }, (_, i) => ({ instrumentId: 'piano', pitch: 30 + i }))
    core.command({ type: 'press', ownerId: 'hand', notes }, 0)
    core.render([new Float32Array(50)], 0)
    const original = callbacks.onMirror.mock.calls.find(([note, , phase]) =>
      phase === 'attack' && note.pitch === 30 && note.at === .125)![0]
    const add = (ownerId: string, pitch: number, frame: number) => {
      const extra = [{ instrumentId: 'piano', pitch }]
      performance.press(ownerId, extra, {}, renderer, config)
      core.command({ type: 'press', ownerId, notes: extra }, frame)
    }
    add('extra', 30 + MAX_AUDIO_VOICES, 50)
    core.render([new Float32Array(75)], 50)
    const submissions = () => callbacks.onMirror.mock.calls
      .filter(([note]) => note.noteId === original.noteId).map(([, , phase]) => phase)
    expect(submissions()).toEqual(['attack', 'release', 'cancel'])
    core.command({ type: 'release', ownerId: 'extra', cancel: true }, 125)
    add('replacement', 31 + MAX_AUDIO_VOICES, 125)
    core.render([new Float32Array(1)], 125)
    expect(callbacks.onEvent.mock.calls.filter(([note]) => note.phase === 'attack' && note.at === .125)
      .map(([note]) => note.pitch)).toEqual([...notes.slice(1).map(note => note.pitch), 31 + MAX_AUDIO_VOICES])
    expect(submissions()).toEqual(['attack', 'release', 'cancel'])
  })

  it.each(['displaced', 'surviving'])('waits for admission on a %s Repeat owner handoff at the deadline', outcome => {
    const { core, callbacks, performance, renderer } = repeatMirror()
    const press = (ownerId: string, pitches: number[], frame: number) => {
      const notes = pitches.map(pitch => ({ instrumentId: 'piano', pitch }))
      if (ownerId !== 'hand') performance.press(ownerId, notes, {}, renderer, config)
      core.command({ type: 'press', ownerId, notes }, frame)
    }
    press('hand', [30], 0)
    press('chord', Array.from({ length: MAX_AUDIO_VOICES - 1 }, (_, i) => i + 31), 0)
    press('second', [30], 0)
    core.render([new Float32Array(1)], 0)
    core.render([new Float32Array(124)], 1)
    const prior = callbacks.onMirror.mock.calls.find(([note, , phase]) =>
      phase === 'attack' && note.pitch === 30 && note.at === .125)![0]
    const submissions = () => callbacks.onMirror.mock.calls.filter(([note]) => note.noteId === prior.noteId)
      .map(([note, , phase]) => [note.ownerId, phase])
    const original = [['hand', 'attack'], ['hand', 'release'], ['hand', 'cancel']]
    performance.release('hand')
    core.command({ type: 'release', ownerId: 'hand' }, 125)
    if (outcome === 'displaced') press('extra', [30 + MAX_AUDIO_VOICES], 125)
    expect(submissions()).toEqual(original)
    core.render([new Float32Array(1)], 125)
    const played = callbacks.onEvent.mock.calls.filter(([note]) => note.phase === 'attack' && note.at === .125)
    expect(played).toHaveLength(MAX_AUDIO_VOICES)
    if (outcome === 'displaced') {
      expect(played.some(([note]) => note.pitch === 30)).toBe(false)
      expect(submissions()).toEqual(original)
    } else {
      expect(played[0][0]).toMatchObject({ ownerId: 'second', noteId: prior.noteId, pitch: 30 })
      expect(submissions()).toEqual([...original, ['second', 'attack'], ['second', 'release']])
    }
  })

  it('delivers buffered real worklet lifecycle before snapshots retire elapsed plans', () => {
    const { callbacks } = setup()
    const messages: LiveResponse[] = []
    const core = new LiveAudioCore(1000, message => messages.push(message))
    core.command({ type: 'prepare', requestId: 1, instrument: {
      kind: 'oscillator', instrumentId: 'piano', waveform: 'sine', gain: .3, attack: 0, decay: 0, sustain: 1, release: .03,
    } }, 0)
    core.command({ type: 'configure', config }, 0)
    core.command({ type: 'press', ownerId: 'hand', notes: [{ instrumentId: 'piano', pitch: 60 }] }, 0)
    const deliver = () => {
      for (const message of messages.splice(0)) {
        if (message.type === 'event') listener.onEvent(message.event)
        else if (message.type === 'plan') listener.onPlan!(message.events)
        else if (message.type === 'owner-ended') listener.onOwnerEnded!(message.ownerId)
      }
    }
    deliver()
    // Hold MessagePort delivery across an entire second of render work.
    core.render([new Float32Array(1000)], 0)
    core.command({ type: 'release', ownerId: 'hand' }, 1000)
    deliver()
    const attacks = callbacks.onMirror.mock.calls.filter(([, , phase]) => phase === 'attack').map(([next]) => next.noteId)
    expect(new Set(attacks).size).toBe(attacks.length)
    expect(callbacks.onEvent.mock.calls.filter(([next]) => next.phase === 'attack')).toHaveLength(8)
    expect(callbacks.onEvent.mock.calls.filter(([next]) => next.phase === 'release')).toHaveLength(8)
  })

  it('cancels and republishes both edges when a planned pitch changes without changing its timestamp', () => {
    const { callbacks } = setup()
    listener.onPlan!([event('hand', 'attack', 2), event('hand', 'release', 3)])
    listener.onPlan!([event('hand', 'attack', 2, 64), event('hand', 'release', 3, 64)])
    expect(callbacks.onMirror.mock.calls.map(([next, , phase]) => [phase, next.pitch])).toEqual([
      ['attack', 60], ['release', 60], ['cancel', 60], ['attack', 64], ['release', 64],
    ])
  })

  it('replaces a queued plan when only its velocity changes', () => {
    const { callbacks } = setup()
    const plan = (velocity: number) => [
      { ...event('hand', 'attack', 2), velocity }, { ...event('hand', 'release', 3), velocity },
    ]
    listener.onPlan!(plan(.25))
    listener.onPlan!(plan(.75))
    expect(callbacks.onMirror.mock.calls.map(([next, , phase]) => [phase, next.velocity])).toEqual([
      ['attack', .25], ['release', .25], ['cancel', .25], ['attack', .75], ['release', .75],
    ])
  })

  it('republishes a cancelled plan if the renderer schedules the same note again', () => {
    const { callbacks } = setup()
    const attack = event('hand', 'attack', 2), release = event('hand', 'release', 3)
    listener.onPlan!([attack, release])
    listener.onPlan!([])
    listener.onPlan!([attack, release])
    listener.onEvent(attack)
    listener.onEvent(release)
    expect(callbacks.onMirror.mock.calls.map(([, , phase]) => phase)).toEqual(['attack', 'release', 'cancel', 'attack', 'release'])
  })

  it('reschedules changed attack times and mirrors an earlier actual release once', () => {
    const { callbacks } = setup()
    listener.onPlan!([event('hand', 'attack', 2), event('hand', 'release', 3)])
    listener.onPlan!([event('hand', 'attack', 2.5), event('hand', 'release', 3)])
    listener.onEvent(event('hand', 'attack', 2.5))
    listener.onEvent(event('hand', 'release', 2.75))
    expect(callbacks.onMirror.mock.calls.map(([next, , phase]) => [phase, next.at])).toEqual([
      ['attack', 2], ['release', 3], ['cancel', 1], ['attack', 2.5], ['release', 3], ['release', 2.75],
    ])
  })

  it('cancels both planned edges once on close and ignores the old owner after another press', () => {
    const { callbacks, performance, renderer } = setup()
    listener.onPlan!([event('hand', 'attack', 2), event('hand', 'release', 3)])
    performance.close()
    expect(callbacks.onMirror.mock.calls.map(([, , phase]) => phase)).toEqual(['attack', 'release', 'cancel'])
    performance.press('hand', [{ instrumentId: 'piano', pitch: 64 }], {}, renderer, config)
    const successor = renderer.press.mock.calls.at(-1)![0]
    expect(successor).not.toBe('hand')
    listener.onEvent(event('hand', 'attack', 2))
    listener.onOwnerEnded!('hand')
    expect(callbacks.onEvent).not.toHaveBeenCalled()
    expect(performance.release('hand')).toBe(true)
  })

  it('keeps delayed events and owner retirement attached to the press that created them', () => {
    const { performance, renderer, callbacks } = setup()
    listener.onPlan!([event('hand', 'attack', 2), event('hand', 'release', 3)])
    performance.release('hand')
    performance.press('hand', [{ instrumentId: 'piano', pitch: 64 }], { label: 'second' }, renderer, config)
    const successor = renderer.press.mock.calls.at(-1)![0]
    expect(successor).not.toBe('hand')
    listener.onEvent(event('hand', 'attack', 2))
    listener.onEvent(event('hand', 'release', 3))
    listener.onOwnerEnded!('hand')
    listener.onEvent({ ...event(successor, 'attack', 4, 64), noteId: 'successor' })
    expect(callbacks.onEvent.mock.calls.map(([next, metadata]) => [next.ownerId, metadata.label])).toEqual([
      ['hand', 'first'], ['hand', 'first'], ['hand', 'second'],
    ])
    expect(performance.release('hand')).toBe(true)
    expect(renderer.release).toHaveBeenLastCalledWith(successor)
  })
})
