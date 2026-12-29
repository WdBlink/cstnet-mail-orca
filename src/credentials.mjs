import { spawn } from 'node:child_process'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { configFilePath, validateAddress, validatePassword } from './settings.mjs'

const SECURITY_BIN = '/usr/bin/security'
// security's prompt and `-w` output are not byte-safe for non-ASCII secrets, so the keychain
// only ever holds this ASCII envelope.
const ENCODED_PREFIX = 'b64:'

function encodeSecret(password) {
  return ENCODED_PREFIX + Buffer.from(password, 'utf8').toString('base64')
}

function decodeSecret(stored) {
  return stored.startsWith(ENCODED_PREFIX)
    ? Buffer.from(stored.slice(ENCODED_PREFIX.length), 'base64').toString('utf8')
    : stored
}

function runSecurity(args, input) {
  return new Promise((resolve, reject) => {
    const child = spawn(SECURITY_BIN, args, { stdio: ['pipe', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk) => {
      stdout += chunk
    })
    child.stderr.on('data', (chunk) => {
      stderr += chunk
    })
    child.on('error', reject)
    child.on('close', (code) => resolve({ code, stdout, stderr }))
    if (input !== undefined) {
      child.stdin.end(input)
    } else {
      child.stdin.end()
    }
  })
}

export class KeychainStore {
  constructor({ service, run = runSecurity }) {
    this.service = service
    this.run = run
    this.kind = `macOS 钥匙串（服务 ${service}）`
  }

  async get(address) {
    const result = await this.run([
      'find-generic-password',
      '-a',
      address,
      '-s',
      this.service,
      '-w'
    ])
    if (result.code !== 0) return null
    return decodeSecret(result.stdout.replace(/\r?\n$/, ''))
  }

  async set(address, password) {
    // `security -i` takes the command on stdin and `-X` writes exact bytes, so nothing depends on
    // the interactive prompt and no secret reaches argv.
    const encoded = encodeSecret(password)
    const hex = Buffer.from(encoded, 'utf8').toString('hex')
    const command = (update) =>
      `add-generic-password ${update ? '-U ' : ''}-a "${address}" -s "${this.service}" -X ${hex}\n`
    const attempts = [
      () => this.run(['-i'], command(true)),
      async () => {
        await this.run(['delete-generic-password', '-a', address, '-s', this.service])
        return this.run(['-i'], command(false))
      }
    ]
    let problem = '未知错误'
    for (const attempt of attempts) {
      const result = await attempt()
      if (result.code !== 0) {
        problem = result.stderr.trim() || `security exit ${result.code}`
        continue
      }
      const stored = await this.get(address)
      if (stored === password) return
      problem =
        stored === null
          ? '写入后回读不到钥匙串条目'
          : `回读长度 ${stored.length} 与写入长度 ${password.length} 不一致`
    }
    throw new Error(`写入 macOS 钥匙串失败：${problem}。请重试 auth login`)
  }

  async delete(address) {
    await this.run(['delete-generic-password', '-a', address, '-s', this.service])
  }
}

export class FileStore {
  constructor({ file }) {
    this.file = file
    this.kind = `本地凭据文件 ${file}`
  }

  async #readAll() {
    try {
      const raw = await fs.readFile(this.file, 'utf8')
      const data = JSON.parse(raw)
      return data && typeof data === 'object' ? data : {}
    } catch (error) {
      if (error.code === 'ENOENT') return {}
      throw error
    }
  }

  async get(address) {
    const data = await this.#readAll()
    return typeof data[address] === 'string' ? data[address] : null
  }

  async set(address, password) {
    const data = await this.#readAll()
    data[address] = password
    await fs.mkdir(path.dirname(this.file), { recursive: true, mode: 0o700 })
    const temp = `${this.file}.${process.pid}.tmp`
    await fs.writeFile(temp, JSON.stringify(data, null, 2), { mode: 0o600 })
    await fs.chmod(temp, 0o600)
    await fs.rename(temp, this.file)
  }

  async delete(address) {
    const data = await this.#readAll()
    if (!(address in data)) return
    delete data[address]
    await fs.writeFile(this.file, JSON.stringify(data, null, 2), { mode: 0o600 })
    await fs.chmod(this.file, 0o600)
  }
}

export function createCredentialStore({ env = process.env, platform = process.platform } = {}) {
  if (platform === 'darwin' && env.CSTNET_MAIL_STORE !== 'file') {
    return new KeychainStore({
      service: env.CSTNET_MAIL_KEYCHAIN_SERVICE || 'cstnet-mail'
    })
  }
  const dir = env.CSTNET_MAIL_CONFIG_DIR
    ? env.CSTNET_MAIL_CONFIG_DIR
    : path.join(env.HOME || os.homedir(), '.config', 'cstnet-mail')
  return new FileStore({ file: path.join(dir, 'credentials.json') })
}

export async function readActiveAddress(env = process.env) {
  try {
    const raw = await fs.readFile(configFilePath(env), 'utf8')
    const data = JSON.parse(raw)
    return typeof data.address === 'string' ? data.address : null
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
}

export async function writeActiveAddress(env, address) {
  const file = configFilePath(env)
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
  const temp = `${file}.${process.pid}.tmp`
  await fs.writeFile(temp, JSON.stringify({ address }, null, 2), { mode: 0o600 })
  await fs.rename(temp, file)
}

export async function clearActiveAddress(env) {
  await fs.rm(configFilePath(env), { force: true })
}

export async function resolveCredentials({ env = process.env, store } = {}) {
  const rawAddress = env.CSTNET_MAIL_ADDRESS || (await readActiveAddress(env)) || ''
  if (!rawAddress) {
    throw new Error(
      '未配置中国科学院邮箱。请先在终端运行 npx -y github:WdBlink/cstnet-mail-orca#v1.0.2 auth login，并用网页端生成的 16 位客户端专用密码完成认证。'
    )
  }
  const address = validateAddress(rawAddress)
  const rawPassword =
    env.CSTNET_MAIL_PASSWORD || env.CSTNET_MAIL_CLIENT_PASSWORD || (await store.get(address)) || ''
  if (!rawPassword) {
    throw new Error(
      `未找到 ${address} 的客户端专用密码。请运行 npx -y github:WdBlink/cstnet-mail-orca#v1.0.2 auth login 保存凭据。`
    )
  }
  const password = validatePassword(rawPassword)
  return { address, password }
}
