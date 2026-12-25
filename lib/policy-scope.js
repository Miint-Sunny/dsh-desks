/** 当前会话的审批策略和真实项目目录，不读取项目正文。 */
import {realpath} from 'node:fs/promises'
import {relative,isAbsolute} from 'node:path'
import {gitProjectPath} from './git-runner.js'
import {createHash} from 'node:crypto'
export const policyHash=value=>createHash('sha256').update(value).digest('hex')
/** 按宿主的优先级读取会话覆盖值和默认策略。缺少审批通道时，ask 由宿主拒绝。 */
export function effectiveApprovalPolicy(approval, session) {
  if (!approval || !session) return 'ask'
  return approval.overrideOf(session) ?? approval.config?.policy ?? 'ask'
}
/** Git 工作树分别计项目；非 Git 使用包含当前目录的原工作区。 */
export async function policyProject(cwd,workspace,timeoutMs=3000,signal){
 const current=await realpath(cwd);let path=current
 if(workspace){const root=await realpath(workspace),rel=relative(root,current);if(rel===''||!rel.startsWith('..')&&!isAbsolute(rel))path=root}
 try{const{stdout}=await gitProjectPath(current,['--show-toplevel'],{timeout:timeoutMs,signal});path=await realpath(stdout.trim())}
 catch(error){if(error.code!==128||!error.stderr?.includes('not a git repository'))throw error}
 return{path,key:policyHash(path)}
}
