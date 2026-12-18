import type { Hook, Register, PluginOptions } from 'claude-code'

type Engine = Parameters<Hook<'turn.complete'>>[0]

const MIN = 60_000

// ---------------------------------------------------------------------------
// Options. Every tunable value is a `userConfig` field in .claude-plugin/plugin.json.
// DEFAULTS is the code-side fallback (an empty, missing or invalid value falls back to it);
// the manifest repeats the same defaults for the config menu, and the tests run on the manifest's
// defaults and expect these, so the two cannot drift unnoticed.
// Prompt and note templates take {placeholders}; unknown placeholders are left as written.
// ---------------------------------------------------------------------------
const DECIDE =
  'Treat this as triggered by the user: skip Step 0.5 and ask no questions; put any point that needs the user\'s decision under open decisions in the handoff document.'

export const DEFAULTS = {
  // timing
  idleDelayMinutes: 50, // the prompt cache lives 1 hour; leave 10 minutes for the handoff itself
  cacheTtlMinutes: 60, // a timer that fires later than this (laptop slept) is dropped: the cache is cold
  contextHandoffIdleMinutes: 3, // idle wait once context passed the handoff threshold
  contextStopIdleMinutes: 1, // idle wait once context passed the stop threshold
  bgGraceMinutes: 55, // with background work still pending, wait this long (rechecking) before the background prompt
  bgRecheckMinutes: 5,
  // thresholds
  contextNoticePercent: 39,
  contextHandoffPercent: 40,
  contextStopPercent: 60,
  quotaLimitPercent: 95,
  minTokens: 60_000, // a conversation with less context is not worth a handoff
  // what counts as "already handed off"
  handoffSkillPattern: '^handoff(:handoff)?$',
  handoffFilePattern: '_handoffs/Handoff_.*\\.md$|/pending\\.md$',
  handoffCommandPattern: 'pending_index\\.py',
  handoffCommandExcludePattern: '--(check|audit)\\b',
  // dates in the usage-limit text ('' = system locale / system time zone)
  locale: '',
  timeZone: '',
  eventLog: true,
  stateFile: true,
  // prompts sent to the model
  idlePrompt:
    `Handoff (automatic trigger from handoff-watcher: the conversation has been idle for about {idleMinutes} minutes and the prompt cache is about to expire. Call Skill(handoff:handoff). ${DECIDE})`,
  contextPrompt:
    `Handoff (automatic trigger from handoff-watcher: context is {percent}% used and the conversation is idle. Call Skill(handoff:handoff). ${DECIDE}{workerSuffix})`,
  quotaPrompt: `Handoff (automatic trigger from handoff-watcher: {what}. Call Skill(handoff:handoff). ${DECIDE})`,
  backgroundPrompt:
    'Handoff (automatic trigger from handoff-watcher: background work was not collected, the conversation has been idle for about {graceMinutes} minutes and the prompt cache expires soon ({count}). ' +
    'First check with TaskOutput or ps whether these background tasks are still running; stop finished or unneeded ones with TaskStop. ' +
    `Then call Skill(handoff:handoff); the handoff document must say which background work is still running, where its output is, and how to take it over. ${DECIDE})`,
  reminderPrompt:
    'Report reminder (automatic, from handoff-watcher; this is not a handoff): you are a worker and have been idle for about {idleMinutes} minutes with no report in your last answer. ' +
    'If your task list is done, write your report now and do not write a handoff document; if not, keep going; if you are stuck, say why in the unfinished part of the report.',
  // notes appended to each user message once context is high ('' keeps the default)
  noticeNote: '[context {percent}%] Past {notice}%: close to {handoff}%, wrap up the current piece and get ready to hand off',
  handoffNote: '[context {percent}%] Past {handoff}%: finish the current piece, then run the handoff skill; take on no new work',
  stopNote: '[context {percent}%] Past {stop}%: stop now and run the handoff skill immediately',
  // usage-limit wording
  quotaFiveHourName: '5-hour usage limit',
  quotaSevenDayName: '7-day usage limit',
  quotaWhat: '{name} used {percent}%{reset}',
  quotaReset: ', resets {time}',
  quotaJoin: '; ',
  quotaPauseNote: '; at the end of the handoff message, remind the user that pausing until the limit resets is advised',
  backgroundCountKnown: '{n} running',
  backgroundCountUnknown: 'count unknown',
  // worker mode: OFF unless workerEnvVar is set
  workerEnvVar: '', // env var that marks a worker conversation (set and not '0')
  roleEnvVar: '', // env var holding a role name
  nonWorkerRoles: '', // comma-separated role values that are never workers
  reportPattern: '^REPORT:', // a worker answer matching this (multiline) counts as reported
  workerContextSuffix: '', // text appended where the context prompt has {workerSuffix}, for workers only
}
export type Settings = typeof DEFAULTS

const pick = <K extends keyof Settings>(o: PluginOptions | undefined, k: K): Settings[K] => {
  const v = o?.[k]
  const d = DEFAULTS[k]
  if (typeof d === 'number') return (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : d) as Settings[K]
  if (typeof d === 'boolean') return (typeof v === 'boolean' ? v : d) as Settings[K]
  // an empty string means "not set" for every text option; the defaults that are '' stay ''
  return (typeof v === 'string' && v !== '' ? v : d) as Settings[K]
}

export const resolveSettings = (o?: PluginOptions): Settings =>
  Object.fromEntries((Object.keys(DEFAULTS) as (keyof Settings)[]).map(k => [k, pick(o, k)])) as Settings

const fill = (t: string, vars: Record<string, string | number>) =>
  t.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m))

// An invalid pattern falls back to the default one rather than breaking the mod.
const rx = (s: string, fallback: string, flags = '') => {
  try {
    return new RegExp(s, flags)
  } catch {
    return new RegExp(fallback, flags)
  }
}

export type Config = ReturnType<typeof buildConfig>

export function buildConfig(options?: PluginOptions) {
  const s = resolveSettings(options)
  const min = (n: number) => n * MIN
  const ctx = { notice: s.contextNoticePercent, handoff: s.contextHandoffPercent, stop: s.contextStopPercent }
  const skill = rx(s.handoffSkillPattern, DEFAULTS.handoffSkillPattern)
  const file = rx(s.handoffFilePattern, DEFAULTS.handoffFilePattern)
  const command = rx(s.handoffCommandPattern, DEFAULTS.handoffCommandPattern)
  const excluded = rx(s.handoffCommandExcludePattern, DEFAULTS.handoffCommandExcludePattern)
  const report = rx(s.reportPattern, DEFAULTS.reportPattern, 'm')
  const roles = s.nonWorkerRoles.split(',').map(r => r.trim()).filter(Boolean)
  const idleMs = min(s.idleDelayMinutes)
  const idleMinutes = s.idleDelayMinutes
  return {
    s,
    ctx,
    idleMs,
    cacheTtlMs: min(s.cacheTtlMinutes),
    ctxIdleMs: { handoff: min(s.contextHandoffIdleMinutes), stop: min(s.contextStopIdleMinutes) },
    bgGraceMs: min(s.bgGraceMinutes),
    bgRecheckMs: min(s.bgRecheckMinutes),
    minTokens: s.minTokens,
    quotaLimit: s.quotaLimitPercent,
    // Only `handoff` and `handoff:handoff` count; the plugin's other skills (e.g. handoff:pending-review) do not.
    isHandoffSkill: (name: string) => skill.test(name),
    // A hand-written handoff counts too: a Write/Edit file_path, or a Bash command string.
    isHandoffWrite: (p: string | undefined) => typeof p === 'string' && file.test(p),
    // Read-only queries (the excluded flags) do not count as a handoff.
    isHandoffCommand: (c: string | undefined) => typeof c === 'string' && command.test(c) && !excluded.test(c),
    isReport: (answer: string) => report.test(answer),
    workerEnabled: s.workerEnvVar !== '',
    nonWorkerRoles: roles,
    idlePrompt: fill(s.idlePrompt, { idleMinutes }),
    reminderPrompt: fill(s.reminderPrompt, { idleMinutes }),
    contextPrompt: (percent: number, isWorker = false) =>
      fill(s.contextPrompt, { percent, workerSuffix: isWorker ? s.workerContextSuffix : '' }),
    quotaPrompt: (what: string) => fill(s.quotaPrompt, { what }),
    backgroundPrompt: (n: number) =>
      fill(s.backgroundPrompt, {
        graceMinutes: s.bgGraceMinutes,
        idleMinutes,
        count: n < 0 ? s.backgroundCountUnknown : fill(s.backgroundCountKnown, { n }),
      }),
    // The note line to attach to this message, and the updated "notice already shown" flag; no line -> line undefined.
    // Jumping from below the notice to above the handoff threshold counts the notice as shown.
    contextNote: (percent: number | undefined, toldNotice: boolean) => {
      if (percent === undefined) return { line: undefined, told30: toldNotice }
      const v = { percent, notice: ctx.notice, handoff: ctx.handoff, stop: ctx.stop }
      if (percent >= ctx.stop) return { line: fill(s.stopNote, v), told30: true }
      if (percent >= ctx.handoff) return { line: fill(s.handoffNote, v), told30: true }
      if (percent >= ctx.notice && !toldNotice) return { line: fill(s.noticeNote, v), told30: true }
      return { line: undefined, told30: toldNotice || percent >= ctx.notice }
    },
    // How long after a turn ends before the automatic handoff: short once context is past the stop/handoff threshold.
    idleDelay: (percent: number | undefined) =>
      percent !== undefined && percent >= ctx.stop ? min(s.contextStopIdleMinutes)
        : percent !== undefined && percent >= ctx.handoff ? min(s.contextHandoffIdleMinutes)
          : idleMs,
    quotaName: (kind: string): string | undefined =>
      kind === 'five_hour' ? s.quotaFiveHourName : kind === 'seven_day' ? s.quotaSevenDayName : undefined,
    resetText: (iso: string | undefined): string => {
      if (!iso) return ''
      try {
        const fmt: Intl.DateTimeFormatOptions = { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }
        if (s.timeZone) fmt.timeZone = s.timeZone
        const t = new Intl.DateTimeFormat(s.locale || undefined, fmt).format(new Date(iso))
        return fill(s.quotaReset, { time: t })
      } catch {
        return fill(s.quotaReset, { time: iso })
      }
    },
  }
}

// Background work started with run_in_background that has no task-notification yet.
const PENDING_BG_PY = `import glob,json,os,re,sys
g=glob.glob(os.path.join(sys.argv[2],'projects','*',sys.argv[1]+'.jsonl'))
if not g: sys.exit(2)
s,d={},set()
for l in open(g[0],encoding='utf-8',errors='ignore'):
    if 'run_in_background' in l:
        try: m=json.loads(l).get('message',{})
        except ValueError: continue
        for c in (m.get('content') if isinstance(m.get('content'),list) else []):
            if c.get('type')=='tool_use' and c.get('input',{}).get('run_in_background'): s[c['id']]=1
    d.update(re.findall(r'<tool-use-id>(toolu_\\w+)</tool-use-id>',l))
print(len([i for i in s if i not in d]))`

// Number of pending background tasks; -1 when it cannot be determined (no transcript, python failed):
// -1 is treated as "there is some".
async function pendingBackground($: Engine): Promise<number> {
  try {
    const home = await $.env.get('HOME')
    const cfg = (await $.env.get('CLAUDE_CONFIG_DIR')) || `${home}/.claude`
    const r = await $.process.run(['python3', '-c', PENDING_BG_PY, await $.session.id(), cfg])
    const n = Number(r.stdout.trim())
    return r.exitCode !== 0 || !Number.isFinite(n) ? -1 : n
  } catch {
    return -1
  }
}

export type WatcherState = {
  version: 1
  sessionId: string
  updatedAt: string
  status: 'busy' | 'armed' | 'sent' | 'handed_off' | 'idle'
  fireAt: string | null
  fireKind: 'idle' | 'context' | 'remind' | null
  contextPercent: number | null
  thresholds: { notice: number; handoff: number; stop: number }
  lastSent: { kind: string; at: string } | null
}

let lastState: WatcherState | undefined

async function writeState(
  $: Engine,
  cfg: Config,
  patch: {
    status?: WatcherState['status']
    fireAt?: string | null
    fireKind?: WatcherState['fireKind']
    contextPercent?: number | null
    lastSent?: WatcherState['lastSent']
  },
) {
  if (!cfg.s.stateFile) return
  try {
    const sid = await $.session.id()
    const now = await $.clock.now()
    const updatedAt = new Date(now).toISOString()
    if (!lastState || lastState.sessionId !== sid) {
      lastState = {
        version: 1,
        sessionId: sid,
        updatedAt,
        status: 'idle',
        fireAt: null,
        fireKind: null,
        contextPercent: null,
        thresholds: { notice: cfg.ctx.notice, handoff: cfg.ctx.handoff, stop: cfg.ctx.stop },
        lastSent: null,
      }
    }
    Object.assign(lastState, patch, {
      version: 1,
      sessionId: sid,
      updatedAt,
      thresholds: { notice: cfg.ctx.notice, handoff: cfg.ctx.handoff, stop: cfg.ctx.stop },
    })
    if (lastState.status !== 'armed') {
      lastState.fireAt = null
      lastState.fireKind = null
    }
    const home = await $.env.get('HOME')
    const dir = (await $.env.get('CLAUDE_CONFIG_DIR')) || `${home}/.claude`
    const file = `${dir}/handoff-watcher/state/${sid}.json`
    const tmp = `${file}.tmp`
    const payload = JSON.stringify(lastState)
    await $.process.run([
      '/bin/sh',
      '-c',
      'mkdir -p "$(dirname "$3")" && printf "%s" "$1" > "$2" && mv "$2" "$3"',
      'hw',
      payload,
      tmp,
      file,
    ])
  } catch {
    // writing state must not block
  }
}

// Every decision is appended as one line to $CLAUDE_CONFIG_DIR/daemon/handoff-watcher.jsonl: time, session id,
// event name and numbers only, never conversation content. A write failure never blocks the main flow.
async function logEvent($: Engine, cfg: Config, event: string, extra: Record<string, unknown> = {}) {
  if (!cfg.s.eventLog) return
  try {
    const home = await $.env.get('HOME')
    const dir = (await $.env.get('CLAUDE_CONFIG_DIR')) || `${home}/.claude`
    const line = JSON.stringify({ ts: new Date(await $.clock.now()).toISOString(), sid: await $.session.id(), event, ...extra })
    await $.process.run(['/bin/sh', '-c', 'mkdir -p "$(dirname "$2")" && printf "%s\\n" "$1" >> "$2"', 'hw', line, `${dir}/daemon/handoff-watcher.jsonl`])
  } catch {
    // logging must not block a handoff
  }
}

// A usage-limit window (identified by its reset time) forces a handoff once; remembered in $.store.
// Here we only find new hits; a hit is committed once the prompt is really sent (enough tokens), so a small
// conversation does not use up the window.
type QuotaHit = { text: string; kind: string; key: string; percent: number; resetsAt?: string }
async function newQuotaHits($: Engine, cfg: Config): Promise<{ hits: QuotaHit[]; tokens: number }> {
  const usage = await $.session.usage()
  const hits: QuotaHit[] = []
  for (const rl of usage.rateLimits) {
    const name = cfg.quotaName(rl.kind)
    if (!name || rl.percentUsed < cfg.quotaLimit) continue
    const key = `quota:${rl.kind}:${rl.resetsAt ?? ''}`
    if (await $.store.get(key)) continue
    hits.push({
      text: fill(cfg.s.quotaWhat, { name, percent: rl.percentUsed, reset: cfg.resetText(rl.resetsAt) }),
      kind: rl.kind, key, percent: rl.percentUsed, resetsAt: rl.resetsAt,
    })
  }
  return { hits, tokens: usage.context.tokens ?? 0 }
}

async function commitQuota($: Engine, cfg: Config, hits: QuotaHit[]) {
  for (const h of hits) {
    await $.store.set(h.key, true)
    if (h.kind === 'seven_day') $.ui.toast(`handoff-watcher: 7-day usage limit used ${h.percent}%, consider pausing${cfg.resetText(h.resetsAt)}`)
  }
}

// An environment variable whose name is an option. $.env.get only takes a literal name, so a configurable
// name is read through the shell: unset or empty gives ''.
async function envValue($: Engine, name: string): Promise<string> {
  const r = await $.process.run(['/bin/sh', '-c', 'printenv "$1" || true', 'hw', name])
  return r.stdout.replace(/\n$/, '')
}

// Worker mode (off unless workerEnvVar is set): a worker is a conversation whose environment has workerEnvVar set
// and not '0'. A role in nonWorkerRoles (read from roleEnvVar) is never a worker, whatever workerEnvVar says.
async function isWorker($: Engine, cfg: Config): Promise<boolean> {
  if (!cfg.workerEnabled) return false
  try {
    if (cfg.s.roleEnvVar) {
      const role = await envValue($, cfg.s.roleEnvVar)
      if (role && cfg.nonWorkerRoles.includes(role)) return false
    }
    const v = await envValue($, cfg.s.workerEnvVar)
    return !!v && v !== '0'
  } catch {
    return false
  }
}

export const register: Register = (on, options) => {
  const cfg = buildConfig(options)
  // armed: true once the user speaks; one trigger disarms it until the user speaks again. In worker mode any prompt counts.
  let isArmed = false
  let timer: { cancel: () => void } | undefined
  // while the turn is one the watcher itself sent: no checks, no timer
  let isHandoffTurn = false
  // a handoff (skill, hand-written file, index command) already ran since the last user message
  let hasHandedOff = false
  // the context notice is shown once per session
  let toldNotice = false
  // worker: the last answer of this turn matched the report pattern
  let hasReported = false
  // worker: the report reminder is sent once per task
  let hasReminded = false
  // which prompt the watcher sent (idle, context, quota, bg, remind), checked when that turn ends
  let sentKind: string | undefined

  const disarmTimer = () => {
    timer?.cancel()
    timer = undefined
  }

  on('session.start', async ($, e, next) => {
    isArmed = false
    isHandoffTurn = false
    hasHandedOff = false
    toldNotice = false
    hasReported = false
    hasReminded = false
    lastState = undefined
    disarmTimer()
    if (cfg.s.stateFile) {
      try {
        const home = await $.env.get('HOME')
        const dir = (await $.env.get('CLAUDE_CONFIG_DIR')) || `${home}/.claude`
        await $.process.run([
          '/bin/sh',
          '-c',
          'find "$1" -name "*.json" -mtime +7 -delete 2>/dev/null || true',
          'hw',
          `${dir}/handoff-watcher/state`,
        ])
      } catch {
        // errors ignored
      }
    }
    return next(e)
  })

  // skill.prompt is bypassed for user-level plugins, so watch tool calls instead: the Skill tool,
  // the file_path of Write/Edit, and the command of Bash.
  on('tool.call', async ($, e, next) => {
    const a = e as { tool: string; skill?: string; file_path?: string; command?: string }
    const wasHandedOff = hasHandedOff
    if (
      (a.tool === 'Skill' && cfg.isHandoffSkill(String(a.skill ?? ''))) ||
      ((a.tool === 'Write' || a.tool === 'Edit') && cfg.isHandoffWrite(a.file_path)) ||
      (a.tool === 'Bash' && cfg.isHandoffCommand(a.command))
    ) hasHandedOff = true
    if (!wasHandedOff && hasHandedOff) {
      await writeState($, cfg, { status: 'handed_off' })
    }
    return next(e)
  }).catch(($, e, next) => next(e))

  on('prompt.submit', async ($, e, next) => {
    disarmTimer()
    // the watcher's own handoff message neither arms nor gets a note (return before another await
    // so the prompt submitted with `void` is not delayed)
    if (isHandoffTurn) return next(e)
    const kind = e.origin?.kind
    // a worker's first prompt comes from the command line and later ones from a leader (not the composer): any origin counts
    const worker = await isWorker($, cfg)
    if (kind === 'composer' || kind === 'bridge' || worker) {
      isArmed = true
      hasHandedOff = false
    }
    // a new assignment (not the watcher's own reminder) lets the worker be reminded again
    if (worker && e.text !== cfg.reminderPrompt) hasReminded = false
    // slash commands get no note
    if (e.command) return next(e)
    const note = cfg.contextNote((await $.session.usage()).context.percent, toldNotice)
    toldNotice = note.told30
    return note.line ? next({ ...e, context: [...(e.context ?? []), note.line] }) : next(e)
  }).catch(($, e, next) => next(e))

  on('turn.start', async ($, e, next) => {
    disarmTimer()
    await writeState($, cfg, { status: 'busy' })
    return next(e)
  })

  // Any finished turn warms the cache again, so every turn end restarts the timer.
  on('turn.complete', async ($, e, next) => {
    const result = await next(e)
    if (e.agentId !== undefined) return result
    if (isHandoffTurn) {
      isHandoffTurn = false
      // the watcher sent a handoff but the turn did no handoff work: warn and log, do not resend
      if (!hasHandedOff && sentKind && sentKind !== 'remind') {
        $.ui.toast('handoff-watcher: a handoff was requested, but this turn did not complete it (no handoff skill, handoff file or pending-file update)')
        await logEvent($, cfg, 'handoff_not_done', { kind: sentKind })
      } else if (sentKind) await logEvent($, cfg, 'handoff_done', { kind: sentKind, handed: hasHandedOff })
      sentKind = undefined
      return result
    }
    hasReported = cfg.workerEnabled && cfg.isReport(e.answer ?? '')
    try {
      const { hits, tokens } = await newQuotaHits($, cfg)
      if (hits.length > 0 && tokens >= cfg.minTokens) {
        await commitQuota($, cfg, hits)
        isArmed = false
        disarmTimer()
        isHandoffTurn = true
        sentKind = 'quota'
        const texts = hits.map(h => h.text)
        $.ui.toast(`handoff-watcher: ${texts.join('; ')}, forcing a handoff`)
        const pause = hits.some(h => h.kind === 'seven_day') ? cfg.s.quotaPauseNote : ''
        void $.prompt.submit({ text: cfg.quotaPrompt(texts.join(cfg.s.quotaJoin) + pause) })
        const nowIso = new Date(await $.clock.now()).toISOString()
        await writeState($, cfg, {
          status: 'sent',
          lastSent: { kind: 'quota', at: nowIso },
        })
        return result
      }
    } catch (err) {
      $.ui.log(`handoff-watcher: usage-limit check failed: ${err}`, { to: 'debug' })
    }
    if (!isArmed || hasHandedOff) {
      await logEvent($, cfg, 'skip', { why: !isArmed ? 'not_armed' : 'handed_off' })
      await writeState($, cfg, { status: hasHandedOff ? 'handed_off' : 'idle' })
      return result
    }
    disarmTimer()
    const worker = await isWorker($, cfg)
    // a worker that has reported gets neither the idle nor the context handoff (the context note still applies)
    if (worker && hasReported) {
      await logEvent($, cfg, 'skip', { why: 'worker_reported' })
      await writeState($, cfg, { status: 'idle' })
      return result
    }
    const endedAt = await $.clock.now()
    const delay = cfg.idleDelay((await $.session.usage()).context.percent)
    const byContext = delay !== cfg.idleMs
    // at the normal idle delay a worker only gets the report reminder
    const remindOnly = worker && !byContext
    if (remindOnly && hasReminded) {
      await logEvent($, cfg, 'skip', { why: 'already_reminded' })
      await writeState($, cfg, { status: 'idle' })
      return result
    }
    await logEvent($, cfg, 'armed', { delay_min: Math.round(delay / MIN), worker, by_context: byContext })
    const fireKind = byContext ? 'context' : remindOnly ? 'remind' : 'idle'
    const fireAt = new Date(endedAt + delay).toISOString()
    const ctxPercent = (await $.session.usage()).context.percent ?? null
    await writeState($, cfg, {
      status: 'armed',
      fireAt,
      fireKind,
      contextPercent: ctxPercent,
    })
    const fire = async (): Promise<void> => {
      timer = undefined
      const elapsed = (await $.clock.now()) - endedAt
      if (elapsed >= cfg.cacheTtlMs) {
        await writeState($, cfg, { status: 'idle' })
        return void (await logEvent($, cfg, 'skip', { why: 'late', elapsed_min: Math.round(elapsed / MIN) }))
      }
      const { context } = await $.session.usage()
      // Pending background work: the reminder path stays silent; the handoff path rechecks every bgRecheck
      // minutes and, at bgGrace minutes, sends the background version.
      if (remindOnly) {
        if (hasReminded) return
        if ((await pendingBackground($)) !== 0) {
          await writeState($, cfg, { status: 'idle' })
          return void (await logEvent($, cfg, 'skip', { why: 'bg_remind' }))
        }
        hasReminded = true
        sentKind = undefined
        $.ui.toast(`handoff-watcher: worker idle for about ${cfg.s.idleDelayMinutes} minutes without a report, sending the report reminder`)
        await logEvent($, cfg, 'sent', { kind: 'remind' })
        const nowIso = new Date(await $.clock.now()).toISOString()
        await writeState($, cfg, {
          status: 'sent',
          lastSent: { kind: 'remind', at: nowIso },
        })
        await $.prompt.submit({ text: cfg.reminderPrompt })
        return
      }
      if ((context.tokens ?? 0) < cfg.minTokens) {
        await writeState($, cfg, { status: 'idle' })
        return void (await logEvent($, cfg, 'skip', { why: 'small', tokens: context.tokens ?? 0 }))
      }
      const bg = await pendingBackground($)
      if (bg !== 0) {
        const wait = Math.min(cfg.bgRecheckMs, cfg.bgGraceMs - elapsed)
        if (wait > 0) {
          await logEvent($, cfg, 'wait_bg', { bg, elapsed_min: Math.round(elapsed / MIN) })
          const nowMs = await $.clock.now()
          await writeState($, cfg, {
            status: 'armed',
            fireAt: new Date(nowMs + wait).toISOString(),
            contextPercent: context.percent ?? null,
          })
          timer = $.clock.after(wait, () => void fire().catch(err => $.ui.log(`handoff-watcher: not fired: ${err}`, { to: 'debug' })))
          return
        }
        isArmed = false
        isHandoffTurn = true
        sentKind = 'bg'
        $.ui.toast(`handoff-watcher: idle almost an hour and background work is still pending (${bg < 0 ? 'count unknown' : bg + ' running'}), asking it to check first, then hand off`)
        await logEvent($, cfg, 'sent', { kind: 'bg', bg, percent: context.percent })
        const nowIso = new Date(await $.clock.now()).toISOString()
        await writeState($, cfg, {
          status: 'sent',
          lastSent: { kind: 'bg', at: nowIso },
          contextPercent: context.percent ?? null,
        })
        await $.prompt.submit({ text: cfg.backgroundPrompt(bg) })
        return
      }
      isArmed = false
      isHandoffTurn = true
      sentKind = byContext ? 'context' : 'idle'
      $.ui.toast(byContext ? `handoff-watcher: context is ${context.percent}% used and the conversation is idle, handing off` : 'handoff-watcher: idle almost an hour, handing off')
      await logEvent($, cfg, 'sent', { kind: sentKind, percent: context.percent })
      const nowIso = new Date(await $.clock.now()).toISOString()
      await writeState($, cfg, {
        status: 'sent',
        lastSent: { kind: sentKind, at: nowIso },
        contextPercent: context.percent ?? null,
      })
      await $.prompt.submit({ text: byContext ? cfg.contextPrompt(context.percent ?? 0, worker) : cfg.idlePrompt })
    }
    timer = $.clock.after(delay, () => void fire().catch(err => $.ui.log(`handoff-watcher: not fired: ${err}`, { to: 'debug' })))
    return result
  })
}
