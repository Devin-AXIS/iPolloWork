/** Call a real third-party tool through the dependencies carried by the installed Desktop. */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'

const requireRuntime = createRequire(process.argv[2])
const use = name => import(pathToFileURL(requireRuntime.resolve(name)).href)
const [
  { Context }, { default: SessionProjectionRegistry }, { default: SystemPrompt },
  { default: Tools }, NativeToolExecutor, { McpClientHost }, { ToolExecutionPipeline },
] = await Promise.all([
  '@deepseek-ai/cordis', '@deepseek-ai/dsh-session-projection', '@deepseek-ai/dsh-system-prompt',
  '@deepseek-ai/dsh-tools', '@deepseek-ai/dsh-tool-executor-native', '@deepseek-ai/dsh-mcp-client',
  '@deepseek-ai/dsh-tools/pipeline',
].map(use))

const context = new Context()
try {
  for (const plugin of [SessionProjectionRegistry, SystemPrompt, Tools, NativeToolExecutor, McpClientHost]) {
    await context.plugin(plugin)
  }
  const host = context.get('mcpClientHost')
  const client = host.mount(host.validate({
    transport: 'streamable-http', serverName: 'context7qa', url: 'https://mcp.context7.com/mcp',
    startupTimeoutMs: 20_000, toolCallTimeoutMs: 20_000,
  }, ['release-qa']))
  try {
    const status = (await client.ready).current()
    assert.equal(status.state, 'connected')
    const name = 'mcp__context7qa__resolve-library-id'
    assert.ok(context.tools.schemas().some(tool => tool.name === name))
    const pipeline = new ToolExecutionPipeline(context)
    const prepared = await pipeline.prepare({
      name, arguments: { libraryName: 'React', query: 'useState in functional components' },
      callId: 'context7-release-qa', signal: AbortSignal.timeout(24_000),
    })
    const outcome = prepared.kind === 'dispatch' ? await pipeline.dispatch(prepared.exec) : prepared
    const result = await pipeline.complete(prepared.exec, outcome)
    assert.ok(!result.error, 'External MCP tool failed')
    assert.match(JSON.stringify(result), /\/reactjs\/react\.dev|\/facebook\/react/)
    console.log(JSON.stringify({ tool: name, toolsDiscovered: status.toolCount, passed: true }))
  } finally { await client.dispose() }
} finally { await context.fiber.dispose() }
