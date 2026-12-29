import os from 'node:os'
import path from 'node:path'

export const APP_NAME = 'cstnet-mail'
export const KEYCHAIN_SERVICE = 'cstnet-mail'
export const DEFAULT_IMAP_HOST = 'mail.cstnet.cn'
export const DEFAULT_IMAP_PORT = 993
export const DEFAULT_SMTP_HOST = 'mail.cstnet.cn'
export const DEFAULT_SMTP_PORT = 465

function positiveInt(value, fallback) {
  const parsed = Number.parseInt(value ?? '', 10)
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback
}

export function configFilePath(env = process.env) {
  const base = env.CSTNET_MAIL_CONFIG_DIR
    ? env.CSTNET_MAIL_CONFIG_DIR
    : path.join(os.homedir(), '.config', APP_NAME)
  return path.join(base, 'config.json')
}

export function resolveSettings(env = process.env) {
  return {
    imapHost: env.CSTNET_MAIL_IMAP_HOST || DEFAULT_IMAP_HOST,
    imapPort: positiveInt(env.CSTNET_MAIL_IMAP_PORT, DEFAULT_IMAP_PORT),
    smtpHost: env.CSTNET_MAIL_SMTP_HOST || DEFAULT_SMTP_HOST,
    smtpPort: positiveInt(env.CSTNET_MAIL_SMTP_PORT, DEFAULT_SMTP_PORT),
    // TLS is verified in production; tests may set this to 0 for self-signed localhost certs.
    tlsRejectUnauthorized: env.CSTNET_MAIL_TLS_REJECT_UNAUTHORIZED !== '0',
    keychainService: env.CSTNET_MAIL_KEYCHAIN_SERVICE || KEYCHAIN_SERVICE
  }
}

export function validateAddress(address) {
  if (typeof address !== 'string') throw new Error('邮箱地址不能为空')
  const trimmed = address.trim()
  // No quotes or backslashes: the address becomes an argument of `security -i`.
  if (!/^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(trimmed)) {
    throw new Error(`邮箱地址格式不正确: ${trimmed || '(空)'}`)
  }
  return trimmed
}

export function validatePassword(password) {
  if (typeof password !== 'string' || password.length === 0) {
    throw new Error('客户端专用密码不能为空')
  }
  if (/[\r\n]/.test(password) || password.trim() !== password) {
    throw new Error('客户端专用密码不能包含换行或首尾空白')
  }
  return password
}
