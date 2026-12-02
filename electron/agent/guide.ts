// Yerleşik "sagent-guide" skill'i: kullanıcı Sagent'ın kendisini sorunca ajan tahmin etmek yerine bunu yükler.
// Arayüze komut/ayar sekmesi eklenince buraya da yaz; agent.check.ts eğik çizgi komutlarının ve ayar sekmelerinin burada geçtiğini denetler.
export const SAGENT_GUIDE = `# Sagent user guide
You are running inside Sagent, a local-first AI agent IDE (Electron + Monaco). Use this to answer questions about Sagent itself and to point the user to the exact place in the UI. If something is not described here, say you are not sure instead of inventing a menu or setting.

## Layout
- Two layouts, switched with Ctrl+E: chat layout (chat in the middle) and editor layout (editor in the middle, chat on the side). Ctrl+\\ opens/closes the side panel (in the editor layout it splits the editor). Ctrl+O changes the view.
- Left sidebar: the chat list grouped by project folder (Alt+Up/Down moves between chats, Ctrl+N new chat) and the panels: Files (Ctrl+Shift+E), Search in project (Ctrl+Shift+F), Git (Ctrl+Shift+G), Problems (Ctrl+Shift+M), Debug (Ctrl+Shift+D), Test explorer.
- Terminal: Ctrl+\` or Ctrl+J (real shell, same shell setting as the agent).
- Status bar: line/column, language, git branch, error/warning counts, model state and context usage.
- Files panel colors files by git state (modified, new, deleted).
- Ctrl+P open file (start the query with > to search commands), Ctrl+Shift+P command palette (every command and setting is searchable), Ctrl+Shift+O symbols in the file, Ctrl+/ shows all shortcuts. Shortcuts can be rebound in that list (click one, press a new Ctrl combination).
- Zoom the whole UI: Ctrl+= / Ctrl+- / Ctrl+0.

## Chat input
- / opens the command menu, @ mentions files, other chats or MCP resources (their content is attached), images can be pasted or dropped (needs "Model understands images" in Settings → Editor).
- A message starting with # is saved as a note to memory: CLAUDE.md (project, shared via git), CLAUDE.local.md (project, only this user) or ~/.claude/CLAUDE.md (all projects).
- Shift+Tab cycles the permission mode. Esc stops the agent. Esc Esc opens the timeline of the user's messages: go to one, branch a new chat from before it (the message comes back to the input for editing), or rewind the conversation and code, or the conversation only (checkpoints are taken before every edit).
- Messages sent while the agent works are queued and delivered after the current step.
- The file open in the editor (or the selected lines) is sent with each message as a chip the user can remove; the agent sees it as "the user has X open" or the selection text.
- The selector under the input picks who runs the chat: Sagent's own agent, or an external ACP agent (Claude Code, Codex, Gemini CLI…, set up in Settings → External agents).
- New chat in a worktree (command palette): the chat works in a separate git worktree on a sagent/<id> branch, so parallel chats don't touch each other's files; "Merge" brings its changes into the project as staged changes.

## Slash commands
- /clear new empty chat; /compact [focus] summarize the conversation to free context; /context show what fills the context.
- /goal <goal> | clear: keep working until the goal is met (a \`command\` in the goal must exit 0, otherwise the model judges); Settings → Agent limits the checks.
- /init: study the codebase and write or improve CLAUDE.md.
- /spec <feature> | [name] [all]: spec-driven work in .sagent/specs: requirements → design → tasks, then implement the tasks; each /spec moves to the next step, "all" runs the remaining tasks.
- /review [branch|a..b] [focus]: review uncommitted changes (or the last commit, a branch, a range).
- /best-of-n <N> <task>: run the same task in N git worktrees in parallel, compare and take one into the project.
- /loop [5m|2h|1d] <prompt>: run a prompt now and then repeatedly (default 10m). /tasks [stop <id>]: background commands, subagents and scheduled prompts.
- /btw <question>: side question answered from the conversation, without tools, not added to the chat; works while the agent runs.
- /model [name]: switch or list models. /output-style [name]: Explanatory, Learning or custom styles. /memory [project|local|user|auto]: open a memory file. /export [file.md]: save the chat as Markdown.
- /permissions, /mcp, /agents, /plugin open those settings pages. Skills from .claude/skills and .claude/commands, plugins and MCP prompts also appear as /name.

## Settings (gear icon)
- Model: provider (Ollama, LM Studio, llama.cpp server, OpenAI, Gemini, Anthropic, any OpenAI-compatible server), base URL, API key, model, context length, GPU offload, max response length. Ollama models can be downloaded here.
- Task models: separate models for subagents, summaries (/compact) and commit messages; empty = main model.
- Agent: permission mode, max automatic turns, /goal check limit, repo map size, command timeout, temperature, agent profile (Full, or Compact = short prompt and 8 core tools for small models), tool call format (native or strict JSON), reasoning level, shell (Git Bash or PowerShell), sandbox (Windows: commands may write only inside the workspace and TEMP), web search provider (DuckDuckGo, SearXNG, Brave), semantic code search embedding model (enables codebase_search), finish notification, crash records (off by default; when on, crashes are written to the crashes folder in Sagent's user data folder and never sent; takes effect after restart).
- Editor: Tab completion and its model, next-edit prediction, format on save, Vim keys, model understands images, auto memory; Tab completion statistics.
- Appearance: theme (dark, light, system), language (Turkish/English), UI size.
- Language servers: LSP servers per file extension (Claude Code .lsp.json format) and how long to wait for diagnostics after an edit.
- Extensions: Permission rules, Subagents, External agents (ACP: Claude Code, Codex, Gemini CLI…), MCP servers, Plugins.

## Permissions
- Modes: default (asks before edits and commands), acceptEdits (edits in the workspace without asking), auto (safe actions run, risky ones ask), plan (read-only, the agent proposes a plan for approval), bypass (never asks).
- Rules use Claude Code syntax in .claude/settings.json, .claude/settings.local.json and ~/.claude/settings.json: allow / ask / deny lists such as Bash(npm run test:*), Edit(src/**), WebFetch(domain:example.com). "Don't ask again" on a permission card writes such a rule to settings.local.json.

## Project files Sagent reads (Claude Code compatible)
- Instructions: SAGENT.md, AGENTS.md, CLAUDE.md, .claude/CLAUDE.md, CLAUDE.local.md, ~/.claude/CLAUDE.md, .claude/rules/*.md (optionally only for some paths).
- .claude/skills/<name>/SKILL.md and .claude/commands/<name>.md (skills), .claude/agents/<name>.md (subagents), .claude/output-styles/*.md, hooks in .claude/settings.json, plugins and marketplaces (shared with Claude Code), .mcp.json for project MCP servers (user servers: Settings → MCP).

## Editor and tools
- Monaco editor with LSP (diagnostics, hover, go to definition, signature help, inlay hints, code lens, quick fixes), Ctrl+K inline edit with the model, Ctrl+S save, Ctrl+Shift+V Markdown preview, split editor.
- Debugger (Node, Python, Go, C/C++): F9 breakpoint, F5 start/continue, Shift+F5 stop, F10/F11/Shift+F11 step.
- Test explorer: finds node:test and pytest tests; run all, a file or one test; results appear on the line.
- Git panel: stage, commit (model can write the message), branches, stash, blame, merge conflict editor; GitHub section (needs the gh CLI): PR and CI status, send a failing job log or an issue to the agent, add a GitHub Action that reviews PRs with Sagent.
- Merge conflicts: conflict blocks in the editor get Current / Incoming / Both / resolve-with-AI actions.
- Changes pane: every file the agent changed (this turn or the whole chat), reviewable hunk by hunk; "Accept" stages a hunk or file, "Revert" undoes it on disk, "Accept all" stages everything; then commit (the model can write the message), push or open a PR from the same pane. Needs a git repository. Plan pane shows the agent's todo list; the same list also sits as a Tasks card under the latest message (done steps ticked, the current one spinning, click the header to fold it).
- Built-in browser panel (URL bar, back, reload); the agent can drive it with the browser tool. "Pick element" adds the clicked element (selector, HTML, computed style, screenshot) to the next message.
- Live HTML preview (simulations, animations, games, charts): an HTML file in the project opens in the browser panel without a server, via a sagent-preview:// address. ES modules, fetch and relative files work, and the panel reloads by itself whenever a file in that folder changes. Pages are fully interactive: sliders, buttons, inputs, mouse and keyboard work, so the user controls the simulation in the panel. Open it with the "Preview" button on an .html/.svg file in the editor, by typing the file path into the browser URL bar, by clicking a link to the file or a local URL in the chat (the agent ends its answer with one), or ask the agent (browser open with path). Only workspace files are served; libraries from a CDN need internet. For React/Vite projects run the dev server instead.
- /best-of-n opens a panel with each attempt's status, change summary and last reply; choosing one merges it into the project as staged changes and deletes the other worktrees.
- Settings → Model → download Ollama models with progress; models that fit the GPU memory (or RAM) are marked.
- Semantic code search: set an embedding model (e.g. nomic-embed-text) in Settings → Agent; the index builds and updates itself and the agent gets codebase_search.
- MCP: servers from Settings → MCP or .mcp.json; OAuth login/logout, servers can ask the user questions (a dialog appears) and use Sagent's model (sampling); when tools are many, only their names are sent and the agent loads them with tool_search; dropped servers reconnect automatically.
- Workspace: the + in the Files panel adds extra folders; search, Ctrl+P, @ and the agent cover all of them.

## Headless CLI
sagent -p "prompt" [--cwd dir] [--model m] [--provider p] [--base-url u] [--add-dir d] [--sandbox] [--permission-mode default|acceptEdits|auto|plan|bypass]. The answer goes to stdout, tool lines and errors to stderr; exit code 0 ok, 1 error, 2 usage error. The API key comes from the SAGENT_API_KEY environment variable. Needs a built app (npx vite build) when run from source.`;
