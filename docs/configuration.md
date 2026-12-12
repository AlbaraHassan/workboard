# Settings

Workboard reads up to two files:

1. The project's own: `.claude/workboard.json` in the repo, or `~/.claude/workboard/<folder name>.json` if you would rather not commit one.
2. Your defaults for every project: `~/.claude/workboard/defaults.json`.

The project's file wins. `features` and `skipFeatures` count only in a project's file, `addFeatures` only in the defaults. A field that is wrong or missing keeps its default, and changes load with the next session.

Start from [minimal](../examples/minimal.json), [full](../examples/full.json) or [defaults](../examples/defaults.json).

## Parts

| Field | Default | What it does |
| --- | --- | --- |
| `features` | all but `voice` and `vault` | The parts to show. [The list](features.md) |
| `skipFeatures` | none | Parts to leave out |
| `addFeatures` | none | In the defaults file: parts to add to every project |
| `autoOpen` | `true` | Open the pane at the start of a session |

## Repositories

| Field | Default | What it does |
| --- | --- | --- |
| `linked` | none | Repositories to watch together: `{ "shipyard": ["shipyard-web"] }`, under the same owner |
| `checkouts` | none | Full path of each repository on your machine |
| `homeRepo` | the session's repo | `owner/name`, when the session starts outside the repository |
| `watchBases` | none | Also show everyone's pull requests into these branches |
| `project` | the folder's name | The name this project's loops are kept under |
| `strict` | `false` | Adds the guard's pytest and black rules |

## Writing

| Field | Default | What it does |
| --- | --- | --- |
| `style` | short and plain | How drafts should sound, as text or a list of lines |
| `context` | none | Facts drafts must get right, such as which branch runs where |
| `dayModel` | a small model | The model that writes the timesheet line |
| `syncModel`, `syncEffort` | a mid-size model, `low` | The model that reads Slack and meetings |

## Optional parts

| Field | Default | What it does |
| --- | --- | --- |
| `slackUserId` | none | Your Slack member ID. Turns on Slack |
| `slackServer` | none | Which Slack connector this project reads, by name. Needed only when [more than one](integrations.md#more-than-one-slack-workspace) is connected |
| `meetings` | none | `about`, `signs`, `people`, `notThese`: which meetings count |
| `trelloBoard` | none | Your board's URL. Turns on Trello |
| `checkPython` | none | Python that runs your tests, from the repo root. Turns on checks |
| `voicePython` | `python3` | Python for Voice |
| `voiceMonths` | `6` | How far back Voice reads, 1 to 24 |
| `vaultPath` | none | Your Obsidian vault |
| `vaultTools` | none | Your think-smarterer clone |
| `vaultPython` | `python3` | Python for the vault |
| `vaultProject` | the repo's name | The project name notes are saved under |
| `vaultPrivate` | none | Projects whose notes stay hidden from the others |
