import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  FileStore,
  KeychainStore,
  clearActiveAddress,
  readActiveAddress,
  resolveCredentials,
  writeActiveAddress
} from '../src/credentials.mjs'

const ADDRESS = 'researcher@cstnet.ac.cn'
const PASSWORD = '{{SECRET_4qnwtu9d}}'

test('FileStore stores credentials with owner-only permissions', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'cstnet-cred-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const store = new FileStore({ file: path.join(dir, 'credentials.json') })
  assert.equal(await store.get(ADDRESS), null)
  await store.set(ADDRESS, PASSWORD)
  assert.equal(await store.get(ADDRESS), PASSWORD)
  const mode = (await stat(store.file)).mode & 0o777
  assert.equal(mode, 0o600)
  assert.equal(JSON.parse(await readFile(store.file, 'utf8'))[ADDRESS], PASSWORD)
  await store.delete(ADDRESS)
  assert.equal(await store.get(ADDRESS), null)
})

test('KeychainStore keeps the password out of argv and survives non-ASCII secrets', async () => {
  const calls = []
  let stored = null
  const store = new KeychainStore({
    service: 'cstnet-mail',
    run: async (args, input) => {
      calls.push({ args, input })
      if (args[0] === 'add-generic-password') {
        stored = input.split('\n')[0]
        return { code: 0, stdout: '', stderr: '' }
      }
      if (args[0] === 'find-generic-password') {
        return { code: 0, stdout: `${stored}\n`, stderr: '' }
      }
      return { code: 0, stdout: '', stderr: '' }
    }
  })
  for (const secret of [PASSWORD, `ab中文字符cd${PASSWORD}`.slice(0, 24), 'emoji😀pass1234']) {
    await store.set(ADDRESS, secret)
    assert.equal(await store.get(ADDRESS), secret)
    const write = calls.findLast((call) => call.args[0] === 'add-generic-password')
    assert.equal(write.args.includes(secret), false)
    assert.equal(write.input.includes(secret), false)
    assert.equal(write.args.at(-1), '-w')
  }
  await store.delete(ADDRESS)
})

test('KeychainStore reads legacy plaintext entries and rejects a mangled write', async () => {
  const legacy = new KeychainStore({
    service: 'cstnet-mail',
    run: async () => ({ code: 0, stdout: `${PASSWORD}\n`, stderr: '' })
  })
  assert.equal(await legacy.get(ADDRESS), PASSWORD)

  const broken = new KeychainStore({
    service: 'cstnet-mail',
    run: async (args) =>
      args[0] === 'find-generic-password'
        ? { code: 0, stdout: 'truncated\n', stderr: '' }
        : { code: 0, stdout: '', stderr: '' }
  })
  await assert.rejects(() => broken.set(ADDRESS, PASSWORD), /回读校验失败/)
})

test('active address round-trips and resolveCredentials uses env overrides', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'cstnet-cfg-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const env = { CSTNET_MAIL_CONFIG_DIR: dir }
  assert.equal(await readActiveAddress(env), null)
  await writeActiveAddress(env, ADDRESS)
  assert.equal(await readActiveAddress(env), ADDRESS)
  const store = new FileStore({ file: path.join(dir, 'credentials.json') })
  await store.set(ADDRESS, PASSWORD)
  assert.deepEqual(await resolveCredentials({ env, store }), {
    address: ADDRESS,
    password: PASSWORD
  })
  assert.deepEqual(
    await resolveCredentials({
      env: { ...env, CSTNET_MAIL_ADDRESS: 'other@cstnet.ac.cn', CSTNET_MAIL_PASSWORD: 'env-pass' },
      store
    }),
    { address: 'other@cstnet.ac.cn', password: 'env-pass' }
  )
  await clearActiveAddress(env)
  assert.equal(await readActiveAddress(env), null)
})

test('resolveCredentials explains how to configure a missing mailbox', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'cstnet-missing-'))
  try {
    const env = { CSTNET_MAIL_CONFIG_DIR: dir }
    const store = new FileStore({ file: path.join(dir, 'credentials.json') })
    await assert.rejects(
      () => resolveCredentials({ env, store }),
      /auth login/
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
