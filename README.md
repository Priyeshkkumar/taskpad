# Taskpad

A very small desktop to-do app (Electron) that runs its own MCP server on `127.0.0.1`. It lets Claude and ChatGPT read and change your tasks, and every change shows up in the window straight away. You can switch each MCP tool on or off from the terminal or from inside the app.

```
Claude Desktop / Claude Code / ChatGPT desktop
        │ stdio
        ▼
connector.js  (no tools of its own, plain Node, no dependencies)
        │ HTTP 127.0.0.1 + bearer token        ◀── tools/list_changed (SSE)
        ▼
Taskpad app  ── window: tasks, theme, messages, tool switches
             ── MCP server: 9 tools
             ── ~/.taskpad/{tasks.json, config.json, app.json}
```

## Run it

You need Node 22.12 or newer to install Electron. There is a `.nvmrc`, so with nvm run `nvm use`.

```bash
npm install
npm start            # opens the window and starts the MCP server on 127.0.0.1:8795
```

- **Port.** Set it with `TASKPAD_PORT`; `0` picks any free port. Connectors find the app through `~/.taskpad/app.json`, so the port can change.
- **Token.** A new random token is made on every start.
- **Closing the window (macOS).** The app keeps running, like other Mac apps. Quit it with Cmd+Q.

## Tools

| Tool | Group | Default | What it does |
|---|---|---|---|
| `get_app_status` | core | always on | Running?, task counts, theme, tools that are on |
| `list_tasks` | tasks | on | Tasks with id, title, notes, priority, done |
| `add_task` | tasks | on | Add a task (title, notes, priority) |
| `complete_task` | tasks | on | Mark done / not done |
| `update_task` | tasks | on | Change title, notes or priority |
| `delete_task` | cleanup | on | Delete one task |
| `clear_completed` | cleanup | **off** | Delete every done task |
| `set_theme` | ui | on | system / light / dark |
| `show_message` | ui | on | Banner in the window for a few seconds |

## Switch tools on and off

From the terminal (or open **MCP tools** at the bottom of the window):

```bash
npm run tools -- list
npm run tools -- disable delete_task
npm run tools -- enable --group cleanup        # groups: tasks, cleanup, ui
npm run tools -- reset
```

To get a `taskpad` command instead of `npm run tools --`, run `npm link`.

- **Where switches live.** Both the CLI and the window write `~/.taskpad/config.json`.
- **When they take effect.** The running app picks up a change within about half a second and sends `tools/list_changed`. The connector passes it on, so open chats update without reconnecting.
- **What a chat sees.** A switched-off tool disappears from the chat. If a chat calls it anyway, the call fails with an error that names the command to turn it back on.

## Connect Claude and ChatGPT

```bash
npm run build        # dist/taskpad.mcpb, dist/taskpad-claude-plugin.zip, dist/taskpad-chatgpt-plugin.zip
```

| Where | Install | You get |
|---|---|---|
| **Claude Desktop (chat)** | Double-click `dist/taskpad.mcpb` (Settings → Extensions) | The tools |
| | Customize → Plugins → Upload plugin → `dist/taskpad-claude-plugin.zip`, or **Add marketplace** with this repo's URL | The `taskpad` skill |
| **Claude Code** | `claude plugin marketplace add <this repo or folder>` then `claude plugin install taskpad-skills@taskpad` | Skill and tools (the plugin's `.mcp.json` starts the connector) |
| **ChatGPT desktop** | `npm run install-chatgpt`, restart ChatGPT, install **Taskpad** from your personal plugins | Skill and tools |

Then ask, for example: *"Add 'Buy milk' as high priority in Taskpad"*, *"What's still open?"*, *"Mark the report done and switch Taskpad to dark mode"*.

Some notes on how each surface behaves:

- **Claude chat** ignores a plugin's local MCP server, which is why its tools come from the `.mcpb` extension. In Cowork, installing both the extension and the plugin can show the tools twice.
- **The plugin and the extension** have different names (`taskpad-skills` vs `taskpad`) so they don't collide.
- **The ChatGPT installer** copies the plugin to `~/.codex/plugins/taskpad` and adds it to `~/.agents/plugins/marketplace.json`. It keeps your other entries and writes a `.bak` first. It also writes the absolute path of your `node` into the installed `mcp.json`, because desktop apps start with a short `PATH`.
- **If Taskpad isn't open,** the connector still connects. It offers only `get_app_status`, which says the app isn't running. When the app starts, the tools come back on their own.
- **Web and mobile chat** (claude.ai, chatgpt.com) can't reach `127.0.0.1`, because their connectors run in the vendor's cloud. They would need a public HTTPS tunnel with OAuth.

## Security

- The server binds to `127.0.0.1` only.
- `/mcp` needs the bearer token from `app.json` (mode 0600).
- The `Host` header must be the app's own address, which blocks DNS rebinding.
- Requests that carry an `Origin` header (web pages) are refused.
- The window runs sandboxed with context isolation. It has no Node access, only a fixed list of actions through `preload.js`.

## Layout

```
app/main.js               Electron main: store, MCP server, window, IPC
app/preload.js            the window's only bridge to the app
app/renderer/             the window (HTML/CSS/JS, no framework)
app/core/                 plain Node, no Electron: store, toggles, MCP tools, HTTP server
app/headless.js           the MCP server without a window (tests, quick tries)
cli/taskpad.js            taskpad tools list|enable|disable|reset
connector/                connector.js + manifest.json for the .mcpb
plugins/skill.md          the skill (source); plugins/claude, plugins/chatgpt get copies
scripts/build.mjs         sync copies + build dist/
scripts/install-chatgpt.mjs
test/e2e.mjs              30 end-to-end checks (connector ⇄ app, CLI, restarts, Electron smoke)
```

## Test

```bash
npm test
```

The tests use a temporary data folder and random ports, so your real tasks are never touched. If Electron is installed, they also start the real app with a hidden window.
