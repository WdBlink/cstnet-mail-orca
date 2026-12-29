import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import { configFilePath } from './settings.mjs'
import { startHttpServer } from './http-server.mjs'
import { orcaContext, registerOrcaApp, removeOrcaApp } from './orca-app.mjs'

const require = createRequire(import.meta.url)
const { version } = require('../package.json')
const run = promisify(execFile)
const PACKAGE_ROOT = fileURLToPath(new URL('..', import.meta.url))
const LABEL = 'dev.wdblink.cstnet-mail'
const DEFAULT_PORT = 18764
const AppConfig = z.object({
  port: z.number().int().min(1024).max(65535),
  token: z.string().regex(/^[A-Za-z0-9_-]{43}$/)
})

export function appPaths(env = process.env) {
  const directory = path.dirname(configFilePath(env))
  return {
    directory,
    config: path.join(directory, 'connector.json'),
    runtime: path.join(directory, 'connector-runtime', version),
    log: path.join(directory, 'connector.log'),
    plist: path.join(os.homedir(), 'Library', 'LaunchAgents', `${LABEL}.plist`)
  }
}

export async function readAppConfig(env = process.env) {
  const file = appPaths(env).config
  const stat = await fs.stat(file)
  if (stat.mode & 0o077) throw new Error('connector.json 权限必须为 0600')
  return AppConfig.parse(JSON.parse(await fs.readFile(file, 'utf8')))
}

export async function ensureAppConfig(env = process.env, port) {
  let config
  try {
    config = await readAppConfig(env)
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    config = { port: DEFAULT_PORT, token: randomBytes(32).toString('base64url') }
  }
  config = AppConfig.parse({ ...config, ...(port === undefined ? {} : { port }) })
  const files = appPaths(env)
  await fs.mkdir(files.directory, { recursive: true, mode: 0o700 })
  const temporary = `${files.config}.${process.pid}.tmp`
  try {
    await fs.writeFile(temporary, JSON.stringify(config, null, 2), { mode: 0o600, flag: 'wx' })
    await fs.rename(temporary, files.config)
  } finally {
    await fs.rm(temporary, { force: true })
  }
  return config
}

function xml(value) {
  return value.replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;'
  })[character])
}

export function launchAgentPlist({ node, runtime, directory, log, executablePath }) {
  const argumentsXml = [node, path.join(runtime, 'bin', 'cstnet-mail.mjs'), 'app', 'serve']
    .map((argument) => `<string>${xml(argument)}</string>`).join('')
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>${LABEL}</string>
<key>ProgramArguments</key><array>${argumentsXml}</array>
<key>EnvironmentVariables</key><dict>
<key>CSTNET_MAIL_CONFIG_DIR</key><string>${xml(directory)}</string>
<key>PATH</key><string>${xml(executablePath)}</string>
</dict>
<key>RunAtLoad</key><true/>
<key>KeepAlive</key><true/>
<key>ThrottleInterval</key><integer>30</integer>
<key>StandardOutPath</key><string>${xml(log)}</string>
<key>StandardErrorPath</key><string>${xml(log)}</string>
</dict></plist>
`
}

export async function connectorHealth(config) {
  const response = await fetch(`http://127.0.0.1:${config.port}/health`, {
    headers: { Authorization: `Bearer ${config.token}` },
    signal: AbortSignal.timeout(2000),
    redirect: 'error'
  })
  if (!response.ok) throw new Error(`连接器健康检查失败：HTTP ${response.status}`)
  const result = await response.json()
  if (result.name !== 'CAS Mail' || result.ok !== true) throw new Error('端口上运行的不是 CAS Mail')
  return result
}

export async function stopLaunchAgent(runCommand = run) {
  const target = `gui/${process.getuid()}/${LABEL}`
  try {
    await runCommand('/bin/launchctl', ['print', target], { timeout: 10000 })
  } catch (error) {
    if (error.code === 113) return
    throw error
  }
  await runCommand('/bin/launchctl', ['bootout', target], { timeout: 10000 })
  for (let attempt = 0; attempt < 40; attempt += 1) {
    try {
      await runCommand('/bin/launchctl', ['print', target], { timeout: 10000 })
    } catch (error) {
      if (error.code === 113) return
      throw error
    }
    await delay(250)
  }
  throw new Error('macOS 尚未完成旧连接器服务的卸载，请稍后重新运行')
}

async function install({ flags, env, stdout, stderr }) {
  const context = flags.bot ? await orcaContext(flags.bot, env) : null
  const files = appPaths(env)
  let previous
  try {
    previous = await readAppConfig(env)
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  if (previous && flags.port !== undefined && previous.port !== flags.port) {
    throw new Error('已安装的应用不能直接换端口，请先 app uninstall 后重新安装')
  }
  stderr.write('正在准备本机连接器运行环境…\n')
  await fs.mkdir(files.runtime, { recursive: true, mode: 0o700 })
  for (const entry of ['bin', 'src', 'package.json', 'npm-shrinkwrap.json']) {
    await fs.cp(path.join(PACKAGE_ROOT, entry), path.join(files.runtime, entry), { recursive: true })
  }
  await run('npm', [
    'ci', '--prefix', files.runtime, '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund'
  ], { env, timeout: 180000, maxBuffer: 1024 * 1024 })
  const config = await ensureAppConfig(env, flags.port)
  const { stdout: nodePath } = await run('/usr/bin/which', ['node'], { env })
  const executablePath = `${path.dirname(nodePath.trim())}:/usr/bin:/bin:/usr/sbin:/sbin`
  const log = await fs.open(files.log, 'a', 0o600)
  await log.chmod(0o600)
  await log.close()
  await fs.mkdir(path.dirname(files.plist), { recursive: true })
  await stopLaunchAgent()
  await fs.writeFile(files.plist, launchAgentPlist({
    node: nodePath.trim(), ...files, executablePath
  }), { mode: 0o600 })
  await run('/bin/launchctl', ['bootstrap', `gui/${process.getuid()}`, files.plist], {
    timeout: 10000
  })
  let health
  for (let attempt = 0; attempt < 40; attempt += 1) {
    try {
      health = await connectorHealth(config)
      if (health.version !== version) throw new Error('连接器运行版本不匹配')
      break
    } catch {
      await delay(250)
    }
  }
  if (!health || health.version !== version) {
    await stopLaunchAgent()
    throw new Error(`连接器启动失败，请查看 ${files.log}`)
  }
  const url = `http://127.0.0.1:${config.port}/mcp`
  stdout.write(`CAS Mail v${version} 本机应用已运行：${url}\n`)
  if (context) {
    const registered = await registerOrcaApp({ ...context, url, token: config.token })
    stdout.write(`已添加到 ${registered.bot} → 连接器 → CAS Mail（自定义应用）。\n`)
  } else {
    stdout.write('运行 app install --bot <bot名称> 将应用加入 Orca 的连接器页。\n')
  }
  stdout.write('已启用登录后自启动；邮箱凭据继续使用本机钥匙串，访问令牌不会输出。\n')
}

async function uninstall({ flags, env, stdout }) {
  const config = await readAppConfig(env)
  if (flags.bot) {
    const context = await orcaContext(flags.bot, env)
    await removeOrcaApp({
      ...context, url: `http://127.0.0.1:${config.port}/mcp`
    })
  }
  const files = appPaths(env)
  await stopLaunchAgent()
  await fs.rm(files.plist, { force: true })
  await fs.rm(files.config, { force: true })
  stdout.write('本机连接器已停止并移除自启动；邮箱钥匙串凭据保留。\n')
}

export async function runAppCli(action, args, { env, stdout, stderr }) {
  const flags = {}
  for (let index = 0; index < args.length; index += 1) {
    const key = args[index]
    const value = args[index + 1]
    if (!['--bot', '--port'].includes(key) || !value || value.startsWith('--')) {
      throw new Error(`未知参数或缺少参数值：${key}`)
    }
    flags[key.slice(2)] = key === '--port' ? Number(value) : value
    index += 1
  }
  if (flags.port !== undefined) AppConfig.shape.port.parse(flags.port)
  if (!['install', 'serve', 'status', 'uninstall'].includes(action)) {
    throw new Error('用法：app install [--bot <名称>] [--port <端口>] | serve | status | uninstall [--bot <名称>]')
  }
  if (flags.port !== undefined && action !== 'install') {
    throw new Error('--port 仅用于 app install')
  }
  if (flags.bot && !['install', 'uninstall'].includes(action)) {
    throw new Error('--bot 仅用于 app install 或 app uninstall')
  }
  if (['install', 'uninstall'].includes(action) && process.platform !== 'darwin') {
    throw new Error('应用自启动安装目前仅支持 macOS')
  }
  if (action === 'install') await install({ flags, env, stdout, stderr })
  if (action === 'uninstall') await uninstall({ flags, env, stdout })
  if (action === 'status') {
    const config = await readAppConfig(env)
    const health = await connectorHealth(config)
    stdout.write(`CAS Mail v${health.version} 已运行：http://127.0.0.1:${config.port}/mcp\n`)
  }
  if (action === 'serve') {
    const config = await readAppConfig(env)
    const server = await startHttpServer(config)
    stdout.write(`CAS Mail v${version} listening on ${server.url}\n`)
    const shutdown = async () => {
      process.removeListener('SIGTERM', shutdown)
      process.removeListener('SIGINT', shutdown)
      await server.close()
    }
    process.once('SIGTERM', shutdown)
    process.once('SIGINT', shutdown)
  }
  return 0
}
