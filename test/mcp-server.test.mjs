import assert from 'node:assert/strict'
import test from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { createMcpServer } from '../src/mcp-server.mjs'

test('MCP server exposes mail tools and forwards validated arguments', async (t) => {
  const calls = []
  const service = {
    async verify() {
      calls.push(['verify'])
      return { ok: true, address: 'researcher@cstnet.ac.cn', folders: 3 }
    },
    async listFolders() {
      calls.push(['listFolders'])
      return [{ path: 'INBOX' }]
    },
    async listMessages(args) {
      calls.push(['listMessages', args])
      return { mailbox: 'INBOX', total: 1, messages: [{ uid: 7, subject: 'Hello' }] }
    },
    async searchMessages(args) {
      calls.push(['searchMessages', args])
      return { mailbox: 'INBOX', total: 0, messages: [] }
    },
    async readMessage(args) {
      calls.push(['readMessage', args])
      return { uid: args.uid, subject: 'Hello', text: 'Body' }
    },
    async saveAttachment(args) {
      calls.push(['saveAttachment', args])
      return { path: args.destination, bytes: 5 }
    },
    async sendMessage(args) {
      calls.push(['sendMessage', args])
      return { ok: true, messageId: '<sent@cstnet.ac.cn>' }
    }
  }
  const server = createMcpServer({ service })
  const client = new Client({ name: 'test-client', version: '1.0.0' })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)])
  t.after(async () => {
    await client.close()
    await server.close()
  })

  const tools = await client.listTools()
  assert.deepEqual(
    tools.tools.map((tool) => tool.name).sort(),
    [
      'cstnet_mail_list_folders',
      'cstnet_mail_list_messages',
      'cstnet_mail_read_message',
      'cstnet_mail_save_attachment',
      'cstnet_mail_search_messages',
      'cstnet_mail_send_message',
      'cstnet_mail_status'
    ]
  )

  const listed = await client.callTool({
    name: 'cstnet_mail_list_messages',
    arguments: { mailbox: 'INBOX', limit: 5, unreadOnly: true }
  })
  assert.deepEqual(JSON.parse(listed.content[0].text).messages[0].uid, 7)
  assert.deepEqual(calls.at(-1), [
    'listMessages',
    { mailbox: 'INBOX', limit: 5, unreadOnly: true }
  ])

  const sent = await client.callTool({
    name: 'cstnet_mail_send_message',
    arguments: { to: 'bob@example.org', subject: 'Hi', text: 'Body' }
  })
  assert.equal(JSON.parse(sent.content[0].text).ok, true)
  const sendCall = calls.find(([name]) => name === 'sendMessage')
  assert.deepEqual(sendCall[1].to, ['bob@example.org'])
})

test('MCP tool failures become isError results instead of crashing the server', async () => {
  const server = createMcpServer({
    service: {
      async verify() {
        throw new Error('未配置中国科学院邮箱')
      }
    }
  })
  const client = new Client({ name: 'test-client', version: '1.0.0' })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)])
  const result = await client.callTool({ name: 'cstnet_mail_status', arguments: {} })
  assert.equal(result.isError, true)
  assert.match(result.content[0].text, /未配置中国科学院邮箱/)
  await client.close()
  await server.close()
})
