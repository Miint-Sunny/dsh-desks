/** 从 DSH 生成的 tools:sdk 提示词段读出 PTC 程序能调用的工具名，两代格式都认。 */

/** 0.4：每个工具单独一段，代码块第一行是 `tools.名: (args: …`，不是标识符的名字写成 `tools["名"]`。 */
const SIGNATURE = /^```ts\r?\ntools(?:\.([A-Za-z_$][A-Za-z0-9_$]*)|\[("(?:[^"\\]|\\.)*")\]): \(args: /gmu

/** 带引号的名字按 JSON 读，生成的条目坏了就跳过。 */
function unquote(name) {
  try {
    return [JSON.parse(name)]
  } catch {
    return []
  }
}

/** 0.3：所有工具写在一个 `interface ToolArgsMap { … }` 里，每行一个成员。 */
function interfaceBindings(lines, start) {
  const names = []
  for (let index = start + 1; index < lines.length; index++) {
    const line = lines[index].replace(/\r$/u, '')
    if (line === '}') break
    const member = /^  ("(?:[^"\\]|\\.)*"|[A-Za-z_$][A-Za-z0-9_$]*):/u.exec(line)
    if (member) names.push(...member[1].startsWith('"') ? unquote(member[1]) : [member[1]])
  }
  return names
}

/**
 * 程序能调用的工具名。
 * @param {unknown} sdk tools:sdk 段的文本。
 * @returns {string[]} 工具名，按出现顺序；认不出格式时为空。
 */
export function parseToolSdkBindings(sdk) {
  if (typeof sdk !== 'string') return []
  const lines = sdk.split('\n')
  const start = lines.findIndex(line => /^interface ToolArgsMap \{\}?\r?$/u.test(line))
  if (start < 0) return [...sdk.matchAll(SIGNATURE)].flatMap(([, name, quoted]) => (quoted === undefined ? [name] : unquote(quoted)))
  return lines[start].includes('{}') ? [] : interfaceBindings(lines, start)
}
