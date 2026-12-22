// Docker 工具共用的版本配置解析模块定位：镜像内为 /opt/ga-onebot/profile，仓库内直接用插件源码。
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

export async function loadProfileModules() {
  const candidates = [
    process.env.GA_PROFILE_MODULE_DIR,
    join(import.meta.dirname, 'profile'),
    resolve(import.meta.dirname, '..', 'plugin', 'src', 'qqProtocol', 'direct-lib', 'qsign'),
  ].filter(Boolean)
  for (const directory of candidates) {
    if (!existsSync(join(directory, 'profile-node.js'))) continue
    const [document, node, validation] = await Promise.all([
      import(pathToFileURL(join(directory, 'profile-document.js')).href),
      import(pathToFileURL(join(directory, 'profile-node.js')).href),
      import(pathToFileURL(join(directory, 'state-validation.js')).href),
    ])
    return { directory, document, node, validation }
  }
  throw new Error('找不到共享版本配置解析模块')
}
