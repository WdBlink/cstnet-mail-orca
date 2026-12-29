import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Readable, Writable } from 'node:stream'
import test from 'node:test'
import hoodiecrow from 'hoodiecrow-imap'
import { runCli } from '../src/cli.mjs'
import { FileStore, readActiveAddress } from '../src/credentials.mjs'

const ADDRESS = 'researcher@cstnet.ac.cn'
const PASSWORD = '{{SECRET_x97wq3a2}}'

function capture() {
  const chunks = []
  return {
    stream: new Writable({
      write(chunk, _encoding, callback) {
        chunks.push(chunk.toString())
        callback()
      }
    }),
    text: () => chunks.join('')
  }
}

async function startImap() {
  const imap = hoodiecrow({
    secureConnection: true,
    users: { [ADDRESS]: { password: PASSWORD } }
  })
  await new Promise((resolve) => imap.listen(0, '127.0.0.1', resolve))
  return imap
}

test('auth login, status, and logout use the local credential store', async (t) => {
  const imap = await startImap()
  const dir = await mkdtemp(path.join(os.tmpdir(), 'cstnet-cli-'))
  t.after(async () => {
    imap.close()
    await rm(dir, { recursive: true, force: true })
  })
  const env = {
    CSTNET_MAIL_CONFIG_DIR: dir,
    CSTNET_MAIL_IMAP_HOST: '127.0.0.1',
    CSTNET_MAIL_IMAP_PORT: String(imap.address().port),
    CSTNET_MAIL_TLS_REJECT_UNAUTHORIZED: '0'
  }
  const store = new FileStore({ file: path.join(dir, 'credentials.json') })

  const loginOut = capture()
  const loginErr = capture()
  const loginCode = await runCli(['auth', 'login'], {
    env,
    stdin: Readable.from([`${ADDRESS}\n`, `${PASSWORD}\n`]),
    stdout: loginOut.stream,
    stderr: loginErr.stream,
    store
  })
  assert.equal(loginCode, 0, loginErr.text())
  assert.match(loginOut.text(), /认证成功/)
  assert.equal(await store.get(ADDRESS), PASSWORD)
  assert.equal(await readActiveAddress(env), ADDRESS)
  assert.equal(loginOut.text().includes(PASSWORD), false)
  assert.equal(loginErr.text().includes(PASSWORD), false)

  const statusOut = capture()
  const statusCode = await runCli(['auth', 'status'], {
    env,
    stdout: statusOut.stream,
    stderr: capture().stream,
    store
  })
  assert.equal(statusCode, 0)
  assert.match(statusOut.text(), new RegExp(`已连接：${ADDRESS}`))

  const logoutOut = capture()
  const logoutCode = await runCli(['auth', 'logout'], {
    env,
    stdout: logoutOut.stream,
    stderr: capture().stream,
    store
  })
  assert.equal(logoutCode, 0)
  assert.equal(await store.get(ADDRESS), null)
  assert.equal(await readActiveAddress(env), null)
})

test('auth login does not store a wrong password', async (t) => {
  const imap = await startImap()
  const dir = await mkdtemp(path.join(os.tmpdir(), 'cstnet-cli-bad-'))
  t.after(async () => {
    imap.close()
    await rm(dir, { recursive: true, force: true })
  })
  const env = {
    CSTNET_MAIL_CONFIG_DIR: dir,
    CSTNET_MAIL_IMAP_HOST: '127.0.0.1',
    CSTNET_MAIL_IMAP_PORT: String(imap.address().port),
    CSTNET_MAIL_TLS_REJECT_UNAUTHORIZED: '0'
  }
  const store = new FileStore({ file: path.join(dir, 'credentials.json') })
  const err = capture()
  const code = await runCli(['auth', 'login', '--address', ADDRESS], {
    env,
    stdin: Readable.from(['wrong-password\n']),
    stdout: capture().stream,
    stderr: err.stream,
    store
  })
  assert.equal(code, 1)
  assert.match(err.text(), /客户端专用密码/)
  assert.equal(await store.get(ADDRESS), null)
  assert.equal(await readActiveAddress(env), null)
})
