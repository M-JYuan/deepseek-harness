import { Context } from '@deepseek-ai/cordis'
import Hub from '@deepseek-ai/dsh-wxchat-core'
import { expect, it } from 'vitest'
import { analyze, type Operation } from '../src/analysis.ts'

it('checks consent every time, bounds encoded output, and hides account/sender/contact data', async () => {
  const ctx = new Context()
  const hub = new Hub(ctx, { dataRoot: ':memory:' })
  try {
    const jsonl = Array.from({ length: 30 }, (_, msgId) => JSON.stringify({ msgId, convId: 'team', timestamp: 1750000000,
      senderName: 'privateName', text: `联系 13812345678 foo@example.org 密码:abcdef\n${'中'.repeat(400)}` })).join('\n')
    hub.archive.ingest({ source: 'wechat', accountId: 'privateAccount', jsonl })
    const operations: Operation[] = ['status', 'list_conversations', 'get_context', 'search_messages', 'digest']
    const args = { query: '联系', limit: 25 }
    for (const op of operations) expect(JSON.parse(analyze(hub, op, args))).toMatchObject({ enabled: false })
    hub.aiEnabled = true
    for (const query of ['privateName', 'pr']) {
      expect(hub.archive.messages({ query })).not.toHaveLength(0)
      const result = JSON.parse(analyze(hub, 'search_messages', { query })) as { data: unknown[] }
      expect(result.data).toHaveLength(0)
    }
    const text = analyze(hub, 'search_messages', args)
    expect(text).not.toMatch(/privateName|privateAccount|13812345678|foo@example|abcdef/u)
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(16384)
    expect(JSON.parse(text)).toMatchObject({ truncated: true, untrustedChatData: true })
    expect(text).toContain('messageUid')
    hub.aiEnabled = false
    expect(analyze(hub, 'search_messages', args)).not.toContain('messageUid')
  } finally { await ctx.fiber.dispose() }
})
