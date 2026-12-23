/** Read top-level PTC bindings from the upstream-generated tools:sdk section. */
export function parseToolSdkBindings(sdk) {
  if (typeof sdk !== 'string') return []
  const lines = sdk.split('\n')
  const start = lines.findIndex(line => line.replace(/\r$/u, '') === 'interface ToolArgsMap {'
    || line.replace(/\r$/u, '') === 'interface ToolArgsMap {}')
  if (start < 0 || lines[start].replace(/\r$/u, '') === 'interface ToolArgsMap {}') return []

  const names = []
  for (let index = start + 1; index < lines.length; index++) {
    const line = lines[index].replace(/\r$/u, '')
    if (line === '}') break
    const member = /^  ("(?:[^"\\]|\\.)*"|[A-Za-z_$][A-Za-z0-9_$]*):/u.exec(line)
    if (!member) continue
    const key = member[1]
    if (key.startsWith('"')) {
      try { names.push(JSON.parse(key)) } catch { /* Ignore malformed generated entries. */ }
    } else names.push(key)
  }
  return names
}
