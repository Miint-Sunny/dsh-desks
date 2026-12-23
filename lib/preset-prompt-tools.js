/** Hide native-tool guidance when a PTC program cannot bind the referenced tool. */
import { parseToolSdkBindings } from './tool-sdk-bindings.js'

export function hideUnavailablePtcBindingPrompts(assembly, context, requiredBindings) {
  const declarations = context?.toolStep?.declarations
  if (!Array.isArray(declarations) || !declarations.some(tool => tool.name === 'run_code')) return assembly

  const sdk = assembly.sections.find(section => section.name === 'tools:sdk')?.text ?? ''
  const declared = new Set(parseToolSdkBindings(sdk))
  const missing = new Set(Object.entries(requiredBindings)
    .filter(([, names]) => !names.every(name => declared.has(name)))
    .map(([section]) => section))
  if (missing.size === 0) return assembly

  return {
    ...assembly,
    sections: assembly.sections.map(section => missing.has(section.name) ? { ...section, text: '' } : section),
  }
}
