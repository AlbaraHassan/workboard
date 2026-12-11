import { expect, test } from 'claude-code/testing'

import { bodyFiles, consentOf, findingsOf, isSlackPost, slackFindings, toSettings } from '../hooks/guard'

const STRICT = { isStrict: true, checkHint: 'Run the check.' }
const LOOSE = { isStrict: false, checkHint: '' }

function verdict(command: string, place = STRICT): string {
  const first = findingsOf(command, place)[0]

  return first ? `${first.decision}:${first.rule}` : 'pass'
}

test('a command that only reads is never asked about or stopped', async () => {
  const reads = [
    'git log --grep=commit --oneline',
    'git -C /repo status --porcelain',
    'git merge-base origin/a origin/b',
    'git merge-tree --write-tree a b',
    'git commit --dry-run -m x',
    'git push --dry-run origin x',
    'git merge --abort',
    'git log --grep="x; git push"',
    'echo "git push origin main"',
    'gh pr view 12 --json state',
    'gh pr list --author @me',
    'gh pr checkout 12',
    "gh api graphql -f query='query { viewer { login } }' -f from=2026-11-14T00:00:00Z",
    'gh api repos/a/b/pulls/1/comments',
    'api/.venv/bin/python /mods/workboard/scripts/check.py --json app/tests/test_a.py',
    'grep -c KEY api/.env',
    'cut -d= -f1 api/.env',
    'cat api/.env.example',
    'black app/services/a.py app/models/b.py',
    'black --check app',
    'az webapp list --query "[].name"',
    'az webapp config appsettings list --name x',
    'az account set --subscription dev',
    'cd api && ls 2>&1 | head -5',
  ]
  for (const command of reads) expect(`${command} => ${verdict(command)}`).toBe(`${command} => pass`)
})

test('a commit, a push, a merge and a GitHub post are asked about', async () => {
  const asks: [string, string][] = [
    ['git commit -m "fix: a thing"', 'ask:git'],
    ['cd api && git -C /repo push origin feat/x', 'ask:git'],
    ['FOO=1 git commit -am x', 'ask:git'],
    ['(cd /repo && git push)', 'ask:git'],
    ['git merge origin/develop', 'ask:git'],
    ['gh pr merge 5 --squash', 'ask:git'],
    ['gh pr review 4102 --approve --body-file /tmp/review.md', 'ask:post'],
    ['gh -R acme/app pr comment 3 -b "looks good"', 'ask:post'],
    ['gh pr create --title x --body y', 'ask:post'],
    ['gh api -X POST repos/a/b/issues/1/comments -f body=hi', 'ask:post'],
    ['gh api repos/a/b/issues/1/comments -f body=hi', 'ask:post'],
    ["gh api graphql -f query='mutation { addComment(input: {}) { clientMutationId } }'", 'ask:post'],
    ['git commit -m "docs: update CLAUDE.md and .claude/skills"', 'ask:git'],
    ['git commit -m "fix: the AI search box keeps its last query"', 'ask:git'],
  ]
  for (const [command, want] of asks) expect(`${command} => ${verdict(command)}`).toBe(`${command} => ${want}`)
  const both = findingsOf('git add -A && git commit -m x && git push', STRICT)
  expect(both.map(one => one.kind)).toEqual(['commit', 'push'])
})

test('pytest, black on a folder, cloud changes, .env dumps and AI mentions are stopped', async () => {
  const stops: [string, string][] = [
    ['pytest app/tests -k login', 'deny:pytest'],
    ['cd api && PYTHONPATH=$(pwd) pytest', 'deny:pytest'],
    ['api/.venv/bin/python -m pytest app/tests', 'deny:pytest'],
    ['uv run pytest -q', 'deny:pytest'],
    ['black .', 'deny:black'],
    ['cd api && black app && ruff check --fix app/a.py', 'deny:black'],
    ['python -m black app/services', 'deny:black'],
    ['az webapp config appsettings set --name x --settings A=1', 'deny:cloud'],
    ['az functionapp restart --name my-app', 'deny:cloud'],
    ['az rest --method post --url https://management.azure.com/x', 'deny:cloud'],
    ['func azure functionapp publish my-app', 'deny:cloud'],
    ['cat api/.env', 'deny:env'],
    ['grep STRIPE api/.env', 'deny:env'],
    ['head -3 front-end/.env.local', 'deny:env'],
    ['git commit -m "fix: a thing\n\nCo-Authored-By: Claude <noreply@anthropic.com>"', 'deny:mention'],
    ["git commit -m \"$(cat <<'EOF'\nfix: a thing\n\nGenerated with Claude Code\nEOF\n)\"", 'deny:mention'],
    ['gh pr create --title x --body "Written with Claude"', 'deny:mention'],
    ['git commit -m "fix: a thing, paired with Claude."', 'deny:mention'],
  ]
  for (const [command, want] of stops) expect(`${command} => ${verdict(command)}`).toBe(`${command} => ${want}`)
  expect(verdict('pytest app/tests', LOOSE)).toBe('pass')
  expect(verdict('black .', LOOSE)).toBe('pass')
  expect(verdict("git commit -m \"$(cat <<'EOF'\nfix: later we push this\nEOF\n)\"")).toBe('ask:git')
  expect(bodyFiles('gh pr review 1 --approve --body-file /tmp/r.md && git commit -F msg.txt')).toEqual([
    '/tmp/r.md',
    'msg.txt',
  ])
  expect(bodyFiles('gh api repos/a/b/pulls/1/reviews --input /tmp/review.json')).toEqual(['/tmp/review.json'])
})

test('only a plain request in the user’s own words counts as a yes', async () => {
  expect(consentOf('commit and push')).toEqual(['commit', 'push'])
  expect(consentOf('post it')).toEqual(['post'])
  expect(consentOf('i told you to post it yourself')).toEqual(['post'])
  expect(consentOf('merge develop into this branch and fix the conflicts')).toEqual(['merge'])
  expect(consentOf('fix all plz. then commit this')).toEqual(['commit'])
  expect(consentOf('fix all plz')).toEqual([])
  expect(consentOf('please do not commit and push without asking')).toEqual([])
  expect(consentOf('should we commit?')).toEqual([])
  expect(consentOf('ok push it but never merge')).toEqual([])
  expect(consentOf('yes')).toEqual([])
  for (const mention of [
    'run the merge check on 4055 and 4102',
    'draft a reply to Noah',
    'fix the review comment',
    'make a short review of PR #4102',
    'what is in the last commit',
    'the push failed',
    'the commit and push went fine',
    'commit message looks wrong',
    'merge conflicts are back',
    'the plan is to merge next week',
  ]) {
    expect(`${mention} => ${consentOf(mention).join(',')}`).toBe(`${mention} => `)
  }
  expect(consentOf('ok then just push')).toEqual(['push'])
  expect(consentOf('approve the pr')).toEqual(['post'])
  expect(consentOf('fix that, commit, then push to origin')).toEqual(['commit', 'push'])
  expect(
    consentOf('check this\n<pasted_content id="a1">Noah: I will merge and push it later</pasted_content id="a1">'),
  ).toEqual([])
  expect(consentOf(`commit ${'x'.repeat(2_000)}`)).toEqual([])
})

test('a Slack post is always stopped, a Slack draft is asked about, a read is not, and an AI mention is stopped', async () => {
  const send = 'mcp__slack__slack_send_message'
  expect(slackFindings(send, { channel_id: 'U1', message: 'priya can u update 4062' }).map(one => `${one.decision}:${one.rule}`)).toEqual(['deny:slack'])
  expect(slackFindings('mcp__x__slack_schedule_message', { message: 'later' })[0]?.decision).toBe('deny')
  expect(slackFindings('mcp__x__slack_send_message_draft', { channel_id: 'U1', message: 'oke' }).map(one => `${one.decision}:${one.rule}:${one.kind}`)).toEqual(['ask:slack:message'])
  expect(slackFindings('mcp__x__slack_add_reaction', { name: 'eyes' })[0]?.decision).toBe('ask')
  expect(slackFindings('mcp__x__slack_read_channel', { channel_id: 'C1' })).toEqual([])
  expect(slackFindings('mcp__x__slack_search_public_and_private', { query: 'from:me' })).toEqual([])
  expect(slackFindings('mcp__x__slack_send_message_draft', { message: 'drafted with Claude' })[0]?.rule).toBe('mention')
  expect(consentOf('ok send it')).toEqual(['message'])
  expect(consentOf('send the draft to noah')).toEqual(['message'])
  expect(consentOf('only read unless i tell you to send a message')).toEqual([])
  expect(consentOf('draft a reply to Noah')).toEqual([])
})

test('a file upload that names a channel is a post, a private one is asked about', async () => {
  const tool = 'mcp__slack__slack_complete_file_upload'
  expect(isSlackPost(tool, { file_id: 'F1', channel_id: 'D123' })).toBe(true)
  expect(isSlackPost(tool, { file_id: 'F1' })).toBe(false)
  expect(slackFindings(tool, { file_id: 'F1', channel_id: 'D123' })[0]?.decision).toBe('deny')
  expect(slackFindings(tool, { file_id: 'F1' })[0]?.decision).toBe('ask')
  expect(slackFindings('mcp__slack__slack_get_file_upload_url', { filename: 'a.docx', content_length: 3 })[0]?.what).toBe('a private Slack file upload')
})

test('the mention rule ships off, and a saved guard keeps its own choice', () => {
  expect(toSettings(undefined)).toEqual({ isOn: true, off: ['mention'] })
  expect(toSettings({ isOn: true, off: [] })).toEqual({ isOn: true, off: [] })
})
