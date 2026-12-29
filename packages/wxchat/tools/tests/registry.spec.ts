import { Context } from '@deepseek-ai/cordis'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import { executeModelToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import Tools from '@deepseek-ai/dsh-tools'
import { NativeToolRegistry } from '@deepseek-ai/dsh-tools/pipeline'
import Hub from '@deepseek-ai/dsh-wxchat-core'
import { expect, it, onTestFinished } from 'vitest'
import * as Plugin from '../src/index.ts'

it('guards the actual Harness model-call pipeline and withdraws tools on disposal', async () => {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(Tools)
  ctx.tools.setRoot(new NativeToolRegistry())
  await ctx.plugin(Hub, { dataRoot: ':memory:' })
  const fiber = await ctx.plugin(Plugin)
  expect(ctx.tools.getAll().map(tool => tool.name).sort()).toEqual([
    'wxchat_digest', 'wxchat_get_context', 'wxchat_list_conversations', 'wxchat_search_messages', 'wxchat_status',
  ])
  ctx.wxchatHub.archive.ingest({ source: 'wecom', accountId: 'demo', jsonl: JSON.stringify({
    convId: 'sample', msgId: 'example', timestamp: 1750000000, text: '查找示例 hello@example.org',
  }) })
  let i = 0
  const invoke = () => executeModelToolFixture(ctx, {
    callId: ToolCallId(`example-${++i}`), name: 'wxchat_search_messages',
    arguments: { query: '示例' }, signal: new AbortController().signal,
  })
  expect((await invoke()).value).toContain('"enabled":false')
  ctx.wxchatHub.aiEnabled = true
  const result = await invoke()
  expect(result.isError).toBe(false)
  expect(result.value).toContain('查找示例')
  expect(JSON.stringify(result)).not.toContain('hello@example.org')
  ctx.wxchatHub.aiEnabled = false
  expect((await invoke()).value).not.toContain('查找示例')
  await fiber.dispose()
  expect(ctx.tools.getAll()).toHaveLength(0)
})
