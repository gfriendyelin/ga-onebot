import { expect, it, vi } from 'vitest'
import SigningSettings from '../../src/client/SigningSettings'
import { DEFAULT_PROFILE_DOCUMENT } from '../../src/qqProtocol/direct-lib/qsign/profile-document'
import { NTProtocolSchema } from '../../src/settings'
import { hideVersionFields } from '../../src/client/signingDraft'

const harness = vi.hoisted(() => ({
  states: [] as any[],
  cursor: 0,
  effects: [] as Array<() => unknown>,
  started: false,
  fetcher: vi.fn(),
}))
vi.mock('react', async original => {
  const actual = await original<any>()
  return {
    ...actual,
    useState(initial: unknown) {
      const index = harness.cursor++
      if (!(index in harness.states)) harness.states[index] = initial
      return [harness.states[index], (value: unknown) => {
        harness.states[index] = typeof value === 'function' ? value(harness.states[index]) : value
      }]
    },
    useEffect(effect: () => unknown) { if (!harness.started) harness.effects.push(effect) },
    useMemo(factory: () => unknown) { return factory() },
  }
})
vi.mock('@luckylillia-dev/plugin-sdk/webui', () => ({
  SchemaForm: () => null,
  usePluginContext: () => ({ fetch: harness.fetcher }),
}))

const profileB = {
  ...DEFAULT_PROFILE_DOCUMENT,
  id: 'linux-3.2.40-60000',
  qq: { ...DEFAULT_PROFILE_DOCUMENT.qq, version: '3.2.40', build: 60000, qua: 'V1_LNX_NQ_3.2.40_60000_GW_B' },
}
const makeSummary = (profile: any) => ({
  id: profile.id, runtime: 'linux-' + profile.qq.version + '-' + profile.qq.build,
  profileFingerprint: 'fixture', profileFingerprintShort: 'fixture', sessionNamespace: 'fixture',
  adapter: profile.adapter, adapterVersion: 1, version: profile.qq.version, build: profile.qq.build, builtin: false,
})

it('R2-NEW-1 importing a profile and then pressing the main Save must not restore the old draft profile', async () => {
  harness.states = []; harness.effects = []; harness.cursor = 0; harness.started = false
  const saved: any[] = []
  const config: any = {
    value: {
      mode: 'direct', protocol: 'linux', nativeQQ: { qqPath: '', hookMode: '' }, signCDN: 'cf', autoLoginUin: '',
      sign: { provider: 'qsign', qsign: {
        baseUrl: 'http://fixture.invalid:18080', apiKey: '', runtime: 'linux-3.2.36-55173',
        profile: DEFAULT_PROFILE_DOCUMENT, requestTimeoutMs: 10000, autoRecover: true,
      } },
    },
    schema: {}, errors: [], saving: false, clearSecret() {},
  }
  config.save = vi.fn(async (payload: any) => { saved.push(structuredClone(payload)); config.value = payload; return true })
  harness.fetcher.mockImplementation(async (url: string) => {
    const data = url.endsWith('/preview')
      ? { profile: makeSummary(profileB), restartRequired: true, verification: 'offline fixture', matchesBuiltin: false, remoteVersion: 'unreported' }
      : { effective: makeSummary(DEFAULT_PROFILE_DOCUMENT), saved: makeSummary(DEFAULT_PROFILE_DOCUMENT), managed: { managed: false }, presets: [], restartRequired: false, remoteVersion: 'unreported' }
    return { ok: true, json: async () => ({ success: true, data }) }
  })
  const flush = async () => { await new Promise<void>(resolve => setImmediate(resolve)) }
  const render = () => {
    harness.cursor = 0
    const tree = SigningSettings({ config })
    if (!harness.started) {
      harness.started = true
      for (const effect of harness.effects.splice(0)) effect()
    }
    return tree
  }
  const find = (tree: any, predicate: (element: any) => boolean): any => {
    if (Array.isArray(tree)) {
      for (const child of tree) { const found = find(child, predicate); if (found) return found }
      return undefined
    }
    if (!tree || typeof tree !== 'object') return undefined
    return predicate(tree) ? tree : find(tree.props?.children, predicate)
  }
  let tree = render()
  await flush()
  find(tree, el => el.type === 'button' && el.props.children === '签名设置').props.onClick()
  tree = render()
  const text = JSON.stringify(profileB)
  find(tree, el => el.type === 'input' && el.props.type === 'file').props.onChange({
    target: { files: [{ size: text.length, text: async () => text }], value: 'fixture' },
  })
  await flush()
  tree = render()
  find(tree, el => el.type === 'button' && el.props.children === '保存此版本').props.onClick()
  await flush()
  expect(saved[0].sign.qsign.profile.id).toBe(profileB.id)
  tree = render()
  find(tree, el => el.type === 'button' && el.props.children === '保存').props.onClick()
  await flush()
  expect(saved[1].sign.qsign.profile.id).toBe(profileB.id)
})

it('R2-EDGE-2 the exported save validator also rejects unknown profile fields', () => {
  const candidate = {
    mode: 'direct', protocol: 'linux',
    sign: { provider: 'qsign', qsign: {
      baseUrl: 'http://fixture.invalid:18080',
      profile: { ...DEFAULT_PROFILE_DOCUMENT, unwantedField: true },
    } },
  }
  const result = NTProtocolSchema['~standard'].validate(candidate) as any
  expect(result.issues ?? []).not.toHaveLength(0)
})

it('R2-EDGE-3 the actual exported schema hides managed version fields and keeps connection fields', () => {
  const schema = JSON.parse(JSON.stringify(NTProtocolSchema))
  const original: any[] = Object.values(schema.refs).filter((ref: any) => ref?.dict && 'baseUrl' in ref.dict && 'profile' in ref.dict)
  expect(original).toHaveLength(1)
  const hidden = hideVersionFields(schema) as any
  const managed: any[] = Object.values(hidden.refs).filter((ref: any) => ref?.dict && 'baseUrl' in ref.dict && 'apiKey' in ref.dict)
  expect(managed).toHaveLength(1)
  expect(Object.keys(managed[0].dict)).toEqual(['baseUrl', 'apiKey', 'requestTimeoutMs', 'autoRecover'])
  expect(Object.keys(original[0].dict)).toContain('profile')
})

function createPanel(managed: boolean) {
  harness.states = []; harness.effects = []; harness.cursor = 0; harness.started = false
  const config: any = {
    value: {
      mode: 'direct', protocol: 'linux', nativeQQ: { qqPath: '', hookMode: '' }, signCDN: 'cf', autoLoginUin: '',
      sign: { provider: 'qsign', qsign: { baseUrl: 'http://fixture.invalid:18080', apiKey: '', runtime: 'linux-3.2.36-55173', profile: DEFAULT_PROFILE_DOCUMENT, requestTimeoutMs: 10000, autoRecover: true } },
    },
    schema: JSON.parse(JSON.stringify(NTProtocolSchema)), errors: [], saving: false, clearSecret() {},
  }
  config.save = vi.fn(async (payload: any) => { config.value = payload; return true })
  harness.fetcher.mockImplementation(async (url: string) => {
    const data = url.endsWith('/preview')
      ? { profile: makeSummary(profileB), restartRequired: true, verification: 'offline fixture', matchesBuiltin: false, remoteVersion: 'unreported' }
      : { effective: makeSummary(DEFAULT_PROFILE_DOCUMENT), saved: makeSummary(config.value.sign.qsign.profile), managed: { managed, source: managed ? 'file' : undefined }, presets: [], restartRequired: config.value.sign.qsign.profile.id !== DEFAULT_PROFILE_DOCUMENT.id, remoteVersion: 'unreported' }
    return { ok: true, json: async () => ({ success: true, data }) }
  })
  const flush = async () => { await new Promise<void>(resolve => setImmediate(resolve)) }
  const render = () => {
    harness.cursor = 0
    const tree = SigningSettings({ config })
    if (!harness.started) { harness.started = true; for (const effect of harness.effects.splice(0)) effect() }
    return tree
  }
  const find = (tree: any, predicate: (element: any) => boolean): any => {
    if (Array.isArray(tree)) { for (const child of tree) { const found = find(child, predicate); if (found) return found }; return undefined }
    if (!tree || typeof tree !== 'object') return undefined
    return predicate(tree) ? tree : find(tree.props?.children, predicate)
  }
  const text = (tree: any): string => {
    if (Array.isArray(tree)) return tree.map(text).join('')
    if (typeof tree === 'string' || typeof tree === 'number') return String(tree)
    if (!tree || typeof tree !== 'object') return ''
    return text(tree.props?.children)
  }
  const open = async () => {
    const tree = render()
    await flush()
    find(tree, el => el.type === 'button' && el.props.children === '签名设置').props.onClick()
    return render()
  }
  return { config, flush, render, find, text, open }
}

it('UI-STATUS importing a version refreshes the saved/pending profile shown on the panel', async () => {
  const p = createPanel(false)
  let tree = await p.open()
  const text = JSON.stringify(profileB)
  p.find(tree, el => el.type === 'input' && el.props.type === 'file').props.onChange({ target: { files: [{ size: text.length, text: async () => text }], value: 'fixture' } })
  await p.flush()
  tree = p.render()
  p.find(tree, el => el.type === 'button' && el.props.children === '保存此版本').props.onClick()
  await p.flush()
  tree = p.render()
  const saved = p.find(tree, el => el.type === 'p' && p.text(el).startsWith('已保存待应用'))
  expect(p.text(saved)).toContain('linux-3.2.40-60000')
})

it('MORE-UI-1 a slower old preview cannot replace and save the last selected profile', async () => {
  const p = createPanel(false)
  let tree = await p.open()
  const profileC = { ...profileB, id: 'offline-profile-c', qq: { ...profileB.qq, build: 60001, qua: 'V1_LNX_NQ_3.2.40_60001_GW_B' } }
  const previousFetch = harness.fetcher.getMockImplementation()!
  const pending = new Map<string, (value: any) => void>()
  harness.fetcher.mockImplementation((url: string, init?: any) => {
    if (!url.endsWith('/preview')) return previousFetch(url, init)
    const document = JSON.parse(JSON.parse(init.body).content)
    return new Promise(resolve => pending.set(document.id, resolve))
  })
  const choose = async (document: any) => {
    tree = p.render()
    const text = JSON.stringify(document)
    p.find(tree, el => el.type === 'input' && el.props.type === 'file').props.onChange({
      target: { files: [{ size: text.length, text: async () => text }], value: 'fixture' },
    })
    await p.flush()
  }
  const reply = async (document: any) => {
    expect(pending.has(document.id)).toBe(true)
    pending.get(document.id)!({ ok: true, json: async () => ({ success: true, data: {
      profile: makeSummary(document), restartRequired: true, verification: 'offline fixture', matchesBuiltin: false, remoteVersion: 'unreported',
    } }) })
    await p.flush()
  }
  await choose(profileB)
  await choose(profileC)
  await reply(profileC)
  await reply(profileB)
  tree = p.render()
  p.find(tree, el => el.type === 'button' && el.props.children === '保存此版本').props.onClick()
  await p.flush()
  expect(p.config.value.sign.qsign.profile.id).toBe(profileC.id)
})

it('MORE-UI-2 an older status reply cannot overwrite the saved profile shown after a newer save', async () => {
  const p = createPanel(false)
  let tree = await p.open()
  const profileC = { ...profileB, id: 'offline-profile-c', qq: { ...profileB.qq, build: 60001, qua: 'V1_LNX_NQ_3.2.40_60001_GW_B' } }
  const pending = new Map<string, { resolve(value: any): void; data: any }>()
  harness.fetcher.mockImplementation((url: string, init?: any) => {
    if (url.endsWith('/preview')) {
      const document = JSON.parse(JSON.parse(init.body).content)
      return Promise.resolve({ ok: true, json: async () => ({ success: true, data: {
        profile: makeSummary(document), restartRequired: true, verification: 'offline fixture', matchesBuiltin: false, remoteVersion: 'unreported',
      } }) })
    }
    const document = p.config.value.sign.qsign.profile
    const data = {
      effective: makeSummary(DEFAULT_PROFILE_DOCUMENT), saved: makeSummary(document),
      managed: { managed: false }, presets: [], restartRequired: true, remoteVersion: 'unreported',
    }
    return new Promise(resolve => pending.set(document.id, { resolve, data }))
  })
  const chooseAndSave = async (document: any) => {
    tree = p.render()
    const text = JSON.stringify(document)
    p.find(tree, el => el.type === 'input' && el.props.type === 'file').props.onChange({
      target: { files: [{ size: text.length, text: async () => text }], value: 'fixture' },
    })
    await p.flush()
    tree = p.render()
    p.find(tree, el => el.type === 'button' && el.props.children === '保存此版本').props.onClick()
    await p.flush()
    expect(pending.has(document.id)).toBe(true)
  }
  const reply = async (document: any) => {
    const task = pending.get(document.id)!
    task.resolve({ ok: true, json: async () => ({ success: true, data: task.data }) })
    await p.flush()
  }
  await chooseAndSave(profileB)
  await chooseAndSave(profileC)
  await reply(profileC)
  await reply(profileB)
  tree = p.render()
  expect(p.config.value.sign.qsign.profile.id).toBe(profileC.id)
  const saved = p.find(tree, el => el.type === 'p' && p.text(el).startsWith('已保存待应用'))
  expect(p.text(saved)).toContain(profileC.id)
})


it('UI-MANAGED a managed version still allows a candidate file to be selected for read-only preview', async () => {
  const p = createPanel(true)
  const tree = await p.open()
  expect(p.find(tree, el => el.type === 'input' && el.props.type === 'file')).toBeDefined()
})

it('FIX-C07 the ordinary Save path also refreshes saved/pending profile when reopened', async () => {
  const p = createPanel(false)
  let tree = await p.open()
  const configB = {
    ...p.config.value,
    sign: { provider: 'qsign', qsign: { ...p.config.value.sign.qsign, profile: profileB, runtime: 'linux-3.2.40-60000' } },
  }
  p.find(tree, el => Array.isArray(el.props?.fields) && el.props.fields.includes('sign') && typeof el.props.onChange === 'function').props.onChange(configB)
  tree = p.render()
  p.find(tree, el => el.type === 'button' && el.props.children === '保存').props.onClick()
  await p.flush()
  expect(p.config.value.sign.qsign.profile.id).toBe(profileB.id)
  tree = p.render()
  p.find(tree, el => el.type === 'button' && el.props.children === '签名设置').props.onClick()
  tree = p.render()
  const saved = p.find(tree, el => el.type === 'p' && p.text(el).startsWith('已保存待应用'))
  expect(p.text(saved)).toContain('linux-3.2.40-60000')
})
