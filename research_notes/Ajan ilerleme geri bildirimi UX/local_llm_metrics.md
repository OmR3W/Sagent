# Local-LLM UIs and servers: generation progress and performance metrics (LM Studio, Ollama, Open WebUI, Jan, llama.cpp server, KoboldCpp)

Research date: 2026-10-07. Method note: most pages were read through a summarizing fetch tool, so exact wording is paraphrased unless in quotes. Items marked (unverified) were not confirmed on a primary page.

## 1. What the UIs show (tok/s, TTFT, tokens, stop reason, prefill %, load progress, GPU/VRAM) and where

### Takeaway
llama.cpp's web UI is the only UI found with documented live tok/s and a prefill-progress feature driven by a server field. Open WebUI shows a message-footer tooltip that dumps whatever `usage` object the backend returned. For LM Studio, Jan and KoboldCpp I found no primary-source description of the UI display. Treat UI behaviour as partly unknown.

### Cited Findings
- llama.cpp web UI (old UI): a "Speed: xx t/s" label updated during streaming, with hover details for token counts and timing (pp/tg stats). A regression after build b6399 made the label appear only after generation completed. — [llama.cpp #15865](https://github.com/ggml-org/llama.cpp/issues/15865)
- llama.cpp SvelteKit web UI: the pp/tg hover stats were missing after generation. The reporter asked for them to be restored behind the "Show tokens per second" setting. The issue was closed via PR #16901. The stats still exist in the backend data. — [llama.cpp #16179](https://github.com/ggml-org/llama.cpp/issues/16179)
- A "Show tokens per second" toggle exists in Settings -> Advanced in the llama-server web UI (reported by a search summary, not confirmed on a primary page). — [llama.cpp #16179](https://github.com/ggml-org/llama.cpp/issues/16179)
- llama.cpp PR #15827 (merged 2025-09-06) added prompt-processing progress in stream mode with `return_progress`. A user noted it initially removed the real-time tok/s metric from the web UI. The author said this was unintended and fixed it in follow-up PR #15879. — [PR #15827](https://github.com/ggml-org/llama.cpp/pull/15827)
- Open WebUI message footer: the info tooltip renders `message.usage` as pretty-printed JSON. The source hardcodes no fields, and `usage?: unknown`. So the visible fields depend on what the backend returns, such as `prompt_tokens`, `completion_tokens`, `total_tokens`, `eval_count`, `eval_duration`, `response_token/s`, `prompt_token/s`, `total_duration`, `load_duration`, `approximate_total`. — [ResponseMessage.svelte source](https://raw.githubusercontent.com/open-webui/open-webui/main/src/lib/components/chat/Messages/ResponseMessage.svelte); [response.py](https://raw.githubusercontent.com/open-webui/open-webui/main/backend/open_webui/utils/response.py)
- Open WebUI computes `response_token/s = (eval_count / (eval_duration / 10_000_000)) * 100`, rounded to 2 decimals, or "N/A" if the duration is 0. It computes `prompt_token/s` the same way from `prompt_eval_count` / `prompt_eval_duration`, and passes `total_duration` and `load_duration` through. `approximate_total` is `{h}h{m}m{s}s` derived from `total_duration`. — [response.py](https://raw.githubusercontent.com/open-webui/open-webui/main/backend/open_webui/utils/response.py)
- Search-result summary (low confidence): Open WebUI also shows a "XX.X token/s - XXXX token" style throughput line in the assistant footer. — [Open WebUI token counter thread via search](https://redlib.hackliberty.org/r/LocalLLaMA/comments/1l5u1ne/openwebui_token_counter)
- Third-party llama-server tools show live tok/s plus a "prompt processing vs token generation" indicator, using the `/slots` endpoint. — [oc-ls-stats](https://zff.dev/troed/oc-ls-stats)
- Third-party example: a prefill progress bar driven by llama.cpp's `prompt_progress` SSE field ("Prefilling ... 40% - 3.2s - 1012.7 tok/s"). — [pi-llama-cpp-stats](https://pi.dev/packages/pi-llama-cpp-stats)
- LM Studio CLI: `lms log stream` gained a `--stats` flag in v0.3.26 (2025-09-15) showing tokens/sec and related metrics. — [LM Studio API changelog](https://lmstudio.ai/docs/developer/api-changelog)
- KoboldCpp prints "Processing Prompt" status markers (console, per a summary of koboldcpp.py). — [koboldcpp.py](https://raw.githubusercontent.com/LostRuins/koboldcpp/concedo/koboldcpp.py)

### Inferences
- Open WebUI's footer is a raw dump, so Sagent should compute its own tok/s and TTFT client-side rather than relying on server-provided numbers.
- The llama.cpp UI history shows users want live tok/s during generation, not only at the end, especially during slow or thinking-heavy runs.

### Gaps
- No primary documentation found for LM Studio desktop's per-message stats footer or GPU-offload/VRAM display, or for Jan's tok/s display. Jan was searched but returned only an irrelevant GitHub redirect.
- text-generation-webui: nothing found.
- The exact Open WebUI tooltip layout (labels, ordering) was not seen in a screenshot.

## 2. API fields (Ollama, LM Studio, OpenAI-compatible, llama.cpp, KoboldCpp) and whether any server streams prefill progress

### Takeaway
Yes, two servers stream prefill progress over HTTP. llama.cpp does it opt-in with `return_progress` plus `stream`. LM Studio's native `/api/v1/chat` does it with `prompt_processing.progress` SSE events. Ollama does not (no field found). Everyone exposes end-of-stream stats; the field names differ. Ollama emits tool calls only as complete objects.

### Cited Findings
**Ollama (native `/api/chat`, `/api/generate`, final chunk)**
- Fields: `total_duration`, `load_duration` (ns), `prompt_eval_duration` (ns, uncached prompt tokens), `eval_duration` (ns), `prompt_eval_count`, `prompt_eval_cached_count`, `eval_count`, `done_reason` (e.g. "stop", "unload", "load"). — [Ollama api.md](https://github.com/ollama/ollama/blob/main/docs/api.md)
- Throughput formula: `eval_count / eval_duration * 10^9`. — [Ollama api.md](https://github.com/ollama/ollama/blob/main/docs/api.md)
- `/api/ps` exposes `size_vram` and `expires_at`. `keep_alive` defaults to `5m`; `0` unloads. — [Ollama api.md](https://github.com/ollama/ollama/blob/main/docs/api.md)
- Thinking models emit a `thinking` field in message objects. — [Ollama api.md](https://github.com/ollama/ollama/blob/main/docs/api.md)
- Tool calls: streamed since v0.8.0, but the incremental parser buffers the tool call and emits it as a complete object with full `arguments` (e.g. `{ a: 2, b: 3 }`). I found no sign of partial-argument deltas. The blog is the 2025 source, and no later release note on this was found. — [Ollama blog: streaming tool calls](https://ollama.com/blog/streaming-tool)
- OpenAI-compat `/v1/chat/completions` lists `stream_options` and `include_usage` as supported. The page does not say which timing fields appear. — [Ollama OpenAI compatibility](https://docs.ollama.com/api/openai-compatibility)
- Ollama's streaming API has no per-chunk prefill progress in any doc I read. Intermediate chunks have no `prompt_eval_*` data. (Absence claim, not confirmed by a statement.)

**LM Studio native v1 (`POST /api/v1/chat`, introduced in v0.4.0)**
- Response `stats`: `input_tokens`, `total_output_tokens`, `reasoning_output_tokens`, `tokens_per_second`, `time_to_first_token_seconds`, and `model_load_time_seconds` (present only if the model was not already loaded). — [LM Studio chat docs](https://lmstudio.ai/docs/developer/rest/chat)
- SSE events: `chat.start`; `model_load.start` / `model_load.progress` (`progress` 0-1 float) / `model_load.end` (`load_time_seconds`); `prompt_processing.start` / `prompt_processing.progress` (`progress` 0-1) / `prompt_processing.end`; `reasoning.start` / `reasoning.delta` / `reasoning.end`; `message.start` / `message.delta` / `message.end`; `tool_call.start` / `tool_call.arguments` / `tool_call.success` / `tool_call.failure`; `error`; `chat.end` (`result` with `model_instance_id`, `output`, `stats`, `response_id`). — [LM Studio streaming events](https://lmstudio.ai/docs/developer/rest/streaming-events)
- `tool_call.arguments` carries an `arguments` object. The docs do not say whether it is complete or incremental. The object type suggests complete. — [LM Studio streaming events](https://lmstudio.ai/docs/developer/rest/streaming-events)
- The docs do not say how often progress events fire. The chat docs mention no stop-reason field in the response. — [LM Studio streaming events](https://lmstudio.ai/docs/developer/rest/streaming-events); [LM Studio chat docs](https://lmstudio.ai/docs/developer/rest/chat)

**LM Studio v0 REST and OpenAI-compat**
- v0 (`/api/v0/chat/completions`, `/api/v0/completions`, `/api/v0/models`): response stats `tokens_per_second`, `time_to_first_token`, `generation_time`, `stop_reason` (e.g. "eosFound", "maxPredictedTokensReached"), plus `usage` (`prompt_tokens`, `completion_tokens`, `total_tokens`). Docs now point to v1. — [LM Studio v0 endpoints](https://lmstudio.ai/docs/developer/rest/endpoints)
- OpenAI-compat endpoints: `stream_options.include_usage` supported since v0.3.18 (2025-07-10). Reasoning moved to `choices.message.reasoning` in v0.3.23 (2025-08-12). `/v1/responses` added in v0.3.29 (2025-10-06). — [LM Studio API changelog](https://lmstudio.ai/docs/developer/api-changelog)
- A community summary says `/v1/chat/completions` returns only `usage`, while `stats` comes from `/api/v1/chat`. Treat as secondary. — [search summary, nous docs](https://nous.hexdocs.pm/Nous.Providers.LMStudio.html)

**LM Studio TypeScript SDK**
- `LLMPredictionStats` fields: `stopReason`, `stopString`, `tokensPerSecond`, `numGpuLayers` (doc comment says "Currently not correct"), `timeToFirstTokenSec`, `totalTimeSec`, `promptTokensCount`, `predictedTokensCount`, `totalTokensCount`, and speculative-decoding draft counters. — [lmstudio-js LLMPredictionStats.ts](https://raw.githubusercontent.com/lmstudio-ai/lmstudio-js/main/packages/lms-shared-types/src/llm/LLMPredictionStats.ts)
- `stopReason` values: `userStopped`, `modelUnloaded`, `failed`, `eosFound`, `stopStringFound`, `maxPredictedTokensReached`, `contextLengthReached`. — [lmstudio-js LLMPredictionStats.ts](https://raw.githubusercontent.com/lmstudio-ai/lmstudio-js/main/packages/lms-shared-types/src/llm/LLMPredictionStats.ts)
- The chat-completion doc page references `stopReason`, `predictedTokensCount`, `timeToFirstTokenSec` and the `onMessage` callback. — [LM Studio TS chat completion](https://lmstudio.ai/docs/typescript/llm-prediction/chat-completion)

**llama.cpp server**
- `timings` object: `cache_n`, `prompt_n`, `prompt_ms`, `prompt_per_token_ms`, `prompt_per_second`, `predicted_n`, `predicted_ms`, `predicted_per_token_ms`, `predicted_per_second`. — [llama.cpp server README](https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md)
- `return_progress` (needs `stream: true`) emits intermediate SSE chunks during prompt processing with `prompt_progress: {total, cache, processed, time_ms}`. Examples: `{"total":237,"cache":0,"processed":128,"time_ms":181}`; `{"total":237,"cache":230,"processed":237,"time_ms":30}`. README: overall progress is `processed/total`; actual-work progress is `(processed-cache)/(total-cache)`. — [PR #15827](https://github.com/ggml-org/llama.cpp/pull/15827); [server README (raw)](https://raw.githubusercontent.com/ggml-org/llama.cpp/master/tools/server/README.md)
- PR #18305 changed `return_progress` to also report the 0% state (from a search listing only; the diff was not read). — [PR #18305 via semanticdiff](https://app.semanticdiff.com/gh/ggml-org/llama.cpp/pull/18305/overview)
- `timings_per_token` (default false) adds prompt-processing and generation speed to every response chunk. — [server README (raw)](https://raw.githubusercontent.com/ggml-org/llama.cpp/master/tools/server/README.md)
- Stop reason fields: `stop_type` (`none`, `eos`, `limit`, `word`), `stopped_eos`, `stopped_limit`, `stopped_word`, `truncated` (context exceeded), and `finish_reason` on OpenAI-compatible routes. — [server README (raw)](https://raw.githubusercontent.com/ggml-org/llama.cpp/master/tools/server/README.md)
- `stream_options.include_usage` returns `usage` with `prompt_tokens`, `completion_tokens`, `total_tokens`. — [server README (raw)](https://raw.githubusercontent.com/ggml-org/llama.cpp/master/tools/server/README.md)
- `/slots` (enabled by default; `--no-slots` disables): per-slot `is_processing`, `n_ctx`, `params`, and `next_token` with `n_decoded`, `n_remain`. `/metrics` (Prometheus): `llamacpp:prompt_tokens_seconds`, `llamacpp:predicted_tokens_seconds`, `llamacpp:requests_processing`. `/props` returns `default_generation_settings`, `total_slots`, `model_path`, `chat_template`, `modalities`. — [server README (raw)](https://raw.githubusercontent.com/ggml-org/llama.cpp/master/tools/server/README.md)

**KoboldCpp**
- `/api/extra/perf` fields: `last_process`, `last_eval`, `last_token_count`, `last_input_count`, `last_process_time`, `last_eval_time`, `total_gens`, `stop_reason`, `queue`, `idle`, `hordeexitcounter`, `uptime`. Also `/api/extra/generate/check` (poll partial result), `/api/extra/abort`, `/api/extra/last_logprobs`, SSE at `/api/extra/generate/stream`. — [koboldcpp.py](https://raw.githubusercontent.com/LostRuins/koboldcpp/concedo/koboldcpp.py)

### Inferences
- For the Ollama native API, TTFT must be measured client-side (time from request send to first content/thinking/tool chunk). Server `load_duration` plus `prompt_eval_duration` roughly approximate server-side TTFT but are only available at the end.
- A uniform internal metrics shape could be: `ttft_ms` (client-measured), `prompt_tokens`, `prompt_tps`, `gen_tokens`, `gen_tps`, `stop_reason`, `load_ms`. Mapping: Ollama `eval_count/eval_duration`; LM Studio `tokens_per_second`; llama.cpp `timings.predicted_per_second`; OpenAI-compat fallback is client-side token counting from `usage` with wall-clock timing.
- Prefill progress is only reliably available from llama.cpp (`return_progress`) and LM Studio native `/api/v1/chat`. For Ollama and generic OpenAI-compat servers, the UI can only show an indeterminate "processing prompt" state with an elapsed timer.
- Ollama tool-call arguments arrive whole, so a "writing file..." live preview for tool args will not work on Ollama, and for LM Studio the same is likely.
- LM Studio's `reasoning_output_tokens` and Ollama's `thinking` field matter when computing tok/s, since thinking tokens count toward `eval_count`/`total_output_tokens` (inference; not explicitly confirmed for Ollama).

### Gaps
- Whether LM Studio's `prompt_processing.progress` fires only on the native v1 endpoint or also on OpenAI-compat routes: not documented. The docs list no such field for `/v1/chat/completions`.
- Exact LM Studio SDK callback names `onPromptProcessingProgress` and `onFirstToken`: not found on any fetched doc page (searches returned only the `stats` fields), so unconfirmed here. The `onMessage` callback is confirmed.
- Whether Ollama newer versions (2026) changed tool-call streaming or add prefill progress: Ollama's releases page was fetched but the summary was unreliable (it included an implausible endpoint), so I did not use it.
- llama.cpp: whether `return_progress` works on `/v1/chat/completions` as well as `/completion`, and the exact chunk shape on OpenAI routes, was not verified. Also whether `timings` appears in intermediate chunks without `timings_per_token`.
- Per-token `timings` field semantic details and LM Studio v1 stats on non-streamed errors: not checked.

## 3. Model load progress and cold-start UX

### Takeaway
LM Studio's native API streams model-load progress (0-1) and reports load time. llama.cpp's server exposes only a loading state via `/health` (503). Ollama exposes only the after-the-fact `load_duration` and `/api/ps`, with no streamed load progress found.

### Cited Findings
- LM Studio: `model_load.start`, `model_load.progress` (0-1 float), `model_load.end` with `load_time_seconds`; response `stats.model_load_time_seconds` is present only when the model had to be loaded for the request. — [LM Studio streaming events](https://lmstudio.ai/docs/developer/rest/streaming-events); [LM Studio chat docs](https://lmstudio.ai/docs/developer/rest/chat)
- llama.cpp: `GET /health` returns HTTP 503 "Loading model" during initialization and 200 `{"status":"ok"}` when ready. `--sleep-idle-seconds` (default -1, disabled) controls idle sleep. — [server README (raw)](https://raw.githubusercontent.com/ggml-org/llama.cpp/master/tools/server/README.md)
- Ollama: `load_duration` in the final chunk; `keep_alive` default 5 minutes (`0` unloads, and `-1` keeps resident per community guides); `/api/ps` lists loaded models with `size_vram` and `expires_at`. — [Ollama api.md](https://github.com/ollama/ollama/blob/main/docs/api.md); [ClawKit troubleshooting](https://getclawkit.com/docs/troubleshooting/ollama-timeout-errors)
- Reloading after the 5-minute idle unload can take 30-90 seconds and trigger client timeouts (community guide, not official). — [ClawKit troubleshooting](https://getclawkit.com/docs/troubleshooting/ollama-timeout-errors)
- `size_vram` vs model `size` from `/api/ps` shows GPU/CPU split (my inference from the field names; the docs summary only says `size_vram` is VRAM consumption).

### Inferences
- Cold-start UX for Sagent: before sending, poll Ollama `/api/ps` (or LM Studio's model list for loaded state) to decide whether to show "loading model" instead of "thinking". After a response, `load_duration` / `model_load_time_seconds` can be shown in a hover tooltip.
- For llama.cpp, poll `/health` on 503 to show "loading model".

### Gaps
- No Ollama streamed load-progress field found, and no `/api/ps` field showing partial load progress.
- GPU-offload layer counts: LM Studio SDK `numGpuLayers` is documented as "Currently not correct", so do not display it as truth. No official Ollama GPU-layer field was found in what I read (server logs only, unverified).
- Jan and text-generation-webui load UX: not researched successfully.

## 4. Stall detection, timeouts and "stuck at processing prompt" complaints

### Takeaway
Prefill can legitimately take minutes with large contexts on slow hardware, and several clients fail because of their own HTTP header timeout rather than the server. The fix is explicit timeouts plus a progress signal where one exists.

### Cited Findings
- Cline + Ollama: requests fail with "fetch failed" when the first token takes more than about 300 s, because Undici (Node's fetch) has a default `headersTimeout` of about 300 s that the app did not override. The issue asks the app to respect the user-set timeout. This is directly relevant to an Electron/Node client. — [cline #6549](https://github.com/cline/cline/issues/6549)
- Common Ollama timeout layers: client HTTP time limit, server model-load timeout, `keep_alive` unload, huge `num_ctx` causing multi-minute CPU prompt processing, and reverse proxies (nginx/Traefik) disconnecting. — [ClawKit troubleshooting](https://getclawkit.com/docs/troubleshooting/ollama-timeout-errors)
- llama.cpp server read/write timeout is `--timeout N`, default 3600 s. — [server README (raw)](https://raw.githubusercontent.com/ggml-org/llama.cpp/master/tools/server/README.md)
- LM Studio user reports: prefill slowdowns after a driver update in 0.4.17, throughput dropping on long prompts (about 154 to 134 tok/s over longer prompts). — [lmstudio-bug-tracker #2071](https://github.com/lmstudio-ai/lmstudio-bug-tracker/issues/2071)
- LM Studio "Cannot truncate prompt with n_keep >= n_ctx": prompt larger than the allocated context (defaults to 4096 in that report), and failures when a tool response exceeds context length. LM Studio can also auto-reduce context due to memory guardrails, causing a mismatch with the configured value. — [ianlpaterson.com](https://ianlpaterson.com/blog/lm-studio-fix-cannot-truncate-prompt-n-keep-n-ctx/); [lmstudio-bug-tracker #2071](https://github.com/lmstudio-ai/lmstudio-bug-tracker/issues/2071)
- Zed and Obsidian Copilot reports of LM Studio hangs and empty responses showed up in search; details were not read. — [zed #33938](https://github.com/zed-industries/zed/issues/33938); [Obsidian forum](https://forum.obsidian.md/t/obsidian-copilot-no-status-code-or-body/100180)
- llama.cpp `/slots` fields (`is_processing`, `next_token.n_decoded`, `n_remain`) allow external stall checks; `/metrics` `llamacpp:requests_processing` shows active load. — [server README (raw)](https://raw.githubusercontent.com/ggml-org/llama.cpp/master/tools/server/README.md)
- KoboldCpp provides `/api/extra/abort` and `/api/extra/generate/check` for polling and cancellation. — [koboldcpp.py](https://raw.githubusercontent.com/LostRuins/koboldcpp/concedo/koboldcpp.py)

### Inferences
- Sagent should use two separate deadlines: a long or disabled "time to first byte/token" limit (prefill can exceed 300 s) and a shorter "inter-chunk idle" watchdog once streaming starts. In Node, set Undici `headersTimeout` and `bodyTimeout` explicitly (or use a custom dispatcher) so the default 300 s does not kill slow prefill.
- Stall detection with progress available: for llama.cpp `return_progress` or LM Studio `prompt_processing.progress`, stall is "no progress change for N seconds". Without a progress signal (Ollama, generic), show elapsed time and never declare a stall during pre-first-token; offer a manual cancel and a hint ("large prompt/cold model").
- Pre-flight check: compare estimated prompt tokens with the loaded context length (LM Studio and llama.cpp can silently truncate or error) and warn before sending.

### Gaps
- No Open WebUI, Jan or text-generation-webui stall-handling documentation found. No official statement from LM Studio about how its own UI handles a hung generation.
- Ollama issue #17484 appeared in search but was not opened.
- Counts or prevalence of "stuck at processing prompt" complaints were not quantified.
