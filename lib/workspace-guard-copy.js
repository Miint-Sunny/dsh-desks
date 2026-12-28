/**
 * 保护 DSH 数据目录和已登记工作区根文件夹的审批提示文案。
 * 独立放在小文件里，供宿主端校验和 dsh-ui-guard 用语检查一起读到。
 */
export const WORKSPACE_GUARD_REASON_PREFIX = 'Workbench protected path requires confirmation: '

export const WORKSPACE_GUARD_ZH = {
  'dsh-data': '此操作会改动 DSH 的“{folder}”文件夹，可能导致会话或工作区无法打开。请在访达中自行处理。',
  'workspace-root': '此操作会移动或删除工作区文件夹“{folder}”，其中的会话将找不到工作目录。',
  unverified: '无法确认此命令是否会改动 DSH 的“{folder}”文件夹。请在访达中自行处理。',
  unverifiedWorkspace: '无法确认此命令是否会移动或删除工作区文件夹“{folder}”。',
  guidance: '要更换工作区的主文件夹，请先在访达中移动文件夹，再在工作区设置中选择“更换文件夹…”；其他目录在“编辑工作区”中添加或移除。如需删除，请在访达中自行处理。',
  denied: '已阻止此操作。当前会话无法请求人工审批。',
}

export const WORKSPACE_GUARD_EN = {
  'dsh-data': 'This action changes the DSH folder “{folder}”. Sessions or workspaces may no longer open. Make any changes yourself in Finder.',
  'workspace-root': 'This action moves or deletes the workspace folder “{folder}”. Sessions in this workspace will lose their working directory.',
  unverified: 'Cannot confirm whether this command changes the DSH folder “{folder}”. Make any changes yourself in Finder.',
  unverifiedWorkspace: 'Cannot confirm whether this command moves or deletes the workspace folder “{folder}”.',
  guidance: 'To move the workspace’s main folder, first move it in Finder, then choose “Change folder…” in workspace settings. Add or remove its other directories in Edit workspace. To delete a folder, use Finder.',
  denied: 'Action blocked. This session cannot request manual approval.',
}

/**
 * 判断一条 approval/request 的 reason 是否由工作台保护规则发出，放行规则不得代答或建规则。
 * @param {unknown} reason 请求原因。
 * @returns {boolean} 是否为保护路径审批请求。
 */
export function isWorkspaceGuardReason(reason) {
  return typeof reason === 'string' && reason.startsWith(WORKSPACE_GUARD_REASON_PREFIX)
}

/**
 * 拼出展示在审批卡片和拒绝结果里的原因与正确做法。
 * @param {{ kind: 'dsh-data' | 'workspace-root' | 'unverified', folder: string, workspace?: boolean }} hit 命中的保护类别和文件夹。
 */
export function formatGuardPrompt({ kind, folder, workspace }) {
  const key = workspace && kind === 'unverified' ? 'unverifiedWorkspace' : kind
  const message = (copy, space) => {
    const reason = copy[key].replace('{folder}', () => folder)
    return workspace ? reason + space + copy.guidance : reason
  }
  const zh = message(WORKSPACE_GUARD_ZH, '')
  const en = message(WORKSPACE_GUARD_EN, ' ')
  const denyZh = WORKSPACE_GUARD_ZH.denied + zh
  return {
    reason: WORKSPACE_GUARD_REASON_PREFIX + en,
    displayReason: { zh, en },
    denyReason: `${denyZh}\n${WORKSPACE_GUARD_EN.denied} ${en}`,
    denyZh,
  }
}
