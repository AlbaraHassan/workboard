import { expect, mock, test, type Mounted } from 'claude-code/testing'
import type { On } from 'claude-code'

import { claudeDir, defaultsPath, expandHome, setHome } from '../hooks/config'
import { ghProblem } from '../hooks/map'

const NOW = Date.parse('2026-11-13T10:00:00Z')

function scoped(kept: Record<string, unknown>, project = 'repo'): Record<string, unknown> {
  return Object.fromEntries(Object.entries(kept).map(([name, value]) => [name === 'vault-notes' ? name : `${name}@${project}`, value]))
}

const AGENT_FIELDS = {
  kind: 'local_agent' as const,
  taskStatus: 'running' as const,
  label: '',
  startTime: 0,
  cwd: '/',
  tokenCount: 0,
  tokenSamples: [],
  hasRow: false,
}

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

function pr(over: Record<string, unknown>) {
  return {
    number: 1,
    title: 'A change',
    url: 'https://github.com/acme/app/pull/1',
    isDraft: false,
    updatedAt: '2026-11-12T10:00:00Z',
    baseRefName: 'main',
    headRefName: 'feat/a',
    mergeable: 'MERGEABLE',
    reviewDecision: null,
    author: { login: 'me' },
    repository: { nameWithOwner: 'acme/app' },
    commits: {
      nodes: [{ commit: { committedDate: '2026-11-10T10:00:00Z', statusCheckRollup: null } }],
    },
    latestReviews: { nodes: [] },
    reviewRequests: { nodes: [] },
    reviewThreads: { nodes: [] },
    ...over,
  }
}

const FIXTURE = JSON.stringify({
  data: {
    viewer: { login: 'me' },
    authored: {
      nodes: [
        pr({
          latestReviews: {
            nodes: [
              { author: { login: 'rev' }, state: 'COMMENTED', submittedAt: '2026-11-11T10:00:00Z' },
            ],
          },
        }),
        pr({
          number: 2,
          url: 'https://github.com/acme/app/pull/2',
          headRefName: 'feat/b',
          baseRefName: 'feat/a',
          reviewDecision: 'APPROVED',
        }),
        pr({
          number: 3,
          url: 'https://github.com/acme/old/pull/3',
          repository: { nameWithOwner: 'acme/old' },
          updatedAt: '2025-01-01T10:00:00Z',
        }),
      ],
    },
    reviewed: {
      nodes: [
        pr({
          number: 4,
          url: 'https://github.com/acme/app/pull/4',
          author: { login: 'them' },
          headRefName: 'feat/c',
          latestReviews: {
            nodes: [
              { author: { login: 'me' }, state: 'COMMENTED', submittedAt: '2026-11-11T10:00:00Z' },
            ],
          },
        }),
      ],
    },
    requested: { nodes: [] },
  },
})

test('the pane maps each pull request to who it waits on, on every surface', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  const runs: (readonly string[])[] = []
  on('command.register', () => ({ value: { command: 'workboard' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('process.run', (_, e) => {
    if (e.argv[0] === 'gh') runs.push(e.argv)

    return {
      value: {
        exitCode: 0,
        stdout: e.argv.includes('repo') ? 'acme/app\n' : FIXTURE,
        stderr: '',
        isStdoutTruncated: false,
        isStderrTruncated: false,
      },
    }
  })

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(200)

  expect(runs.length).toBe(2)
  expect(runs[0]?.[0]).toBe('gh')
  expect(runs[1]?.filter(one => one.includes('repo:acme/app')).length).toBe(3)

  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    await ui.press({ key: 'tab-prs' })

    expect(await ui.find({ type: 'Text', text: /Answer rev/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /Approved, merge it/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /Waiting on them/ })).toBeDefined()
    expect(await ui.find({ key: 'stale' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /2 your move/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /↳ stacked on feat\/a/ })).toBeDefined()
    // A closed row shows no actions; opening one shows that pull request's.
    expect(await ui.find({ key: 'act-1-fix-comments' })).toBeUndefined()
    await ui.press({ key: 'open-1' })
    expect(await ui.find({ key: 'act-1-fix-comments' })).toBeDefined()
    await ui.press({ key: 'open-2' })
    expect(await ui.find({ key: 'act-2-premerge' })).toBeDefined()
    expect(await ui.find({ key: 'act-1-fix-comments' })).toBeUndefined()
    await ui.press({ key: 'open-4' })
    expect(await ui.find({ key: 'act-4-summarize' })).toBeDefined()
    await ui.press({ key: 'open-4' })
    expect(await ui.find({ key: 'card-4' })).toBeUndefined()
    await ui.unmount()
  }
})

test('pressing an action starts a background agent, then offers the follow-ups', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  const sent: { text: string; asUser: unknown }[] = []
  const spawned: string[] = []
  on('agent.list', () => ({ value: [] }))
  on('agent.spawn', (_, e) => {
    spawned.push(e.prompt)

    return { model: 'm', agentId: `a${spawned.length}` }
  })
  on('command.register', () => ({ value: { command: 'workboard' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.toast', () => ({ value: undefined }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('process.run', (_, e) => ({
    value: {
      exitCode: 0,
      stdout: e.argv.includes('repo') ? 'acme/app\n' : FIXTURE,
      stderr: '',
      isStdoutTruncated: false,
      isStderrTruncated: false,
    },
  }))
  on('prompt.submit', (_, e) => {
    sent.push({ text: e.text, asUser: 'asUser' in e.origin ? e.origin.asUser : undefined })

    return { text: e.text }
  })

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(200)

  for (const surface of ['terminal', 'desktop'] as const) {
    spawned.length = 0
    const ui = await $.ui.mount({ ...PANE, surface })
    await ui.press({ key: 'tab-prs' })

    await ui.press({ key: 'open-1' })
    expect(await ui.find({ key: 'act-1-push' })).toBeUndefined()
    await ui.press({ key: 'act-1-fix-comments' })
    expect(spawned.length).toBe(1)
    expect(spawned[0]).toMatch(/PR #1 "A change" https:\/\/github.com\/acme\/app\/pull\/1/)
    expect(spawned[0]).toMatch(/Do not commit, do not push/)
    expect(spawned[0]).toMatch(/may be using this same checkout/)
    expect(await ui.find({ type: 'Text', text: /Local work asked/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /Fix comments · running in the background/ })).toBeDefined()

    await ui.press({ key: 'act-1-push' })
    expect(spawned[1]).toMatch(/Commit them on the PR's branch and push/)
    expect(await ui.find({ key: 'act-1-push' })).toBeUndefined()

    await ui.press({ key: 'clear-1' })
    expect(await ui.find({ key: 'act-1-fix-comments' })).toBeDefined()

    await ui.press({ key: 'open-4' })
    await ui.input({ key: 'ask-4', text: 'is this safe?' })
    expect(spawned[2]).toMatch(/PR #4 .* is this safe\?/)
    await ui.press({ key: 'job-clear-4' })
    await ui.press({ key: 'open-4' })

    await ui.press({ key: 'only-mine' })
    expect(await ui.find({ key: 'row-1' })).toBeDefined()
    expect(await ui.find({ key: 'row-4' })).toBeUndefined()
    await ui.press({ key: 'only-mine' })
    expect(await ui.find({ key: 'row-4' })).toBeDefined()
    expect(sent.length).toBe(0)
    await ui.unmount()
  }
})

test('a failed refresh keeps the map and says why', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  let isFailing = false
  on('command.register', () => ({ value: { command: 'workboard' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('process.run', (_, e) => ({
    value: {
      exitCode: isFailing ? 1 : 0,
      stdout: isFailing ? '' : e.argv.includes('repo') ? 'acme/app\n' : FIXTURE,
      stderr: isFailing ? 'gh: not logged in' : '',
      isStdoutTruncated: false,
      isStderrTruncated: false,
    },
  }))

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(200)
  isFailing = true
  await clock.advance(5 * 60_000)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'tab-prs' })

  expect((await ui.find({ type: 'Text', text: /not signed in/ }))?.text).toMatch(/gh auth login/)
  expect(await ui.find({ key: 'row-1' })).toBeDefined()
  await ui.unmount()
})

test('a linked repository is searched and its actions name where to work', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  const runs: (readonly string[])[] = []
  const sent: string[] = []
  const spawned: { prompt: string; cwd?: string }[] = []
  on('agent.list', () => ({ value: [] }))
  on('agent.spawn', (_, e) => {
    spawned.push({ prompt: e.prompt, cwd: e.cwd })

    return { model: 'm', agentId: 'a1' }
  })
  const linked = JSON.stringify({
    data: {
      viewer: { login: 'me' },
      authored: {
        nodes: [
          pr({
            number: 9,
            url: 'https://github.com/acme/orbit-worker/pull/9',
            repository: { nameWithOwner: 'acme/orbit-worker' },
            mergeable: 'CONFLICTING',
          }),
        ],
      },
      reviewed: { nodes: [] },
      requested: { nodes: [] },
    },
  })
  on('command.register', () => ({ value: { command: 'workboard' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.toast', () => ({ value: undefined }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.root', () => ({ value: '/work/orbit-web' }))
  on('fs.read', () => ({ value: JSON.stringify(TEST_CONFIG) }))
  on('process.run', (_, e) => {
    if (e.argv[0] === 'gh') runs.push(e.argv)

    return {
      value: {
        exitCode: 0,
        stdout: e.argv.includes('repo') ? 'acme/orbit-web\n' : linked,
        stderr: '',
        isStdoutTruncated: false,
        isStderrTruncated: false,
      },
    }
  })
  on('prompt.submit', (_, e) => {
    sent.push(e.text)

    return { text: e.text }
  })

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(200)

  expect(
    runs[1]?.filter(
      one =>
        one.includes('repo:acme/orbit-web') && one.includes('repo:acme/orbit-worker'),
    ).length,
  ).toBe(3)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'tab-prs' })

  await ui.press({ key: 'open-orbit-worker-9' })
  await ui.press({ key: 'act-orbit-worker-9-resolve' })
  expect(spawned[0]?.prompt).toMatch(/another repository, acme\/orbit-worker/)
  expect(spawned[0]?.cwd).toMatch(/\/orbit-worker$/)
  expect(sent.length).toBe(0)
  await ui.press({ key: 'clear-orbit-worker-9' })
  await ui.unmount()
})

test('a home repository named in the settings is read from a folder that is not a repository', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  const runs: (readonly string[])[] = []
  const gits: (readonly string[])[] = []
  const spawned: { prompt: string; cwd?: string }[] = []
  on('agent.list', () => ({ value: [] }))
  on('agent.spawn', (_, e) => {
    spawned.push({ prompt: e.prompt, cwd: e.cwd })

    return { model: 'm', agentId: 'a1' }
  })
  const body = JSON.stringify({
    data: {
      viewer: { login: 'me' },
      authored: {
        nodes: [
          pr({ number: 5, url: 'https://github.com/acme/back/pull/5', repository: { nameWithOwner: 'acme/back' }, mergeable: 'CONFLICTING' }),
          pr({ number: 7, url: 'https://github.com/acme/web/pull/7', repository: { nameWithOwner: 'acme/web' }, mergeable: 'CONFLICTING' }),
        ],
      },
      reviewed: { nodes: [] },
      requested: { nodes: [] },
    },
  })
  const settings = { ...TEST_CONFIG, homeRepo: 'acme/back', linked: { back: ['web'] }, checkouts: { back: '/work/lumen/back', web: '/work/lumen/web' } }
  on('command.register', () => ({ value: { command: 'workboard' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.toast', () => ({ value: undefined }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.root', () => ({ value: '/work/lumen' }))
  on('fs.read', () => ({ value: JSON.stringify(settings) }))
  on('process.run', (_, e) => {
    if (e.argv[0] === 'gh') runs.push(e.argv)
    if (e.argv[0] === 'git') gits.push(e.argv)

    return {
      value: {
        exitCode: 0,
        stdout: e.argv[0] === 'git' ? '' : e.argv.includes('repo') ? 'acme/back\n' : body,
        stderr: '',
        isStdoutTruncated: false,
        isStderrTruncated: false,
      },
    }
  })

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(200)

  expect(runs[0]?.slice(0, 4)).toEqual(['gh', 'repo', 'view', 'acme/back'])
  expect(runs[1]?.filter(one => one.includes('repo:acme/back') && one.includes('repo:acme/web')).length).toBe(3)
  const statusPaths = gits.filter(one => one.includes('status')).map(one => one[2])
  expect(statusPaths).toContain('/work/lumen/back')
  expect(statusPaths).toContain('/work/lumen/web')
  expect(statusPaths).not.toContain('/work/lumen')

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'tab-prs' })
  await ui.press({ key: 'open-5' })
  await ui.press({ key: 'act-5-resolve' })
  expect(spawned[0]?.cwd).toBe('/work/lumen/back')
  expect(spawned[0]?.prompt).toMatch(/checked out at \/work\/lumen\/back/)
  await ui.press({ key: 'open-web-7' })
  await ui.press({ key: 'act-web-7-resolve' })
  expect(spawned[1]?.cwd).toBe('/work/lumen/web')
  expect(spawned[1]?.prompt).toMatch(/another repository, acme\/web/)
  await ui.unmount()
})

test('a typed prompt that names a pull request moves the focus to it', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  on('command.register', () => ({ value: { command: 'workboard' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('process.run', (_, e) => ({
    value: {
      exitCode: 0,
      stdout: e.argv.includes('repo') ? 'acme/app\n' : FIXTURE,
      stderr: '',
      isStdoutTruncated: false,
      isStderrTruncated: false,
    },
  }))
  on('prompt.submit', (_, e) => ({ text: e.text }))

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(200)
  await $.prompt.submit({
    text: 'did you fix the comments on #4?',
    wait: false,
    origin: { kind: 'composer' },
  })

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'tab-prs' })

  expect((await ui.find({ key: 'focus-open' }))?.text).toMatch(/^#4 /)
  expect((await ui.find({ key: 'card-4' }))?.props.borderStyle).toBe('bold')
  await ui.press({ key: 'focus-clear' })
  expect(await ui.find({ key: 'focus-open' })).toBeUndefined()
  await ui.unmount()
})

test('the map refreshes after the main turn ends, not after a subagent', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  let queries = 0
  on('command.register', () => ({ value: { command: 'workboard' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  on('process.run', (_, e) => {
    if (e.argv[0] === 'gh' && !e.argv.includes('repo')) queries += 1

    return {
      value: {
        exitCode: 0,
        stdout: e.argv.includes('repo') ? 'acme/app\n' : FIXTURE,
        stderr: '',
        isStdoutTruncated: false,
        isStderrTruncated: false,
      },
    }
  })
  const turn = {
    answer: 'done',
    durationMs: 10,
    isAborted: false,
    turnId: 't1',
    reason: 'answer',
  } as const

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(200)
  expect(queries).toBe(1)

  await $.turn.complete({ ...turn, agentId: 'a1' })
  await clock.advance(25_000)
  expect(queries).toBe(1)

  await clock.advance(70_000)
  await $.turn.complete(turn)
  await clock.advance(2_500)
  expect(queries).toBe(1)
  await clock.advance(20_000)
  expect(queries).toBe(2)

  await $.turn.complete(turn)
  await clock.advance(25_000)
  expect(queries).toBe(2)
})

const ASKED = (() => {
  const body = JSON.parse(FIXTURE)
  body.data.reviewed.nodes[0].reviewRequests = { nodes: [{ requestedReviewer: { login: 'me' } }] }

  return JSON.stringify(body)
})()

test('a read-only action runs as a background agent and shows its answer', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  const sent: string[] = []
  const spawned: string[] = []
  const tasks: string[] = []
  on('command.register', () => ({ value: { command: 'workboard' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.toast', () => ({ value: undefined }))
  on('agent.list', () => ({
    value: tasks.slice(-1).map(description => ({
      id: 'a9',
      description,
      type: 'general-purpose',
      status: 'running' as const,
      spawnedBy: 'workboard',
      ...AGENT_FIELDS,
    })),
  }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  on('process.run', (_, e) => ({
    value: {
      exitCode: 0,
      stdout: e.argv.includes('repo') ? 'acme/app\n' : ASKED,
      stderr: '',
      isStdoutTruncated: false,
      isStderrTruncated: false,
    },
  }))
  on('prompt.submit', (_, e) => {
    sent.push(e.text)

    return { text: e.text }
  })
  on('agent.spawn', (_, e) => {
    spawned.push(e.prompt)
    tasks.push(e.description)

    return { model: 'm', agentId: 'a9' }
  })
  const copied: string[] = []
  on('ui.copy', (_, e) => {
    copied.push(e.text)

    return { value: { isCopied: true } }
  })

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(200)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'tab-prs' })

  await ui.press({ key: 'open-4' })
  await ui.press({ key: 'act-4-summarize' })
  expect(sent.length).toBe(0)
  expect(spawned.length).toBe(1)
  expect(spawned[0]).toMatch(/PR #4 .*Summarize this PR/)
  expect(spawned[0]).toMatch(/Only read: do not edit/)
  expect(await ui.find({ type: 'Text', text: /Summarize · running in the background/ })).toBeDefined()
  expect(await ui.find({ key: 'job-chat-4' })).toBeUndefined()

  const reply = 'Small and **safe**.\n\nReply to Noah:\n\n> hey noah, fixed both\n> can you look again\n\nThat is all.'
  await $.turn.complete({
    answer: reply,
    durationMs: 10,
    isAborted: false,
    turnId: 't1',
    reason: 'answer',
    agentId: 'a9',
  })
  expect((await ui.find({ key: 'job-text-4' }))?.props.text).toBe(reply)
  expect((await ui.find({ key: 'job-copy-4' }))?.text).toBe('copy all')
  await ui.press({ key: 'job-draft-copy-4-0' })
  expect(copied).toEqual(['hey noah, fixed both\ncan you look again'])
  await ui.press({ key: 'job-copy-4' })
  expect(copied[1]).toBe(reply)

  await ui.press({ key: 'job-chat-4' })
  expect(sent[0]).toMatch(/PR #4 .*Do nothing yet\.\n\nSmall and \*\*safe\*\*\./s)

  await ui.press({ key: 'job-clear-4' })
  expect(await ui.find({ key: 'job-4' })).toBeUndefined()

  expect(await ui.find({ key: 'post-ask-4' })).toBeUndefined()
  await ui.press({ key: 'act-4-review' })
  expect(await ui.find({ type: 'Text', text: /Review · running in the background/ })).toBeDefined()
  await $.turn.complete({
    answer: 'One blocker.\n\n**General:**\n> please fix the input check',
    durationMs: 10,
    isAborted: false,
    turnId: 't2',
    reason: 'answer',
    agentId: 'a9',
  })
  await ui.press({ key: 'post-ask-4' })
  expect(await ui.find({ type: 'Text', text: /Post these draft comments on #4 as one review, exactly as written\?/ })).toBeDefined()
  await ui.press({ key: 'post-cancel-4' })
  expect(await ui.find({ key: 'post-comment-4' })).toBeUndefined()
  expect(spawned.length).toBe(2)
  await ui.press({ key: 'post-ask-4' })
  await ui.press({ key: 'post-changes-4' })
  expect(spawned.length).toBe(3)
  expect(spawned[2]).toMatch(/Post review\] PR #4 .*ONE GitHub review with event REQUEST_CHANGES/s)
  expect(spawned[2]).toMatch(/exactly as written.*never mention AI.*Never approve, merge or resolve/s)
  expect(spawned[2]).toMatch(/Drafts:\n\nOne blocker\.\n\n\*\*General:\*\*\n> please fix the input check$/)
  expect(await ui.find({ type: 'Text', text: /Post review · running in the background/ })).toBeDefined()
  expect(await ui.find({ key: 'post-ask-4' })).toBeUndefined()
  expect(sent.length).toBe(1)
  await ui.unmount()
})

const DRAFT = {
  id: 'draft-noah-one-more-commit',
  kind: 'draft',
  title: 'One more commit',
  who: 'Noah',
  text: 'added a test\nplease look',
  link: 'https://github.com/acme/app/pull/1',
  createdAt: NOW - 3_600_000,
  closedAt: 0,
}
const WAITING = {
  id: 'waiting-tomas-blank-text',
  kind: 'waiting',
  title: 'Blank text',
  who: 'Tomas',
  text: 'Should blank text be allowed?',
  link: '',
  createdAt: NOW - 86_400_000,
  closedAt: 0,
}
const GIT_STATUS = '## feat/a...origin/feat/a [ahead 2]\n M api/a.py\n?? api/b.py\n'

type Answer = { result?: unknown; deny?: string }

export const TEST_CONFIG = {
  linked: { 'orbit-web': ['orbit-worker'] },
  checkouts: { 'orbit-worker': '/dev/services/orbit-worker' },
  trelloBoard: 'https://trello.com/b/AbCd1234/my-board',
  checkPython: 'api/.venv/bin/python',
  strict: true,
  meetings: { about: 'Orbit', signs: ['Orbit'], people: ['Noah'], notThese: ['Harbor'] },
  slackUserId: 'U0EXAMPLE01',
}

function engine(
  on: On,
  kept: Record<string, unknown> = {},
  ghStdout = FIXTURE,
  root: string | (() => string) = '/repo',
  settings: Record<string, unknown> = TEST_CONFIG,
  readFile?: (path: string) => string,
) {
  mock.env(on, { HOME: '/home/me' })
  on('fs.read', (_, e, next) =>
    /\/workboard\/defaults\.json$/.test(e.path)
      ? { value: '' }
      : /\/\.claude\/workboard\.json$|\/workboard\/[^/]+\.json$/.test(e.path)
      ? { value: JSON.stringify(settings) }
      : readFile
        ? { value: readFile(e.path) }
        : next(e),
  )
  const sent: string[] = []
  const store: Record<string, unknown> = { ...kept }
  on('store.get', (_, e) => ({ value: store[e.key] }))
  on('store.keys', () => ({ value: Object.keys(store) }))
  on('store.set', (_, e) => {
    store[e.key] = e.value

    return { value: undefined }
  })
  const ran: (readonly string[])[] = []
  const answers = { check: '', isCheckFailing: false, merge: '' }
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('tool.register', (_, e) => ({ value: { tool: `mcp__workboard__${e.name}` } }))
  const toasts: string[] = []
  const opened: string[] = []
  on('ui.open', (_, e) => {
    opened.push(e.id)

    return { value: { isPlaced: true } }
  })
  on('ui.toast', (_, e) => {
    toasts.push(e.text)

    return { value: undefined }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.root', () => ({ value: typeof root === 'function' ? root() : root }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  on('process.run', (_, e) => {
    ran.push(e.argv)
    const isTop = e.argv.includes('--show-toplevel')
    if (e.argv[1] === 'pr' && e.argv[2] === 'view') {
      return {
        value: { exitCode: 0, stdout: 'MERGED\n', stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
      }
    }
    if (e.argv[0] === '/bin/sh' && /wc -c|curl/.test(e.argv[2] ?? '')) {
      return {
        value: { exitCode: 0, stdout: /wc -c/.test(e.argv[2] ?? '') ? '12\n' : '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
      }
    }
    const isGit = e.argv[0] === 'git' && !isTop
    const isCheck = e.argv.some(one => one.endsWith('/check.py'))
    const isMerge = e.argv.some(one => one.endsWith('/merge_check.py'))

    return {
      value: {
        exitCode: isCheck && answers.isCheckFailing ? 2 : 0,
        stdout: isTop
          ? '/repo\n'
          : isGit
            ? GIT_STATUS
            : isCheck
            ? answers.check
            : isMerge
            ? answers.merge
            : e.argv.includes('repo')
              ? 'acme/app\n'
              : ghStdout,
        stderr: '',
        isStdoutTruncated: false,
        isStderrTruncated: false,
      },
    }
  })
  on('prompt.submit', (_, e) => {
    sent.push(e.text)

    return { text: e.text }
  })
  const spawned: { prompt: string; cwd?: string; description: string; subagentType?: string; model?: string }[] = []
  on('agent.list', () => ({
    value: spawned.map((one, at) => ({
      id: `a${at + 1}`,
      description: one.description,
      type: 'general-purpose',
      status: 'running' as const,
      spawnedBy: 'workboard',
      ...AGENT_FIELDS,
    })),
  }))
  on('agent.spawn', (_, e) => {
    spawned.push({ prompt: e.prompt, cwd: e.cwd, description: e.description, subagentType: e.subagentType ?? (e as unknown as { subagent_type?: string }).subagent_type, model: e.model })

    return { model: 'm', agentId: `a${spawned.length}` }
  })

  return { sent, ran, answers, store, toasts, spawned, opened }
}

test('open loops show unsent drafts, what is waiting and uncommitted work', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  const copied: string[] = []
  const canCopy = { is: true }
  const { sent, store, toasts, spawned, opened } = engine(on, scoped({ loops: [DRAFT, WAITING] }))
  on('ui.copy', (_, e) => {
    copied.push(e.text)

    return { value: canCopy.is ? { isCopied: true } : { isCopied: false, reason: 'no-clipboard' } }
  })

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(200)

  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    await ui.press({ key: 'tab-prs' })

    expect((await ui.find({ key: 'tab-loops' }))?.text).toBe('Loops · 3')
    await ui.press({ key: 'tab-loops' })
    expect(await ui.find({ key: 'open-1' })).toBeUndefined()
    expect(await ui.find({ type: 'Text', text: /TO SEND · 1/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /WAITING ON · 1/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /2 uncommitted files · 2 unpushed commits/ })).toBeDefined()
    await ui.press({ key: 'tab-prs' })
    expect(await ui.find({ key: 'open-1' })).toBeDefined()
    await ui.unmount()
  }

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'tab-prs' })
  await ui.press({ key: 'tab-loops' })

  expect(await ui.find({ type: 'Text', text: /added a test/ })).toBeUndefined()
  await ui.press({ key: `loop-${DRAFT.id}` })
  expect((await ui.find({ type: 'Text', text: /added a test/ }))?.text).toBe(DRAFT.text)
  await ui.press({ key: `loop-copy-${DRAFT.id}` })
  expect(copied).toEqual([DRAFT.text])
  expect(toasts.at(-1)).toBe('Copied the draft for Noah')
  canCopy.is = false
  await ui.press({ key: `loop-copy-${DRAFT.id}` })
  expect(toasts.at(-1)).toBe('Could not copy here. Select the text instead.')

  await ui.press({ key: `loop-done-${DRAFT.id}` })
  expect(await ui.find({ type: 'Text', text: /TO SEND · 0/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /No unsent drafts/ })).toBeDefined()
  const kept = store['loops@repo'] as { id: string; closedAt: number }[]
  expect(kept.find(one => one.id === DRAFT.id)?.closedAt).toBe(NOW + 200)

  await ui.press({ key: 'loops-closed' })
  await ui.press({ key: `loop-reopen-${DRAFT.id}` })
  expect(await ui.find({ type: 'Text', text: /TO SEND · 1/ })).toBeDefined()

  await ui.press({ key: `loop-${WAITING.id}` })
  await ui.press({ key: `loop-nudge-${WAITING.id}` })
  expect(spawned[0]?.prompt).toMatch(/waiting on Tomas .*Do not send or post anything/)
  expect(spawned[0]?.prompt).toMatch(/Save the message as one draft/)
  expect(spawned[0]?.prompt).toMatch(/```workboard/)
  expect(await ui.find({ type: 'Text', text: /Draft nudge · running in the background/ })).toBeDefined()
  await ui.press({ key: `loop-remove-${WAITING.id}` })
  expect(await ui.find({ type: 'Text', text: /Nothing is waiting on anyone/ })).toBeDefined()

  await ui.press({ key: 'work-push-app' })
  expect(spawned[1]?.prompt).toMatch(/Commit \+ push\] In the app checkout at \/repo, on branch `feat\/a`/)
  expect(spawned[1]?.prompt).toMatch(/may be using this same checkout/)
  expect(spawned[1]?.cwd).toBe('/repo')
  expect(await ui.find({ key: 'job-work-app' })).toBeDefined()
  await ui.press({ key: 'work-show-app' })
  expect(spawned[2]?.prompt).toMatch(/Change nothing, commit nothing/)
  expect(spawned[2]?.prompt).toMatch(/Only read: do not edit/)
  expect(spawned[0]?.prompt).toMatch(/Do only what the request above asks/)
  expect(spawned[0]?.prompt).not.toMatch(/Only read/)
  expect(sent.length).toBe(0)
  await ui.press({ key: 'tab-prs' })
  await ui.unmount()
})

test('the loops tool adds, replaces, lists and closes, and refuses an unknown id', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  const { store } = engine(on)
  const loops = (input: Record<string, unknown>): Promise<Answer> =>
    $.tool.call({ tool: 'mcp__workboard__loops', ...input } as never)

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(200)

  const added = await loops({ action: 'add', kind: 'draft', who: 'Noah', title: 'One more commit', text: 'first' })
  expect(String(added.result)).toMatch(/as draft-noah-one-more-commit/)
  await loops({ action: 'add', id: 'draft-noah-one-more-commit', kind: 'draft', who: 'Noah', title: 'One more commit', text: 'second' })
  await loops({ action: 'add', kind: 'waiting', who: 'Tomas', title: 'Blank text', text: 'owed' })

  const kept = store['loops@repo'] as { id: string; text: string }[]
  expect(kept.length).toBe(2)
  expect(kept.find(one => one.id === 'draft-noah-one-more-commit')?.text).toBe('second')

  const listed = await loops({ action: 'list' })
  expect(String(listed.result)).toMatch(/waiting-tomas-blank-text \| waiting \| Tomas \| Blank text/)

  expect((await loops({ action: 'close', id: 'nope' })).deny).toMatch(/No loop has the id/)
  expect((await loops({ action: 'add', kind: 'draft' })).deny).toMatch(/needs a title/)
  await loops({ action: 'close', id: 'waiting-tomas-blank-text' })

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'tab-prs' })
  await ui.press({ key: 'tab-loops' })
  expect(await ui.find({ type: 'Text', text: /TO SEND · 1/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /WAITING ON · 0/ })).toBeDefined()
  await ui.press({ key: 'tab-prs' })
  await ui.unmount()
})

test('a check shows only the new failures, and a check that cannot run says why', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  const { sent, ran, answers } = engine(on)

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(200)

  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    await ui.press({ key: 'tab-prs' })
    await ui.press({ key: 'tab-checks' })
    expect(await ui.find({ key: 'check-run' })).toBeDefined()
    await ui.press({ key: 'tab-prs' })
    await ui.unmount()
  }

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'tab-prs' })
  await ui.press({ key: 'tab-checks' })
  expect(await ui.find({ type: 'Text', text: /new failures only/ })).toBeDefined()

  answers.check = JSON.stringify({
    base: 'HEAD (abc)',
    modules: ['app.tests.unit.test_a'],
    run: 12,
    failed: 3,
    added: 2,
    newFailures: ['app.tests.unit.test_a::test_x: AssertionError'],
    fixed: [],
  })
  await ui.press({ key: 'check-run' })
  await clock.advance(10)
  const run = ran.find(argv => argv.some(one => one.endsWith('check.py')))
  expect(run?.[0]).toBe('/repo/api/.venv/bin/python')
  expect(run?.includes('--json')).toBe(true)
  expect(await ui.find({ type: 'Text', text: /✗ 1 new failure/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /test_a::test_x: AssertionError/ })).toBeDefined()
  expect((await ui.find({ key: 'tab-checks' }))?.text).toBe('Checks · 1 new')
  await ui.press({ key: 'check-chat' })
  expect(sent[0]).toMatch(/Check against HEAD \(abc\): 12 run, 3 failed, 1 new failure,/)

  answers.check = JSON.stringify({ base: 'HEAD (abc)', modules: ['m'], run: 5, failed: 0, added: 0, newFailures: [], fixed: [] })
  await ui.input({ key: 'check-args', text: '--base develop app/tests/test_a.py' })
  await clock.advance(10)
  expect(ran.at(-1)?.slice(-3)).toEqual(['--base', 'develop', 'app/tests/test_a.py'])
  expect(await ui.find({ type: 'Text', text: /✓ No new failures/ })).toBeDefined()

  answers.check = JSON.stringify({ error: 'No test modules found for the 0 file(s) changed.' })
  answers.isCheckFailing = true
  await ui.press({ key: 'check-run' })
  await clock.advance(10)
  expect(await ui.find({ type: 'Text', text: /Check failed: No test modules found/ })).toBeDefined()
  expect(await ui.find({ key: 'check-chat' })).toBeUndefined()

  answers.check = JSON.stringify({ base: 'HEAD~1 (def)', modules: ['m'], run: 7, failed: 1, added: 0, newFailures: [], fixed: ['m::test_y'] })
  answers.isCheckFailing = false
  const typed = await $.command.run({ command: 'check', args: 'app/tests/test_b.py' } as never)
  expect(typed.text).toMatch(/Check against HEAD~1 \(def\): 7 run, 1 failed, 0 new failures, 0 new tests, 1 fixed/)
  expect(ran.at(-1)?.at(-1)).toBe('app/tests/test_b.py')
  await ui.press({ key: 'tab-prs' })
  await ui.unmount()
})

test('a Trello snapshot shows cards by list, ties them to pull requests and names the loose ones', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  const { sent, spawned } = engine(on)

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(200)

  const empty = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await empty.press({ key: 'tab-prs' })
  await empty.press({ key: 'tab-trello' })
  expect(await empty.find({ type: 'Text', text: /No Trello snapshot yet/ })).toBeDefined()
  expect(await empty.find({ key: 'trello-find' })).toBeUndefined()
  await empty.press({ key: 'trello-sync' })
  expect(spawned[0]?.prompt).toMatch(/Read only: change nothing on Trello/)
  expect(spawned[0]?.prompt).toMatch(/\/1\/boards\/AbCd1234\/cards/)
  expect(await empty.find({ key: 'job-trello' })).toBeDefined()
  await empty.press({ key: 'tab-prs' })
  await empty.unmount()

  const trello = (input: Record<string, unknown>): Promise<Answer> =>
    $.tool.call({ tool: 'mcp__workboard__trello', ...input } as never)
  const refused = await trello({ action: 'save', cards: [] })
  expect(refused.deny).toMatch(/Pass action "save"/)
  const saved = await trello({
    action: 'save',
    cards: [
      { number: 12, title: 'First card', list: 'Working on', url: 'https://trello.com/c/a', prs: ['https://github.com/acme/app/pull/1'] },
      { number: 13, title: 'Second card', list: 'Working on', url: 'https://trello.com/c/b', prs: [] },
      { number: 14, title: 'Third card', list: 'Staging', url: 'https://trello.com/c/c' },
    ],
  })
  expect(String(saved.result)).toBe('Saved 3 cards.')

  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    await ui.press({ key: 'tab-prs' })

    expect(await ui.find({ type: 'Text', text: /card 12 · Working on/ })).toBeDefined()
    await ui.press({ key: 'tab-trello' })
    expect(await ui.find({ type: 'Text', text: /3 of your cards · as of/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /WORKING ON · 2/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /↳ PR #1 · Answer rev/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /no pull request attached/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /PULL REQUESTS WITHOUT A CARD · 1/ })).toBeDefined()
    await ui.press({ key: 'tab-prs' })
    await ui.unmount()
  }

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'tab-prs' })
  await ui.press({ key: 'tab-trello' })
  await ui.press({ key: 'trello-find' })
  expect(spawned[1]?.prompt).toMatch(/#2 "A change" https:\/\/github.com\/acme\/app\/pull\/2/)
  expect(spawned[1]?.prompt).toMatch(/Change nothing on Trello: I attach them from the Workboard/)
  expect(spawned[1]?.prompt).toMatch(/- 13 \| Working on \| Second card \| https:\/\/trello.com\/c\/b/)
  expect(sent.length).toBe(0)
  await ui.press({ key: 'tab-prs' })
  await ui.unmount()
})

test('the Now tab ranks what needs you, jumps to it, and files a dictated note', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  const { sent, spawned } = engine(on, scoped({ loops: [DRAFT, WAITING] }))

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(200)

  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    await ui.press({ key: 'tab-now' })

    expect((await ui.find({ key: 'tab-now' }))?.text).toBe('Now · 4')
    expect(await ui.find({ type: 'Text', text: /^Approved, merge it · #2 A change$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^Answer rev · #1 A change$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^app · 2 uncommitted files · 2 unpushed commits$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^Noah · One more commit$/ })).toBeDefined()
    expect(await ui.find({ key: 'inbox' })).toBeDefined()
    await ui.unmount()
  }

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'tab-now' })
  await ui.press({ key: 'next-show' })
  expect(await ui.find({ key: 'card-2' })).toBeDefined()

  await ui.press({ key: 'tab-now' })
  await ui.press({ key: 'need-show-3' })
  expect(await ui.find({ type: 'Text', text: /added a test/ })).toBeDefined()

  await ui.press({ key: 'tab-now' })
  await ui.input({ key: 'inbox', text: 'tell noah the fix is pushed, still need the csv from tomas' })
  expect(spawned[0]?.prompt).toMatch(/expect speech-to-text slips:\n\ntell noah the fix is pushed/)
  expect(spawned[0]?.prompt).toMatch(/Send nothing to anyone/)
  expect(await ui.find({ key: 'job-inbox' })).toBeDefined()
  await ui.press({ key: 'meetings' })
  expect(spawned[1]?.prompt).toMatch(/If no meeting-notes tool is connected, say so and save nothing/)
  expect(spawned[1]?.prompt).toMatch(/Keep my open loops up to date with what you read/)
  expect(spawned[1]?.prompt).toMatch(/Open loops:\n- draft-noah-one-more-commit \| draft \| Noah \| since .*\| One more commit: added a test/)
  expect(sent.length).toBe(0)
  await ui.unmount()
})

test('sending a draft asks first, and checking replies names the open waits', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  const { sent, spawned } = engine(on, scoped({ loops: [DRAFT, WAITING] }))
  slack(on)

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(200)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'tab-loops' })
  await ui.press({ key: `loop-${DRAFT.id}` })
  expect(await ui.find({ key: `loop-draft-yes-${DRAFT.id}` })).toBeUndefined()

  await ui.press({ key: `loop-send-${DRAFT.id}` })
  expect(await ui.find({ type: 'Text', text: /Put this in your Slack drafts for Noah, exactly as written\?/ })).toBeDefined()
  expect(await ui.find({ key: `loop-copy-${DRAFT.id}` })).toBeUndefined()
  await ui.press({ key: `loop-send-no-${DRAFT.id}` })
  expect(spawned.length).toBe(0)
  expect(await ui.find({ key: `loop-copy-${DRAFT.id}` })).toBeDefined()

  await ui.press({ key: `loop-send-${DRAFT.id}` })
  expect(await ui.find({ key: `loop-send-yes-${DRAFT.id}` })).toBeUndefined()
  await ui.press({ key: `loop-draft-yes-${DRAFT.id}` })
  expect(spawned[0]?.prompt).toMatch(/slack_send_message_draft/)
  expect(spawned[0]?.prompt).toMatch(/Do not send it/)
  expect(spawned[0]?.prompt).not.toMatch(/Only read/)
  expect(spawned[0]?.prompt).toMatch(/create nothing and say why/)
  expect(spawned[0]?.prompt.endsWith(`Message:\n${DRAFT.text}\n\n${spawned[0]?.prompt.split('\n\n').pop()}`)).toBe(true)

  await ui.press({ key: 'loops-replies' })
  expect(spawned[1]?.prompt).toMatch(/waiting-tomas-blank-text \| Tomas \| since 2026-11-12T10:00Z/)
  expect(spawned[1]?.prompt).toMatch(/draft-noah-one-more-commit \| Noah/)
  expect(spawned[1]?.prompt).toMatch(/send, react, draft, schedule or edit nothing/)
  expect(sent.length).toBe(0)

  await ui.press({ key: `loop-edit-${DRAFT.id}` })
  expect(await ui.find({ key: `loop-send-${DRAFT.id}` })).toBeUndefined()
  await ui.input({ key: `loop-edit-input-${DRAFT.id}`, text: 'added a test, pls look' })
  expect(await ui.find({ type: 'Text', text: /Put this in your Slack drafts for Noah, exactly as written\?/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'added a test, pls look' })).toBeDefined()
  await ui.press({ key: `loop-draft-yes-${DRAFT.id}` })
  expect(spawned[2]?.prompt).toMatch(/Message:\nadded a test, pls look/)
  expect(spawned.length).toBe(3)

  await clock.advance(31 * 60_000)
  expect(spawned.filter(one => /Sync with Slack/.test(one.prompt)).length).toBe(1)
  await ui.press({ key: 'tab-prs' })
  await ui.unmount()
})

test('a wait closes itself on an approval or a merge, and an old one asks for a nudge', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  const wait = (id: string, who: string, link: string, daysAgo: number) => ({
    id,
    kind: 'waiting',
    title: `Wait ${id}`,
    who,
    text: 'owed',
    link,
    createdAt: NOW - daysAgo * 86_400_000,
    closedAt: 0,
  })
  const approved = JSON.stringify({
    data: {
      viewer: { login: 'me' },
      authored: {
        nodes: [
          pr({
            latestReviews: {
              nodes: [
                { author: { login: 'noahwest' }, state: 'APPROVED', submittedAt: '2026-11-13T09:00:00Z' },
                { author: { login: 'tomaslin' }, state: 'COMMENTED', submittedAt: '2026-11-13T09:30:00Z' },
              ],
            },
          }),
        ],
      },
      reviewed: { nodes: [] },
      requested: { nodes: [] },
    },
  })
  const one = 'https://github.com/acme/app/pull/1'
  const { store, toasts, ran } = engine(
    on,
    scoped({
      loops: [
        wait('a', 'Noah', one, 1),
        wait('b', 'Tomas', one, 1),
        wait('c', 'Noah', 'https://github.com/acme/app/pull/77', 1),
        wait('d', 'Priya', '', 3),
        wait('e', 'You', one, 5),
      ],
    }),
    approved,
  )

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(200)

  const kept = store['loops@repo'] as { id: string; closedAt: number; note: string }[]
  const noteOf = (id: string) => kept.find(loop => loop.id === id)?.note
  expect(noteOf('a')).toBe('Closed itself: noahwest approved after your last commit.')
  expect(noteOf('c')).toBe('Closed itself: #77 was merged.')
  expect(kept.filter(loop => loop.closedAt > 0).map(loop => loop.id)).toEqual(['a', 'c'])
  expect(ran.filter(argv => argv[1] === 'pr' && argv[2] === 'view').length).toBe(1)
  expect(toasts.some(text => /Noah · Wait a: Closed itself/.test(text))).toBe(true)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'tab-loops' })
  expect(await ui.find({ type: 'Text', text: /WAITING ON · 3/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /tomaslin reviewed since, may be answered/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /waiting 3d, nudge\?/ })).toBeDefined()
  await ui.press({ key: 'loops-closed' })
  expect(await ui.find({ type: 'Text', text: /Closed itself: #77 was merged/ })).toBeDefined()

  await ui.press({ key: 'tab-now' })
  expect(await ui.find({ type: 'Text', text: /^Priya · Wait d · 3d$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^Wait e$/ })).toBeDefined()
  await ui.unmount()
})

test('a background answer is applied by the pane and its report stays out of the chat', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  const { store, sent } = engine(on, scoped({ loops: [DRAFT, WAITING] }))
  const done = { durationMs: 10, isAborted: false, turnId: 't1', reason: 'answer' } as const

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(200)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'tab-trello' })
  await ui.press({ key: 'trello-sync' })
  await clock.advance(10)
  await $.turn.complete({
    ...done,
    agentId: 'a1',
    answer:
      'Read 1 card: Working on 1.\n\n```workboard\n{"cards": [{"number": 7, "title": "A card", "list": "Working on", "url": "https://trello.com/c/x", "prs": []}]}\n```',
  })
  expect((store['trello@repo'] as { cards: unknown[] }).cards.length).toBe(1)
  expect((await ui.find({ key: 'job-text-trello' }))?.props.text).toBe(
    'Read 1 card: Working on 1.\n\n**Workboard:** 1 Trello cards saved.',
  )
  expect(await ui.find({ type: 'Text', text: /1 of your cards · as of/ })).toBeDefined()

  await ui.press({ key: 'tab-now' })
  await ui.input({ key: 'inbox', text: 'tell priya the branch is ready, tomas answered' })
  await clock.advance(10)
  await $.turn.complete({
    ...done,
    agentId: 'a2',
    answer: `Saved one draft, closed one wait.\n\n\`\`\`workboard\n${JSON.stringify({
      loops: [
        { action: 'add', kind: 'draft', who: 'Priya', title: 'Branch is ready', text: 'the branch is ready' },
        { action: 'close', id: WAITING.id },
        { action: 'close', id: 'no-such-loop' },
        { action: 'add', kind: 'draft' },
      ],
    })}\n\`\`\``,
  })
  const kept = store['loops@repo'] as { id: string; closedAt: number; text: string }[]
  expect(kept.find(loop => loop.id === 'draft-priya-branch-is-ready')?.text).toBe('the branch is ready')
  expect(kept.find(loop => loop.id === WAITING.id)?.closedAt).toBe(NOW + 220)
  expect(kept.length).toBe(3)
  expect((await ui.find({ key: 'job-text-inbox' }))?.props.text).toBe(
    'Saved one draft, closed one wait.\n\n**Workboard:** 1 saved to Loops, 1 closed.',
  )

  const own = await $.prompt.submit({
    text: '<agent-message from="a2">Saved one draft.</agent-message>',
    wait: false,
    origin: { kind: 'peer' },
  })
  expect(own.drop).toMatch(/^Workboard: File a note finished/)
  const mid = await $.prompt.submit({
    text: '<task-notification><task-id>a2</task-id><result>long report</result></task-notification>',
    wait: false,
    origin: { kind: 'task-notification' },
    turnId: 'busy',
  })
  expect(mid.text).toMatch(/^Workboard finished in the background: File a note\. .*ignore this/)
  const mixed = await $.prompt.submit({
    text: '<task-notification><task-id>a2</task-id></task-notification><task-notification><task-id>zz9</task-id></task-notification>',
    wait: false,
    origin: { kind: 'task-notification' },
    turnId: 'busy',
  })
  expect(mixed.text).toMatch(/zz9/)
  const other = await $.prompt.submit({
    text: '<agent-message from="zz9">Something else.</agent-message>',
    wait: false,
    origin: { kind: 'peer' },
  })
  expect(other.drop).toBeUndefined()
  const typed = await $.prompt.submit({ text: 'what did a2 say?', wait: false, origin: { kind: 'composer' } })
  expect(typed.drop).toBeUndefined()
  expect(sent.length).toBe(4)
  await ui.press({ key: 'tab-prs' })
  await ui.unmount()
})

test('the guard asks about an unasked commit, passes a plain yes, and stops what the rules forbid', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  const { store } = engine(on, { 'guard@orbit-web': { isOn: true, off: [] } }, FIXTURE, '/work/orbit-web', TEST_CONFIG, () => 'Reviewed together with Claude.')
  on('tool.check', () => ({ decision: 'allow' as const }))
  const check = (command: string) => $.tool.check({ tool: 'Bash', input: { command } })
  const say = (text: string, kind: 'composer' | 'task-notification' = 'composer') =>
    $.prompt.submit({ text, wait: false, origin: { kind } })

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(200)

  expect((await check('git status')).decision).toBe('allow')
  const unasked = await check('git commit -m "fix: a thing"')
  expect(unasked.decision).not.toBe('allow')
  expect(unasked.reason).toMatch(/your last message did not ask for a commit/)

  await say('commit and push')
  expect((await check('git add -A && git commit -m "fix: a thing" && git push')).decision).toBe('allow')
  expect((await check('gh pr merge 4 --squash')).decision).not.toBe('allow')

  await say('a background task finished', 'task-notification')
  expect((await check('git push')).decision).not.toBe('allow')

  await say('commit this')
  const named = await check('git commit -m "fix: a thing\n\nCo-Authored-By: Claude <noreply@anthropic.com>"')
  expect(`named ${named.decision}`).toBe('named deny')
  expect(named.reason).toMatch(/the mention rule is on/)

  await say('post it')
  const fromFile = await check('gh pr review 4 --approve --body-file /tmp/review.md')
  expect(`fromFile ${fromFile.decision}`).toBe('fromFile deny')
  expect(fromFile.reason).toMatch(/the word Claude/)

  const tests = await check('cd api && PYTHONPATH=$(pwd) pytest')
  expect(`tests ${tests.decision}`).toBe('tests deny')
  expect(tests.reason).toMatch(/does not run pytest.*scripts\/check\.py/)
  expect((await check('az functionapp restart --name my-app')).decision).toBe('deny')

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await ui.find({ key: 'guard-open' }))?.text).toMatch(/^Guard on · asked you 3× · stopped 4/)
  await ui.press({ key: 'guard-open' })
  expect(await ui.find({ type: 'Text', text: /stopped/ })).toBeDefined()
  await ui.press({ key: 'guard-rule-pytest' })
  await clock.advance(10)
  expect(store['guard@orbit-web']).toEqual({ isOn: true, off: ['pytest'] })
  expect((await check('pytest app/tests')).decision).toBe('allow')
  await ui.press({ key: 'guard-switch' })
  await clock.advance(10)
  expect((await ui.find({ key: 'guard-open' }))?.text).toMatch(/^Guard is off/)
  expect((await check('git push --force')).decision).toBe('allow')
  await ui.unmount()
})

test('the day log writes a timesheet line from today’s commits and copies it', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  engine(on)
  const asked: string[] = []
  const copied: string[] = []
  on('model.complete', (_, e) => {
    asked.push(String(e.prompt))

    return {
      value: {
        isAnswered: true as const,
        text: 'Website: contact form; bug fixes\nWebsite: contact form',
        usage: {
          input_tokens: 1,
          output_tokens: 1,
          cache_read_input_tokens: 0,
          cache_creation_input_tokens: 0,
        },
      },
    }
  })
  on('ui.copy', (_, e) => {
    copied.push(e.text)

    return { value: { isCopied: true } }
  })

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(200)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ key: 'stat-you' })).toBeDefined()
  await ui.press({ key: 'day-run' })
  await clock.advance(10)

  expect(asked[0]).toMatch(/Facts:\n- app, 3 commits: /)
  expect(asked[0]).toMatch(/Never mention AI/)
  expect(await ui.find({ type: 'Text', text: /^Website: contact form; bug fixes$/ })).toBeDefined()
  await ui.press({ key: 'day-copy' })
  await ui.press({ key: 'day-copy-short' })
  expect(copied).toEqual(['Website: contact form; bug fixes', 'Website: contact form'])
  await ui.unmount()
})

test('the merge check names what fails only with both pull requests in, or the conflicts', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  const { ran, answers } = engine(on)

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(200)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'tab-checks' })
  expect(await ui.find({ key: 'merge-a' })).toBeDefined()

  answers.merge = JSON.stringify({
    conflicts: [],
    modules: ['app.tests.test_a'],
    run: 9,
    failed: 2,
    newFailures: ['app.tests.test_a::test_x: AssertionError'],
  })
  await ui.press({ key: 'merge-run' })
  await clock.advance(10)
  const argv = ran.find(one => one.some(part => part.endsWith('/merge_check.py'))) ?? []
  expect(argv[0]).toBe('/repo/api/.venv/bin/python')
  expect(argv.slice(-2).every(one => /^feat\/[abc]$/.test(one))).toBe(true)
  expect(argv.at(-1)).not.toBe(argv.at(-2))
  expect(await ui.find({ type: 'Text', text: /✗ 1 failure only with both in/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /test_a::test_x: AssertionError/ })).toBeDefined()

  answers.merge = JSON.stringify({ conflicts: ['api/app/a.py', 'api/app/b.py'] })
  await ui.press({ key: 'merge-run' })
  await clock.advance(10)
  expect(await ui.find({ type: 'Text', text: /✗ 2 files in conflict/ })).toBeDefined()

  answers.merge = JSON.stringify({ error: 'No branch or commit named feat/z here.' })
  await ui.press({ key: 'merge-run' })
  await clock.advance(10)
  expect(await ui.find({ type: 'Text', text: /No branch or commit named feat\/z here/ })).toBeDefined()
  await ui.unmount()
})

test('every tab and the guard card draw on every surface', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  const { answers } = engine(on, scoped({ loops: [DRAFT, WAITING] }))
  answers.check = JSON.stringify({
    base: 'HEAD (abc)',
    modules: ['app.tests.test_a'],
    run: 3,
    failed: 1,
    added: 0,
    newFailures: ['app.tests.test_a::test_x: AssertionError'],
    fixed: [],
  })
  answers.merge = JSON.stringify({ conflicts: ['api/app/a.py'] })

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(200)
  await $.tool.check({ tool: 'Bash', input: { command: 'git push' } }).catch(() => undefined)

  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    for (const [tab, key] of [
      ['now', 'view-now'],
      ['prs', 'view-prs'],
      ['loops', 'view-loops'],
      ['checks', 'view-checks'],
      ['trello', 'view-trello'],
    ] as const) {
      await ui.press({ key: `tab-${tab}` })
      expect(`${surface} ${tab} ${(await ui.find({ key })) ? 'drawn' : 'missing'}`).toBe(
        `${surface} ${tab} drawn`,
      )
      if (tab === 'checks' && surface === 'desktop') {
        await ui.press({ key: 'check-run' })
        await ui.press({ key: 'merge-run' })
        await clock.advance(10)
        expect(await ui.find({ key: 'check-result' })).toBeDefined()
        expect(await ui.find({ key: 'merge-result' })).toBeDefined()
      }
      if (tab === 'loops') await ui.press({ key: `loop-${DRAFT.id}` })
    }
    await ui.press({ key: 'guard-open' })
    expect(`${surface} guard ${(await ui.find({ key: 'guard-card' })) ? 'drawn' : 'missing'}`).toBe(
      `${surface} guard drawn`,
    )
    await ui.press({ key: 'guard-open' })
    await ui.press({ key: `loop-${DRAFT.id}` }).catch(() => undefined)
    await ui.unmount()
  }
})

test('a Workboard agent\'s report is taken before the chat, and a stray notice is dropped', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  engine(on)
  on('agent.report', (_, e) => ({ text: e.text }))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(200)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'tab-trello' })
  await ui.press({ key: 'trello-sync' })
  await clock.advance(10)
  await $.turn.complete({ durationMs: 1, isAborted: false, turnId: 'a', reason: 'answer', agentId: 'a1', answer: 'done' } as never)

  const report = { agentId: 'a1', subagentType: 'general-purpose', provider: { plugin: 'engine', tier: 'core' }, status: 'completed', text: 'done' } as const
  expect((await $.agent.report(report as never)).consumed).toMatch(/the result is in the pane/)
  expect((await $.agent.report({ ...report, agentId: 'not-ours' } as never)).consumed).toBeUndefined()
  expect((await $.agent.report({ ...report, parentAgentId: 'x' } as never)).consumed).toBeUndefined()

  const notice = '<task-notification><task-id>a1</task-id><result>done</result></task-notification>'
  const entered = await $.prompt.submit({ text: notice, wait: false, origin: { kind: 'task-notification' } })
  expect(entered.drop).toMatch(/the result is in the pane/)

  const typed = await $.prompt.submit({ text: 'what changed?', wait: false, origin: { kind: 'composer' } })
  expect(typed.drop).toBeUndefined()

  const both = await $.prompt.submit({ text: `${notice}\nalso fix the bug`, wait: false, origin: { kind: 'task-notification' } })
  expect(both.drop).toBeUndefined()
  await ui.unmount()
})

test('a project picks its parts: only loops, no Slack, no guard', async ($, on) => {
  mock.clock(on, { now: NOW })
  const { spawned } = engine(on, scoped({ loops: [DRAFT] }), FIXTURE, '/repo', { features: ['loops'] })
  on('tool.check', () => ({ decision: 'allow' as const }))

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ key: 'tab-loops' })).toBeDefined()
  expect(await ui.find({ key: 'tab-prs' })).toBeUndefined()
  expect(await ui.find({ key: 'tab-checks' })).toBeUndefined()
  expect(await ui.find({ key: 'tab-trello' })).toBeUndefined()
  await ui.press({ key: 'tab-loops' })
  await ui.press({ key: `loop-${DRAFT.id}` })
  expect(await ui.find({ key: `loop-copy-${DRAFT.id}` })).toBeDefined()
  expect(await ui.find({ key: `loop-send-${DRAFT.id}` })).toBeUndefined()
  expect(await ui.find({ key: 'loops-replies' })).toBeUndefined()
  const pushed = await $.tool.check({ tool: 'Bash', input: { command: 'git push origin main' } })
  expect(pushed.decision).toBe('allow')
  expect(spawned.length).toBe(0)
  await ui.unmount()
})

test('without a settings file the parts that need settings stay off', async ($, on) => {
  mock.clock(on, { now: NOW })
  engine(on, {}, FIXTURE, '/repo', {})

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ key: 'tab-prs' })).toBeDefined()
  expect(await ui.find({ key: 'tab-loops' })).toBeDefined()
  expect(await ui.find({ key: 'tab-checks' })).toBeUndefined()
  expect(await ui.find({ key: 'tab-trello' })).toBeUndefined()
  expect(await ui.find({ key: 'meetings' })).toBeUndefined()
  await ui.unmount()
})

test('Slack can be pulled by hand with no loops open, from Loops and from Now', async ($, on) => {
  mock.clock(on, { now: NOW })
  const { spawned } = engine(on, {}, FIXTURE, '/repo', { ...TEST_CONFIG, features: ['loops', 'slack'] })
  slack(on)

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'now-slack' })
  expect(spawned[0]?.prompt).toMatch(/Sync with Slack/)
  await ui.press({ key: 'tab-loops' })
  expect(await ui.find({ key: 'loops-replies' })).toBeDefined()
  await ui.unmount()
})

const TASK = {
  id: 'task-noah-look-into-the-500',
  kind: 'task',
  title: 'Look into the 500',
  who: 'Noah',
  text: 'The contact form gives a 500 on staging.',
  link: 'https://acme.slack.com/archives/C1/p1',
  createdAt: NOW - 600_000,
  closedAt: 0,
  run: {
    label: 'Look into the 500',
    mode: 'read',
    repo: 'orbit-worker',
    prompt: 'Find why POST /contact returns 500 on staging.',
  },
}

test('a task button sends the task to the main chat, and a pull request action runs as that action', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  const { store, sent, spawned } = engine(on, scoped({
    loops: [
      TASK,
      {
        ...TASK,
        id: 'task-rev-fix-the-comments-on-1',
        who: 'rev',
        title: 'Fix the comments on #1',
        run: { label: 'Fix the comments', mode: 'work', repo: '', prompt: 'Fix them.', pr: 'https://github.com/acme/app/pull/1', prAction: 'fix-comments' },
      },
    ],
  }))
  const done = { durationMs: 10, isAborted: false, turnId: 't1', reason: 'answer' } as const

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(200)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'tab-now' })
  expect(await ui.find({ type: 'Text', text: /Noah · Look into the 500/ })).toBeDefined()
  await ui.press({ key: 'tab-loops' })
  expect(await ui.find({ type: 'Text', text: /TO DO · 2/ })).toBeDefined()
  await ui.press({ key: `loop-${TASK.id}` })
  expect(await ui.find({ type: 'Text', text: /Runs in your main chat · looks into it · orbit-worker/ })).toBeDefined()
  expect((await ui.find({ key: `loop-done-${TASK.id}` }))?.text).toBe('Done')
  await ui.press({ key: `loop-run-${TASK.id}` })
  expect(spawned.length).toBe(0)
  expect(sent[0]).toMatch(/^\[Workboard task: Look into the 500\] Find why POST \/contact returns 500 on staging\. Work in the orbit-worker checkout \(\/dev\/services\/orbit-worker\)\./)
  expect(sent[0]).toMatch(/Noah asked: The contact form gives a 500 on staging\. \(https:\/\/acme\.slack\.com/)
  expect(sent[0]).toMatch(/Before you start, read the source\..*slack_read_file.*do not guess a format\./s)
  expect(sent[0]).toMatch(/This is the open task task-noah-look-into-the-500/)

  await ui.press({ key: 'loop-task-rev-fix-the-comments-on-1' })
  expect(await ui.find({ type: 'Text', text: /Runs the Fix comments action on #1 in the background/ })).toBeDefined()
  await ui.press({ key: 'loop-run-task-rev-fix-the-comments-on-1' })
  expect(spawned.length).toBe(1)
  expect(spawned[0]?.cwd).toBeUndefined()
  expect(await ui.find({ key: 'card-1' })).toBeDefined()
  expect(sent.length).toBe(1)

  await ui.press({ key: 'tab-now' })
  await ui.input({ key: 'inbox', text: 'chloe wants my release notes in her format' })
  expect(spawned[1]?.prompt).toMatch(/add a loop of kind "task"/)
  expect(spawned[1]?.prompt).toMatch(/"repo": "" \(this repository\) or "orbit-worker"/)
  expect(spawned[1]?.prompt).toMatch(/"prAction" one of "review", "rereview"/)
  await clock.advance(10)
  await $.turn.complete({
    ...done,
    agentId: 'a2',
    answer: `One task.\n\n\`\`\`workboard\n${JSON.stringify({
      loops: [
        {
          action: 'add',
          kind: 'task',
          who: 'Chloe',
          title: 'Write my release notes',
          text: 'Notes in the shared format.',
          run: { label: 'Draft my release notes', mode: 'make', repo: '', prompt: 'Write release notes in the format of the shared doc.', pr: 'not a url', prAction: 'review' },
        },
      ],
    })}\n\`\`\``,
  })
  const kept = store['loops@repo'] as { id: string; run?: { mode: string; pr?: string } }[]
  const made = kept.find(loop => loop.id === 'task-chloe-write-my-release-notes')
  expect(made?.run?.mode).toBe('make')
  expect(made?.run?.pr).toBeUndefined()
  await ui.press({ key: 'tab-loops' })
  await ui.press({ key: 'loop-task-chloe-write-my-release-notes' })
  expect(await ui.find({ type: 'Text', text: /Runs in your main chat · creates a document of yours/ })).toBeDefined()
  await ui.press({ key: 'loop-run-task-chloe-write-my-release-notes' })
  expect(sent[1]).toMatch(/Make the deliverable as a real document of mine.*~\/Documents\/Workboard\/2026-11-13-chloe-write-my-release-notes/s)
  expect(spawned.length).toBe(2)
  await ui.unmount()
})

test('a found card is suggested, can be skipped, and Attach puts the pull request on it', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  const { store, sent, spawned } = engine(on)
  const done = { durationMs: 10, isAborted: false, turnId: 't1', reason: 'answer' } as const
  const PR2 = 'https://github.com/acme/app/pull/2'

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(200)
  await $.tool.call({
    tool: 'mcp__workboard__trello',
    action: 'save',
    cards: [
      { number: 12, title: 'First card', list: 'Working on', url: 'https://trello.com/c/a', prs: ['https://github.com/acme/app/pull/1'] },
      { number: 15, title: 'Fix the 500', list: 'Working on', url: 'https://trello.com/c/abc123/15-fix-the-500', prs: [] },
    ],
  } as never)
  const matchAnswer = (agentId: string) =>
    $.turn.complete({
      ...done,
      agentId,
      answer: `#2 → 15.\n\n\`\`\`workboard\n${JSON.stringify({
        matches: [{ pr: PR2, card: 15, cardUrl: 'https://trello.com/c/abc123/15-fix-the-500', cardTitle: 'Fix the 500', sure: 'medium', why: 'same fix' }],
      })}\n\`\`\``,
    })

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'tab-trello' })
  await ui.press({ key: 'trello-find' })
  await clock.advance(10)
  await matchAnswer('a1')
  expect(await ui.find({ type: 'Text', text: /SUGGESTED CARDS · 1/ })).toBeDefined()
  expect(await ui.find({ key: 'trello-find' })).toBeUndefined()
  expect((await ui.find({ key: 'job-text-trello-find' }))?.props.text).toMatch(/1 card match to confirm in Trello/)
  await ui.press({ key: 'trello-skip-2' })
  expect(await ui.find({ type: 'Text', text: /SUGGESTED CARDS/ })).toBeUndefined()
  expect(await ui.find({ key: 'trello-find' })).toBeDefined()

  await ui.press({ key: 'trello-find' })
  await clock.advance(10)
  await matchAnswer('a2')
  expect((await ui.find({ key: 'trello-attach-2' }))?.text).toBe('Attach to 15')
  await ui.press({ key: 'trello-attach-2' })
  expect(spawned[2]?.prompt).toMatch(/I confirmed this in the Workboard: attach each pull request/)
  expect(spawned[2]?.prompt).toMatch(/pull request https:\/\/github.com\/acme\/app\/pull\/2 → card 15 "Fix the 500" .*card id for the API: abc123/)
  expect(spawned[2]?.prompt).toMatch(/POST \/1\/cards\/<card id>\/attachments/)
  await clock.advance(10)
  await $.turn.complete({
    ...done,
    agentId: 'a3',
    answer: `#2 attached to 15.\n\n\`\`\`workboard\n${JSON.stringify({ attached: [{ pr: PR2, card: 15 }] })}\n\`\`\``,
  })
  const saved = store['trello@repo'] as { cards: { number: number; prs: string[] }[]; matches: unknown[] }
  expect(saved.cards.find(card => card.number === 15)?.prs).toEqual([PR2])
  expect(saved.matches).toEqual([])
  expect(await ui.find({ type: 'Text', text: /SUGGESTED CARDS/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /↳ PR #2/ })).toBeDefined()
  await ui.press({ key: 'tab-prs' })
  expect(await ui.find({ type: 'Text', text: /card 15 · Working on/ })).toBeDefined()
  expect(sent.length).toBe(0)
  await ui.unmount()
})

test('a hand-back report is the answer: an empty last turn waits for it, and its block is applied', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  const { store } = engine(on, scoped({ loops: [WAITING] }))
  slack(on)
  on('agent.report', (_, e) => ({ text: e.text }))
  const done = { durationMs: 10, isAborted: false, turnId: 't1', reason: 'answer' } as const
  const report = { subagentType: 'general-purpose', provider: { plugin: 'engine', tier: 'core' }, status: 'completed' } as const

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(200)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'tab-loops' })
  await ui.press({ key: 'loops-replies' })
  await clock.advance(10)
  await $.turn.complete({ ...done, agentId: 'a1', answer: '' })
  expect(await ui.find({ type: 'Text', text: /Sync with Slack · running in the background/ })).toBeDefined()

  const answer = `Tomas answered.\n\n\`\`\`workboard\n${JSON.stringify({ loops: [{ action: 'close', id: WAITING.id, note: 'Tomas answered in DM' }] })}\n\`\`\``
  expect((await $.agent.report({ ...report, agentId: 'a1', text: answer } as never)).consumed).toBeDefined()
  expect((store['loops@repo'] as { id: string; closedAt: number }[]).find(loop => loop.id === WAITING.id)?.closedAt).toBe(NOW + 210)
  expect((await ui.find({ key: 'job-text-replies' }))?.props.text).toBe('Tomas answered.\n\n**Workboard:** 1 closed.')

  await ui.press({ key: 'loops-replies' })
  await clock.advance(10)
  await $.agent.report({ ...report, agentId: 'a2', status: 'failed', text: '' } as never)
  expect(await ui.find({ type: 'Text', text: /Sync with Slack failed/ })).toBeDefined()
  await ui.unmount()
})

const SLACK_SERVER = 'slack'
const SEARCH_TOOL = `mcp__${SLACK_SERVER}__slack_search_public_and_private`

function hit(over: { place: string; id: string; from: string; ts: string; link: string; text: string }): string {
  return `Channel: ${over.place} (ID: ${over.id})\nFrom: ${over.from} <x@acme.org> (ID: U0${over.from.toUpperCase()}) \nTime: 2026-11-13 10:00:00 CET\nMessage_ts: ${over.ts}\nPermalink: [link](${over.link})\nText: \n> ${over.text}`
}

function searchAnswer(blocks: string[], cursor = ''): string {
  const body = blocks.map((one, at) => `### Result ${at + 1} of ${blocks.length}\n${one}\n\n---\n\n`).join('')

  return JSON.stringify({
    results: `# Search Results for: q\n\n## Messages (${blocks.length} results)\n${body}`,
    pagination_info: cursor ? `For the next page of results use cursor \`${cursor}\`\n` : 'End of results',
  })
}

type SlackAnswers = {
  search?: (args: Record<string, unknown>) => string
  users?: (query: string) => string
  draft?: () => string
}

function slack(on: On, answers: SlackAnswers = {}, servers: string[] = [SLACK_SERVER]) {
  const calls: { server: string; tool: string; args: Record<string, unknown> }[] = []
  const specs: { name: string; model?: string; effort?: string | number; tools?: readonly string[]; omitClaudeMd?: true; maxTurns?: number; prompt: string }[] = []
  on('tool.list', () => ({
    value: servers.map(server => ({ name: `mcp__${server}__slack_search_public_and_private`, description: 'search', mcp: true })) as never,
  }))
  on('agent.register', (_, e) => {
    specs.push(e)

    return { value: { agent: `workboard:${e.name}` } }
  })
  on('mcp.call', (_, e) => {
    calls.push({ server: e.server, tool: e.tool, args: e.args })
    const text =
      e.tool === 'slack_search_public_and_private'
        ? (answers.search?.(e.args) ?? searchAnswer([]))
        : e.tool === 'slack_search_users'
          ? (answers.users?.(String(e.args.query)) ?? '')
          : e.tool === 'slack_send_message_draft'
            ? (answers.draft?.() ?? '{"channel_link":"https://app.slack.com/client/T1/D1"}')
            : e.tool === 'slack_get_file_upload_url'
              ? '{"upload_url":"https://files.slack.com/upload/v1/AbC123","file_id":"F0FILE12345"}'
              : '{"ok":true}'

    return { value: { content: [{ type: 'text' as const, text }], isError: false } }
  })

  return { calls, specs }
}

const NEVER_POST = /^slack_(send_message|schedule_message)$/

test('a confirmed draft goes into Slack drafts by direct calls, never sent, and falls back to an agent when unsure', async ($, on) => {
  mock.clock(on, { now: NOW })
  const reply = {
    ...DRAFT,
    id: 'draft-priya-reply',
    who: 'Priya',
    title: 'Reply',
    text: 'on it now',
    link: 'https://acme.slack.com/archives/C0CHAN/p1790006289000400?thread_ts=1790006226.000500&cid=C0CHAN',
  }
  const sam = { ...DRAFT, id: 'draft-sam', who: 'Sam', title: 'Sam', text: 'hi sam', link: '' }
  const unknownPlace = { ...DRAFT, id: 'draft-place', who: 'Lea', title: 'Place', text: 'ok', link: 'https://acme.slack.com/archives/C0GRP/p1790005211000300' }
  const withFile = { ...DRAFT, id: 'draft-file', who: 'Lea', title: 'File', text: 'here is the file', link: '', attachment: '~/Docs/a.docx' }
  const { spawned, store, ran } = engine(on, scoped({ loops: [DRAFT, reply, sam, unknownPlace, withFile], 'slack-people': { lea: 'U0LEA' } }))
  let drafted = 0
  const { calls } = slack(on, {
    users: query => (query === 'Noah' ? '1. Noah Smith - U0NOAH - noah@acme.org\n' : '1. Sam A - U0SAMA - a@acme.org\n2. Sam B - U0SAMB - b@acme.org\n'),
    draft: () => ((drafted += 1) === 2 ? 'Error: attached_draft_exists' : '{"channel_link":"https://app.slack.com/client/T1/D1"}'),
  })

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'tab-loops' })
  const send = async (id: string, isOpen = false) => {
    if (!isOpen) await ui.press({ key: `loop-${id}` })
    await ui.press({ key: `loop-send-${id}` })
    await ui.press({ key: `loop-draft-yes-${id}` })
  }
  const draftCalls = () => calls.filter(one => one.tool === 'slack_send_message_draft')

  await send(DRAFT.id)
  expect(calls.filter(one => one.tool === 'slack_search_users').length).toBe(1)
  expect(draftCalls()[0]?.args).toEqual({ channel_id: 'U0NOAH', message: DRAFT.text })
  expect((store['slack-people@repo'] as Record<string, string>).noah).toBe('U0NOAH')
  expect((await ui.find({ key: `job-text-loop-${DRAFT.id}` }))?.props.text).toMatch(/in your Slack drafts in your DM with Noah\. Send it from Slack\.\n\nhttps:\/\/app\.slack\.com\/client\/T1\/D1/)

  await send(DRAFT.id, true)
  expect(calls.filter(one => one.tool === 'slack_search_users').length).toBe(1)
  expect(draftCalls().length).toBe(2)
  expect((await ui.find({ key: `job-text-loop-${DRAFT.id}` }))?.props.text).toMatch(/A draft is already waiting in that Slack conversation/)

  await send(reply.id)
  expect(draftCalls()[2]?.args).toEqual({ channel_id: 'C0CHAN', message: 'on it now', thread_ts: '1790006226.000500' })

  await send(withFile.id)
  const complete = calls.find(one => one.tool === 'slack_complete_file_upload')
  expect(complete?.args).toEqual({ file_id: 'F0FILE12345', title: 'a.docx' })
  expect(ran.some(argv => argv.includes('https://files.slack.com/upload/v1/AbC123') && argv.includes('~/Docs/a.docx'))).toBe(true)
  expect(draftCalls()[3]?.args).toEqual({ channel_id: 'U0LEA', message: 'here is the file', file_ids: ['F0FILE12345'] })
  expect(calls.filter(one => one.tool === 'slack_get_file_upload_url').length).toBe(1)
  expect(spawned.length).toBe(0)

  await send(sam.id)
  expect(spawned.length).toBe(1)
  expect(spawned[0]?.prompt).toMatch(/slack_send_message_draft/)
  expect(spawned[0]?.prompt).toMatch(/in my direct message with Sam/)

  await send(unknownPlace.id)
  expect(spawned.length).toBe(2)
  expect(spawned[1]?.prompt).toMatch(/in the conversation of the Slack message at https:\/\/acme\.slack\.com\/archives\/C0GRP/)
  expect(draftCalls().length).toBe(4)
  expect(calls.some(one => NEVER_POST.test(one.tool))).toBe(false)
  expect(calls.some(one => one.tool === 'slack_complete_file_upload' && 'channel_id' in one.args)).toBe(false)
  await ui.unmount()
})

test('a Slack sync reads the pre-check pages, runs as the cheap sync agent, and moves the watermark only on success', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  const { spawned, store } = engine(on, scoped({ loops: [DRAFT, WAITING], 'slack-sync': { at: NOW - 30 * 60_000, done: NOW - 30 * 60_000, seen: [] } }))
  on('agent.report', (_, e) => ({ text: e.text }))
  const report = { subagentType: 'workboard:slack-sync', provider: { plugin: 'workboard', tier: 'user' }, status: 'completed' } as const
  const dm = hit({ place: 'DM', id: 'D0TOMAS', from: 'Tomas', ts: '1763027000.000100', link: 'https://acme.slack.com/archives/D0TOMAS/p1763027000000100', text: 'csv is in the drive' })
  const group = hit({ place: 'Group DM', id: 'C0GROUP', from: 'Lea', ts: '1763027100.000200', link: 'https://acme.slack.com/archives/C0GROUP/p1763027100000200', text: 'who has time' })
  const later = hit({ place: '#dev', id: 'C0DEV', from: 'Priya', ts: '1763026000.000300', link: 'https://acme.slack.com/archives/C0DEV/p1763026000000300', text: 'page two message' })
  const mine = hit({ place: 'DM', id: 'D0NOAH', from: 'Me', ts: '1763020000.000400', link: 'https://acme.slack.com/archives/D0NOAH/p1763020000000400', text: 'added a test' })
  const searches: Record<string, unknown>[] = []
  const { calls, specs } = slack(on, {
    search: args => {
      searches.push(args)
      if (args.query === 'to:me') return searchAnswer([dm])
      if (String(args.query).startsWith('-from:')) return args.cursor ? searchAnswer([later]) : searchAnswer([group], 'PAGE2')
      if (String(args.query).startsWith('from:')) return searchAnswer([mine])

      return searchAnswer([])
    },
  })

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(200)
  expect(specs[0]).toMatchObject({ name: 'slack-sync', model: 'sonnet', effort: 'low', omitClaudeMd: true, maxTurns: 6 })
  expect(specs[0]?.tools).toEqual([SEARCH_TOOL, `mcp__${SLACK_SERVER}__slack_read_thread`, 'ToolSearch'])

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'tab-loops' })
  await ui.press({ key: 'loops-replies' })
  const prompt = spawned[0]?.prompt ?? ''
  expect(spawned.map(one => [one.subagentType, one.model])).toEqual([['workboard:slack-sync', undefined]])
  expect(prompt).toMatch(/The Workboard already searched Slack for you/)
  expect(prompt).toMatch(/Message_ts: 1763027000\.000100/)
  expect(prompt).toMatch(/Message_ts: 1763027100\.000200/)
  expect(prompt).toMatch(/page two message/)
  expect(prompt).toMatch(/added a test/)
  expect(prompt).toMatch(/My pull requests:\n- #1 A change/)
  expect(prompt).not.toMatch(/ToolSearch|gh pr list|gh pr view/)
  expect(searches.every(one => one.response_format === 'detailed' && one.limit === 20)).toBe(true)
  const mineSearch = searches.find(one => String(one.query).startsWith('from:'))
  expect(Number(mineSearch?.after)).toBe(Math.floor((WAITING.createdAt - 60 * 60_000) / 1000))
  expect(calls.some(one => NEVER_POST.test(one.tool))).toBe(false)

  await clock.advance(10)
  await $.agent.report({ ...report, agentId: 'a1', status: 'failed', text: '' } as never)
  expect((store['slack-sync@repo'] as { done: number }).done).toBe(NOW - 30 * 60_000)

  await ui.press({ key: 'loops-replies' })
  await clock.advance(10)
  const answer = 'Nothing new.\n\n```workboard\n{"loops": []}\n```'
  await $.agent.report({ ...report, agentId: 'a2', text: answer } as never)
  expect((store['slack-sync@repo'] as { done: number }).done).toBe(NOW + 210 - 5 * 60_000)
  expect(store['slack-places@repo']).toMatchObject({ D0TOMAS: 'dm', C0GROUP: 'group', C0DEV: 'channel' })
  await ui.unmount()
})

test('a new DM wakes the minute pre-check, which waits for quiet and then starts one sync from its own pages', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  const { spawned } = engine(on, scoped({ loops: [WAITING], 'slack-sync': { at: NOW - 5 * 60_000, done: NOW - 5 * 60_000, seen: [] } }))
  const dm = hit({ place: 'DM', id: 'D0TOMAS', from: 'Tomas', ts: '1763027000.000100', link: 'https://acme.slack.com/archives/D0TOMAS/p1763027000000100', text: 'can you check the csv' })
  const searches: Record<string, unknown>[] = []
  slack(on, {
    search: args => {
      searches.push(args)

      return args.query === 'to:me' ? searchAnswer([dm]) : searchAnswer([])
    },
  })

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(60_000 + 100)
  expect(spawned.length).toBe(0)
  await clock.advance(2 * 60_000)
  expect(spawned.length).toBe(1)
  expect(spawned[0]?.subagentType).toBe('workboard:slack-sync')
  expect(spawned[0]?.description).toBe('Sync loops with Slack (new message to you)')
  expect(spawned[0]?.prompt).toMatch(/\[to me\]\nChannel: DM \(ID: D0TOMAS\)[\s\S]*can you check the csv/)
  const count = (query: RegExp) => searches.filter(one => query.test(String(one.query))).length
  expect(count(/^to:me$/)).toBe(count(/^-from:/))
  expect(count(/^from:/)).toBe(1)
  await clock.advance(5 * 60_000)
  expect(spawned.length).toBe(1)
})

test('two projects on one store each see, list and write only their own loops and settings', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  const at = { root: '/work/orbit-web' }
  const notes = [{ id: 'n1', vault: '/v', project: 'orbit-web', type: 'fleeting', target: '00-Inbox/n.md', heading: '', title: 'n', at: NOW, state: 'written', outboxId: 'n1' }]
  const { store } = engine(
    on,
    {
      ...scoped({ loops: [DRAFT], guard: { isOn: true, off: ['pytest'] }, voice: { isLint: false, off: [] }, 'slack-people': { noah: 'U1' } }, 'orbit-web'),
      'loops@lumen': [WAITING],
      'vault-notes': notes,
    },
    FIXTURE,
    () => at.root,
  )
  const loops = (input: Record<string, unknown>): Promise<Answer> => $.tool.call({ tool: 'mcp__workboard__loops', ...input } as never)
  const ids = (name: string) => ((store[name] ?? []) as { id: string }[]).map(one => one.id)

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(200)
  expect(String((await loops({ action: 'list' })).result)).not.toMatch(new RegExp(WAITING.id))
  await loops({ action: 'add', kind: 'draft', who: 'Ana', title: 'Orbit only', text: 'k' })
  store['loops@orbit-web'] = [...(store['loops@orbit-web'] as unknown[]), { ...DRAFT, id: 'from-another-orbit-session' }]
  await loops({ action: 'add', kind: 'draft', who: 'Ana', title: 'Orbit two', text: 'k2' })
  expect(ids('loops@orbit-web')).toEqual([DRAFT.id, 'draft-ana-orbit-only', 'from-another-orbit-session', 'draft-ana-orbit-two'])

  at.root = '/work/lumen'
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(200)
  const text = String((await loops({ action: 'list' })).result)
  expect(text).toMatch(new RegExp(`^${WAITING.id} \\|`))
  expect(text).not.toMatch(/orbit|noah/i)
  expect((await loops({ action: 'close', id: DRAFT.id })).deny).toMatch(/No loop has the id/)
  await loops({ action: 'add', kind: 'waiting', who: 'Bo', title: 'Lumen only', text: 'r' })
  expect(ids('loops@lumen')).toEqual([WAITING.id, 'waiting-bo-lumen-only'])
  expect(ids('loops@orbit-web')).toEqual([DRAFT.id, 'draft-ana-orbit-only', 'from-another-orbit-session', 'draft-ana-orbit-two'])
  for (const name of ['guard', 'voice', 'slack-people']) expect(store[`${name}@lumen`]).toBeUndefined()
  expect(store['guard@orbit-web']).toEqual({ isOn: true, off: ['pytest'] })
  expect(store['vault-notes']).toEqual(notes)
  expect(Object.keys(store).filter(name => name.startsWith('vault-notes@'))).toEqual([])
  expect(Object.keys(store).filter(name => !name.includes('@'))).toEqual(['vault-notes'])
})

test('a first session with no settings folder saves a loop and says it is on the defaults', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  mock.env(on, { HOME: '/home/new' })
  mock.store(on)
  const opened: string[] = []
  const toasts: string[] = []
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('tool.register', (_, e) => ({ value: { tool: `mcp__workboard__${e.name}` } }))
  on('ui.open', (_, e) => {
    opened.push(e.id)

    return { value: { isPlaced: true } }
  })
  on('ui.toast', (_, e) => {
    toasts.push(e.text)

    return { value: undefined }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.root', () => ({ value: '/home/new/code/app' }))
  on('fs.read', () => {
    throw new Error('ENOENT')
  })
  on('process.run', () => ({
    value: { exitCode: 1, stdout: '', stderr: 'fatal: not a git repository', isStdoutTruncated: false, isStderrTruncated: false },
  }))

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(200)
  const saved = (await $.tool.call({ tool: 'mcp__workboard__loops', action: 'add', kind: 'draft', who: 'Ana', title: 'First', text: 'hi' } as never)) as Answer
  expect(saved.result).toBe('Saved draft "First" as draft-ana-first.')
  expect(opened).toEqual(['workboard'])
  expect(toasts).toEqual([])

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: /Using the defaults/ })).toBeDefined()
  await ui.press({ key: 'tab-prs' })
  expect(await ui.find({ type: 'Text', text: /This folder is not a GitHub repository/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Refresh failed/ })).toBeUndefined()
  await ui.unmount()
})

test('a refresh problem says how to fix it', () => {
  expect(ghProblem('')).toBeUndefined()
  expect(ghProblem('gh is not installed or not on the PATH')?.text).toMatch(/cli\.github\.com/)
  expect(ghProblem('To get started, please run: gh auth login')?.text).toMatch(/not signed in/)
  expect(ghProblem('fatal: not a git repository')?.isQuiet).toBe(true)
  expect(ghProblem('HTTP 502')).toEqual({ text: 'Refresh failed: HTTP 502', isQuiet: false })
})

test('the home folder comes from the environment wherever the mod is installed', () => {
  setHome('/home/me', undefined)
  expect(claudeDir('/anywhere/workboard')).toBe('/home/me/.claude')
  expect(expandHome('~/Notes', '/anywhere/workboard')).toBe('/home/me/Notes')
  setHome('/home/me', '/etc/settings')
  expect(defaultsPath('/anywhere/workboard')).toBe('/etc/settings/workboard/defaults.json')
  setHome(undefined, undefined)
  expect(claudeDir('/home/me/.claude/plugins/cache/workboard')).toBe('/home/me/.claude')
})

test('the pane stays closed at session start when autoOpen is false', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  const { opened } = engine(on, {}, FIXTURE, '/repo', { ...TEST_CONFIG, autoOpen: false })

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(200)
  expect(opened).toEqual([])
})

const SEVERAL = /^Several Slack connectors are loaded \(acme, kite\)\. Set slackServer in this project's settings/

/** Runs a sync by hand and confirms the Noah draft; what Slack was asked and what the pane said. */
async function slackStops(ui: Mounted<'desktop', 'Pane'>) {
  await ui.press({ key: 'tab-loops' })
  await ui.press({ key: 'loops-replies' })
  const replies = (await ui.find({ key: 'job-text-replies' }))?.props.text
  await ui.press({ key: `loop-${DRAFT.id}` })
  await ui.press({ key: `loop-send-${DRAFT.id}` })
  await ui.press({ key: `loop-draft-yes-${DRAFT.id}` })
  const draft = (await ui.find({ key: `job-text-loop-${DRAFT.id}` }))?.props.text

  return { replies, draft }
}

test('with two Slack servers and none named, nothing is read or drafted and the pane says to set slackServer, once', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  const synced = { at: NOW - 30 * 60_000, done: NOW - 30 * 60_000, seen: [] }
  const { spawned, toasts, store } = engine(on, scoped({ loops: [DRAFT, WAITING], 'slack-sync': synced }))
  const { calls } = slack(on, {}, ['acme', 'kite'])

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(3 * 60_000)
  expect(calls.length).toBe(0)
  expect(spawned.length).toBe(0)
  expect(toasts.filter(one => /Several Slack connectors/.test(one))).toHaveLength(1)
  expect(toasts.find(one => /Several Slack connectors/.test(one))).toMatch(/^Workboard: Several Slack connectors are loaded \(acme, kite\)/)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const { replies, draft } = await slackStops(ui)
  expect(replies).toMatch(SEVERAL)
  expect(draft).toMatch(SEVERAL)
  expect(calls.length).toBe(0)
  expect(spawned.length).toBe(0)
  expect(store['slack-sync@repo']).toEqual(synced)
  await ui.unmount()
})

test('a misspelled slackServer stops Slack with its own message instead of reading another workspace', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  const { spawned, toasts } = engine(on, scoped({ loops: [DRAFT, WAITING] }), FIXTURE, '/repo', { ...TEST_CONFIG, slackServer: 'kit' })
  const { calls } = slack(on, {}, ['kite'])
  const missing = /^slackServer is "kit", but no Slack connector with that name is loaded in this session \(loaded: kite\)/

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(3 * 60_000)
  expect(toasts.filter(one => /slackServer is "kit"/.test(one))).toHaveLength(1)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const { replies, draft } = await slackStops(ui)
  expect(replies).toMatch(missing)
  expect(draft).toMatch(missing)
  expect(calls.length).toBe(0)
  expect(spawned.length).toBe(0)
  await ui.unmount()
})

test('a named second server is the one searched, drafted into and given to the sync agent', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  const { spawned, toasts } = engine(on, scoped({ loops: [DRAFT, WAITING] }), FIXTURE, '/repo', { ...TEST_CONFIG, slackServer: 'kite' })
  const { calls, specs } = slack(on, { users: () => '1. Noah Smith - U0NOAH - noah@acme.org\n' }, ['acme', 'kite'])

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(200)
  expect(specs[0]?.tools).toEqual(['mcp__kite__slack_search_public_and_private', 'mcp__kite__slack_read_thread', 'ToolSearch'])

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const { draft } = await slackStops(ui)
  expect(draft).toMatch(/in your Slack drafts in your DM with Noah/)
  expect(calls.length).toBeGreaterThan(0)
  expect(calls.every(one => one.server === 'kite')).toBe(true)
  expect(spawned).toHaveLength(1)
  expect(spawned[0]?.prompt).not.toMatch(/mcp__acme__/)
  expect(toasts.some(one => /Slack connector/.test(one))).toBe(false)
  await ui.unmount()
})
