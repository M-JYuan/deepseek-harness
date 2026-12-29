import { Context } from '@deepseek-ai/cordis'
import Hub from '@deepseek-ai/dsh-wxchat-core'
import { expect, it, onTestFinished, vi } from 'vitest'
import Controller from '../src/index.ts'

function fixture(host = '127.0.0.1', remote = false) {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  const create = vi.fn(async () => ({ id: 'demo' }))
  ctx.provide('webServer', { host } as never)
  ctx.provide('connection', { allowsRemoteAuthorities: remote } as never)
  ctx.provide('schedule', { create } as never)
  const hub = new Hub(ctx, { dataRoot: ':memory:' })
  const api = new Controller(ctx)
  const owner = ctx.extend({ invocation: { peer: { principal: { kind: 'owner' } }, signal: new AbortController().signal } })
  const guest = ctx.extend({ invocation: { peer: { principal: { kind: 'guest' } } } })
  return { api, hub, owner: owner.wxchatController, guest: guest.wxchatController, create }
}

it('requires a local authenticated owner for both consent and data', async () => {
  const { api, guest, hub } = fixture()
  for (const denied of [api, guest, fixture('192.0.2.1').owner, fixture('127.0.0.1', true).owner]) {
    await expect(denied.overview()).rejects.toMatchObject({ code: 'wxchat/owner-required' })
    await expect(denied.setAiEnabled(true)).rejects.toMatchObject({ code: 'wxchat/owner-required' })
  }
  expect(hub.aiEnabled).toBe(false)
})

it('imports, retrieves evidence and requires consent for a scheduled prompt with no archive fields', async () => {
  const { owner, create } = fixture()
  const jsonl = JSON.stringify({ convId: 'group', msgId: 8, timestamp: 1750000000, text: '虚构数据' })
  expect(await owner.importBatch({ source: 'wechat', accountId: 'test', jsonl })).toMatchObject({ added: 1 })
  expect(await owner.overview()).toMatchObject({ messages: 1, aiEnabled: false })
  const hit = (await owner.searchMessages({ query: '虚构' }))[0]!
  expect((await owner.getContext(hit.uid))[0]?.text).toBe('虚构数据')
  await expect(owner.media(-1)).rejects.toMatchObject({ code: 'gateway/bad-request' })
  await expect(owner.listConversations({ limit: -1 })).rejects.toMatchObject({ code: 'gateway/bad-request' })
  await expect(owner.analyze({})).rejects.toMatchObject({ code: 'gateway/bad-request' })
  await expect(owner.analyze({ convUid: 'missing' })).rejects.toMatchObject({ code: 'wxchat/not-found' })
  expect(await owner.analyze({ convUid: hit.convUid })).toMatchObject({ messages: 1, participants: [{ messages: 1 }] })
  await expect(owner.scheduleDigest(8, 'Asia/Shanghai')).rejects.toMatchObject({ code: 'wxchat/unavailable' })
  expect(create).not.toHaveBeenCalled()
  await owner.setAiEnabled(true)
  await expect(owner.scheduleDigest(8, 'not a zone')).rejects.toMatchObject({ code: 'gateway/bad-request' })
  expect(await owner.scheduleDigest(8, 'Asia/Shanghai')).toBe('demo')
  expect(create).toHaveBeenCalledOnce()
  expect(JSON.stringify(create.mock.calls)).not.toContain('虚构数据')
  create.mockRejectedValueOnce(Object.assign(new Error('Invalid timing'), { name: 'ScheduleInputError' }))
  await expect(owner.scheduleDigest(8, 'UTC')).rejects.toMatchObject({ code: 'gateway/bad-request' })
})
