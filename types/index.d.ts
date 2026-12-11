export type BoardReview = { login: string; state: string; at: string }

export type BoardThread = { by: string; resolved: boolean; lastBy: string; lastAt: string }

export type BoardPr = {
  repo: string
  number: number
  title: string
  url: string
  author: string
  isDraft: boolean
  base: string
  head: string
  mergeable: string
  decision: string
  ci: string
  committedAt: string
  updatedAt: string
  reviews: BoardReview[]
  requested: string[]
  unresolved: number
  threads?: BoardThread[]
}

export type BoardData = {
  fetchedAt: number
  home: string
  viewer: string
  prs: BoardPr[]
  error: string
}

export type BoardFilter = 'all' | 'you' | 'them' | 'draft'

export type BoardAsked = { label: string; isLocalWork: boolean }

export type BoardJob = {
  label: string
  task: string
  agentId: string
  status: 'running' | 'done' | 'failed'
  text: string
  allows?: GuardKind[]
  drafts?: BoardDraft[]
}

export type BoardDraft = { who: string; text: string }

export type GuardKind = 'commit' | 'push' | 'merge' | 'post' | 'message'

export type GuardRule = 'git' | 'post' | 'slack' | 'mention' | 'pytest' | 'black' | 'cloud' | 'env'

export type GuardEvent = {
  at: number
  rule: GuardRule
  decision: 'ask' | 'deny'
  what: string
  command: string
}

export type BoardGuard = {
  isOn: boolean
  off: GuardRule[]
  said: string
  events: GuardEvent[]
}

export type BoardDay = {
  status: 'idle' | 'running' | 'done' | 'failed'
  date: string
  line: string
  short: string
  facts: string[]
  error: string
}

export type BoardMerge = {
  status: 'idle' | 'running' | 'done' | 'failed'
  a: string
  b: string
  finishedAt: number
  conflicts: string[]
  modules: string[]
  run: number
  failed: number
  newFailures: string[]
  error: string
}

export type BoardTab = 'now' | 'prs' | 'loops' | 'checks' | 'trello' | 'voice' | 'vault'

export type BoardRun = {
  label: string
  prompt: string
  mode: 'read' | 'work' | 'make' | 'act'
  repo: string
  pr?: string
  prAction?: string
}

export type BoardLoop = {
  id: string
  kind: 'draft' | 'waiting' | 'task'
  title: string
  who: string
  text: string
  link: string
  note: string
  createdAt: number
  closedAt: number
  run?: BoardRun
  attachment?: string
  flags?: string[]
}

export type BoardLinked = Record<string, { state: 'OPEN' | 'MERGED' | 'CLOSED'; checkedAt: number }>

export type BoardWork = {
  repo: string
  path: string
  branch: string
  changed: number
  unpushed: number
}

export type BoardCheck = {
  status: 'idle' | 'running' | 'done' | 'failed'
  finishedAt: number
  base: string
  modules: string[]
  run: number
  failed: number
  added: number
  newFailures: string[]
  fixed: string[]
  error: string
}

export type BoardCard = {
  number: number
  title: string
  list: string
  url: string
  prs: string[]
}

export type BoardMatch = {
  pr: string
  card: number
  cardUrl: string
  cardTitle: string
  sure: 'high' | 'medium' | 'low'
  why: string
}

export type BoardTrello = { fetchedAt: number; cards: BoardCard[]; matches?: BoardMatch[] }

export type VoiceRule = 'diacritics' | 'length' | 'markdown' | 'greeting' | 'ai'

export type VoicePerson = { person: string; kind: string; count: number; line: string }

export type VoiceDenial = { ts: number; person: string; kind: string; rule: string; text: string }

export type VoiceCorrection = { ts: number; person: string; kind: string; draft: string; sent: string; loopId: string }

export type VoiceStats = {
  messages: number
  embedded: number
  people: VoicePerson[]
  peopleCount: number
  lastIngest: number
  newestTs: number
  isModel: boolean
  backfillBefore: string
  backfillAfter: string
  backfillDone: number
  denials: VoiceDenial[]
  corrections: VoiceCorrection[]
  error: string
}

export type VoiceJob = {
  status: 'idle' | 'running' | 'done' | 'failed'
  what: string
  text: string
  pages: number
  added: number
  at: number
}

export type BoardVoice = {
  isLint: boolean
  off: VoiceRule[]
  stats: VoiceStats
  job: VoiceJob
}

export type VoiceExample = { id: string; text: string; context: string; person: string; kind: string; score?: number }

export type BoardVoiceTry = { intent: string; person: string; status: 'idle' | 'running' | 'done' | 'failed'; examples: VoiceExample[]; note: string }

export type BoardVaultStatus = 'off' | 'no-tools' | 'no-vault' | 'ready'

export type BoardVaultNote = {
  id: string
  vault: string
  project: string
  type: 'handoff' | 'log' | 'fleeting' | 'index' | 'permanent' | 'hypothesis'
  target: string
  heading: string
  title: string
  at: number
  state: 'pending' | 'written' | 'conflict'
  outboxId: string
  link?: string
  promoted?: string
  op?: 'test' | 'promote' | 'archive' | 'hyp-index'
  session?: string
  sha?: string
}

export type BoardVaultHealth = { notes: number; broken_links: number; idea_orphans: number; checkedAt: number }

export type BoardVault = {
  status: BoardVaultStatus
  notes: BoardVaultNote[]
  pending: number
  conflicts: number
  isGit: boolean
  health: BoardVaultHealth | null
  error: string
  isOthersShown: boolean
  busy: string
}

export type BoardVaultText = {
  key: string
  path: string
  meta: string
  text: string
  isMissing: boolean
  isCut: boolean
}

export type BoardVaultMatch = {
  path: string
  project: string
  type: string
  title: string
  tags: string[]
  snippet: string
  score: number
  mtime: number
  isPrivate: boolean
}

export type BoardVaultFound = {
  status: 'idle' | 'running' | 'done' | 'failed'
  query: string
  matches: BoardVaultMatch[]
  error: string
}

export type BoardVaultTest = {
  status: 'passed' | 'failed' | 'inconclusive' | 'waiting' | ''
  ranAt: string
  result: string
  waitingOn: string
}

export type BoardVaultHyp = {
  path: string
  claim: string
  status: string
  grade: string
  target: string
  created: string
  origin: string
  tags: string[]
  threshold: string
  test: BoardVaultTest
  hasExperiment: boolean
  hasBaseline: boolean
  mtime: number
  isPrivate: boolean
}

export type BoardVaultHyps = {
  status: 'idle' | 'running' | 'done' | 'failed'
  rows: BoardVaultHyp[]
  error: string
}

declare module 'claude-code' {
  interface PluginState {
    'workboard': {
      data: Shaped<BoardData>
      busy: boolean
      showStale: boolean
      filter: BoardFilter
      open: string
      focus: string
      asked: Shaped<Record<string, BoardAsked>>
      jobs: Shaped<Record<string, BoardJob>>
      tab: BoardTab
      loops: Shaped<BoardLoop[]>
      loopOpen: string
      sendAsk: string
      loopEdit: string
      loopText: string
      linked: Shaped<BoardLinked>
      showClosed: boolean
      work: Shaped<BoardWork[]>
      check: Shaped<BoardCheck>
      trello: Shaped<BoardTrello>
      guard: Shaped<BoardGuard>
      guardOpen: boolean
      day: Shaped<BoardDay>
      merge: Shaped<BoardMerge>
      mergeA: string
      mergeB: string
      voice: Shaped<BoardVoice>
      voicePerson: string
      voiceAsk: string
      voiceTry: Shaped<BoardVoiceTry>
      vault: Shaped<BoardVault>
      vaultOpen: string
      vaultText: Shaped<BoardVaultText>
      vaultView: 'mine' | 'all'
      vaultQuery: string
      vaultFound: Shaped<BoardVaultFound>
      vaultHyps: Shaped<BoardVaultHyps>
      vaultHypAsk: string
      vaultHypsAll: boolean
    }
  }
}
