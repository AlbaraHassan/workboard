import { cfg, homeCheckout } from './config'
import { styleText } from './style'
import type { Item } from './map'
import { slackTool } from './slack'
import { BLOCK } from './smart'

export type Action = {
  id: string
  label: string
  prompt: string
  isLocalWork: boolean
}

const QUIET = 'Change nothing and post nothing on GitHub.'
const RESULT =
  'Your final message is shown to me as the result: put the whole answer in it, as short markdown.'
const READ_ONLY = `You run in the background beside my main session, which may be editing this checkout. Only read: do not edit, create or delete files, do not switch branches, stash, commit or push, and do not post, comment or change anything on GitHub. Read a PR with \`gh\` and \`git fetch\`, \`git show\` and \`git diff\` on refs, never by checking it out. ${RESULT}`
const WORKING = `You run in the background beside my main session, which may be using this same checkout. If the branch you need is not the one checked out and the checkout has uncommitted changes, stop and say so instead of switching or stashing. Do not commit, push, merge or post anything unless the request above says to. ${RESULT}`
const LOCAL =
  'Do not commit, do not push and do not post anything on GitHub. If the branch is not checked out and I have uncommitted work, tell me before switching.'

const ERRAND = `You run in the background beside my main session. Do only what the request above asks, with the tools it names. Do not edit, create or delete files, do not run a git command that changes anything, and do not change anything on GitHub; reading with \`gh\` and \`git fetch\`/\`git log\` is fine. ${RESULT}`

export function asErrand(prompt: string): string {
  return `${prompt}\n\n${ERRAND}`
}

export function inBackground(prompt: string, isChanging: boolean): string {
  return `${prompt}\n\n${isChanging ? WORKING : READ_ONLY}`
}

export function resultToChat(label: string, text: string): string {
  return `[Workboard: ${label} result] This is the result of the "${label}" run I started from the Workboard in the background. Keep it as context and wait for what I ask next. Do nothing yet.\n\n${text}`
}

function intro(item: Item, label: string): string {
  const { pr } = item

  const at = homeCheckout()
  const where = !item.isHome
    ? ` This PR is in another repository, ${pr.repo}, not the one this session is in: work in that repository's own checkout.`
    : at
      ? ` This PR's repository, ${pr.repo}, is checked out at ${at}, not in the session's folder: work there.`
      : ''

  return `[Workboard: ${label}] PR #${pr.number} "${pr.title}" ${pr.url} (branch \`${pr.head}\` into \`${pr.base}\`).${where}`
}

function action(item: Item, id: string, label: string, ask: string, isLocalWork = false): Action {
  return { id, label, prompt: `${intro(item, label)} ${ask}`, isLocalWork }
}

export function backgroundPrompt(act: Action): string {
  return inBackground(act.prompt, act.isLocalWork)
}

export function handOver(item: Item, label: string, text: string): string {
  return `${intro(item, `${label} result`)} This is the result of the "${label}" run I started from the Workboard in the background. Keep it as context and wait for what I ask next. Do nothing yet.\n\n${text}`
}

export function actionsFor(item: Item): Action[] {
  const { pr } = item
  const out: Action[] = []
  const hasConflict = pr.mergeable === 'CONFLICTING'
  const hasFailed = pr.ci === 'FAILURE' || pr.ci === 'ERROR'
  const summarize = action(
    item,
    'summarize',
    'Summarize',
    `Summarize this PR: what it changes, how big it is, where it stands and what it needs from me. ${QUIET}`,
  )

  if (!item.isMine) {
    const review = action(
      item,
      'review',
      'Review',
      'Review this PR\'s diff. Do not post anything on GitHub. Give me the findings, most serious first, then a draft of the review comments I could post.',
    )
    const since = action(
      item,
      'since',
      'What changed',
      `Show me what changed on this PR since my last review and whether my comments were addressed. ${QUIET}`,
    )
    const nudge = action(
      item,
      'nudge',
      'Draft nudge',
      `Draft a short message I can send to ${pr.author} asking where this PR stands. Do not send or post anything.\n\n${styleText()}`,
    )
    const rereview = action(
      item,
      'rereview',
      'Re-review',
      'Re-review this PR. Find my last review and the commit it was on, then: go through each of my earlier comments and say whether it is addressed, with the commit and how, read the author\'s replies, and review the code changed since my review. Do not post anything on GitHub. Give me the status of each earlier comment, then new findings most serious first, then a draft of the review comments I could post, and say whether you would approve.',
    )
    if (item.label === 'Your review requested') return item.hasMyReview ? [rereview, review, summarize] : [review, summarize]
    if (item.label === 'Updated since your review' || item.label === 'Your comments were answered') {
      return [rereview, since, summarize]
    }

    return [summarize, since, review, nudge]
  }

  const needsAnswer =
    item.label.startsWith('Answer') ||
    item.label === 'Changes requested' ||
    pr.unresolved > 0 ||
    item.chips.some(chip => chip.startsWith('answer '))

  if (hasConflict) {
    out.push(
      action(
        item,
        'resolve',
        'Resolve conflicts',
        `Merge \`${pr.base}\` into this PR's branch locally and resolve the conflicts. ${LOCAL} Then list each conflicted file and how you resolved it.`,
        true,
      ),
      action(
        item,
        'conflicts',
        'Show conflicts',
        `Find which files conflict between this PR's branch and \`${pr.base}\` without touching my working tree. List each with what both sides changed and how you would resolve it. ${QUIET}`,
      ),
    )
  }
  if (hasFailed) {
    out.push(
      action(
        item,
        'fix-ci',
        'Fix CI',
        `Find why the checks fail on this PR and fix it locally on the PR's branch. ${LOCAL} Then tell me what you changed.`,
        true,
      ),
      action(
        item,
        'ci',
        'Diagnose CI',
        `Look at the failing checks on this PR. Tell me which check fails, the error, the cause and the fix. ${QUIET}`,
      ),
    )
  }
  if (needsAnswer) {
    out.push(
      action(
        item,
        'fix-comments',
        'Fix comments',
        `Read every unresolved review comment and review on this PR and fix each one locally on the PR's branch. ${LOCAL} When done, give me a numbered list: each comment, what you changed, and anything you left alone and why.`,
        true,
      ),
      action(
        item,
        'explain',
        'Explain comments',
        `Read every unresolved review comment and review on this PR. Give me a numbered list: what each one asks, whether you agree, the fix you would make and a time estimate. ${QUIET}`,
      ),
      action(
        item,
        'replies',
        'Draft replies',
        `Draft a short reply to each unresolved review comment on this PR, in my style. Do not post anything. Show me the drafts. My style: ${styleText()}`,
      ),
    )
  }
  if (item.ball === 'ready') {
    out.push(
      action(
        item,
        'premerge',
        'Pre-merge check',
        `This PR is approved. Do not merge it. Check that it is safe to merge: CI, conflicts with the base, unresolved threads, commits since the approval. Give me a yes or no with the reasons. ${QUIET}`,
      ),
    )
  }
  if (item.ball === 'them') {
    const who =
      pr.requested.join(', ') ||
      [...new Set(pr.reviews.map(one => one.login))]
        .filter(login => login !== pr.author && !/copilot|\[bot\]/i.test(login))
        .join(', ') ||
      'the reviewers'
    out.push(
      action(
        item,
        'nudge',
        'Draft nudge',
        `Draft a short message I can send to ${who} asking for a review of this PR. Do not send or post anything.\n\n${styleText()}`,
      ),
      action(
        item,
        'self-review',
        'Self-review',
        `Review this PR's diff as a strict reviewer would. List what a reviewer is likely to raise, most serious first. ${QUIET}`,
      ),
      action(
        item,
        'update',
        'Update from base',
        `Merge \`${pr.base}\` into this PR's branch locally. ${LOCAL} Tell me if anything conflicted.`,
        true,
      ),
    )
  }
  if (pr.isDraft) {
    out.push(
      action(
        item,
        'left',
        "What's left",
        `This PR is a draft. Tell me what is left before it can be marked ready: conflicts, failing checks, open threads and unfinished work you can see. ${QUIET}`,
      ),
    )
  }

  return [...out, summarize]
}

export function followUpsFor(item: Item): Action[] {
  return [
    action(
      item,
      'walk',
      'Walk me through',
      'Walk me through the uncommitted changes made for this PR in its checkout, one change at a time, with the review comment or reason behind each. Change nothing.',
    ),
    action(
      item,
      'push',
      'Commit + push',
      'I checked the local changes for this PR. Commit them on the PR\'s branch and push. Then draft, but do not post, a reply for each review comment the changes address.',
      true,
    ),
  ]
}

export function customFor(item: Item, text: string): string {
  return `${intro(item, 'question')} ${text.trim()}`
}

export type PostKind = 'review' | 'replies'
export type ReviewEvent = 'COMMENT' | 'REQUEST_CHANGES' | 'APPROVE'

export const POSTABLE: Record<string, PostKind> = { Review: 'review', 'Re-review': 'review', 'Draft replies': 'replies' }

function postRules(event: ReviewEvent): string {
  const approve =
    event === 'APPROVE'
      ? 'This review approves the PR: that approval is what I confirmed. Never merge or resolve anything.'
      : 'Never approve, merge or resolve anything.'

  return `Post the drafted text exactly as written: do not reword, add to or sign it, and never mention AI, an assistant or a tool. If a draft still holds a placeholder such as <your answer> or TODO, post nothing at all and say which. Post nothing else, and post each comment once. ${approve} Your final message is shown to me as the result: say what was posted with links, and anything you could not post and why, as short markdown.`
}

function tellAuthor(item: Item, what: string, server = cfg.slackServer): string {
  const p = server ? slackTool(server, 'slack_') : ''
  const read = p
    ? `Read Slack only, with the tools whose names start with ${p} and no other Slack tools (load them through ToolSearch, "select:${p}search_users,${p}search_public_and_private,${p}read_thread")`
    : 'Read Slack only (Slack connector tools through ToolSearch, "slack")'
  const missing = p ? ' If those tools are not there, save nothing and say so.' : ''

  return `Then, only if it went through, write one Slack draft for me to send ${item.pr.author} so they know: ${what}. ${read}: find ${item.pr.author}'s Slack name from their GitHub login or email, and the Slack message where they asked me to review or re-review #${item.pr.number}, if there is one. Save the draft with who as their Slack name, a short title, the text in my style below (short, e.g. "approved ${item.pr.number}" or "left another review on ${item.pr.number}, mainly ..."), and link as that Slack message's permalink, or empty to DM them. If I already told them on Slack after it went through, save nothing.${missing} Never send anything on Slack.\n\n${styleText()}\n\n${BLOCK}`
}

export function approvePrompt(item: Item): string {
  return `${intro(item, 'Approve')} I confirmed this in the Workboard: approve this PR as me with \`gh pr review ${item.pr.number} --approve\`${item.isHome && !homeCheckout() ? '' : ` --repo ${item.pr.repo}`}, with no comment body. Do nothing else on GitHub: do not merge, comment or resolve anything. Say whether it was approved, with the link, or why not. ${tellAuthor(item, `I approved #${item.pr.number}`)}`
}

export function postPrompt(item: Item, kind: PostKind, drafts: string, event: ReviewEvent): string {
  const label = kind === 'review' ? 'Post review' : 'Post replies'
  const ask =
    kind === 'review'
      ? `I read the review below in the Workboard and confirmed it: post its draft review comments on this PR as ONE GitHub review with event ${event}, through \`gh api\` (create the review with its body and inline comments in one call). The general comment is the review body. Put each comment that names a file on the changed line in that file it is about, found from the PR's diff; a comment you cannot place on a changed line goes at the end of the body under its file name. The findings above the drafts are for me only: do not post them.`
      : 'I read the drafts below in the Workboard and confirmed them: post each drafted reply as a reply on the review thread it answers, through `gh api` (the pull request review comment replies endpoint). A draft whose thread you cannot find for certain is not posted.'

  const told =
    kind === 'review' && !item.isMine
      ? ` ${tellAuthor(item, event === 'APPROVE' ? `I reviewed and approved #${item.pr.number}` : `I left a review on #${item.pr.number}${event === 'REQUEST_CHANGES' ? ' asking for changes' : ''}, and the main points`)}`
      : ''

  return `${intro(item, label)} ${ask} ${postRules(event)} You may write the request body to one temporary JSON file outside the repository for \`gh api --input\`. Do not edit or delete other files and do not run git commands that change anything.${told}\n\nDrafts:\n\n${drafts}`
}
