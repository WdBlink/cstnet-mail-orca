import { createRequire } from 'node:module'
import readline from 'node:readline'
import {
  clearActiveAddress,
  createCredentialStore,
  readActiveAddress,
  resolveCredentials,
  writeActiveAddress
} from './credentials.mjs'
import { CasMailClient } from './mail-client.mjs'
import { resolveSettings, validateAddress, validatePassword } from './settings.mjs'

const require = createRequire(import.meta.url)
const { version } = require('../package.json')

export const HELP = `cstnet-mail ${version} — 中国科学院邮件系统（mail.cstnet.cn）认证与 MCP 服务

用法:
  cstnet-mail                      启动 MCP stdio 服务（Orca 自动调用）
  cstnet-mail auth login [--address <邮箱>]
                                   用客户端专用密码认证并保存到本地安全存储
  cstnet-mail auth status          检查当前邮箱连接状态
  cstnet-mail auth logout [--address <邮箱>]
                                   删除已保存的本地凭据
  cstnet-mail app install --bot <名称>
                                   安装本机 HTTP 应用并添加到 Orca 的连接器页（macOS）
  cstnet-mail app status           检查本机应用运行状态
  cstnet-mail app uninstall --bot <名称>
                                   移除 bot 应用与本机自启动，保留邮箱凭据
  cstnet-mail --help               显示帮助
  cstnet-mail --version            显示版本

准备客户端专用密码（不是网页登录密码）:
  1. 登录 https://mail.cstnet.cn/
  2. 设置 → 个人信息 → 邮箱密码 → 客户端专用密码 → 生成（16 位）
  3. 运行 cstnet-mail auth login 并粘贴该专用密码

服务器参数（官方）:
  IMAP: mail.cstnet.cn:993（或 996），SSL/TLS
  SMTP: mail.cstnet.cn:465（或 994），SSL/TLS，需要身份验证
  账号: 完整邮箱地址
`

function parseArgs(argv) {
  const flags = {}
  const positional = []
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]
    if (token === '--address' || token === '-a') {
      flags.address = argv[i + 1]
      i += 1
    } else if (token.startsWith('--address=')) {
      flags.address = token.slice('--address='.length)
    } else if (token.startsWith('-')) {
      throw new Error(`未知参数: ${token}`)
    } else {
      positional.push(token)
    }
  }
  return { flags, positional }
}

function readPipedLines(stdin) {
  return new Promise((resolve, reject) => {
    let data = ''
    stdin.setEncoding('utf8')
    stdin.on('data', (chunk) => {
      data += chunk
    })
    stdin.on('end', () => resolve(data.split(/\r?\n/)))
    stdin.on('error', reject)
  })
}

function promptLine(question, { stdin, stderr }) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: stdin, output: stderr, terminal: true })
    rl.question(question, (answer) => {
      rl.close()
      resolve(answer)
    })
  })
}

function promptHidden(question, { stdin, stderr }) {
  return new Promise((resolve, reject) => {
    stderr.write(question)
    if (!stdin.isTTY) {
      let data = ''
      stdin.setEncoding('utf8')
      stdin.on('data', (chunk) => {
        data += chunk
        const newline = data.indexOf('\n')
        if (newline !== -1) {
          stdin.pause()
          resolve(data.slice(0, newline).replace(/\r$/, ''))
        }
      })
      stdin.on('error', reject)
      return
    }
    stdin.setRawMode(true)
    stdin.resume()
    stdin.setEncoding('utf8')
    let value = ''
    const cleanup = () => {
      stdin.setRawMode(false)
      stdin.pause()
      stdin.removeListener('data', onData)
    }
    const onData = (chunk) => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n') {
          cleanup()
          stderr.write('\n')
          resolve(value)
          return
        }
        if (ch === '\u0003') {
          cleanup()
          stderr.write('\n')
          reject(new Error('已取消'))
          return
        }
        if (ch === '\u007f' || ch === '\b') {
          value = value.slice(0, -1)
          continue
        }
        if (ch >= ' ') value += ch
      }
    }
    stdin.on('data', onData)
  })
}

async function login({ flags, env, stdin, stdout, stderr, store }) {
  let address = flags.address
  let piped = null
  if (!stdin.isTTY) {
    piped = await readPipedLines(stdin)
  }
  if (!address) {
    address = stdin.isTTY
      ? await promptLine('中国科学院邮箱地址: ', { stdin, stderr })
      : (piped.shift() ?? '')
  }
  address = validateAddress(address)
  const password = stdin.isTTY
    ? await promptHidden('客户端专用密码（16 位，输入不显示）: ', { stdin, stderr })
    : (piped.shift() ?? '')
  validatePassword(password)

  const client = new CasMailClient({
    settings: resolveSettings(env),
    credentials: { address, password }
  })
  stderr.write('正在验证 IMAP 登录…\n')
  const status = await client.verify()
  await store.set(address, password)
  await writeActiveAddress(env, address)
  stdout.write(
    `认证成功：${status.address}\n` +
      `IMAP ${status.imapHost}:${status.imapPort}，文件夹 ${status.folders} 个。\n` +
      `凭据已保存到 ${store.kind}。\n`
  )
  return 0
}

async function status({ env, stdout, store }) {
  const credentials = await resolveCredentials({ env, store })
  const client = new CasMailClient({
    settings: resolveSettings(env),
    credentials
  })
  const result = await client.verify()
  stdout.write(
    `已连接：${result.address}\n` +
      `IMAP ${result.imapHost}:${result.imapPort}，文件夹 ${result.folders} 个。\n`
  )
  return 0
}

async function logout({ flags, env, stdout, store }) {
  const address =
    flags.address ||
    env.CSTNET_MAIL_ADDRESS ||
    (await readActiveAddress(env)) ||
    ''
  if (!address) {
    stdout.write('没有已保存的邮箱凭据。\n')
    return 0
  }
  const normalized = validateAddress(address)
  await store.delete(normalized)
  const active = await readActiveAddress(env)
  if (!active || active === normalized) await clearActiveAddress(env)
  stdout.write(`已移除本地凭据：${normalized}\n`)
  if (env.CSTNET_MAIL_PASSWORD || env.CSTNET_MAIL_CLIENT_PASSWORD) {
    stdout.write('提示：当前环境变量仍提供密码，MCP 服务会继续使用环境变量。\n')
  }
  return 0
}

export async function runCli(
  argv,
  {
    env = process.env,
    stdin = process.stdin,
    stdout = process.stdout,
    stderr = process.stderr,
    store = createCredentialStore({ env })
  } = {}
) {
  const [command, action, ...rest] = argv
  if (!command || command === '--help' || command === '-h' || command === 'help') {
    stdout.write(HELP)
    return 0
  }
  if (command === '--version' || command === '-v') {
    stdout.write(`${version}\n`)
    return 0
  }
  if (command !== 'auth' && command !== 'app') {
    stderr.write(`未知命令: ${command}\n\n${HELP}`)
    return 2
  }
  try {
    if (command === 'app') {
      const { runAppCli } = await import('./app.mjs')
      return await runAppCli(action, rest, { env, stdout, stderr })
    }
    if (action === 'login') {
      const { flags } = parseArgs(rest)
      return await login({ flags, env, stdin, stdout, stderr, store })
    }
    if (action === 'status') {
      return await status({ env, stdout, store })
    }
    if (action === 'logout') {
      const { flags } = parseArgs(rest)
      return await logout({ flags, env, stdout, store })
    }
    stderr.write(`未知 auth 子命令: ${action ?? '(空)'}\n\n${HELP}`)
    return 2
  } catch (error) {
    stderr.write(`${error?.message ?? String(error)}\n`)
    return 1
  }
}
