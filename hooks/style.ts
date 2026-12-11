import { cfg, has } from './config'

const GENERIC = `Write every message for me to send the way I write: short and plain, in the language I use with that person, no formal openers or sign-offs.
- Never mention AI, an assistant or a tool.`

const FACTS = `Facts first, before writing any message: get right everything it says or implies.
- For each pull request, ticket or branch it touches, read its current state with \`gh pr view <n> --json state,isDraft,baseRefName,mergedAt,reviewDecision,latestReviews\`, \`gh pr list\` or \`git log origin/<branch>\` (read only).
- Use the project facts below for which branch runs where. Never say something is live, or will be checked, on an environment it is not on.
- Read the whole conversation the message answers (the thread or DM around it), so the reply fits what was asked.
- When a fact cannot be confirmed, leave it out or say plainly that I will check; never guess.`

const learned: string[] = []

/** The per-person lines measured from my own Slack messages (Voice), most written-to first. */
export function setLearned(lines: string[]): void {
  learned.splice(0, learned.length, ...lines.filter(one => one.trim() !== ''))
}

export function learnedText(): string {
  return has('voice') && learned.length > 0
    ? `Measured from my own Slack messages, per person (follow these numbers for length, capitals, full stops and greetings):\n${learned.join('\n')}`
    : ''
}

export function styleText({ facts = true }: { facts?: boolean } = {}): string {
  const project = cfg.context ? `Project facts:\n${cfg.context}` : ''
  const measured = learnedText()
  const parts = [cfg.style || GENERIC, ...(measured ? [measured] : []), ...(facts ? [FACTS] : []), ...(project ? [project] : [])]

  return parts.join('\n\n')
}
