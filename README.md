<div align="center">

<picture><source media="(prefers-color-scheme: dark)" srcset="assets/hero-dark.svg"><img src="assets/hero-light.svg" alt="Workboard. See whose move it is. Pull requests, loose ends and unpushed work, in one pane beside your coding session." width="100%"></picture>

</div>

<br>

Workboard is a developer operations dashboard that docks beside your coding session. It shows which pull requests are waiting on you, which messages you never sent, and which work you never pushed, and it can start the next step for you.

No server. No account. No telemetry. It uses the GitHub CLI you are already signed in to.

## Install

One line, inside Claude Code:

```
/plugin install workboard --marketplace AlbaraHassan/workboard
```

Then start a new session. The pane opens by itself, and `/workboard` brings it back.

<details>
<summary>From a terminal, or from the desktop app</summary>

<br>

From a terminal:

```bash
claude plugin install workboard --marketplace AlbaraHassan/workboard
```

In the desktop app: **+** beside the prompt box → **Plugins** → **Add marketplace** → `AlbaraHassan/workboard` → add **Workboard**.

</details>

You need version **2.1.331 or newer** and the [GitHub CLI](https://cli.github.com), signed in (`gh auth login`).

<p align="center"><img src="assets/divider.svg" alt="" width="100%"></p>

<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="assets/demo-dark.gif"><img src="assets/demo-light.gif" alt="A tour of the pane: the Now tab, a pull request and its actions, a background run and its result, the Loops tab, and the guard." width="640"></picture></p>

<p align="center"><sub>Rendered from the pane's own element tree with sample data.</sub></p>

<p align="center"><img src="assets/divider.svg" alt="" width="100%"></p>

## What it does

### Pull requests, sorted by whose move it is

<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="assets/prs-dark.png"><img src="assets/prs-light.png" alt="The PRs tab. Pull requests are grouped by repository and base branch, each with a coloured status, and one is open to show its actions." width="560"></picture></p>

Every open pull request you wrote, reviewed or were asked to review, with one plain label: **Changes requested**, **CI failing**, **Your review requested**, **Approved, merge it**, **Waiting on Marcus**. Stacked branches sit under the branch they build on. Anything quiet for 45 days folds away.

Open one and the buttons match its state: fix the comments, diagnose CI, resolve conflicts, re-review, draft replies. They run in the background while you keep working, and the result comes back to the pane. Fixes stay on your machine until you say push.

### Loops: nothing you meant to send gets lost

<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="assets/loops-dark.png"><img src="assets/loops-light.png" alt="The Loops tab. Uncommitted work, a task, two unsent drafts and two things waiting on other people." width="560"></picture></p>

A loop is anything left open: a message drafted but not sent, an answer you are owed, a thing someone asked of you, a branch with commits nobody has seen. When you draft a message in chat, it lands here. When a waiting review arrives or the pull request merges, the loop closes by itself.

### A guard on the risky parts

<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="assets/guard-dark.png"><img src="assets/guard-light.png" alt="The guard panel. Eight rules with their switches, and the last three things it stopped or asked about." width="560"></picture></p>

Before a commit, push, merge, or anything posted on GitHub or Slack, it asks you, unless your last message already said to. It refuses to print a `.env` file or run an Azure command that changes something. Every rule is a switch in the pane. [All the rules](docs/guard.md).

### Voice: drafts that sound like you

<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="assets/voice-dark.png"><img src="assets/voice-light.png" alt="The Voice tab. One person is picked, with three past messages closest to what you want to say, and the rules a draft must pass." width="560"></picture></p>

Voice keeps a copy of your own Slack messages on your machine. When a message is drafted for you, it finds the ones closest to what you want to say and hands them over as examples, so the draft reads like you wrote it to that person. Matching runs locally, with a small model downloaded once from Hugging Face.

A draft check sends back anything that does not sound like you: too long, a greeting you never use, bold text, stock phrases. You can forget one message or a whole person. Off until you turn on Slack and add `voice` to `features`. [More](docs/features.md#voice).

### Vault: notes that outlive the session

<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="assets/vault-dark.png"><img src="assets/vault-light.png" alt="The Vault tab. A search box, two hypotheses with their test results, and an open handoff note that says where to start and what comes next." width="560"></picture></p>

Search and read your Obsidian vault from the pane. **Write handoff** saves where you stopped and what comes next, so a fresh session can pick it up. Decisions, progress and hypotheses you are testing live there too, shared by all your projects. If a note changed in Obsidian in the meantime, it is not overwritten.

The vault is built on [think-smarterer](https://github.com/haikomatt/think-smarterer) by [Matt Dawson](https://github.com/haikomatt) (MIT): its note system, and the scripts that write to your vault and check its health. You clone it yourself. Off until you set `vaultPath` and `vaultTools` and add `vault` to `features`. [More](docs/features.md#vault).

### And one line for your timesheet

Press **Today** and your commits, reviews and closed loops become one line, ready to paste.

### Connects to the tools you use

| Tool | What it adds |
| --- | --- |
| **GitHub** | Your pull requests, reviews and CI. The only one you need. |
| **Slack** | Replies you owe, and drafts you send yourself. |
| **Wispr Flow**, or another meeting notes app | Tasks and promises from your meetings. |
| **Trello** | Your cards, matched to pull requests. |
| **Obsidian** | The vault, with [think-smarterer](https://github.com/haikomatt/think-smarterer). |
| **Hugging Face** | The model behind Voice. |

[How to set up each one](docs/integrations.md). There are also **test checks** that show only new failures. [All the parts](docs/features.md).

<p align="center"><img src="assets/divider.svg" alt="" width="100%"></p>

## Set it up for your project

It works with no settings. To choose the parts, or watch more than one repository, add `.claude/workboard.json` to your repo:

```json
{
  "features": ["prs", "loops", "day", "guard"],
  "linked": { "shipyard": ["shipyard-web"] },
  "checkouts": { "shipyard-web": "/Users/you/code/shipyard-web" }
}
```

| Field | What it does |
| --- | --- |
| `features` | The parts to show. |
| `linked` | Other repositories under the same owner to watch with this one. |
| `checkouts` | Where those repositories live on your machine. |
| `watchBases` | Also show everyone's pull requests into these branches, such as a release branch. |
| `autoOpen` | `false` keeps the pane closed until you type `/workboard`. |

[Every setting](docs/configuration.md) · [Integrations](docs/integrations.md) · [Examples](examples)

<p align="center"><img src="assets/divider.svg" alt="" width="100%"></p>

## What changes when you install it

- The pane opens at the start of each session (`"autoOpen": false` stops that).
- The guard is on.
- Loops adds one paragraph to the session's instructions, so drafts are recorded.
- `gh` refreshes pull requests every 5 minutes and shortly after each turn.
- Buttons that run in the background use tokens, as any background agent does.

**What leaves your machine:** Workboard has no server and collects nothing. GitHub is only read, unless you press a button that changes something. Slack messages are never sent: they go to your Slack drafts, and you press send. [The details](docs/how-it-works.md#what-leaves-your-machine).

## Requirements

- macOS. Linux should work but is not tested; Windows is not tested.
- Claude Code 2.1.331 or newer. Tested on 2.1.331 and 2.1.335.
- GitHub CLI, signed in.
- Python 3.9 or newer, only for checks, Voice and the vault. Voice also needs the `numpy`, `onnxruntime`, `tokenizers` and `huggingface_hub` packages.

Something not working? [Troubleshooting](docs/troubleshooting.md).

## Uninstall

```bash
claude plugin uninstall workboard
```

## License

[MIT](LICENSE). Built by [Albara Hassan](https://github.com/AlbaraHassan). Want to change something? Start with [CONTRIBUTING](CONTRIBUTING.md).
