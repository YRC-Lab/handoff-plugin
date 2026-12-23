import { test, expect, mock } from 'claude-code/testing'
import type { On, PluginOptions } from 'claude-code'
import { buildConfig, resolveSettings, DEFAULTS } from '../hooks/register'

// Expected texts and numbers come from the code-side defaults; the tests run the mod on the manifest's defaults,
// so any drift between the two shows up as a failure here.
const D = buildConfig()
const MIN = 60_000
const FIRE_AFTER_MS = D.idleMs
const CTX_IDLE_MS = D.ctxIdleMs
const BG_GRACE_MS = D.bgGraceMs

type Limit = { kind: string; percentUsed: number; resetsAt?: string }
type Ctl = {
  tokens: number
  percent: number | undefined
  pending: number
  noTranscript: boolean
  platform: 'macos' | 'windows' | 'linux'
  pad: number
  limits: Limit[]
  env: Record<string, string>
}

// The engine underneath the mod: records what is submitted and toasted, reports the controlled context size,
// background-task count and environment.
function world(on: On, init: Partial<Ctl> = {}) {
  const clock = mock.clock(on)
  mock.store(on)
  const ctl: Ctl = { tokens: 200_000, percent: undefined, pending: 0, noTranscript: false, platform: 'macos', pad: 0, limits: [], env: {}, ...init }
  const submitted: string[] = []
  const contexts: (readonly string[] | undefined)[] = []
  const toasts: string[] = []
  on('ui.toast', ($, e) => {
    toasts.push(e.text)
    return { value: undefined }
  })
  on('prompt.submit', ($, e) => {
    // only what the watcher itself sends; the prompts the tests play as the user or a peer are left out
    if (!['composer', 'bridge', 'unclassified', 'peer'].includes(String(e.origin?.kind))) submitted.push(e.text)
    contexts.push(e.context)
    return { text: e.text } as any
  })
  on('tool.call', () => ({ result: 'ok', text: 'ok' }) as any)
  on('turn.start', (_, e) => ({ turnId: e.turnId }) as any)
  on('turn.complete', (_, e) => ({ text: e.answer }))
  on('session.start', (_, e) => ({ cwd: e.cwd }) as any)
  on('session.usage', () => ({ value: { startedAt: 0, context: { tokens: ctl.tokens, percent: ctl.percent, window: 1_000_000 }, rateLimits: ctl.limits } }) as any)
  on('env.get', (_, e) => ({ value: ctl.env[e.name] !== undefined ? ctl.env[e.name] : e.name === 'HOME' ? '/tmp/h' : undefined }) as any)
  on('session.id', () => ({ value: 'sid-1' }) as any)
  const runs: string[] = []
  on('process.run', (_, e) => {
    runs.push(JSON.stringify(e))
    // a configurable environment variable: printenv on POSIX, `set NAME` through cmd.exe on Windows
    if (e.argv[2]?.includes('printenv')) return { value: { exitCode: 0, stdout: ctl.env[String(e.argv[4])] !== undefined ? `${ctl.env[String(e.argv[4])]}\n` : '', stderr: '' } } as any
    if (e.argv[0] === 'cmd.exe') {
      const name = String(e.argv[4]).toLowerCase()
      const lines = Object.entries(ctl.env).filter(([k]) => k.toLowerCase().startsWith(name)).map(([k, v]) => `${k}=${v}`)
      return { value: { exitCode: lines.length ? 0 : 1, stdout: lines.map(l => `${l}\r\n`).join(''), stderr: '' } } as any
    }
    return { value: { exitCode: 0, stdout: '', stderr: '' } } as any
  })
  // The session transcript: ctl.pending background tasks still running, plus one that already finished.
  const TRANSCRIPT = '/tmp/h/.claude/projects/p/sid-1.jsonl'
  const transcript = () => {
    const use = (id: string) => JSON.stringify({ message: { content: [{ type: 'tool_use', id, input: { command: 'x', run_in_background: true } }] } })
    const lines = [...(ctl.pad ? ['x'.repeat(ctl.pad)] : []), use('toolu_finished'), JSON.stringify({ message: { content: '<task-notification><tool-use-id>toolu_finished</tool-use-id></task-notification>' } })]
    for (let i = 0; i < ctl.pending; i++) lines.push(use(`toolu_bg${i}`))
    return `${lines.join('\n')}\n`
  }
  // An in-memory file system behind $.fs; every call is recorded in runs as well.
  const files = new Map<string, { text: string; version: number; mtimeMs: number }>()
  const fileOf = (path: string) => (path === TRANSCRIPT && !ctl.noTranscript ? { text: transcript(), version: 1, mtimeMs: 0 } : files.get(path))
  const missing = (path: string) => Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' })
  on('session.info', () => ({ value: { transcriptPath: TRANSCRIPT, platform: ctl.platform } }) as any)
  on('fs.read', (_, e) => {
    runs.push(JSON.stringify({ fs: 'read', path: e.path, offset: e.offset }))
    const f = fileOf(e.path)
    if (!f) throw missing(e.path)
    const from = e.offset ?? 0
    return { value: f.text.slice(from, e.length === undefined ? undefined : from + e.length) } as any
  })
  on('fs.stat', (_, e) => {
    const f = fileOf(e.path)
    if (!f) throw missing(e.path)
    return { value: { kind: 'file', size: f.text.length, mtimeMs: f.mtimeMs, isLink: false, version: f.version } } as any
  })
  on('fs.exists', (_, e) => ({ value: fileOf(e.path) !== undefined || [...files.keys()].some(k => k.startsWith(`${e.path}/`)) }) as any)
  on('fs.write', async (_, e) => {
    runs.push(JSON.stringify({ fs: 'write', path: e.path, text: e.text }))
    const f = files.get(e.path)
    if (e.ifVersion !== undefined && (f?.version ?? 0) !== e.ifVersion) return { value: { isSet: false, version: f?.version ?? 0 } } as any
    files.set(e.path, { text: e.text, version: (f?.version ?? 0) + 1, mtimeMs: await clock.now() })
    return { value: e.ifVersion !== undefined ? { isSet: true, version: (f?.version ?? 0) + 1 } : undefined } as any
  })
  on('fs.rename', (_, e) => {
    runs.push(JSON.stringify({ fs: 'rename', from: e.from, to: e.to }))
    const f = files.get(e.from)
    if (!f) throw missing(e.from)
    files.delete(e.from)
    files.set(e.to, f)
    return { value: undefined } as any
  })
  on('fs.list', (_, e) => ({ value: [...files.keys()].filter(k => k.startsWith(`${e.path}/`)).map(k => ({ name: k.slice(e.path.length + 1), kind: 'file', size: files.get(k)!.text.length })) }) as any)
  on('fs.remove', (_, e) => {
    runs.push(JSON.stringify({ fs: 'remove', path: e.path }))
    files.delete(e.path)
    return { value: undefined } as any
  })
  return { clock, submitted, contexts, toasts, ctl, runs, files }
}

function lastState(runs: string[]): any {
  for (let i = runs.length - 1; i >= 0; i--) {
    const r = JSON.parse(runs[i]!)
    if (r.fs === 'write' && String(r.path).endsWith('/handoff-watcher/state/sid-1.json.tmp')) return JSON.parse(r.text)
  }
  return undefined
}

const turnEnd = { answer: 'ok', durationMs: 1, isAborted: false, turnId: 't', reason: 'answer' } as const
const userSays = (text: string) => ({ text, origin: { kind: 'composer' } }) as any
const fromPeer = (text = 'assignment') => ({ text, origin: { kind: 'unclassified' } }) as any
const handoffRuns = ($: any, skill = 'handoff:handoff') => $.tool.call({ tool: 'Skill', skill })
const fires = (submitted: string[]) => submitted.filter(t => t === D.idlePrompt).length
const isQuota = (t: string) => t.startsWith('Handoff (automatic trigger from handoff-watcher: ') && t !== D.idlePrompt
const ctxFires = (s: string[]) => s.filter(t => t.includes('context is'))
const HAN = new RegExp('[\u3400-\u9fff]')
const hasHan = (s: string) => HAN.test(s)

test('after the user speaks, 50 minutes idle triggers one handoff; further idle does not repeat it', async ($, on) => {
  const { clock, submitted } = world(on)
  await $.prompt.submit(userSays('fix my slides'))
  await $.turn.complete(turnEnd as any)
  await clock.advance(FIRE_AFTER_MS - 1000)
  expect(fires(submitted)).toBe(0)
  await clock.advance(2000)
  expect(fires(submitted)).toBe(1)
  // the end of the handoff turn, or a turn caused by a background notification, must not re-arm
  await $.turn.complete(turnEnd as any)
  await clock.advance(FIRE_AFTER_MS * 3)
  expect(fires(submitted)).toBe(1)
  // arms again only when the user speaks
  await $.prompt.submit(userSays('continue'))
  await $.turn.complete(turnEnd as any)
  await clock.advance(FIRE_AFTER_MS + 1000)
  expect(fires(submitted)).toBe(2)
})

test('a new turn in between restarts the timer', async ($, on) => {
  const { clock, submitted } = world(on)
  await $.prompt.submit(userSays('a'))
  await $.turn.complete(turnEnd as any)
  await clock.advance(FIRE_AFTER_MS - 5000)
  await $.turn.start({ turnId: 't2' } as any)
  await $.turn.complete(turnEnd as any)
  await clock.advance(FIRE_AFTER_MS - 5000)
  expect(fires(submitted)).toBe(0)
})

test('context below the minimum token count is not handed off', async ($, on) => {
  const { clock, submitted } = world(on, { tokens: D.minTokens - 1 })
  await $.prompt.submit(userSays('a'))
  await $.turn.complete(turnEnd as any)
  await clock.advance(FIRE_AFTER_MS + 1000)
  expect(fires(submitted)).toBe(0)
})

test('once the user said "hand off" and the handoff skill ran, no automatic handoff follows', async ($, on) => {
  const { clock, submitted } = world(on)
  await $.prompt.submit(userSays('hand off'))
  await handoffRuns($)
  await $.turn.complete(turnEnd as any)
  await clock.advance(FIRE_AFTER_MS + 1000)
  expect(fires(submitted)).toBe(0)
})

test('after a handoff, the user speaking again re-arms', async ($, on) => {
  const { clock, submitted } = world(on)
  await $.prompt.submit(userSays('hand off'))
  await handoffRuns($)
  await $.turn.complete(turnEnd as any)
  await $.prompt.submit(userSays('continue with the next step'))
  await $.turn.complete(turnEnd as any)
  await clock.advance(FIRE_AFTER_MS + 1000)
  expect(fires(submitted)).toBe(1)
})

test('a resume message that mentions a handoff file, without the handoff skill running, still arms', async ($, on) => {
  const { clock, submitted } = world(on)
  await $.prompt.submit(userSays('Continue the thesis report. First read this handoff summary: ~/notes/_handoffs/Handoff_2026-10-13_x.md'))
  await $.turn.complete(turnEnd as any)
  await clock.advance(FIRE_AFTER_MS + 1000)
  expect(fires(submitted)).toBe(1)
})

test('other skills do not count as a handoff', async ($, on) => {
  const { clock, submitted } = world(on)
  await $.prompt.submit(userSays('a'))
  await handoffRuns($, 'superpowers:systematic-debugging')
  await handoffRuns($, 'handoff-notes')
  await $.turn.complete(turnEnd as any)
  await clock.advance(FIRE_AFTER_MS + 1000)
  expect(fires(submitted)).toBe(1)
})

test('the skill name without a prefix counts as a handoff', async ($, on) => {
  const { clock, submitted } = world(on)
  await $.prompt.submit(userSays('b'))
  await handoffRuns($, 'handoff')
  await $.turn.complete(turnEnd as any)
  await clock.advance(FIRE_AFTER_MS + 1000)
  expect(fires(submitted)).toBe(0)
})

test('the 5-hour limit at 95% forces one handoff; the same limit window does not trigger again', async ($, on) => {
  const { submitted } = world(on, { limits: [{ kind: 'five_hour', percentUsed: 95.2, resetsAt: '2026-10-10T08:00:00Z' }] })
  await $.prompt.submit(userSays('a'))
  await $.turn.complete(turnEnd as any)
  expect(submitted.filter(isQuota)).toHaveLength(1)
  expect(submitted.filter(isQuota)[0]).toContain('5-hour usage limit used 95.2%')
  // the end of the handoff turn and the user speaking again: same window, no second trigger
  await $.turn.complete(turnEnd as any)
  await $.prompt.submit(userSays('b'))
  await $.turn.complete(turnEnd as any)
  expect(submitted.filter(isQuota)).toHaveLength(1)
})

test('a usage limit at 94.9% does not trigger', async ($, on) => {
  const { submitted } = world(on, { limits: [{ kind: 'five_hour', percentUsed: 94.9 }, { kind: 'seven_day', percentUsed: 50 }] })
  await $.prompt.submit(userSays('a'))
  await $.turn.complete(turnEnd as any)
  expect(submitted.filter(isQuota)).toHaveLength(0)
})

test('the 7-day limit at 95% forces a handoff and advises pausing', async ($, on) => {
  const { submitted, toasts } = world(on, { limits: [{ kind: 'seven_day', percentUsed: 96, resetsAt: '2026-10-13T02:00:00Z' }] }, )
  await $.prompt.submit(userSays('a'))
  await $.turn.complete(turnEnd as any)
  expect(submitted.filter(isQuota)).toHaveLength(1)
  expect(submitted.filter(isQuota)[0]).toContain('pausing until the limit resets')
  expect(toasts.some(t => t.includes('consider pausing') && t.includes('7-day usage limit used 96%'))).toBe(true)
})

test('no idle timer starts after a forced handoff', async ($, on) => {
  const { clock, submitted } = world(on, { limits: [{ kind: 'five_hour', percentUsed: 99 }] })
  await $.prompt.submit(userSays('a'))
  await $.turn.complete(turnEnd as any)
  await $.turn.complete(turnEnd as any)
  await clock.advance(FIRE_AFTER_MS * 2)
  expect(fires(submitted)).toBe(0)
})

// ── context thresholds: notes and idle handoff ──

test('contextNote: 39% once, from 40% on every message, 60% replaces 40%, jumping past the notice counts it as shown', () => {
  expect(D.contextNote(38, false).line).toBe(undefined)
  expect(D.contextNote(31, false).line).toBe(undefined)
  expect(D.contextNote(undefined, false)).toEqual({ line: undefined, told30: false })
  expect(D.contextNote(39, false).line).toBe('[context 39%] Past 39%: close to 40%, wrap up the current piece and get ready to hand off')
  expect(D.contextNote(39, true).line).toBe(undefined)
  const n40 = D.contextNote(41, true).line
  expect(n40).toBe('[context 41%] Past 40%: finish the current piece, then run the handoff skill; take on no new work')
  expect(D.contextNote(41, true).line).toBe(n40)
  expect(D.contextNote(61, true).line).toBe('[context 61%] Past 60%: stop now and run the handoff skill immediately')
  expect(D.contextNote(45, false).told30).toBe(true)
  expect(n40!.length - '[context 41%] '.length).toBeLessThanOrEqual(100)
  expect(D.idleDelay(39)).toBe(FIRE_AFTER_MS)
  expect(D.idleDelay(40)).toBe(CTX_IDLE_MS.handoff)
  expect(D.idleDelay(60)).toBe(CTX_IDLE_MS.stop)
})

test('note on each message: 39% only once, every message from 40%, new text at 60%, a restarted session counts again', async ($, on) => {
  const { contexts, ctl } = world(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true } as any)
  for (const p of [10, 39, 39, 41, 43, 61, 62]) {
    ctl.percent = p
    await $.prompt.submit(userSays(String(p)))
  }
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true } as any)
  ctl.percent = 39
  await $.prompt.submit(userSays('restart'))
  expect(contexts[0]).toBe(undefined)
  expect(contexts[1]?.[0]).toContain('[context 39%] Past 39%')
  expect(contexts[2]).toBe(undefined)
  expect(contexts[3]?.[0]).toContain('[context 41%] Past 40%: finish the current piece')
  expect(contexts[4]?.[0]).toContain('[context 43%] Past 40%')
  expect(contexts[5]?.[0]).toBe('[context 61%] Past 60%: stop now and run the handoff skill immediately')
  expect(contexts[6]?.[0]).toContain('[context 62%] Past 60%: stop now')
  expect(contexts[7]?.[0]).toContain('[context 39%] Past 39%')
})

test('context at 40% or more, 3 minutes idle sends the handoff; 39% does not come early', async ($, on) => {
  const { clock, submitted, ctl } = world(on, { tokens: 400_000, percent: 39 })
  await $.prompt.submit(userSays('a'))
  await $.turn.complete(turnEnd as any)
  await clock.advance(CTX_IDLE_MS.handoff + 1000)
  expect(ctxFires(submitted)).toHaveLength(0)
  ctl.percent = 41
  await $.prompt.submit(userSays('b'))
  await $.turn.complete(turnEnd as any)
  await clock.advance(CTX_IDLE_MS.handoff - 1000)
  expect(ctxFires(submitted)).toHaveLength(0)
  await clock.advance(2000)
  expect(ctxFires(submitted)).toHaveLength(1)
  expect(ctxFires(submitted)[0]).toContain('context is 41% used')
  // no repeat after the handoff turn ends
  await $.turn.complete(turnEnd as any)
  await clock.advance(FIRE_AFTER_MS)
  expect(ctxFires(submitted)).toHaveLength(1)
})

test('context at 60% or more sends after 1 minute idle', async ($, on) => {
  const { clock, submitted } = world(on, { tokens: 400_000, percent: 65 })
  await $.prompt.submit(userSays('a'))
  await $.turn.complete(turnEnd as any)
  await clock.advance(CTX_IDLE_MS.stop + 1000)
  expect(ctxFires(submitted)).toHaveLength(1)
})

test('pending background work: nothing sent; once collected, sent after the next turn ends', async ($, on) => {
  const { clock, submitted, ctl } = world(on, { tokens: 400_000, percent: 45, pending: 1 })
  await $.prompt.submit(userSays('a'))
  await $.turn.complete(turnEnd as any)
  await clock.advance(CTX_IDLE_MS.handoff * 5)
  expect(ctxFires(submitted)).toHaveLength(0)
  ctl.pending = 0
  await $.turn.complete(turnEnd as any)
  await clock.advance(CTX_IDLE_MS.handoff + 1000)
  expect(ctxFires(submitted)).toHaveLength(1)
})

test('background work that cannot be determined (no transcript) counts as pending: nothing sent', async ($, on) => {
  const { clock, submitted } = world(on, { tokens: 400_000, percent: 70, noTranscript: true })
  await $.prompt.submit(userSays('a'))
  await $.turn.complete(turnEnd as any)
  await clock.advance(CTX_IDLE_MS.stop * 5)
  expect(ctxFires(submitted)).toHaveLength(0)
})

test('background tasks are counted from the transcript without python or a shell (issue #1)', async ($, on) => {
  const { clock, runs } = world(on)
  await $.prompt.submit(userSays('a'))
  await $.turn.complete(turnEnd as any)
  await clock.advance(FIRE_AFTER_MS + 1000)
  expect(runs.some(r => r.includes('sid-1.jsonl') && r.includes('"read"'))).toBe(true)
  expect(runs.some(r => r.includes('python'))).toBe(false)
})

test('no context handoff when the handoff skill already ran', async ($, on) => {
  const { clock, submitted } = world(on, { tokens: 400_000, percent: 70 })
  await $.prompt.submit(userSays('hand off'))
  await handoffRuns($)
  await $.turn.complete(turnEnd as any)
  await clock.advance(CTX_IDLE_MS.stop * 5)
  expect(ctxFires(submitted)).toHaveLength(0)
})

// ── hand-written handoffs ──
const handoffFile = '/home/me/notes/_handoffs/Handoff_2026-11-15_x.md'

test('hand-written: Write of a handoff file, then idle, sends nothing', async ($, on) => {
  const { clock, submitted } = world(on)
  await $.prompt.submit(userSays('a'))
  await $.tool.call({ tool: 'Write', file_path: handoffFile, content: 'x' } as any)
  await $.turn.complete(turnEnd as any)
  await clock.advance(FIRE_AFTER_MS + 1000)
  expect(fires(submitted)).toBe(0)
})

test('hand-written: Edit of pending.md, then idle, sends nothing', async ($, on) => {
  const { clock, submitted } = world(on)
  await $.prompt.submit(userSays('a'))
  await $.tool.call({ tool: 'Edit', file_path: '/x/_handoffs/pending.md', old_string: 'a', new_string: 'b' } as any)
  await $.turn.complete(turnEnd as any)
  await clock.advance(FIRE_AFTER_MS + 1000)
  expect(fires(submitted)).toBe(0)
})

test('hand-written: a Bash command containing pending_index.py, then idle, sends nothing', async ($, on) => {
  const { clock, submitted } = world(on)
  await $.prompt.submit(userSays('a'))
  await $.tool.call({ tool: 'Bash', command: 'python3 /x/pending_index.py --path /y/pending.md' } as any)
  await $.turn.complete(turnEnd as any)
  await clock.advance(FIRE_AFTER_MS + 1000)
  expect(fires(submitted)).toBe(0)
})

test('the index run through the tools/py launcher counts as handed off too (handoff 3.5.1)', async ($, on) => {
  const { clock, submitted } = world(on)
  await $.prompt.submit(userSays('a'))
  await $.tool.call({ tool: 'Bash', command: 'sh "/p/tools/py" pending_index.py --path "/y/pending.md"' } as any)
  await $.turn.complete(turnEnd as any)
  await clock.advance(FIRE_AFTER_MS + 1000)
  expect(fires(submitted)).toBe(0)
})

test('handoff:pending-review does not count as handed off; one handoff is still sent', async ($, on) => {
  const { clock, submitted } = world(on)
  await $.prompt.submit(userSays('a'))
  await handoffRuns($, 'handoff:pending-review')
  await $.turn.complete(turnEnd as any)
  await clock.advance(FIRE_AFTER_MS + 1000)
  expect(fires(submitted)).toBe(1)
})

test('an ordinary Write elsewhere does not count as handed off; one handoff is still sent', async ($, on) => {
  const { clock, submitted } = world(on)
  await $.prompt.submit(userSays('a'))
  await $.tool.call({ tool: 'Write', file_path: '/x/notes/foo.md', content: 'x' } as any)
  await $.tool.call({ tool: 'Write', file_path: '/x/_handoffs/Handoff_a.txt', content: 'x' } as any)
  await $.tool.call({ tool: 'Bash', command: 'ls' } as any)
  await $.turn.complete(turnEnd as any)
  await clock.advance(FIRE_AFTER_MS + 1000)
  expect(fires(submitted)).toBe(1)
})

test('isHandoffSkill: only handoff and handoff:handoff', () => {
  expect(D.isHandoffSkill('handoff')).toBe(true)
  expect(D.isHandoffSkill('handoff:handoff')).toBe(true)
  expect(D.isHandoffSkill('handoff:pending-review')).toBe(false)
  expect(D.isHandoffSkill('handoff-notes')).toBe(false)
})

test('50 minutes idle with background work: 0 sends; collected, then 50 minutes after the next turn end: 1 send', async ($, on) => {
  const { clock, submitted, ctl } = world(on, { pending: 1 })
  await $.prompt.submit(userSays('a'))
  await $.turn.complete(turnEnd as any)
  await clock.advance(FIRE_AFTER_MS + 1000)
  expect(fires(submitted)).toBe(0)
  ctl.pending = 0
  await $.turn.complete(turnEnd as any)
  await clock.advance(FIRE_AFTER_MS + 1000)
  expect(fires(submitted)).toBe(1)
})

test('usage limit: a small conversation hitting 95% does not use up the slot; one send once tokens suffice', async ($, on) => {
  const { submitted, ctl } = world(on, { tokens: D.minTokens - 1, limits: [{ kind: 'five_hour', percentUsed: 96, resetsAt: '2026-11-15T08:00:00Z' }] })
  await $.prompt.submit(userSays('a'))
  await $.turn.complete(turnEnd as any)
  expect(submitted.filter(isQuota)).toHaveLength(0)
  ctl.tokens = 200_000
  await $.prompt.submit(userSays('b'))
  await $.turn.complete(turnEnd as any)
  expect(submitted.filter(isQuota)).toHaveLength(1)
  await $.turn.complete(turnEnd as any)
  await $.prompt.submit(userSays('c'))
  await $.turn.complete(turnEnd as any)
  expect(submitted.filter(isQuota)).toHaveLength(1)
})

test('all default prompts name Skill(handoff:handoff), speak of "the user", and are plain English', () => {
  for (const t of [D.idlePrompt, D.quotaPrompt('x'), D.contextPrompt(41), D.contextPrompt(41, true), D.backgroundPrompt(2), D.backgroundPrompt(-1)]) {
    expect(t).toContain('Skill(handoff:handoff)')
    expect(t).toContain("the user's decision")
    expect(hasHan(t)).toBe(false)
  }
  expect(D.idlePrompt).toContain('has been idle')
  expect(D.reminderPrompt).not.toContain('Skill(handoff:handoff)')
  expect(hasHan(D.reminderPrompt)).toBe(false)
  for (const v of Object.values(DEFAULTS)) if (typeof v === 'string') expect(hasHan(v)).toBe(false)
})

test('the public defaults carry no environment-specific strings', () => {
  const all = JSON.stringify(DEFAULTS)
  for (const bad of ['her' + 'dr', 'spawn' + '.sh', 'rel' + 'ay', 'LEADER-' + 'REPORT', 'RELAY' + '_', 'Asia/' + 'Taipei', 'zh' + '-TW']) expect(all.toLowerCase()).not.toContain(bad.toLowerCase())
})

// ── worker mode (off by default; turned on by options) ──
const W: PluginOptions = {
  workerEnvVar: 'TEST_WORKER',
  roleEnvVar: 'TEST_ROLE',
  nonWorkerRoles: 'leader,manager',
  reportPattern: '^DONE-REPORT:',
  workerContextSuffix: ' Then start the next worker and make sure it is working before you stop.',
}
const reportEnd = { ...turnEnd, answer: 'done\nDONE-REPORT: task 1 finished' } as any
const isRemind = (t: string) => t === D.reminderPrompt
const workerEnv = { TEST_WORKER: '1', TEST_ROLE: 'worker' }

test('worker mode is off by default: a marked environment gets no reminder and no arming from non-composer prompts', async ($, on) => {
  const { clock, submitted } = world(on, { env: workerEnv })
  await $.prompt.submit(fromPeer())
  await $.turn.complete(turnEnd as any)
  await clock.advance(FIRE_AFTER_MS * 3)
  expect(submitted.filter(t => t !== 'assignment')).toHaveLength(0)
})

test('worker, report present, 50 minutes idle: nothing is sent', { options: W }, async ($, on) => {
  const { clock, submitted } = world(on, { env: workerEnv })
  await $.prompt.submit(fromPeer())
  await $.turn.complete(reportEnd)
  await clock.advance(FIRE_AFTER_MS * 3)
  expect(submitted.filter(t => t !== 'assignment')).toHaveLength(0)
})

test('worker, no report: one reminder (not a handoff); more idle does not repeat it', { options: W }, async ($, on) => {
  const { clock, submitted } = world(on, { env: workerEnv })
  await $.prompt.submit(fromPeer())
  await $.turn.complete(turnEnd as any)
  await clock.advance(FIRE_AFTER_MS - 1000)
  expect(submitted.filter(isRemind)).toHaveLength(0)
  await clock.advance(2000)
  expect(submitted.filter(isRemind)).toHaveLength(1)
  expect(fires(submitted)).toBe(0)
  await $.turn.complete(turnEnd as any)
  await clock.advance(FIRE_AFTER_MS * 3)
  expect(submitted.filter(isRemind)).toHaveLength(1)
  expect(fires(submitted)).toBe(0)
})

test('worker with background work: 0 sends', { options: W }, async ($, on) => {
  const { clock, submitted } = world(on, { env: workerEnv, pending: 1 })
  await $.prompt.submit(fromPeer())
  await $.turn.complete(turnEnd as any)
  await clock.advance(FIRE_AFTER_MS * 2)
  expect(submitted.filter(t => t !== 'assignment')).toHaveLength(0)
})

test('worker at context 41% from a non-composer origin: one handoff, with the worker suffix', { options: W }, async ($, on) => {
  const { clock, submitted } = world(on, { env: workerEnv, tokens: 400_000, percent: 41 })
  await $.prompt.submit(fromPeer())
  await $.turn.complete(turnEnd as any)
  await clock.advance(CTX_IDLE_MS.handoff + 1000)
  expect(ctxFires(submitted)).toHaveLength(1)
  expect(ctxFires(submitted)[0]).toContain('start the next worker')
  expect(ctxFires(submitted)[0]).toContain('Skill(handoff:handoff)')
})

test('non-worker: behavior unchanged and the context prompt has no worker suffix', { options: W }, async ($, on) => {
  const { clock, submitted } = world(on, { tokens: 400_000, percent: 41 })
  await $.prompt.submit(userSays('a'))
  await $.turn.complete(turnEnd as any)
  await clock.advance(CTX_IDLE_MS.handoff + 1000)
  expect(ctxFires(submitted)).toHaveLength(1)
  expect(ctxFires(submitted)[0]).not.toContain('start the next worker')
  expect(D.contextPrompt(41)).not.toContain('start the next worker')
})

test('non-worker: a non-composer origin (peer) does not arm; 50 minutes idle sends nothing', { options: W }, async ($, on) => {
  const { clock, submitted } = world(on)
  await $.prompt.submit({ text: 'assignment', origin: { kind: 'peer' } } as any)
  await $.turn.complete(turnEnd as any)
  await clock.advance(FIRE_AFTER_MS * 2)
  expect(submitted.filter(t => t !== 'assignment')).toHaveLength(0)
})

test('worker: the turn of its own reminder does not trigger another path', { options: W }, async ($, on) => {
  const { clock, submitted } = world(on, { env: workerEnv })
  await $.prompt.submit(fromPeer())
  await $.turn.complete(turnEnd as any)
  await clock.advance(FIRE_AFTER_MS + 1000)
  await $.turn.complete(reportEnd)
  await clock.advance(FIRE_AFTER_MS * 3)
  expect(submitted.filter(isRemind)).toHaveLength(1)
  expect(fires(submitted)).toBe(0)
})

for (const [pct, idle] of [[45, CTX_IDLE_MS.handoff], [65, CTX_IDLE_MS.stop]] as const) {
  test(`worker, report present, context ${pct}% idle: 0 sends`, { options: W }, async ($, on) => {
    const { clock, submitted } = world(on, { env: workerEnv, tokens: 400_000, percent: pct })
    await $.prompt.submit(fromPeer())
    await $.turn.complete(reportEnd)
    await clock.advance(idle * 3 + FIRE_AFTER_MS)
    expect(submitted.filter(t => t !== 'assignment')).toHaveLength(0)
  })
}

test('worker, no report, 45%: one handoff', { options: W }, async ($, on) => {
  const { clock, submitted } = world(on, { env: workerEnv, tokens: 400_000, percent: 45 })
  await $.prompt.submit(fromPeer())
  await $.turn.complete(turnEnd as any)
  await clock.advance(CTX_IDLE_MS.handoff + 1000)
  expect(ctxFires(submitted)).toHaveLength(1)
})

test('the reminder resets with each new assignment: remind, assign again, idle again without a report: second reminder', { options: W }, async ($, on) => {
  const { clock, submitted } = world(on, { env: workerEnv })
  await $.prompt.submit(fromPeer())
  await $.turn.complete(turnEnd as any)
  await clock.advance(FIRE_AFTER_MS + 1000)
  expect(submitted.filter(isRemind)).toHaveLength(1)
  // the reminder turn ends with no new prompt: no repeat
  await $.turn.complete(turnEnd as any)
  await clock.advance(FIRE_AFTER_MS * 3)
  expect(submitted.filter(isRemind)).toHaveLength(1)
  // the leader sends another assignment
  await $.prompt.submit({ text: 'second assignment', origin: { kind: 'peer' } } as any)
  await $.turn.complete(turnEnd as any)
  await clock.advance(FIRE_AFTER_MS + 1000)
  expect(submitted.filter(isRemind)).toHaveLength(2)
})

// ── roles: a non-worker role is never a worker ──
const roleCase = (name: string, env: Record<string, string>, expectRemind: number) =>
  test(name, { options: W }, async ($, on) => {
    const { clock, submitted } = world(on, { env })
    await $.prompt.submit(fromPeer())
    await $.turn.complete(turnEnd as any)
    await clock.advance(FIRE_AFTER_MS + 2000)
    expect(submitted.filter(isRemind)).toHaveLength(expectRemind)
  })
roleCase('role "leader" without the worker marker, no report, 50 minutes idle: no reminder', { TEST_ROLE: 'leader' }, 0)
roleCase('role "manager" with a stale worker marker: no reminder', { TEST_WORKER: '1', TEST_ROLE: 'manager' }, 0)
roleCase('role "worker" with the worker marker, no report, 50 minutes idle: one reminder as usual', workerEnv, 1)
roleCase('worker marker "0" is not a worker', { TEST_WORKER: '0' }, 0)

// ── background work stuck, handoff not done, event log ──

test('idle 50 minutes with background work never collected: at 55 minutes the "check background work, then hand off" prompt is sent once', async ($, on) => {
  const { clock, submitted } = world(on, { tokens: 300_000, pending: 3 })
  await $.prompt.submit(userSays('a'))
  await $.turn.complete(turnEnd as any)
  await clock.advance(FIRE_AFTER_MS + 1000)
  expect(submitted.filter(t => t === D.backgroundPrompt(3))).toHaveLength(0)
  await clock.advance(BG_GRACE_MS - FIRE_AFTER_MS)
  expect(submitted.filter(t => t === D.backgroundPrompt(3))).toHaveLength(1)
  expect(submitted[submitted.length - 1]).toContain('Skill(handoff:handoff)')
  expect(submitted[submitted.length - 1]).toContain('(3 running)')
  // once only, and not after the cache has expired
  await $.turn.complete(turnEnd as any)
  await clock.advance(FIRE_AFTER_MS * 3)
  expect(submitted.filter(t => t === D.backgroundPrompt(3))).toHaveLength(1)
})

test('background work collected before 55 minutes (a new turn): normal idle path restarts, no background prompt', async ($, on) => {
  const { clock, submitted, ctl } = world(on, { tokens: 300_000, pending: 1 })
  await $.prompt.submit(userSays('a'))
  await $.turn.complete(turnEnd as any)
  await clock.advance(FIRE_AFTER_MS + 2 * MIN)
  ctl.pending = 0
  await $.turn.start({ turnId: 't2' } as any)
  await $.turn.complete(turnEnd as any)
  await clock.advance(10 * MIN)
  expect(submitted.filter(t => t === D.backgroundPrompt(1))).toHaveLength(0)
  await clock.advance(FIRE_AFTER_MS)
  expect(fires(submitted)).toBe(1)
})

test('the worker reminder path with background work stays silent (unchanged)', { options: W }, async ($, on) => {
  const { clock, submitted } = world(on, { env: workerEnv, pending: 1 })
  await $.prompt.submit({ text: 'assignment', origin: { kind: 'peer' } } as any)
  await $.turn.complete(turnEnd as any)
  await clock.advance(FIRE_AFTER_MS * 2)
  expect(submitted.filter(t => t !== 'assignment')).toHaveLength(0)
})

test('the watcher sent a handoff but that turn did no handoff work: a toast warns', async ($, on) => {
  const { clock, submitted, toasts } = world(on)
  await $.prompt.submit(userSays('a'))
  await $.turn.complete(turnEnd as any)
  await clock.advance(FIRE_AFTER_MS + 1000)
  expect(fires(submitted)).toBe(1)
  await $.turn.complete(turnEnd as any) // the handoff turn ends with no Skill and no handoff file
  expect(toasts.some(t => t.includes('did not complete it'))).toBe(true)
})

test('the handoff turn ran the handoff skill: no warning', async ($, on) => {
  const { clock, toasts } = world(on)
  await $.prompt.submit(userSays('a'))
  await $.turn.complete(turnEnd as any)
  await clock.advance(FIRE_AFTER_MS + 1000)
  await handoffRuns($)
  await $.turn.complete(turnEnd as any)
  expect(toasts.some(t => t.includes('did not complete it'))).toBe(false)
})

test('every decision appends one line to daemon/handoff-watcher.jsonl, without conversation content', async ($, on) => {
  const { clock, runs } = world(on)
  await $.prompt.submit(userSays('fix my slides'))
  await $.turn.complete(turnEnd as any)
  await clock.advance(FIRE_AFTER_MS + 1000)
  const logged = runs.filter(s => s.includes('handoff-watcher.jsonl'))
  expect(logged.some(s => s.includes('armed'))).toBe(true)
  expect(logged.some(s => s.includes('sent'))).toBe(true)
  expect(logged.every(s => !s.includes('slides'))).toBe(true)
})

test('read-only pending_index.py --check / --audit does not count as a handoff: idle 50 minutes still sends once', async ($, on) => {
  const { clock, submitted } = world(on)
  await $.prompt.submit(userSays('look at the pending file'))
  await $.tool.call({ tool: 'Bash', command: 'python3 ~/x/pending_index.py --check --path p.md' } as any)
  await $.turn.complete(turnEnd as any)
  await clock.advance(FIRE_AFTER_MS + 1000)
  expect(fires(submitted)).toBe(1)
})

// ════════════════════════════════════════════════════════════════
// Options (one test or more per option)
// ════════════════════════════════════════════════════════════════

test('resolveSettings: missing, empty, wrong-typed and negative values fall back to the default', () => {
  expect(resolveSettings({})).toEqual(DEFAULTS)
  expect(resolveSettings({ idleDelayMinutes: 'x' as any, idlePrompt: '', minTokens: -5, eventLog: 'no' as any, stateFile: 'no' as any })).toEqual(DEFAULTS)
  expect(resolveSettings({ idleDelayMinutes: 7 }).idleDelayMinutes).toBe(7)
})

test('option idleDelayMinutes: 10 minutes idle sends, and the prompt says 10', { options: { idleDelayMinutes: 10 } }, async ($, on) => {
  const { clock, submitted } = world(on)
  await $.prompt.submit(userSays('a'))
  await $.turn.complete(turnEnd as any)
  await clock.advance(10 * MIN - 1000)
  expect(submitted).toHaveLength(0)
  await clock.advance(2000)
  expect(submitted).toHaveLength(1)
  expect(submitted[0]).toContain('idle for about 10 minutes')
})

test('option cacheTtlMinutes: a timer that fires after the cache lifetime is dropped', { options: { cacheTtlMinutes: 30 } }, async ($, on) => {
  const { clock, submitted } = world(on)
  await $.prompt.submit(userSays('a'))
  await $.turn.complete(turnEnd as any)
  await clock.advance(FIRE_AFTER_MS + 1000)
  expect(submitted).toHaveLength(0)
})

test('option minTokens: a higher minimum blocks a 200k-token conversation', { options: { minTokens: 300_000 } }, async ($, on) => {
  const { clock, submitted } = world(on)
  await $.prompt.submit(userSays('a'))
  await $.turn.complete(turnEnd as any)
  await clock.advance(FIRE_AFTER_MS + 1000)
  expect(submitted).toHaveLength(0)
})

test('option minTokens: also applies to the usage-limit path', { options: { minTokens: 300_000 } }, async ($, on) => {
  const { submitted } = world(on, { limits: [{ kind: 'five_hour', percentUsed: 99 }] })
  await $.prompt.submit(userSays('a'))
  await $.turn.complete(turnEnd as any)
  expect(submitted.filter(isQuota)).toHaveLength(0)
})

const CTX_OPTS: PluginOptions = {
  contextNoticePercent: 20,
  contextHandoffPercent: 25,
  contextStopPercent: 30,
  contextHandoffIdleMinutes: 7,
  contextStopIdleMinutes: 2,
}

test('options context thresholds and short idle delays: notes, delays and the sent prompt follow them', { options: CTX_OPTS }, async ($, on) => {
  const { clock, submitted, contexts, ctl } = world(on, { tokens: 400_000, percent: 21 })
  await $.prompt.submit(userSays('a'))
  expect(contexts[0]?.[0]).toContain('[context 21%] Past 20%: close to 25%')
  ctl.percent = 26
  await $.prompt.submit(userSays('b'))
  expect(contexts[1]?.[0]).toContain('Past 25%')
  ctl.percent = 31
  await $.prompt.submit(userSays('c'))
  expect(contexts[2]?.[0]).toContain('Past 30%: stop now')
  await $.turn.complete(turnEnd as any)
  await clock.advance(2 * MIN - 1000)
  expect(ctxFires(submitted)).toHaveLength(0)
  await clock.advance(2000)
  expect(ctxFires(submitted)).toHaveLength(1)
  await $.turn.complete(turnEnd as any) // the handoff turn ends
  ctl.percent = 27
  await $.prompt.submit(userSays('d'))
  await $.turn.complete(turnEnd as any)
  await clock.advance(7 * MIN - 1000)
  expect(ctxFires(submitted)).toHaveLength(1)
  await clock.advance(2000)
  expect(ctxFires(submitted)).toHaveLength(2)
})

test('option quotaLimitPercent: 80 makes 85% trigger', { options: { quotaLimitPercent: 80 } }, async ($, on) => {
  const { submitted } = world(on, { limits: [{ kind: 'five_hour', percentUsed: 85 }] })
  await $.prompt.submit(userSays('a'))
  await $.turn.complete(turnEnd as any)
  expect(submitted.filter(isQuota)).toHaveLength(1)
})

test('options bgGraceMinutes and bgRecheckMinutes: the background prompt comes at the grace time, rechecked at the interval', { options: { idleDelayMinutes: 10, bgGraceMinutes: 20, bgRecheckMinutes: 4 } }, async ($, on) => {
  const { clock, submitted, runs } = world(on, { pending: 2 })
  await $.prompt.submit(userSays('a'))
  await $.turn.complete(turnEnd as any)
  await clock.advance(19 * MIN)
  expect(submitted).toHaveLength(0)
  await clock.advance(2 * MIN)
  expect(submitted).toHaveLength(1)
  expect(submitted[0]).toContain('about 20 minutes')
  // rechecks happened: python ran more than twice between minute 10 and 20
  expect(runs.filter(r => r.includes('sid-1.jsonl') && r.includes('"read"')).length).toBeGreaterThanOrEqual(3)
})

test('option handoffSkillPattern: a custom skill name counts as a handoff', { options: { handoffSkillPattern: '^my-handoff$' } }, async ($, on) => {
  const { clock, submitted } = world(on)
  await $.prompt.submit(userSays('a'))
  await handoffRuns($, 'handoff:handoff') // no longer counts
  await $.turn.complete(turnEnd as any)
  await clock.advance(FIRE_AFTER_MS + 1000)
  expect(fires(submitted)).toBe(1)
  await $.prompt.submit(userSays('b'))
  await handoffRuns($, 'my-handoff')
  await $.turn.complete(turnEnd as any)
  await clock.advance(FIRE_AFTER_MS + 1000)
  expect(fires(submitted)).toBe(1)
})

test('option handoffFilePattern: a custom path pattern counts, the default one no longer does', { options: { handoffFilePattern: '/handover/.*\\.txt$' } }, async ($, on) => {
  const { clock, submitted } = world(on)
  await $.prompt.submit(userSays('a'))
  await $.tool.call({ tool: 'Write', file_path: handoffFile, content: 'x' } as any)
  await $.turn.complete(turnEnd as any)
  await clock.advance(FIRE_AFTER_MS + 1000)
  expect(fires(submitted)).toBe(1)
  await $.prompt.submit(userSays('b'))
  await $.tool.call({ tool: 'Write', file_path: '/x/handover/today.txt', content: 'x' } as any)
  await $.turn.complete(turnEnd as any)
  await clock.advance(FIRE_AFTER_MS + 1000)
  expect(fires(submitted)).toBe(1)
})

test('options handoffCommandPattern and handoffCommandExcludePattern', { options: { handoffCommandPattern: 'make handoff', handoffCommandExcludePattern: '--dry-run' } }, async ($, on) => {
  const { clock, submitted } = world(on)
  await $.prompt.submit(userSays('a'))
  await $.tool.call({ tool: 'Bash', command: 'make handoff --dry-run' } as any)
  await $.tool.call({ tool: 'Bash', command: 'python3 pending_index.py' } as any)
  await $.turn.complete(turnEnd as any)
  await clock.advance(FIRE_AFTER_MS + 1000)
  expect(fires(submitted)).toBe(1)
  await $.prompt.submit(userSays('b'))
  await $.tool.call({ tool: 'Bash', command: 'make handoff' } as any)
  await $.turn.complete(turnEnd as any)
  await clock.advance(FIRE_AFTER_MS + 1000)
  expect(fires(submitted)).toBe(1)
})

test('an invalid pattern option falls back to the default instead of breaking the mod', { options: { handoffFilePattern: '(' } }, async ($, on) => {
  const { clock, submitted } = world(on)
  await $.prompt.submit(userSays('a'))
  await $.tool.call({ tool: 'Edit', file_path: '/x/pending.md', old_string: 'a', new_string: 'b' } as any)
  await $.turn.complete(turnEnd as any)
  await clock.advance(FIRE_AFTER_MS + 1000)
  expect(fires(submitted)).toBe(0)
})

test('options timeZone and locale: the reset time follows them', { options: { timeZone: 'Asia/Tokyo', locale: 'en-US' } }, async ($, on) => {
  const { submitted } = world(on, { limits: [{ kind: 'five_hour', percentUsed: 96, resetsAt: '2026-10-10T08:00:00Z' }] })
  await $.prompt.submit(userSays('a'))
  await $.turn.complete(turnEnd as any)
  expect(submitted.filter(isQuota)[0]).toMatch(/resets 10\/10, 17:00/)
})

test('option timeZone: UTC shows the UTC hour', { options: { timeZone: 'UTC', locale: 'en-US' } }, async ($, on) => {
  const { submitted } = world(on, { limits: [{ kind: 'five_hour', percentUsed: 96, resetsAt: '2026-10-10T08:00:00Z' }] })
  await $.prompt.submit(userSays('a'))
  await $.turn.complete(turnEnd as any)
  expect(submitted.filter(isQuota)[0]).toMatch(/resets 10\/10, 08:00/)
})

test('default timeZone and locale: the system ones are used (the text has a reset time, no fixed zone)', async ($, on) => {
  const { submitted } = world(on, { limits: [{ kind: 'five_hour', percentUsed: 96, resetsAt: '2026-10-10T08:00:00Z' }] })
  await $.prompt.submit(userSays('a'))
  await $.turn.complete(turnEnd as any)
  expect(submitted.filter(isQuota)[0]).toMatch(/resets .*\d/)
})

test('option eventLog: false writes no log line', { options: { eventLog: false } }, async ($, on) => {
  const { clock, runs } = world(on)
  await $.prompt.submit(userSays('a'))
  await $.turn.complete(turnEnd as any)
  await clock.advance(FIRE_AFTER_MS + 1000)
  expect(runs.filter(s => s.includes('handoff-watcher.jsonl'))).toHaveLength(0)
})

test('options idlePrompt and contextPrompt: custom wording, placeholders filled', {
  options: { idlePrompt: 'Idle for {idleMinutes} min, please hand off.', contextPrompt: 'Context {percent}% used, hand off.{workerSuffix}' },
}, async ($, on) => {
  const a = world(on)
  await $.prompt.submit(userSays('a'))
  await $.turn.complete(turnEnd as any)
  await a.clock.advance(FIRE_AFTER_MS + 1000)
  expect(a.submitted).toEqual(['Idle for 50 min, please hand off.'])
})

test('option contextPrompt: custom wording on the context path', { options: { contextPrompt: 'Context {percent}% used, hand off.' } }, async ($, on) => {
  const { clock, submitted } = world(on, { tokens: 400_000, percent: 44 })
  await $.prompt.submit(userSays('a'))
  await $.turn.complete(turnEnd as any)
  await clock.advance(CTX_IDLE_MS.handoff + 1000)
  expect(submitted).toEqual(['Context 44% used, hand off.'])
})

test('option quotaPrompt: custom wording with {what}', { options: { quotaPrompt: 'Hand off now: {what}' } }, async ($, on) => {
  const { submitted } = world(on, { limits: [{ kind: 'five_hour', percentUsed: 96 }] })
  await $.prompt.submit(userSays('a'))
  await $.turn.complete(turnEnd as any)
  expect(submitted).toEqual(['Hand off now: 5-hour usage limit used 96%'])
})

test('options backgroundPrompt, backgroundCountKnown, backgroundCountUnknown', {
  options: { backgroundPrompt: 'BG {count} after {idleMinutes}/{graceMinutes}', backgroundCountKnown: '{n} tasks', backgroundCountUnknown: 'who knows' },
}, async ($, on) => {
  const known = world(on, { tokens: 300_000, pending: 2 })
  await $.prompt.submit(userSays('a'))
  await $.turn.complete(turnEnd as any)
  await known.clock.advance(BG_GRACE_MS + 1000)
  expect(known.submitted).toEqual(['BG 2 tasks after 50/55'])
})

test('option backgroundCountUnknown: used when the count cannot be determined', { options: { backgroundCountUnknown: 'who knows' } }, async ($, on) => {
  const { clock, submitted } = world(on, { tokens: 300_000, noTranscript: true })
  await $.prompt.submit(userSays('a'))
  await $.turn.complete(turnEnd as any)
  await clock.advance(BG_GRACE_MS + 1000)
  expect(submitted).toHaveLength(1)
  expect(submitted[0]).toContain('(who knows)')
})

test('option reminderPrompt: custom wording, {idleMinutes} filled', { options: { ...W, reminderPrompt: 'Report within {idleMinutes} minutes of idling.' } }, async ($, on) => {
  const { clock, submitted } = world(on, { env: workerEnv })
  await $.prompt.submit(fromPeer())
  await $.turn.complete(turnEnd as any)
  await clock.advance(FIRE_AFTER_MS + 1000)
  expect(submitted).toEqual(['Report within 50 minutes of idling.'])
})

test('options noticeNote, handoffNote, stopNote: custom wording and placeholders', {
  options: { noticeNote: 'N {percent}/{notice}/{handoff}/{stop}', handoffNote: 'H {percent}', stopNote: 'S {percent}' },
}, async ($, on) => {
  const { contexts, ctl } = world(on)
  for (const p of [39, 45, 70]) {
    ctl.percent = p
    await $.prompt.submit(userSays(String(p)))
  }
  expect(contexts.map(c => c?.[0])).toEqual(['N 39/39/40/60', 'H 45', 'S 70'])
})

test('options quotaFiveHourName, quotaSevenDayName, quotaWhat, quotaReset, quotaJoin, quotaPauseNote: both limits at once', {
  options: {
    quotaFiveHourName: '5h', quotaSevenDayName: '7d', quotaWhat: '{name}={percent}{reset}', quotaReset: ' @{time}',
    quotaJoin: ' + ', quotaPauseNote: ' PAUSE', timeZone: 'UTC', locale: 'en-US',
  },
}, async ($, on) => {
  const { submitted } = world(on, {
    limits: [
      { kind: 'five_hour', percentUsed: 96, resetsAt: '2026-10-10T08:00:00Z' },
      { kind: 'seven_day', percentUsed: 97 },
    ],
  })
  await $.prompt.submit(userSays('a'))
  await $.turn.complete(turnEnd as any)
  expect(submitted.filter(isQuota)).toHaveLength(1)
  expect(submitted.filter(isQuota)[0]).toContain('5h=96 @10/10, 08:00 + 7d=97 PAUSE')
})

// worker-mode options, one by one
test('option workerEnvVar: a different variable name marks the worker', { options: { workerEnvVar: 'OTHER_WORKER' } }, async ($, on) => {
  const { clock, submitted } = world(on, { env: { OTHER_WORKER: '1', TEST_WORKER: '1' } })
  await $.prompt.submit(fromPeer())
  await $.turn.complete(turnEnd as any)
  await clock.advance(FIRE_AFTER_MS + 1000)
  expect(submitted.filter(isRemind)).toHaveLength(1)
})

test('option roleEnvVar and nonWorkerRoles: a listed role is not a worker, an unlisted one is', { options: { ...W, nonWorkerRoles: 'lead' } }, async ($, on) => {
  const a = world(on, { env: { TEST_WORKER: '1', TEST_ROLE: 'lead' } })
  await $.prompt.submit(fromPeer())
  await $.turn.complete(turnEnd as any)
  await a.clock.advance(FIRE_AFTER_MS + 1000)
  expect(a.submitted.filter(isRemind)).toHaveLength(0)
})

test('option nonWorkerRoles: a role not on the list is still a worker', { options: { ...W, nonWorkerRoles: 'lead' } }, async ($, on) => {
  const { clock, submitted } = world(on, { env: { TEST_WORKER: '1', TEST_ROLE: 'manager' } })
  await $.prompt.submit(fromPeer())
  await $.turn.complete(turnEnd as any)
  await clock.advance(FIRE_AFTER_MS + 1000)
  expect(submitted.filter(isRemind)).toHaveLength(1)
})

test('option reportPattern: only the configured marker counts as a report', { options: W }, async ($, on) => {
  const { clock, submitted } = world(on, { env: workerEnv })
  await $.prompt.submit(fromPeer())
  await $.turn.complete({ ...turnEnd, answer: 'REPORT: wrong marker' } as any)
  await clock.advance(FIRE_AFTER_MS + 1000)
  expect(submitted.filter(isRemind)).toHaveLength(1)
})

test('option workerContextSuffix: appended only for a worker', { options: { ...W, contextPrompt: 'Ctx {percent}%.{workerSuffix}' } }, async ($, on) => {
  const { clock, submitted } = world(on, { env: workerEnv, tokens: 400_000, percent: 45 })
  await $.prompt.submit(fromPeer())
  await $.turn.complete(turnEnd as any)
  await clock.advance(CTX_IDLE_MS.handoff + 1000)
  expect(submitted.filter(t => t.startsWith('Ctx'))).toEqual(['Ctx 45%. Then start the next worker and make sure it is working before you stop.'])
})

// ════════════════════════════════════════════════════════════════
// State file (workorder W1)
// ════════════════════════════════════════════════════════════════

test('state file: user speaks, turn ends: status armed, fireAt = 50 minutes after the turn end, fireKind idle', async ($, on) => {
  const { clock, runs } = world(on)
  await $.prompt.submit(userSays('a'))
  await $.turn.complete(turnEnd as any)
  const st = lastState(runs)
  expect(st).toBeDefined()
  expect(st.status).toBe('armed')
  expect(st.fireKind).toBe('idle')
  expect(st.fireAt).toBe(new Date(FIRE_AFTER_MS).toISOString())
  expect(st.version).toBe(1)
  expect(st.sessionId).toBe('sid-1')
  expect(st.thresholds).toEqual({ notice: 39, handoff: 40, stop: 60 })
})

test('state file: context percent at 45: fireKind context, fireAt 3 minutes after', async ($, on) => {
  const { clock, runs } = world(on, { percent: 45 })
  await $.prompt.submit(userSays('a'))
  await $.turn.complete(turnEnd as any)
  const st = lastState(runs)
  expect(st).toBeDefined()
  expect(st.status).toBe('armed')
  expect(st.fireKind).toBe('context')
  expect(st.contextPercent).toBe(45)
  expect(st.fireAt).toBe(new Date(CTX_IDLE_MS.handoff).toISOString())
})

test('state file: after the timer fires: status sent, lastSent.kind idle, fireAt null', async ($, on) => {
  const { clock, runs, submitted } = world(on)
  await $.prompt.submit(userSays('a'))
  await $.turn.complete(turnEnd as any)
  await clock.advance(FIRE_AFTER_MS + 1000)
  expect(fires(submitted)).toBe(1)
  const st = lastState(runs)
  expect(st).toBeDefined()
  expect(st.status).toBe('sent')
  expect(st.lastSent?.kind).toBe('idle')
  expect(st.fireAt).toBeNull()
  expect(st.fireKind).toBeNull()
})

test('state file: a Skill(handoff:handoff) tool call: status handed_off', async ($, on) => {
  const { runs } = world(on)
  await $.prompt.submit(userSays('hand off'))
  await handoffRuns($)
  const st = lastState(runs)
  expect(st).toBeDefined()
  expect(st.status).toBe('handed_off')
  expect(st.fireAt).toBeNull()
  expect(st.fireKind).toBeNull()
})

test('state file: stateFile false: no run writes a state path', { options: { stateFile: false } }, async ($, on) => {
  const { clock, runs } = world(on)
  await $.prompt.submit(userSays('a'))
  await $.turn.complete(turnEnd as any)
  await clock.advance(FIRE_AFTER_MS + 1000)
  const stateRuns = runs.filter(r => r.includes('handoff-watcher/state/sid-1.json.tmp'))
  expect(stateRuns.length).toBe(0)
  expect(lastState(runs)).toBeUndefined()
})

test('state file: path uses CLAUDE_CONFIG_DIR when env.get returns it', async ($, on) => {
  const { runs } = world(on, { env: { CLAUDE_CONFIG_DIR: '/custom/claude' } })
  await $.prompt.submit(userSays('a'))
  await $.turn.complete(turnEnd as any)
  const st = lastState(runs)
  expect(st).toBeDefined()
  expect(st.status).toBe('armed')
  const found = runs.some(r => r.includes('/custom/claude/handoff-watcher/state/sid-1.json.tmp'))
  expect(found).toBe(true)
})

// ── native Windows (issue #1): no /bin/sh, no python3, maybe no HOME ──
// USERPROFILE is written POSIX-style: the test host resolves 'C:/' as a relative path
const WIN = { platform: 'windows' as const, env: { HOME: '', USERPROFILE: '/win/Users/s' } }

test('windows: a whole idle handoff runs no /bin/sh and no python', async ($, on) => {
  const { clock, submitted, runs } = world(on, WIN)
  await $.prompt.submit(userSays('a'))
  await $.turn.complete(turnEnd as any)
  await clock.advance(FIRE_AFTER_MS + 1000)
  expect(fires(submitted)).toBe(1)
  expect(runs.some(r => r.includes('/bin/sh') || r.includes('python'))).toBe(false)
})

test('windows: without HOME, files go under USERPROFILE/.claude; the event log is appended line by line', async ($, on) => {
  const { clock, files } = world(on, WIN)
  await $.prompt.submit(userSays('a'))
  await $.turn.complete(turnEnd as any)
  await clock.advance(FIRE_AFTER_MS + 1000)
  expect(files.has('/win/Users/s/.claude/handoff-watcher/state/sid-1.json')).toBe(true)
  const log = files.get('/win/Users/s/.claude/daemon/handoff-watcher.jsonl')!.text.trim().split('\n').map(l => JSON.parse(l))
  expect(log.map(l => l.event)).toContain('armed')
  expect(log.map(l => l.event)).toContain('sent')
})

test('windows: a log past the size limit moves to .1 before the next line', async ($, on) => {
  const { clock, files } = world(on, WIN)
  files.set('/win/Users/s/.claude/daemon/handoff-watcher.jsonl', { text: 'x'.repeat(3 * 1024 * 1024), version: 1, mtimeMs: 0 })
  await $.prompt.submit(userSays('a'))
  await $.turn.complete(turnEnd as any)
  expect(files.get('/win/Users/s/.claude/daemon/handoff-watcher.jsonl.1')!.text.length).toBe(3 * 1024 * 1024)
  expect(files.get('/win/Users/s/.claude/daemon/handoff-watcher.jsonl')!.text.length).toBeLessThan(10_000)
})

test('windows: the worker variable is read through cmd set, matching the exact name only', { options: W }, async ($, on) => {
  const { clock, submitted, runs } = world(on, { ...WIN, env: { ...WIN.env, TEST_WORKER_X: 'no', TEST_WORKER: '1', TEST_ROLE: 'worker' } })
  await $.prompt.submit(fromPeer())
  await $.turn.complete(turnEnd as any)
  await clock.advance(FIRE_AFTER_MS + 1000)
  expect(submitted.filter(isRemind)).toHaveLength(1)
  expect(runs.some(r => r.includes('cmd.exe'))).toBe(true)
})

test('a transcript larger than one read, with a line cut at the read boundary, is counted right', async ($, on) => {
  const { clock, submitted } = world(on, { tokens: 300_000, pending: 2, pad: 4 * 1024 * 1024 - 20 })
  await $.prompt.submit(userSays('a'))
  await $.turn.complete(turnEnd as any)
  await clock.advance(BG_GRACE_MS + 1000)
  expect(submitted).toEqual([D.backgroundPrompt(2)])
})

test('state files untouched for over a week are removed at session start; fresh ones stay', async ($, on) => {
  const { clock, files } = world(on)
  const dir = '/tmp/h/.claude/handoff-watcher/state'
  files.set(`${dir}/old.json`, { text: '{}', version: 1, mtimeMs: 0 })
  await clock.advance(8 * 24 * 60 * MIN)
  files.set(`${dir}/new.json`, { text: '{}', version: 1, mtimeMs: await clock.now() })
  await $.session.start({ cwd: '/w' } as any)
  expect(files.has(`${dir}/old.json`)).toBe(false)
  expect(files.has(`${dir}/new.json`)).toBe(true)
})

// ── worker state line (statePattern) ──
const S = { ...W, statePattern: '^WORKER-STATE:\\s*(done|todo|wait)\\b' }
const ends = (answer: string) => ({ ...turnEnd, answer }) as any
const stateCases: [string, string, number, string | null][] = [
  ['todo', 'ok\nWORKER-STATE: todo write the file', 1, 'todo'],
  ['no state line', 'ok', 1, null],
  ['a report but no state line', 'ok\nDONE-REPORT: task 1', 1, null],
  ['done', 'ok\nDONE-REPORT: task 1\nWORKER-STATE: done\n\n', 0, 'done'],
  ['wait', 'ok\nWORKER-STATE: wait the leader', 0, 'wait'],
  ['done not on the last line', 'WORKER-STATE: done\nOne more thing', 1, null],
  ['done quoted', 'ok\n> WORKER-STATE: done', 1, null],
  ['done in an unclosed code block', '```\nWORKER-STATE: done', 1, null],
  ['done inside a closed code block', '```\nWORKER-STATE: done\n```', 1, null],
  ['done after a closed code block', '```\nx\n```\nWORKER-STATE: done', 0, 'done'],
]
for (const [name, answer, sends, paneState] of stateCases)
  test(`state line, ${name}: ${sends} reminder(s)`, { options: S }, async ($, on) => {
    const { clock, submitted, runs } = world(on, { env: workerEnv })
    await $.prompt.submit(fromPeer())
    await $.turn.complete(ends(answer))
    expect(lastState(runs).paneState).toBe(paneState)
    await clock.advance(FIRE_AFTER_MS * 3)
    expect(submitted).toEqual(sends ? [D.reminderPrompt] : [])
  })

test('state line: done at 45% context sends nothing', { options: S }, async ($, on) => {
  const { clock, submitted } = world(on, { env: workerEnv, tokens: 400_000, percent: 45 })
  await $.prompt.submit(fromPeer())
  await $.turn.complete(ends('WORKER-STATE: done'))
  await clock.advance(FIRE_AFTER_MS * 3)
  expect(submitted).toEqual([])
})

test('state line: todo at 45% context still gets the context handoff', { options: S }, async ($, on) => {
  const { clock, submitted } = world(on, { env: workerEnv, tokens: 400_000, percent: 45 })
  await $.prompt.submit(fromPeer())
  await $.turn.complete(ends('WORKER-STATE: todo x'))
  await clock.advance(CTX_IDLE_MS.handoff + 1000)
  expect(ctxFires(submitted).length).toBe(1)
})

test('state line: done at a usage limit sends nothing', { options: S }, async ($, on) => {
  const { clock, submitted } = world(on, { env: workerEnv, limits: [{ kind: 'five_hour', percentUsed: 99 }] })
  await $.prompt.submit(fromPeer())
  await $.turn.complete(ends('WORKER-STATE: done'))
  await clock.advance(FIRE_AFTER_MS * 3)
  expect(submitted).toEqual([])
})

for (const answer of ['WORKER-STATE: todo x', 'ok'])
  test(`state line, ${answer}: a new message cancels the timer`, { options: S }, async ($, on) => {
    const { clock, submitted } = world(on, { env: workerEnv })
    await $.prompt.submit(fromPeer())
    await $.turn.complete(ends(answer))
    await clock.advance(FIRE_AFTER_MS - 1000)
    await $.prompt.submit(fromPeer('more work'))
    await clock.advance(FIRE_AFTER_MS)
    expect(submitted).toEqual([])
  })

test('state line: a new turn clears the previous state in the state file', { options: S }, async ($, on) => {
  const { runs } = world(on, { env: workerEnv })
  await $.prompt.submit(fromPeer())
  await $.turn.complete(ends('WORKER-STATE: done'))
  await $.turn.start({ turnId: 't2' } as any)
  expect(lastState(runs).paneState).toBe(null)
})

test('state line: a non-worker is unaffected', { options: S }, async ($, on) => {
  const { clock, submitted, runs } = world(on)
  await $.prompt.submit(userSays('a'))
  await $.turn.complete(ends('WORKER-STATE: done'))
  expect('paneState' in lastState(runs)).toBe(false)
  await clock.advance(FIRE_AFTER_MS + 1000)
  expect(fires(submitted)).toBe(1)
})

test('state line off by default: a todo after a report sends nothing, no paneState field', { options: W }, async ($, on) => {
  const { clock, submitted, runs } = world(on, { env: workerEnv })
  await $.prompt.submit(fromPeer())
  await $.turn.complete(ends('DONE-REPORT: x\nWORKER-STATE: todo y'))
  expect('paneState' in lastState(runs)).toBe(false)
  await clock.advance(FIRE_AFTER_MS * 3)
  expect(submitted).toEqual([])
})

test('state line: an invalid pattern leaves the feature off', { options: { ...W, statePattern: '(' } }, async ($, on) => {
  const { clock, submitted } = world(on, { env: workerEnv })
  await $.prompt.submit(fromPeer())
  await $.turn.complete(reportEnd)
  await clock.advance(FIRE_AFTER_MS * 3)
  expect(submitted).toEqual([])
})
