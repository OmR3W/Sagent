# Agent progress/feedback UX: Antigravity, Cline, Roo Code, Zed Agent Panel, Continue (research date 2026-10-07)

Method caveat: most doc pages were read through WebFetch, which returns a small-model summary of the page, not raw text. Quoted fragments are the summarizer's quotes of the page and were not verified against the raw HTML. Where a doc page did not mention a feature, that is recorded as a gap, not as proof the feature is absent. Third-party blogs are labelled as such.

Status of each tool as of Oct 2026 (this matters for "current state"):
- Roo Code is shut down. Its GitHub repo was archived 2026-05-15 and the README says the extension was shut down that day. Everything on Roo below is historical reference, but it is the richest per-request telemetry UI of the group.
- Cline has been re-architected (SDK + CLI v3 + desktop app + Kanban research preview + VS Code extension 4.x). Old "sidebar extension" docs still exist.
- Antigravity went from the 1.x IDE + "Agent Manager" window (Nov 2025) to Antigravity 2.0, a standalone desktop app (announced 2026-05-19 at Google I/O).

---

## 1. Google Antigravity: Agent Manager, Inbox, Artifacts, comments, status, notifications

### Takeaway
Antigravity's core idea is replacing the raw tool-call log with Artifacts (plan, task list, walkthrough, screenshots, browser recordings) that the user reviews and comments on, with a separate "manager" surface for many parallel agents. The strongest, best-sourced parts are the artifact/review loop; the per-agent status and Inbox details come mostly from third-party tutorials and are weakly sourced.

### Cited Findings
Agent Manager / mission control
- Google's launch post describes the Manager surface as "a dedicated interface where you can spawn, orchestrate, and observe multiple agents working asynchronously across different workspaces." — [Google Developers Blog](https://developers.googleblog.com/en/build-with-google-antigravity-our-new-agentic-development-platform/) (read via summarizer)
- Antigravity 2.0 is "the standalone desktop command center for your agents" with asynchronous task management, scheduled tasks via cron, and voice. Docs sections: Remote Control, Terminal, Browser, Artifacts, Projects, Permissions; slash commands incl. Boost, Plan, Teamwork; Extend: MCP, Skills, Custom subagents, Hooks, Sidecars. — [Antigravity docs home](https://antigravity.google/docs/home)
- 2.0 launch (2026-05-19, Google I/O): standalone desktop app on macOS/Linux/Windows; built around four objects: Conversations, Projects (can span multiple folders/repos), Artifacts, Tasks (scheduled/background). Improved sidebar organization, "a sleek review flow for changes made by agents", UI for scheduled tasks and dynamic subagents, live voice transcription. Also a Go CLI and public SDK. — [i-scoop summary (third party)](https://www.i-scoop.eu/google-antigravity-2-0/), [Pasquale Pillitteri (third party)](https://pasqualepillitteri.it/en/news/2914/antigravity-2-0-google-io-2026-multi-agent-suite), [TNW (third party)](https://thenextweb.com/news/google-antigravity-2-desktop-cli-sdk-io-2026). Official post: [Introducing Antigravity 2](https://antigravity.google/blog/introducing-google-antigravity-2) says conversations are "grouped by 'project'", mentions "dynamic subagents", `/schedule` crons, and slash commands `/goal`, `/grill-me`, `/schedule`, `/browser`.
- Codelab positions 2.0 as the central command center "to launch, monitor, and orchestrate" agents; standalone, independent of an IDE. — [Google codelab](https://codelabs.developers.google.com/getting-started-google-antigravity)

Inbox, status, notifications (weaker sourcing, mostly 1.x-era third-party tutorials)
- Third-party tutorials say the Agent Manager has an "Inbox" where every started task/conversation appears; agents leave alerts when they need approval or finished. — [Altamira blog](https://www.altamira.ai/blog/antigravity-is-agent-first-coding-tool/) (search snippet only)
- Per a third-party walkthrough: the UI has "a little bell icon and a small blue dot"; blue dot "usually indicates that a step is complete", bell "means you need to review something"; clicking the bell shows Reject / Run options for what the agent proposed. — [sonusahani.com](https://sonusahani.com/blogs/agent-manager-antigravity) (third party, 1.x)
- A search snippet claims inbox shows "user consent requests and task status updates (e.g., failed, input requested, feedback requested)" with click-through to the task page. The snippet source was a mixed result set that included non-Antigravity products (Beam, DailyBot), so attribution to Antigravity is UNCONFIRMED. Do not rely on it.
- Manager has a "Following" button/badge to choose whether to follow the agent's work. — [gend.co review (third party)](https://www.gend.co/blog/google-antigravity) (search snippet only)
- In the Antigravity CLI, artifacts use a keyboard-driven review panel and "a notification appears in your terminal status bar" when approval is needed. — [Antigravity docs, Artifacts](https://www.antigravity.google/docs/artifacts) (search snippet)

Artifacts
- Docs define an artifact as a "structured deliverable created by the agent to accomplish its task and communicate its progress"; types: rich Markdown plans, code diffs, architecture diagrams, images, browser recordings. Desktop app has "a visual sidebar and review pane specifically optimized for displaying, organizing, and managing rich artifacts." — [Antigravity docs: Artifacts](https://antigravity.google/docs/artifacts)
- Codelab artifact list: Implementation Plan (approach + tech stack), Task List ("concrete steps the agent will follow, communicating progress"), Code Diffs, Walkthrough (post-completion summary with screenshots or browser recordings). — [Google codelab (IDE)](https://codelabs.developers.google.com/getting-started-agy-ide)
- Launch post: artifacts are "tangible deliverables like task lists, implementation plans, screenshots, and browser recordings"; goal is to avoid making users parse raw tool calls. — [Google Developers Blog](https://developers.googleblog.com/en/build-with-google-antigravity-our-new-agentic-development-platform/)
- Codelab line: "Artifacts solve the trust gap. When an agent claims to fix a bug, the developer previously had to read the code to verify." — [Google codelab](https://codelabs.developers.google.com/getting-started-google-antigravity)
- Agent may open a browser, test manually, and produce a walkthrough with browser recordings. — [Google codelab (IDE)](https://codelabs.developers.google.com/getting-started-agy-ide)

Commenting / steering / review policy
- "Leave feedback directly on the Artifact, similar to commenting on a doc, and the agent will incorporate your input without stopping its execution flow." — [Google Developers Blog](https://developers.googleblog.com/en/build-with-google-antigravity-our-new-agentic-development-platform/)
- Review policy (Settings > Agent tab): "Request Review (Recommended)" = agent always halts for explicit approval; "Always Proceed" = never halts. Planning mode is where plan artifacts are generated. — [Antigravity docs: Artifact review](https://www.antigravity.google/docs/artifact-review)
- Implementation plan artifact: "Proceed" button in both conversation and artifact header, inline commenting, a "Review" action to submit all comments; agent iterates on the plan from comments. — [Antigravity docs: Implementation plan](https://www.antigravity.google/docs/implementation-plan)
- Terminal command auto-execution is a separate policy: "Always Proceed" vs "Request Review". — search snippet of [Antigravity docs](https://www.antigravity.google/docs/artifacts)
- Docs: agent "pauses at intermediate milestones and requests review on its plans or code edits"; users can steer with inline feedback without file modifications. — [Antigravity docs: Artifacts](https://antigravity.google/docs/artifacts)

Speed / stall / loop / interrupt
- Marketing speed claim, not a UI feature: a third-party roundup quotes "277 tokens per second" for Antigravity with Gemini 3.5 Flash vs 64 for Claude Code with Opus 4.8. I found no live tok/s indicator in any of the five tools. — search snippet from [DataCamp comparison](https://www.datacamp.com/blog/claude-code-vs-antigravity) (unverified, vendor-adjacent)

Known complaints (Google AI forum, 2025-2026)
- Many forum threads on "Agent terminated due to error" / "Agent execution terminated due to error" and a "Retrying" loop; users complain that nothing indicates an outage or backend failure, so they burn hours debugging. — [forum thread 115443](https://discuss.ai.google.dev/t/antigravity-broken-getting-only-agent-execution-terminated-due-to-error/115443?page=12), [thread 139963 "Persistent Retrying loop"](https://discuss.ai.google.dev/t/bug-agent-terminated-due-to-error-persistent-retrying-loop-in-antigravity/139963), [thread 140014](https://discuss.ai.google.dev/t/bug-critical-outage-persistent-high-traffic-agent-termination-loop/140014)
- Reported causes include very large context (huge MCP instructions, 1000+ grep hits, big files) and a hung background terminal command being read as termination. — [Medium debug checklist (third party)](https://medium.com/@springmusk/how-to-fix-agent-terminated-due-to-error-in-antigravity-real-world-debug-checklist-ae795dee11c3) (search snippet)
- One reviewer: UX is "rich, even a little too rich". — [gend.co (third party)](https://www.gend.co/blog/google-antigravity) (snippet)

### Inferences
- Antigravity's differentiator is that review happens on durable, structured documents with doc-style comments that are injected live, rather than on a log. For Sagent this suggests a "plan/task list/walkthrough" artifact panel with selection-anchored comments that do not interrupt the run.
- Two distinct policies exist (artifact review vs terminal auto-exec), i.e. approvals are split by "what kind of thing" not one global switch.
- The error-loop complaints show a gap: opaque "terminated due to error" with no cause or retry state is a top frustration.

### Gaps
- Official docs pages for Agent Manager/Inbox returned 404/connection errors; Inbox status semantics (running/blocked/done icons) are not confirmed from a primary source for 2.0.
- No confirmed primary-source detail on how browser recordings are displayed or on screenshot annotation.
- No primary-source detail on desktop/OS notifications in 2.0.
- No Reddit/HN threads were retrieved for Antigravity UX specifically.

---

## 2. Cline and Roo Code: plan/act, approvals, per-request cost/tokens, context bar, retry/failure, mistake limit, checkpoints, terminal, subtasks, todo

### Takeaway
Roo Code (now shut down) had the most granular telemetry UI: per-request API row with spinner, "API Streaming Failed", rate-limit wait, task header with tokens/cache/API cost/context length, a context bar with reserved-for-output, configurable consecutive-mistake dialog, auto-approve request/cost limits, "Continue While Running" for terminals. Cline has the same lineage (task header, checkpoints, auto-approve, plan/act) and in 2026 has moved to a desktop app, CLI and Kanban with loop-detection work in progress.

### Cited Findings
Project status
- Roo Code repo archived by owner 2026-05-15; README: extension shut down May 15; points to ZooCode (community fork) and Cline. — [GitHub: RooCodeInc/Roo-Code](https://github.com/RooCodeInc/Roo-Code); last release v3.54.0 on 2026-05-15 per the GitHub API (`api.github.com/repos/RooCodeInc/Roo-Code`)
- Cline is active: extension v4.1.23, CLI v3.0.69, desktop v0.0.44 and SDK v0.0.91 all released 2026-10-07. — [GitHub releases API: cline/cline](https://github.com/cline/cline/releases)
- Cline surfaces in docs: Desktop app (parallel sessions, scheduled tasks, import conversations), IDE, TUI, ACP, Kanban, CLI scheduling/connectors/agent-teams. — [Cline docs index](https://docs.cline.bot/llms.txt), [Cline desktop](https://docs.cline.bot/usage/cline-desktop.md)

Plan/Act and approvals
- Cline Plan mode is read-only ("cannot modify any files or execute commands"); Act executes; conversation preserved on switch; optional different model per mode; docs recommend checkpoints before Act. — [Cline docs: Plan & Act](https://docs.cline.bot/core-workflows/plan-and-act)
- Cline auto-approve menu toggles: read files (workspace/external), edit files (workspace/external), terminal commands (safe / needs-approval), browser, MCP, Notifications. Commands are classified dynamically (`git status` goes through; `rm -rf`, `npm install` need approval). YOLO mode auto-approves everything including mode transitions. — [Cline docs: Auto approve](https://docs.cline.bot/features/auto-approve)
- Cline notifications: "OS-level notifications when approval is required, and when an auto-approved terminal command has been running for 30 seconds." — [Cline docs: Auto approve](https://docs.cline.bot/features/auto-approve)
- Roo auto-approve: dropdown with master switch and per-category tiles (read, edit, execute commands, browser, MCP, switch modes, create/complete subtasks, answer follow-ups) with risk labels; hotkey Cmd/Ctrl+Alt+A; write delay tied to VS Code Problems pane; follow-up question auto-selects first suggestion after a timeout (1-300s, default 60s). — [Roo docs: Auto-approving actions](https://roocodeinc.github.io/Roo-Code/features/auto-approving-actions)
- Roo UI strings show limits as first-class UX: "Auto-Approved Request Limit Reached", "Auto-Approved Cost Limit Reached". — [Roo en/chat.json](https://raw.githubusercontent.com/RooCodeInc/Roo-Code/main/webview-ui/src/i18n/locales/en/chat.json) (summarizer extraction)

Per-request status, tokens, cost, context bar
- Roo string keys: `apiRequest.streaming` "API Request..."; `apiRequest.streamingFailed` "API Streaming Failed"; `apiRequest.rateLimitWait` "Rate limiting"; `retry.title` "Retry" with tooltip "Try the operation again"; `costs.total` "Total Cost: ${{cost}}"; `costs.totalWithSubtasks` "Total Cost (including subtasks)"; `tokenProgress.tokensUsed` "Tokens used: {{used}} of {{total}}"; `tokenProgress.reservedForResponse` "Reserved for model response: {{amount}} tokens"; task header labels "Tokens", "Cache", "API Cost", "Context Length"; "Truncating context..." and "Condensing context..." as in-progress rows; `modelResponseIncomplete` "Model Response Incomplete". — [Roo en/chat.json](https://raw.githubusercontent.com/RooCodeInc/Roo-Code/main/webview-ui/src/i18n/locales/en/chat.json)
- Cline task header shows token usage, API cost and execution time; cost estimate "updates after each API request"; a context bar shows how full the window is; history list shows initial prompt, timestamp, token usage; sort by "Most Expensive/Most Tokens". — [Cline docs: Task management](https://docs.cline.bot/core-workflows/task-management)
- Cline context bar splits input, output and cache tokens (search-summary; not read from the raw page). — [Cline docs: Understanding context management](https://docs.cline.bot/prompting/understanding-context-management)
- Cline Auto Compact: summarization shows as a tool call "showing the cost like any other API call"; falls back to rule-based truncation for other models. — [Cline docs: Auto compact](https://docs.cline.bot/features/auto-compact)

Retry, stall, mistake limit, loop detection
- Roo: `consecutiveMistakeLimit` default 3; a single "Error & Repetition Limit" slider unifies consecutive-error and tool-repetition limits (ToolRepetitionDetector previously hard-coded to 3); hitting it triggers the "Roo is having trouble..." dialog; setting 0 = unlimited and disables the dialogs. — [Roo PR #5752](https://github.com/RooCodeInc/Roo-Code/pull/5752) (summarizer; PR body also read via GitHub API)
- Roo "having trouble" message was historically shown to users of weaker/Gemini models with generic advice to use Claude; a fix shipped in 3.16.2. — [Reddit r/RooCode "Roo is having trouble" (2025-05)](https://redlib.hackliberty.org/r/RooCode/comments/1kguinc/roo_is_having_trouble/mr71l0n/?context=3) (search snippet)
- Roo `ConsecutiveMistakeError` and `consecutiveMistakeCount` exist in Task; telemetry for consecutive mistakes added Dec 2025. — [DeepWiki Roo error handling (third party)](https://deepwiki.com/RooCodeInc/Roo-Code/5.5-error-handling-and-retries) (search snippet), [Roo PR #10193](https://github.com/RooCodeInc/Roo-Code/pull/10193)
- Cline (2026): open PR "Recognize progress in repeated tool-call loops" - old detector looked only at tool name + input so legitimate polling hit the hard loop limit; new one treats changed successful output or explicit progress (`42%`, `3/10`) as progress, with a bounded budget (`hardThreshold * 4`). — [cline/cline PR #12543](https://github.com/cline/cline/pull/12543)
- Cline (2026): issue of CLI making 870 provider requests in a tool-use loop until killed; asks for bounded cycles and a clear error. — [cline/cline #11542](https://github.com/cline/cline/issues/11542); related open PRs: [default maxIterations #12398](https://github.com/cline/cline/pull/12398), [CLI hanging on "Thinking..." when stream stalls #12954](https://github.com/cline/cline/pull/12954) (titles only)
- Cline SDK 0.0.91 / CLI 3.0.69: a response with missing/unrecognized finish reason is not treated as complete; the agent continues once with a hidden message, a second unknown finish fails the run; queued user messages are consumed at every request boundary. — [Cline releases](https://github.com/cline/cline/releases)
- Cline desktop 0.0.44: if Cline Hub connection drops mid-chat, the app reconnects for up to a minute, queued messages are sent when back, otherwise the turn ends with a notice. — [Cline releases](https://github.com/cline/cline/releases)
- Third-party "failure point" guides describe Cline/Roo "API Request" spinners that sit with no tool running or token movement and no built-in timeout, citing Cline issues #2462 and #4205 (503 retry loop). — [shardstitch.com (third party, low authority)](https://shardstitch.com/guides/cline-api-request-stuck/)
- I could not confirm the literal string "Cline is having trouble" from a Cline primary source (searches returned none). The mistake-limit dialog is confirmed only for Roo.

Checkpoints
- Cline: checkpoint with Compare (opens editor diff viewer of what changed) and Restore with three options: Restore Files, Restore Task Only, Restore Files & Task. — [Cline docs: Checkpoints](https://docs.cline.bot/features/checkpoints)
- Roo: checkpoints appear inline in chat history with buttons; "View Differences" (green/red); Restore Files Only, or Restore Files & Task (confirmation, irreversible); task checkpoint marks the start state. — [Roo docs: Checkpoints](https://roocodeinc.github.io/Roo-Code/features/checkpoints)

Terminal output and "proceed while running"
- Roo shell integration streams output to the model; middle-truncation with omission marker (500-line default), char cap keeps ~20% head/80% tail, progress-bar compression; stop button in chat; `commandExecutionTimeout` 0-600s default 0. — [Roo docs: Shell integration](https://roocodeinc.github.io/Roo-Code/features/shell-integration)
- Roo strings: "Running", "Continue While Running", "Kill Command", "Command Output". — [Roo en/chat.json](https://raw.githubusercontent.com/RooCodeInc/Roo-Code/main/webview-ui/src/i18n/locales/en/chat.json)
- Cline open PR adds a background `monitor` tool (start/list/stop) streaming batched process output into the session's pending-prompt queue without blocking the turn. — [cline/cline PR #13261](https://github.com/cline/cline/pull/13261)

Orchestrator / boomerang subtasks, todo list, queue
- Roo: UI shows the parent/child task hierarchy; the parent pauses while a subtask runs and gets back only a summary; subtask creation and completion require approval by default; subtasks run in isolated context. — [Roo docs: Boomerang tasks](https://roocodeinc.github.io/Roo-Code/features/boomerang-tasks)
- Roo strings: "{{completed}} of {{total}} to-dos done", "Subtask Instructions", "Queued Messages". — [Roo en/chat.json](https://raw.githubusercontent.com/RooCodeInc/Roo-Code/main/webview-ui/src/i18n/locales/en/chat.json). The Roo todo-list docs page returned 404.
- Cline Kanban (research preview): board of cards each with own worktree and terminal; "Monitor progress from card status and latest agent output"; inline diff review with line comments; commit / open PR; trash removes worktree. — [Cline docs: Kanban](https://docs.cline.bot/usage/kanban.md)
- Cline subagents: parallel research agents that keep the main context clean. — [Cline docs index](https://docs.cline.bot/llms.txt)

Speed
- No tokens-per-second display found for Cline or Roo in docs or UI strings (Roo i18n has no such key in the extracted set).

### Inferences
- Roo's UI string set is a good checklist for a request row: streaming, failed, rate-limit wait, retry, condensing, truncating, response-incomplete, reserved-for-output.
- Limits (request count, cost) surfaced as modal "limit reached" asks are a simple budget guard that Sagent can copy.
- Both lineages learned that name+input loop detection yields false positives on polling; Cline's 2026 fix (progress-aware detection) is the current best practice.
- Loop/stall handling remains a live pain point in Cline CLI in 2026 (870-request loop, "Thinking..." hang).

### Gaps
- No primary-source description of Cline's exact retry/countdown UI or of its "mistake limit" dialog in the 4.x extension or the 2026 desktop app.
- Cline desktop/Kanban docs do not describe status icons, notifications or approvals.
- Roo's retry countdown ("Retrying in N seconds") string was not found in the extracted i18n subset (only `rateLimitWait`, `retry.title`); may be in another namespace.
- Not retrieved: user complaints from Reddit/HN on Cline/Roo UX beyond the few above.

---

## 3. Zed Agent Panel (incl. external agents via ACP)

### Takeaway
Zed has the most complete steering stack: tool-call cards with an allow/deny menu, follow mode, multibuffer review, per-edit restore checkpoints, queued messages with "Steer", token usage near the profile selector with auto-compaction, desktop/sound notifications, and (2026) sidebar status icons for each thread. Known gaps: no cache-hit display, no loop/budget guard, and external ACP agents lack some features.

### Cited Findings
- Responses stream with indicators showing which tools the model is using. — [Zed docs: Agent Panel](https://zed.dev/docs/ai/agent-panel)
- Follow mode: crosshair icon at bottom-left of the panel makes the editor jump to each file the agent touches; holding Cmd/Ctrl when submitting enables it automatically. — [Zed docs: Agent Panel](https://zed.dev/docs/ai/agent-panel.md)
- Review: panel lists files and line counts changed; expanding opens (or `shift-ctrl-r`) a multi-buffer tab; accept/reject each hunk or all; inline single-file review via `agent.single_file_review`. — [Zed docs: Agent Panel](https://zed.dev/docs/ai/agent-panel.md)
- Checkpoints: a "Restore Checkpoint" button appears every time the model edits, including when interrupted mid-edit. (Docs note checkpoints may be unavailable for some external agents.) — [Zed docs: Agent Panel](https://zed.dev/docs/ai/agent-panel.md)
- Threads Sidebar (`cmd-alt-j`) lists all threads grouped by project; multiple threads run in parallel, each with own agent, context and history; optional git worktree isolation per thread; archived threads go to Thread History. — [Zed docs: Agent Panel](https://zed.dev/docs/ai/agent-panel.md)
- Sidebar status icons for thread states (commit #49505, mirror): generation done = blue dot; blocked on tool permission/confirmation = yellow warning triangle; error = red X; confirmation and error decorations persist while the thread is in that state. — [Zed commit mirror via search snippet](https://git.secluded.site/zed/commit/71a6d0005a911e4db66b20fb0f580f54dd229c6e) (could not open the full page; treat details as likely but unverified)
- Queue and steer: messages sent while generating are queued and sent when generation finishes; toggling "Steer" on a queued message interrupts "at its next step (usually between a tool call and a response)"; queued messages can be edited or removed; "Send Now" (double-enter); Steer is only for the Zed Agent, not external agents; Stop button interrupts immediately. — [Zed docs: Agent Panel](https://zed.dev/docs/ai/agent-panel.md)
- Token usage appears near the profile selector in the message editor; auto-compaction as threads approach the configured threshold (`agent.auto_compact`), manual `/compact`; banner if model context window < 80,000 tokens. — [Zed docs: Agent Panel](https://zed.dev/docs/ai/agent-panel.md)
- An earlier fix made the counter show the last request's token count plus an estimate for unsent editor/context content, instead of cumulative usage. — Zed commit log mirror, [git.secluded.site](https://git.secluded.site/zed/commits/v0.195.4) (search snippet)
- Notifications: `agent.notify_when_agent_waiting` (visual desktop notification) and `agent.play_sound_when_agent_done` (sound), used together or separately. Changelog items mention a notification when a thread halts for any reason, and automatic retry for more agent errors. — [Zed docs: Agent Panel](https://zed.dev/docs/ai/agent-panel.md); changelog items from commit-log search snippets (low confidence)
- Tool permission UI: a tool card with a menu: Allow once / Deny once; "Always for <tool>"; "Always for <pattern>" (terminal commands parsed per sub-command in chains; MCP tools only tool-level). — [Zed docs: Tool permissions](https://zed.dev/docs/ai/tool-permissions.md)
- External agents (ACP) appear in the Agent Panel and Threads Sidebar; model/auth config is owned by the external agent; Zed profiles don't apply; features like checkpoints and token display may be unavailable; ACP logs via `dev: open acp logs`. — [Zed docs: External agents](https://zed.dev/docs/ai/external-agents)
- Complaint (open, 2026-10-05): with a read-only `ask` profile the agent called `read_file` 171 times (195 calls, 0 edits, ~10.3M tokens, 12 min); token counter showed consumption but gave no warning; profile selector is a small low-contrast word; requests loop detection (same tool+args N times), step/token budget, blocking precondition check. — [zed-industries/zed #65199](https://github.com/zed-industries/zed/issues/65199)
- Request (closed 2026-10-04): show prompt-cache hit rate / cached tokens per turn and cumulative; Zed hard-codes DeepSeek cache fields to 0 and shows only input/output counts. — [zed-industries/zed #65144](https://github.com/zed-industries/zed/issues/65144)
- Other open issues: auto-compaction only triggers once per conversation ([#65061](https://github.com/zed-industries/zed/issues/65061)); long chats recreate huge prompt caches and hit `context_length_exceeded` ([#58063](https://github.com/zed-industries/zed/issues/58063)); "All agent actions extremely slow" with 45 comments ([#53102](https://github.com/zed-industries/zed/issues/53102)) (titles only, not read).
- No tok/s display found in Zed docs or issues surfaced.

### Inferences
- Zed's "steer vs queue" split and the persistent blocked/error sidebar decorations are the closest match to what a multi-thread Electron IDE needs for "which agent needs me".
- Showing last-request tokens (not cumulative) is the right meaning of a "context fullness" indicator; cache hit rate is a requested but missing complement.
- The #65199 report is a concrete spec for a loop/budget guard: identical tool+args repeats, step/token budget with a notice.

### Gaps
- Exact visual design of the token indicator (thresholds/colors) not found.
- Whether Zed has built-in loop detection: none found; #65199 implies none as of 2026-10.
- Retry UI text and behavior only from changelog snippets; not read from docs.
- No Reddit/HN threads retrieved for Zed.

---

## 4. Continue: agent mode UI and tool call display

### Takeaway
Continue's documented agent UX is thin: a per-tool permission handshake (ask first / automatic / excluded), mode-dependent tool sets, and a Continue/Cancel confirmation; I found no primary-source detail on progress displays, tok/s, loop detection, or interrupt/steer, and no verified UX complaints specific to Continue.

### Cited Findings
- Agent flow: tools are sent with the request, the model may emit tool calls, the user grants permission if required, Continue executes, results go back to the model; permission step is skipped if the tool policy is "Automatic". — [Continue docs: Agent how it works](https://docs.continue.dev/ide-extensions/agent/how-it-works)
- Modes: Chat has no tools, Plan mode has read-only tools, Agent mode has all tools including file writes and terminal. — [Continue docs: Agent how it works](https://docs.continue.dev/ide-extensions/agent/how-it-works)
- By default Agent asks permission before using a tool; user clicks "Continue" to allow or "Cancel" to reject. — [Continue agent quick-start (mirror in search snippet)](https://gitea.varghacsongor.hu/GithubMirror/continue/src/commit/4bb47f86aa35313ff7d94cf48d95db341db8ce48/docs/features/agent/quick-start.mdx)
- Continue surfaces: VS Code and JetBrains extensions, CLI `cn`, Agent/Chat/Edit/Autocomplete; docs reference "Mission Control/Tasks/Agents" (summarizer language, unclear). The repo describes itself as "open-source coding agent". — [Continue docs home](https://docs.continue.dev/), [GitHub API for continuedev/continue](https://github.com/continuedev/continue)
- Open issue (2026-01-02): agent-mode file edit tool overwrote a file with model "thoughts" instead of the change; 10 comments. — [continuedev/continue #9379](https://github.com/continuedev/continue/issues/9379)
- Caution: a search result about "Allow/Stop button layout shift causes accidental agent termination" appeared under a Continue query but is a Cursor forum post, not Continue. — [Cursor forum](https://forum.cursor.com/t/subagent-allow-stop-button-layout-shift-causes-accidental-agent-termination/161707). It is still a valid UX lesson: do not move Stop/Allow buttons when the approval state changes.

### Inferences
- Continue is the least informative competitor for progress UX; treat it as a baseline of "approve each tool call, no rich status".

### Gaps
- No docs on tool-call card layout, streaming of terminal output, stop/interrupt behavior, context meter, or retry/loop behavior.
- Searches for Continue-specific complaints (stuck tool call, stop/cancel) returned nothing usable.

---

## 5. Cross-tool: tok/s, stall warnings, loop detection, interrupt/steer/queue (summary)

### Takeaway
No tool shows a live tokens-per-second figure. Stall warnings are the weakest area everywhere. Loop detection exists only in Roo (shut down; count-based, default 3) and is being reworked in Cline (2026); Zed has none per an open issue. Zed has the only documented steer-vs-queue split; Cline queues messages and consumes them at request boundaries.

### Cited Findings
- tok/s: no UI display found for any of the five. The only tok/s figures were marketing/benchmark comparisons. — [DataCamp comparison (snippet)](https://www.datacamp.com/blog/claude-code-vs-antigravity)
- Stall: Cline CLI "Thinking..." hang on stalled stream is an open fix PR — [cline/cline #12954](https://github.com/cline/cline/pull/12954); Cline 30-second "command still running" OS notification — [Cline docs: Auto approve](https://docs.cline.bot/features/auto-approve).
- Loop: Roo repetition+mistake dialog — [Roo PR #5752](https://github.com/RooCodeInc/Roo-Code/pull/5752); Cline progress-aware loop detector — [PR #12543](https://github.com/cline/cline/pull/12543); Zed lacks one — [#65199](https://github.com/zed-industries/zed/issues/65199).
- Interrupt/steer/queue: Zed Queue + Steer + Send Now + Stop — [Zed docs](https://zed.dev/docs/ai/agent-panel.md); Roo "Queued Messages", Stop/Cancel/Kill Command — [Roo en/chat.json](https://raw.githubusercontent.com/RooCodeInc/Roo-Code/main/webview-ui/src/i18n/locales/en/chat.json); Antigravity comments incorporated without stopping the agent — [Google Developers Blog](https://developers.googleblog.com/en/build-with-google-antigravity-our-new-agentic-development-platform/).

### Inferences
- Gap to exploit in Sagent: a live tok/s and "last token N seconds ago" stall indicator, plus a progress-aware loop guard with a visible budget, would be differentiators; none of the compared tools ship them.

### Gaps
- Absence of tok/s is based on docs/strings/search, not on running each product.
