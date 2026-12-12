import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

import { setConfig, toConfig } from '../hooks/config'
import { BLOCK, applyAnswer, blockText, inboxPrompt, nudgePrompt, syncPrompt } from '../hooks/smart'
import { styleText } from '../hooks/style'
import { examplesText, kindOfWho, voiceRowsOf } from '../hooks/voice'

const NOW = Date.parse('2026-11-13T10:00:00Z')

function scoped(kept: Record<string, unknown>, project = 'repo'): Record<string, unknown> {
  return Object.fromEntries(Object.entries(kept).map(([name, value]) => [name === 'vault-notes' ? name : `${name}@${project}`, value]))
}
const ME = 'U0ME'
const SERVER = 'slack'
const SEARCH_TOOL = `mcp__${SERVER}__slack_search_public_and_private`

const PANE = {
  plugin: 'workboard',
  component: 'Pane',
  requestId: 'workboard',
  props: {
    title: 'Workboard',
    isFocused: false,
    bodyColumns: 60,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
} as const

const VOICE_ON = {
  features: ['prs', 'loops', 'slack', 'guard', 'voice'],
  slackUserId: ME,
}

const VOICE_OFF = {
  features: ['prs', 'loops', 'slack', 'guard'],
  slackUserId: ME,
}

const DM_PAGE = [
  '# Search Results for: from:<@U0ME>',
  '',
  '## Messages (3 results)',
  '### Result 1 of 3',
  'Channel: DM (ID: D0ANA)',
  'Participants: Me Person (ID: U0ME), Ana Test (ID: U0ANA)',
  'From: Me Person <me@acme.org> (ID: U0ME) ',
  'Time: 2026-11-12 10:00:00 CET',
  'Message_ts: 1700000300.000200',
  'Permalink: [link](https://acme.slack.com/archives/D0ANA/p1700000300000200)',
  'Text: ',
  '> sure, after lunch',
  'Context before: ',
  '- From: Ana Test <ana@acme.org> (ID: U0ANA) ',
  '  Message_ts: 1700000100.000100',
  '  > can you look at the import &amp; the export?',
  '- [See result above] From: Me Person <me@acme.org> (ID: U0ME) Message_ts: 1700000200.000100',
  '',
  '---',
  '',
  '### Result 2 of 3',
  'Channel: DM (ID: D0ANA)',
  'Participants: Me Person (ID: U0ME), Ana Test (ID: U0ANA)',
  'From: Me Person <me@acme.org> (ID: U0ME) ',
  'Time: 2026-11-12 09:59:00 CET',
  'Message_ts: 1700000200.000100',
  'Permalink: [link](https://acme.slack.com/archives/D0ANA/p1700000200000100)',
  'Text: ',
  '> on it',
  '> two lines',
  'Context before: ',
  '- [See result above] From: Ana Test <ana@acme.org> (ID: U0ANA) Message_ts: 1700000100.000100',
  'Context after: ',
  '- [See result above] From: Me Person <me@acme.org> (ID: U0ME) Message_ts: 1700000300.000200',
  '',
  '---',
  '',
  '### Result 3 of 3',
  'Channel: #team-room (ID: C0ROOM)',
  'From: Me Person <me@acme.org> (ID: U0ME) ',
  'Time: 2026-11-12 09:00:00 CET',
  'Message_ts: 1700000050.000100',
  'Permalink: [link](https://acme.slack.com/archives/C0ROOM/p1700000050000100?thread_ts=1700000000.000100&cid=C0ROOM)',
  'Text: ',
  '> merged it',
  'Context before: ',
  '- From: Ben Test <ben@acme.org> (ID: U0BEN) ',
  '  Message_ts: 1700000000.000100',
  '  > who merges the release?',
  '',
  '---',
  '',
].join('\n')

function pageOf(text: string, cursor = ''): string {
  return JSON.stringify({ results: text, pagination_info: cursor ? `For the next page of results use cursor \`${cursor}\`\n` : 'End of results' })
}

test('my own messages on a search page become style rows with the message before them', async () => {
  const rows = voiceRowsOf(pageOf(DM_PAGE), ME)
  expect(rows).toHaveLength(3)
  expect(rows[0]).toEqual({
    ts: '1700000300.000200',
    channel_id: 'D0ANA',
    channel_name: '',
    kind: 'dm',
    person: 'Ana Test',
    thread_ts: '',
    text: 'sure, after lunch',
    context_text: 'can you look at the import & the export?',
    context_author: 'Ana Test',
  })
  expect(rows[1]?.text).toBe('on it\ntwo lines')
  expect(rows[1]?.context_text).toBe('can you look at the import & the export?')
  expect(rows[2]).toMatchObject({ kind: 'channel', person: '#team-room', channel_name: '#team-room', thread_ts: '1700000000.000100', context_text: 'who merges the release?' })
  expect(voiceRowsOf(pageOf(DM_PAGE), 'U0ANA')).toHaveLength(0)
  expect(voiceRowsOf(pageOf(DM_PAGE), '')).toHaveLength(0)
  const group = DM_PAGE.replace('Channel: DM (ID: D0ANA)\nParticipants: Me Person (ID: U0ME), Ana Test (ID: U0ANA)', 'Channel: Group DM (ID: C0GRP)')
  expect(voiceRowsOf(pageOf(group), ME)[0]).toMatchObject({ kind: 'mpim', person: 'Ana Test', channel_id: 'C0GRP' })
  expect(kindOfWho('#team-room')).toBe('channel')
  expect(kindOfWho('Ana and Ben')).toBe('mpim')
  expect(kindOfWho('Ana')).toBe('dm')
})

test('prompts are unchanged with Voice off, and ask for the style tool with it on', async () => {
  const loop = { id: 'w1', kind: 'waiting' as const, title: 't', who: 'Ana', text: 'x', link: '', note: '', createdAt: 1, closedAt: 0 }
  setConfig(toConfig(VOICE_OFF))
  expect(blockText()).toBe(BLOCK)
  const offSync = syncPrompt([loop], 0)
  const offInbox = inboxPrompt('note', [loop])
  expect(offSync).not.toMatch(/style_examples/)
  expect(offInbox).not.toMatch(/style_examples/)
  setConfig(toConfig(VOICE_ON))
  expect(blockText()).toMatch(/^Do not call any Workboard tool except mcp__workboard__style_examples\./)
  expect(blockText()).toMatch(/add "sent": the text I actually sent/)
  expect(syncPrompt([loop], 0)).toMatch(/call mcp__workboard__style_examples with who/)
  expect(inboxPrompt('note', [loop])).toMatch(/call mcp__workboard__style_examples/)
  const nudge = nudgePrompt(loop, 'My own messages to Ana.\n- "ok"')
  expect(nudge).toMatch(/How I write to Ana, from my own Slack messages \(already looked up for you\):\nMy own messages to Ana/)
  expect(nudge).toMatch(/Do not call any Workboard tool\. End/)
  expect(styleText()).not.toMatch(/Measured from my own Slack messages/)
  setConfig(toConfig({}))
})

test('a close that says what I really sent gives a correction, and saved drafts are listed for the check', async () => {
  const draft = { id: 'd1', kind: 'draft' as const, title: 't', who: 'Ana', text: 'Hi Ana! The fix is live.', link: '', note: '', createdAt: 1, closedAt: 0 }
  const answer = `ok\n\n\`\`\`workboard\n${JSON.stringify({
    loops: [
      { action: 'close', id: 'd1', sent: 'ana its live now' },
      { action: 'add', kind: 'draft', who: 'Ben', title: 'q', text: 'ben is it ok' },
      { action: 'add', kind: 'waiting', who: 'Ben', title: 'w', text: 'owed' },
    ],
  })}\n\`\`\``
  const applied = applyAnswer(answer, [draft], 5)
  expect(applied.corrections).toEqual([{ id: 'd1', who: 'Ana', draft: 'Hi Ana! The fix is live.', sent: 'ana its live now' }])
  expect(applied.drafts).toEqual(['draft-ben-q'])
  const same = applyAnswer(answer.replace('ana its live now', 'Hi Ana! The fix is live.'), [draft], 5)
  expect(same.corrections).toEqual([])
})

test('the examples read as my messages, with what they answered and my corrections', async () => {
  const text = examplesText({
    who: 'Ana',
    person: 'Ana Test',
    kind: 'dm',
    lang: 'en',
    scope: 'person',
    ranked: true,
    examples: [{ text: 'sure, after lunch', context: 'can you look at it?' }],
    recent: [{ text: 'on it', context: '' }],
    corrections: [{ draft: 'Hi Ana!', sent: 'ana ok' }],
    rules: '- Ana Test: 3 messages',
  })
  expect(text).toMatch(/^My own messages to Ana Test \(dm, en\)\. Write the new message the way these are written/)
  expect(text).toMatch(/Closest to what you want to say:\n- they wrote "can you look at it\?" → I wrote "sure, after lunch"/)
  expect(text).toMatch(/Most recent:\n- "on it"/)
  expect(text).toMatch(/drafted "Hi Ana!" → sent "ana ok"/)
  expect(examplesText({ who: 'Zed', examples: [], recent: [] })).toMatch(/No messages of mine to Zed are stored yet/)
  expect(examplesText({ who: 'Zed', person: '', kind: 'dm', scope: 'everyone', examples: [{ text: 'ok' }], recent: [] })).toMatch(/^I have written little or nothing to Zed, so these are my own messages of the same kind \(dm\) to other people\./)
})

type VoiceCall = { command: string; argv: readonly string[]; stdin: string }

function engine(
  on: On,
  settings: Record<string, unknown>,
  kept: Record<string, unknown> = {},
  backfill = () => pageOf(DM_PAGE),
  servers: string[] = [SERVER],
) {
  mock.env(on, { HOME: '/home/me' })
  on('fs.read', (_, e, next) =>
    /\/workboard\/defaults\.json$/.test(e.path)
      ? { value: '' }
      : /\/\.claude\/workboard\.json$|\/workboard\/[^/]+\.json$/.test(e.path) ? { value: JSON.stringify(settings) } : next(e),
  )
  const store: Record<string, unknown> = { ...kept }
  on('store.get', (_, e) => ({ value: store[e.key] }))
  on('store.keys', () => ({ value: Object.keys(store) }))
  on('store.set', (_, e) => {
    store[e.key] = e.value

    return { value: undefined }
  })
  const tools: string[] = []
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('tool.register', (_, e) => {
    tools.push(e.name)

    return { value: { tool: `mcp__workboard__${e.name}` } }
  })
  const toasts: string[] = []
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.toast', (_, e) => {
    toasts.push(e.text)

    return { value: undefined }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.root', () => ({ value: '/repo' }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  const voice: VoiceCall[] = []
  const meta: Record<string, string> = {}
  const result = (stdout: string) => ({ value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } })
  on('process.run', (_, e) => {
    const at = e.argv.findIndex(one => one.endsWith('/scripts/voice.py'))
    if (at < 0) return result('')
    const command = e.argv[at + 1] ?? ''
    const stdin = e.init?.stdin ?? ''
    voice.push({ command, argv: e.argv, stdin })
    for (const arg of e.argv.slice(at + 2)) {
      const found = /^--(?:meta|set)=([^=]+)=(.*)$/.exec(arg)
      if (found?.[1]) meta[found[1]] = found[2] ?? ''
    }
    if (command === 'lint') {
      return result(JSON.stringify({ findings: /[čćšžđ]/.test(stdin) ? [{ rule: 'diacritics', text: 'it has č, ć, š, ž or đ, and I never type them' }] : [] }))
    }
    if (command === 'stats') {
      return result(
        JSON.stringify({
          messages: 12,
          embedded: 12,
          peopleCount: 1,
          people: [{ person: 'Ana Test', kind: 'dm', count: 12, line: '- Ana Test: 12 messages, mostly dm' }],
          lastIngest: NOW / 1000,
          newestTs: 1700000300,
          isModel: true,
          meta,
          denials: [],
          corrections: [],
        }),
      )
    }
    if (command === 'query') {
      return result(JSON.stringify({ who: 'Ana', person: 'Ana Test', kind: 'dm', lang: 'en', scope: 'person', ranked: true, examples: [{ id: 'D0ANA:1.1', text: 'sure, after lunch', context: 'can you look?', score: 0.91 }], recent: [], corrections: [], rules: '' }))
    }
    if (command === 'ingest') return result(JSON.stringify({ added: stdin.split('\n').filter(Boolean).length, skipped: 0, embedded: 0 }))
    if (command === 'embed') return result(JSON.stringify({ embedded: 0, pending: 0 }))
    if (command === 'meta') return result(JSON.stringify(meta))

    return result(JSON.stringify({ saved: 1, deleted: 1 }))
  })
  const spawned: { prompt: string; description: string }[] = []
  on('agent.list', () => ({
    value: spawned.map((one, at) => ({
      id: `a${at + 1}`,
      description: one.description,
      type: 'general-purpose',
      status: 'running' as const,
      spawnedBy: 'workboard',
      kind: 'local_agent' as const,
      taskStatus: 'running' as const,
      label: '',
      startTime: 0,
      cwd: '/',
      tokenCount: 0,
      tokenSamples: [],
      hasRow: false,
    })),
  }))
  on('agent.spawn', (_, e) => {
    spawned.push({ prompt: e.prompt, description: e.description })

    return { model: 'm', agentId: `a${spawned.length}` }
  })
  on('agent.register', (_, e) => ({ value: { agent: `workboard:${e.name}` } }))
  const calls: { tool: string; args: Record<string, unknown> }[] = []
  on('tool.list', () => ({
    value: servers.map(server => ({ name: `mcp__${server}__slack_search_public_and_private`, description: 'search', mcp: true })) as never,
  }))
  on('mcp.call', (_, e) => {
    calls.push({ tool: e.tool, args: e.args })
    const text =
      e.tool === 'slack_search_public_and_private'
        ? String(e.args.query).startsWith('from:') && e.args.max_context_length === 300
          ? backfill()
          : pageOf('# Search Results\n\n## Messages (0 results)\n')
        : e.tool === 'slack_search_users'
          ? '1. Ana Test - U0ANA - ana@acme.org\n'
          : '{"channel_link":"https://app.slack.com/client/T1/D1"}'

    return { value: { content: [{ type: 'text' as const, text }], isError: false } }
  })

  return { store, tools, toasts, voice, meta, spawned, calls }
}

test('with Voice off there is no tab, no tool and no check', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  const { tools, voice } = engine(on, VOICE_OFF)

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(200)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ key: 'tab-voice' })).toBeUndefined()
  expect(tools).not.toContain('style_examples')
  const added = await $.tool.call({ tool: 'mcp__workboard__loops', action: 'add', kind: 'draft', who: 'Ana', title: 't', text: 'može' } as never)
  expect(String((added as { result?: unknown }).result)).toMatch(/Saved draft/)
  expect(voice).toHaveLength(0)
  await ui.unmount()
})

test('a draft with diacritics is sent back to be rewritten, at most twice, and confirmed text always passes', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  const { tools, voice, store, calls } = engine(on, VOICE_ON)
  on('tool.call', () => ({ result: 'drafted' }))
  const loops = (input: Record<string, unknown>) => $.tool.call({ tool: 'mcp__workboard__loops', ...input } as never) as Promise<{ result?: unknown; deny?: string }>

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(200)
  expect(tools).toContain('style_examples')

  const first = await loops({ action: 'add', kind: 'draft', who: 'Ana', title: 'Fix', text: 'može sutra' })
  expect(first.deny).toMatch(/^This draft for Ana does not read like me: it has č, ć, š, ž or đ/)
  expect(first.deny).toMatch(/Call mcp__workboard__style_examples with who "Ana"/)
  const lint = voice.find(one => one.command === 'lint')
  expect(lint?.argv).toEqual(expect.arrayContaining(['--person=Ana', '--kind=dm', '--record']))
  expect(lint?.stdin).toBe('može sutra')
  expect(store['loops@repo'] ?? []).toEqual([])

  const fixed = await loops({ action: 'add', kind: 'draft', who: 'Ana', title: 'Fix', text: 'moze sutra' })
  expect(String(fixed.result)).toMatch(/Saved draft "Fix"/)

  await loops({ action: 'add', kind: 'draft', who: 'Ben', title: 'Q', text: 'šta' })
  await loops({ action: 'add', kind: 'draft', who: 'Ben', title: 'Q', text: 'šta' })
  const third = await loops({ action: 'add', kind: 'draft', who: 'Ben', title: 'Q', text: 'šta' })
  expect(String(third.result)).toMatch(/Saved draft/)
  const ben = (store['loops@repo'] as { id: string; flags?: string[] }[]).find(one => one.id === 'draft-ben-q')
  expect(ben?.flags).toEqual(['diacritics'])

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'tab-loops' })
  expect(await ui.find({ type: 'Text', text: /not my style: diacritics/ })).toBeDefined()

  const sent = await $.tool.call({ tool: `mcp__${SERVER}__slack_send_message_draft`, channel_id: 'U0BEN', message: 'šta' } as never) as { deny?: string; result?: unknown }
  expect(sent.deny).toBeUndefined()
  const other = await $.tool.call({ tool: `mcp__${SERVER}__slack_send_message_draft`, channel_id: 'U0BEN', message: 'nešto drugo' } as never) as { deny?: string }
  expect(other.deny).toMatch(/does not read like me/)

  await ui.press({ key: 'loop-draft-ben-q' })
  await ui.press({ key: 'loop-send-draft-ben-q' })
  await ui.press({ key: 'loop-draft-yes-draft-ben-q' })
  await clock.advance(10)
  expect(calls.find(one => one.tool === 'slack_send_message_draft')?.args).toMatchObject({ message: 'šta' })
  await ui.unmount()
})

test('the Voice tab backfills my own messages by time, tries an intent, and keeps the check toggles', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  const { voice, store, calls, meta } = engine(on, VOICE_ON)

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(200)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await ui.find({ key: 'tab-voice' }))?.text).toBe('Voice · 12')
  await ui.press({ key: 'tab-voice' })
  expect(await ui.find({ type: 'Text', text: /● model ready/ })).toBeDefined()
  expect(await ui.find({ key: 'voice-fetch' })).toBeUndefined()

  await ui.press({ key: 'voice-backfill' })
  await clock.advance(10)
  const search = calls.find(one => one.tool === 'slack_search_public_and_private' && one.args.max_context_length === 300)
  expect(search?.args).toMatchObject({ query: `from:<@${ME}>`, include_context: true, response_format: 'detailed', sort: 'timestamp', limit: 20, after: String(Math.floor((NOW - 6 * 30 * 86_400_000) / 1000)) })
  const ingest = voice.find(one => one.command === 'ingest')
  expect(ingest?.argv).toEqual(expect.arrayContaining(['--source', 'backfill', '--no-embed', '--meta=backfill_before=1700000051']))
  const first = JSON.parse(ingest?.stdin.split('\n')[0] ?? '{}') as Record<string, unknown>
  expect(first).toMatchObject({ person: 'Ana Test', text: 'sure, after lunch', context_author: 'Ana Test' })
  expect(meta.backfill_before).toBe('1700000051')
  expect(meta.backfill_done).toBe(String(Math.floor(NOW / 1000)))
  expect(await ui.find({ type: 'Text', text: /✓ Backfill: 3 new messages from 1 page\./ })).toBeDefined()
  expect(calls.some(one => /^slack_(send_message|schedule_message)$/.test(one.tool))).toBe(false)

  await ui.input({ key: 'voice-try', text: 'tell her it is fixed' })
  await clock.advance(10)
  const query = voice.find(one => one.command === 'query')
  expect(query?.argv).toEqual(expect.arrayContaining(['--person=Ana Test', '--intent=tell her it is fixed']))
  expect(await ui.find({ type: 'Text', text: 'sure, after lunch' })).toBeDefined()

  await ui.press({ key: 'voice-del-msg-0' })
  await ui.press({ key: 'voice-del-yes' })
  expect(voice.find(one => one.command === 'delete')?.argv).toEqual(expect.arrayContaining(['--id=D0ANA:1.1']))

  await ui.press({ key: 'voice-rule-diacritics' })
  expect((store['voice@repo'] as { off: string[] }).off).toEqual([])
  await ui.press({ key: 'voice-rule-diacritics' })
  expect((store['voice@repo'] as { off: string[] }).off).toEqual(['diacritics'])
  await ui.press({ key: 'voice-lint' })
  expect((store['voice@repo'] as { isLint: boolean }).isLint).toBe(false)
  expect((store['voice@repo'] as { learned: string[] }).learned).toEqual(['- Ana Test: 12 messages, mostly dm'])

  const asked = await $.tool.call({ tool: 'mcp__workboard__style_examples', who: 'Ana', intent: 'fixed' } as never) as { result?: unknown }
  expect(String(asked.result)).toMatch(/Closest to what you want to say:\n- they wrote "can you look\?" → I wrote "sure, after lunch"/)
  await ui.unmount()
})

test('a backfill page that is not a results page stops the job and keeps the resume point', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  const { meta } = engine(on, VOICE_ON, {}, () => 'ratelimited, try later')

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(200)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'tab-voice' })
  await ui.press({ key: 'voice-backfill' })
  await clock.advance(25_000)
  await clock.advance(25_000)
  expect(await ui.find({ type: 'Text', text: /✗ Backfill: Stopped after 0 pages: ratelimited, try later\. Press Resume backfill/ })).toBeDefined()
  expect(meta.backfill_done).toBeUndefined()
  await ui.unmount()
})

test('a backfill with several Slack servers and none named stops with the problem and reads nothing', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  const { calls } = engine(on, VOICE_ON, {}, () => pageOf(DM_PAGE), ['acme', 'kite'])

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(200)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'tab-voice' })
  await ui.press({ key: 'voice-backfill' })
  await clock.advance(10)
  expect(await ui.find({ type: 'Text', text: /✗ Backfill: Several Slack connectors are loaded \(acme, kite\)/ })).toBeDefined()
  expect(calls.some(one => one.tool === 'slack_search_public_and_private')).toBe(false)
  await ui.unmount()
})

test('the Voice tab draws on every surface', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  engine(on, VOICE_ON)

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(200)
  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    await ui.press({ key: 'tab-voice' })
    expect(await ui.find({ key: 'voice-backfill' })).toBeDefined()
    expect(await ui.find({ key: 'voice-rule-diacritics' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /12 messages/ })).toBeDefined()
    await ui.press({ key: 'tab-now' })
    await ui.unmount()
  }
})

test('a background close that says what I sent, and an edit in the pane, are kept as corrections', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  const draft = { id: 'd1', kind: 'draft', title: 'Fix', who: 'Ana', text: 'Hi Ana! The fix is live.', link: '', note: '', createdAt: NOW - 1000, closedAt: 0 }
  const other = { ...draft, id: 'd2', title: 'Other', text: 'Hello Ana, could you check?' }
  const { voice } = engine(on, VOICE_ON, scoped({ loops: [draft, other] }))
  const done = { durationMs: 10, isAborted: false, turnId: 't1', reason: 'answer' } as const

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(200)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'tab-loops' })
  await ui.press({ key: 'loops-replies' })
  await clock.advance(10)
  await $.turn.complete({
    ...done,
    agentId: 'a1',
    answer: `d1 closed\n\n\`\`\`workboard\n${JSON.stringify({ loops: [{ action: 'close', id: 'd1', note: 'you told Ana', sent: 'ana its live now' }] })}\n\`\`\``,
  })
  await clock.advance(10)
  const correction = voice.find(one => one.command === 'correction')
  expect(correction?.argv).toEqual(expect.arrayContaining(['--person=Ana', '--kind=dm', '--loop-id=d1']))
  expect(JSON.parse(correction?.stdin ?? '{}')).toEqual({ draft: 'Hi Ana! The fix is live.', sent: 'ana its live now' })

  await ui.press({ key: 'loop-d2' })
  await ui.press({ key: 'loop-edit-d2' })
  await ui.input({ key: 'loop-edit-input-d2', text: 'ana can u look' })
  await clock.advance(10)
  const edited = voice.filter(one => one.command === 'correction')[1]
  expect(edited?.argv).toEqual(expect.arrayContaining(['--loop-id=d2']))
  expect(JSON.parse(edited?.stdin ?? '{}')).toEqual({ draft: 'Hello Ana, could you check?', sent: 'ana can u look' })
  await ui.unmount()
})
