import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { callOrca, registerOrcaApp, removeOrcaApp } from '../src/orca-app.mjs'

async function runtime(t, tools) {
  const endpoint = path.join(os.tmpdir(), `cas-${randomUUID().slice(0, 8)}.sock`)
  const requests = []
  const server = createServer((socket) => {
    let buffer = ''
    socket.on('data', (chunk) => {
      buffer += chunk
      if (!buffer.endsWith('\n')) return
      const request = JSON.parse(buffer)
      requests.push(request)
      const { method, params } = request
      let result
      if (method === 'bots.tools.list') result = { own: tools }
      else if (method === 'bots.tools.details') result = { version: 'a'.repeat(64) }
      else if (['bots.tools.add', 'bots.tools.update'].includes(method)) {
        const tool = {
          name: params.config.name, detail: params.config.url, remote: false
        }
        if (method === 'bots.tools.update') {
          tools.splice(tools.findIndex((entry) => entry.name === params.name), 1, tool)
        } else tools.push(tool)
        result = { tool }
      } else if (method === 'bots.tools.remove') {
        tools.splice(tools.findIndex((entry) => entry.name === params.name), 1)
        result = { removed: params.name }
      }
      socket.end(`${JSON.stringify({ id: request.id, ok: true, result })}\n`)
    })
  })
  await new Promise((resolve) => server.listen(endpoint, resolve))
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve))
    await rm(endpoint, { force: true })
  })
  return {
    metadata: { transports: [{ kind: 'unix', endpoint }], authToken: randomUUID() },
    bot: { id: randomUUID(), name: '测试bot' },
    url: 'http://127.0.0.1:18764/mcp',
    token: randomUUID(),
    requests
  }
}

test('registration migrates the old command tool to a URL app without touching other tools', async (t) => {
  const other = { name: 'other-tool', detail: 'node other.mjs', remote: false }
  const tools = [
    other,
    { name: 'cstnet-mail', detail: 'npx -y github:WdBlink/cstnet-mail-orca#v1.0.2', remote: false }
  ]
  const context = await runtime(t, tools)
  const registered = await registerOrcaApp(context)
  assert.equal(registered.name, 'CAS-Mail')
  assert.deepEqual(tools[0], other)
  assert.equal(tools.length, 2)
  assert.equal(tools[1].detail, context.url)
  const update = context.requests.find((request) => request.method === 'bots.tools.update')
  assert.equal(update.params.version, 'a'.repeat(64))
  assert.deepEqual(update.params.config.headers, [
    { key: 'Authorization', value: `Bearer ${context.token}` }
  ])
  assert.equal(JSON.stringify(registered).includes(context.token), false)
  await registerOrcaApp(context)
  assert.equal(tools.length, 2)
  await removeOrcaApp(context)
  assert.deepEqual(tools, [other])
})

test('registration adds an app to a new bot and refuses to replace an unrelated address', async (t) => {
  const tools = []
  const context = await runtime(t, tools)
  await registerOrcaApp(context)
  assert.equal(tools[0].name, 'CAS-Mail')
  tools[0].detail = 'https://other.example/mcp'
  await assert.rejects(registerOrcaApp(context), /其他地址/)
  await assert.rejects(removeOrcaApp(context), /不匹配/)
  assert.equal(tools.length, 1)
})

test('Orca requests require a local runtime and do not use network transports', async () => {
  await assert.rejects(callOrca({
    authToken: randomUUID(),
    transports: [{ kind: 'websocket', endpoint: 'ws://example.org' }]
  }, 'bots.tools.list', {}), /本机运行时/)
})
