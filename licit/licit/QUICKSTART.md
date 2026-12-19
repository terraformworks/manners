# Licit v0 quick start

The contract is [`V0.md`](V0.md).

Licit sits between your AI agents and your tools. Agents never see your keys. You see what each agent did.

Run the server commands from the `licit/` product directory in Manners, or the root of a standalone Licit checkout. You need [uv](https://docs.astral.sh/uv/) for the local trial.

## 1. Try it on your own computer

```bash
uv run --no-project --with cryptography==51.0.1 python -m licit.dev up
```

- It starts four parts: front, broker, relay and console. Logs go to `~/.licit-dev/logs/`.
- It opens the console at `http://127.0.0.1:8080`. If 8080 is taken, it picks the next free port and says which.
- The first time, it prints a one-time owner link. Open it, set your password, and choose **Just me** or **A team**.
- Press Ctrl-C to stop everything.
- `python -m licit.dev status` shows which parts answer. `python -m licit.dev reset --yes` deletes `~/.licit-dev` (stop it first).

Dev mode runs everything as you, on this computer. It is for trying Licit. Keys here are not protected from other programs you run.

## 2. Install it on AWS

```bash
sh licit-install.sh
```

This opens a setup page in your browser. It shows your AWS profiles, what it will create and the monthly cost. Nothing is created until you press Create. It makes one small server, a private network and an HTTPS address in your own account. When the server is ready, the page opens your console with a one-time owner link.

## 3. Connect an agent

On the machine that runs the agent, use Node 20 or newer. Replace the example address with the one under **Agents** in your console.

```sh
npm i -g github:terraformworks/licit
licit login --url http://127.0.0.1:8080
```

Approve the matching pairing code on the **Agents** page. Run `licit tools` to list your connections. If the list is empty, go to **Tools** to add one.

For an app that requires MCP, use `licit mcp` after pairing. For example, run `claude mcp add licit -- licit mcp` for Claude Code.

## 4. Read one GitHub issue

In **Tools**, add the built-in GitHub connection. Name it `github`, choose the owner and repository, and enter the provider key in the console. Use a repository where you can read issues. Replace `acme/gateway` below with its full name. For a private connection, replace `github` with the connection ID shown under **Use with an agent**.

```sh
licit github issues list acme/gateway --limit 1
```

The response contains up to one open issue. Look for the command and its outcome under **Activity**. To try the stop control, stop this agent under **Agents** and repeat the command. Licit will refuse it until you restore access.

## 5. Block a connection on one device

In this checkout, open **Agents → Connection access** for a device you paired. Select **Block** next to GitHub. Run `licit tools` again. GitHub disappears on this device and calls to it are refused. Another paired device keeps its access. To undo the block, select **Remove block** and confirm.

- Devices inherit their owner’s current and future grants. A block applies to the connection ID, even if you reconnect it under the same ID.
- Stop and Resume leave blocks in place. Removing a block never resumes a stopped device or grants new resources.
- A change can withhold in-flight results from that device. Check what happened before retrying a write.

## Honest limits of v0

- A pasted key goes browser → HTTPS → console → safe. It passes through the console's memory. It is never stored outside the safe, never logged, and never sent to the front.
- Sign-in is email and password, not passkeys.
- The built-in GitHub and Linear tools are read-only. Remote MCP connections start with commands the server marks as read-only. **Allow all** can enable writes without asking again. Switching back cannot undo changes.
- One server, one region. On AWS every part runs on the same server. The broker and the relay (which hold keys) run as their own OS users; the front and the console share one, so a break-in to either can act as the other (see `V0.md`).
- A new tool can take up to 15 seconds to show up for agents.
- Invites are emailed only when a Resend key is set. Otherwise the console shows the link to copy.
