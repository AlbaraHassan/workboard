# How it works

Workboard is one hooks module in TypeScript. There is no build step and nothing to run.

| File | What is in it |
| --- | --- |
| `hooks/register.tsx` | Startup, timers, the pane, every button |
| `hooks/map.ts` | Turns GitHub's answer into whose move it is |
| `hooks/views.tsx`, `ui.tsx` | The tabs |
| `hooks/loops.ts`, `smart.ts` | Loops, and reading answers back into them |
| `hooks/actions.ts` | What each pull request button asks for |
| `hooks/guard.ts` | The guard's rules |
| `hooks/config.ts` | Settings |
| `scripts/` | Python for checks, Voice and the vault |

## Whose move it is

One GraphQL query asks GitHub for your open pull requests and the ones you review. Each gets one state: **blocked** (conflicts, failing CI), **yours**, **ready** (approved), **theirs**, or **draft**. That decides its colour, label, place in the list and buttons.

It refreshes every 5 minutes, 20 seconds after each turn, and when you press refresh.

## Background runs

A button starts a background agent with a written brief. Read-only buttons tell it to change nothing. Buttons that edit tell it not to commit or push unless that is what the button says. The guard watches it as well.

## What leaves your machine

Workboard has no server, no analytics and no account. Its data stays in the plugin store on your machine, separate for each project.

| Where | What | When |
| --- | --- | --- |
| GitHub, through `gh` | Reads pull requests. Changes something only when you press a button that says so | On refresh |
| The model | The brief of a button you press; today's facts for the timesheet line | When you press it |
| Slack, through your connector | Reads new messages; saves drafts. Never sends | Only with `slack` on |
| Meeting notes, through your connector | Reads the last two working days. Changes nothing | When you press Pull from my meetings |
| Trello, through the built-in browser | Reads your cards; attaches a pull request you confirm | Only with `trello` on |
| Hugging Face | Downloads one model | Once, when you set up Voice |
