# Integrations

Everything Workboard connects to, and how to set each one up. Only GitHub is required.

| Integration | What it adds | What you need |
| --- | --- | --- |
| [GitHub](#github) | Pull requests and their actions | The `gh` command, signed in |
| [Slack](#slack) | Replies you owe, and drafts ready to send | A Slack connector, your member ID |
| [Wispr Flow](#wispr-flow-and-other-meeting-notes) | Tasks and promises from your meetings | A meeting notes connector |
| [Trello](#trello) | Your cards, matched to pull requests | The desktop app, signed in to Trello |
| [Obsidian](#obsidian) | A vault of notes shared by your projects | A think-smarterer clone |
| [Hugging Face](#hugging-face) | The model behind Voice | Slack, four Python packages |
| [Files and Azure](#files-and-azure) | Opens linked files, stops cloud changes | Nothing to set up |

The snippets below go in `.claude/workboard.json` in your repo, unless they say otherwise. Two things to know first:

- **Already have a `features` list?** Add the part's name to it. A list you wrote replaces the default one, so a part that is not in it stays hidden.
- **Changes load with the next session.** Start a new one after editing the file.

A **connector** is an account you link in the app, under **Customize → Connectors**. On a team plan, an owner may have to allow it first.

## GitHub

Reads your pull requests, reviews and CI through the [GitHub CLI](https://cli.github.com). It changes something only when you press a button that says so.

1. Install `gh`.
2. Sign in:

   ```bash
   gh auth login
   ```

3. To watch more repositories, list them. They must belong to the same owner as this one.

   ```json
   {
     "linked": { "shipyard": ["shipyard-web"] },
     "checkouts": { "shipyard-web": "/Users/you/code/shipyard-web" }
   }
   ```

It refreshes every 5 minutes, after each turn, and when you press refresh. [All repository settings](configuration.md#repositories).

## Slack

Finds messages to you, messages that mention you, and news in your channels and group chats, then files the replies you owe under Loops. **To Slack drafts** puts your reply in Slack's own drafts. It never sends: you press send in Slack.

1. Connect Slack under **Customize → Connectors**. Your workspace admin may have to approve it.
2. In Slack, open your profile, press the **⋮** button, and choose **Copy member ID**.
3. Add it:

   ```json
   {
     "features": ["prs", "loops", "day", "guard", "slack"],
     "slackUserId": "U0EXAMPLE01"
   }
   ```

4. Start a new session and press **Pull from Slack** on the Now tab.

It looks for new messages every minute. When there is something to file, or once an hour while loops are open, a background run reads it. A draft with a file uploads that file privately, shared with no one.

**Nothing shows up?** Check that the ID starts with `U` and is yours. **A draft is refused?** Slack allows one draft in a conversation: send or delete the one that is there.

Work in more than one Slack workspace? See [the next section](#more-than-one-slack-workspace).

## More than one Slack workspace

Each project reads one Slack workspace. With one Slack connector there is nothing to set. With several, each project must name its own: until it does, Workboard reads and drafts nothing in Slack and says why. It never picks one for you.

1. Add one connector per workspace, once each, with a name you choose (letters, digits and hyphens), for example `acme-slack` and `kite-slack`:

   ```bash
   claude mcp add --scope user --transport http --client-id 1601185624273.8899143856786 --callback-port 3118 acme-slack https://mcp.slack.com/mcp
   ```

2. Run `/mcp` and sign in to each one, choosing the matching workspace. A workspace admin may have to approve it.
3. In each workspace, copy your member ID as above. **It is different in every workspace.**
4. Put both in **each project's own settings file**, `.claude/workboard.json` or `~/.claude/workboard/<repo>.json`. Not in `defaults.json`: that would send every project to the same workspace.

   ```json
   {
     "slackServer": "acme-slack",
     "slackUserId": "U0EXAMPLE01"
   }
   ```

5. Start a new session and type `/workboard`. Its answer names the Slack connector the project reads.

- The name must match exactly, including case.
- A name that is not loaded stops Slack with a message that lists the names that are. Copy the right one from there. Nothing is read from another workspace.
- Keep each project on one workspace. The people and conversations it has saved belong to that workspace.

## Wispr Flow, and other meeting notes

Press **Pull from my meetings** on the Now tab. It reads your notes from the last two working days and turns your action items, and what people owe you, into loops. It changes nothing in the notes, and runs only when you press it.

Workboard is not tied to one app: it uses whichever meeting notes connector you have. These are the steps for [Wispr Flow](https://wisprflow.ai).

1. In Wispr Flow's settings, turn on **Cloud Sync**. It blocks access to your notes until you do.
2. Under **Customize → Connectors**, find Wispr Flow, connect it, sign in and press **Allow**. Use Google or single sign-on: an email and password account cannot connect. [Wispr Flow's own guide](https://docs.wisprflow.ai/articles/9551372685-connect-an-mcp-client-to-wispr-flow-remote-mcp-server).
3. Say which meetings count:

   ```json
   {
     "features": ["prs", "loops", "day", "guard", "meetings"],
     "meetings": {
       "about": "Shipyard",
       "signs": ["Shipyard"],
       "people": ["Priya", "Tomas"],
       "notThese": ["Harbor"]
     }
   }
   ```

| Field | What it means |
| --- | --- |
| `about` | The project. Meetings stay off without it |
| `signs` | Words in a title or notes that mark its meetings |
| `people` | Who is usually in them |
| `notThese` | Other projects to skip. May be left out |

Fill in `signs` and `people` too: together they decide which meetings count. One that is unclear is skipped.

## Trello

Shows your cards by list, says which have no pull request, and suggests which card each pull request belongs to.

It reads the board through the desktop app's built-in browser, so there is no API key, and a Trello connector is not used. It will not work from a terminal.

1. Open Trello in the desktop app's browser pane and sign in.
2. Add your board's address. It must be the one with `/b/` in it.

   ```json
   {
     "features": ["prs", "loops", "day", "guard", "trello"],
     "trelloBoard": "https://trello.com/b/AbCd1234/shipyard"
   }
   ```

3. Start a new session, open the **Trello** tab and press **Sync from Trello**.

It reads only cards you are a member of that are not in Done, never their descriptions or comments. The one thing it adds to Trello is a pull request link, on a card you confirmed.

**To match by itself**, put the card number in the pull request title, `[123] Cache tenant settings`, or in the branch, `feat/123-tenant-cache`. For the rest, press **find their cards**.

## Obsidian

Search and read your vault from the pane, and save handoffs, progress and notes to it. The notes are plain files on your machine.

The note system, and the scripts that write to the vault, are [think-smarterer](https://github.com/haikomatt/think-smarterer) by [Matt Dawson](https://github.com/haikomatt) (MIT).

1. Clone it, at the commit Workboard was tested with:

   ```bash
   git clone https://github.com/haikomatt/think-smarterer ~/.claude/workboard/think-smarterer
   ```

   ```bash
   git -C ~/.claude/workboard/think-smarterer checkout 4dae5c6
   ```

2. To share one vault across all your projects, put this in `~/.claude/workboard/defaults.json`:

   ```json
   {
     "addFeatures": ["vault"],
     "vaultPath": "~/Documents/Vault",
     "vaultTools": "~/.claude/workboard/think-smarterer",
     "vaultPrivate": ["client-project"]
   }
   ```

3. Start a new session and open the **Vault** tab. If there is no vault yet, press **Create vault here**.

Notes of a project in `vaultPrivate` stay hidden from the others. If the vault is a git repository, each note Workboard writes is also committed there.

## Hugging Face

[Voice](features.md#voice) downloads one small model from Hugging Face, once. No account or token. After that, matching runs on your machine.

Set up [Slack](#slack) first: Voice learns from the messages you sent there.

1. Install what it needs:

   ```bash
   python3 -m venv ~/.claude/workboard/voice-env
   ```

   ```bash
   ~/.claude/workboard/voice-env/bin/pip install numpy onnxruntime tokenizers huggingface_hub
   ```

2. Add Voice, with the full path to that Python (`~` does not work here):

   ```json
   {
     "features": ["prs", "loops", "day", "guard", "slack", "voice"],
     "slackUserId": "U0EXAMPLE01",
     "voicePython": "/Users/you/.claude/workboard/voice-env/bin/python"
   }
   ```

3. Start a new session, open the **Voice** tab, press **Download the model**, then **Backfill 6 months**.

## Files and Azure

Nothing to set up for these:

- **Google Drive, SharePoint, OneDrive and Figma.** When a task links to a file, the run that does the task tries to open it, through a Drive connector if you have one, or in the built-in browser where you are signed in.
- **Azure.** The [guard](guard.md) stops `az` commands that change something, and `func publish`. It does not connect to Azure.
