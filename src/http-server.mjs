import { createServer } from 'node:http'
import { timingSafeEqual } from 'node:crypto'
import { createRequire } from 'node:module'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { createMcpServer } from './mcp-server.mjs'

const require = createRequire(import.meta.url)
const { version } = require('../package.json')

export async function startHttpServer({ port, token, service } = {}) {
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error('HTTP 端口必须是 0–65535 的整数')
  }
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) {
    throw new Error('连接器需要有效的本机访问令牌，请运行 app install')
  }
  const authorization = Buffer.from(`Bearer ${token}`)
  const active = new Set()
  const server = createServer(async (request, response) => {
    response.setHeader('Cache-Control', 'no-store')
    response.setHeader('X-Content-Type-Options', 'nosniff')
    const send = (status, value) => {
      response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
      response.end(JSON.stringify(value))
    }
    if (
      request.headers.host !== `127.0.0.1:${server.address().port}` ||
      request.headers.origin !== undefined
    ) {
      send(403, { error: 'Only local MCP clients are allowed' })
      return
    }
    const given = Buffer.from(request.headers.authorization ?? '')
    if (given.length !== authorization.length || !timingSafeEqual(given, authorization)) {
      response.setHeader('WWW-Authenticate', 'Bearer realm="cstnet-mail"')
      send(401, { error: 'Unauthorized' })
      return
    }
    if (request.url === '/health' && request.method === 'GET') {
      send(200, { ok: true, name: 'CAS Mail', version })
      return
    }
    if (request.url !== '/mcp') {
      send(404, { error: 'Not found' })
      return
    }
    if (request.method !== 'POST') {
      response.setHeader('Allow', 'POST')
      send(405, { error: 'Method not allowed' })
      return
    }
    const mcp = createMcpServer(service ? { service } : {})
    active.add(mcp)
    const release = async () => {
      active.delete(mcp)
      await mcp.close().catch(() => {})
    }
    response.once('close', release)
    try {
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
        maxRequestBodySize: 1024 * 1024
      })
      await mcp.connect(transport)
      await transport.handleRequest(request, response)
    } catch {
      if (!response.headersSent) send(500, { error: 'MCP request failed' })
      else response.end()
      await release()
    }
  })
  server.requestTimeout = 30000
  server.headersTimeout = 10000
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', resolve)
  })
  return {
    url: `http://127.0.0.1:${server.address().port}/mcp`,
    async close() {
      const closed = new Promise((resolve, reject) => {
        server.close((error) => error ? reject(error) : resolve())
      })
      server.closeAllConnections()
      await Promise.all([...active].map((mcp) => mcp.close().catch(() => {})))
      await closed
    }
  }
}
