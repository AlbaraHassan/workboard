import type { BoardGuard, GuardEvent, GuardKind, GuardRule } from '../types'

export type Finding = {
  rule: GuardRule
  decision: 'ask' | 'deny'
  kind?: GuardKind
  what: string
  reason: string
}

export type Place = { isStrict: boolean; checkHint: string }

export const RULES: { id: GuardRule; name: string; does: string }[] = [
  { id: 'git', name: 'Commit, push, merge', does: 'asks you unless your last message said so' },
  { id: 'post', name: 'GitHub posts', does: 'asks you before a review, comment or PR change' },
  { id: 'slack', name: 'Slack writes', does: 'asks you before a Slack message, reaction or edit' },
  { id: 'mention', name: 'No AI mentions', does: 'stops a commit or post that names the assistant' },
  { id: 'pytest', name: 'No pytest here', does: 'stops pytest and points to the check' },
  { id: 'black', name: 'Black on files only', does: 'stops black on a whole folder' },
  { id: 'cloud', name: 'No cloud changes', does: 'stops Azure commands that change something' },
  { id: 'env', name: 'No .env values', does: 'stops commands that print a .env file' },
]

export const NO_GUARD: BoardGuard = { isOn: true, off: ['mention'], said: '', events: [] }

const EVENTS_KEPT = 20
const SAID_MOST = 1_500
const WRAPPERS = new Set(['sudo', 'command', 'env', 'time', 'nohup', 'exec', 'then', 'do', 'else', '!'])
const RUNNERS = new Set(['uv', 'poetry', 'pipenv', 'pipx', 'hatch'])
const GIT_VALUE_FLAGS = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace'])
const PR_POSTS = new Set([
  'review',
  'comment',
  'create',
  'edit',
  'ready',
  'close',
  'reopen',
  'lock',
  'unlock',
  'update-branch',
])
const ISSUE_POSTS = new Set(['comment', 'create', 'edit', 'close', 'reopen', 'delete', 'transfer'])
const OTHER_POSTS: Record<string, Set<string>> = {
  release: new Set(['create', 'edit', 'delete', 'upload']),
  repo: new Set(['create', 'delete', 'edit', 'rename', 'archive']),
  workflow: new Set(['run', 'enable', 'disable']),
  run: new Set(['rerun', 'cancel', 'delete']),
  gist: new Set(['create', 'edit', 'delete']),
}
const API_FIELD_FLAGS = new Set(['-f', '-F', '--field', '--raw-field', '--input'])
const BODY_FLAGS = new Set(['-F', '--file', '--body-file', '--input'])
const BLACK_VALUE_FLAGS = new Set([
  '-l',
  '--line-length',
  '-t',
  '--target-version',
  '--config',
  '--include',
  '--exclude',
  '--extend-exclude',
  '--force-exclude',
  '-W',
  '--workers',
  '--required-version',
  '-c',
  '--code',
  '--stdin-filename',
])
const AZ_LOCAL = new Set(['account', 'login', 'logout', 'config', 'configure', 'extension', 'version'])
const AZ_WRITES = new Set([
  'create',
  'update',
  'delete',
  'set',
  'start',
  'stop',
  'restart',
  'deploy',
  'add',
  'remove',
  'purge',
  'import',
  'restore',
  'swap',
  'assign',
  'publish',
  'upload',
  'scale',
  'rotate',
  'regenerate',
  'enable',
  'disable',
  'sync',
  'move',
  'lock',
  'unlock',
  'invoke',
  'run-command',
  'config-zip',
])
const DUMPERS = new Set(['cat', 'head', 'tail', 'less', 'more', 'bat', 'nl', 'strings', 'tac', 'od', 'xxd', 'base64'])
const SEARCHERS = new Set(['grep', 'egrep', 'fgrep', 'rg', 'ag'])
const QUIET_SEARCH = /^-[a-zA-Z]*[clqL]/
const MENTIONS: [RegExp, string][] = [
  [/co-authored-by:[^\n]*(claude|anthropic)/i, 'a Co-Authored-By trailer'],
  [/noreply@anthropic\.com/i, 'the assistant’s email'],
  [/generated with[^\n]{0,24}claude/i, 'a "Generated with" line'],
  [/claude\.ai\//i, 'a session link'],
  [/claude-session/i, 'a session link'],
  [/(?<![./\w-])claude(?![\w/-]|\.\w)/i, 'the word Claude'],
  [/(?<![./\w-])anthropic(?![\w/-]|\.\w)/i, 'the word Anthropic'],
  [/🤖/u, 'a robot emoji'],
]
const VERBS: Record<GuardKind, string> = {
  commit: 'commit',
  push: 'push',
  merge: 'merge',
  post: '(?:post|approve|submit|publish)',
  message: 'send',
}
const LEAD =
  "(?:^|[,;:&]|\\b(?:and|then|now|ok|okay|yes|yep|yeah|sure|also|just|plz|pls|please|ahead|lets|let's|so)\\b)[\\s,]*"
const NOT_A_NAME =
  "(?!\\s+(?:message|msg|hash|history|log|sha|checks?|conflicts?|requests?|button|is|was|were|has|had|went|worked|failed|fails|succeeded|did|didn'?t|does|doesn'?t|will|would|should|can|could)\\b)"
const OBJECT = '\\s+(?:it|this|that|them|these|those|everything|all|both)\\b'
const WORDS = Object.fromEntries(
  Object.entries(VERBS).map(([kind, verb]) => [
    kind,
    new RegExp(`${LEAD}${verb}\\b${NOT_A_NAME}|\\b${verb}${OBJECT}`, 'i'),
  ]),
) as Record<GuardKind, RegExp>
const DOUBT =
  /\b(don'?t|dont|do not|never|not|no|without|unless|until|before|should|shall|whether|if|why|did|have you|stop)\b/i
const KINDS: GuardKind[] = ['commit', 'push', 'merge', 'post', 'message']

function withoutHeredocs(command: string): string {
  return command.replace(/<<-?\s*(['"]?)(\w+)\1([^\n]*)\n[\s\S]*?\n[ \t]*\2(?=\s|\)|$)/g, '$3')
}

/** The command's simple commands, each as its words with the quotes taken off. */
export function segments(command: string): string[][] {
  const out: string[][] = []
  let words: string[] = []
  let word = ''
  let hasWord = false
  let quote = ''
  const endWord = () => {
    if (hasWord) words.push(word)
    word = ''
    hasWord = false
  }
  const endSegment = () => {
    endWord()
    if (words.length > 0) out.push(words)
    words = []
  }
  const text = withoutHeredocs(command)
  for (let at = 0; at < text.length; at += 1) {
    const char = text[at] ?? ''
    if (quote) {
      if (char === quote) quote = ''
      else if (char === '\\' && quote === '"' && at + 1 < text.length) {
        at += 1
        word += text[at] ?? ''
      } else word += char
    } else if (char === "'" || char === '"') {
      quote = char
      hasWord = true
    } else if (char === '\\' && at + 1 < text.length) {
      at += 1
      if (text[at] !== '\n') {
        word += text[at] ?? ''
        hasWord = true
      }
    } else if (';\n|&()`'.includes(char)) endSegment()
    else if (/\s/.test(char)) endWord()
    else {
      word += char
      hasWord = true
    }
  }
  endSegment()

  return out.map(strip).filter(one => one.length > 0)
}

function strip(words: string[]): string[] {
  let rest = words
  for (;;) {
    const first = (rest[0] ?? '').replace(/^[({]+/, '')
    if (first === '' && rest.length > 0) rest = rest.slice(1)
    else if (WRAPPERS.has(first) || /^[A-Za-z_]\w*=/.test(first)) rest = rest.slice(1)
    else if (RUNNERS.has(first) && rest[1] === 'run') rest = rest.slice(2)
    else {
      rest = rest.length > 0 ? [first, ...rest.slice(1)] : rest
      break
    }
  }
  const tool = (rest[0] ?? '').split('/').pop() ?? ''
  if (/^python[\d.]*$/.test(tool) && rest[1] === '-m' && rest[2]) return rest.slice(2)

  return rest.length > 0 ? [tool, ...rest.slice(1)] : rest
}

function gitPart(words: string[]): { sub: string; rest: string[] } {
  let at = 1
  while (at < words.length) {
    const word = words[at] ?? ''
    if (GIT_VALUE_FLAGS.has(word)) at += 2
    else if (word.startsWith('-')) at += 1
    else break
  }

  return { sub: words[at] ?? '', rest: words.slice(at + 1) }
}

function ghPart(words: string[]): string[] {
  const out: string[] = []
  for (let at = 1; at < words.length; at += 1) {
    const word = words[at] ?? ''
    if (word === '-R' || word === '--repo') at += 1
    else if (!word.startsWith('--repo=')) out.push(word)
  }

  return out
}

function isApiWrite(rest: string[]): boolean {
  let method = ''
  let hasFields = false
  for (let at = 0; at < rest.length; at += 1) {
    const word = rest[at] ?? ''
    if (word === '-X' || word === '--method') method = (rest[at + 1] ?? '').toUpperCase()
    else if (word.startsWith('--method=')) method = word.slice(9).toUpperCase()
    else if (/^-X\w+$/.test(word)) method = word.slice(2).toUpperCase()
    else if (API_FIELD_FLAGS.has(word)) hasFields = true
  }
  if (rest.includes('graphql')) return rest.some(word => /\bmutation\b/.test(word))
  if (method) return method !== 'GET'

  return hasFields
}

function ask(rule: GuardRule, kind: GuardKind, what: string): Finding {
  return {
    rule,
    decision: 'ask',
    kind,
    what,
    reason: `Workboard guard: your last message did not ask for ${what}.`,
  }
}

function deny(rule: GuardRule, what: string, reason: string): Finding {
  return { rule, decision: 'deny', what, reason }
}

function ofGit(words: string[]): Finding | undefined {
  const { sub, rest } = gitPart(words)
  if (sub === 'commit' && !rest.includes('--dry-run')) return ask('git', 'commit', 'a commit')
  if (sub === 'push' && !rest.includes('--dry-run') && !rest.includes('-n')) {
    return ask('git', 'push', 'a push')
  }
  if (sub === 'merge' && !rest.includes('--abort') && !rest.includes('--quit')) {
    return ask('git', 'merge', 'a merge')
  }

  return undefined
}

function ofGh(words: string[]): Finding | undefined {
  const [area = '', verb = '', ...rest] = ghPart(words)
  if (area === 'pr' && verb === 'merge') return ask('git', 'merge', 'merging a pull request')
  if (area === 'pr' && PR_POSTS.has(verb)) return ask('post', 'post', `a pull request ${verb}`)
  if (area === 'issue' && ISSUE_POSTS.has(verb)) return ask('post', 'post', `an issue ${verb}`)
  if (OTHER_POSTS[area]?.has(verb)) return ask('post', 'post', `a ${area} ${verb} on GitHub`)
  if (area === 'api' && isApiWrite([verb, ...rest])) return ask('post', 'post', 'a change on GitHub')

  return undefined
}

function isEnvFile(word: string): boolean {
  return /(^|\/)\.env(\.[\w-]+)?$/.test(word) && !/\.(example|sample|template|dist|defaults)$/.test(word)
}

function ofEnv(words: string[]): Finding | undefined {
  const [tool = '', ...rest] = words
  if (!rest.some(isEnvFile)) return undefined
  const isQuiet = SEARCHERS.has(tool) && rest.some(word => QUIET_SEARCH.test(word))
  if (DUMPERS.has(tool) || (SEARCHERS.has(tool) && !isQuiet)) {
    return deny(
      'env',
      'printing a .env file',
      'That would print .env values. List only the names instead: cut -d= -f1 <file>.',
    )
  }

  return undefined
}

function ofBlack(words: string[]): Finding | undefined {
  const rest = words.slice(1)
  if (rest.includes('--check') || rest.includes('--diff')) return undefined
  const paths: string[] = []
  for (let at = 0; at < rest.length; at += 1) {
    const word = rest[at] ?? ''
    if (BLACK_VALUE_FLAGS.has(word)) at += 1
    else if (!word.startsWith('-')) paths.push(word)
  }
  if (!paths.some(path => !/\.pyi?$/.test(path))) return undefined

  return deny(
    'black',
    'black on a folder',
    'Format only the files you changed, by name. black on a folder rewrites files nobody touched.',
  )
}

function ofCloud(words: string[]): Finding | undefined {
  const [tool = '', ...rest] = words
  const reason = 'Cloud changes are the user’s to make. Give them the command or script to run instead.'
  if (tool === 'func' && rest.includes('publish')) return deny('cloud', 'a function app publish', reason)
  if (tool !== 'az' || AZ_LOCAL.has(rest[0] ?? '')) return undefined
  const path: string[] = []
  for (const word of rest) {
    if (word.startsWith('-')) break
    path.push(word)
  }
  const isRestWrite =
    path[0] === 'rest' &&
    rest.some((word, at) => /^(-m|--method)$/.test(word) && !/^get$/i.test(rest[at + 1] ?? ''))
  if (isRestWrite || AZ_WRITES.has(path[path.length - 1] ?? '')) {
    return deny('cloud', `az ${path.join(' ')}`, reason)
  }

  return undefined
}

/** What the guard has to say about a shell command, the refusals first. */
export function findingsOf(command: string, place: Place): Finding[] {
  const found: Finding[] = []
  for (const words of segments(command)) {
    const tool = words[0] ?? ''
    const one =
      tool === 'git'
        ? ofGit(words)
        : tool === 'gh'
          ? ofGh(words)
          : tool === 'pytest' && place.isStrict
            ? deny('pytest', 'pytest', `This project does not run pytest. ${place.checkHint}`)
            : tool === 'black' && place.isStrict
              ? ofBlack(words)
              : (ofCloud(words) ?? ofEnv(words))
    if (one) found.push(one)
  }
  const hit = found.some(one => one.kind === 'commit' || one.kind === 'post')
    ? mentionIn(command)
    : ''
  if (hit) found.push(mentionFinding(hit))

  return [...found.filter(one => one.decision === 'deny'), ...found.filter(one => one.decision === 'ask')]
}

export function mentionIn(text: string): string {
  return MENTIONS.find(([pattern]) => pattern.test(text))?.[1] ?? ''
}

export function mentionFinding(hit: string): Finding {
  return deny(
    'mention',
    `text with ${hit}`,
    `The text has ${hit}, and the mention rule is on: remove it and run again.`,
  )
}

/** The files a commit or a post reads its text from. */
export function bodyFiles(command: string): string[] {
  const out: string[] = []
  for (const words of segments(command)) {
    if (words[0] !== 'git' && words[0] !== 'gh') continue
    words.forEach((word, at) => {
      const next = words[at + 1] ?? ''
      if (BODY_FLAGS.has(word) && next && next !== '-' && !next.startsWith('-')) out.push(next)
      const inline = /^--(?:file|body-file|input)=(.+)$/.exec(word)
      if (inline?.[1]) out.push(inline[1])
    })
  }

  return out
}

function ownWords(text: string): string {
  return text
    .replace(/<pasted_content[\s\S]*?<\/pasted_content[^>]*>/g, ' ')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/^\s*>.*$/gm, ' ')
    .trim()
}

/** What the user's own message tells us to do: an instruction counts, a mention, a doubt or a question does not. */
export function consentOf(text: string): GuardKind[] {
  const own = ownWords(text)
  if (own === '' || own.length > SAID_MOST) return []
  const given = new Set<GuardKind>()
  for (const sentence of own.match(/[^.!?\n]+[.!?]*/g) ?? []) {
    if (sentence.trim().endsWith('?') || DOUBT.test(sentence)) continue
    for (const kind of KINDS) if (WORDS[kind].test(sentence.trim())) given.add(kind)
  }

  return [...given]
}

export function saidOf(text: string): string {
  return ownWords(text).slice(0, SAID_MOST + 1)
}

export function isActive(guard: BoardGuard, rule: GuardRule): boolean {
  return guard.isOn && !guard.off.includes(rule)
}

export function withEvent(guard: BoardGuard, event: GuardEvent): BoardGuard {
  return { ...guard, events: [event, ...guard.events].slice(0, EVENTS_KEPT) }
}

export function toggled(guard: BoardGuard, rule: GuardRule): BoardGuard {
  return {
    ...guard,
    off: guard.off.includes(rule) ? guard.off.filter(one => one !== rule) : [...guard.off, rule],
  }
}

export function toSettings(value: unknown): Pick<BoardGuard, 'isOn' | 'off'> {
  const body = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>
  const known = RULES.map(rule => rule.id)

  return {
    isOn: body.isOn !== false,
    off: Array.isArray(body.off) ? known.filter(rule => (body.off as unknown[]).includes(rule)) : [...NO_GUARD.off],
  }
}

export function guardLine(guard: BoardGuard, since: number): string {
  if (!guard.isOn) return 'Guard is off'
  const today = guard.events.filter(event => event.at >= since)
  const asked = today.filter(event => event.decision === 'ask').length
  const stopped = today.length - asked
  const parts = [
    asked > 0 ? `asked you ${asked}×` : '',
    stopped > 0 ? `stopped ${stopped}` : '',
    guard.off.length > 0 ? `${guard.off.length} rule${guard.off.length === 1 ? '' : 's'} off` : '',
  ].filter(Boolean)

  return parts.length > 0 ? `Guard on · ${parts.join(' · ')}` : 'Guard on · nothing stopped today'
}

export const SLACK_WRITE =
  /^mcp__.+__slack_(send_message|send_message_draft|schedule_message|add_reaction|create_canvas|update_canvas|create_conversation|create_list|update_list|add_list_record|update_list_record|get_file_upload_url|complete_file_upload)$/

const SLACK_WHAT: Record<string, string> = {
  send_message: 'a Slack message',
  send_message_draft: 'a Slack draft',
  schedule_message: 'a scheduled Slack message',
  add_reaction: 'a Slack reaction',
  get_file_upload_url: 'a private Slack file upload',
  complete_file_upload: 'a private Slack file upload',
}

function textsOf(value: unknown): string[] {
  if (typeof value === 'string') return [value]
  if (Array.isArray(value)) return value.flatMap(textsOf)
  if (value && typeof value === 'object') return Object.values(value).flatMap(textsOf)

  return []
}

export const SLACK_POSTS = new Set(['send_message', 'schedule_message'])

export const SLACK_POST_REASON =
  'Messages posted through the Slack connector carry a "sent using Claude" label, so they are never sent this way. Put the text in the user\'s Slack drafts with slack_send_message_draft instead; the user sends it from Slack. A file is uploaded without a channel_id, so it stays private, and its link goes in the draft.'

/** A post through the connector, which Slack labels as sent by the assistant: always refused.
 * Finishing an upload with a channel shares the file there, so it counts as a post. */
export function isSlackPost(tool: string, args?: unknown): boolean {
  const name = SLACK_WRITE.exec(tool)?.[1] ?? ''
  if (name === 'complete_file_upload') {
    const channel = (args ?? {}) as Record<string, unknown>
    return typeof channel.channel_id === 'string' && channel.channel_id.trim() !== ''
  }

  return SLACK_POSTS.has(name)
}

/** What a Slack write needs: a stop when its text names the assistant, else the user's go-ahead. */
export function slackFindings(tool: string, input: unknown): Finding[] {
  const name = SLACK_WRITE.exec(tool)?.[1]
  if (!name) return []
  if (isSlackPost(tool, input)) return [deny('slack', 'a Slack post through the connector', SLACK_POST_REASON)]
  const hit = mentionIn(textsOf(input).join('\n'))
  if (hit) return [mentionFinding(hit)]

  return [ask('slack', 'message', SLACK_WHAT[name] ?? `a Slack change (${name.replace(/_/g, ' ')})`)]
}
