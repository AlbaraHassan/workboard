# Troubleshooting

**The pane does not open.** Type `/workboard`. If the command is unknown, check that `claude --version` says 2.1.331 or newer (`claude update` gets it), then start a new session.

**The pane says the GitHub CLI is missing or not signed in.** Install it from [cli.github.com](https://cli.github.com), run `gh auth login`, and press refresh.

**The pane says the folder is not a GitHub repository.** The session started in a folder with no GitHub remote. Start it inside the repository, or set [`homeRepo`](configuration.md#repositories).

**A pull request is missing.** Only open ones you wrote, reviewed or were asked to review are listed. For other repositories add [`linked`](configuration.md#repositories); for a whole branch add `watchBases`.

**A part does not show.** It needs a setting. The [parts table](features.md) says which.

**My settings changed nothing.** They load with the next session. Check that the file is valid JSON.

**Slack says "Several Slack connectors are loaded".** Set `slackServer` in this project's own settings file to one of the names in the message. See [More than one Slack workspace](integrations.md#more-than-one-slack-workspace).

**Slack says "slackServer is …, but no Slack connector with that name is loaded".** The name is misspelled, or that connector is not signed in. Copy the name from the message, or sign in with `/mcp`, then start a new session. Nothing is read from another workspace in the meantime.

**The guard asks too often.** Say it in your message ("commit and push"), or switch the rule off at the bottom of the pane.
