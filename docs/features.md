# Parts

With no settings file you get the first four. Name the parts you want in `features`; a part that needs a setting stays hidden until it has one. [How to connect each tool](integrations.md).

| Part | Needs | What you get |
| --- | --- | --- |
| `prs` | `gh` signed in | Pull requests by whose move it is, with actions |
| `loops` | nothing | Unsent drafts, things you are owed, tasks, unpushed work |
| `day` | nothing | One timesheet line from today's work |
| `guard` | nothing | [The guard](guard.md) |
| `slack` | `loops`, `slackUserId`, a Slack connector | Replies you owe, and one press to put a draft in Slack |
| `meetings` | `loops`, `meetings.about`, a meeting notes connector | Tasks and promises from your meetings |
| `checks`, `merge` | `checkPython` | Only the tests your change broke |
| `trello` | `trelloBoard` | Your cards, matched to pull requests |
| `voice` | `slack` | Drafts written the way you write |
| `vault` | `vaultPath`, `vaultTools` | Search and save notes in Obsidian |

## Slack

Reads new messages about once a minute and files the replies you owe as loops. "To Slack drafts" puts the message in your Slack drafts. It never sends.

## Checks

<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="../assets/checks-dark.png"><img src="../assets/checks-light.png" alt="The Checks tab: one new failure out of 48 tests, and a form to check two pull requests together." width="520"></picture></p>

Runs the tests of the files you changed, on your change and on the base, and shows only what is new. **Two pull requests together** merges two branches without a checkout and shows what fails only with both.

Experimental: it expects Python code in `api/app`, tests in `api/app/tests`, and runs without pytest.

## Trello

<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="../assets/trello-dark.png"><img src="../assets/trello-light.png" alt="The Trello tab: cards by list, each with its pull request, and one suggested match." width="520"></picture></p>

Reads your cards through the desktop app's built-in browser, so it needs no API key, and suggests which card each pull request belongs to. Nothing is attached until you confirm.

## Voice

Keeps your own Slack messages in a local SQLite file and finds the ones closest to what you want to say, so drafts match your length, tone and greetings with that person. Matching runs on your machine with a small model downloaded once from Hugging Face. It detects English and Bosnian; other languages work without that detail.

Voice is off unless you add it. Think before turning it on at work: it makes a local copy of what you wrote.

## Vault

Searches, reads and writes an Obsidian vault through [think-smarterer](https://github.com/haikomatt/think-smarterer) by Matt Dawson (MIT, tested at commit `4dae5c6`), which you clone yourself. It writes only when you ask. Notes of projects listed in `vaultPrivate` are hidden from every other project.
