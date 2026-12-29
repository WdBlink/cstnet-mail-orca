import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import hoodiecrow from 'hoodiecrow-imap'

const ADDRESS = 'researcher@cstnet.ac.cn'
const PASSWORD = '{{SECRET_7kp4mw2e}}'
const binPath = fileURLToPath(new URL('../bin/cstnet-mail.mjs', import.meta.url))

test('bin starts an MCP stdio server backed by the on-disk credential store', async (t) => {
  const imap = hoodiecrow({
    secureConnection: true,
    users: { [ADDRESS]: { password: PASSWORD } },
    storage: { INBOX: { messages: [] } }
  })
  await new Promise((resolve) => imap.listen(0, '127.0.0.1', resolve))
  const dir = await mkdtemp(path.join(os.tmpdir(), 'cstnet-stdio-'))
  t.after(async () => {
    imap.close()
    await rm(dir, { recursive: true, force: true })
  })
  await writeFile(path.join(dir, 'config.json'), JSON.stringify({ address: ADDRESS }))
  await writeFile(
    path.join(dir, 'credentials.json'),
    JSON.stringify({ [ADDRESS]: PASSWORD }),
    { mode: 0o600 }
  )

  const env = {
    ...process.env,
    CSTNET_MAIL_CONFIG_DIR: dir,
    CSTNET_MAIL_STORE: 'file',
    CSTNET_MAIL_IMAP_HOST: '127.0.0.1',
    CSTNET_MAIL_IMAP_PORT: String(imap.address().port),
    CSTNET_MAIL_TLS_REJECT_UNAUTHORIZED: '0'
  }
  delete env.CSTNET_MAIL_ADDRESS
  delete env.CSTNET_MAIL_PASSWORD
  delete env.CSTNET_MAIL_CLIENT_PASSWORD

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [binPath],
    env,
    stderr: 'pipe'
  })
  const client = new Client({ name: 'stdio-test', version: '1.0.0' })
  t.after(async () => {
    await client.close().catch(() => {})
  })
  await client.connect(transport)

  const result = await client.callTool({ name: 'cstnet_mail_list_folders', arguments: {} })
  assert.equal(result.isError, undefined)
  const folders = JSON.parse(result.content[0].text)
  assert.equal(folders[0].path, 'INBOX')
})
