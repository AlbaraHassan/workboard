# The guard

The guard checks shell commands and Slack tools before they run. It does one of two things: **asks** you, or **stops** the command. Open it from the bottom of the pane to switch a rule, turn it all off, or see what it did lately.

| Rule | What it does | By default |
| --- | --- | --- |
| Commit, push, merge | Asks, unless your last message said to | On |
| GitHub posts | Asks before a review, comment, pull request or release change | On |
| Slack writes | Asks before a draft, reaction, canvas or list change; posting through the connector is stopped | On |
| No `.env` values | Stops commands that print a `.env` file | On |
| No cloud changes | Stops Azure commands that change something | On |
| No AI mentions | Stops a commit or post that names the assistant, and leaves out its attribution line | Off |
| No pytest here | Stops `pytest` and points to the check | Only with `"strict": true` |
| Black on files only | Stops `black` on a whole folder | Only with `"strict": true` |

## How it knows you said so

It reads your last message. "Commit and push it" lets the next commit and push through. "The push failed" does not, and neither does a question about one. A button you press in the pane counts as saying so, for what that button does.

## What it is not

It reads commands as text, so it catches honest mistakes, not someone trying to get around it. Keep your branch protection.
