import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { chmod, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import {
  appPaths, connectorHealth, ensureAppConfig, launchAgentPlist, readAppConfig, runAppCli,
  stopLaunchAgent
} from '../src/app.mjs'

test('app config keeps a private persistent token separate from mailbox credentials', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'cstnet-app-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const env = { CSTNET_MAIL_CONFIG_DIR: directory }
  const mailbox = path.join(directory, 'config.json')
  await writeFile(mailbox, JSON.stringify({ address: 'researcher@cstnet.ac.cn' }))
  const first = await ensureAppConfig(env, 18764)
  const second = await ensureAppConfig(env)
  assert.equal(first.token.length, 43)
  assert.deepEqual(first, second)
  assert.equal((await stat(appPaths(env).config)).mode & 0o777, 0o600)
  assert.equal(JSON.parse(await readFile(mailbox, 'utf8')).address, 'researcher@cstnet.ac.cn')
  await chmod(appPaths(env).config, 0o644)
  await assert.rejects(readAppConfig(env), /0600/)
})

test('app config rejects invalid files and ports instead of replacing their tokens', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'cstnet-app-invalid-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const env = { CSTNET_MAIL_CONFIG_DIR: directory }
  const config = await ensureAppConfig(env)
  await assert.rejects(ensureAppConfig(env, 0))
  await assert.rejects(ensureAppConfig(env, 65536))
  assert.equal((await readAppConfig(env)).token, config.token)
  await writeFile(appPaths(env).config, '{', { mode: 0o600 })
  await assert.rejects(ensureAppConfig(env))
})

test('launch agent uses a stable runtime and contains no mailbox password or token', () => {
  const plist = launchAgentPlist({
    node: '/opt/homebrew/bin/node',
    runtime: '/Users/example/Library/Application Support/CAS & Mail/runtime',
    directory: '/Users/example/.config/cstnet-mail',
    log: '/Users/example/.config/cstnet-mail/connector.log',
    executablePath: '/opt/homebrew/bin:/usr/bin:/bin'
  })
  assert.match(plist, /CAS &amp; Mail\/runtime\/bin\/cstnet-mail.mjs/)
  assert.match(plist, /<string>app<\/string><string>serve<\/string>/)
  assert.equal(/PASSWORD|Authorization|Bearer|authToken/.test(plist), false)
})

test('app waits for launchd to remove the previous job before installing its replacement', async () => {
  const calls = []
  let reads = 0
  await stopLaunchAgent(async (command, args) => {
    assert.equal(command, '/bin/launchctl')
    calls.push(args[0])
    if (args[0] === 'print') {
      reads += 1
      if (reads === 3) throw Object.assign(new Error('not registered'), { code: 113 })
    }
  })
  assert.deepEqual(calls, ['print', 'bootout', 'print', 'print'])
  await stopLaunchAgent(async () => {
    throw Object.assign(new Error('not registered'), { code: 113 })
  })
  await assert.rejects(stopLaunchAgent(async () => {
    throw Object.assign(new Error('access denied'), { code: 1 })
  }), /access denied/)
})

test('app CLI rejects unsupported options before changing any application state', async () => {
  const options = { env: {}, stdout: { write() {} }, stderr: { write() {} } }
  await assert.rejects(runAppCli('status', ['--port', '18764'], options), /仅用于/)
  await assert.rejects(runAppCli('serve', ['--bot', 'test'], options), /仅用于/)
  await assert.rejects(runAppCli('install', ['--port', '18764junk'], options))
  await assert.rejects(runAppCli('install', ['--bot'], options), /缺少/)
  await assert.rejects(runAppCli('unknown', [], options), /用法/)
})

test('installed app entry stays running, answers status, and shuts down on SIGTERM', {
  timeout: 10000
}, async (context) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'cstnet-app-serve-'))
  const reservation = createServer()
  await new Promise((resolve) => reservation.listen(0, '127.0.0.1', resolve))
  const port = reservation.address().port
  await new Promise((resolve) => reservation.close(resolve))
  const env = { ...process.env, CSTNET_MAIL_CONFIG_DIR: directory }
  const config = await ensureAppConfig(env, port)
  const child = spawn(process.execPath, [
    fileURLToPath(new URL('../bin/cstnet-mail.mjs', import.meta.url)), 'app', 'serve'
  ], { env, stdio: ['ignore', 'pipe', 'pipe'] })
  const exited = once(child, 'exit')
  context.after(async () => {
    child.kill('SIGKILL')
    await exited
    await rm(directory, { recursive: true, force: true })
  })
  const [started] = await once(child.stdout, 'data', { signal: AbortSignal.timeout(5000) })
  assert.match(started.toString(), new RegExp(`listening on http://127.0.0.1:${port}/mcp`))
  assert.equal((await connectorHealth(config)).ok, true)
  let status = ''
  assert.equal(await runAppCli('status', [], {
    env, stdout: { write(value) { status += value } }, stderr: { write() {} }
  }), 0)
  assert.match(status, /已运行/)
  assert.equal(status.includes(config.token), false)
  child.kill('SIGTERM')
  const [code, signal] = await exited
  assert.equal(code, 0)
  assert.equal(signal, null)
})
