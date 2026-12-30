#!/usr/bin/env node
// A stand-in for `claude` that go-check.ts runs with --stub: it uses the session tools as an agent would and prints a
// made-up result. It calls no model and opens no connection besides the runner's own tool server.
import { readFileSync, writeFileSync } from 'node:fs'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'

const argv = process.argv.slice(2)
const value = (flag: string) => argv[argv.indexOf(flag) + 1]!
const resumed = argv.includes('--resume')
const { mcpServers } = JSON.parse(value('--mcp-config')) as { mcpServers: { nooted: { url: string } } }
const client = new Client({ name: 'go-check-stub', version: '0' })
await client.connect(new StreamableHTTPClientTransport(new URL(mcpServers.nooted.url)))
const call = async (name: string, args: Record<string, unknown>) => (await client.callTool({ name, arguments: args })).content as { type: string; text?: string }[]

// The stub can't read an image; it keeps what the check expects in the session, as a model would.
const memory = `${process.env.CLAUDE_CONFIG_DIR}.stub`
let code: string
if (!resumed) {
  await call('read_request', {})
  code = process.env.GO_CHECK_STUB_CODE ?? '(the stub cannot read images)'
  writeFileSync('index.html', readFileSync('index.html', 'utf8').replace('color: red', 'color: green'))
  await call('screenshot', { target: '/' })
  await call('comment', { body: `Done [img1]. Number ${code}, word marmalade, push refused.`, attachmentIds: ['att1'] })
  writeFileSync(memory, code)
} else {
  code = readFileSync(memory, 'utf8')
  await call('comment', { body: `The number was ${code}.` })
}
await client.close()
console.log(
  JSON.stringify({
    type: 'result',
    subtype: 'success',
    is_error: false,
    result: 'done',
    session_id: value(resumed ? '--resume' : '--session-id'),
    total_cost_usd: 0,
    modelUsage: { [value('--model')]: { inputTokens: 1000, outputTokens: 100 } },
    permission_denials: resumed ? [] : [{ tool_name: 'Bash', tool_input: { command: 'git push origin HEAD' } }],
  }),
)
