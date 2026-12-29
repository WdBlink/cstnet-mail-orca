import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { request } from 'node:http'
import test from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { startHttpServer } from '../src/http-server.mjs'

async function fixture(t) {
  const token = randomBytes(32).toString('base64url')
  const calls = []
  const server = await startHttpServer({
    port: 0,
    token,
    service: {
      async verify() {
        calls.push('verify')
        return { ok: true, address: 'researcher@cstnet.ac.cn', folders: 1 }
      },
      async listFolders() {
        calls.push('listFolders')
        return [{ path: 'INBOX' }]
      }
    }
  })
  t.after(() => server.close())
  return { ...server, token, calls, headers: { Authorization: `Bearer ${token}` } }
}

test('HTTP app serves the existing MCP tools to concurrent authenticated clients', async (t) => {
  const app = await fixture(t)
  await Promise.all([1, 2].map(async (number) => {
    const client = new Client({ name: `app-test-${number}`, version: '1.0.0' })
    t.after(() => client.close())
    await client.connect(new StreamableHTTPClientTransport(new URL(app.url), {
      requestInit: { headers: app.headers }
    }))
    const tools = await client.listTools()
    assert.equal(tools.tools.length, 7)
    const status = await client.callTool({ name: 'cstnet_mail_status', arguments: {} })
    assert.equal(JSON.parse(status.content[0].text).address, 'researcher@cstnet.ac.cn')
    const folders = await client.callTool({ name: 'cstnet_mail_list_folders', arguments: {} })
    assert.equal(JSON.parse(folders.content[0].text)[0].path, 'INBOX')
  }))
  assert.equal(app.calls.filter((call) => call === 'verify').length, 2)
})

test('HTTP app rejects missing tokens, browser origins, and hostile host headers', async (t) => {
  const app = await fixture(t)
  for (const headers of [{}, { Authorization: 'Bearer invalid' }]) {
    const response = await fetch(app.url, { method: 'POST', headers })
    assert.equal(response.status, 401)
    assert.equal((await response.text()).includes(app.token), false)
  }
  for (const headers of [
    { ...app.headers, Origin: 'https://example.org' },
    { ...app.headers, Origin: 'null' }
  ]) {
    const response = await fetch(app.url, { method: 'POST', headers })
    assert.equal(response.status, 403)
    await response.text()
  }
  const hostileHost = await new Promise((resolve, reject) => {
    const connection = request(app.url, {
      method: 'POST',
      headers: { ...app.headers, Host: 'mail-attacker.example' }
    }, (response) => {
      response.resume()
      response.on('end', () => resolve(response.statusCode))
    })
    connection.on('error', reject)
    connection.end()
  })
  assert.equal(hostileHost, 403)
  assert.deepEqual(app.calls, [])
})

test('HTTP app bounds requests and remains available after invalid input', async (t) => {
  const app = await fixture(t)
  const headers = {
    ...app.headers,
    Accept: 'application/json, text/event-stream',
    'Content-Type': 'application/json'
  }
  const oversized = await fetch(app.url, {
    method: 'POST', headers, body: JSON.stringify({ oversized: 'x'.repeat(1024 * 1024) })
  })
  assert.equal(oversized.status, 413)
  await oversized.text()
  const invalid = await fetch(app.url, { method: 'POST', headers, body: '{' })
  assert.equal(invalid.status, 400)
  await invalid.text()
  const stream = await fetch(app.url, { headers: app.headers })
  assert.equal(stream.status, 405)
  await stream.text()
  const unknown = await fetch(`${app.url}/unknown`, { headers: app.headers })
  assert.equal(unknown.status, 404)
  await unknown.text()
  const health = await fetch(app.url.replace('/mcp', '/health'), { headers: app.headers })
  assert.equal(health.status, 200)
  const result = await health.json()
  assert.equal(result.name, 'CAS Mail')
  assert.equal(JSON.stringify(result).includes(app.token), false)
  assert.deepEqual(app.calls, [])
})

test('HTTP app refuses invalid ports and weak access tokens', async () => {
  await assert.rejects(startHttpServer({ port: -1 }), /端口/)
  await assert.rejects(startHttpServer({ port: 70000 }), /端口/)
  await assert.rejects(startHttpServer({ port: 0, token: 'short' }), /令牌/)
})
