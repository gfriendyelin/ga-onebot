// GA OneBot B5.5 default instance. Read only. No HTTP requests or login.
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
const root = path.resolve(process.argv[2] || process.env.LLBOT_DATA_DIR || '/app/llbot/data')
const plugin = '@luckylillia-dev/plugin-nt-protocol'
let step = '数据卷'

function inspect(file, label, type, optional = false) {
  step = label
  const stat = fs.lstatSync(file, { throwIfNoEntry: false })
  if (!stat && optional) return null
  if (!stat) throw Object.assign(new Error(), { code: 'ENOENT' })
  if (stat.isSymbolicLink() || !(type === 'dir' ? stat.isDirectory() : stat.isFile())) {
    throw Object.assign(new Error(), { code: 'UNEXPECTED_FILE_TYPE' })
  }
  return stat
}

function run() {
  inspect(root, '数据卷', 'dir')
  const instance = path.join(root, 'instances', 'default')
  inspect(path.dirname(instance), 'instances', 'dir')
  inspect(instance, 'default', 'dir')
  const config = path.join(instance, 'plugins.json')
  if (inspect(config, 'plugins.json', 'file').size > 8 * 1024 * 1024) throw new Error()
  const settings = JSON.parse(fs.readFileSync(config, 'utf8'))
  const entries = settings.entries.filter(e => e.name === plugin)
  const sign = entries[0]?.config?.sign
  if (entries.length !== 1 || entries[0].id !== 'b5300001' || sign?.provider !== 'qsign' ||
      sign.qsign?.runtime !== 'linux-3.2.36-55173') throw new Error()
  const url = new URL(sign.qsign.baseUrl)
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
      url.pathname !== '/' || url.search || url.hash) throw new Error()
  console.log('上次写入插件配置的 QSign API Key 为' + (sign.qsign.apiKey ? '非空值（未验证是否正确）' : '空值'))
  console.log('配置中的自动恢复' + (sign.qsign.autoRecover === true ? '已启用' : '未启用'))

  const host = path.join(root, 'plugin-data', plugin.replace('/', '+'))
  inspect(path.dirname(host), 'plugin-data', 'dir')
  inspect(host, '协议插件目录', 'dir')
  const guidFile = path.join(host, 'machine_guid.bin')
  if (inspect(guidFile, 'machine_guid.bin', 'file').size !== 16) throw new Error()
  const guid = fs.readFileSync(guidFile).toString('hex')
  if (guid.length !== 32) throw new Error()
  const key = createHash('sha256').update(url.origin + '\0' + guid).digest('hex')
  const dir = path.join(host, 'qsign-state')
  const stat = inspect(dir, 'qsign-state', 'dir', true)
  if (!stat) {
    console.log('qsign-state 目录不存在。检查挂载路径和父目录权限。')
    return
  }
  if (process.platform === 'linux') {
    console.log('只读检查身份 UID/GID ' + process.getuid() + '/' + process.getgid())
    console.log('状态目录 UID/GID ' + stat.uid + '/' + stat.gid + '，权限 ' + (stat.mode & 0o777).toString(8))
  }
  const names = fs.readdirSync(dir)
  const suffixes = ['.lock', '.recovery.json']
  const matches = suffixes.map(s => Boolean(inspect(path.join(dir, key + s), s, 'file', true)))
  for (const [i, suffix] of suffixes.entries()) console.log('当前设备 ' + suffix + (matches[i] ? ' 存在' : ' 未找到'))
  if (matches.some(Boolean)) {
    const prefix = key.slice(0, 12)
    const unique = names.filter(n => n.startsWith(prefix) && /^[a-f0-9]{64}\.(lock|recovery\.json)$/.test(n)).every(n => suffixes.some(s => n === key + s))
    console.log(unique ? '本机核对用文件名前缀 ' + prefix : '文件名前缀不唯一，请勿移动任何文件。')
  }
  console.log('其他设备或地址的状态文件数量 ' +
    names.filter(n => /^[a-f0-9]{64}\.(lock|recovery\.json)$/.test(n) && !n.startsWith(key + '.')).length)
  console.log('未测试写权限或远端会话。运行中的实例可正常持有这两个文件。')
}

try { run() } catch (e) {
  const known = ['ENOENT', 'EACCES', 'EPERM', 'EIO', 'ENOTDIR', 'UNEXPECTED_FILE_TYPE']
  console.error('无法检查 ' + step + '（' + (known.includes(e.code) ? e.code : '格式或版本不匹配') + '）。请保留原文件。')
  process.exitCode = 1
}
