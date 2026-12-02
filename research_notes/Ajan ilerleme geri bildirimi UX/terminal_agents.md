# Terminal AI coding agents: progress and feedback UX (Claude Code, Codex CLI, Aider, Gemini CLI)

Research date: 2026-10-07. Claude Code docs fetched from code.claude.com reference versions up to v2.1.292, so they are current. Codex and Gemini facts are weaker: official Codex docs pages were unreachable (redirect or ECONNRESET), so several Codex claims rely on third-party write-ups (marked "3rd-party"). Pages were fetched through a summarizing tool, so exact wording of quotes may be paraphrased.

## 1. Live "alive" signals while working (spinner, status text, elapsed time, tokens, thinking, interrupt hint, stall warnings, status line)

### Takeaway
Claude Code has the richest feedback set: a spinner with rotating verbs, a one-line tip, a live "↓ N tokens" counter, elapsed time, an "esc to interrupt" hint, a "Cooked for Ns" post-turn duration, a configurable status line fed with JSON, and an explicit "no data for 20s" stall banner with retry countdown. Codex shows "Working (1m05s • Esc to interrupt)" plus a configurable footer. Aider has only a minimal "Waiting for <model>" scanner. Gemini CLI has a spinner with loading phrases that are now off by default.

### Cited Findings
**Claude Code**
- Spinner shows a verb (built-in, e.g. "Thinking", "Coding", "Planning"; user can add or replace via `spinnerVerbs`), and a one-line tip under the spinner (`spinnerTipsEnabled`, `spinnerTipsOverride`) — [Settings reference](https://code.claude.com/docs/en/settings-reference)
- "Cooked for" duration is shown after each response; hide with `showTurnDuration: false` — [Settings reference](https://code.claude.com/docs/en/settings-reference)
- `prefersReducedMotion` reduces spinner, shimmer and flash animations; a v2.1.290/2.1.292 fix made "Reduce motion" actually stop the running-tool dot and three spinners — [Settings reference](https://code.claude.com/docs/en/settings-reference); [Changelog](https://raw.githubusercontent.com/anthropics/claude-code/main/CHANGELOG.md)
- `terminalProgressBarEnabled` shows a terminal-level progress bar in supporting terminals; inside tmux it needs `allow-passthrough on` — [Settings reference](https://code.claude.com/docs/en/settings-reference); [Terminal config](https://code.claude.com/docs/en/terminal-config)
- Spinner line format has been observed as "Germinating... (esc to interrupt · Xm Xs · ↓ 0 tokens)"; the doc pages did not spell this format out (third-party search summary, medium confidence) — [search result citing issue tracker](https://claudeissues.com/issue/20346-ui-germinating-spinner-doesnt-clear-after-background-task-completion)
- A third-party clone of Claude Code's spinner (pi-claude-shimmer) says it replicates: 3s delay before the glowing "thinking" label, which becomes "thought for Ns"; elapsed time shown after 30s; live ↓ token count with smooth animation; verb text fading to red after 3s with no new tokens (stall cue); past-tense completion verb ("Brewed for Ns"); spinner glyph cycle `· ✢ ✳ ✶ ✻ ✽ ✻ ✶ ✳ ✢`. This is a clone's description, not Anthropic's doc, so treat the exact thresholds as uncertain — [pi-claude-shimmer README](https://cdn.jsdelivr.net/npm/pi-claude-shimmer@1.0.5/README.md)
- Theme tokens: the `claude` token colors the spinner; spinners use "shimmer" variant tokens for the animated gradient — [Terminal config](https://code.claude.com/docs/en/terminal-config)
- A bug title reports the live "↓ tokens" counter was absent during the thinking phase in a 2.1.177→2.1.178 regression, which shows the counter is a user-visible expectation (only the title was seen; the page fetch failed) — [issue 72346](https://claudeissues.com/issue/72346-bug-live-tokens-counter-absent-during-thinking-phase-2-1-177-2-1-178-regression)
- Stall/no-output warnings (documented): "Waiting for API response · will retry in … · check your network" appears when no data arrived on the response stream for 20 seconds while a request is pending; the countdown runs until Claude Code aborts the stalled connection; it clears when data resumes. During advisor consultation the threshold is 90s (v2.1.214+) — [Errors reference](https://code.claude.com/docs/en/errors)
- Retry UI: spinner shows "Retrying in Ns · attempt x/y" with the specific reason (network, TLS, rate limit) and, for 529, a pointer to status page; default `CLAUDE_CODE_MAX_RETRIES` 10 (cap 15); `API_TIMEOUT_MS` default 600000; `CLAUDE_STREAM_FIRST_BYTE_TIMEOUT_MS` (v2.1.242+) — [Errors reference](https://code.claude.com/docs/en/errors)
- Streaming idle watchdog: "The response stopped arriving" aborts a stream that stays open but delivers no data and keeps the completed part; also "No response from API (waited 3m, then 10m on the retry)" — [Errors reference](https://code.claude.com/docs/en/errors)
- Footer hints: with a custom status line configured, Claude Code stops showing most footer keyboard hints including "esc to interrupt" and "? for shortcuts" — [Status line docs](https://code.claude.com/docs/en/statusline)
- Status line: a shell command that receives JSON on stdin and prints text; renders in its own row above the footer badges; updates are debounced at 300ms, in-flight script cancelled on new update; optional `refreshInterval` (min 1s) for time-based segments; runs locally, no tokens consumed; hides during help menu and permission prompts — [Status line docs](https://code.claude.com/docs/en/statusline)
- Status line JSON fields include `cost.total_cost_usd` (client-side estimate at list price), `cost.total_duration_ms`, `context_window.total_input_tokens`/`total_output_tokens`, `context_window_size` (200000 or 1000000), `used_percentage`, `remaining_percentage`, `current_usage` (null before first API call), `exceeds_200k_tokens`, `rate_limits.five_hour` / `seven_day` `used_percentage` (Pro/Max only), `prompt_cache` object (warm, hit_ratio, expires_at, misses) — [Status line docs](https://code.claude.com/docs/en/statusline)
- `used_percentage` is computed from input tokens only (input + cache creation + cache read), not output tokens — [Status line docs](https://code.claude.com/docs/en/statusline)
- `/statusline` generates the script from a natural-language description — [Status line docs](https://code.claude.com/docs/en/statusline)
- `/focus` (fullscreen mode) shows only last prompt, a one-line summary of tool calls with edit diffstats, and the final response — [Fullscreen docs](https://code.claude.com/docs/en/fullscreen)
- Session recap: one-line recap generated after 3+ minutes idle with terminal unfocused, shown when you return; capped at 400 chars; `/recap` on demand — [Interactive mode](https://code.claude.com/docs/en/interactive-mode)
- Request to add an option to disable the thinking shimmer and show token usage exists (title only; fetch failed) — [issue 6038](https://claudeissues.com/issue/6038-add-option-to-disable-thinking-animation-shimmer-effect-show-token-usage); a request to hide the animated status words exists — [issue 52680](https://claudeissues.com/issue/52680-feature-feature-request-setting-to-hide-animated-thinking-status-words-enchantin)

**Codex CLI**
- Status indicator while a task runs: spinner plus text like "Working (1m05s • Esc to interrupt)"; elapsed formatted as Xs, MmSSs, HhMMmSSs (3rd-party search summary of an upstream commit "Show timing and token counts in status indicator (#1909)", medium confidence) — [commit mirror](https://forge.lthn.ai/core/core-agent-ide/commit/4971d54ca7b193dfb66b634c8f9dc9185a1dbb53) (fetch failed; title seen in search results only); [search result](https://hackmd.io/RMvgqp7ES5avL6pUG7imwQ.md)
- Footer: `/statusline` opens a "Configure Status Line" picker; items include model-with-reasoning, current-dir, context-usage, used-tokens, five-hour-limit, weekly-limit — [jdhodges blog](https://www.jdhodges.com/blog/codex-usage-cli-status-line/) (3rd-party); [3rd-party reference, v0.135.0 May 2026](https://codex.danielvaughan.com/2026/04/08/codex-cli-tui-shortcuts-slash-commands/)
- A request for a templated status line with cost, tokens and context % (Jan 2026) was closed as duplicate — [openai/codex #9756](https://github.com/openai/codex/issues/9756)
- TUI architecture: Ratatui, centralized state model, delta streaming from codex-core; bottom pane shows model, sandbox mode, approval policy (3rd-party wiki) — [mintlify.wiki Codex TUI](https://mintlify.wiki/openai/codex/architecture/tui)

**Aider**
- Spinner: "Waiting for <model name>" ASCII/Unicode (░█) scanner, appears only after 0.5s, refreshes about every 0.1s, does not show elapsed time — [aider/waiting.py](https://raw.githubusercontent.com/Aider-AI/aider/main/aider/waiting.py); [aider/coders/base_coder.py](https://raw.githubusercontent.com/Aider-AI/aider/main/aider/coders/base_coder.py)
- Responses stream by default (`--stream`), output is colorized (`--pretty`) — [Aider options](https://aider.chat/docs/config/options.html)

**Gemini CLI**
- Settings: `ui.showSpinner` (default true), `ui.loadingPhrases` (tips, witty, all, or off; default "off" in the current docs), `ui.hideFooter`, `ui.footer.hideModelInfo` (model name + context usage), `ui.footer.hideCWD`, `ui.footer.hideSandboxStatus`, `ui.hideContextSummary`, `ui.accessibility.screenReader` — [Gemini CLI settings](https://geminicli.com/docs/cli/settings/)
- Custom loading phrases via `ui.customWittyPhrases`; `ui.accessibility.disableLoadingPhrases` was the earlier disabling knob (blog, Dec 2025, so older) — [zonca.dev](https://www.zonca.dev/posts/2025-12-02-disable-gemini-cli-loading-phrases)
- `/stats` shows token usage, cached token savings and session duration — [Gemini CLI commands](https://google-gemini.github.io/gemini-cli/docs/cli/commands.html)

### Inferences
- Claude Code's approach is layered: ambient (spinner, token counter), diagnostic (stall banner at 20s with countdown), and programmatic (status line JSON). A local-first IDE can replicate all three cheaply because the same data (stream events, token deltas, timestamps) is already in the client.
- The "no new tokens for 3s turns red" cue (if accurate) is a very cheap stall signal; the 20s banner is the "actually in trouble" tier.
- Aider's spinner lacking elapsed time and tokens makes it the weakest on "alive" signals, but it compensates with a per-message token/cost line (see section 5).

### Gaps
- Exact Claude Code spinner format string, the number of built-in verbs, and whether the 3s red stall tint is real Claude Code behavior: no official doc found; only third-party clone and search snippets.
- Official Codex docs on the "Working" indicator, exact tokens/sec or TTFT display: not found. No evidence found that any of the four tools shows tokens/sec or time-to-first-token in the UI.
- Gemini CLI spinner format (e.g., "esc to cancel, Ns") not confirmed from a primary source.

## 2. How tool calls are shown (live bash output, diff previews, todo/plan lists, collapsed vs verbose)

### Takeaway
Claude Code collapses by default and offers Ctrl+O transcript, clickable expansion in fullscreen mode, a diff panel and a Ctrl+T task checklist; this collapse drew a large backlash in Feb 2026. Codex streams command output and diffs inline with a Ctrl+T transcript overlay; Aider streams edits and relies on git for review; Gemini has Ctrl+T todo and Ctrl+B background shell.

### Cited Findings
**Claude Code**
- Ctrl+O toggles a transcript viewer with detailed tool usage, timestamps and model per assistant message, and expands lines collapsed by default (e.g., MCP calls shown as "Called slack 3 times") — [Interactive mode](https://code.claude.com/docs/en/interactive-mode)
- Fullscreen mode: click a collapsed tool result to expand; clicking also expands the live progress row of a running `!` shell command (v2.1.257+); Ctrl+O then `/` searches, `[` dumps full conversation to native scrollback, `v` opens in $EDITOR — [Fullscreen docs](https://code.claude.com/docs/en/fullscreen)
- `/diff` opens a panel beside the conversation in fullscreen mode so changes accumulate visibly while Claude works; per-turn views labeled T1, T2; `ask` button attaches a file's diff to next prompt — [Interactive mode](https://code.claude.com/docs/en/interactive-mode); [Fullscreen docs](https://code.claude.com/docs/en/fullscreen)
- Rejected edits show a dimmed diff (theme tokens `diffAddedDimmed`, `diffRemovedDimmed`); word-level highlights `diffAddedWord`/`diffRemovedWord` — [Terminal config](https://code.claude.com/docs/en/terminal-config)
- Task checklist: Claude's to-do list shown in the status area, Ctrl+T toggles, up to 5 tasks displayed, persists across compaction; separate from `/tasks` (background shells and subagents) — [Interactive mode](https://code.claude.com/docs/en/interactive-mode)
- Shell mode `!` shows real-time progress and output — [Interactive mode](https://code.claude.com/docs/en/interactive-mode)
- Subagent panel under the prompt: one row for main session plus one per running fork/background subagent; Enter opens a subagent transcript and allows follow-up messages; `x` stops; on completion row removed and `/tasks to see subagents` hint shown 30s; failed rows kept 30s — [Subagents docs](https://code.claude.com/docs/en/sub-agents)
- Permission prompts: v2.1.286 added a count like "2 of 5" when requests stack and shows oldest first — [Changelog](https://raw.githubusercontent.com/anthropics/claude-code/main/CHANGELOG.md)
- Feb 2026 v2.1.20 collapsed file-activity lines into "Read 3 files (ctrl+o to expand)"; developers objected (security, catching wrong context early, wasted tokens); Boris Cherny defended it as focusing on diffs and bash/MCP output; Anthropic then repurposed verbose mode to show file paths for reads/searches; critics still found verbose too noisy — [The Register, 2026-02-16](https://www.theregister.com/2026/02/16/anthropic_claude_ai_edits/); [DevClass](https://www.devclass.com/development/2026/02/16/claude-code-gets-more-opaque-devs-want-more-transparency/4091233); [HN comment thread](https://hn.svelte.dev/item/46981968)

**Codex CLI**
- Commands and agent messages stream in real time, with command output as generated and diffs as files change; inline approval prompt shows command, cwd and options (accept once, accept for session, accept and add to policy, decline) (3rd-party wiki) — [mintlify.wiki interactive mode](https://mintlify.wiki/openai/codex/concepts/interactive-mode)
- Ctrl+T opens a transcript overlay; a fix soft-wrapped very long exec output lines there (previously truncated at the viewport edge) (3rd-party mirror of upstream commits) — [search result summary](https://forge.lthn.ai/core/core-agent-ide/src/commit/70b97790bec00bce43eae326200742e76d719339)
- `/diff` shows git changes; `/ps` shows experimental background terminals with recent output; `/plan` switches to plan mode (3rd-party, v0.135.0 era) — [Codex TUI reference](https://codex.danielvaughan.com/2026/04/08/codex-cli-tui-shortcuts-slash-commands/)
- Diffs are syntax-highlighted via syntect/similar (3rd-party wiki) — [mintlify.wiki Codex TUI](https://mintlify.wiki/openai/codex/architecture/tui)

**Aider**
- `/diff` shows all file changes since the last message; `/run` (alias `!`) runs a shell command and optionally adds output to chat; `/test` adds output only on non-zero exit — [Aider commands](https://aider.chat/docs/usage/commands.html); [Aider git docs](https://aider.chat/docs/git.html)
- `--show-diffs` shows diffs when committing (default False) — [Aider options](https://aider.chat/docs/config/options.html)

**Gemini CLI**
- Ctrl+T toggles the full TODO list; Ctrl+B toggles background shell visibility; Tab moves focus into the active shell and Shift+Tab back; F12 toggles debug console; Shift+Tab cycles approval modes (default, auto-edit, plan) — [Gemini keyboard shortcuts](https://geminicli.com/docs/reference/keyboard-shortcuts)

### Inferences
- The central tension is information density: the Claude Code backlash shows users want file names and paths visible inline (audit, early interrupt), not just a count. A good default is one line per tool call with target path and outcome, expandable for detail.
- Live tail of running commands plus a separate "background tasks" view is shared by Claude Code (`/tasks`, Ctrl+B), Codex (`/ps`) and Gemini (Ctrl+B).

### Gaps
- No primary source found for how many lines of live bash output Claude Code tails by default, or Codex's truncation limits.
- Codex official docs for plan updates (the update_plan tool rendering) not retrieved.

## 3. Loop and stuck detection, recovery, checkpoints, interrupt and steering

### Takeaway
Claude Code has strong rewind (checkpoints per prompt, Esc Esc) and a queue-while-working model, but no built-in repeated-identical-call detection (open feature requests; only `--max-turns`). Codex offers Enter-to-steer and Tab-to-queue, plus approvals. Aider uses git auto-commits plus `/undo` as its checkpoint. Gemini offers opt-in shadow-git checkpointing.

### Cited Findings
**Claude Code**
- Interrupt: Esc interrupts the turn without submitting your draft; queued messages are sent right away. Ctrl+C interrupts, and if nothing is running clears input then exits on second press — [Interactive mode](https://code.claude.com/docs/en/interactive-mode)
- Request to add a confirmation before Esc interrupts active processing was closed as not planned — [issue 6643](https://github.com/anthropics/claude-code/issues/6643)
- Queue while working: Enter queues a message; queued messages shown in gray until Claude starts on them; if tool calls are running, a queued message is delivered as soon as they finish, within the same turn; commands/shell commands wait for turn end; Ctrl+Enter sends immediately (v2.1.275+); Up arrow takes queued messages back to the input box — [Interactive mode](https://code.claude.com/docs/en/interactive-mode)
- Checkpoints: every prompt that starts a turn creates a checkpoint; snapshots kept for the 100 most recent; `/rewind` or Esc Esc (empty input) opens the menu with Restore code and conversation / conversation only / code only / Summarize from here / Summarize up to here — [Checkpointing](https://code.claude.com/docs/en/checkpointing)
- Rewind limits: bash-made file changes (rm, mv, cp) not tracked; most subagent edits not restored; external edits and mid-turn queued messages not checkpointed; symlinks and hard links skipped; not a replacement for git — [Checkpointing](https://code.claude.com/docs/en/checkpointing)
- v2.1.290 fixed `/rewind` not listing a prompt sent while Claude was still working — [Changelog](https://raw.githubusercontent.com/anthropics/claude-code/main/CHANGELOG.md)
- `--max-turns` exists as a brute-force bound; a feature request asks for a loop detection service that flags N consecutive identical tool calls (e.g., 5); reports show the same Bash call repeated 30-50+ times and "does not bound repeated identical tool calls" — [issue 4277](https://claudeissues.com/issue/4277-feature-request-implement-agentic-loop-detection-service-to-prevent-repetitive-a); [issue 59318](https://claudeissues.com/issue/59318-agent-repeatedly-calls-the-same-tool-in-an-infinite-loop-during-exploratory-rese); [issue 67812](https://claudeissues.com/issue/67812-bug-claude-code-does-not-bound-repeated-identical-tool-calls). I did not find official docs of built-in loop detection (absence not proven)
- Usage-limit hit: Claude Code waits in session and auto-continues after reset, showing "Continuing automatically at 3:45pm · esc to cancel"; re-arms at most twice then stops — [Interactive mode](https://code.claude.com/docs/en/interactive-mode)
- `/btw` side question can be asked while Claude is working without interrupting the turn; it has no tool access — [Interactive mode](https://code.claude.com/docs/en/interactive-mode)

**Codex CLI**
- Steer mode: Enter during a turn injects instructions into the current turn; Tab queues a follow-up for after the turn; introduced across v0.81-0.87 (Jan 14-17, 2026) and default from v0.98.0; mid-flight API calls cannot be interrupted so steering waits; unavailable in headless exec (3rd-party) — [Mid-turn steering article](https://codex.danielvaughan.com/2026/03/29/codex-cli-mid-turn-steering/)
- Ctrl+C cancels current operation, twice quits; Esc Esc with empty composer edits previous message (3rd-party) — [Codex TUI reference](https://codex.danielvaughan.com/2026/04/08/codex-cli-tui-shortcuts-slash-commands/)
- Approval policy and sandbox are visible in the status area; approval prompt options include "accept and add to policy" (3rd-party wiki) — [mintlify.wiki](https://mintlify.wiki/openai/codex/concepts/interactive-mode)

**Aider**
- Every aider edit is auto-committed with a descriptive message; pre-existing dirty changes are committed first; `/undo` reverts the last aider commit; commits tagged "(aider)" — [Aider git docs](https://aider.chat/docs/git.html)
- Ctrl+C pressed twice within 2 seconds exits; first press prints "^C again to exit" — [aider base_coder.py](https://raw.githubusercontent.com/Aider-AI/aider/main/aider/coders/base_coder.py)
- API errors: "Retrying in N seconds..." with exponential backoff (doubling) up to a timeout — [aider base_coder.py](https://raw.githubusercontent.com/Aider-AI/aider/main/aider/coders/base_coder.py)

**Gemini CLI**
- Checkpointing (disabled by default): when a file-modifying tool is approved, saves a shadow git snapshot at `~/.gemini/history/<project_hash>`, conversation, and the pending tool call; `/restore` restores files and re-proposes the tool prompt — [Gemini checkpointing](https://github.com/google-gemini/gemini-cli/blob/main/docs/cli/checkpointing.md)
- Tool-call looping is a widely reported Gemini model problem (hours-long loops reported on the API); a juejin source describes Gemini CLI source internals, but I did not verify a loop detection service from a primary source — [Google AI forum](https://discuss.ai.google.dev/t/gemini-2-5-pro-tool-call-looping-bug-reason-for-v-high-bills/102226)

### Inferences
- Three distinct recovery tiers exist: stop (interrupt), steer (inject or queue), and undo (rewind/git). Claude Code and Codex both split "inject now" vs "queue for later" differently: Claude Code auto-injects at the next tool boundary, Codex gives two keys.
- Claude Code's checkpoint blind spot (bash changes) is a known gap; a local IDE with its own file layer or git snapshots could cover bash-made changes.
- No tool surveyed has a documented, shipped repeated-call detector in its CLI UX (Claude Code: feature requests open; others unverified), so this is a differentiator opportunity.

### Gaps
- Whether Gemini CLI ships a LoopDetectionService: not confirmed from a primary source.
- Codex docs for per-command approval UI and `--max-turns`-like limits not retrieved.

## 4. Long jobs: background tasks, subagents, notifications, multiple sessions

### Takeaway
Claude Code now has a full multi-session "agent view" (`claude agents`) with working / needs input / done states, terminal notifications, and Ctrl+B backgrounding. Codex provides OSC 9 or bell notifications with two events plus an external notify hook. Aider has a simple "ready" bell/command. Gemini has Ctrl+B background shell.

### Cited Findings
**Claude Code**
- Ctrl+B backgrounds a running Bash tool or agent; commands that hit their timeout are auto-moved to background instead of killed (except `sleep`); output written to a file, tasks get IDs, killed at exit; terminated if output exceeds 5GB — [Interactive mode](https://code.claude.com/docs/en/interactive-mode)
- `/tasks` lists running shells and subagents; subagent rows panel under prompt — [Subagents docs](https://code.claude.com/docs/en/sub-agents)
- Agent view (`claude agents`, v2.1.257+, research preview): sessions grouped by state with icons (Working animated, Needs input yellow, Idle, Completed green, Failed red, Stopped grey); rows show a Haiku-generated status summary and age; Space peeks and allows reply; terminal notifications on needs-input, finished, failed; terminal tab title shows "N awaiting input"; footer shows "← 2 agents"; background sessions use git worktrees — [Agent view](https://code.claude.com/docs/en/agent-view)
- Rate-limit caveat: 10 parallel sessions use about 10x the quota — [Agent view](https://code.claude.com/docs/en/agent-view)
- v2.1.286/2.1.287 fixed background jobs/agents showing "done" while waiting for approval — [Changelog](https://raw.githubusercontent.com/anthropics/claude-code/main/CHANGELOG.md)
- Notifications: fires when Claude finishes or pauses for a permission prompt and you appear away; desktop notification by default only in Ghostty, Kitty and iTerm2; `preferredNotifChannel` for bell vs notification; Notification hook for custom sound or command; tmux needs `allow-passthrough on`; works over SSH — [Terminal config](https://code.claude.com/docs/en/terminal-config)
- Source conflict: settings reference lists `preferredNotifChannel` values `"bell"` and `"notification"`, while terminal-config page example uses `"terminal_bell"` — [Settings reference](https://code.claude.com/docs/en/settings-reference) vs [Terminal config](https://code.claude.com/docs/en/terminal-config); unresolved
- Hook events for alerting: Notification, Stop, SubagentStop, TeammateIdle, TaskCompleted; exact notification type names (e.g., permission_prompt, idle_prompt) come from a summarized fetch and some may be inaccurate — [Hooks reference](https://code.claude.com/docs/en/hooks) (medium confidence)
- A custom status line can be refreshed during idle periods with `refreshInterval` because event-driven updates go quiet while waiting on background subagents — [Status line docs](https://code.claude.com/docs/en/statusline)
- Known bug class: spinner not clearing after background task completion ("Germinating..." issue) — [issue 20346](https://claudeissues.com/issue/20346-ui-germinating-spinner-doesnt-clear-after-background-task-completion)

**Codex CLI**
- `[tui] notifications` (bool or list) with events `agent-turn-complete` and `approval-requested`; `notification_method` = auto / osc9 / bel; by default suppressed when the terminal is focused; `focused_notifications` opt-in; separate root `notify` external command gets a JSON payload but currently only for `agent-turn-complete`; external hooks cannot yet react to approvals (issues #11808, #14813) (3rd-party) — [Codex notification pipeline](https://codex.danielvaughan.com/2026/04/13/codex-cli-notification-pipeline-osc9-hooks-alerts/)
- `/ps` shows experimental background terminals — [Codex TUI reference](https://codex.danielvaughan.com/2026/04/08/codex-cli-tui-shortcuts-slash-commands/)

**Aider**
- `--notifications` rings the terminal bell when the LLM response is ready (default off); `--notifications-command` runs a custom command (examples: say, apprise to Slack/Discord/Pushbullet); OS-specific defaults (terminal-notifier/AppleScript, notify-send/zenity, PowerShell) — [Aider options](https://aider.chat/docs/config/options.html); [Aider notifications](https://aider.chat/docs/usage/notifications.html)

**Gemini CLI**
- Ctrl+B toggles background shell; Tab/Shift+Tab to focus the interactive shell — [Gemini keyboard shortcuts](https://geminicli.com/docs/reference/keyboard-shortcuts)

### Inferences
- "Needs input" vs "working" vs "done" as first-class session states (Claude Code agent view) is the pattern to copy for a multi-session IDE; notifications should key on exactly those transitions.
- Notifications everywhere are gated on terminal focus or "appear away"; an Electron IDE can use window focus plus native OS notifications directly.

### Gaps
- Whether Codex has multi-session or cloud-task views in the CLI itself: not researched.
- Aider and Gemini notification-on-completion details beyond the above: not found for Gemini.

## 5. Context and cost transparency (context left, auto-compact, /cost, /context, limits)

### Takeaway
Claude Code exposes context and cost through `/usage`, `/context`, the status line JSON and a rewind-based "summarize from here"; Aider prints a token and cost line after every message; Codex and Gemini show context % in a configurable footer plus `/status` and `/stats`.

### Cited Findings
**Claude Code**
- `/usage` Session block shows Total cost, API duration, wall duration, code changes (lines added/removed), per-model token usage, and a "Prompt cache (main)" line (requests, % from cache, misses, warm/cold) since v2.1.251; figures are local list-price estimates; reset on `/clear` — [Costs docs](https://code.claude.com/docs/en/costs)
- On subscription plans `/usage` also shows plan usage bars, attribution to skills/subagents/plugins/MCP servers, behavior flags (10%+ threshold, e.g., long context or cache misses) and loop cost rows; when the usage endpoint fails it shows last-known usage within 60 minutes — [Costs docs](https://code.claude.com/docs/en/costs)
- `/context` gives a live breakdown by category with optimization suggestions — [Context window docs](https://code.claude.com/docs/en/context-window)
- Auto-compact: `autoCompactWindow` (100000-1000000 or "auto"); failure messages "Context limit reached · /compact or /clear to continue" — [Settings reference](https://code.claude.com/docs/en/settings-reference); [Errors reference](https://code.claude.com/docs/en/errors). I did not find the text of any pre-compaction "context left" warning in the docs fetched (Gap)
- Rewind menu offers "Summarize from here" and "Summarize up to here" to free context — [Checkpointing](https://code.claude.com/docs/en/checkpointing)
- Limit hit messages: "You've hit your session limit / weekly limit" show reset time; auto-continue available — [Costs docs](https://code.claude.com/docs/en/costs); [Interactive mode](https://code.claude.com/docs/en/interactive-mode)
- A request for input/output token breakdown in the session cost display exists — [issue 11563](https://claudeissues.com/issue/11563-feature-request-show-input-output-token-breakdown-in-session-cost-display)

**Codex CLI**
- `/status` shows active model, approval policy, writable roots and current token usage; `/compact` summarizes to free tokens (3rd-party) — [Codex TUI reference](https://codex.danielvaughan.com/2026/04/08/codex-cli-tui-shortcuts-slash-commands/)
- Status line items: context-usage, used-tokens, five-hour-limit, weekly-limit (percent remaining, refreshed live) (3rd-party blog) — [jdhodges](https://www.jdhodges.com/blog/codex-usage-cli-status-line/)

**Aider**
- After each response prints "Tokens: X sent, Y received. Cost: $A message, $B session." (format strings from source; cache details added when present) — [aider base_coder.py](https://raw.githubusercontent.com/Aider-AI/aider/main/aider/coders/base_coder.py)
- `/tokens` reports tokens used by current chat context; on overflow prints "Model X has hit a token limit!" with breakdown and tips to `/drop` files — [Aider commands](https://aider.chat/docs/usage/commands.html); [aider base_coder.py](https://raw.githubusercontent.com/Aider-AI/aider/main/aider/coders/base_coder.py)

**Gemini CLI**
- `/stats` shows token usage, cached savings and session duration; `/compress` replaces context with a summary; footer shows model and context usage (hideable; `ui.footer.hideContextPercentage` reported in search snippet) — [Gemini commands](https://google-gemini.github.io/gemini-cli/docs/cli/commands.html); [Gemini settings](https://geminicli.com/docs/cli/settings/)

### Inferences
- Aider's per-message cost line is the simplest always-visible cost signal; Claude Code relies on a pull model (`/usage`, status line) plus the live token counter.
- For a local-first IDE where users may use local models, cost may be $0, so tokens-in/out and context-fill percentage matter more than dollars.

### Gaps
- Exact Claude Code "context left until auto-compact" warning text/percent thresholds: not found in the fetched docs.
- Codex official context-left indicator text ("X% context left"): not confirmed from a primary source.

## 6. Known UX complaints (frozen, stuck thinking, loops, verbosity, flicker)

### Takeaway
The dominant complaints are "looks frozen with an animated spinner but zero tokens", silent infinite tool loops, collapsed or noisy output (Claude Code Feb 2026), and flicker or scroll-jumping, which pushed Anthropic to a flicker-free fullscreen renderer (default for new users since May 6, 2026).

### Cited Findings
- Claude Code freezes mid-response, sometimes up to about 15 minutes with zero token increase; reports span v2.0.60 to v2.1.81; spinner words like "Photosynthesizing..." keep animating with no output; workaround is Ctrl+C and /clear — [issue 51659](https://claudeissues.com/issue/51659-bug-claude-code-freezes-mid-response-up-to-15-min-with-zero-token-raise-persists); [issue 29287](https://claudeissues.com/issue/29287-bug-claude-code-frequently-gets-stuck-photosynthesizing-state-and-stops-making-p); [issue 13224 "no recovery mechanism"](https://claudeissues.com/issue/13224-bug-claude-code-hangs-or-freezes-during-execution-with-no-recovery-mechanism); [issue 37054](https://claudeissues.com/issue/37054-bug-claude-code-cli-freezes-with-no-token-streaming-during-processing) (details from search snippets; page fetches failed)
- One reporter attributes a hang to a pending statsig.anthropic.com request (anecdotal, unverified) — [search result](https://github.com/anthropics/claude-code/issues/13240)
- Anthropic's later 20s "Waiting for API response" banner and idle-stream watchdog address part of this class — [Errors reference](https://code.claude.com/docs/en/errors)
- Collapsed output backlash (v2.1.20, Feb 2026): see section 2 — [The Register](https://www.theregister.com/2026/02/16/anthropic_claude_ai_edits/)
- Flicker / scroll jump: repeated issues across iTerm2, Windows Terminal, IntelliJ, WSL; root cause reported as full-screen redraws resetting scroll position — [issue 9083](https://claudeissues.com/issue/9083-bug-terminal-scrolling-wildly-while-claude-code-is-executing); [issue 34864](https://claudeissues.com/issue/34864-terminal-screen-jumps-scrolls-back-on-tool-output); [issue 10999](https://claudeissues.com/issue/10999-bug-screen-flickers-during-task-tool-work)
- Anthropic's response: fullscreen rendering mode (alternate screen buffer, only visible messages rendered, flat memory, input box fixed at bottom, mouse support); `CLAUDE_CODE_NO_FLICKER=1`; default for users first using Claude Code on/after May 6, 2026 when flags are fetched; tmux up to 3.6 lacks synchronized output so flicker remains there; Windows Terminal/ConPTY needs `CLAUDE_CODE_ALT_SCREEN_FULL_REPAINT=1`; the trade-off is losing native scrollback/Cmd+F — [Fullscreen docs](https://code.claude.com/docs/en/fullscreen); [Terminal config](https://code.claude.com/docs/en/terminal-config)
- Accidental Esc interrupts lose work, with no confirmation; request closed "not planned" — [issue 6643](https://github.com/anthropics/claude-code/issues/6643)
- Codex: reports of "Working"/"Thinking" for 30+ minutes with no output, Stop button not stopping the turn (mostly Codex Desktop/app, forum and issue tracker), plus UI freezing for minutes — [OpenAI community](https://community.openai.com/t/codex-stuck-on-working-indefinitely-no-token-usage-no-progress-no-reconnect/1377263); [openai/codex #24260 mirror](https://upd.dev/openai/codex/issues/24260); [#24287 mirror](https://upd.dev/openai/codex/issues/24287)
- Codex "stuck thinking and eating tokens after completing task" report — [OpenAI community](https://community.openai.com/t/bug-report-codex-gets-stuck-thinking-eating-tokens-after-completing-task/1373899)
- Codex: approval fatigue is a common complaint ("how to turn off the annoying prompts for approval") — [OpenAI community](https://community.openai.com/t/how-to-turn-off-the-annoying-prompts-for-approval-in-codex-cli-vs-code/1358815)
- Gemini loops: hours-long tool-call loops and a self-deprecating repeat loop reported — [lilting.ch](https://lilting.ch/en/articles/gemini-self-loathing-loop-bug); [Google AI forum](https://discuss.ai.google.dev/t/gemini-2-5-pro-tool-call-looping-bug-reason-for-v-high-bills/102226)

### Inferences
- Frozen-looking UIs share a pattern: an animation that runs on a client timer regardless of whether data is arriving. The remedy is tying the visual state to actual stream activity (tokens last received, last event time) and escalating (tint, then banner with countdown, then abort/retry), which Claude Code did only after a long period of complaints.
- Output verbosity is a no-win default; offering a mode switch (compact / normal / verbose) with file paths always visible is the likely sweet spot.
- In a GUI/Electron IDE, flicker and scroll-jump issues largely vanish, but "stuck" and "loop" signals still need first-class design.

### Gaps
- Reddit r/ClaudeAI and r/ChatGPTCoding threads were not retrieved (search tool returned mostly GitHub issues, HN and press); sentiment numbers (upvotes) not gathered.
- Several issue pages could not be fetched (ECONNRESET), so details come from search snippets; treat counts, versions and durations as indicative.
- Aider-specific community complaints about progress feedback: not researched.
