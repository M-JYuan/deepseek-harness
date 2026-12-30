/** Stand-in for runtime/wx_export.py: same line protocol, driven by argv and FIXTURE_* environment. */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const emit = (frame) => process.stdout.write(`${JSON.stringify(frame)}\n`)
const args = process.argv.slice(2)
const value = (flag) => { const i = args.indexOf(flag); return i === -1 ? undefined : args[i + 1] }
const account = value('--account') ?? 'wxid_fixture'
const source = value('--source') ?? 'wechat'

switch (args[0]) {
  case 'status':
    emit({ type: 'status', python: '3.12.0', platform: 'linux', wechat: { installed: true, running: Number(process.env.FIXTURE_RUNNING ?? 0) },
      accounts: [{ wxid: account, dataDir: '/nowhere' }], keys: { databases: 3, keyed: 3, messageDatabases: 1, messageKeyed: 1, missing: [] },
      wxkit: { path: '/usr/bin/wxkit', version: 'wxkit 0.10.1' }, home: process.env.WX_EXPORT_HOME, mirror: join(process.env.WX_EXPORT_HOME, 'mirror'),
      wecom: { installed: true, running: 0, mirror: '/wm', accounts: [{ account: '1688000000000001', dataDir: '/w', hasKey: true, masterOk: true, error: '' }] } })
    break
  case 'list':
    if (args.includes('--progress')) emit({ type: 'progress', stage: 'decrypt', percent: 25, db: 'message_0.db', done: 1, total: 4 })
    emit({ type: 'conversations', account, source, conversations: [
      { user: 'group@chatroom', name: '项目组', rows: 600, lastTime: 1750000000, kind: 'group', hidden: false },
      { user: 'peer', name: '', rows: 3, lastTime: 1750000100, kind: 'chat', hidden: true },
    ] })
    break
  case 'keys': {
    const exit = Number(process.env.FIXTURE_FAIL_EXIT ?? 0)
    if (exit !== 0) {
      emit({ type: 'error', code: exit, message: 'fixture failure' })
      process.exit(exit)
    }
    emit({ type: 'phase', phase: 'launch' })
    emit({ type: 'phase', phase: 'scan' })
    emit({ type: 'progress', percent: 50, found: 1, dbs: 3, elapsed: 2 })
    emit({ type: 'done', coverage: { databases: 3, keyed: 3, messageDatabases: 1, messageKeyed: 1, missing: [] } })
    break
  }
  case 'export': {
    const out = value('--out')
    const only = value('--conversations')
    const wanted = only === undefined ? ['group@chatroom', 'peer'] : only.split(',')
    emit({ type: 'phase', phase: 'export', total: wanted.length })
    for (const user of wanted) {
      writeFileSync(join(out, `${user}.html`), '<html></html>')
      emit({ type: 'conversation', user, name: user, rows: 1, file: join(out, `${user}.html`), sourceRows: 1 })
    }
    emit({ type: 'done', account, conversations: wanted.length, skipped: 0, messages: 0, outDir: out })
    break
  }
  case 'collect': {
    const out = value('--out')
    const only = value('--conversations')
    const withMedia = args.includes('--with-media')
    const wanted = only === undefined ? ['group@chatroom', 'peer', 'placeholder'] : only.split(',')
    emit({ type: 'phase', phase: 'export', total: wanted.length })
    if (Number(process.env.FIXTURE_COLLECT_DELAY_MS ?? 0) > 0) await new Promise(resolve => setTimeout(resolve, Number(process.env.FIXTURE_COLLECT_DELAY_MS)))
    const shard = (user, name, rows, n) => {
      const file = join(out, `${String(n).padStart(5, '0')}.jsonl`)
      writeFileSync(file, Array.from({ length: rows }, (_, i) => JSON.stringify({ source, accountId: account, convId: user, convName: name,
        msgId: `${user}-${i}`, timestamp: 1750000000 + i, senderName: i % 2 ? '我' : '甲', isSelf: Boolean(i % 2), type: 'text', text: `消息 ${i}` })).join('\n') + '\n')
      if (withMedia) {
        mkdirSync(join(out, `${String(n).padStart(5, '0')}_assets`), { recursive: true })
        const png = join(out, `${String(n).padStart(5, '0')}_assets`, 'pixel.png')
        writeFileSync(png, Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c636000020000050001e2265c590000000049454e44ae426082', 'hex'))
        writeFileSync(join(out, `${String(n).padStart(5, '0')}.media.json`), JSON.stringify({ [`${user}-0`]: [{ file: png, kind: 'image' }], 'orphan-id': [{ file: png, kind: 'image' }] }))
      }
      emit({ type: 'conversation', user, name, rows, file, sourceRows: rows, ...(withMedia ? { media: join(out, `${String(n).padStart(5, '0')}.media.json`) } : {}) })
    }
    if (wanted.includes('group@chatroom')) shard('group@chatroom', '项目组', 600, 1)
    if (wanted.includes('peer')) shard('peer', 'peer', 3, 2)
    if (wanted.includes('placeholder')) emit({ type: 'skipped', user: 'placeholder', name: 'placeholder', reason: '没有消息表（系统占位会话）' })
    emit({ type: 'done', account, source, conversations: wanted.length - 1, skipped: 1, messages: 603, outDir: out })
    break
  }
  default:
    emit({ type: 'error', code: 2, message: `unknown command ${args[0]}` })
    process.exit(2)
}
