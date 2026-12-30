# notamify

**OpenClaw and agents ready.**

The Notamify command line: NOTAMs, affected infrastructure, airport and flight briefings, and NOTAM Watcher webhooks. It is built for people at a terminal and for AI agents (Claude Code, Codex, OpenClaw and others) alike.

## Install

```bash
uv tool install notamify      # or: pipx install notamify
notamify --version
```

Both tools install the `notamify` command into `~/.local/bin`. If your shell says `command not found: notamify`, that directory is not on your `PATH` yet:

```bash
uv tool update-shell          # or: pipx ensurepath
```

Then open a new terminal. To check without changing anything, run `~/.local/bin/notamify --version`, or run it without installing: `uvx notamify --version`.

With plain pip, install into a virtual environment (`pip install notamify`); the command is then in that environment's `bin/` directory and is on `PATH` while the environment is active.

To update: `uv tool upgrade notamify` (or `pipx upgrade notamify`).

## Sign in

Two ways, and you can use both:

```bash
notamify auth login              # sign in with your Notamify account in the browser
notamify auth login --api-key    # or save an API key (~/.config/notamify/config.json, mode 0600)
notamify auth status             # which one each command uses
```

- **Notamify account.** Like the Notamify plugins for Claude, Codex and ChatGPT: the browser opens notamify.com, you approve the CLI, and requests are billed to your account at the connected-app rate. No key to copy. Needs Notamify Pro. Covers NOTAMs and briefings. Manage or revoke the connection at [notamify.com/account](https://notamify.com/account#connections). On a remote machine, use `notamify auth login --no-browser --port 8765` and forward the port: `ssh -L 8765:127.0.0.1:8765 host`.
- **API key.** Create one at [notamify.com/api-manager](https://notamify.com/api-manager). Needed for Watcher commands and `notams raw`. `NOTAMIFY_TOKEN` takes precedence over everything else, which suits CI, containers and agents.

`--auth account` or `--auth api-key` (or `NOTAMIFY_AUTH`) picks one explicitly.

## Use

```bash
notamify notams active EPWA EGLL --start now --hours 24
notamify affected EPWA --effect CLOSED:RUNWAY
notamify notams get NOTAM_ID
notamify briefing airport EPWA
notamify briefing flight create --origin EPWA@now/+2h --destination EGLL@+2h/+3h --aircraft B738
notamify watcher listeners list
notamify webhook listen --tunnel
notamify commands             # every command, its credit cost and the exit codes
```

On a terminal you get readable text. When the output is piped, as it is for agents, you get JSON; force either with `--json` or `--output text`.

Commands that may spend more than one credit (`--all`, briefings, prioritize) or change Watcher listeners ask for confirmation. Without a terminal they exit with code 4 and print the exact command to rerun with `--yes`. `--dry-run` shows the request and its estimated cost without sending it.

### Flight briefings

`briefing flight create` waits for the finished briefing, which can take a few minutes. `--no-wait` submits it and returns the job UUID at once:

```bash
notamify briefing flight create --origin EPWA@now/+2h --destination EGLL@+2h/+3h --no-wait
notamify briefing flight wait UUID    # free; also picks up a briefing you stopped waiting for
```

With both `--origin` and `--destination`, the briefing also covers NOTAMs along the way: on the direct track, or on your `--route`. `prioritize` takes the same options.

```bash
notamify briefing flight create --aircraft B738 \
  --origin EPWA@2026-11-09T08:00Z/2026-11-09T10:00Z --destination EGLL@2026-11-09T10:30Z/2026-11-09T13:00Z \
  --route "N0480F360 SOXER DCT OBOKA DCT LAM" --corridor 20 \
  --departure-time 2026-11-09T09:00Z --arrival-time 2026-11-09T11:30Z
```

`--corridor` is how far to look on each side of the track, in NM. `--cruise-altitude` is in feet, for a route that does not state a level. With both times, NOTAMs are checked at the time the flight passes them. Check the route before you send it: a point that is not recognised is skipped without a warning. If your sign-in does not accept these options, the command says so before it charges anything.

## For AI agents

```bash
notamify skill install                       # ~/.claude/skills/notamify/SKILL.md
notamify skill install --dir ~/.codex/skills # or any other skills directory
```

The skill tells an agent which command to use, how to read pagination and exit codes, and how to ask before spending credits. Chat apps without a shell (ChatGPT, Claude web and desktop) should use the hosted Notamify MCP server at `https://mcp.notamify.com/mcp` instead.

NOTAM interpretations and briefings are informational. Verify official aviation sources before making operational decisions.

The CLI is part of [notamify-sdk](https://github.com/skymerse/notamify-sdk-python); `python -m notamify_sdk.cli` runs the same command from the SDK alone.
