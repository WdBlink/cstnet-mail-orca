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

test('KeychainStore keeps the password out of argv and sends it on stdin', async () => {
  const calls = []
  const store = new KeychainStore({
    service: 'cstnet-mail',
    run: async (args, input) => {
      calls.push({ args, input })
      return { code: 0, stdout: `${PASSWORD}\n`, stderr: '' }
    }
  })
  await store.set(ADDRESS, PASSWORD)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].args.includes(PASSWORD), false)
  assert.equal(calls[0].input, `${PASSWORD}\n${PASSWORD}\n`)
  assert.equal(calls[0].args.at(-1), '-w')
  assert.equal(await store.get(ADDRESS), PASSWORD)
  await store.delete(ADDRESS)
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
