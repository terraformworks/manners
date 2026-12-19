# Licit

One gateway for your team’s AI agents. Connect GitHub, Linear or a remote MCP server once. Choose who can use it, see what each agent calls and stop access from your dashboard. Provider keys stay in your vault.

Licit runs on your own computer or in your AWS account. Agents use one `licit` command or a single MCP server.

**December 2026** · This directory contains the v0.3.0 gateway and the Node CLI. The CLI still installs from the standalone repository. No licence has been chosen yet.

## Try it on your own computer

From the `licit/` directory of this repository, run the following with [uv](https://docs.astral.sh/uv/).

```
uv run --no-project --with cryptography==51.0.1 python -m licit.dev up
```

It starts Licit and opens the dashboard with a one-time link to set your password. This mode runs everything as you, on one computer. It is for trying Licit. Keys here are not protected from other programs you run.

## Install it in your own AWS account

Open the setup page and press **Launch on AWS**: <https://terraformworks.github.io/licit/start/>

AWS opens its own "create stack" page in your account with everything filled in. You press Create. It makes one small server and a secure web address for it, about US$20 a month. Licit's website never sees your account. Details: `licit/aws/README.md`.

Prefer a terminal? `sh licit-install.sh` opens a local setup page that does the same with the AWS sign-in already on your computer.

## Connect an agent

Agents use Licit as a command. On the computer where the agent runs:

```
npm i -g github:terraformworks/licit
licit login --url <your Licit address>
```

`login` shows a code. Approve it on the dashboard's **Agents** page. Then `licit tools` lists the connections available to the agent. [Try your first GitHub read](licit/QUICKSTART.md#4-read-one-github-issue).

For agent apps that only take MCP servers, the same command is the bridge: `claude mcp add licit -- licit mcp`.

No Node? `curl -fsSL <your Licit address>/install.sh | sh -s -- <your Licit address>` installs a Python version of the same command.

## What is where

| Folder | What it is |
|---|---|
| `licit/` | Licit: the front, the broker, the relay, the dashboard (`console/`), the AWS install (`aws/`), the local setup page (`setup/`) |
| `docs/` | The landing page, [agent guide](docs/llms.txt) and AWS setup. Preview with `python3 -m http.server 8000 --bind 127.0.0.1 --directory docs` from this directory. |
| `cli/` | The `licit` command, in Node, with no dependencies |
| `core/`, `connectors/`, `trial/` | The gateway core, the GitHub and Linear connectors, and the wire rules they share |
| `licit/V0.md` | What v0 is, how its parts talk, and its honest limits |
| `licit/QUICKSTART.md` | The longer walk-through |

## Tests

```
uv run --no-project --with cryptography==51.0.1 python -m unittest discover -s . -p "test_*.py" -t .
```

## Honest limits of v0

- Sign-in is email and password, not passkeys.
- The built-in GitHub and Linear connectors only read data. By default, Licit offers remote MCP commands the server marks as read-only. **Allow all** can enable writes and deletes without a separate approval for each call.
- Devices inherit their owner’s grants. Under **Agents → Connection access**, the owner can block an individual connection on one device. This leaves other devices and the underlying grants unchanged. Stopping an individual agent blocks future calls and cannot undo a completed action.
- A pasted key passes through the dashboard's memory on its way to the vault. It is never stored or logged outside the vault.
- Between AWS's web address and the server, traffic is plain HTTP inside your own private network. The server has no port open to the internet.
- One server, one region. On the server the dashboard and the front run as one system user; neither holds a tool key.
- Remote MCP connections persist across restarts. Finish any pending sign-in before restarting.
