import { expect, it, vi } from 'vitest'
import SigningSettings from '../../src/client/SigningSettings'
import { DEFAULT_PROFILE_DOCUMENT } from '../../src/qqProtocol/direct-lib/qsign/profile-document'
import { NTProtocolSchema } from '../../src/settings'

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


type Panel = ReturnType<typeof createPanel>
const profileC = { ...profileB, id: 'offline-profile-c', qq: { ...profileB.qq, build: 60001, qua: 'V1_LNX_NQ_3.2.40_60001_GW_B' } }
const A = DEFAULT_PROFILE_DOCUMENT
const click = (p: Panel, title: string) => {
  const el = button(p, title)
  expect(el).toBeDefined()
  expect(!!el.props.disabled, title + ' must be enabled').toBe(false)
  el.props.onClick()
}
const button = (p: Panel, title: string) => p.find(p.render(), el => el.type === 'button' && el.props.children === title)
const choose = async (p: Panel, text: () => Promise<string>, size = 1024) => {
  p.find(p.render(), el => el.type === 'input' && el.props.type === 'file').props.onChange({ target: { files: [{ size, text }], value: 'fixture' } })
  await p.flush()
}
const upload = (p: Panel, doc: any) => choose(p, async () => JSON.stringify(doc))
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (error: Error) => void
  const promise = new Promise<T>((ok, fail) => { resolve = ok; reject = fail })
  return { promise, resolve, reject }
}
function reply(data: any) { return {ok:true, json: async () => ({ success: true, data })} }
function previewReply(doc: any) {
  return reply({ profile:makeSummary(doc), restartRequired:true, verification:'test', matchesBuiltin:false, remoteVersion:'unreported' })
}
function info(p: Panel) {
  return reply({ effective:makeSummary(A), saved:makeSummary(p.config.value.sign.qsign.profile),
    managed:{managed:false}, presets:[{ id:A.id, runtime:makeSummary(A).runtime, document:A }], restartRequired:false, remoteVersion:'unreported' })
}
async function panel(waitPreview?: ReturnType<typeof deferred<any>>) {
  const p = createPanel(false)
  harness.fetcher.mockImplementation(async (url: string, init?: any) => {
    if (url.endsWith('/preview')) {
      if (waitPreview) return waitPreview.promise
      return previewReply(JSON.parse(JSON.parse(init.body).content))
    }
    return info(p)
  })
  await p.open()
  return p
}
function preset(p: Panel) {
  p.find(p.render(), el => el.type === 'select' && el.props.id === 'ga-profile-preset').props.onChange({ target: {value:A.id} })
}

it('V2-UI-01 an older file read finishing last cannot replace the last chosen file', async () => {
  const p = await panel()
  const slow = deferred<string>()
  await choose(p, () => slow.promise)
  await upload(p, profileC)
  slow.resolve(JSON.stringify(profileB)); await p.flush()
  click(p, '保存此版本'); await p.flush()
  expect(p.config.value.sign.qsign.profile.id).toBe(profileC.id)
})

it('V2-UI-02 selecting a preset must supersede a pending preview', async () => {
  const slow = deferred<any>()
  const p = await panel(slow)
  await upload(p, profileB)
  preset(p)
  slow.resolve(previewReply(profileB)); await p.flush()
  click(p, '保存此版本'); await p.flush()
  expect(p.config.value.sign.qsign.profile.id).toBe(A.id)
})

it('V2-UI-03 after Cancel a pending preview cannot reappear on reopen', async () => {
  const slow = deferred<any>()
  const p = await panel(slow)
  await upload(p, profileB)
  click(p, '取消')
  slow.resolve(previewReply(profileB)); await p.flush()
  click(p, '签名设置')
  expect(!!button(p, '保存此版本')).toBe(false)
})

it('V2-UI-04 rejecting an oversized replacement must not leave a prior file saveable', async () => {
  const p = await panel()
  await upload(p, profileB)
  await choose(p, async () => 'unused', 65537)
  const save = button(p, '保存此版本')
  expect(!save || !!save.props.disabled).toBe(true)
})

it('V2-UI-05 a failed file read does not leave a prior file saveable', async () => {
  const p = await panel()
  await upload(p, profileB)
  await choose(p, async () => { throw Error('read failed') })
  const save = button(p, '保存此版本')
  expect(!save || !!save.props.disabled).toBe(true)
})

it('V2-UI-06 invalid JSON cannot leave the next preset permanently busy', async () => {
  const slow = deferred<any>()
  const p = await panel(slow)
  await upload(p, profileB)
  await choose(p, async () => '{')
  slow.resolve(previewReply(profileB)); await p.flush()
  preset(p)
  expect(!!button(p, '保存此版本').props.disabled).toBe(false)
})

it('V2-UI-07 an old rejected status request cannot add a stale error after a new status succeeded', async () => {
  const p = await panel()
  const slow = deferred<any>()
  let count = 0
  harness.fetcher.mockImplementation(async (url: string, init?: any) => {
    if (url.endsWith('/preview')) return previewReply(JSON.parse(JSON.parse(init.body).content))
    if (++count === 1) return slow.promise
    return info(p)
  })
  for (const doc of [profileB, profileC]) { await upload(p, doc); click(p, '保存此版本'); await p.flush() }
  slow.reject(Error('obsolete failure')); await p.flush()
  expect(p.text(p.render())).not.toContain('obsolete failure')
})

it('V2-UI-08 managed state unknown while loading must not permit profile edits to be saved', async () => {
  const p = createPanel(true)
  const slow = deferred<any>()
  harness.fetcher.mockImplementation(() => slow.promise)
  const tree = await p.open()
  const form = p.find(tree, el => Array.isArray(el.props?.fields) && el.props.fields.includes('sign'))
  if (form && Object.values<any>(form.props.schema.refs).some(x => x?.dict?.baseUrl && x.dict.profile)) {
    const changed = structuredClone(p.config.value)
    changed.sign.qsign.profile = profileB
    form.props.onChange(changed)
    const save = button(p, '保存')
    if (save && !save.props.disabled) { save.props.onClick(); await p.flush() }
  }
  expect(p.config.value.sign.qsign.profile.id).toBe(A.id)
  slow.resolve(reply({ managed:{managed:true,source:'file'},presets:[],effective:makeSummary(A),saved:makeSummary(A) })); await p.flush()
})

it('V2-UI-09 status load failure must not unlock a Docker-managed profile field', async () => {
  const p = createPanel(true)
  harness.fetcher.mockRejectedValue(new Error('status unavailable'))
  const tree = await p.open()
  const form = p.find(tree, el => Array.isArray(el.props?.fields) && el.props.fields.includes('sign'))
  if (form && Object.values<any>(form.props.schema.refs).some(x => x?.dict?.baseUrl && x.dict.profile)) {
    const changed = structuredClone(p.config.value)
    changed.sign.qsign.profile = profileB
    form.props.onChange(changed)
    const save = button(p, '保存')
    if (save && !save.props.disabled) { save.props.onClick(); await p.flush() }
  }
  expect(p.config.value.sign.qsign.profile.id).toBe(A.id)
})

it('V2-UI-10 main Save closes the panel and clears any unsaved import candidate', async () => {
  const p = await panel()
  await upload(p, profileB)
  click(p, '保存'); await p.flush()
  click(p, '签名设置')
  expect(!!button(p, '保存此版本')).toBe(false)
})

it('V2-UI-11 picking another file invalidates the old candidate immediately, before file.text resolves', async () => {
  const p = await panel()
  await upload(p, profileB)
  const slow = deferred<string>()
  await choose(p, () => slow.promise)
  const save = button(p, '保存此版本')
  slow.resolve(JSON.stringify(profileC)); await p.flush()
  expect(!save || !!save.props.disabled).toBe(true)
})

it('V2-UI-12 control: ordinary successful preview and save use the chosen document', async () => {
  const p = await panel()
  await upload(p, profileB)
  click(p, '保存此版本'); await p.flush()
  expect(p.config.value.sign.qsign.profile.id).toBe(profileB.id)
  expect(p.text(p.render())).toContain('已保存待应用 ' + profileB.id)
})

it('V2-UI-13 saving an imported version does not roll back other fields saved since opening the panel', async () => {
  const p = await panel()
  p.config.value = {...p.config.value, autoLoginUin:'10002'}
  await upload(p, profileB)
  click(p, '保存此版本'); await p.flush()
  expect(p.config.value.autoLoginUin).toBe('10002')
})

it('V2-UI-14 control: a known Docker-managed version allows preview but cannot save an imported profile', async () => {
  const p = createPanel(true)
  await p.open()
  await upload(p, profileB)
  expect(p.text(p.render())).toContain('候选版本')
  expect(!!button(p, '保存此版本')).toBe(false)
})
