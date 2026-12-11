import type { RenderChildren } from 'claude-code'

import type {
  BoardCheck,
  BoardDay,
  BoardGuard,
  BoardJob,
  BoardLoop,
  BoardMatch,
  BoardMerge,
  BoardPr,
  BoardTab,
  BoardTrello,
  BoardVault,
  BoardVaultFound,
  BoardVaultHyp,
  BoardVaultHyps,
  BoardVaultMatch,
  BoardVaultNote,
  BoardVaultText,
  BoardVoice,
  BoardVoiceTry,
  BoardWork,
  GuardRule,
  VoiceRule,
} from '../types'
import { RULES, consentOf, guardLine } from './guard'
import { openOf } from './loops'
import { isDirty, quotesOf, workLine } from './smart'
import type { Hint, Need } from './smart'
import { byList, matchesOf, needsPr, withoutCard } from './trello'
import { card, clip, label, quiet, row, stat } from './ui'
import type { Press, Ui } from './ui'
import { kebab } from './vault'
import { VOICE_RULES } from './voice'

const TASK_MODE: Record<NonNullable<BoardLoop['run']>['mode'], string> = {
  read: 'looks into it',
  work: 'changes code, commits only when you say',
  make: 'creates a document of yours',
  act: 'changes something in Trello, GitHub or Slack',
}

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const NEEDS_SHOWN = 5
const EVENTS_SHOWN = 5
const FACTS_SHOWN = 6

export function since(then: number, now: number): string {
  const ms = now - then
  if (then <= 0 || ms < 0) return ''
  if (ms < HOUR) return `${Math.max(1, Math.round(ms / MINUTE))}m ago`
  if (ms < DAY) return `${Math.round(ms / HOUR)}h ago`

  return `${Math.round(ms / DAY)}d ago`
}

function plural(count: number, one: string): string {
  return `${count} ${one}${count === 1 ? '' : 's'}`
}

export type JobProps = {
  id: string
  job: BoardJob | undefined
  onChat: () => void
  onCopy: (press: Press) => void
  onCopyText: (text: string, what: string) => (press: Press) => void
  onClear: () => void
  post?: RenderChildren
}

export function jobView(ui: Ui, p: JobProps): RenderChildren {
  const { Box, Text, Button, Markdown } = ui
  const { job, id } = p
  if (!job) return null
  const tone = job.status === 'failed' ? 'error' : job.status === 'done' ? 'success' : undefined
  const drafts = job.status === 'done' ? (job.drafts ?? quotesOf(job.text).map(text => ({ who: '', text }))) : []

  return card(
    ui,
    `job-${id}`,
    tone,
    <Box flexDirection="column" gap="xs">
      <Box flexDirection="row" gap="sm" alignItems="center" flexWrap="wrap">
        <Text weight="semibold" color={tone}>
          {job.status === 'running'
            ? `◌ ${job.label} · running in the background`
            : job.status === 'done'
              ? `✓ ${job.label}`
              : `✗ ${job.label} failed`}
        </Text>
        {job.status === 'done' && (
          <Button key={`job-copy-${id}`} plain onPress={p.onCopy} hover={{ underline: true }}>
            {drafts.length > 0 ? 'copy all' : 'copy'}
          </Button>
        )}
        {job.status === 'done' && (
          <Button key={`job-chat-${id}`} plain onPress={p.onChat} hover={{ underline: true }}>
            send to chat
          </Button>
        )}
        <Button key={`job-clear-${id}`} plain dimColor onPress={p.onClear}>
          clear
        </Button>
      </Box>
      {drafts.map((draft, at) => {
        const what = draft.who ? `the draft for ${draft.who}` : 'the draft'

        return card(
          ui,
          `job-draft-${id}-${at}`,
          'warning',
          <Box flexDirection="column" gap="xs">
            {label(ui, draft.who ? `Draft for ${draft.who}` : 'Draft')}
            <Text>{draft.text}</Text>
            <Box flexDirection="row">
              <Button
                key={`job-draft-copy-${id}-${at}`}
                variant="primary"
                onPress={p.onCopyText(draft.text, what)}
              >
                Copy draft
              </Button>
            </Box>
          </Box>,
        )
      })}
      {job.status === 'done' && p.post}
      {job.text !== '' && <Markdown key={`job-text-${id}`} text={job.text} />}
    </Box>,
  )
}

export type NextProps = { need: Need | undefined; onShow: (need: Need) => void }

export function nextView(ui: Ui, p: NextProps): RenderChildren {
  const { Box, Text, Button } = ui
  const { need } = p

  return (
    <Box
      key="next"
      flexDirection="row"
      gap="sm"
      alignItems="center"
      paddingX="sm"
      paddingY="xs"
      borderStyle="bold"
      borderColor={need ? need.tone : 'success'}
    >
      <Box flexDirection="column" flexGrow={1} flexShrink={1}>
        <Text size="caption" weight="bold" color={need ? need.tone : 'success'}>
          {need ? `NEXT · ${need.tag.toUpperCase()}` : 'ALL CLEAR'}
        </Text>
        <Text weight="semibold" wrap="truncate-end">
          {need ? need.text : 'Nothing needs you right now.'}
        </Text>
      </Box>
      {need && (
        <Button key="next-show" variant="primary" onPress={() => p.onShow(need)}>
          Open
        </Button>
      )}
    </Box>
  )
}

export type NowProps = {
  needs: Need[]
  counts: { you: number; drafts: number; waiting: number; dirty: number }
  day: BoardDay
  hasSettings: boolean
  onShow: (need: Need) => void
  onTab: (tab: BoardTab) => void
  onCapture: (note: string) => void
  onMeetings: () => void
  onDay: () => void
  onCopyDay: (text: string, press: Press) => void
  job: (key: string, id: string) => RenderChildren
  parts: { capture: boolean; meetings: boolean; day: boolean; slack: boolean; vault: boolean }
  onSlack: () => void
  onVaultDay: () => void
  onHandoff: () => void
}

function dayView(ui: Ui, p: NowProps): RenderChildren {
  const { Box, Text, Button } = ui
  const { day } = p
  const again = (text: string) => (
    <Button key="day-run" plain onPress={p.onDay} hover={{ underline: true }}>
      {text}
    </Button>
  )

  return (
    <Box key="day" flexDirection="column" gap="xs">
      {label(ui, 'Today', undefined, day.status === 'done' ? again('refresh') : undefined)}
      {day.status === 'idle' && (
        <Box flexDirection="row" gap="sm" alignItems="center" flexWrap="wrap">
          <Button key="day-run" variant="secondary" onPress={p.onDay}>
            Write my timesheet line
          </Button>
          {quiet(ui, 'from today’s commits, reviews and closed loops')}
        </Box>
      )}
      {day.status === 'running' && <Text dimColor>◌ Reading today’s commits and reviews…</Text>}
      {day.status === 'failed' && (
        <Box flexDirection="row" gap="sm" alignItems="center" flexWrap="wrap">
          <Text color="error">{day.error}</Text>
          {again('try again')}
        </Box>
      )}
      {day.status === 'done' &&
        card(
          ui,
          'day-card',
          undefined,
          <Box flexDirection="column" gap="xs">
            <Text>{day.line}</Text>
            <Text size="footnote" dimColor>
              {day.short}
            </Text>
            <Box flexDirection="row" gap="xs" flexWrap="wrap">
              <Button
                key="day-copy"
                variant="primary"
                onPress={(press: Press) => p.onCopyDay(day.line, press)}
              >
                Copy
              </Button>
              <Button
                key="day-copy-short"
                variant="secondary"
                onPress={(press: Press) => p.onCopyDay(day.short, press)}
              >
                Copy short
              </Button>
              {p.parts.vault && (
                <Button key="day-vault" variant="secondary" onPress={p.onVaultDay}>
                  Save to vault
                </Button>
              )}
            </Box>
            {day.facts.slice(0, FACTS_SHOWN).map(fact => (
              <Text size="caption" dimColor wrap="truncate-end">
                {fact}
              </Text>
            ))}
          </Box>,
        )}
    </Box>
  )
}

export function nowView(ui: Ui, p: NowProps): RenderChildren {
  const { Box, Text, Button, Input } = ui
  const shown = p.needs.slice(0, NEEDS_SHOWN)
  const more = p.needs.length - shown.length

  return (
    <Box key="view-now" flexDirection="column" gap="md">
      <Box flexDirection="row" gap="xs" flexWrap="wrap">
        {stat(ui, {
          id: 'you',
          value: p.counts.you,
          name: 'your move',
          tone: 'warning',
          onPress: () => p.onTab('prs'),
        })}
        {stat(ui, {
          id: 'drafts',
          value: p.counts.drafts,
          name: 'to send',
          tone: 'warning',
          onPress: () => p.onTab('loops'),
        })}
        {stat(ui, {
          id: 'waiting',
          value: p.counts.waiting,
          name: 'waiting',
          tone: 'suggestion',
          onPress: () => p.onTab('loops'),
        })}
        {stat(ui, {
          id: 'dirty',
          value: p.counts.dirty,
          name: 'not pushed',
          tone: 'error',
          onPress: () => p.onTab('loops'),
        })}
      </Box>
      <Box flexDirection="column" gap="xs">
        {label(ui, 'Needs you', p.needs.length)}
        {shown.length === 0 && quiet(ui, 'Nothing. Everything is waiting on someone else.')}
        {shown.map((need, at) =>
          row(ui, {
            id: `need-${at}`,
            pressKey: `need-show-${at}`,
            tone: need.tone,
            title: need.text,
            meta: (
              <Text size="footnote" color={need.tone}>
                {need.tag}
              </Text>
            ),
            onPress: () => p.onShow(need),
          }),
        )}
        {more > 0 && quiet(ui, `and ${more} more in the other tabs`)}
      </Box>
      {p.parts.capture && (
      <Box flexDirection="column" gap="xs">
        {label(ui, 'Capture')}
        <Input
          key="inbox"
          placeholder="Type or dictate: tell Priya the fix is pushed, still need the CSV from Tomas"
          submitLabel="file it"
          value=""
          onSubmit={(value: string) => p.onCapture(value)}
        />
        {p.job('inbox', 'inbox')}
        {(p.parts.meetings || p.parts.slack) && (
          <Box flexDirection="row" gap="sm" alignItems="center" flexWrap="wrap">
            {p.parts.meetings && (
              <Button key="meetings" plain onPress={p.onMeetings} hover={{ underline: true }}>
                Pull from my meetings
              </Button>
            )}
            {p.parts.slack && (
              <Button key="now-slack" plain onPress={p.onSlack} hover={{ underline: true }}>
                Pull from Slack
              </Button>
            )}
          </Box>
        )}
        {p.parts.meetings && p.job('meetings', 'meetings')}
        {p.parts.slack && p.job('replies', 'now-replies')}
      </Box>
      )}
      {p.parts.day && dayView(ui, p)}
      {!p.hasSettings && quiet(ui, 'Using the defaults. Add .claude/workboard.json to choose which parts show.')}
      {p.parts.vault && (
        <Box flexDirection="row" gap="sm" alignItems="center" flexWrap="wrap">
          <Button key="vault-handoff" variant="secondary" onPress={p.onHandoff}>
            Write a session handoff
          </Button>
          {quiet(ui, 'the chat writes it into your vault for the next session')}
        </Box>
      )}
    </Box>
  )
}

export type LoopsProps = {
  loops: BoardLoop[]
  work: BoardWork[]
  openId: string
  sendAskId: string
  editId: string
  isClosedShown: boolean
  now: number
  hintOf: (loop: BoardLoop) => Hint | undefined
  onToggle: (loop: BoardLoop) => void
  onCopy: (loop: BoardLoop, press: Press) => void
  onAskSend: (loop: BoardLoop) => void
  onCancelSend: () => void
  onSlackDraft: (loop: BoardLoop) => void
  onEdit: (loop: BoardLoop) => void
  onEditText: (text: string) => void
  onSave: (loop: BoardLoop, text?: string) => void
  onSaveSend: (loop: BoardLoop, text?: string) => void
  onCancelEdit: () => void
  onClose: (loop: BoardLoop) => void
  onReopen: (loop: BoardLoop) => void
  onRemove: (loop: BoardLoop) => void
  onNudge: (loop: BoardLoop) => void
  onRunTask: (loop: BoardLoop) => void
  onShowFile: (loop: BoardLoop) => void
  prActionOf: (loop: BoardLoop) => string | undefined
  onReplies: () => void
  onShowWork: (work: BoardWork) => void
  onPushWork: (work: BoardWork) => void
  onToggleClosed: () => void
  job: (key: string, id: string) => RenderChildren
  isSlack: boolean
  isVault: boolean
  onNote: (loop: BoardLoop) => void
}

export function loopsView(ui: Ui, p: LoopsProps): RenderChildren {
  const { Box, Text, Button, Link, Input } = ui
  const drafts = openOf(p.loops, 'draft')
  const waiting = openOf(p.loops, 'waiting')
  const tasks = openOf(p.loops, 'task')
  const closed = p.loops.filter(loop => loop.closedAt > 0).sort((a, b) => b.closedAt - a.closedAt)
  const dirty = p.work.filter(isDirty)

  const body = (loop: BoardLoop) =>
    card(
      ui,
      `loop-card-${loop.id}`,
      loop.kind === 'draft' ? 'warning' : loop.kind === 'task' ? 'success' : 'suggestion',
      <Box flexDirection="column" gap="xs">
        {p.editId === loop.id ? (
          <Box key={`loop-edit-${loop.id}`} flexDirection="column" gap="xs">
            <Input
              key={`loop-edit-input-${loop.id}`}
              rows={6}
              autoFocus
              value={loop.text}
              submitLabel="save, then to drafts"
              onInput={(value: string) => p.onEditText(value)}
              onSubmit={(value: string) => p.onSaveSend(loop, value)}
            />
            <Box flexDirection="row" gap="xs" flexWrap="wrap">
              <Button
                key={`loop-edit-send-${loop.id}`}
                variant="primary"
                onPress={() => p.onSaveSend(loop)}
              >
                Save, then to drafts…
              </Button>
              <Button key={`loop-edit-save-${loop.id}`} variant="secondary" onPress={() => p.onSave(loop)}>
                Save
              </Button>
              <Button key={`loop-edit-cancel-${loop.id}`} plain dimColor onPress={p.onCancelEdit}>
                cancel
              </Button>
            </Box>
          </Box>
        ) : (
          <Text>{loop.text || 'No text was saved for this one.'}</Text>
        )}
        {loop.attachment && p.editId !== loop.id && (
          <Box key={`loop-attachment-${loop.id}`} flexDirection="row" gap="xs" alignItems="center" flexWrap="wrap">
            <Text size="footnote" weight="medium">{`📎 ${loop.attachment.split('/').pop() || loop.attachment}`}</Text>
            {/^https?:\/\//.test(loop.attachment) ? (
              <Link href={loop.attachment} label="Open doc" />
            ) : (
              <Button key={`loop-file-${loop.id}`} plain onPress={() => p.onShowFile(loop)} hover={{ underline: true }}>
                Show in Finder
              </Button>
            )}
          </Box>
        )}
        {loop.kind === 'task' && loop.run && p.editId !== loop.id && (
          <Text size="footnote" dimColor>
            {`${p.prActionOf(loop) ?? `Runs in your main chat · ${TASK_MODE[loop.run.mode]}`}${loop.run.repo ? ` · ${loop.run.repo}` : ''} · ${clip(loop.run.prompt, 220)}`}
          </Text>
        )}
        {p.editId === loop.id ? undefined : p.sendAskId === loop.id ? (
          <Box key={`loop-confirm-${loop.id}`} flexDirection="column" gap="xs">
            <Text color="warning" weight="semibold">
              {`Put this in your Slack drafts for ${loop.who || 'them'}, exactly as written?`}
            </Text>
            {quiet(ui, 'It goes into your Slack drafts in that conversation. You press Enter in Slack, so it is sent from your own app.')}
            {loop.attachment && quiet(ui, /^https?:\/\//.test(loop.attachment) ? 'The doc link goes at the end of the message.' : `${loop.attachment.split('/').pop() || 'The file'} is uploaded to your Slack privately and its link goes at the end of the message, so it is shared when you send.`)}
            <Box flexDirection="row" gap="xs" flexWrap="wrap">
              <Button
                key={`loop-draft-yes-${loop.id}`}
                variant="primary"
                onPress={() => p.onSlackDraft(loop)}
              >
                Put in Slack drafts
              </Button>
              <Button key={`loop-send-no-${loop.id}`} variant="secondary" onPress={p.onCancelSend}>
                Cancel
              </Button>
            </Box>
          </Box>
        ) : (
          <Box flexDirection="row" gap="xs" flexWrap="wrap" alignItems="center">
            {loop.kind === 'draft' && p.isSlack && (
              <Button
                key={`loop-send-${loop.id}`}
                variant="primary"
                onPress={() => p.onAskSend(loop)}
              >
                To Slack drafts…
              </Button>
            )}
            {loop.kind === 'draft' && (
              <Button key={`loop-edit-${loop.id}`} variant="secondary" onPress={() => p.onEdit(loop)}>
                Edit
              </Button>
            )}
            {loop.kind === 'draft' && (
              <Button
                key={`loop-copy-${loop.id}`}
                variant={p.isSlack ? 'secondary' : 'primary'}
                onPress={(press: Press) => p.onCopy(loop, press)}
              >
                Copy
              </Button>
            )}
            {loop.kind === 'waiting' && (
              <Button key={`loop-nudge-${loop.id}`} variant="primary" onPress={() => p.onNudge(loop)}>
                Draft a nudge
              </Button>
            )}
            {loop.kind === 'task' && (
              <Button key={`loop-run-${loop.id}`} variant="primary" onPress={() => p.onRunTask(loop)}>
                {loop.run?.label ?? 'Start on it'}
              </Button>
            )}
            <Button key={`loop-done-${loop.id}`} variant="secondary" onPress={() => p.onClose(loop)}>
              {loop.kind === 'draft' ? 'Mark as sent' : loop.kind === 'task' ? 'Done' : 'Got the answer'}
            </Button>
            {p.isVault && (
              <Button key={`loop-note-${loop.id}`} plain onPress={() => p.onNote(loop)} hover={{ underline: true }}>
                Save as note
              </Button>
            )}
            <Button key={`loop-remove-${loop.id}`} plain dimColor onPress={() => p.onRemove(loop)}>
              delete
            </Button>
            {loop.link !== '' && (
              <Link href={loop.link} label={/slack\.com\//.test(loop.link) ? 'Open in Slack' : 'Open the pull request'} />
            )}
          </Box>
        )}
        {p.job(`loop:${loop.id}`, `loop-${loop.id}`)}
      </Box>,
    )

  const loopRow = (loop: BoardLoop) => {
    const hint = p.hintOf(loop)
    const who = loop.who || (loop.kind === 'draft' ? 'Draft' : loop.kind === 'task' ? 'To do' : 'Waiting')

    return row(ui, {
      id: `loop-row-${loop.id}`,
      pressKey: `loop-${loop.id}`,
      tone: hint?.tone ?? (loop.kind === 'draft' ? 'warning' : loop.kind === 'task' ? 'success' : 'suggestion'),
      title: loop.title,
      isOpen: p.openId === loop.id,
      meta: (
        <Text size="footnote" wrap="truncate-end">
          <Text weight="semibold">{who}</Text>
          <Text dimColor>{` · ${since(loop.createdAt, p.now) || 'just now'}`}</Text>
          {hint && <Text color={hint.tone}>{` · ${hint.text}`}</Text>}
        </Text>
      ),
      onPress: () => p.onToggle(loop),
      detail: body(loop),
    })
  }

  return (
    <Box key="view-loops" flexDirection="column" gap="md">
      {dirty.length > 0 && (
        <Box flexDirection="column" gap="xs">
          {label(ui, 'Not pushed', dirty.length)}
          {dirty.map(work => (
            <Box key={`work-${work.repo}`} flexDirection="column" gap="xs">
              <Box flexDirection="row" gap="xs" alignItems="flex-start">
                <Text color="error">●</Text>
                <Box flexDirection="column" flexGrow={1} flexShrink={1}>
                  <Text wrap="truncate-end">
                    <Text weight="medium">{work.repo}</Text>
                    <Text dimColor>{` · ${work.branch}`}</Text>
                  </Text>
                  <Text size="footnote" color="warning">
                    {workLine(work)}
                  </Text>
                </Box>
              </Box>
              <Box flexDirection="row" gap="xs" flexWrap="wrap">
                <Button
                  key={`work-show-${work.repo}`}
                  variant="secondary"
                  onPress={() => p.onShowWork(work)}
                >
                  Summarize changes
                </Button>
                <Button
                  key={`work-push-${work.repo}`}
                  variant="secondary"
                  onPress={() => p.onPushWork(work)}
                >
                  Commit + push
                </Button>
              </Box>
              {p.job(`work:${work.repo}`, `work-${work.repo}`)}
            </Box>
          ))}
        </Box>
      )}
      {p.isSlack && (
        <Box flexDirection="column" gap="xs">
          <Box flexDirection="row" gap="sm" alignItems="center" flexWrap="wrap">
            <Button key="loops-replies" plain onPress={p.onReplies} hover={{ underline: true }}>
              Pull from Slack
            </Button>
            {quiet(ui, 'closes what is done, adds replies you owe · checks Slack every minute')}
          </Box>
          {p.job('replies', 'replies')}
        </Box>
      )}
      {tasks.length > 0 && (
        <Box flexDirection="column" gap="xs">
          {label(ui, 'To do', tasks.length)}
          {quiet(ui, 'asked of you on Slack, in meetings or in a note · a button sends the task to your main chat')}
          {tasks.map(loopRow)}
        </Box>
      )}
      <Box flexDirection="column" gap="xs">
        {label(ui, 'To send', drafts.length)}
        {drafts.length === 0 && quiet(ui, 'No unsent drafts.')}
        {drafts.map(loopRow)}
      </Box>
      <Box flexDirection="column" gap="xs">
        {label(
          ui,
          'Waiting on',
          waiting.length,
        )}
        {waiting.length === 0 && quiet(ui, 'Nothing is waiting on anyone.')}
        {waiting.map(loopRow)}
      </Box>
      {closed.length > 0 && (
        <Box flexDirection="column" gap="xs">
          <Button key="loops-closed" plain dimColor onPress={p.onToggleClosed}>
            {p.isClosedShown ? '▾ Hide done' : `▸ Show ${closed.length} done`}
          </Button>
          {p.isClosedShown &&
            closed.map(loop => (
              <Box key={`loop-closed-${loop.id}`} flexDirection="column">
                <Box flexDirection="row" gap="sm" alignItems="center">
                  <Text dimColor wrap="truncate-end">
                    {`✓ ${loop.who || loop.kind} · ${loop.title} · ${since(loop.closedAt, p.now)}`}
                  </Text>
                  <Button key={`loop-reopen-${loop.id}`} plain onPress={() => p.onReopen(loop)}>
                    reopen
                  </Button>
                  <Button key={`loop-drop-${loop.id}`} plain dimColor onPress={() => p.onRemove(loop)}>
                    delete
                  </Button>
                </Box>
                {loop.note !== '' && (
                  <Text size="footnote" color="success">
                    {loop.note}
                  </Text>
                )}
              </Box>
            ))}
        </Box>
      )}
    </Box>
  )
}

export type ChecksProps = {
  parts: { check: boolean; merge: boolean }
  check: BoardCheck
  merge: BoardMerge
  branches: { value: string; label: string }[]
  a: string
  b: string
  now: number
  onRun: (args: string) => void
  onChat: () => void
  onPickA: (value: string) => void
  onPickB: (value: string) => void
  onMerge: () => void
  onMergeChat: () => void
}

function failures(ui: Ui, lines: string[]): RenderChildren[] {
  const { Text } = ui

  return lines.map(line => (
    <Text mono size="footnote" color="error">
      {line}
    </Text>
  ))
}

function mergeView(ui: Ui, p: ChecksProps): RenderChildren {
  const { Box, Text, Button, Select } = ui
  const { merge } = p
  const isBad = merge.conflicts.length > 0 || merge.newFailures.length > 0
  const canRun = p.a !== '' && p.b !== '' && p.a !== p.b

  return (
    <Box key="merge" flexDirection="column" gap="xs">
      {label(ui, 'Two pull requests together')}
      {p.branches.length < 2 ? (
        quiet(ui, 'Needs two open pull requests in this repository.')
      ) : (
        <Box flexDirection="column" gap="xs">
          <Select key="merge-a" label="First" options={p.branches} value={p.a} onSelect={p.onPickA} />
          <Select key="merge-b" label="Second" options={p.branches} value={p.b} onSelect={p.onPickB} />
          <Box flexDirection="row" gap="sm" alignItems="center" flexWrap="wrap">
            <Button
              key="merge-run"
              variant={canRun ? 'primary' : 'secondary'}
              onPress={() => (canRun ? p.onMerge() : undefined)}
            >
              {merge.status === 'running' ? 'Running…' : 'Check them together'}
            </Button>
            {merge.status === 'done' && (
              <Button key="merge-chat" plain onPress={p.onMergeChat} hover={{ underline: true }}>
                send to chat
              </Button>
            )}
            {!canRun && quiet(ui, 'pick two different ones')}
          </Box>
        </Box>
      )}
      {merge.status === 'failed' && <Text color="error">{merge.error}</Text>}
      {merge.status === 'done' &&
        card(
          ui,
          'merge-result',
          isBad ? 'error' : 'success',
          <Box flexDirection="column" gap="xs">
            <Text weight="bold" color={isBad ? 'error' : 'success'}>
              {merge.conflicts.length > 0
                ? `✗ ${plural(merge.conflicts.length, 'file')} in conflict`
                : merge.newFailures.length > 0
                  ? `✗ ${plural(merge.newFailures.length, 'failure')} only with both in`
                  : '✓ They merge cleanly and break nothing together'}
            </Text>
            <Text size="footnote" dimColor>
              {`${merge.a} + ${merge.b} · ${since(merge.finishedAt, p.now) || 'just now'}`}
            </Text>
            {failures(ui, [...merge.conflicts, ...merge.newFailures])}
            {merge.conflicts.length === 0 && (
              <Text size="footnote" dimColor>
                {`${merge.run} tests on the merge · ${merge.failed} failing in all · ${plural(merge.modules.length, 'test file')}`}
              </Text>
            )}
          </Box>,
        )}
    </Box>
  )
}

export function checksView(ui: Ui, p: ChecksProps): RenderChildren {
  const { Box, Text, Button, Input } = ui
  const { check } = p
  const isBad = check.newFailures.length > 0

  return (
    <Box key="view-checks" flexDirection="column" gap="md">
      {p.parts.check && (
      <Box flexDirection="column" gap="xs">
        {label(ui, 'My change')}
        <Box flexDirection="row" gap="sm" flexWrap="wrap" alignItems="center">
          <Button key="check-run" variant="primary" onPress={() => p.onRun('')}>
            {check.status === 'running' ? 'Running…' : 'Run check'}
          </Button>
          {check.status === 'done' && (
            <Button key="check-chat" plain onPress={p.onChat} hover={{ underline: true }}>
              send to chat
            </Button>
          )}
          {check.status === 'idle' && quiet(ui, 'tests of the files you changed, new failures only')}
        </Box>
        <Input
          key="check-args"
          placeholder="Optional: test files, modules, or --base <ref>"
          submitLabel="run"
          value=""
          onSubmit={(value: string) => p.onRun(value)}
        />
        {check.status === 'failed' && <Text color="error">{`Check failed: ${check.error}`}</Text>}
        {check.status === 'done' &&
          card(
            ui,
            'check-result',
            isBad ? 'error' : 'success',
            <Box flexDirection="column" gap="xs">
              <Text weight="bold" color={isBad ? 'error' : 'success'}>
                {isBad ? `✗ ${plural(check.newFailures.length, 'new failure')}` : '✓ No new failures'}
              </Text>
              <Text size="footnote" dimColor>
                {`${check.run} tests run · ${check.failed} failing in all (old ones included) · ${check.added} new tests · ${check.fixed.length} fixed · ${since(check.finishedAt, p.now)}`}
              </Text>
              {failures(ui, check.newFailures)}
              <Text size="footnote" dimColor>
                {`Compared with ${check.base} · ${plural(check.modules.length, 'test file')}`}
              </Text>
              {check.modules.map(name => (
                <Text mono size="caption" dimColor>
                  {name.replace(/^app\.tests\./, '')}
                </Text>
              ))}
            </Box>,
          )}
      </Box>
      )}
      {p.parts.merge && mergeView(ui, p)}
    </Box>
  )
}

export type TrelloProps = {
  trello: BoardTrello
  prs: BoardPr[]
  mine: BoardPr[]
  labelOf: (url: string) => string
  now: number
  onSync: () => void
  onFind: (prs: BoardPr[]) => void
  onAttach: (matches: BoardMatch[]) => void
  onSkip: (match: BoardMatch) => void
  job: (key: string, id: string) => RenderChildren
}

export function trelloView(ui: Ui, p: TrelloProps): RenderChildren {
  const { Box, Text, Button, Link } = ui
  const { trello } = p
  const loose = withoutCard(trello, p.mine)
  const numberOf = (url: string) => `#${url.split('/').pop() ?? ''}`
  const matches = matchesOf(trello, loose)
  const matched = new Set(matches.map(one => one.pr))
  const unplaced = loose.filter(pr => !matched.has(pr.url))
  const sure = matches.filter(one => one.sure === 'high')
  const titleOf = (url: string) => p.mine.find(pr => pr.url === url)?.title ?? ''

  return (
    <Box key="view-trello" flexDirection="column" gap="md">
      <Box flexDirection="column" gap="xs">
        <Box flexDirection="row" gap="sm" flexWrap="wrap" alignItems="center">
          <Text dimColor>
            {trello.fetchedAt > 0
              ? `${trello.cards.length} of your cards · as of ${since(trello.fetchedAt, p.now)}`
              : 'No Trello snapshot yet.'}
          </Text>
          <Button key="trello-sync" variant="secondary" onPress={p.onSync}>
            Sync from Trello
          </Button>
        </Box>
        {p.job('trello', 'trello')}
      </Box>
      {matches.length > 0 && (
        <Box key="trello-matches" flexDirection="column" gap="xs">
          {label(
            ui,
            'Suggested cards',
            matches.length,
            sure.length > 1 ? (
              <Button key="trello-attach-all" plain onPress={() => p.onAttach(sure)} hover={{ underline: true }}>
                {`attach the ${sure.length} sure ones`}
              </Button>
            ) : undefined,
          )}
          {matches.map(one => {
            const id = numberOf(one.pr).slice(1)

            return (
              <Box key={`trello-match-${id}`} flexDirection="column" gap="xs">
                <Text size="footnote" wrap="truncate-end">
                  <Text color={one.sure === 'high' ? 'success' : one.sure === 'medium' ? 'warning' : 'inactive'}>● </Text>
                  <Text weight="medium">{`${numberOf(one.pr)} → ${one.card}`}</Text>
                  <Text>{` ${one.cardTitle || titleOf(one.pr)}`}</Text>
                </Text>
                <Text size="caption" dimColor wrap="truncate-end">
                  {`${one.sure} · ${one.why || 'suggested'}${titleOf(one.pr) ? ` · PR: ${titleOf(one.pr)}` : ''}`}
                </Text>
                <Box flexDirection="row" gap="xs" flexWrap="wrap" alignItems="center">
                  <Button key={`trello-attach-${id}`} variant="primary" onPress={() => p.onAttach([one])}>
                    {`Attach to ${one.card}`}
                  </Button>
                  <Button key={`trello-skip-${id}`} plain dimColor onPress={() => p.onSkip(one)}>
                    not this card
                  </Button>
                  {one.cardUrl !== '' && <Link href={one.cardUrl} label="Open card" />}
                </Box>
              </Box>
            )
          })}
          {p.job('trello-attach', 'trello-attach')}
        </Box>
      )}
      {unplaced.length > 0 && (
        <Box key="trello-loose" flexDirection="column" gap="xs">
          {label(
            ui,
            'Pull requests without a card',
            unplaced.length,
            <Button key="trello-find" plain onPress={() => p.onFind(unplaced)} hover={{ underline: true }}>
              find their cards
            </Button>,
          )}
          {unplaced.map(pr => (
            <Text size="footnote" wrap="truncate-end">
              <Text color="warning">● </Text>
              {`#${pr.number} ${pr.title}`}
            </Text>
          ))}
        </Box>
      )}
      {p.job('trello-find', 'trello-find')}
      {byList(trello.cards).map(group => (
        <Box key={`trello-list-${group.list}`} flexDirection="column" gap="xs">
          {label(ui, group.list, group.cards.length)}
          {group.cards.map(one => (
            <Box key={`trello-card-${one.number}`} flexDirection="column">
              <Link href={one.url} label={`${one.number} ${one.title}`} />
              {one.prs.map(url => (
                <Text size="footnote" dimColor>
                  {`↳ PR ${numberOf(url)}${p.labelOf(url) ? ` · ${p.labelOf(url)}` : ''}`}
                </Text>
              ))}
              {needsPr(one) && (
                <Text size="footnote" color="warning">
                  no pull request attached
                </Text>
              )}
            </Box>
          ))}
        </Box>
      ))}
    </Box>
  )
}

export type GuardProps = {
  guard: BoardGuard
  isOpen: boolean
  now: number
  today: number
  onOpen: () => void
  onRule: (rule: GuardRule) => void
  onSwitch: () => void
}

export function guardView(ui: Ui, p: GuardProps): RenderChildren {
  const { Box, Text, Button } = ui
  const { guard } = p
  const events = guard.events.slice(0, EVENTS_SHOWN)

  return (
    <Box key="guard" flexDirection="column" gap="xs">
      <Box flexDirection="row" gap="xs" alignItems="center">
        <Text color={guard.isOn ? 'success' : 'inactive'}>{guard.isOn ? '◆' : '◇'}</Text>
        <Button key="guard-open" plain dimColor onPress={p.onOpen} hover={{ underline: true }}>
          {`${guardLine(guard, p.today)} ${p.isOpen ? '▾' : '▸'}`}
        </Button>
      </Box>
      {p.isOpen &&
        card(
          ui,
          'guard-card',
          undefined,
          <Box flexDirection="column" gap="xs">
            {RULES.map(rule => {
              const isOff = !guard.isOn || guard.off.includes(rule.id)

              return (
                <Box key={`guard-row-${rule.id}`} flexDirection="row" gap="xs" alignItems="flex-start">
                  <Button
                    key={`guard-rule-${rule.id}`}
                    plain
                    onPress={() => p.onRule(rule.id)}
                    hover={{ underline: true }}
                  >
                    <Text color={isOff ? 'inactive' : 'success'}>{isOff ? '○ ' : '● '}</Text>
                    <Text weight="medium" dimColor={isOff}>
                      {rule.name}
                    </Text>
                  </Button>
                  <Box flexGrow={1} flexShrink={1}>
                    <Text size="footnote" dimColor wrap="truncate-end">
                      {isOff ? 'off' : rule.does}
                    </Text>
                  </Box>
                </Box>
              )
            })}
            <Box flexDirection="row" gap="sm" alignItems="center" flexWrap="wrap">
              <Button key="guard-switch" variant="secondary" onPress={p.onSwitch}>
                {guard.isOn ? 'Turn the guard off' : 'Turn the guard on'}
              </Button>
              {quiet(ui, 'press a rule to switch it')}
            </Box>
            {guard.isOn &&
              quiet(
                ui,
                `Your last message allows: ${consentOf(guard.said).join(', ') || 'nothing, so a commit, push, merge or post asks you first'}`,
              )}
            {events.length > 0 && label(ui, 'Lately')}
            {events.map(event => (
              <Text size="footnote" wrap="truncate-end">
                <Text color={event.decision === 'ask' ? 'warning' : 'error'}>
                  {event.decision === 'ask' ? 'asked' : 'stopped'}
                </Text>
                <Text dimColor>{` · ${event.what} · ${since(event.at, p.now) || 'just now'} · `}</Text>
                <Text mono dimColor>
                  {clip(event.command, 60)}
                </Text>
              </Text>
            ))}
          </Box>,
        )}
    </Box>
  )
}

export type VoiceProps = {
  voice: BoardVoice
  person: string
  tried: BoardVoiceTry
  ask: string
  months: number
  now: number
  onFetch: () => void
  onBackfill: () => void
  onIngest: () => void
  onReembed: () => void
  onPerson: (person: string) => void
  onTry: (intent: string) => void
  onAskDelete: (key: string) => void
  onCancelDelete: () => void
  onDelete: () => void
  onLint: () => void
  onRule: (rule: VoiceRule) => void
}

const VOICE_SHOWN = 5

export function voiceView(ui: Ui, p: VoiceProps): RenderChildren {
  const { Box, Text, Button, Input, Select } = ui
  const { stats, job } = p.voice
  const isBusy = job.status === 'running'
  const picked = stats.people.find(one => one.person === p.person) ?? stats.people[0]
  const isResume = stats.backfillDone === 0 && stats.backfillBefore !== ''
  const backfillLabel = isResume ? 'Resume backfill' : stats.backfillDone > 0 ? 'Backfill again' : `Backfill ${p.months} months`
  const tried = p.tried.person === picked?.person ? p.tried : undefined
  const confirm = (what: string) => (
    <Box flexDirection="column" gap="xs">
      <Text color="warning" weight="semibold">{`Forget ${what} for good? It is deleted from this Mac and cannot be undone.`}</Text>
      <Box flexDirection="row" gap="xs">
        <Button key="voice-del-yes" variant="primary" onPress={p.onDelete}>
          Yes, forget it
        </Button>
        <Button key="voice-del-no" plain dimColor onPress={p.onCancelDelete}>
          cancel
        </Button>
      </Box>
    </Box>
  )

  return (
    <Box key="view-voice" flexDirection="column" gap="md">
      <Box flexDirection="column" gap="xs">
        {label(ui, 'Voice')}
        <Text>
          <Text weight="semibold">{`${stats.messages} messages`}</Text>
          <Text dimColor>{` · ${stats.peopleCount} people · ${stats.embedded} embedded`}</Text>
        </Text>
        <Text size="footnote">
          <Text color={stats.isModel ? 'success' : 'warning'}>{stats.isModel ? '● model ready' : '○ model not downloaded'}</Text>
          <Text dimColor>{` · ${stats.lastIngest > 0 ? `last ingest ${since(stats.lastIngest, p.now) || 'just now'}` : 'nothing ingested yet'}${stats.backfillDone > 0 ? ` · backfilled ${since(stats.backfillDone, p.now) || 'just now'}` : ''}`}</Text>
        </Text>
        {stats.error !== '' && <Text color="error">{`Voice store: ${stats.error}`}</Text>}
        <Box flexDirection="row" gap="xs" flexWrap="wrap">
          {!stats.isModel && (
            <Button key="voice-fetch" variant="primary" onPress={() => (isBusy ? undefined : p.onFetch())}>
              Download the model (135 MB)
            </Button>
          )}
          <Button key="voice-backfill" variant={stats.isModel && stats.backfillDone === 0 ? 'primary' : 'secondary'} onPress={() => (isBusy ? undefined : p.onBackfill())}>
            {backfillLabel}
          </Button>
          <Button key="voice-ingest" variant="secondary" onPress={() => (isBusy ? undefined : p.onIngest())}>
            Ingest new
          </Button>
          {stats.isModel && (
            <Button key="voice-reembed" plain dimColor onPress={() => (isBusy ? undefined : p.onReembed())}>
              re-embed all
            </Button>
          )}
        </Box>
        {job.status !== 'idle' && (
          <Text key="voice-job" size="footnote" color={job.status === 'failed' ? 'error' : job.status === 'done' ? 'success' : undefined} dimColor={job.status === 'running'}>
            {`${job.status === 'running' ? '◌' : job.status === 'done' ? '✓' : '✗'} ${job.what}: ${job.text}`}
          </Text>
        )}
        {quiet(ui, 'Your own Slack messages, kept only on this Mac in ~/.claude/workboard/style. Only the model download goes online; drafts are written from the closest examples.')}
      </Box>
      {stats.people.length > 0 && picked && (
        <Box flexDirection="column" gap="xs">
          {label(ui, 'People', stats.peopleCount)}
          <Select
            key="voice-person"
            label="Person"
            options={stats.people.map(one => ({ value: one.person, label: `${one.person} · ${one.count}` }))}
            value={picked.person}
            onSelect={p.onPerson}
          />
          {picked.line !== '' && quiet(ui, picked.line.replace(/^- /, ''))}
          <Input
            key="voice-try"
            placeholder="Try an intent: tell them the fix is pushed"
            submitLabel="find"
            value=""
            onSubmit={(value: string) => (value.trim() ? p.onTry(value.trim()) : undefined)}
          />
          {tried?.status === 'running' && quiet(ui, `◌ Looking for “${clip(tried.intent, 60)}”…`)}
          {tried?.status === 'failed' && <Text color="error">{tried.note}</Text>}
          {tried?.status === 'done' && tried.note !== '' && quiet(ui, tried.note)}
          {tried?.status === 'done' &&
            tried.examples.map((one, at) => (
              <Box key={`voice-example-${at}`} flexDirection="row" gap="xs" alignItems="flex-start">
                <Box flexGrow={1} flexShrink={1} flexDirection="column">
                  <Text size="footnote">{one.text}</Text>
                  {one.context !== '' && (
                    <Text size="caption" dimColor wrap="truncate-end">{`↳ after: ${one.context}`}</Text>
                  )}
                </Box>
                {one.score !== undefined && <Text size="caption" dimColor>{one.score.toFixed(2)}</Text>}
                <Button key={`voice-del-msg-${at}`} plain dimColor onPress={() => p.onAskDelete(`msg:${one.id}`)}>
                  forget
                </Button>
              </Box>
            ))}
          {p.ask.startsWith('msg:') && confirm('that message')}
          {p.ask === 'person' ? (
            confirm(`every message to ${picked.person}`)
          ) : (
            <Button key="voice-del-person" plain dimColor onPress={() => p.onAskDelete('person')}>
              {`forget ${picked.person}…`}
            </Button>
          )}
        </Box>
      )}
      <Box flexDirection="column" gap="xs">
        {label(ui, 'Draft check')}
        {VOICE_RULES.map(rule => {
          const isOff = !p.voice.isLint || p.voice.off.includes(rule.id)

          return (
            <Box key={`voice-row-${rule.id}`} flexDirection="row" gap="xs" alignItems="flex-start">
              <Button key={`voice-rule-${rule.id}`} plain onPress={() => p.onRule(rule.id)} hover={{ underline: true }}>
                <Text color={isOff ? 'inactive' : 'success'}>{isOff ? '○ ' : '● '}</Text>
                <Text weight="medium" dimColor={isOff}>
                  {rule.name}
                </Text>
              </Button>
              <Box flexGrow={1} flexShrink={1}>
                <Text size="footnote" dimColor wrap="truncate-end">
                  {isOff ? 'off' : rule.does}
                </Text>
              </Box>
            </Box>
          )
        })}
        <Box flexDirection="row" gap="sm" alignItems="center" flexWrap="wrap">
          <Button key="voice-lint" variant="secondary" onPress={p.onLint}>
            {p.voice.isLint ? 'Turn the draft check off' : 'Turn the draft check on'}
          </Button>
          {quiet(ui, 'a draft that fails is sent back to be rewritten; text you confirmed always passes')}
        </Box>
        {stats.denials.length > 0 && label(ui, 'Lately stopped')}
        {stats.denials.slice(0, VOICE_SHOWN).map((one, at) => (
          <Text key={`voice-denial-${at}`} size="footnote" wrap="truncate-end">
            <Text color="error">{one.rule}</Text>
            <Text dimColor>{` · ${one.person || 'unknown'} · ${since(one.ts, p.now) || 'just now'} · `}</Text>
            <Text mono dimColor>
              {clip(one.text.replace(/\s+/g, ' '), 60)}
            </Text>
          </Text>
        ))}
        {stats.corrections.length > 0 && label(ui, 'Your corrections')}
        {stats.corrections.slice(0, VOICE_SHOWN).map((one, at) => (
          <Box key={`voice-correction-${at}`} flexDirection="column">
            <Text size="footnote" dimColor>{`${one.person} · ${since(one.ts, p.now) || 'just now'}`}</Text>
            <Text size="footnote" dimColor wrap="truncate-end">{`drafted: ${clip(one.draft.replace(/\s+/g, ' '), 80)}`}</Text>
            <Text size="footnote" wrap="truncate-end">{`sent: ${clip(one.sent.replace(/\s+/g, ' '), 80)}`}</Text>
          </Box>
        ))}
      </Box>
    </Box>
  )
}

export type VaultProps = {
  vault: BoardVault
  vaultPath: string
  tools: string
  project: string
  view: 'mine' | 'all'
  found: BoardVaultFound
  openKey: string
  text: BoardVaultText
  now: number
  onInit: () => void
  onHandoff: () => void
  onHealth: () => void
  onOthers: () => void
  onView: () => void
  onSearch: (query: string) => void
  onClear: () => void
  onOpen: (key: string, path: string, heading: string) => void
  onRetry: (note: BoardVaultNote) => void
  onCopyPath: (path: string, press: Press) => void
  onPromote: (path: string) => void
  onObsidian: (path: string) => void
  hyps: BoardVaultHyps
  hypAsk: string
  isHypsAll: boolean
  onHypsAll: () => void
  onHypRun: (path: string) => void
  onHypPromote: (path: string) => void
  onHypDelete: (path: string, isSure: boolean) => void
  onHypRefresh: () => void
  onDismiss: (note: BoardVaultNote) => void
}

const HYP_TONE: Record<BoardVaultHyp['test']['status'], 'success' | 'error' | 'warning' | 'suggestion'> = {
  passed: 'success',
  failed: 'error',
  waiting: 'warning',
  inconclusive: 'suggestion',
  '': 'suggestion',
}

const VAULT_GROUPS: { type: BoardVaultNote['type']; name: string }[] = [
  { type: 'handoff', name: 'Handoffs' },
  { type: 'log', name: 'Progress log' },
  { type: 'fleeting', name: 'Inbox' },
  { type: 'permanent', name: 'Permanent' },
]

export function vaultView(ui: Ui, p: VaultProps): RenderChildren {
  const { Box, Text, Button, Input, Markdown } = ui
  const { vault } = p
  const isReady = vault.status === 'ready'
  const here = vault.notes.filter(one => one.vault === p.vaultPath)
  const shown = (vault.isOthersShown ? here : here.filter(one => one.project === p.project)).sort((a, b) => b.at - a.at)
  const others = here.length - here.filter(one => one.project === p.project).length
  const hypsHere = p.hyps.rows.filter(one => one.origin === '' || kebab(one.origin) === p.project)
  const hypsShown = p.isHypsAll ? p.hyps.rows : hypsHere
  const hypsOther = p.hyps.rows.length - hypsHere.length

  const reader = (key: string, path: string, isPermanent: boolean) => {
    if (p.openKey !== key || p.text.key !== key) return null
    const { text } = p

    return card(
      ui,
      `vault-reader-${key}`,
      undefined,
      <Box flexDirection="column" gap="xs">
        {text.meta !== '' && quiet(ui, text.meta)}
        {text.isMissing ? (
          <Text color="warning">Not there any more: moved or processed in Obsidian.</Text>
        ) : (
          <Markdown key={`vault-note-${key}`} text={text.text || ' '} />
        )}
        <Box flexDirection="row" gap="xs" flexWrap="wrap" alignItems="center">
          {!isPermanent && !text.isMissing && isReady && (
            <Button key="vault-promote" variant="secondary" onPress={() => p.onPromote(path)}>
              Promote to permanent…
            </Button>
          )}
          <Button key="vault-obsidian" plain onPress={() => p.onObsidian(path)} hover={{ underline: true }}>
            Open in Obsidian
          </Button>
          <Button key="vault-copy" plain onPress={(press: Press) => p.onCopyPath(path, press)} hover={{ underline: true }}>
            Copy path
          </Button>
        </Box>
      </Box>,
    )
  }

  const noteRow = (note: BoardVaultNote) => {
    const key = `note:${note.id}`
    const isHyp = note.type === 'hypothesis'
    const state =
      note.state === 'conflict'
        ? isHyp
          ? 'changed in Obsidian: press the button again'
          : 'conflict: changed in Obsidian, press Retry'
        : note.state === 'pending'
          ? 'waiting in the outbox'
          : ''

    return (
      <Box key={`vault-row-${note.id}`} flexDirection="column" gap="xs">
        {row(ui, {
          id: `vault-line-${note.id}`,
          pressKey: `vault-open-${note.id}`,
          tone: note.state === 'conflict' ? 'error' : note.state === 'pending' ? 'warning' : 'success',
          title: note.title || note.target,
          isOpen: p.openKey === key,
          meta: (
            <Text size="footnote" wrap="truncate-end">
              <Text dimColor>{`${note.project} · ${since(note.at, p.now) || 'just now'}`}</Text>
              {state !== '' && <Text color={note.state === 'conflict' ? 'error' : 'warning'}>{` · ${state}`}</Text>}
              {note.promoted && <Text color="success">{' · promoted'}</Text>}
            </Text>
          ),
          onPress: () => p.onOpen(key, note.target, note.type === 'log' ? note.heading : ''),
          detail: reader(key, note.target, note.type === 'permanent'),
        })}
        {note.state === 'conflict' && isReady && (
          <Box flexDirection="row" gap="xs">
            {isHyp ? (
              <Button key={`vault-dismiss-${note.id}`} variant="secondary" onPress={() => p.onDismiss(note)}>
                Dismiss
              </Button>
            ) : (
              <Button key={`vault-retry-${note.id}`} variant="secondary" onPress={() => p.onRetry(note)}>
                Retry
              </Button>
            )}
          </Box>
        )}
      </Box>
    )
  }

  const matchRow = (prefix: string) => (one: BoardVaultMatch, at: number) => {
    const key = `${prefix}:${one.path}`

    return row(ui, {
      id: `vault-${prefix}-line-${at}`,
      pressKey: `vault-${prefix}-${at}`,
      tone: one.isPrivate ? 'warning' : 'suggestion',
      title: one.title || one.path,
      isOpen: p.openKey === key,
      meta: (
        <Box flexDirection="column">
          <Text size="footnote" wrap="truncate-end">
            <Text dimColor>{[one.project, one.type, since(one.mtime, p.now)].filter(Boolean).join(' · ')}</Text>
            {one.isPrivate && <Text color="warning">{' · private'}</Text>}
          </Text>
          {prefix === 'found' && one.snippet !== '' && (
            <Text size="caption" dimColor wrap="truncate-end">
              {clip(one.snippet, 160)}
            </Text>
          )}
        </Box>
      ),
      onPress: () => p.onOpen(key, one.path, ''),
      detail: reader(key, one.path, one.type === 'permanent' || one.path.startsWith('Permanent/')),
    })
  }

  const unfinished = (path: string) =>
    here.some(one => one.type === 'hypothesis' && one.state === 'conflict' && one.link === path && (one.op === 'promote' || one.op === 'hyp-index'))

  const hypRow = (one: BoardVaultHyp, at: number) => {
    const key = `hyp:${one.path}`
    const isOpen = p.openKey === key
    const isGraduated = one.status === 'supported'
    const isOpenClaim = one.status === 'hypothesis'
    const test = one.test.status || 'not run'
    const canPromote = isReady && ((isOpenClaim && one.test.status === 'passed') || (isGraduated && unfinished(one.path)))
    const meta = [
      one.origin,
      `${one.grade || '?'} → ${one.target || '?'}`,
      `${test}${one.test.status === 'waiting' && one.test.waitingOn ? ` on ${one.test.waitingOn}` : ''}`,
      one.test.ranAt,
      one.test.result ? clip(one.test.result, 80) : '',
    ].filter(Boolean)

    return (
      <Box key={`vault-hyp-row-${at}`} flexDirection="column" gap="xs">
        {row(ui, {
          id: `vault-hyp-line-${at}`,
          pressKey: `vault-hyp-${at}`,
          tone: HYP_TONE[one.test.status],
          title: one.claim || one.path,
          isOpen,
          meta: (
            <Text size="footnote" wrap="truncate-end">
              <Text dimColor>{meta.join(' · ')}</Text>
              {isGraduated && <Text color="success">{' · graduated'}</Text>}
              {!isOpenClaim && !isGraduated && one.status !== '' && <Text dimColor>{` · ${one.status}`}</Text>}
              {one.isPrivate && <Text color="warning">{' · private'}</Text>}
            </Text>
          ),
          onPress: () => p.onOpen(key, one.path, ''),
          detail: (
            <Box flexDirection="column" gap="xs">
              {reader(key, one.path, true)}
              {isReady && (
                <Box flexDirection="row" gap="xs" flexWrap="wrap" alignItems="center">
                  {isOpenClaim && !one.isPrivate && (
                    <Button key={`vault-hyp-run-${at}`} variant="primary" onPress={() => p.onHypRun(one.path)}>
                      Run test
                    </Button>
                  )}
                  {canPromote && (
                    <Button key={`vault-hyp-promote-${at}`} variant="secondary" onPress={() => p.onHypPromote(one.path)}>
                      Promote
                    </Button>
                  )}
                  {isOpenClaim && p.hypAsk !== one.path && (
                    <Button key={`vault-hyp-delete-${at}`} plain dimColor onPress={() => p.onHypDelete(one.path, false)}>
                      Delete…
                    </Button>
                  )}
                  {isOpenClaim && p.hypAsk === one.path && (
                    <Box flexDirection="row" gap="xs" flexWrap="wrap" alignItems="center">
                      <Text size="footnote" color="warning">
                        {one.test.status === 'failed' ? 'Move it to _Archive as refuted?' : 'Move it to _Archive as withdrawn?'}
                      </Text>
                      <Button key={`vault-hyp-delete-yes-${at}`} variant="secondary" onPress={() => p.onHypDelete(one.path, true)}>
                        Archive it
                      </Button>
                      <Button key={`vault-hyp-delete-no-${at}`} plain dimColor onPress={() => p.onHypDelete('', false)}>
                        keep
                      </Button>
                    </Box>
                  )}
                </Box>
              )}
            </Box>
          ),
        })}
      </Box>
    )
  }

  const folders = [...new Set(p.found.matches.map(one => one.path.split('/')[0] ?? ''))]

  return (
    <Box key="view-vault" flexDirection="column" gap="md">
      <Box flexDirection="column" gap="xs">
        {label(ui, 'Vault')}
        <Text size="footnote" wrap="truncate-end">
          <Text dimColor>{p.vaultPath}</Text>
          {isReady && <Text color={vault.pending > 0 ? 'warning' : undefined} dimColor={vault.pending === 0}>{` · ${vault.pending} pending`}</Text>}
          {isReady && <Text color={vault.conflicts > 0 ? 'error' : undefined} dimColor={vault.conflicts === 0}>{` · ${vault.conflicts} conflict${vault.conflicts === 1 ? '' : 's'}`}</Text>}
          {isReady && vault.health && (
            <Text color={vault.health.broken_links > 0 ? 'error' : undefined} dimColor={vault.health.broken_links === 0}>
              {` · ${vault.health.notes} notes, ${vault.health.broken_links} broken links, ${vault.health.idea_orphans} orphans`}
            </Text>
          )}
        </Text>
        {vault.status === 'off' && quiet(ui, 'Checking the vault…')}
        {vault.status === 'no-tools' && (
          <Text color="warning">{`The think-smarterer tools are not at ${p.tools || 'vaultTools'}. Clone github.com/haikomatt/think-smarterer there (tested at commit 4dae5c6).`}</Text>
        )}
        {vault.status === 'no-vault' && (
          <Box flexDirection="row" gap="sm" alignItems="center" flexWrap="wrap">
            <Text color="warning">No vault there yet.</Text>
            <Button key="vault-init" variant="primary" onPress={p.onInit}>
              Create vault here
            </Button>
          </Box>
        )}
        {isReady && (
          <Box flexDirection="row" gap="xs" flexWrap="wrap" alignItems="center">
            <Button key="vault-tab-handoff" variant="primary" onPress={p.onHandoff}>
              Write handoff
            </Button>
            <Button key="vault-health" variant="secondary" onPress={p.onHealth}>
              Check health
            </Button>
            {vault.busy !== '' && quiet(ui, `◌ ${vault.busy}…`)}
          </Box>
        )}
        {isReady && !vault.isGit && quiet(ui, 'not a git repo: notes are written but not committed until you git init the vault')}
        {vault.error !== '' && <Text color="error">{vault.error}</Text>}
      </Box>
      {isReady && (
        <Box flexDirection="column" gap="xs">
          <Input
            key="vault-search"
            placeholder="Search every note in the vault"
            submitLabel="search"
            value=""
            onSubmit={(value: string) => (value.trim() ? p.onSearch(value.trim()) : undefined)}
          />
          <Box flexDirection="row" gap="sm" alignItems="center" flexWrap="wrap">
            <Button key="vault-view" plain onPress={p.onView} hover={{ underline: true }}>
              {p.view === 'all' ? 'Show what the Workboard wrote' : 'Show all notes'}
            </Button>
            {p.found.query !== '' && (
              <Button key="vault-clear" plain dimColor onPress={p.onClear}>
                clear search
              </Button>
            )}
          </Box>
        </Box>
      )}
      {p.found.status === 'running' && quiet(ui, p.found.query ? `◌ Searching for “${clip(p.found.query, 60)}”…` : '◌ Reading the vault…')}
      {p.found.status === 'failed' && <Text color="error">{p.found.error}</Text>}
      {p.found.query !== '' && p.found.status === 'done' && (
        <Box flexDirection="column" gap="xs">
          {label(ui, 'Found', p.found.matches.length)}
          {p.found.matches.length === 0 && quiet(ui, 'Nothing matched.')}
          {p.found.matches.map(matchRow('found'))}
        </Box>
      )}
      {p.found.query === '' && p.view === 'all' && p.found.status === 'done' &&
        folders.map(folder => (
          <Box key={`vault-folder-${folder}`} flexDirection="column" gap="xs">
            {label(ui, folder)}
            {p.found.matches.map((one, at) => (one.path.split('/')[0] === folder ? matchRow('all')(one, at) : null))}
          </Box>
        ))}
      {p.found.query === '' && p.view === 'mine' && (
        <Box flexDirection="column" gap="md">
          {isReady && (p.hyps.rows.length > 0 || p.hyps.status !== 'done') && (
            <Box key="vault-hyps" flexDirection="column" gap="xs">
              {label(
                ui,
                'Hypotheses',
                hypsShown.length < p.hyps.rows.length ? `${hypsShown.length} of ${p.hyps.rows.length}` : p.hyps.rows.length,
                <Button key="vault-hyps-refresh" plain dimColor onPress={p.onHypRefresh}>
                  refresh
                </Button>,
              )}
              {p.hyps.status === 'running' && quiet(ui, '◌ Reading the hypotheses…')}
              {p.hyps.status === 'failed' && <Text color="error">{p.hyps.error}</Text>}
              {hypsShown.map(hypRow)}
              {hypsOther > 0 && (
                <Button key="vault-hyps-others" plain dimColor onPress={p.onHypsAll}>
                  {p.isHypsAll ? '▾ Only this project' : `▸ Show ${hypsOther} from other projects`}
                </Button>
              )}
            </Box>
          )}
          {shown.length === 0 && quiet(ui, 'Nothing written to this vault from here yet.')}
          {VAULT_GROUPS.map(group => {
            const members = shown.filter(one => one.type === group.type)

            return members.length === 0 ? null : (
              <Box key={`vault-group-${group.type}`} flexDirection="column" gap="xs">
                {label(ui, group.name, members.length)}
                {members.map(noteRow)}
              </Box>
            )
          })}
          {shown.some(one => one.type === 'index' && one.state === 'conflict') && (
            <Box key="vault-group-index" flexDirection="column" gap="xs">
              {label(ui, 'Index')}
              {shown.filter(one => one.type === 'index' && one.state === 'conflict').map(noteRow)}
            </Box>
          )}
          {shown.some(one => one.type === 'hypothesis' && one.state === 'conflict') && (
            <Box key="vault-group-hypothesis" flexDirection="column" gap="xs">
              {label(ui, 'Hypothesis writes')}
              {shown.filter(one => one.type === 'hypothesis' && one.state === 'conflict').map(noteRow)}
            </Box>
          )}
          {others > 0 && (
            <Button key="vault-others" plain dimColor onPress={p.onOthers}>
              {vault.isOthersShown ? '▾ Only this project' : `▸ Show ${others} from other projects`}
            </Button>
          )}
        </Box>
      )}
    </Box>
  )
}
