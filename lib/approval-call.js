/** 宿主审批与网页端读卡前的详情从同一份工具参数提取。仅展示本次调用的实际输入。 */
export function approvalCommandOf({ name, args }) {
  const text = name === 'terminal_send' ? args.text : name === 'run_code' ? args.code
    : name === 'bash' || name === 'pwsh' ? args.command : null
  return typeof text === 'string' ? text : null
}

export function approvalWorkdirOf({ name, args }, fallback) {
  if (name !== 'bash' && name !== 'pwsh') return null
  const path = args.workdir === undefined ? fallback?.() : args.workdir
  return typeof path === 'string' && path.length ? path : null
}

const approvalLines = text => typeof text !== 'string' ? null : text ? text.replace(/\n$/, '').split('\n').length : 0

// 统计参数中实际给出的增删行。没有旧内容时不读取目标文件，也不推测删了几行。
export function fileChanges({ name, args }) {
  const file = (path, operation, added = null, removed = null) => ({ path, operation, added, removed })
  switch (name) {
    case 'read':
    case 'read_image':
      return [file(args.file_path, 'read')]
    case 'write':
      return [file(args.file_path, 'write', approvalLines(args.content))]
    case 'edit':
      return [{ ...file(args.file_path, 'edit', approvalLines(args.new_string), approvalLines(args.old_string)), perMatch: args.replace_all === true }]
    case 'str_replace_editor':
      switch (args.command) {
        case 'view': return [file(args.path, 'read')]
        case 'create': return [file(args.path, 'add', approvalLines(args.file_text), 0)]
        case 'insert': return [file(args.path, 'edit', approvalLines(args.new_str), 0)]
        case 'str_replace': return [file(args.path, 'edit', approvalLines(args.new_str ?? ''), approvalLines(args.old_str))]
        default: return []
      }
    case 'apply_patch': return patchChanges(args.input)
    default: return []
  }
}

/** 保护检查和审批卡共用补丁中的路径与行数。补丁语法校验和实际应用仍由宿主负责。 */
export function patchChanges(input) {
  if (typeof input !== 'string') return []
  const files = []
  let current, canMove = false
  for (const line of input.split(/\r?\n/)) {
    // 更新段行首的空格标记上下文，里面即使写着补丁头也属于原文件。
    const editing = current?.operation === 'edit'
    const header = editing ? line : line.replace(/^\p{White_Space}+/u, '')
    const match = /^\*\*\* (Add File|Update File|Delete File|Move to): /.exec(header)
    if (match) {
      let end = header.length
      while (end > match[0].length && /\p{White_Space}/u.test(header[end - 1])) end--
      const path = header.slice(match[0].length, end)
      if (!path) continue
      if (match[1] === 'Move to') {
        // 移动只给出目标，后面的增删行仍属于这次更新。
        if (canMove) files.push({ path, operation: 'move', added: null, removed: null })
        canMove = false
        continue
      }
      const operation = { 'Add File': 'add', 'Update File': 'edit', 'Delete File': 'delete' }[match[1]]
      const count = operation === 'delete' ? null : 0
      current = { path, operation, added: count, removed: count }
      files.push(current)
      canMove = operation === 'edit'
    } else if (current && current.operation !== 'delete') {
      if (header.startsWith('*** End Patch')) break
      if (!header.startsWith('*** End of File')) canMove = false
      if (line.startsWith('+')) current.added++
      if (editing && line.startsWith('-')) current.removed++
    }
  }
  return files
}
