/** 用量主页的测试和截图共用：在替身 React 里挂载构建好的 UsagePage，接口返回传入的概览数据。 */
import { loadClient } from './react-harness.mjs'
import { clientCountForms } from '../src/client/copy.js'
import { USAGE_ZH, USAGE_EN } from '../src/client/usage-copy.js'

const usageTranslate = clientCountForms({ zh: USAGE_ZH, en: USAGE_EN })

/**
 * 按字典翻译，占位符 `{name}` 用参数替换。
 * @param {Record<string, string>} dictionary 字典。
 * @returns {(key: string, params?: object) => string} 翻译函数。
 */
export function usageTranslator(dictionary = USAGE_ZH) {
  return usageTranslate((key, params = {}) => dictionary[key].replace(/\{(\w+)\}/g, (_, name) => String(params[name])))
}
export { USAGE_ZH, USAGE_EN }

/**
 * 挂载用量页。
 * @param {object} data `buildOverview` 的结果。
 * @param {{store?: Record<string, string>, dictionary?: Record<string, string>, rate?: Function, rmbData?: object, overview?: Function}} [options] `store` 是 localStorage 里已有的值（范围、详情开关、当天的汇率记录 `dsh-workbench.usage.rmb`）；
 *   `quota` 是额度接口 quota.overview 的响应，给了才显示左栏的「余额与额度」；`rate` 是汇率接口的替身（`async (url, init) => { ok, status, json }`），不给时汇率接口答 502；
 *   `rmbData` 是页面带 `rmb=1` 读概览时回的那份（宿主用当天缓存的汇率算过的，测试里用 `buildOverview(…, { rmb })` 造），不给时回原数据加 `rmb: null`；可以给一个函数，每次读时现算。
 * @returns {Promise<{react: object, client: object, store: Record<string, string>}>} 已经读完数据的页面。
 */
export async function mountUsagePage(data, { store = {}, dictionary = USAGE_ZH, rmbData, before, modelSettings = false, quota, fetchCalls, rate = async () => ({ ok: false, status: 502, json: async () => ({ error: { code: 'rate-unavailable', reason: 'network' } }) }), overview } = {}) {
  const storage = { getItem: key => store[key] ?? null, setItem: (key, value) => { store[key] = String(value) }, removeItem: key => { delete store[key] } }
  const window = { localStorage: storage, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => true }
  const document = { visibilityState: 'visible', addEventListener() {}, removeEventListener() {}, querySelector: () => null }
  const fetch = async (url, init) => {
    fetchCalls?.push([String(url), init?.method ?? 'GET'])
    if (String(url).includes('usage.rate')) return rate(url, init)
    if (String(url).includes('model-capabilities/open')) return { ok: true, json: async () => ({}) }
    if (quota !== undefined && String(url).includes('quota.overview')) return typeof quota === 'function' ? quota(url) : { ok: true, json: async () => quota }
    if (quota !== undefined && String(url).includes('usage.cost')) return { ok: true, json: async () => ({ money: { CNY: 0 } }) }
    if (String(url).includes('usage.overview') && overview !== undefined) return overview(url, init)
    return { ok: true, json: async () => (String(url).includes('rmb=1') ? ((typeof rmbData === 'function' ? rmbData() : rmbData) ?? { ...data, rmb: null }) : data) }
  }
  const client = loadClient(new URL('../lib/client.js', import.meta.url), { window, document, fetch })
  client.set('usageT', usageTranslator(dictionary))
  client.set('usageStore', { subscribe: () => () => {}, has: feature => (feature === 'model-settings' && modelSettings) || (feature === 'quota' && quota !== undefined) })
  client.set('usageCtx', { layout: { panelInfo: { getSnapshot: () => ({ activePanelId: 'dsh-workbench-usage' }) } }, uiWorkspace: { openSession() {} } })
  const { react } = client
  before?.(client)
  react.mount(react.React.createElement(client.get('UsagePage')))
  await react.settle()
  return { react, client, store }
}
