import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { createRequire } from 'node:module'
import { z } from 'zod'
import { createMailService } from './service.mjs'

const require = createRequire(import.meta.url)
const { version } = require('../package.json')

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true }

function textResult(value) {
  return { content: [{ type: 'text', text: JSON.stringify(value, null, 2) }] }
}

async function runTool(operation) {
  try {
    return textResult(await operation())
  } catch (error) {
    return {
      isError: true,
      content: [{ type: 'text', text: error?.message ?? String(error) }]
    }
  }
}

const mailboxField = z
  .string()
  .min(1)
  .optional()
  .describe('Mailbox path, e.g. INBOX or Sent. Defaults to INBOX.')

export function createMcpServer({ service = createMailService() } = {}) {
  const server = new McpServer({
    name: 'cstnet-mail',
    title: 'CAS Mail · 中国科学院邮箱',
    version
  })

  server.registerTool(
    'cstnet_mail_status',
    {
      title: 'CAS Mail status',
      description:
        'Check the 中国科学院邮件系统 (mail.cstnet.cn) IMAP login and show which mailbox is connected. Never returns the password.',
      annotations: READ_ONLY
    },
    async () => runTool(() => service.verify())
  )

  server.registerTool(
    'cstnet_mail_list_folders',
    {
      title: 'List mail folders',
      description: 'List mailbox folders for the connected 中国科学院邮件系统 account.',
      annotations: READ_ONLY
    },
    async () => runTool(() => service.listFolders())
  )

  server.registerTool(
    'cstnet_mail_list_messages',
    {
      title: 'List recent messages',
      description:
        'List recent message summaries (newest first) from a folder of the 中国科学院邮件系统 account. Body text is not included; call cstnet_mail_read_message for that.',
      inputSchema: {
        mailbox: mailboxField,
        limit: z.number().int().min(1).max(50).optional().describe('Number of messages, 1-50. Default 10.'),
        unreadOnly: z.boolean().optional().describe('Only list unread messages.')
      },
      annotations: READ_ONLY
    },
    async (args) => runTool(() => service.listMessages(args))
  )

  server.registerTool(
    'cstnet_mail_search_messages',
    {
      title: 'Search messages',
      description:
        'Search messages in a 中国科学院邮件系统 folder by text, sender, or subject. Returns newest matching summaries first.',
      inputSchema: {
        mailbox: mailboxField,
        query: z.string().min(1).optional().describe('Text to match in headers or body.'),
        from: z.string().min(1).optional().describe('Sender address or name to match.'),
        subject: z.string().min(1).optional().describe('Subject text to match.'),
        limit: z.number().int().min(1).max(50).optional().describe('Number of results, 1-50. Default 10.')
      },
      annotations: READ_ONLY
    },
    async (args) => runTool(() => service.searchMessages(args))
  )

  server.registerTool(
    'cstnet_mail_read_message',
    {
      title: 'Read message',
      description:
        'Read one message by UID from a 中国科学院邮件系统 folder. Returns headers, flags, attachment metadata, and body text (or HTML when there is no text part).',
      inputSchema: {
        mailbox: mailboxField,
        uid: z.number().int().positive().describe('Message UID from a list or search result.'),
        maxChars: z
          .number()
          .int()
          .min(1000)
          .max(100000)
          .optional()
          .describe('Maximum body characters to return (1000-100000, default 50000).'),
        includeHtml: z
          .boolean()
          .optional()
          .describe('Also return the HTML body when present.')
      },
      annotations: READ_ONLY
    },
    async (args) => runTool(() => service.readMessage(args))
  )

  server.registerTool(
    'cstnet_mail_save_attachment',
    {
      title: 'Save attachment',
      description:
        'Save one attachment from a 中国科学院邮件系统 message to a local file path. Use the index from cstnet_mail_read_message.',
      inputSchema: {
        mailbox: mailboxField,
        uid: z.number().int().positive().describe('Message UID.'),
        index: z.number().int().min(0).describe('Zero-based attachment index.'),
        destination: z.string().min(1).describe('Local file path to write, absolute or relative to the current directory.')
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true }
    },
    async (args) => runTool(() => service.saveAttachment(args))
  )

  server.registerTool(
    'cstnet_mail_send_message',
    {
      title: 'Send email',
      description:
        'Send an email through the connected 中国科学院邮件系统 SMTP server. This sends a real message: call it only when the user explicitly asks to send an email.',
      inputSchema: {
        to: z.union([z.string().min(1), z.array(z.string().min(1)).min(1)]).describe('Recipient address or addresses.'),
        cc: z.union([z.string().min(1), z.array(z.string().min(1))]).optional(),
        bcc: z.union([z.string().min(1), z.array(z.string().min(1))]).optional(),
        subject: z.string().optional().describe('Subject line.'),
        text: z.string().optional().describe('Plain-text body.'),
        html: z.string().optional().describe('HTML body.'),
        attachments: z
          .array(
            z.object({
              path: z.string().min(1).describe('Local file path.'),
              filename: z.string().optional()
            })
          )
          .optional()
          .describe('Local files to attach.'),
        inReplyTo: z.string().optional().describe('Message-ID being replied to.'),
        references: z.union([z.string(), z.array(z.string())]).optional().describe('Message-ID references.')
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true }
    },
    async (args) =>
      runTool(() =>
        service.sendMessage({
          ...args,
          to: Array.isArray(args.to) ? args.to : [args.to]
        })
      )
  )

  return server
}

export async function startMcpServer() {
  const server = createMcpServer()
  const transport = new StdioServerTransport()
  await server.connect(transport)
  console.error('cstnet-mail MCP server running on stdio')
}
