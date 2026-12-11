import type { BoardData, BoardPr, BoardReview, BoardThread } from '../types'

const SEARCHES = `
  authored:search(query:$qa,type:ISSUE,first:50){nodes{...pr}}
  reviewed:search(query:$qr,type:ISSUE,first:30){nodes{...reviewedPr}}
  requested:search(query:$qq,type:ISSUE,first:50){nodes{...pr}}`

/** The PR map query, with one extra search per watched base branch. Only PRs I reviewed fetch who wrote each thread, which is what makes a query expensive. */
export function queryFor(watched = 0): string {
  const vars = ['$qa:String!', '$qr:String!', '$qq:String!', ...Array.from({ length: watched }, (_, at) => `$qw${at}:String!`)]
  const extra = Array.from({ length: watched }, (_, at) => `\n  watched${at}:search(query:$qw${at},type:ISSUE,first:50){nodes{...pr}}`).join('')

  return `query(${vars.join(',')}){
  viewer{login}${SEARCHES}${extra}
}
${FRAGMENT}
${REVIEWED_FRAGMENT}`
}

const FIELDS = `number title url isDraft updatedAt baseRefName headRefName mergeable reviewDecision
  author{login}
  repository{nameWithOwner}
  commits(last:1){nodes{commit{committedDate statusCheckRollup{state}}}}
  latestReviews(first:20){nodes{author{login} state submittedAt}}
  reviewRequests(first:20){nodes{requestedReviewer{... on User{login} ... on Team{name}}}}`

const FRAGMENT = `fragment pr on PullRequest{
  ${FIELDS}
  reviewThreads(first:100){nodes{isResolved}}
}`

const REVIEWED_FRAGMENT = `fragment reviewedPr on PullRequest{
  ${FIELDS}
  reviewThreads(first:50){nodes{isResolved first:comments(first:1){nodes{author{login}}} last:comments(last:1){nodes{author{login} createdAt}}}}
}`

export const QUERY = queryFor()

export function searchesFor(repos: string[], watchBases: string[] = []): string[] {
  const scope = repos.map(repo => `repo:${repo}`).join(' ')

  return [
    `qa=is:pr is:open ${scope} author:@me`,
    `qr=is:pr is:open ${scope} reviewed-by:@me -author:@me`,
    `qq=is:pr is:open ${scope} review-requested:@me`,
    ...watchBases.map((base, at) => `qw${at}=is:pr is:open ${scope} base:${base} -author:@me`),
  ]
}

export type Ball = 'blocked' | 'you' | 'ready' | 'them' | 'draft'

export type Item = {
  pr: BoardPr
  ball: Ball
  label: string
  chips: string[]
  age: string
  isMine: boolean
  isHome: boolean
  hasMyReview?: boolean
}

export type Node = { item: Item; children: Node[] }
export type Group = { base: string; nodes: Node[] }
export type Repo = { repo: string; groups: Group[]; count: number; latest: number }
export type Tree = {
  repos: Repo[]
  stale: Item[]
  active: Item[]
  counts: { you: number; them: number; draft: number; stale: number }
}

const DAY = 86_400_000
const STALE_MS = 45 * DAY
const BALL_ORDER: Record<Ball, number> = { blocked: 0, you: 1, ready: 2, them: 3, draft: 4 }
const TRUNKS = ['develop', 'main', 'master']

type Json = Record<string, unknown>

function obj(value: unknown): Json {
  return value !== null && typeof value === 'object' ? (value as Json) : {}
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function toPr(raw: unknown): BoardPr | undefined {
  const node = obj(raw)
  const url = text(node.url)
  if (!url) return undefined
  const commit = obj(obj(list(obj(node.commits).nodes)[0]).commit)
  const reviews: BoardReview[] = list(obj(node.latestReviews).nodes).map(one => {
    const review = obj(one)
    return {
      login: text(obj(review.author).login),
      state: text(review.state),
      at: text(review.submittedAt),
    }
  })
  const requested = list(obj(node.reviewRequests).nodes)
    .map(one => {
      const reviewer = obj(obj(one).requestedReviewer)
      return text(reviewer.login) || text(reviewer.name)
    })
    .filter(Boolean)

  return {
    repo: text(obj(node.repository).nameWithOwner),
    number: typeof node.number === 'number' ? node.number : 0,
    title: text(node.title),
    url,
    author: text(obj(node.author).login),
    isDraft: node.isDraft === true,
    base: text(node.baseRefName),
    head: text(node.headRefName),
    mergeable: text(node.mergeable),
    decision: text(node.reviewDecision),
    ci: text(obj(commit.statusCheckRollup).state),
    committedAt: text(commit.committedDate),
    updatedAt: text(node.updatedAt),
    reviews,
    requested,
    unresolved: list(obj(node.reviewThreads).nodes).filter(
      one => obj(one).isResolved === false,
    ).length,
    threads: list(obj(node.reviewThreads).nodes).map((one): BoardThread => {
      const thread = obj(one)
      const first = obj(list(obj(thread.first).nodes)[0])
      const last = obj(list(obj(thread.last).nodes)[0])

      return {
        by: text(obj(first.author).login),
        resolved: thread.isResolved === true,
        lastBy: text(obj(last.author).login),
        lastAt: text(last.createdAt),
      }
    }),
  }
}

export function parseGh(stdout: string, now: number, home: string): BoardData {
  const body = obj(JSON.parse(stdout))
  const errors = list(body.errors)
  const data = obj(body.data)
  const seen = new Set<string>()
  const prs: BoardPr[] = []
  for (const key of ['authored', 'reviewed', 'requested', ...Object.keys(data).filter(one => one.startsWith('watched'))]) {
    for (const raw of list(obj(data[key]).nodes)) {
      const pr = toPr(raw)
      if (!pr || seen.has(pr.url)) continue
      seen.add(pr.url)
      prs.push(pr)
    }
  }

  return {
    fetchedAt: now,
    home,
    viewer: text(obj(data.viewer).login),
    prs,
    error: errors.length > 0 && prs.length === 0 ? text(obj(errors[0]).message) : '',
  }
}

function isBot(login: string): boolean {
  return /copilot|\[bot\]|-bot$/i.test(login)
}

function ageOf(iso: string, now: number): string {
  const ms = now - Date.parse(iso)
  if (!Number.isFinite(ms) || ms < 0) return ''
  if (ms < 3_600_000) return `${Math.max(1, Math.round(ms / 60_000))}m`
  if (ms < DAY) return `${Math.round(ms / 3_600_000)}h`
  if (ms < 14 * DAY) return `${Math.round(ms / DAY)}d`
  if (ms < 60 * DAY) return `${Math.round(ms / (7 * DAY))}w`
  if (ms < 365 * DAY) return `${Math.round(ms / (30 * DAY))}mo`
  return `${Math.round(ms / (365 * DAY))}y`
}

function names(logins: string[]): string {
  return logins.length > 2 ? `${logins[0]} +${logins.length - 1}` : logins.join(', ')
}

/** My review threads dealt with since my latest review: replied to by someone else, or resolved with new commits. */
export function answeredThreads(pr: BoardPr, viewer: string, since: string): BoardThread[] {
  const hasNewCommits = pr.committedAt > since

  return (pr.threads ?? []).filter(
    one =>
      one.by === viewer &&
      ((one.lastBy !== '' && one.lastBy !== viewer && one.lastAt > since) || (one.resolved && hasNewCommits)),
  )
}

export function classify(pr: BoardPr, viewer: string, now: number, home: string): Item {
  const isMine = pr.author === viewer
  const humans = pr.reviews.filter(one => !isBot(one.login) && one.login !== pr.author)
  const hasConflict = pr.mergeable === 'CONFLICTING'
  const hasFailed = pr.ci === 'FAILURE' || pr.ci === 'ERROR'
  const chips: string[] = []
  let ball: Ball = 'them'
  let label = ''

  if (isMine) {
    const critic = humans
      .filter(one => one.state !== 'APPROVED' && one.at > pr.committedAt)
      .sort((a, b) => b.at.localeCompare(a.at))[0]
    if (pr.isDraft) {
      ball = 'draft'
      label = 'Draft'
    } else if (hasConflict) {
      ball = 'blocked'
      label = 'Fix conflicts'
    } else if (hasFailed) {
      ball = 'blocked'
      label = 'CI failing'
    } else if (pr.decision === 'CHANGES_REQUESTED') {
      ball = 'you'
      label = 'Changes requested'
    } else if (pr.decision === 'APPROVED') {
      ball = 'ready'
      label = 'Approved, merge it'
    } else if (critic) {
      ball = 'you'
      label = `Answer ${critic.login}`
    } else if (pr.unresolved > 0) {
      ball = 'you'
      label = `${pr.unresolved} open threads`
    } else if (pr.ci === 'PENDING' || pr.ci === 'EXPECTED') {
      label = 'CI running'
    } else if (pr.requested.length > 0) {
      label = `Waiting on ${names(pr.requested)}`
    } else if (humans.length > 0) {
      label = `Waiting on ${names([...new Set(humans.map(one => one.login))])}`
    } else {
      label = 'Waiting on review'
    }
    if (critic && !label.startsWith('Answer')) chips.push(`answer ${critic.login}`)
  } else {
    const mine = pr.reviews
      .filter(one => one.login === viewer)
      .reduce<(typeof pr.reviews)[number] | undefined>((last, one) => (!last || one.at > last.at ? one : last), undefined)
    const answered = mine ? answeredThreads(pr, viewer, mine.at) : []
    if (pr.requested.includes(viewer)) {
      ball = 'you'
      label = 'Your review requested'
    } else if (mine && answered.length > 0) {
      ball = 'you'
      label = 'Your comments were answered'
      chips.push(`${answered.length} of your thread${answered.length === 1 ? '' : 's'} answered`)
    } else if (mine && mine.state !== 'APPROVED' && pr.committedAt > mine.at) {
      ball = 'you'
      label = 'Updated since your review'
    } else if (pr.isDraft) {
      ball = 'draft'
      label = `Draft, waiting on ${pr.author}`
    } else if (mine?.state === 'APPROVED') {
      label = `You approved, waiting on ${pr.author}`
    } else if (!mine && pr.requested.length === 0 && humans.length === 0) {
      label = 'Needs a reviewer'
    } else {
      label = `Waiting on ${pr.author}`
    }
    chips.push(`by ${pr.author}`)
  }

  if (pr.isDraft && !label.startsWith('Draft')) chips.push('draft')
  if (hasConflict && label !== 'Fix conflicts') chips.push('conflicts')
  if (hasFailed && label !== 'CI failing') chips.push('CI failed')
  if (pr.ci === 'SUCCESS') chips.push('CI passed')
  if (pr.unresolved > 0 && !label.endsWith('open threads')) {
    chips.push(`${pr.unresolved} open thread${pr.unresolved === 1 ? '' : 's'}`)
  }

  return {
    pr,
    ball,
    label,
    chips,
    age: ageOf(pr.updatedAt, now),
    isMine,
    isHome: pr.repo === home,
    hasMyReview: pr.reviews.some(one => one.login === viewer),
  }
}

function byUrgency(a: Item, b: Item): number {
  return (
    BALL_ORDER[a.ball] - BALL_ORDER[b.ball] || b.pr.updatedAt.localeCompare(a.pr.updatedAt)
  )
}

function baseRank(base: string): string {
  const at = TRUNKS.indexOf(base)
  return at >= 0 ? `0${at}` : `1${base}`
}

export function buildTree(data: BoardData, now: number): Tree {
  const items = data.prs.map(pr => classify(pr, data.viewer, now, data.home))
  const isStale = (item: Item) => now - Date.parse(item.pr.updatedAt) > STALE_MS
  const stale = items.filter(isStale).sort(byUrgency)
  const active = items.filter(item => !isStale(item)).sort(byUrgency)

  const byRepo = new Map<string, Item[]>()
  for (const item of active) {
    byRepo.set(item.pr.repo, [...(byRepo.get(item.pr.repo) ?? []), item])
  }

  const repos: Repo[] = []
  for (const [repo, members] of byRepo) {
    const byHead = new Map(members.map(item => [item.pr.head, item]))
    const nodes = new Map(members.map(item => [item.pr.url, { item, children: [] } as Node]))
    const roots = new Map<string, Node[]>()
    for (const item of members) {
      const node = nodes.get(item.pr.url)
      if (!node) continue
      const parent = byHead.get(item.pr.base)
      const parentNode = parent && parent !== item ? nodes.get(parent.pr.url) : undefined
      if (parentNode) parentNode.children.push(node)
      else roots.set(item.pr.base, [...(roots.get(item.pr.base) ?? []), node])
    }
    repos.push({
      repo,
      groups: [...roots]
        .map(([base, group]) => ({ base, nodes: group }))
        .sort((a, b) => baseRank(a.base).localeCompare(baseRank(b.base))),
      count: members.length,
      latest: Math.max(...members.map(item => Date.parse(item.pr.updatedAt) || 0)),
    })
  }
  repos.sort(
    (a, b) => Number(b.repo === data.home) - Number(a.repo === data.home) || b.latest - a.latest,
  )

  return {
    repos,
    stale,
    active,
    counts: {
      you: active.filter(item => item.ball !== 'them' && item.ball !== 'draft').length,
      them: active.filter(item => item.ball === 'them').length,
      draft: active.filter(item => item.ball === 'draft').length,
      stale: stale.length,
    },
  }
}

export function shortRepo(repo: string): string {
  return repo.split('/')[1] ?? repo
}

/** What the pane says when the pull requests could not be read: how to fix it, or a quiet line when there is nothing to fix. */
export function ghProblem(reason: string): { text: string; isQuiet: boolean } | undefined {
  if (!reason) return undefined
  if (/not installed or not on the PATH/i.test(reason)) {
    return { text: 'The GitHub CLI (gh) was not found. Install it from cli.github.com, then press refresh.', isQuiet: false }
  }
  if (/auth login|not logged in/i.test(reason)) {
    return { text: 'The GitHub CLI is not signed in. Run gh auth login in a terminal, then press refresh.', isQuiet: false }
  }
  if (/not a git repository|no git remotes|none of the git remotes/i.test(reason)) {
    return { text: 'This folder is not a GitHub repository, so it has no pull requests. Loops and the guard still work here.', isQuiet: true }
  }

  return { text: `Refresh failed: ${reason}`, isQuiet: false }
}
