/** 耗时的计算分成多步，步与步之间可以让出主线程，DSH 的流式输出和界面请求不必等它全部算完。 */
import { setImmediate } from 'node:timers/promises'

/** 每处理这么多条记录停一次。 */
export const STEP_ROWS = 2000

/** 返回一个检查点：主线程连续占用超过 8 毫秒时让出一次，否则立即继续。 */
export function createPause() {
  let since = performance.now()
  return async () => {
    if (performance.now() - since < 8) return
    await setImmediate()
    since = performance.now()
  }
}

/** 不停顿，直接算到结束。@param {Generator} steps 分步的计算。@returns {any} 计算结果。 */
export function finishSteps(steps) {
  for (;;) {
    const { done, value } = steps.next()
    if (done) return value
  }
}

/** 每步之后经过检查点再继续。@param {Generator} steps 分步的计算。@param {function(): Promise<void>} [pause] 检查点。@returns {Promise<any>} 计算结果。 */
export async function pacedSteps(steps, pause = createPause()) {
  for (;;) {
    const { done, value } = steps.next()
    if (done) return value
    await pause()
  }
}
