import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick, ref } from 'vue'
import { flushPromises } from '@vue/test-utils'
import { createTestWrapper } from '../../helpers/test-utils'
import InstrumentSelector from '@/components/InstrumentSelector.vue'
import InstrumentPickerPage from '@/style-guide/InstrumentPickerPage.vue'
import { useInstrumentStore } from '@/stores/instrument'
import { ensureSoundfontCatalog } from '@/services/audioEngine'
import Knob from '@/components/primatives/Knob/index.vue'
import instrumentSelectorSource from '@/components/InstrumentSelector.vue?raw'

const instrumentStore = vi.hoisted(() => {
  const readySounds = new Set<string>(['piano', 'triangle'])
  const store = {
    readySounds,
    currentInstrument: 'piano',
    warmingInstrument: null as string | null,
    warmupMessage: 'Samples being downloaded...',
    isInteractionLocked: false,
    lastWarmupError: null as string | null,
    lastWarmupErrorInstrument: null as string | null,
    initializeInstruments: vi.fn().mockResolvedValue(undefined),
    isInstrumentReady: vi.fn((name: string) => readySounds.has(name)),
    isInstrumentWarming: vi.fn((name: string) => store.warmingInstrument === name),
    setInstrument: vi.fn(),
    synthControls: {
      cutoff: 12000,
      resonance: 0,
      attack: 0.003,
      release: 0.12,
      room: 0,
      delay: 0,
    },
    setSynthControl: vi.fn(),
    resetSynthControls: vi.fn(),
  }

  return store
})

const getRegisteredSounds = vi.hoisted(() => vi.fn(() => ['triangle', 'gm_trumpet', 'vibraphone', 'piano']))

vi.mock('@/stores/instrument', () => ({
  useInstrumentStore: vi.fn(() => instrumentStore),
}))

vi.mock('@/services/audioEngine', () => ({
  getRegisteredSounds,
  ensureSoundfontCatalog: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('./../../components/OverlayPanelShell.vue', () => ({
  default: {
    props: ['width', 'height', 'maxHeight', 'bodyClass'],
    template: `
      <section data-testid="overlay-panel-shell">
        <header data-testid="overlay-panel-header"><slot name="header" /></header>
        <div data-testid="overlay-panel-toolbar"><slot name="toolbar" /></div>
        <div data-testid="overlay-panel-body"><slot /></div>
        <footer data-testid="overlay-panel-footer"><slot name="footer" /></footer>
      </section>
    `,
  },
}))

vi.mock('@/components/OverlayPanelShell.vue', () => ({
  default: {
    props: ['width', 'height', 'maxHeight', 'bodyClass'],
    template: `
      <section data-testid="overlay-panel-shell">
        <header data-testid="overlay-panel-header"><slot name="header" /></header>
        <div data-testid="overlay-panel-toolbar"><slot name="toolbar" /></div>
        <div data-testid="overlay-panel-body"><slot /></div>
        <footer data-testid="overlay-panel-footer"><slot name="footer" /></footer>
      </section>
    `,
  },
}))

vi.mock('@/components/TopDrawer.vue', () => ({
  default: {
    props: ['anchor', 'handleLabel', 'handleTestId', 'ariaLabel'],
    template: `
      <div data-testid="top-drawer">
        <div data-testid="top-drawer-trigger">
          <button :data-testid="handleTestId" :aria-label="ariaLabel"><slot name="icon" />{{ handleLabel }}</button>
        </div>
        <div data-testid="top-drawer-panel">
          <slot name="panel" :close="close" :open="open" :toggle="open" :is-open="true" />
        </div>
      </div>
    `,
    setup(_props: unknown, { expose }: { expose: (value: object) => void }) {
      const showPanel = ref(true)
      const openSession = ref(1)
      const open = () => {
        showPanel.value = true
        openSession.value += 1
      }
      const close = () => {
        showPanel.value = false
      }
      expose({ showPanel, openSession, open, close })
      return {
        open,
        close,
      }
    },
  },
}))

vi.mock('lucide-vue-next', () => ({
  Anvil: { template: '<svg data-testid="anvil-icon"></svg>' },
  Piano: { template: '<svg data-testid="piano-icon"></svg>' },
  Guitar: { template: '<svg data-testid="guitar-icon"></svg>' },
  Drum: { template: '<svg data-testid="drum-icon"></svg>' },
  Bell: { template: '<svg data-testid="bell-icon"></svg>' },
  Bird: { template: '<svg data-testid="bird-icon"></svg>' },
  Bug: { template: '<svg data-testid="bug-icon"></svg>' },
  Bus: { template: '<svg data-testid="bus-icon"></svg>' },
  Church: { template: '<svg data-testid="church-icon"></svg>' },
  CloudRain: { template: '<svg data-testid="rain-icon"></svg>' },
  Crosshair: { template: '<svg data-testid="crosshair-icon"></svg>' },
  Hand: { template: '<svg data-testid="hand-icon"></svg>' },
  MicVocal: { template: '<svg data-testid="vocal-icon"></svg>' },
  Music2: { template: '<svg data-testid="strings-icon"></svg>' },
  Phone: { template: '<svg data-testid="phone-icon"></svg>' },
  Plane: { template: '<svg data-testid="plane-icon"></svg>' },
  Rocket: { template: '<svg data-testid="rocket-icon"></svg>' },
  Siren: { template: '<svg data-testid="siren-icon"></svg>' },
  Sparkles: { template: '<svg data-testid="sparkles-icon"></svg>' },
  TrainFront: { template: '<svg data-testid="train-icon"></svg>' },
  Waves: { template: '<svg data-testid="waves-icon"></svg>' },
  Wind: { template: '<svg data-testid="wind-icon"></svg>' },
  Wine: { template: '<svg data-testid="wine-icon"></svg>' },
  AudioWaveform: { template: '<svg data-testid="waveform-icon"></svg>' },
  Search: { template: '<svg data-testid="search-icon"></svg>' },
  RotateCcw: { template: '<svg data-testid="reset-icon"></svg>' },
  X: { template: '<svg data-testid="close-icon"></svg>' },
}))

function createDeferred() {
  let resolve!: () => void
  const promise = new Promise<void>((res) => {
    resolve = res
  })

  return { promise, resolve }
}

async function mountSelector(props: Record<string, unknown> = {}) {
  const wrapper = createTestWrapper(InstrumentSelector, { props })
  await flushPromises()
  await nextTick()
  return wrapper
}

describe('InstrumentSelector.vue', () => {
  let wrapper: ReturnType<typeof createTestWrapper> | null = null

  beforeEach(() => {
    vi.clearAllMocks()
    instrumentStore.readySounds.clear()
    instrumentStore.readySounds.add('piano')
    instrumentStore.readySounds.add('triangle')
    instrumentStore.currentInstrument = 'piano'
    instrumentStore.warmingInstrument = null
    instrumentStore.warmupMessage = 'Samples being downloaded...'
    instrumentStore.isInteractionLocked = false
    instrumentStore.lastWarmupError = null
    instrumentStore.lastWarmupErrorInstrument = null
    instrumentStore.initializeInstruments.mockResolvedValue(undefined)
    instrumentStore.setInstrument.mockImplementation(async (name: string) => {
      instrumentStore.currentInstrument = name
      instrumentStore.readySounds.add(name)
      return { status: 'ready', instrument: name }
    })
    getRegisteredSounds.mockReturnValue(['triangle', 'gm_trumpet', 'vibraphone', 'piano'])
  })

  afterEach(() => {
    wrapper?.unmount()
    wrapper = null
  })

  it('updates handle identity with specific family icons and a generic sound fallback', async () => {
    wrapper = await mountSelector({ currentInstrument: 'piano' })
    const handle = () => wrapper!.get('[data-testid="instrument-selector-trigger"]')
    expect(handle().find('[data-testid="piano-icon"]').exists()).toBe(true)

    await wrapper.setProps({ currentInstrument: 'gm_acoustic_guitar_nylon' })
    expect(handle().find('[data-testid="guitar-icon"]').exists()).toBe(true)
    expect(handle().find('[data-testid="piano-icon"]').exists()).toBe(false)

    await wrapper.setProps({ currentInstrument: 'gm_taiko_drum' })
    expect(handle().find('[data-testid="drum-icon"]').exists()).toBe(true)

    for (const [instrument, iconTestId] of [
      ['gm_violin', 'strings-icon'],
      ['gm_bassoon', 'wind-icon'],
      ['gm_synth_bass_1', 'waveform-icon'],
      ['triangle', 'waveform-icon'],
      ['folkharp', 'strings-icon'],
      ['gm_electric_bass_finger', 'guitar-icon'],
      ['bassdrum1', 'drum-icon'],
      ['handbells', 'bell-icon'],
      ['trainwhistle', 'train-icon'],
      ['crow', 'bird-icon'],
      ['oceandrum', 'drum-icon'],
      ['triangles', 'bell-icon'],
      ['vibraslap', 'drum-icon'],
      ['marktrees', 'bell-icon'],
      ['dhin', 'drum-icon'],
      ['custom_sample', 'waveform-icon'],
    ]) {
      await wrapper.setProps({ currentInstrument: instrument })
      expect(handle().find(`[data-testid="${iconTestId}"]`).exists()).toBe(true)
      expect(handle().text()).toBe(instrument.replace(/^gm_/, ''))
    }

    await wrapper.setProps({ currentInstrument: 'gm_epiano1' })
    expect(handle().find('[data-testid="piano-icon"]').exists()).toBe(true)
  })

  it('loads registered sounds and opens the selected instrument bank without an All tab', async () => {
    wrapper = await mountSelector()

    expect(instrumentStore.initializeInstruments).toHaveBeenCalledTimes(1)
    expect(getRegisteredSounds).toHaveBeenCalledTimes(1)
    expect(wrapper.find('[data-testid="instrument-search"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="instrument-selector-trigger"]').text()).toContain('piano')
    expect(wrapper.text()).toContain('Keyboards')
    expect(wrapper.text()).toContain('Mallets')
    expect(wrapper.text()).toContain('Synths')
    expect(wrapper.find('[data-testid="instrument-tab-all"]').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('All Sounds')
    expect(wrapper.get('[data-testid="instrument-tab-keyboards"]').attributes('aria-selected')).toBe('true')
    expect(wrapper.find('[data-testid="instrument-option-piano"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="instrument-option-gm_trumpet"]').exists()).toBe(false)

    const header = wrapper.get('[data-testid="overlay-panel-header"]')
    expect(header.get('.overlay-panel-header__title').text()).toBe('Sounds')
    expect(header.get('.overlay-panel-header__context').text()).toBe('Keyboards')
    expect(header.get('.overlay-panel-header__title').classes()).toContain('panel-heading--band')
    expect(header.get('.overlay-panel-header__context').classes()).toContain('panel-heading--tape')
    const groupHeading = wrapper.get('.instrument-group__heading')
    expect(groupHeading.get('.panel-heading--tape').text()).toBe('Keyboards')
    expect(groupHeading.findAll('span')[1].text()).toBe('1')
    expect(header.get('.overlay-panel-header__status').text()).toBe('1')
    expect(header.find('.sticker').exists()).toBe(false)
    expect(wrapper.get('button[aria-label="Close sounds"]').classes()).toContain('paper-button--sm')

    await wrapper.get('[data-testid="instrument-tab-gm"]').trigger('click')
    await nextTick()
    expect(wrapper.text()).toContain('GM Soundfonts')
    expect(wrapper.text()).toContain('trumpet')
  })

  it('moves to the selected instrument bank when that instrument changes externally', async () => {
    wrapper = await mountSelector({ currentInstrument: 'piano' })

    await wrapper.get('[data-testid="instrument-tab-synths"]').trigger('click')
    expect(wrapper.get('[data-testid="instrument-tab-synths"]').attributes('aria-selected')).toBe('true')

    await wrapper.setProps({ currentInstrument: 'gm_trumpet' })

    expect(wrapper.get('[data-testid="instrument-tab-gm"]').attributes('aria-selected')).toBe('true')
    expect(wrapper.find('[data-testid="instrument-option-gm_trumpet"]').exists()).toBe(true)
  })

  it('offers only sounds the worklet can render, even when more are registered', async () => {
    getRegisteredSounds.mockReturnValue([
      'triangle', 'sine', 'square', 'sawtooth', 'sqr', 'saw',
      'supersaw', 'pulse', 'tri', 'sin', 'z_sine', 'z_square', 'z_sawtooth', 'z_triangle',
      'piano', 'kawai', 'steinway',
    ])
    wrapper = await mountSelector({ currentInstrument: 'triangle' })

    await wrapper.get('[data-testid="instrument-tab-synths"]').trigger('click')
    await nextTick()
    const offered = wrapper
      .findAll('[data-testid^="instrument-option-"]')
      .map((choice) => choice.attributes('data-testid')!.replace('instrument-option-', ''))
      .sort()

    expect(offered).toEqual(['saw', 'sawtooth', 'sin', 'sine', 'sqr', 'square', 'tri', 'triangle'])

    await wrapper.get('[data-testid="instrument-tab-keyboards"]').trigger('click')
    await nextTick()
    // The two piano banks over the worklet's memory budget are gone; the rest stay.
    expect(wrapper.findAll('[data-testid^="instrument-option-"]').map((choice) => choice.attributes('data-testid')))
      .toEqual(['instrument-option-piano'])
  })

  it('filters sounds by search query and shows an empty state when nothing matches', async () => {
    wrapper = await mountSelector()

    const search = wrapper.find('[data-testid="instrument-search"]')
    await search.setValue('vib')
    await nextTick()

    expect(wrapper.find('[data-testid="instrument-option-vibraphone"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="instrument-option-piano"]').exists()).toBe(false)

    await search.setValue('zzz')
    await nextTick()

    expect(wrapper.text()).toContain('no matches for "zzz"')
  })

  it('selects a sound through the store in global mode', async () => {
    wrapper = await mountSelector()

    await wrapper.get('[data-testid="instrument-tab-mallets"]').trigger('click')
    await nextTick()
    await wrapper.find('[data-testid="instrument-option-vibraphone"]').trigger('click')

    expect(instrumentStore.setInstrument).toHaveBeenCalledWith('vibraphone')
    expect(wrapper.emitted('select-instrument')).toEqual([['vibraphone']])
    expect(wrapper.emitted('close')).toEqual([[]])
  })

  it('distinguishes cold instruments from ready instruments', async () => {
    wrapper = await mountSelector()

    expect(wrapper.get('[data-testid="instrument-option-piano"] .sticker [data-testid="piano-icon"]').exists()).toBe(true)

    await wrapper.get('[data-testid="instrument-tab-mallets"]').trigger('click')
    await nextTick()
    const coldInstrument = wrapper.get('[data-testid="instrument-option-vibraphone"]')
    expect(coldInstrument.attributes('data-state')).toBe('cold')
    expect(coldInstrument.get('.sticker').classes()).toContain('sticker--outline')
    expect(coldInstrument.get('.sticker').classes()).toContain('sticker--color-ivory')
    expect(coldInstrument.get('[data-testid="bell-icon"]').exists()).toBe(true)

    await wrapper.get('[data-testid="instrument-tab-synths"]').trigger('click')
    await nextTick()
    const readyInstrument = wrapper.get('[data-testid="instrument-option-triangle"]')
    expect(readyInstrument.attributes('data-state')).toBe('ready')
    expect(readyInstrument.get('.sticker').classes()).toContain('sticker--outline')
    expect(readyInstrument.get('.sticker').classes()).toContain('sticker--color-ivory')
    expect(readyInstrument.get('[data-testid="waveform-icon"]').exists()).toBe(true)

    await wrapper.get('[data-testid="instrument-tab-gm"]').trigger('click')
    await nextTick()
    expect(wrapper.get('[data-testid="instrument-option-gm_trumpet"] [data-testid="wind-icon"]').exists()).toBe(true)
    expect(wrapper.findAll('[data-testid^="instrument-option-"] .sticker--badge')).toHaveLength(0)
  })

  it('moves a cold instrument to the front while warming and keeps it ahead once ready', async () => {
    getRegisteredSounds.mockReturnValue(['fmpiano', 'piano1', 'piano'])
    wrapper = await mountSelector({ currentInstrument: 'piano' })

    const orderedChoices = () => wrapper!
      .findAll('[data-testid^="instrument-option-"]')
      .map((choice) => choice.attributes('data-testid'))

    expect(orderedChoices()).toEqual([
      'instrument-option-piano',
      'instrument-option-fmpiano',
      'instrument-option-piano1',
    ])

    instrumentStore.warmingInstrument = 'piano1'
    await wrapper.setProps({ currentInstrument: 'piano1' })

    expect(wrapper.get('[data-testid="instrument-option-piano1"]').attributes('data-state')).toBe('warming')
    expect(orderedChoices()).toEqual([
      'instrument-option-piano1',
      'instrument-option-piano',
      'instrument-option-fmpiano',
    ])

    instrumentStore.warmingInstrument = null
    instrumentStore.readySounds.add('piano1')
    await wrapper.setProps({ currentInstrument: 'piano' })

    expect(wrapper.get('[data-testid="instrument-option-piano1"]').attributes('data-state')).toBe('ready')
    expect(orderedChoices()).toEqual([
      'instrument-option-piano',
      'instrument-option-piano1',
      'instrument-option-fmpiano',
    ])
  })

  it('shows warmup progress without closing the panel early', async () => {
    instrumentStore.currentInstrument = 'vibraphone'
    instrumentStore.warmingInstrument = 'vibraphone'
    instrumentStore.isInteractionLocked = true
    wrapper = await mountSelector()

    const warmingInstrument = wrapper.get('[data-testid="instrument-option-vibraphone"]')

    expect(wrapper.get('[data-testid="instrument-warmup-banner"]').text()).toContain('Samples being downloaded...')
    expect(warmingInstrument.attributes('data-state')).toBe('warming')
    expect(warmingInstrument.attributes('disabled')).toBeDefined()
    expect(warmingInstrument.get('.sticker').classes()).toContain('sticker--fill')
    expect(warmingInstrument.get('.sticker').classes()).toContain('sticker--color-ivory')
    expect(warmingInstrument.get('.sticker').classes()).not.toContain('sticker--badge')
    expect(wrapper.emitted('close')).toBeUndefined()
  })

  it('waits to close until a cold instrument finishes warming', async () => {
    const deferred = createDeferred()
    instrumentStore.setInstrument.mockImplementationOnce(async (name: string) => {
      instrumentStore.currentInstrument = name
      instrumentStore.warmingInstrument = name
      instrumentStore.isInteractionLocked = true
      await deferred.promise
      instrumentStore.readySounds.add(name)
      instrumentStore.warmingInstrument = null
      instrumentStore.isInteractionLocked = false
      return { status: 'ready', instrument: name }
    })
    wrapper = await mountSelector()

    await wrapper.get('[data-testid="instrument-tab-mallets"]').trigger('click')
    await nextTick()
    await wrapper.get('[data-testid="instrument-option-vibraphone"]').trigger('click')
    await nextTick()
    expect(wrapper.emitted('close')).toBeUndefined()

    deferred.resolve()
    await flushPromises()
    expect(wrapper.emitted('close')).toEqual([[]])
  })

  it('keeps the panel open and reports a failed warmup', async () => {
    instrumentStore.setInstrument.mockImplementationOnce(async (name: string) => {
      instrumentStore.currentInstrument = 'piano'
      instrumentStore.lastWarmupErrorInstrument = name
      instrumentStore.lastWarmupError = 'Network down'
      return { status: 'failed', instrument: name, fallback: 'piano' }
    })
    wrapper = await mountSelector()

    await wrapper.get('[data-testid="instrument-tab-mallets"]').trigger('click')
    await nextTick()
    await wrapper.get('[data-testid="instrument-option-vibraphone"]').trigger('click')
    await flushPromises()

    expect(wrapper.emitted('close')).toBeUndefined()
  })

  it('renders the store warmup error inline', async () => {
    instrumentStore.lastWarmupErrorInstrument = 'gm_vibraphone'
    instrumentStore.lastWarmupError = 'Network down'
    wrapper = await mountSelector()

    expect(wrapper.get('[data-testid="instrument-error-banner"]').text()).toContain('Could not load vibraphone')
  })

  it('does not close a newly reopened drawer when an old warmup resolves', async () => {
    const deferred = createDeferred()
    instrumentStore.setInstrument.mockImplementationOnce(async (name: string) => {
      await deferred.promise
      instrumentStore.currentInstrument = name
      instrumentStore.readySounds.add(name)
      return { status: 'ready', instrument: name }
    })
    wrapper = await mountSelector()

    await wrapper.get('[data-testid="instrument-tab-mallets"]').trigger('click')
    await nextTick()
    await wrapper.get('[data-testid="instrument-option-vibraphone"]').trigger('click')
    const drawer = wrapper.getComponent({ name: 'TopDrawer' }).vm as unknown as {
      close: () => void
      open: () => void
    }
    drawer.close()
    drawer.open()
    deferred.resolve()
    await flushPromises()

    expect(wrapper.emitted('close')).toBeUndefined()
  })

  it('uses callback props for per-surface selection flows', async () => {
    const onSelectInstrument = vi.fn()
    const onClose = vi.fn()

    wrapper = await mountSelector({
      currentInstrument: 'triangle',
      onSelectInstrument,
      onClose,
    })

    await wrapper.find('[data-testid="instrument-option-triangle"]').trigger('click')

    expect(onSelectInstrument).toHaveBeenCalledWith('triangle')
    expect(onClose).toHaveBeenCalledTimes(2)
    expect(instrumentStore.setInstrument).not.toHaveBeenCalled()
    expect(wrapper.emitted('select-instrument')).toEqual([['triangle']])
    expect(wrapper.emitted('close')).toEqual([[]])
  })

  it('preserves instrument identity on the handle and highlights the selected sound', async () => {
    wrapper = await mountSelector({
      compact: true,
      currentInstrument: 'triangle',
    })

    const trigger = wrapper.find('[data-testid="instrument-selector-trigger"]')
    const selected = wrapper.find('[data-testid="instrument-option-triangle"]')

    expect(trigger.attributes('aria-label')).toBe('Instrument')
    expect(trigger.text()).toContain('triangle')
    expect(selected.attributes('data-state')).toBe('selected')
    expect(selected.attributes('aria-pressed')).toBe('true')
    expect(selected.get('.sticker').classes()).toContain('sticker--fill')
    expect(selected.get('.sticker').classes()).toContain('sticker--color-ivory')
    expect(selected.get('.sticker').attributes('data-ui-beat-scale')).toBe('')
    expect(wrapper.get('[data-testid="instrument-tab-synths"]').attributes('aria-selected')).toBe('true')
  })

  it('renders footer bank tabs with the shared panel aesthetic structure', async () => {
    wrapper = await mountSelector()

    expect(wrapper.find('[data-testid="overlay-panel-footer"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="instrument-tab-all"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="instrument-tab-keyboards"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="instrument-tab-gm"]').exists()).toBe(true)
  })

  it("offers a leftmost brass Shape tab with six knobs for a non-synth instrument", async () => {
    wrapper = await mountSelector()

    expect(wrapper.findAll('[role="tab"]')[0].attributes('data-testid')).toBe('instrument-tab-shape')
    expect(wrapper.get('[data-testid="instrument-tab-shape"]').attributes('data-tone')).toBe('brass')
    await wrapper.get('[data-testid="instrument-tab-shape"]').trigger('click')
    await nextTick()

    const sculptor = wrapper.find('[data-testid="sound-shape"]')
    expect(sculptor.exists()).toBe(true)
    expect(sculptor.text()).not.toContain('Synth Sculptor')
    const reset = wrapper.get('[data-testid="overlay-panel-header"] [data-testid="shape-reset"]')
    expect(reset.find('[data-testid="reset-icon"]').exists()).toBe(true)
    for (const key of ['cutoff', 'resonance', 'attack', 'release', 'room', 'delay']) {
      expect(sculptor.find(`[data-testid="shape-knob-${key}"]`).exists()).toBe(true)
    }
    expect(sculptor.findAll('.knob-face--brass')).toHaveLength(6)
    expect(sculptor.get('[data-testid="shape-knob-attack"]').text()).toContain('3ms')
    expect(sculptor.get('[data-testid="shape-knob-release"]').text()).toContain('0.12s')
    const knobs = sculptor.findAllComponents(Knob)
    knobs[4].vm.$emit('update:modelValue', 0.35)
    knobs[5].vm.$emit('update:modelValue', 0.2)
    expect(instrumentStore.setSynthControl).toHaveBeenCalledWith('room', 0.35)
    expect(instrumentStore.setSynthControl).toHaveBeenCalledWith('delay', 0.2)
    expect(wrapper.find('[data-testid="instrument-search"]').exists()).toBe(false)
    expect(instrumentSelectorSource).not.toContain('var(--brass')
    expect(instrumentSelectorSource).not.toContain(':deep(.knob-wrapper__face)')

    await reset.trigger('click')
    expect(instrumentStore.resetSynthControls).toHaveBeenCalledOnce()

    await wrapper.get('[data-testid="instrument-tab-keyboards"]').trigger('click')
    await nextTick()
    expect(wrapper.find('[data-testid="sound-shape"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="instrument-search"]').exists()).toBe(true)
  })

  it('keeps a bank search separate from Shape and explains controls on focus', async () => {
    wrapper = await mountSelector()
    await wrapper.get('[data-testid="instrument-search"]').setValue('no-such-sound')
    await wrapper.get('[data-testid="instrument-tab-shape"]').trigger('click')
    expect(wrapper.find('[data-testid="sound-shape"]').exists()).toBe(true)
    expect(wrapper.text()).not.toContain('no matches')
    await wrapper.get('[data-testid="shape-knob-room"]').trigger('focusin')
    expect(wrapper.get('.sound-shape__help').text()).toContain('sense of space')
    await wrapper.get('[data-testid="instrument-tab-keyboards"]').trigger('click')
    expect((wrapper.get('[data-testid="instrument-search"]').element as HTMLInputElement).value).toBe('no-such-sound')
  })

  it('does not leave Shape when library initialization completes', async () => {
    let finish!: () => void
    instrumentStore.initializeInstruments.mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve }))
    wrapper = await mountSelector()
    await wrapper.get('[data-testid="instrument-tab-shape"]').trigger('click')
    finish()
    await flushPromises()
    expect(wrapper.get('[data-testid="instrument-tab-shape"]').attributes('aria-selected')).toBe('true')
    expect(wrapper.find('[data-testid="sound-shape"]').exists()).toBe(true)
  })
})

describe('focused Instrument Picker guide', () => {
  let page: ReturnType<typeof createTestWrapper>
  const option = (sound: string) => page.get(`[data-testid="instrument-option-${sound}"]`)
  const order = () => page.findAll('[data-testid^="instrument-option-"]').map(choice => choice.attributes('data-state'))

  beforeEach(async () => {
    vi.clearAllMocks()
    vi.useFakeTimers()
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('The guide must stay offline')))
    page = createTestWrapper(InstrumentPickerPage)
    await nextTick()
  })

  afterEach(() => {
    page.unmount()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('orders the real choices by readiness and finishes a local warmup before closing', async () => {
    const picker = page.getComponent(InstrumentSelector)
    expect(order()).toEqual(['selected', 'ready', 'ready', 'ready', 'cold', 'cold'])
    expect(option('triangle').attributes('aria-pressed')).toBe('true')
    expect(option('sine').attributes('aria-label')).toBe('sine, ready')
    const cold = option('gm_pad_warm')
    expect(cold.attributes('aria-label')).toBe('pad_warm, cold')
    expect(cold.get('.sticker').classes()).toContain('sticker--outline')

    await cold.trigger('click')
    expect(order()[0]).toBe('warming')
    expect(cold.attributes('disabled')).toBeDefined()
    expect(cold.get('.sticker').classes()).toContain('sticker--fill')
    expect(page.get('[data-testid="instrument-warmup-banner"]').text()).toContain('pad_warm')
    expect(picker.emitted('close')).toBeUndefined()

    await vi.advanceTimersByTimeAsync(2000)
    expect(page.find('[data-testid="instrument-warmup-banner"]').exists()).toBe(false)
    expect(cold.attributes('aria-pressed')).toBe('true')
    expect(picker.emitted('close')).toHaveLength(1)
    await option('triangle').trigger('click')
    expect(cold.attributes('data-state')).toBe('ready')
    expect(order()).toEqual(['selected', 'ready', 'ready', 'ready', 'ready', 'cold'])
    expect(useInstrumentStore).not.toHaveBeenCalled()
    expect(ensureSoundfontCatalog).not.toHaveBeenCalled()
    expect(getRegisteredSounds).not.toHaveBeenCalled()
    expect(fetch).not.toHaveBeenCalled()
  })

  it('supersedes a warming choice and keeps Shape edits and reset local', async () => {
    await option('gm_pad_warm').trigger('click')
    await option('sine').trigger('click')
    await vi.advanceTimersByTimeAsync(2500)
    expect(option('gm_pad_warm').attributes('data-state')).toBe('cold')
    expect(option('sine').attributes('data-state')).toBe('selected')
    expect(page.getComponent(InstrumentSelector).emitted('close')).toHaveLength(1)
    await page.get('[data-testid="instrument-tab-shape"]').trigger('click')
    const room = page.getComponent<typeof Knob>('[data-testid="shape-knob-room"]')
    room.vm.$emit('update:modelValue', 0.4)
    await nextTick()
    expect(room.props('modelValue')).toBe(0.4)
    await page.get('[data-testid="shape-reset"]').trigger('click')
    expect(room.props('modelValue')).toBe(0)
    expect(useInstrumentStore).not.toHaveBeenCalled()
    expect(instrumentStore.setInstrument).not.toHaveBeenCalled()
    expect(instrumentStore.setSynthControl).not.toHaveBeenCalled()
    expect(instrumentStore.resetSynthControls).not.toHaveBeenCalled()
    expect(fetch).not.toHaveBeenCalled()
  })
})
