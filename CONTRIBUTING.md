# Contributing

Issues and pull requests are welcome. For anything bigger than a fix, open an issue first.

```bash
git clone https://github.com/AlbaraHassan/workboard.git
claude --plugin-dir ./workboard
```

That loads your copy for one session, and edits reload as you go. Before opening a pull request:

1. `claude plugin test .` runs the tests.
2. `claude plugin validate .` checks the manifest.
3. `npx -p typescript@5 tsc -p . --noEmit` checks the types. Load the plugin once first: that writes the types it needs.
4. `python3 scripts/voice.py selftest` and the other scripts, if you changed Python.

Please keep every name, ID and link in tests and examples made up.
