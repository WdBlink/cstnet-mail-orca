import { createCredentialStore, resolveCredentials } from './credentials.mjs'
import { CasMailClient } from './mail-client.mjs'
import { resolveSettings } from './settings.mjs'

export function createMailService(env = process.env) {
  async function client() {
    const store = createCredentialStore({ env })
    const credentials = await resolveCredentials({ env, store })
    return new CasMailClient({ settings: resolveSettings(env), credentials })
  }

  return {
    verify: async () => (await client()).verify(),
    listFolders: async () => (await client()).listFolders(),
    listMessages: async (args) => (await client()).listMessages(args),
    searchMessages: async (args) => (await client()).searchMessages(args),
    readMessage: async (args) => (await client()).readMessage(args),
    saveAttachment: async (args) => (await client()).saveAttachment(args),
    sendMessage: async (args) => (await client()).sendMessage(args)
  }
}
