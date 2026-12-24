/** 审批卡上的文字和事实。模型提供的说明只在展示时使用。 */
import { readJsonConfig, writeJsonConfig } from './data-dir.js'
import { rulesFail } from './approval-rules-state.js'
import { approvalCommandOf, fileChanges } from './approval-call.js'
import { isWorkspaceGuardReason } from './workspace-guard-copy.js'

const file = 'approval-explanation.json'
const brief = '用户不编写代码。调用 bash 时，description 用用户的语言写明这条命令会带来什么结果，不写命令名和参数。需要放宽权限时，justification 用一到两句写明为什么现在要做这一步。没有把握的内容写明“不确定”。用户在对话中要求写得更详细或更简短时，按用户的要求写。'
const labels = {
  zh: ['原因：', '改动范围：', '能否撤销：', '拒绝以后：'],
  en: ['Reason:', 'Changes:', 'Undo:', 'If rejected:'],
}

function parseSetting(value) {
  if (!['off', 'brief', 'detailed'].includes(value?.level) ||
      !['zh', 'en'].includes(value.locale)) rulesFail('invalid-input')
  return { level: value.level, locale: value.locale }
}

export function createApprovalExplanations(dir) {
  let setting = readJsonConfig(dir, file, parseSetting, () => ({ level: 'off', locale: 'zh' }))
  return {
    read: () => ({ ...setting }),
    write({ level, locale = setting.locale }) {
      const next = parseSetting({ level, locale })
      writeJsonConfig(dir, file, next)
      setting = next
      return { ...setting }
    },
    prompt() {
      if (setting.level === 'off') return ''
      if (setting.level === 'brief') return brief
      return brief + '\n详细说明时，justification 固定写四行，第一行写上述原因，后三行依次说明改动范围、能否撤销和拒绝后的结果。行首依次使用' +
        labels[setting.locale].map(label => '“' + label + '”').join('、') + '。'
    },
  }
}

export function explanationFields(level, args) {
  if (level === 'off') return null
  const description = typeof args.description === 'string' ? args.description : null
  const reason = typeof args.justification === 'string' ? args.justification : null
  if (level === 'detailed' && reason) {
    const lines = reason.trim().split(/\r?\n/)
    for (const prefixes of Object.values(labels)) {
      if (lines.length !== 4 || !prefixes.every((prefix, i) => lines[i].startsWith(prefix))) continue
      const values = lines.map((line, i) => line.slice(prefixes[i].length).trim())
      if (values.every(Boolean)) {
        const [why, changes, undo, ifRejected] = values
        return { description, reason: why, changes, undo, ifRejected }
      }
    }
  }
  return { description, reason }
}

export function reviewDenied(reason) {
  return typeof reason === 'string' && reason.startsWith('Auto review denied tool ')
}

export function cardDetails({ req, call }, level) {
  const { args } = call
  const command = approvalCommandOf(call)
  const files = fileChanges(call)
  const guard = isWorkspaceGuardReason(req.reason) ? { kind: 'protected' } : null
  const explanation = explanationFields(level, args)
  const officialTitle = req.displayReason ?? req.reason ?? null
  return {
    title: guard || reviewDenied(req.reason) ? officialTitle : explanation?.description ?? officialTitle,
    command, files, guard, level, explanation,
    sandboxPermissions: args.sandbox_permissions ?? null,
  }
}
