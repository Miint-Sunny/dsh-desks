import { readFileSync } from 'node:fs'
import { registerHooks, stripTypeScriptTypes } from 'node:module'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const SDK_SOURCE = 'packages/core/tool-registry-ptc/src/ts-types.ts'
export const ptcSdkFixtures = JSON.parse(readFileSync(new URL('../fixtures/ptc-sdk-bindings.json', import.meta.url), 'utf8')).cases

/** Node's test runner displays this reason when the optional upstream checkout is unconfigured. */
export function upstreamToolsSkipReason() {
  const root = process.env.DSH_UPSTREAM_ROOT
  return root
    ? false
    : 'Set DSH_UPSTREAM_ROOT to a local 0.3.0-rc.1 source checkout to run upstream implementation checks'
}

/** Import the 0.3 PTC SDK renderer without activating the App or tool runtime. */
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
        url: 'data:text/javascript,' + encodeURIComponent('export const assertSupportedJsonSchema = () => {}'),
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

/** Load the real workbench discovery row with only the upstream tool constructors doubled. */
export async function loadToolDiscoveryRow() {
  const modules = {
    '@deepseek-ai/dsh-tools': `
      export const defineTool = value => ({ ...value, parameters: { type: 'object', properties: value.parameters } })
      export const projectToolSchema = ({ name, description, parameters, deferLoading }) =>
        ({ name, description, parameters, ...(deferLoading === true ? { deferLoading } : {}) })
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
