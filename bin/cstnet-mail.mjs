#!/usr/bin/env node
import { runCli } from '../src/cli.mjs'
import { startMcpServer } from '../src/mcp-server.mjs'

const args = process.argv.slice(2)

if (args.length > 0) {
  const code = await runCli(args)
  process.exitCode = code
} else {
  await startMcpServer()
}
