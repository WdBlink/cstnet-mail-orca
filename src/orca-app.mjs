import { execFile } from 'node:child_process'
import { promises as fs } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { createConnection } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)
export const ORCA_APP_NAME = 'CAS-Mail'

export function callOrca(metadata, method, params) {
  return new Promise((resolve, reject) => {
    const endpoint = metadata.transports?.find((transport) => transport.kind === 'unix')?.endpoint
    if (typeof endpoint !== 'string' || typeof metadata.authToken !== 'string') {
      reject(new Error('Orca 本机运行时不可用，请先打开 Orca'))
      return
    }
    const id = randomUUID()
    const socket = createConnection(endpoint)
    let buffer = ''
    socket.setEncoding('utf8')
    socket.setTimeout(30000)
    socket.on('timeout', () => socket.destroy(new Error('Orca 请求超时')))
    socket.on('error', reject)
    socket.on('close', () => reject(new Error('Orca 连接已关闭')))
    socket.on('connect', () => {
      socket.write(`${JSON.stringify({
        id, authToken: metadata.authToken, method, params
      })}\n`)
    })
    socket.on('data', (chunk) => {
      buffer += chunk
      if (Buffer.byteLength(buffer) > 1024 * 1024) {
        socket.destroy(new Error('Orca 返回内容过大'))
        return
      }
      let newline
      while ((newline = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, newline)
        buffer = buffer.slice(newline + 1)
        try {
          const response = JSON.parse(line)
          if (response.id !== id) continue
          if (response.ok) resolve(response.result)
          else reject(new Error(`Orca: ${response.error?.message ?? '请求失败'}`))
        } catch {
          reject(new Error('Orca 返回格式错误'))
        }
        socket.destroy()
        return
      }
    })
  })
}

export async function orcaContext(selector, env = process.env) {
  const cli = env.ORCA_CLI_COMMAND || 'orca'
  const { stdout } = await run(cli, ['bot', 'list', '--json'], {
    env, timeout: 30000, maxBuffer: 1024 * 1024
  })
  const response = JSON.parse(stdout)
  const bots = (response.result ?? response).bots
  const bot = bots?.find((entry) => entry.name === selector || entry.id === selector)
  if (!bot) throw new Error(`找不到 bot：${selector}`)
  const root = env.ORCA_USER_DATA_PATH ||
    path.join(os.homedir(), 'Library', 'Application Support', 'orca')
  const metadata = JSON.parse(await fs.readFile(path.join(root, 'orca-runtime.json'), 'utf8'))
  return { metadata, bot }
}

export async function registerOrcaApp({ metadata, bot, url, token }) {
  const target = { botId: bot.id }
  const tools = await callOrca(metadata, 'bots.tools.list', target)
  const existing = tools.own.find((tool) => tool.name === ORCA_APP_NAME) ??
    tools.own.find((tool) =>
      tool.name === 'cstnet-mail' &&
      /^npx -y github:WdBlink\/cstnet-mail-orca#v\d+\.\d+\.\d+$/.test(tool.detail)
    )
  if (existing?.name === ORCA_APP_NAME && existing.detail !== url) {
    throw new Error('此 bot 已有其他地址的 CAS-Mail 应用，请先在 Orca 中检查')
  }
  const config = {
    name: ORCA_APP_NAME,
    url,
    transport: 'http',
    headers: [{ key: 'Authorization', value: `Bearer ${token}` }]
  }
  if (existing) {
    const details = await callOrca(metadata, 'bots.tools.details', {
      ...target, name: existing.name
    })
    await callOrca(metadata, 'bots.tools.update', {
      ...target, name: existing.name, version: details.version, config
    })
  } else {
    await callOrca(metadata, 'bots.tools.add', { ...target, config })
  }
  return { bot: bot.name, name: ORCA_APP_NAME, url }
}

export async function removeOrcaApp({ metadata, bot, url }) {
  const target = { botId: bot.id }
  const tools = await callOrca(metadata, 'bots.tools.list', target)
  const existing = tools.own.find((tool) => tool.name === ORCA_APP_NAME)
  if (!existing) return
  if (existing.detail !== url) {
    throw new Error('CAS-Mail 的地址不匹配，未移除该应用')
  }
  await callOrca(metadata, 'bots.tools.remove', { ...target, name: ORCA_APP_NAME })
}
