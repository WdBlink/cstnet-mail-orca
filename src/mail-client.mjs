import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { ImapFlow } from 'imapflow'
import { simpleParser } from 'mailparser'
import nodemailer from 'nodemailer'

export const MAX_BODY_CHARS = 100_000
export const DEFAULT_BODY_CHARS = 50_000

function clamp(value, min, max, fallback) {
  const number = Number.isFinite(value) ? Math.trunc(value) : fallback
  return Math.min(max, Math.max(min, number))
}

function truncate(text, maxChars) {
  const value = typeof text === 'string' ? text : ''
  if (value.length <= maxChars) return { value, truncated: false }
  return { value: value.slice(0, maxChars), truncated: true }
}

function formatAddressList(addresses) {
  return (addresses ?? [])
    .map((entry) => (entry.name ? `${entry.name} <${entry.address}>` : entry.address))
    .filter(Boolean)
}

function summarize(message) {
  const envelope = message.envelope ?? {}
  return {
    uid: message.uid,
    subject: envelope.subject ?? '',
    from: formatAddressList(envelope.from),
    to: formatAddressList(envelope.to),
    cc: formatAddressList(envelope.cc),
    date: envelope.date ? new Date(envelope.date).toISOString() : null,
    messageId: envelope.messageId ?? null,
    flags: [...(message.flags ?? [])].sort(),
    size: message.size ?? null
  }
}

function expandHome(filePath) {
  if (filePath === '~') return os.homedir()
  if (filePath.startsWith('~/')) return path.join(os.homedir(), filePath.slice(2))
  return filePath
}

function loginHint(error) {
  const text = `${error?.message ?? ''} ${error?.responseText ?? ''}`
  if (
    error?.authenticationFailed ||
    /auth|login|password|credential/i.test(text)
  ) {
    return new Error(
      'IMAP 登录失败：请确认账号是完整邮箱地址，密码是网页端“设置 → 个人信息 → 邮箱密码 → 客户端专用密码”生成的 16 位专用密码（不是网页登录密码）。'
    )
  }
  return null
}

export class CasMailClient {
  constructor({ settings, credentials, imapFactory, transportFactory }) {
    this.settings = settings
    this.credentials = credentials
    this.imapFactory =
      imapFactory ??
      (() =>
        new ImapFlow({
          host: settings.imapHost,
          port: settings.imapPort,
          secure: true,
          auth: { user: credentials.address, pass: credentials.password },
          tls: { rejectUnauthorized: settings.tlsRejectUnauthorized },
          logger: false,
          connectionTimeout: 20_000,
          greetingTimeout: 20_000,
          socketTimeout: 60_000
        }))
    this.transportFactory =
      transportFactory ??
      (() =>
        nodemailer.createTransport({
          host: settings.smtpHost,
          port: settings.smtpPort,
          secure: true,
          auth: { user: credentials.address, pass: credentials.password },
          tls: { rejectUnauthorized: settings.tlsRejectUnauthorized },
          connectionTimeout: 20_000,
          greetingTimeout: 20_000,
          socketTimeout: 60_000
        }))
  }

  async #withImap(operation) {
    const client = this.imapFactory()
    try {
      await client.connect()
    } catch (error) {
      try {
        client.close()
      } catch {}
      throw (
        loginHint(error) ??
        new Error(`连接 IMAP ${this.settings.imapHost}:${this.settings.imapPort} 失败: ${error.message}`)
      )
    }
    try {
      return await operation(client)
    } finally {
      try {
        await client.logout()
      } catch {
        try {
          client.close()
        } catch {}
      }
    }
  }

  async #fetchSummaries(client, uids, limit) {
    const selected = uids.slice(-limit).reverse()
    if (selected.length === 0) return []
    const messages = []
    for await (const message of client.fetch(
      selected,
      { uid: true, envelope: true, flags: true, size: true },
      { uid: true }
    )) {
      messages.push(summarize(message))
    }
    return messages.sort((a, b) => b.uid - a.uid)
  }

  async verify() {
    return this.#withImap(async (client) => {
      const mailboxes = await client.list()
      return {
        ok: true,
        address: this.credentials.address,
        imapHost: this.settings.imapHost,
        imapPort: this.settings.imapPort,
        folders: mailboxes.length
      }
    })
  }

  async listFolders() {
    return this.#withImap(async (client) => {
      const mailboxes = await client.list()
      return mailboxes.map((mailbox) => ({
        path: mailbox.path,
        name: mailbox.name,
        delimiter: mailbox.delimiter,
        specialUse: mailbox.specialUse ?? null
      }))
    })
  }

  async listMessages({ mailbox = 'INBOX', limit = 10, unreadOnly = false } = {}) {
    const count = clamp(limit, 1, 50, 10)
    return this.#withImap(async (client) => {
      const lock = await client.getMailboxLock(mailbox)
      try {
        const query = unreadOnly ? { seen: false } : { all: true }
        const uids = (await client.search(query, { uid: true })) || []
        const messages = await this.#fetchSummaries(client, uids, count)
        return { mailbox, total: uids.length, limit: count, messages }
      } finally {
        lock.release()
      }
    })
  }

  async searchMessages({ mailbox = 'INBOX', query, from, subject, limit = 10 } = {}) {
    const count = clamp(limit, 1, 50, 10)
    const search = {}
    if (query) search.text = query
    if (from) search.from = from
    if (subject) search.subject = subject
    if (Object.keys(search).length === 0) {
      throw new Error('搜索至少需要 query、from 或 subject 之一')
    }
    return this.#withImap(async (client) => {
      const lock = await client.getMailboxLock(mailbox)
      try {
        const uids = (await client.search(search, { uid: true })) || []
        const messages = await this.#fetchSummaries(client, uids, count)
        return { mailbox, total: uids.length, limit: count, messages }
      } finally {
        lock.release()
      }
    })
  }

  async readMessage({
    mailbox = 'INBOX',
    uid,
    maxChars = DEFAULT_BODY_CHARS,
    includeHtml = false
  } = {}) {
    if (!Number.isInteger(uid) || uid <= 0) throw new Error('uid 必须是正整数')
    const max = clamp(maxChars, 1000, MAX_BODY_CHARS, DEFAULT_BODY_CHARS)
    return this.#withImap(async (client) => {
      const lock = await client.getMailboxLock(mailbox)
      try {
        const message = await client.fetchOne(
          String(uid),
          { uid: true, source: true, flags: true, envelope: true, size: true },
          { uid: true }
        )
        if (!message || !message.source) throw new Error(`未找到邮件 uid=${uid}`)
        const parsed = await simpleParser(message.source)
        const summary = summarize(message)
        const text = parsed.text ?? ''
        const html = typeof parsed.html === 'string' ? parsed.html : ''
        const bodySource = text || html
        const body = truncate(bodySource, max)
        const result = {
          ...summary,
          to: formatAddressList(parsed.to?.value ?? message.envelope?.to),
          cc: formatAddressList(parsed.cc?.value ?? message.envelope?.cc),
          bcc: formatAddressList(parsed.bcc?.value ?? message.envelope?.bcc),
          replyTo: formatAddressList(parsed.replyTo?.value ?? []),
          inReplyTo: parsed.inReplyTo ?? null,
          text: text ? body.value : '',
          bodyTruncated: body.truncated,
          maxChars: max,
          attachments: (parsed.attachments ?? []).map((attachment, index) => ({
            index,
            filename: attachment.filename ?? null,
            contentType: attachment.contentType ?? null,
            size: attachment.size ?? null,
            contentDisposition: attachment.contentDisposition ?? null
          }))
        }
        if (includeHtml || (!text && html)) {
          result.html = truncate(html, max).value
        }
        return result
      } finally {
        lock.release()
      }
    })
  }

  async saveAttachment({ mailbox = 'INBOX', uid, index, destination } = {}) {
    if (!Number.isInteger(uid) || uid <= 0) throw new Error('uid 必须是正整数')
    if (!Number.isInteger(index) || index < 0) throw new Error('index 必须是非负整数')
    if (typeof destination !== 'string' || destination.trim() === '') {
      throw new Error('destination 不能为空')
    }
    const target = path.resolve(expandHome(destination.trim()))
    return this.#withImap(async (client) => {
      const lock = await client.getMailboxLock(mailbox)
      try {
        const message = await client.fetchOne(String(uid), { source: true }, { uid: true })
        if (!message || !message.source) throw new Error(`未找到邮件 uid=${uid}`)
        const parsed = await simpleParser(message.source)
        const attachment = parsed.attachments?.[index]
        if (!attachment) throw new Error(`邮件 uid=${uid} 没有第 ${index} 个附件`)
        await fs.mkdir(path.dirname(target), { recursive: true })
        await fs.writeFile(target, attachment.content, { mode: 0o600 })
        return {
          path: target,
          filename: attachment.filename ?? null,
          contentType: attachment.contentType ?? null,
          bytes: attachment.content.length
        }
      } finally {
        lock.release()
      }
    })
  }

  async sendMessage({ to, cc, bcc, subject, text, html, attachments, inReplyTo, references } = {}) {
    const recipients = [].concat(to ?? []).filter((value) => typeof value === 'string' && value.trim())
    if (recipients.length === 0) throw new Error('至少需要一个收件人（to）')
    if (!text && !html) throw new Error('邮件正文不能为空（text 或 html）')
    const transport = this.transportFactory()
    try {
      const info = await transport.sendMail({
        from: this.credentials.address,
        to: recipients,
        ...(cc ? { cc } : {}),
        ...(bcc ? { bcc } : {}),
        subject: subject ?? '',
        ...(text ? { text } : {}),
        ...(html ? { html } : {}),
        ...(attachments ? { attachments } : {}),
        ...(inReplyTo ? { inReplyTo } : {}),
        ...(references ? { references } : {})
      })
      return {
        ok: true,
        messageId: info.messageId,
        accepted: info.accepted ?? [],
        rejected: info.rejected ?? []
      }
    } catch (error) {
      throw (
        loginHint(error) ??
        new Error(`SMTP ${this.settings.smtpHost}:${this.settings.smtpPort} 发送失败: ${error.message}`)
      )
    } finally {
      try {
        transport.close()
      } catch {}
    }
  }
}
