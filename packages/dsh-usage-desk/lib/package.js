/** 本包的包名，读自 package.json：整包和拆出的四个台共用同一份源码，只有包名不同。 */
import { readFileSync } from 'node:fs'

export const packageName = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).name
