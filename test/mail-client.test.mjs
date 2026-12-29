import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import hoodiecrow from 'hoodiecrow-imap'
import { SMTPServer } from 'smtp-server'
import { CasMailClient } from '../src/mail-client.mjs'

const ADDRESS = 'researcher@cstnet.test'
const PASSWORD = 'client-pass-1234'

const messages = [
  {
    raw: [
      'From: Alice <alice@example.org>',
      'To: researcher@cstnet.test',
      'Subject: First report',
      'Date: Mon, 01 Dec 2025 09:00:00 +0800',
      'Message-ID: <first@example.org>',
      'Content-Type: text/plain; charset=utf-8',
      '',
      'Quarterly report is ready.'
    ].join('\r\n'),
    flags: ['\\Seen']
  },
  {
    raw: [
      'From: Bob <bob@example.org>',
      'To: researcher@cstnet.test',
      'Subject: Invoice attached',
      'Date: Tue, 02 Dec 2025 10:30:00 +0800',
      'Message-ID: <second@example.org>',
      'MIME-Version: 1.0',
      'Content-Type: multipart/mixed; boundary="mix-boundary"',
      '',
      '--mix-boundary',
      'Content-Type: text/plain; charset=utf-8',
      '',
      'Please find the invoice attached.',
      '--mix-boundary',
      'Content-Type: text/plain; name="invoice.txt"',
      'Content-Disposition: attachment; filename="invoice.txt"',
      'Content-Transfer-Encoding: base64',
      '',
      Buffer.from('total: 42 CNY\n').toString('base64'),
      '--mix-boundary--'
    ].join('\r\n'),
    flags: []
  }
]

async function startServers() {
  const imap = hoodiecrow({
    secureConnection: true,
    users: { [ADDRESS]: { password: PASSWORD } },
    storage: {
      INBOX: { messages },
      '': { folders: { Sent: { 'special-use': '\\Sent', messages: [] } } }
    },
    plugins: ['IDLE', 'SPECIAL-USE']
  })
  await new Promise((resolve) => imap.listen(0, '127.0.0.1', resolve))
  const credentials = imap.getCredentials()
  const delivered = []
  const smtp = new SMTPServer({
    secure: true,
    key: credentials.key,
    cert: credentials.cert,
    authMethods: ['PLAIN', 'LOGIN'],
    onAuth(auth, _session, callback) {
      if (auth.username === ADDRESS && auth.password === PASSWORD) {
        callback(null, { user: ADDRESS })
      } else {
        callback(new Error('invalid credentials'))
      }
    },
    onData(stream, session, callback) {
      const chunks = []
      stream.on('data', (chunk) => chunks.push(chunk))
      stream.on('end', () => {
        delivered.push({
          raw: Buffer.concat(chunks).toString('utf8'),
          envelope: session.envelope
        })
        callback()
      })
    }
  })
  await new Promise((resolve) => smtp.listen(0, '127.0.0.1', resolve))
  return {
    imap,
    smtp,
    delivered,
    settings: {
      imapHost: '127.0.0.1',
      imapPort: imap.address().port,
      smtpHost: '127.0.0.1',
      smtpPort: smtp.server.address().port,
      tlsRejectUnauthorized: false
    }
  }
}

test('IMAP/SMTP client end to end', async (t) => {
  const servers = await startServers()
  t.after(async () => {
    servers.imap.close()
    await new Promise((resolve) => servers.smtp.close(resolve))
  })

  const client = new CasMailClient({
    settings: servers.settings,
    credentials: { address: ADDRESS, password: PASSWORD }
  })

  const verified = await client.verify()
  assert.equal(verified.ok, true)
  assert.equal(verified.address, ADDRESS)
  assert.equal(verified.folders, 2)

  const folders = await client.listFolders()
  assert.deepEqual(
    folders.map((folder) => folder.path).sort(),
    ['INBOX', 'Sent']
  )

  const list = await client.listMessages({ mailbox: 'INBOX', limit: 10 })
  assert.equal(list.total, 2)
  assert.equal(list.messages.length, 2)
  assert.equal(list.messages[0].subject, 'Invoice attached')
  assert.equal(list.messages[1].subject, 'First report')
  assert.deepEqual(list.messages[1].from, ['Alice <alice@example.org>'])

  const unread = await client.listMessages({ mailbox: 'INBOX', unreadOnly: true })
  assert.equal(unread.total, 1)
  assert.equal(unread.messages[0].subject, 'Invoice attached')

  const search = await client.searchMessages({
    mailbox: 'INBOX',
    query: 'Quarterly report'
  })
  assert.equal(search.total, 1)
  assert.equal(search.messages[0].subject, 'First report')

  const inboxUid = list.messages[1].uid
  const read = await client.readMessage({ mailbox: 'INBOX', uid: inboxUid })
  assert.equal(read.subject, 'First report')
  assert.match(read.text, /Quarterly report is ready/)
  assert.equal(read.attachments.length, 0)

  const invoiceUid = list.messages[0].uid
  const withAttachment = await client.readMessage({ mailbox: 'INBOX', uid: invoiceUid })
  assert.equal(withAttachment.attachments.length, 1)
  assert.equal(withAttachment.attachments[0].filename, 'invoice.txt')
  assert.equal(withAttachment.attachments[0].size, 14)

  const tempDir = await mkdtemp(path.join(os.tmpdir(), 'cstnet-mail-test-'))
  t.after(() => rm(tempDir, { recursive: true, force: true }))
  const destination = path.join(tempDir, 'invoice.txt')
  const saved = await client.saveAttachment({
    mailbox: 'INBOX',
    uid: invoiceUid,
    index: 0,
    destination
  })
  assert.equal(saved.bytes, 14)
  assert.equal(await readFile(destination, 'utf8'), 'total: 42 CNY\n')

  const sent = await client.sendMessage({
    to: 'bob@example.org',
    cc: ['carol@example.org'],
    subject: 'Re: Invoice attached',
    text: 'Received, thanks.',
    attachments: [{ path: destination, filename: 'invoice.txt' }],
    inReplyTo: '<second@example.org>',
    references: ['<second@example.org>']
  })
  assert.equal(sent.ok, true)
  assert.equal(sent.accepted[0], 'bob@example.org')
  assert.equal(servers.delivered.length, 1)
  assert.match(servers.delivered[0].raw, /Subject: Re: Invoice attached/)
  assert.match(servers.delivered[0].raw, /invoice\.txt/)
  assert.match(servers.delivered[0].raw, /In-Reply-To: <second@example\.org>/i)
  assert.equal(servers.delivered[0].envelope.mailFrom.address, ADDRESS)
  assert.deepEqual(servers.delivered[0].envelope.rcptTo.map((entry) => entry.address).sort(), [
    'bob@example.org',
    'carol@example.org'
  ])
})

test('wrong password surfaces a friendly authentication error', async (t) => {
  const servers = await startServers()
  t.after(async () => {
    servers.imap.close()
    await new Promise((resolve) => servers.smtp.close(resolve))
  })
  const client = new CasMailClient({
    settings: servers.settings,
    credentials: { address: ADDRESS, password: 'wrong-password' }
  })
  await assert.rejects(() => client.verify(), /客户端专用密码/)
})

test('quoted-printable and HTML-only messages are readable', async (t) => {
  const imap = hoodiecrow({
    secureConnection: true,
    users: { [ADDRESS]: { password: PASSWORD } },
    storage: {
      INBOX: {
        messages: [
          {
            raw: [
              'From: News <news@example.org>',
              'To: researcher@cstnet.test',
              'Subject: HTML newsletter',
              'Content-Type: text/html; charset=utf-8',
              '',
              '<p>Hello <b>researcher</b></p>'
            ].join('\r\n')
          }
        ]
      }
    }
  })
  await new Promise((resolve) => imap.listen(0, '127.0.0.1', resolve))
  t.after(() => imap.close())
  const client = new CasMailClient({
    settings: {
      imapHost: '127.0.0.1',
      imapPort: imap.address().port,
      smtpHost: '127.0.0.1',
      smtpPort: 1,
      tlsRejectUnauthorized: false
    },
    credentials: { address: ADDRESS, password: PASSWORD }
  })
  const list = await client.listMessages({ mailbox: 'INBOX' })
  const read = await client.readMessage({ mailbox: 'INBOX', uid: list.messages[0].uid })
  assert.match(read.text, /Hello researcher/)
  assert.equal(read.html, undefined)
})
