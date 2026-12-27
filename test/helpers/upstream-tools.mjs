import { readFileSync } from 'node:fs'
import { registerHooks, stripTypeScriptTypes } from 'node:module'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const SDK_SOURCE = 'packages/core/tool-registry-ptc/src/ts-types.ts'
const recorded = file => JSON.parse(readFileSync(new URL(`../fixtures/${file}`, import.meta.url), 'utf8'))
/** Recorded with the 0.3 renderer (one ToolArgsMap interface) and the 0.4 renderer (one signature per tool). */
export const ptcSdkRecordings = [recorded('ptc-sdk-bindings.json'), recorded('ptc-sdk-bindings-0.4.json')]

/** Node's test runner displays this reason when the optional upstream checkout is unconfigured. */
export function upstreamToolsSkipReason() {
  const root = process.env.DSH_UPSTREAM_ROOT
  return root
    ? false
    : 'Set DSH_UPSTREAM_ROOT to a local 0.3.0-rc.1 or 0.4.0-rc.1 source checkout to run upstream implementation checks'
}

/** The recording made with the renderer of the configured checkout: 0.3 and 0.4 print different formats. */
export function upstreamRecording() {
  const { version } = JSON.parse(readFileSync(resolve(process.env.DSH_UPSTREAM_ROOT, 'packages/core/tool-registry-ptc/package.json'), 'utf8'))
  return ptcSdkRecordings.find(item => item.upstreamVersion.split('.', 2).join('.') === version.split('.', 2).join('.'))
}

/** Import the PTC SDK renderer without activating the App or tool runtime. */
export async function loadUpstreamTools() {
  const skipReason = upstreamToolsSkipReason()
  if (skipReason) throw new Error(skipReason)
  const sourcePath = resolve(process.env.DSH_UPSTREAM_ROOT, SDK_SOURCE)
  let sourceText
  try { sourceText = readFileSync(sourcePath, 'utf8') }
  catch (error) {
    throw new Error(`DSH_UPSTREAM_ROOT cannot read PTC SDK source at "${sourcePath}"`, { cause: error })
  }
  const source = pathToFileURL(sourcePath).href
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (specifier === '@deepseek-ai/dsh-tools') return {
        url: 'data:text/javascript,' + encodeURIComponent('export const assertSupportedJsonSchema = () => {}, projectToolSchema = definition => definition'),
        shortCircuit: true,
      }
      if (specifier === '@deepseek-ai/dsh-sandbox') return {
        url: 'data:text/javascript,' + encodeURIComponent('export const ESCALATION_SCHEMA_FIELDS = {}'),
        shortCircuit: true,
      }
      return next(specifier, context)
    },
    load(url, context, next) {
      if (url !== source) return next(url, context)
      return {
        format: 'module',
        shortCircuit: true,
        source: stripTypeScriptTypes(sourceText, { mode: 'strip', sourceUrl: url }),
      }
    },
  })
  try { return await import(source) } finally { hooks.deregister() }
}

/** Load the real workbench discovery row with the upstream tool constructors and scope lookup doubled. */
export async function loadToolDiscoveryRow() {
  const modules = {
    '@deepseek-ai/dsh-scope': 'export const scopeParentOf = agent => agent.ctx.presetKey',
    '@deepseek-ai/dsh-tools': `
      export const defineTool = value => ({ ...value, parameters: { type: 'object', properties: value.parameters } })
    `,
    '@deepseek-ai/dsh-tools/pipeline': `
      export class AgentToolRegistry {
        constructor() { this.tools = new Map(); this.agents = new WeakMap() }
        register(tool) { this.tools.set(tool.name, tool); return () => this.tools.delete(tool.name) }
        set(agent, names) { this.agents.set(agent, new Set(names)) }
        getAll(agent) { const names = this.agents.get(agent); return names ? [...names].map(name => this.tools.get(name)) : [] }
      }
    `,
  }
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      return Object.hasOwn(modules, specifier)
        ? { url: 'data:text/javascript,' + encodeURIComponent(modules[specifier]), shortCircuit: true }
        : next(specifier, context)
    },
  })
  try { return await import('../../lib/tool-discovery.js?integration=mcp-row') }
  finally { hooks.deregister() }
}
