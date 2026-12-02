# IDE-based AI coding agents: progress/feedback UX (Cursor, Windsurf Cascade, VS Code Copilot agent, Kiro)

Method note: facts come from official docs fetched 2026-10-07 plus forum threads. WebFetch returns model-summarized page text, so exact UI strings were not seen first-hand unless quoted from a forum post. Dates are given where known; anything pre-2026 is flagged OLD.

## 1. Live signals while working (status text, thinking, elapsed time, tokens, tok/s, stall/timeout, retry UX)

### Takeaway
Cursor shows status strings ("Planning next moves", "Generating...", "Taking longer than expected"). VS Code exposes elapsed time (verbose mode), customizable thinking phrases and an opt-in persistent progress indicator. I found no documented token counter or tok/s display in any of the four tools. Stall handling is mostly "show a warning, user restarts"; no tool documents automatic retry UX in detail.

### Cited Findings
- Cursor's status strings are "Planning next moves", "Generating...", "Fetching..."; users report the agent getting stuck on them indefinitely, and the team tracks it as a known issue. Reload window / restart extension host temporarily unblocks it. — [Cursor forum: Agent stuck in Planning/Generating](https://forum.cursor.com/t/agent-stuck-in-planning-generating/151355), [Constantly stuck in Planning Next Moves](https://forum.cursor.com/t/constantly-stuck-in-planning-next-moves-or-generating/149407)
- Cursor shows a "Taking longer than expected" message alongside "Planning next moves". The user's console showed repeated "No first token received" warnings (a client-side first-token timeout signal). The Aug 12 2026 thread's staff reply attributed it to a client-side issue on newer macOS (local-network permission), fixed by a restart/OS update. — [Cursor forum thread, Aug 2026](https://forum.cursor.com/t/cursor-agent-chat-consistently-hangs-on-planning-next-moves-taking-longer-than-expected-all-agents-now-fully-unresponsive-console-shows-repeated-no-first-token-received-warnings/168122)
- Cursor staff recommend Network Diagnostics (Settings > Network), disabling HTTP/2, and "Copy Request ID" from the chat context menu for support. This is the main stall-debugging affordance. — [Cursor forum](https://forum.cursor.com/t/constantly-stuck-in-planning-next-moves-or-generating/149407)
- In the Cursor agent, a "Diagnosing why Cursor shows Taking longer than expected" message was observed in the agent's own output. The agent loops on diagnosing its own stall. — [Cursor forum](https://forum.cursor.com/t/cursor-ai-agent-gets-stuck-in-diagnostic-loop-instead-of-completing-tasks/161838)
- VS Code: `chat.verbose` shows request timestamps; hovering shows "elapsed response time". — [VS Code chat agent mode docs](https://code.visualstudio.com/docs/copilot/chat/chat-agent-mode)
- VS Code: experimental `chat.experimental.persistentProgress` shows ongoing indicators, with `chat.experimental.persistentProgressVerbosity` (Compact/Verbose). — [VS Code docs](https://code.visualstudio.com/docs/copilot/chat/chat-agent-mode)
- VS Code 1.110 added `chat.agent.thinking.phrases` (customizable loading text during reasoning), a thinking-content toggle (Alt+T) in the accessible view, and an "Agent Debug Panel" (command "Developer: Open Agent Debug Panel") with a chart of the event hierarchy and live tool-call visibility, local sessions only in preview. — [VS Code 1.110 release notes](https://code.visualstudio.com/updates/v1_110)
- VS Code shows thinking tokens as expandable sections in the response (introduced with GPT-5-Codex, 2025). — [VS Code release notes via search summary](https://code.visualstudio.com/updates/v1_105)
- Windsurf: users report "Cascade error" and "Cascade has encountered an internal error" repeatedly, with credit loss claims. I could not open the feedback page (DNS failure), so this rests on a search snippet. — [Windsurf feedback (search snippet only)](https://feedback.windsurf.com/feature-requests/p/i-have-lost-a-significant-amount-of-credit-due-to-this-repeated-error-cascade-er)
- Windsurf: a third-party guide says Cascade can spend minutes planning/indexing a large repo with no visible action, which looks like a model failure. Its suggested mitigation is a `.codeiumignore`. Low-authority blog. — [shardstitch.com](https://shardstitch.com/guides/windsurf-cascade-stuck-spinning/)
- Windsurf: a third-party guide says a terminal command can appear "running" after it finished when terminal integration fails to detect the end (complex shell themes like Powerlevel10k). Low-authority. — [usagebar.com](https://usagebar.com/blog/windsurf-not-working)
- Kiro (web/cloud agent): the changelog dated May 19 2026 mentions a stop control, showing progress while the workspace spins up, and session stability fixes. — [Kiro changelog](https://kiro.dev/changelog/web/session-stability-stop-control-and-mobile-layout-fixes/) (date from search summary)

### Inferences
- "Status string only" is the baseline in Cursor. The "stuck on Planning" complaint class is partly a feedback problem: the user cannot tell network stall, model queue and client bug apart. A visible phase (connecting / waiting for first token / streaming / running tool) plus elapsed time would address it.
- VS Code's `chat.verbose` plus the Agent Debug Panel is the most developer-facing observability of the four. Sagent could expose a similar event timeline.

### Gaps
- No documentation found of a token counter or tok/s display in any of the four tools.
- Exact wording of automatic connection-retry UX for Cursor, Windsurf, Copilot and Kiro was not found.
- "Thought for Xs" wording was not verified in these tools' docs this session (it is a Claude Code / Cursor-style label). Treat as unconfirmed.

## 2. Tool call display (terminal, diff review, todos/plan mode, checkpoints, keep/undo, per-file summaries)

### Takeaway
All four have checkpoints/revert, a diff review surface and some form of plan/todo list. Cursor and Kiro offer per-hunk accept/reject. The most reported complaints are about review state (Keep/Undo buttons vanishing, review lost on restart).

### Cited Findings
- Cursor: agent edits are proposed, not saved until accepted. Keep/Undo per edit in the diff, a top-level Keep (all) and "Undo All". — [VS Code/Cursor search summary](https://forum.cursor.com/t/per-change-keep-undo-buttons-missing-after-agent-edits-only-undo-all-available/158983) (forum thread; the exact UI wording is from the forum user)
- Cursor review bugs: per-change Keep/Undo missing with only "Undo All" available; Keep/Undo missing and "Discard to checkpoint" not reverting; review lost after restart; no Keep/Undo once changes are committed; "Undo all / Keep all / Review next file" bar sticking. — [missing buttons](https://forum.cursor.com/t/per-change-keep-undo-buttons-missing-after-agent-edits-only-undo-all-available/158983), [review disappears after restart](https://forum.cursor.com/t/review-of-changes-done-in-agent-chat-window-disappears-after-cursor-restart/163021), [Undo all/Keep all bug](https://forum.cursor.com/t/undo-all-keep-all-review-next-file-bug/145246), [no Keep/Undo after commit](https://forum.cursor.com/t/no-option-to-keep-undo-cursor-diffs-once-changes-have-been-committed/150230)
- Cursor: a thread reports that updating Cursor during agent review wiped hundreds of files. This is a severe data-loss edge case. — [Cursor forum](https://forum.cursor.com/t/updating-cursor-during-agent-review-wiped-hundreds-of-files/168872)
- Cursor docs: automatic checkpoints before significant changes; "preview your files at that point, then restore". Terminal: agent runs shell commands and the user can monitor output. — [Cursor agent overview](https://cursor.com/docs/agent/overview)
- Cursor Plan Mode: the agent asks clarifying questions, researches the codebase, writes an editable plan (markdown, saved to the home directory, with "Save to workspace"). Shift+Tab toggles modes. The docs fetched did not describe a dedicated progress bar or todo UI. — [Cursor planning docs](https://cursor.com/docs/agent/planning)
- Cursor `/goal` command: "a long-lived objective to work towards until it's fully complete". — [Cursor agent overview](https://cursor.com/docs/agent/overview)
- Windsurf: auto-generated todo list that updates as work proceeds, backed by a separate planning agent. Named checkpoints; hover a prompt and click the revert arrow (the docs say this cannot be undone). The Problems panel has "Explain and Fix" to send errors to Cascade. — [Windsurf Cascade docs (now docs.devin.ai)](https://docs.devin.ai/desktop/cascade/cascade)
- Windsurf Planning Mode: a persistent local markdown plan file the user can edit; Cascade seeks approval before implementing plan steps and summarizes after each. Pro/Teams/Enterprise only (as of the doc version found; date unclear). — [Windsurf planning mode docs](https://docs.windsurf.com/windsurf/cascade/planning-mode)
- VS Code: click a changed file in the response to open its diff. Checkpoint restore recovers workspace files and chat history after cancelling. A changes panel lives in the Agents window. A todo list exists, with Ctrl+Shift+T to focus it. Terminal tool calls can be made collapsible (`chat.tools.terminal.simpleCollapsible`). Prefix `!` runs a terminal command directly in chat. — [VS Code chat agent mode docs](https://code.visualstudio.com/docs/copilot/chat/chat-agent-mode), [VS Code 1.110](https://code.visualstudio.com/updates/v1_110)
- VS Code has a learning page on "Reviewing and controlling agent changes". — [VS Code learn](https://code.visualstudio.com/learn/foundations/reviewing-and-controlling-agent-changes) (not fetched, title only)
- Kiro Autopilot (default) vs Supervised. In Supervised, "Kiro yields for your approval after each turn that contains file edits"; changes appear as hunks with Accept, Reject, inline chat, and Accept All/Reject All. Both modes have "View all changes" (diff) and "Revert", with checkpoint revert restoring file changes and context. Autopilot can be paused mid-run. — [Kiro autopilot docs](https://kiro.dev/docs/ide/chat/autopilot/)
- Kiro complaint: after a conversation ends users cannot directly view modification details and must accept all or check files one by one (December 2025 article). — [80aj.com summary of dev complaints](https://www.80aj.com/2025/12/17/developers-criticize-kiros-diff-functionality-as-poorly-designed-en/) (secondary source)
- Kiro Specs: requirements.md, design.md, tasks.md. The task UI shows real-time status; independent tasks run concurrently in "waves" ("Waves execute sequentially; tasks within a wave execute concurrently."). Quick Spec skips approval gates. — [Kiro specs docs](https://kiro.dev/docs/specs/)

### Inferences
- Cursor's top review pain is state fragility. Review state not being persisted or tied to git is a differentiator opportunity for a local-first IDE: persist pending hunks on disk and survive restarts/updates.
- Kiro's Supervised mode (stop per turn with edits) is a clean middle ground between per-tool approval and full autonomy.

### Gaps
- No exact UI of inline terminal live output (streaming, truncation, kill button) found for any tool.
- Per-file change summary format (+N/-M counts) not verified in docs; known from product usage but unsourced here.

## 3. Loop / stuck detection, recovery, interrupt, steering, message queue

### Takeaway
Cursor started with a hard 25-tool-call stop + "continue" (2025), later moved away from fixed limits and added loop detection. Windsurf uses 40 calls/prompt with Continue or Auto-Continue. VS Code uses a max-requests setting and now offers queue/steer/stop-and-send. All three major IDEs now support queued follow-ups.

### Cited Findings
- Cursor OLD (Feb 19 2025, v0.46): "Upon reaching the 25 tool call limit, you can press 'continue' to proceed (counts as a new request)." — [Cursor 0.46 changelog](https://cursor.com/changelog/0-46-x)
- Cursor OLD (Mar-Jun 2025): the in-chat message read "we default stop the agent after 25 tool calls. Please ask the agent to continue manually." Staff said the limit is "to avoid the agent getting itself into a loop"; continuing counted as another premium request; MAX mode allowed 200 tool calls; staff floated opt-in higher limits. — [Cursor forum thread](https://forum.cursor.com/t/how-to-continue-when-25-tool-call-limit-is-reached/62836)
- Cursor CURRENT docs say "no limit on the number of tool calls Agent can make during a task". This conflicts with the 2025 history above (superseded). — [Cursor agent overview](https://cursor.com/docs/agent/overview)
- Cursor loop detection exists. The error string is "Unrecoverable agent model looping detected" and it stops the agent. It false-positived on a custom model (qwen3-coder-plus) that emitted repetitive reasoning text before different tool calls, because it leaned on text similarity rather than tool actions. The user reported it resolved Dec 23 2025. — [Cursor forum](https://forum.cursor.com/t/false-positive-loop-detection-when-using-custom-model-qwen3-coder-plus-with-repetitive-reasoning-text-before-different-tool-calls/145252)
- Cursor loop complaints: agent loops over same step after updates, infinite reasoning loops, hangs at "Explored 2 searches", CLI loops. — [loop over same step](https://forum.cursor.com/t/the-last-update-is-causing-the-agent-to-loop-over-the-same-step-multiple-times/122583), [infinite reasoning loop](https://forum.cursor.com/t/agent-enters-infinite-reasoning-loop-during-normal-usage/155360), [hangs at Explored 2 searches](https://forum.cursor.com/t/bug-report-cursor-agent-repeatedly-hangs-at-explored-2-searches/161068)
- Cursor queue/steer: queue a message to run after the current task, or Cmd+Enter to send immediately bypassing the queue; a follow-up can steer without interrupting. — [Cursor agent overview](https://cursor.com/docs/agent/overview)
- Windsurf: default cap of 40 tool calls per prompt, then a "continue" button. "Auto-Continue" removes the cap at the cost of more credits. Messages queue (Enter queues; Enter again on empty input sends immediately; another source says Ctrl+Enter queues). Queued messages show in order under the active task. — [Windsurf Cascade docs](https://docs.devin.ai/desktop/cascade/cascade) (the 40 figure comes from the doc summary; older Windsurf versions may differ)
- VS Code: Send button dropdown has "Add to Queue", "Steer with Message", "Stop and Send". `chat.requestQueuing.defaultAction` sets the default. Pending messages can be reordered by drag. — [VS Code chat agent mode docs](https://code.visualstudio.com/docs/copilot/chat/chat-agent-mode)
- VS Code: `chat.agent.maxRequests` caps agent iterations (docs confirmation not found; one source shows 50 as an example). A "continue" pause is a known friction point; community notes settings such as `chat.autopilot.enabled` and `chat.tools.global.autoApprove`. Commands `/autoApprove` and `/yolo` toggle global approval. — [VS Code 1.110](https://code.visualstudio.com/updates/v1_110), [devactivity summary (low authority)](https://devactivity.com/insights/streamlining-github-copilot-automating-continue-for-enhanced-developer-productivity), [config example](https://www.sourcepulse.org/projects/2338079)
- Kiro: Autopilot can be paused mid-process. Supervised yields after each edit turn. — [Kiro autopilot docs](https://kiro.dev/docs/ide/chat/autopilot/)
- Kiro user complaints: gets stuck in loops, prefers workarounds over root cause, needs telling not to move on; "Too many requests, please wait before trying again" shown even on a first request on a Pro Max account. — [search summary of Reddit/blogs](https://aileverage.substack.com/p/comparing-kiro-with-cursor-after) (secondary)

### Inferences
- Pattern across tools: step caps are a cost/loop guard that users resent. The successor is behavior-based loop detection (repeated identical calls) rather than a fixed count. Cursor's false-positive case shows detection should key on tool name+args, not reasoning text.
- A "continue" button that costs a premium request (Cursor 2025, Windsurf Auto-Continue credits) is both a billing and UX surprise; show the cost before continuing.

### Gaps
- Official VS Code description of the max-requests "continue?" dialog text not found.
- Whether Windsurf has behavioral loop detection: not found.

## 4. Long jobs and multi-agent (background agents, notifications, sidebar status, Kiro specs/hooks)

### Takeaway
Each tool now has a multi-session surface: Cursor Agents Window (local + cloud, "Needs Attention" grouping), VS Code Agents window/sessions with local/background/cloud and worktree isolation, Kiro web agent and spec waves. Notifications for "needs input" and "done" are explicit in VS Code and Kiro.

### Cited Findings
- Cursor Cloud Agents run on a dedicated VM, plan/edit/run/test, open PRs, attach videos/screenshots/logs to the PR, and the user can take control of the agent's remote desktop. — [Cursor background agents help](https://cursor.com/help/ai-features/background-agents)
- Cursor Agents Window sidebar lists local and cloud agents; grouping by Status gives a "Needs Attention" section for agents blocked on approvals, questions, pending plans, plus unseen finished work. — [search summary of Cursor docs](https://cursor.com/help/ai-features/background-agents) (second-hand; not confirmed by direct page fetch)
- Cursor forum requests/bugs: push notifications when the agent needs input; dock badge count mismatches the "needs attention" count. — [push notification request](https://forum.cursor.com/t/push-notifications-mobile-desktop-when-agent-needs-user-input-or-approval/148230), [badge mismatch](https://forum.cursor.com/t/dock-menu-bar-badge-count-does-not-match-agents-sidebar-needs-attention-glass/168982)
- VS Code: OS notifications via `chat.notifyWindowOnResponseReceived` (off / windowNotFocused / always) and `chat.notifyWindowOnConfirmation`. — [VS Code chat agent mode docs](https://code.visualstudio.com/docs/copilot/chat/chat-agent-mode)
- VS Code harnesses: Local, Copilot SDK, Claude (Agent SDK), Codex, Cloud (returns PRs). Code isolation: new Git worktree or current folder. Handoff continues work with another configuration, carrying history. Sessions can be renamed and forked (`/fork`). Background agents hand tasks to Copilot CLI and are tracked in VS Code. — [VS Code local agents docs](https://code.visualstudio.com/docs/agents/agent-types/local-agents), [VS Code 1.110](https://code.visualstudio.com/updates/v1_110)
- Kiro notifications: three event types (Action Required, Success, Failure) as native OS notifications that fire even in the background; toggled via "Agent: Notifications" in the command palette. — [Kiro notifications docs](https://kiro.dev/docs/ide/chat/notifications/)
- Kiro hooks: file-system events trigger agent actions with prompts. — [Kiro docs overview via search](https://kiro.dev/docs/ide/0x-reference/) (search snippet only)
- Kiro specs: requirements -> design -> tasks with real-time task status and wave-based concurrency. — [Kiro specs docs](https://kiro.dev/docs/specs/)
- Kiro CLI has a "delegate" experimental feature and the Kiro "crew" task-runner docs exist; not fetched. — [Kiro delegate](https://kiro.dev/docs/cli/experimental/delegate/), [task runner](https://kiro.dev/docs/crew/features/task-runner/)
- Windsurf: persistent plan file and docs now served from docs.devin.ai (Cognition ownership; Windsurf docs redirect 307). I did not find Windsurf's parallel-agent / notification features documented in fetched pages. — [Windsurf docs redirect](https://docs.devin.ai/desktop/cascade/cascade)

### Inferences
- "Needs Attention" grouping and one-bit notifications (needs input / done / failed) are the shared pattern; a local-first Sagent can implement this with Electron Notification + taskbar badge cheaply.
- Cursor's dock badge mismatch shows the badge must derive from the same state as the sidebar group.

### Gaps
- Cursor cloud agent notification channels (Slack/email/web) details: the page pointed to subpages I did not retrieve.
- Windsurf background/parallel agent status UI: not found.

## 5. Context and cost transparency (context ring, auto-summarize, credits, model shown)

### Takeaway
VS Code has the richest documented context control (usage indicator, actionable, `/compact`). Cursor has a small percentage indicator and auto-summarization that users find opaque. Credit/request cost is surfaced as premium requests (Copilot, Cursor 2025) and credits (Windsurf).

### Cited Findings
- VS Code: a context-window usage indicator in the chat input is now actionable (recommendations, manual compaction), and a setting lets users hide it. `/compact` works for local, background and Claude sessions, and compaction triggers automatically at the limit. — [VS Code 1.110](https://code.visualstudio.com/updates/v1_110), [search summary of release notes](https://code.visualstudio.com/updates/v1_105)
- VS Code chat docs (fetched page) said no explicit token usage, premium-request tracking or context meter is documented on that page. This is not contradictory with the indicator above (different page and version). — [VS Code chat agent mode docs](https://code.visualstudio.com/docs/copilot/chat/chat-agent-mode)
- Cursor: a context percentage indicator; the context counter shows a "Summarized conversation" section; `/summarize` triggers manually; summarization runs automatically near the limit. Forum complaints: indicator tiny/near-useless, a missing context-fill indicator after an update, summarization losing context, leaving files in a half-updated state, and not triggering at ~70% with a large prompt. Users ask to review or edit summaries. — [Where did context-window fill indicator go](https://forum.cursor.com/t/where-did-context-window-fill-indicator-go/156687), [Chat context summarized interruptions](https://forum.cursor.com/t/how-to-disable-defer-chat-context-summarized-interruptions/135943), [Auto-injected summarization](https://forum.cursor.com/t/auto-injected-summarization-and-loss-of-context/86609), [More control over summarisation](https://forum.cursor.com/t/more-control-over-summarisation-ability-to-review-and-change/149291), [Auto-summarization not performed](https://forum.cursor.com/t/auto-summarization-not-performed-in-some-cases/145280)
- Cursor OLD: continuing past the 25-call stop counted as another premium request. — [Cursor forum](https://forum.cursor.com/t/how-to-continue-when-25-tool-call-limit-is-reached/62836)
- Windsurf: Auto-Continue consumes more credits; fixing lint errors it created may get a credit discount. — [Windsurf Cascade docs](https://docs.devin.ai/desktop/cascade/cascade)
- VS Code: the language model choice affects reasoning speed and AI credit consumption (shown in session controls). — [VS Code local agents docs](https://code.visualstudio.com/docs/agents/agent-types/local-agents)
- Copilot plan quotas (premium requests: 300 Pro/Business, 1000 Enterprise, 1500 Pro+) from a low-authority summary; verify before citing. — [devactivity](https://devactivity.com/insights/streamlining-github-copilot-automating-continue-for-enhanced-developer-productivity)

### Inferences
- Summarization is a trust problem when silent. The wanted feature set from complaints: visible "context compacted" marker, preview/edit of the summary, and no mid-edit compaction.

### Gaps
- Kiro's context indicator/credit display was not retrieved.
- Model-name display location per tool not verified.

## 6. Known UX complaints (summary table of sourced items)

### Takeaway
Dominant complaint classes: indefinite "Planning/Generating" with no diagnosis, loops, fragile review state (Keep/Undo, restart loss, data loss), opaque summarization, and cap/continue friction that costs money.

### Cited Findings
- Stuck generating/planning (Cursor, many threads, 2025-2026) — [thread 1](https://forum.cursor.com/t/planning-next-moves-stuck/143985), [thread 2](https://forum.cursor.com/t/cursor-is-unresponsive-after-sending-a-prompt-to-plan/145169)
- Loops (Cursor, Kiro) — see section 3
- Review/Keep-Undo fragility (Cursor) — see section 2
- Noisy context-summarized interruptions (Cursor) — [forum](https://forum.cursor.com/t/how-to-disable-defer-chat-context-summarized-interruptions/135943)
- Stale "past agent suggestions won't go away" in Cursor review UI — [forum](https://forum.cursor.com/t/past-agent-suggestions-wont-go-away-even-when-i-ask-nicely/151723)
- Copilot "continue" pauses disrupt flow and cost premium requests — [devactivity](https://devactivity.com/insights/streamlining-github-copilot-automating-continue-for-enhanced-developer-productivity) (low authority)
- Kiro: spec mode reads unnecessary files and context is hard to control; empty console window popping up during CLI work; a terminal opened/closed per command — [aileverage](https://aileverage.substack.com/p/comparing-kiro-with-cursor-after) and search snippets (secondary)

### Inferences
- Gaps competitors leave open for Sagent: (1) phase-aware status with elapsed timer and first-token timeout message that names the cause; (2) behavior-based loop detection with a visible reason and one-click recovery; (3) review state persisted to disk, per-hunk keep/undo, safe across restarts; (4) visible compaction with preview; (5) cost shown before "continue".

### Gaps
- GitHub microsoft/vscode issues, Reddit and HN threads were not directly retrieved (searches returned mostly docs and blogs). Complaint coverage for Copilot and Windsurf is thin and relies on low-authority sources. Only Cursor has direct primary forum evidence.
