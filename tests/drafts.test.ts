import { expect, test } from 'claude-code/testing'
import { actionsFor, approvePrompt, postPrompt } from '../hooks/actions'
import { classify, parseGh, queryFor, searchesFor } from '../hooks/map'

import { has, mergeRaw, setConfig, toConfig } from '../hooks/config'
import { guessMatches, matchesOf, toMatches } from '../hooks/trello'
import { addLoop, toInput } from '../hooks/loops'
import { isOnePerson, oneUser, parseHits, parseUsers, pickSlackServer, slackServersOf, targetOf } from '../hooks/slack'
import { applyAnswer, draftsOf, meetingsPrompt, nudgePrompt, quotesOf, slackDraftPrompt, sweep, SYNC_NEW_MOST, syncPrompt, taskPrompt } from '../hooks/smart'

test('a result gives each saved draft and each quoted message on its own', async () => {
  const block = '```workboard\n{"loops": [{"action": "add", "kind": "draft", "who": "Noah", "title": "t", "text": "hey noah, still on?"}, {"action": "add", "kind": "waiting", "who": "Tomas", "title": "w", "text": "owed"}]}\n```'
  const answer = `Draft for Noah:\n\n> hey noah, still on?\n\nAnd for Priya:\n\n> priya can u update 4062\n> to main\n\n${block}`
  expect(draftsOf(answer)).toEqual([
    { who: 'Noah', text: 'hey noah, still on?' },
    { who: '', text: 'priya can u update 4062\nto main' },
  ])
  expect(draftsOf('No drafts here, only **text**.')).toEqual([])
  expect(quotesOf('> ok')).toEqual([])
  expect(draftsOf('```workboard\nnot json\n```\n\n> a quoted message here')).toEqual([
    { who: '', text: 'a quoted message here' },
  ])
})

test('pulling meetings keeps to Orbit work and skips side projects', async () => {
  setConfig(
    toConfig({
      meetings: { about: 'Orbit', signs: ['Orbit'], people: ['Noah'], notThese: ['Harbor', 'Kite.app', 'Fernlab', 'Tiny Studio'] },
    }),
  )
  const prompt = meetingsPrompt([])
  expect(prompt).toMatch(/Use only meetings about my Orbit work/)
  expect(prompt).toMatch(/Harbor, Kite\.app, Fernlab, Tiny Studio are not Orbit/)
  expect(prompt).toMatch(/When unsure, skip it/)
  expect(prompt).toMatch(/one naming the meetings skipped/)
})

test('a Slack sync closes with a note and asks for drafts already said and answers given', async () => {
  const loops = [
    { id: 'd1', kind: 'draft' as const, title: 'update', who: 'Priya', text: 'update 4062', link: '', note: '', createdAt: 1, closedAt: 0 },
    { id: 'w1', kind: 'waiting' as const, title: 'csv', who: 'Tomas', text: 'the CSV', link: '', note: '', createdAt: 1, closedAt: 0 },
  ]
  const prompt = syncPrompt(loops, 0)
  expect(prompt).toMatch(/already told that person the same thing/)
  expect(prompt).toMatch(/send, react, draft, schedule or edit nothing/)
  expect(prompt).toMatch(/d1 \| Priya/)
  expect(prompt).toMatch(/w1 \| Tomas/)
  const answer = 'd1 closed\n\n```workboard\n{"loops": [{"action": "close", "id": "d1", "note": "you told Priya in DM, 14:02"}]}\n```'
  const applied = applyAnswer(answer, loops, 50)
  expect(applied.closed).toBe(1)
  expect(applied.loops.find(one => one.id === 'd1')).toMatchObject({ closedAt: 50, note: 'you told Priya in DM, 14:02' })
  expect(applied.loops.find(one => one.id === 'w1')?.closedAt).toBe(0)
})

test('a draft about a merged PR closes itself, and a Slack reply draft goes where the message came from', async () => {
  const link = 'https://github.com/acme/app/pull/4108'
  const draft = { id: 'd2', kind: 'draft' as const, title: '4108 done', who: 'Release thread', text: 'done', link, note: '', createdAt: 1, closedAt: 0 }
  const swept = sweep([draft], [], { [link]: { state: 'MERGED', checkedAt: 2 } }, 9)
  expect(swept.closed[0]?.note).toBe('Closed itself: #4108 was merged, nothing to send.')
  const reply = { ...draft, id: 'r1', who: 'Priya', link: 'https://orbit.slack.com/archives/D123/p1700000000000100' }
  expect(slackDraftPrompt(reply)).toMatch(/in the conversation of the Slack message at https:\/\/orbit\.slack\.com/)
  expect(slackDraftPrompt({ ...reply, link: '' })).toMatch(/in my direct message with Priya/)
  expect(syncPrompt([], 0)).toMatch(/Messages that need my reply: since the last 24 hours/)
})

test('a Slack draft is put in my drafts, not sent, and keeps the loop open', async () => {
  const loop = { id: 'd9', kind: 'draft' as const, title: 't', who: 'Lea', text: 'oke', link: '', note: '', createdAt: 1, closedAt: 0 }
  const prompt = slackDraftPrompt(loop)
  expect(prompt).toMatch(/slack_send_message_draft/)
  expect(prompt).toMatch(/Do not send it/)
  expect(prompt).toMatch(/Keep the loop open/)
  expect(prompt).toMatch(/Message:\noke$/)
})

test('every draft prompt checks the facts first and carries the project facts', async () => {
  setConfig(toConfig({ context: ['- feat/atlas needs Node 22'] }))
  const loop = { id: 'w1', kind: 'waiting' as const, title: 't', who: 'Noah', text: 'x', link: '', note: '', createdAt: 1, closedAt: 0 }
  const nudge = nudgePrompt(loop)
  expect(nudge).toMatch(/Facts first, before writing any message/)
  expect(nudge).toMatch(/gh pr view <n>/)
  expect(nudge).toMatch(/Project facts:\n- feat\/atlas needs Node 22/)
  const sync = syncPrompt([loop], 0)
  expect(sync).not.toMatch(/Facts first|gh pr view|gh pr list/)
  expect(sync).toMatch(/Project facts:\n- feat\/atlas needs Node 22/)
  expect(sync).toMatch(/leave out what you cannot confirm/)
})

test('Slack sync drafts only replies that are waiting on me, never group chatter', async () => {
  const prompt = syncPrompt([], 0)
  expect(prompt).toMatch(/clearly waiting on a reply from me in particular/)
  expect(prompt).toMatch(/Do not draft for: questions to the group or to everyone \("how is everyone"/)
  expect(prompt).toMatch(/When unsure whether I need to reply, do not add a draft/)
  expect(prompt).toMatch(/What I am working on is in "My pull requests"/)
  expect(prompt).toMatch(/add a task only when a DM to me or a message that names or @-mentions me/)
  expect(prompt).toMatch(new RegExp(`at most ${SYNC_NEW_MOST} new loops in one sync`))
})

test('one Slack sync adds at most a few new loops, but updates and closes are never capped', async () => {
  const open = { id: 'd1', kind: 'draft' as const, title: 't', who: 'Noah', text: 'old', link: '', note: '', createdAt: 1, closedAt: 0 }
  const adds = Array.from({ length: SYNC_NEW_MOST + 2 }, (_, i) => ({ action: 'add', kind: 'draft', id: `n${i}`, who: 'Lea', title: `q${i}`, text: 'hi' }))
  const answer = `\`\`\`workboard\n${JSON.stringify({ loops: [{ action: 'add', kind: 'draft', id: 'd1', who: 'Noah', title: 't', text: 'new' }, ...adds] })}\n\`\`\``
  const capped = applyAnswer(answer, [open], 5, SYNC_NEW_MOST)
  expect(capped.loops.filter(one => one.id.startsWith('n'))).toHaveLength(SYNC_NEW_MOST)
  expect(capped.skipped).toBe(2)
  expect(capped.loops.find(one => one.id === 'd1')?.text).toBe('new')
  expect(applyAnswer(answer, [open], 5).skipped).toBe(0)
})

test('a draft PR pushed to after my review asks for a re-review, with the button to run it', async () => {
  const base = {
    repo: 'acme/app', number: 4118, title: 't', url: 'https://github.com/acme/app/pull/4118', author: 'noah',
    isDraft: true, base: 'feat/atlas', head: 'h', mergeable: 'MERGEABLE', decision: 'CHANGES_REQUESTED', ci: 'SUCCESS',
    committedAt: '2026-11-17T14:20:00Z', updatedAt: '2026-11-17T14:20:00Z', requested: [], unresolved: 0,
    reviews: [{ login: 'me', state: 'CHANGES_REQUESTED', at: '2026-11-17T12:48:00Z' }],
  }
  const item = classify(base as never, 'me', Date.parse('2026-11-17T15:00:00Z'), 'acme/app')
  expect(item.label).toBe('Updated since your review')
  expect(item.ball).toBe('you')
  expect(item.chips).toContain('draft')
  const acts = actionsFor(item)
  expect(acts[0]?.label).toBe('Re-review')
  expect(acts[0]?.prompt).toMatch(/each of my earlier comments/)
  const quiet = classify({ ...base, committedAt: '2026-11-17T12:00:00Z' } as never, 'me', Date.parse('2026-11-17T15:00:00Z'), 'acme/app')
  expect(quiet.label).toBe('Draft, waiting on noah')
  expect(actionsFor(quiet).map(one => one.label)).toContain('Review')
})

test('any PR whose review threads I opened were answered or fixed asks for a re-review, approved or not', async () => {
  const at = Date.parse('2026-11-17T15:00:00Z')
  const base = {
    repo: 'acme/app', number: 7, title: 't', url: 'https://github.com/acme/app/pull/7', author: 'marcus',
    isDraft: false, base: 'develop', head: 'h', mergeable: 'MERGEABLE', decision: 'APPROVED', ci: 'SUCCESS',
    committedAt: '2026-11-17T10:00:00Z', updatedAt: '2026-11-17T14:00:00Z', requested: [], unresolved: 0,
    reviews: [{ login: 'me', state: 'APPROVED', at: '2026-11-17T11:00:00Z' }],
    threads: [{ by: 'me', resolved: false, lastBy: 'marcus', lastAt: '2026-11-17T13:00:00Z' }],
  }
  const replied = classify(base as never, 'me', at, 'acme/app')
  expect(replied.label).toBe('Your comments were answered')
  expect(replied.chips).toContain('1 of your thread answered')
  expect(actionsFor(replied)[0]?.label).toBe('Re-review')

  const resolvedWithCommits = classify(
    { ...base, committedAt: '2026-11-17T12:00:00Z', threads: [{ by: 'me', resolved: true, lastBy: 'me', lastAt: '2026-11-17T10:30:00Z' }] } as never,
    'me', at, 'acme/app',
  )
  expect(resolvedWithCommits.label).toBe('Your comments were answered')

  const afterMyReReview = classify(
    { ...base, reviews: [{ login: 'me', state: 'APPROVED', at: '2026-11-17T14:30:00Z' }] } as never,
    'me', at, 'acme/app',
  )
  expect(afterMyReReview.label).toBe('You approved, waiting on marcus')
})

test('a watched base branch brings in teammates’ PRs nobody asked me about, marked when they need a reviewer', async () => {
  expect(searchesFor(['acme/app'], ['feat/atlas'])).toContain('qw0=is:pr is:open repo:acme/app base:feat/atlas -author:@me')
  expect(searchesFor(['acme/app'])).toHaveLength(3)
  expect(queryFor(1)).toMatch(/\$qw0:String!/)
  expect(queryFor(1)).toMatch(/watched0:search\(query:\$qw0/)
  expect(queryFor(0)).not.toMatch(/qw0/)
  const at = Date.parse('2026-11-17T15:00:00Z')
  const pr = {
    repo: 'acme/app', number: 4125, title: 't', url: 'https://github.com/acme/app/pull/4125', author: 'priya',
    isDraft: false, base: 'feat/atlas', head: 'h', mergeable: 'MERGEABLE', decision: '', ci: 'SUCCESS',
    committedAt: '2026-11-17T14:00:00Z', updatedAt: '2026-11-17T14:40:00Z', requested: [], unresolved: 0, reviews: [],
  }
  const item = classify(pr as never, 'me', at, 'acme/app')
  expect(item.label).toBe('Needs a reviewer')
  expect(actionsFor(item).map(one => one.label)).toContain('Review')
  const body = JSON.stringify({ data: { viewer: { login: 'me' }, authored: { nodes: [] }, reviewed: { nodes: [] }, requested: { nodes: [] }, watched0: { nodes: [{ number: 4125, title: 't', url: 'https://github.com/acme/app/pull/4125', author: { login: 'priya' }, repository: { nameWithOwner: 'acme/app' }, baseRefName: 'feat/atlas' }] } } })
  expect(parseGh(body, at, 'acme/app').prs.map(one => one.number)).toEqual([4125])
})

test('approving: alone with no comment, or as the event of the posted review', async () => {
  const pr = {
    repo: 'acme/app', number: 4118, title: 't', url: 'https://github.com/acme/app/pull/4118', author: 'noah',
    isDraft: false, base: 'feat/atlas', head: 'h', mergeable: 'MERGEABLE', decision: '', ci: 'SUCCESS',
    committedAt: '2026-11-17T14:00:00Z', updatedAt: '2026-11-17T14:40:00Z', requested: [], unresolved: 0, reviews: [],
  }
  const item = classify(pr as never, 'me', Date.parse('2026-11-17T15:00:00Z'), 'acme/app')
  const alone = approvePrompt(item)
  expect(alone).toMatch(/gh pr review 4118 --approve/)
  expect(alone).toMatch(/do not merge, comment or resolve anything/)
  const withComments = postPrompt(item, 'review', '> looks good', 'APPROVE')
  expect(withComments).toMatch(/ONE GitHub review with event APPROVE/)
  expect(withComments).toMatch(/This review approves the PR/)
  expect(withComments).not.toMatch(/Never approve/)
  expect(postPrompt(item, 'review', '> x', 'COMMENT')).toMatch(/Never approve, merge or resolve anything/)
  expect(withComments).toMatch(/placeholder such as <your answer>/)
  expect(alone).toMatch(/one Slack draft for me to send noah so they know: I approved #4118/)
  // A home repo named in the settings and checked out elsewhere: approve names the repo and the checkout
  setConfig(toConfig({ homeRepo: 'acme/app', checkouts: { app: '/x/app' } }))
  const elsewhere = approvePrompt(item)
  expect(elsewhere).toMatch(/--approve` --repo acme\/app/)
  expect(elsewhere).toMatch(/checked out at \/x\/app/)
  setConfig(toConfig({}))
  expect(alone).toMatch(/```workboard/)
  expect(alone).toMatch(/Never send anything on Slack/)
  expect(withComments).toMatch(/I reviewed and approved #4118/)
  expect(postPrompt(item, 'review', '> x', 'REQUEST_CHANGES')).toMatch(/I left a review on #4118 asking for changes/)
  expect(postPrompt({ ...item, isMine: true }, 'review', '> x', 'COMMENT')).not.toMatch(/Slack draft/)
})

test('a card number in the title or branch is matched at once, and a bad match is dropped', async () => {
  const card = { number: 7185, title: 'Sidebar shows the whole list', list: 'Working on', url: 'https://trello.com/c/abc/7185', prs: [] }
  const other = { number: 7200, title: 'Other', list: 'Working on', url: 'https://trello.com/c/x/7200', prs: [] }
  const base = { repo: 'acme/app', author: 'me', isDraft: false, base: 'main', mergeable: '', decision: '', ci: '', committedAt: '', updatedAt: '', reviews: [], requested: [], unresolved: 0 }
  const byBranch = { ...base, number: 9, title: 'Sidebar fix', url: 'https://github.com/acme/app/pull/9', head: 'fix/7185-sidebar' }
  const byTitle = { ...base, number: 10, title: '[7200] Other thing', url: 'https://github.com/acme/app/pull/10', head: 'feat/x' }
  const none = { ...base, number: 11, title: 'No card', url: 'https://github.com/acme/app/pull/11', head: 'feat/y-2' }
  const trello = { fetchedAt: 1, cards: [card, other] }
  expect(guessMatches(trello, [byBranch, byTitle, none]).map(one => [one.pr, one.card, one.why])).toEqual([
    ['https://github.com/acme/app/pull/9', 7185, 'the branch name names card 7185'],
    ['https://github.com/acme/app/pull/10', 7200, 'the title names card 7200'],
  ])
  const asked = { ...trello, matches: toMatches([{ pr: 'https://github.com/acme/app/pull/9', card: 7200, sure: 'low' }]) }
  expect(matchesOf(asked, [byBranch]).map(one => one.card)).toEqual([7200])
  expect(toMatches([{ pr: 'not a url', card: 1 }, { pr: 'https://github.com/acme/app/pull/1', card: 'x' }])).toEqual([])
})

test('a task keeps its run, and a run without a label or prompt is dropped', async () => {
  const task = toInput({ action: 'add', kind: 'task', title: 'Fix it', who: 'Tomas', text: 't', run: { label: 'Fix it', prompt: 'Do the fix.', mode: 'oops', repo: ' app ' } })
  expect(task?.kind).toBe('task')
  expect(task?.run).toEqual({ label: 'Fix it', prompt: 'Do the fix.', mode: 'read', repo: 'app' })
  expect(toInput({ action: 'add', kind: 'task', title: 'Fix it', run: { label: 'Fix it' } })?.run).toBeUndefined()
})

test('a task updated without a run keeps its button', async () => {
  const first = toInput({ kind: 'task', id: 't1', title: 'Fix it', who: 'Tomas', text: 'old', run: { label: 'Fix it', prompt: 'Do it.' } })
  const all = addLoop([], first!, 1)
  const updated = addLoop(all, toInput({ kind: 'task', id: 't1', title: 'Fix it', who: 'Tomas', text: 'new ask' })!, 2)
  expect(updated[0]?.text).toBe('new ask')
  expect(updated[0]?.run?.label).toBe('Fix it')
  expect(updated[0]?.createdAt).toBe(1)
})

test('a draft with a file uploads it privately and puts its link in the Slack draft', async () => {
  const base = { id: 'd1', kind: 'draft' as const, title: 't', who: 'Lea', text: 'here is the summary', link: '', note: '', createdAt: 1, closedAt: 0 }
  const withFile = slackDraftPrompt({ ...base, attachment: '~/Documents/Workboard/x/Summary.docx' })
  expect(withFile).toMatch(/upload it privately: slack_get_file_upload_url .*slack_complete_file_upload with only the file_id and a title, and NO channel_id/s)
  expect(withFile).toMatch(/~\/Documents\/Workboard\/x\/Summary\.docx/)
  expect(slackDraftPrompt({ ...base, attachment: 'https://docs.example.com/d/1' })).toMatch(/Add this link on its own line at the end of the message: https:\/\/docs\.example\.com\/d\/1/)
  expect(slackDraftPrompt(base)).not.toMatch(/upload/)
  const kept = addLoop([], toInput({ kind: 'draft', id: 'd1', title: 't', who: 'Lea', text: 'a', attachment: '/tmp/a.docx' })!, 1)
  expect(addLoop(kept, toInput({ kind: 'draft', id: 'd1', title: 't', who: 'Lea', text: 'b' })!, 2)[0]?.attachment).toBe('/tmp/a.docx')
})

const DETAILED = JSON.stringify({
  results:
    '# Search Results for: q\n\n## Messages (3 results)\n### Result 1 of 3\nChannel: DM (ID: D0EXAMPLE01)\nParticipants: A (ID: U1), B (ID: U2)\nFrom: Alex Rivera <a@orbit.example> (ID: U0EXAMPLE01) \nTime: 2026-09-21 18:20:39 CEST\nMessage_ts: 1790007639.000100\nPermalink: [link](https://orbit.slack.com/archives/D0EXAMPLE01/p1790007639000100)\nText: \n> on it\nContext before: \n- From: Marcus <m@orbit.example> (ID: U0EXAMPLE04) \n  Message_ts: 1790007512.000200\n  > status?\n\n---\n\n### Result 2 of 3\nChannel: Group DM (ID: C0EXAMPLE01)\nFrom: Chloe <c@orbit.example> (ID: U0EXAMPLE02) \nMessage_ts: 1790005211.000300\nPermalink: [link](https://orbit.slack.com/archives/C0EXAMPLE01/p1790005211000300)\nText: \n> yes\n\n---\n\n### Result 3 of 3\nChannel: #general (ID: C0EXAMPLE02)\nFrom: Ruth Calder <ruth@orbit.example> (ID: U0EXAMPLE03) \nMessage_ts: 1790006289.000400\nPermalink: [link](https://orbit.slack.com/archives/C0EXAMPLE02/p1790006289000400?thread_ts=1790006226.000500&cid=C0EXAMPLE02)\nText: \n> if you need access, ask Kim\n\n---\n\n',
  pagination_info: 'For the next page of results use cursor `Q1VSUkVOVF9QQUdFOjI=`\n',
})

test('a detailed Slack search gives each hit its channel, kind of conversation, thread and author', async () => {
  const page = parseHits(DETAILED, 'toMe')
  expect(page.cursor).toBe('Q1VSUkVOVF9QQUdFOjI=')
  expect(page.hits.map(hit => [hit.channel, hit.place, hit.ts, hit.threadTs, hit.fromId])).toEqual([
    ['D0EXAMPLE01', 'dm', '1790007639.000100', '', 'U0EXAMPLE01'],
    ['C0EXAMPLE01', 'group', '1790005211.000300', '', 'U0EXAMPLE02'],
    ['C0EXAMPLE02', 'channel', '1790006289.000400', '1790006226.000500', 'U0EXAMPLE03'],
  ])
  expect(page.hits[0]?.fromName).toBe('Alex Rivera')
  expect(page.hits[0]?.block).toMatch(/^Channel: DM[\s\S]*status\?$/)
  expect(parseHits('{"results":"# Search Results\\n\\nNo results"}', 'mine').hits).toEqual([])
})

test('a draft goes to the thread, the channel message, or the DM itself, and an unknown C id is left to an agent', async () => {
  const places = { C0CHAN: 'channel' as const, C0GROUP: 'group' as const }
  expect(targetOf('https://a.slack.com/archives/C0X/p1790006289000400?thread_ts=1790006226.000500&cid=C0X', {})).toEqual({ channel: 'C0X', threadTs: '1790006226.000500' })
  expect(targetOf('https://a.slack.com/archives/D0DM/p1790007639000100', {})).toEqual({ channel: 'D0DM', threadTs: '' })
  expect(targetOf('https://a.slack.com/archives/C0CHAN/p1790007639000100', places)).toEqual({ channel: 'C0CHAN', threadTs: '1790007639.000100' })
  expect(targetOf('https://a.slack.com/archives/C0GROUP/p1790007639000100', places)).toEqual({ channel: 'C0GROUP', threadTs: '' })
  expect(targetOf('https://a.slack.com/archives/C0NEW/p1790007639000100', places)).toBeUndefined()
  expect(targetOf('https://github.com/acme/app/pull/1', places)).toBeUndefined()
})

test('a name is one Slack user only when the search finds exactly one, and groups are never looked up', async () => {
  const users = parseUsers('{"results":"# Search Results for: Kim\\n\\n## Users (2 results)\\n1. Kim - U0EXAMPLE05 - kim@orbit.example\\n2. Kimber Doe - U0KIMBER - kimber@orbit.example\\n"}')
  expect(users).toEqual([{ name: 'Kim', id: 'U0EXAMPLE05' }, { name: 'Kimber Doe', id: 'U0KIMBER' }])
  expect(oneUser(users, 'kim')).toBe('U0EXAMPLE05')
  expect(oneUser(users, 'Ki')).toBe('')
  expect(oneUser(users.slice(1), 'Kimber')).toBe('U0KIMBER')
  expect(['Lea', 'Noah Smith'].every(isOnePerson)).toBe(true)
  expect(['Release thread', 'Priya i Lea', 'Tomas, Noah', '#dev', 'You', ''].some(isOnePerson)).toBe(false)
})

test('a sync with pre-searched messages works from them and names the exact Slack tools', async () => {
  const loop = { id: 'w1', kind: 'waiting' as const, title: 't', who: 'Noah', text: 'x', link: '', note: '', createdAt: 1, closedAt: 0 }
  const hits = parseHits(DETAILED, 'group').hits
  const prompt = syncPrompt([loop], 0, { hits, search: 'mcp__s__slack_search_public_and_private', thread: 'mcp__s__slack_read_thread' })
  expect(prompt).toMatch(/The Workboard already searched Slack for you/)
  expect(prompt).toMatch(/Open a thread with mcp__s__slack_read_thread only when/)
  expect(prompt).toMatch(/Slack messages:\n\[my groups and channels\]\nChannel: DM/)
  expect(prompt).not.toMatch(/ToolSearch/)
  expect(syncPrompt([loop], 0, { hits: [] })).toMatch(/Slack messages: none in that window\./)
  expect(syncPrompt([loop], 0)).toMatch(/Search Slack with slack_search_public_and_private/)
})

test('the Slack servers are the ones with the search tool, whatever their name', () => {
  expect(
    slackServersOf([
      'mcp__acme__slack_search_public_and_private',
      'mcp__acme__slack_read_thread',
      'mcp__acme__eu__slack_search_public_and_private',
      'mcp__workboard__loops',
      'Bash',
      'mcp____slack_search_public_and_private',
      'slack_search_public_and_private',
      'mcp__kite__slack_search_public',
      'mcp__acme__slack_search_public_and_private',
    ]),
  ).toEqual(['acme', 'acme__eu'])
  expect(slackServersOf([])).toEqual([])
})

test('a project reads the Slack server it names, the only one loaded, or none: never another', () => {
  expect(pickSlackServer(['acme', 'kite'], 'kite')).toEqual({ server: 'kite', problem: '' })
  expect(pickSlackServer(['acme', 'kite'], ' kite ')).toEqual({ server: 'kite', problem: '' })
  expect(pickSlackServer(['acme', 'kite'], 'kit')).toEqual({
    server: '',
    problem:
      'slackServer is "kit", but no Slack connector with that name is loaded in this session (loaded: acme, kite). Fix the name in this project\'s settings or connect it with /mcp. Nothing is read from another workspace.',
  })
  expect(pickSlackServer([], 'kite').problem).toMatch(/\(loaded: none\)/)
  expect(pickSlackServer(['Acme'], 'acme').server).toBe('')
  expect(pickSlackServer(['acme'], 'kite').server).toBe('')
  expect(pickSlackServer(['acme'], '')).toEqual({ server: 'acme', problem: '' })
  expect(pickSlackServer(['acme'], '  ')).toEqual({ server: 'acme', problem: '' })
  expect(pickSlackServer([], '')).toEqual({ server: '', problem: 'No Slack connector in this session.' })
  expect(pickSlackServer(['acme', 'kite'], '')).toEqual({
    server: '',
    problem: 'Several Slack connectors are loaded (acme, kite). Set slackServer in this project\'s settings to the one this project reads.',
  })
  expect(pickSlackServer(['acme__eu', 'kite'], 'acme__eu')).toEqual({ server: 'acme__eu', problem: '' })
})

test('slackServer is read from the settings, trimmed, and is empty by default', () => {
  expect(toConfig({}).slackServer).toBe('')
  expect(toConfig({ slackServer: ' kite ' }).slackServer).toBe('kite')
  expect(toConfig({ slackServer: 7 }).slackServer).toBe('')
  expect(toConfig(mergeRaw({ slackServer: 'acme' }, { slackServer: 'kite' })).slackServer).toBe('kite')
  expect(has('slack', toConfig({ slackUserId: 'U0EXAMPLE01' }))).toBe(true)
})

test('prompts name one server\'s Slack tools when slackServer is set, and read as before when it is not', () => {
  const draft = { id: 'draft-noah', kind: 'draft' as const, who: 'Noah', title: 'Ping', text: 'hey', link: '', note: '', createdAt: 0, closedAt: 0 }
  const task = {
    id: 'task-noah',
    kind: 'task' as const,
    who: 'Noah',
    title: 'Look',
    text: 'look at it',
    link: 'https://acme.slack.com/archives/C1/p1',
    note: '',
    createdAt: 0,
    closedAt: 0,
  }
  const pr = {
    repo: 'acme/app', number: 4118, title: 't', url: 'https://github.com/acme/app/pull/4118', author: 'noah',
    isDraft: false, base: 'main', head: 'h', mergeable: 'MERGEABLE', decision: '', ci: 'SUCCESS',
    committedAt: '2026-11-17T14:00:00Z', updatedAt: '2026-11-17T14:40:00Z', requested: [], unresolved: 0, reviews: [],
  }
  const item = classify(pr as never, 'me', Date.parse('2026-11-17T15:00:00Z'), 'acme/app')

  setConfig(toConfig({}))
  expect(slackDraftPrompt(draft)).toMatch(/find them through ToolSearch, "slack"/)
  expect(slackDraftPrompt(draft)).not.toMatch(/mcp__/)
  expect(approvePrompt(item)).toMatch(/Slack connector tools through ToolSearch, "slack"/)
  expect(taskPrompt(task)).toMatch(/with the Slack connector tools/)
  expect(taskPrompt(task)).toMatch(/slack_read_file/)
  expect(taskPrompt(task)).not.toMatch(/mcp__/)
  expect(syncPrompt([], 0)).toMatch(/Search Slack with slack_search_public_and_private/)

  setConfig(toConfig({ slackServer: 'kite' }))
  expect(slackDraftPrompt(draft)).toMatch(/mcp__kite__slack_send_message_draft/)
  expect(slackDraftPrompt(draft)).toMatch(/Use only tools whose names start with mcp__kite__slack_/)
  expect(slackDraftPrompt(draft)).not.toMatch(/ToolSearch, "slack"/)
  const withFile = slackDraftPrompt({ ...draft, attachment: '~/Docs/a.docx' })
  expect(withFile).toMatch(/mcp__kite__slack_get_file_upload_url/)
  expect(withFile).toMatch(/mcp__kite__slack_complete_file_upload/)
  expect(approvePrompt(item)).toMatch(/names start with mcp__kite__slack_/)
  expect(postPrompt(item, 'review', '> d', 'COMMENT')).toMatch(/names start with mcp__kite__slack_/)
  expect(approvePrompt(item)).toMatch(/save nothing\. If those tools are not there, save nothing and say so\. Never send/)
  expect(taskPrompt(task)).toMatch(/mcp__kite__slack_read_file/)
  expect(taskPrompt(task)).toMatch(/use no other Slack connector/)
  expect(syncPrompt([], 0)).toMatch(/mcp__kite__slack_search_public_and_private/)
  expect(syncPrompt([], 0, { search: 'mcp__acme__slack_search_public_and_private' })).toMatch(/Search Slack with mcp__acme__slack_search_public_and_private/)
  expect(slackDraftPrompt(draft, 'acme')).toMatch(/mcp__acme__slack_send_message_draft/)
  setConfig(toConfig({}))
})
