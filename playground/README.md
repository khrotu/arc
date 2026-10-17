# Arc Agent Playground

A self-contained workspace for the Arc agent to read, explore, and exercise every built-in tool.
Work through `data/todo.txt` top to bottom, then file the friction report described below.

> Path convention: every tool `path` argument is relative to the agent workspace
> root. If a file write lands somewhere unexpected, probe the actual root first
> (e.g. `shell.run` a directory listing) — file, git, and shell tools all
> resolve from the same root, so a mismatch means the root is not what you
> assumed, not that tools use different bases.
>
> Tool discovery: this workspace opens on the `balanced` preset
> (`file.*`, `shell.run`, `shell.backgroundRun`, `skill`, `todo.write`,
> `web.fetch`, `web.search`, `subagent.spawn`, `clarification.askUser`,
> `handoff`, `syms.context`, `lsp`). Everything else lives behind
> `tool.search` — when a task names a tool you do not have, call
> `tool.search` with keywords (e.g. `tool.search query="browser tabs"`,
> `tool.search query="notebook cells"`) to load it for the rest of the
> session. Do NOT assume a tool does not exist until `tool.search` comes
> back empty. Count every `tool.search` call in your friction log: discovery
> cost is signal.
>
> Environment-sensitive rows: `web.search` needs reachable search backends (a
> no-results answer covers the error path); `shell.run` commands are
> approval-gated; `notebook.execute` needs a live Jupyter kernel (its
> "not available" error covers the error path); browser rows need a
> Playwright-capable host; `session.exportTrace` output is large by design
> (use `context.retrieve` to page it).

## Structure

```
.arc/         Arc configuration directory (no rule.* tools exist — read these with file.*)
  mcp.json    Reference MCP config (context7). MCP servers are NOT loaded
              from the repo; hydrate ~/.arc/workspaces/<hash>/mcp.json with
              it, or register the server in-session via mcp.create
  skills/     Skill definitions (skill name="demo-skill")
    demo-skill.md  Conventions for working in the playground
  rules/      Rule definitions (no tool reads these — use file.read / file.glob)
    test-rule.md   No destructive commands policy
src/          TypeScript source files with intentional issues for lsp
  index.ts    Entry point - has a type mismatch and unused import (lsp path="src/index.ts")
  config.json Configuration to read and modify (file.read, file.edit)
  utils.ts    Helper with a "REPLACE_ME" sentinel in slugify (file.edit test)
  style.css   CSS with a duplicated rule (lsp path="src/style.css")
web/          Static HTML page for browser tools
  index.html       Page for browser.navigate / browser.readDom / browser.click / browser.screenshot
                   plus drag, dialog, console, network, intercept targets
  script.js        JS wired to the HTML (browser.evaluate)
scripts/      Shell commands (no shell.customRun* tools exist — chain with shell.run)
  demo.ps1    PowerShell script to run (shell.run)
  slow.ps1    Long-running script for timeout / waitForExit testing
  interactive.ps1  Interactive script waiting on stdin (shell.backgroundRun, shell.check, shell.write)
  build.ps1   Simulated build script for runAfter parameter testing
  lint.ps1    Simulated lint check (REPLACE_ME sentinel scan)
  check.ps1   Simulated test run (data-file checks)
  fail.ps1    Always-exits-1 script for error-path / untilSuccess testing
data/         Text and structured data
  sample.json  Nested JSON to read and traverse
  todo.txt     The task checklist (this README is the reference, todo.txt is the work order)
  urls.txt     URLs for web.fetch and web.search queries
test/         Test files (no test.run tool exists — run vitest via shell.run)
  example.test.ts    Vitest suite; slugify test FAILS until REPLACE_ME is fixed
notebook-demo.ipynb  Real Jupyter notebook (JSON) for notebook.read/editCell/addCell/deleteCell/execute
```

## Tool Coverage Matrix

Names below are exact tool names from `tool-specs.ts`. Anything else is a removed tool (see mapping table).

### File Tools

| Tool | Action |
| ------ | -------- |
| file.read | Read `data/sample.json`, `data/todo.txt`, `src/config.json`; test offset/limit on `src/utils.ts` |
| file.edit | Replace `REPLACE_ME` in `src/utils.ts` slugify via SEARCH/REPLACE block; test runAfter with `scripts/build.ps1`; test replaceAll and the empty-`replace` error path |
| file.write | Write `data/output.txt`, `data/generated.txt`; test runAfter; test the `.arcignore` refusal path |
| file.grep | Grep for `REPLACE_ME`, `export function`, `import`; test include filter (`*.ts`, `src/*.ts`, `*.json`); test the unsafe-regex rejection |
| file.glob | Glob `**/*.ts`, `src/**/*`, `scripts/*.ps1`, `**/*.md` |

### Shell Tools

| Tool | Action |
| ------ | -------- |
| shell.run | Run `scripts/demo.ps1`; test timeout with `scripts/slow.ps1` (short timeout adopts into background with partial output + id vs `-1`/absent runs to completion); test `untilSuccess` + `interval` against `scripts/check.ps1` and the always-failing `scripts/fail.ps1`; run `git status` / `git diff` via shell (git.* tools were removed); run vitest via shell (test.run was removed) |
| shell.backgroundRun | Background `scripts/slow.ps1`, `scripts/interactive.ps1` |
| shell.check | Poll background output; then do it the cheap way — one call with `waitForExit: true` + `timeout` — and note the call-count difference in your friction log |
| shell.write | Send stdin to `interactive.ps1` (a trailing newline is appended if missing); test `inputEscaped` (`\n`, `\u0003`) and the write-to-exited-process error |
| shell.kill | Stop a `slow.ps1` background process; test kill-twice / kill-unknown-id errors |

### Code Intelligence

| Tool | Action |
| ------ | -------- |
| lsp | Workspace-wide diagnostics, then scoped (`path="src/index.ts"`, `path="src/style.css"`). `src/index.ts` shows its type mismatch only when the file is open in the editor — same open-file caveat as the Problems tab; record what you saw vs expected |
| syms.context | `query="slugify"`, `query="helper"`, `query="greet"` — compare against the equivalent `file.grep` + `file.read` round-trips and log which cost fewer calls; test `maxNodes` / `includeCode: false` |

### Web Tools

| Tool | Action |
| ------ | -------- |
| web.fetch | Fetch `https://example.com`, `https://httpbin.org/html`, `https://httpbin.org/json`; test 404 + DNS-failure errors from `data/urls.txt` |
| web.search | Search "Arc agentic coding assistant", "TypeScript type narrowing"; test `count` and the rare-query (few/no results) path |

### Browser Tools

| Tool | Action |
| ------ | -------- |
| browser.navigate | Navigate to `web/index.html` (via `file://` URL resolved from the workspace root) |
| browser.readDom | Read accessibility tree of loaded page |
| browser.readPage | Read page text content; compare with readDom — which answered your question faster? |
| browser.click | Click `#submit-btn` and the reset button; observe `#message` / `#output` changes |
| browser.type | Type into `#name` input, then click Run and read `#output` |
| browser.screenshot | Capture the page (optional `path`) |
| browser.evaluate | Run JS in page context (e.g. read `#output` text, count `.card` elements) |
| browser.console | Read console messages after clicking the "Log to console" button |
| browser.network | Read network log after clicking the "Fetch remote JSON" button |
| browser.domSnapshot | Combined snapshot (console + network + DOM) |
| browser.drag | Drag `#drag-source` onto `#drag-target`, verify `#drag-status` text |
| browser.dialog | Set accept/dismiss + promptText, then click the dialog button and verify `#dialog-status` |
| browser.runCode | Run a constrained page-automation snippet (goto/click/fill/evaluate/...) |
| browser.hover | Hover over `#hover-target`, verify `#hover-status` text |
| browser.scroll | Scroll by pixels and to `#status-card` selector |
| browser.waitFor | Wait for `#delayed` (appears ~2s after load) by selector; test url/state variants |
| browser.tab | `action="list"`, then `new` / `switch` / `close` (this single tool replaced browser.newTab/switchTab/closeTab/listTabs) |
| browser.intercept / unintercept | Intercept `**/api/**`-style pattern or the page's JSON fetch, mock/block it, verify the page shows the mocked state, then unintercept |
| browser.close | Close browser |

### MCP Tools

| Tool | Action |
| ------ | -------- |
| mcp.call | Call `resolve-library-id` or `query-docs` on the context7 server |
| mcp.create | Register a new MCP server (stdio or http transport) |
| mcp.remove | Remove an MCP server |
| mcp.toggle | Enable/disable an MCP server |
| mcp.resources/list | List resources on a server (context7 exposes none — the empty list is the expected result) |
| mcp.resources/read | Read resource by URI (expect not-found on context7; that covers the error path) |
| mcp.prompts/list | List prompts on a server (context7 exposes none — the empty list is the expected result) |
| mcp.prompts/get | Get prompt by name (expect not-found on context7; that covers the error path) |

### Subagent Tools

| Tool | Action |
| ------ | -------- |
| subagent.spawn | Single, batch (parallel), and rule-constrained subagents (`blockedCommands`, `requireApproval`) |
| subagent.askParent | Subagent asks parent for clarification (callable from inside a subagent only — note the constraint) |

### Checkpoint Tools

| Tool | Action |
| ------ | -------- |
| checkpoint.revert | Revert file edits to checkpoint state (`index` with 1 = most recent, or `turnId`) |
| checkpoint.list | List workspace checkpoints, most recent first (index 1 = newest; matches revert/compare); test `limit` / `since` |
| checkpoint.compare | Compare two checkpoints by index or turnId; the `test/checkpoint-compare-*.md` fixtures document the expected shape |

### Mode / Skill / Memory Tools (all unified — no .read/.use/.add suffixes)

| Tool | Action |
| ------ | -------- |
| mode.switch | Switch between plan/code/audit/debug modes (`slug`); note which tools disappear in plan mode |
| skill | Load skill `name="demo-skill"` (replaces skill.read/skill.use); test the not-found name error |
| memory | `action="list"` / `"add"` (needs `category` + `content`) / `"edit"` / `"delete"` (by `index`) / `"note"` (session handoff note). Covers the old memory.add/list/edit/delete/note tools |

### Hooks Tools

| Tool | Action |
| ------ | -------- |
| hooks.list | List hooks defined in the workspace hooks.json |
| hooks.create | Create a hook (e.g. log on task completion); record the approval/validation behavior |
| hooks.update | Update an existing hook by index; test invalid-index error |
| hooks.delete | Delete a hook by index; test invalid-index error |

### Notebook Tools

| Tool | Action |
| ------ | -------- |
| notebook.read | List cells, then read specific cell by `cellIndex` |
| notebook.editCell | Edit cell source (fix REPLACE_ME in the notebook's cell 2) |
| notebook.addCell | Insert a new cell at an index (`cellType` code/markdown/raw) |
| notebook.deleteCell | Delete the cell just added, by index; test invalid-index error |
| notebook.execute | Execute a code cell and return output (or the not-available error — either covers the path) |

### Other Tools

| Tool | Action |
| ------ | -------- |
| todo.write | Set multi-step plans (`pending` / `in_progress` / `done` only — no skipped/blocked/failed states, no children) |
| context.retrieve | Restore an oversized tool output from its retrieval id; test the unknown-id error |
| session.exportTrace | Export the session trace as markdown + JSON; pass `path` to also write it to a file, otherwise re-read the full trace via the returned `context.retrieve` id |
| tool.search | Discover tools behind the balanced preset (`query="browser tabs"`, `query="notebook cells"`, `query="checkpoint"`); log every discovery call |
| handoff | Escalate with `reason` + `direction` (do NOT actually hand off during the playground — draft the reason text and log why you would / would not escalate) |
| clarification.askUser | Ask whether to keep/delete a generated file (2-4 options); this is the only user-facing question tool |

### Removed tools (do NOT call these — exercise the replacement)

| Removed | Replacement to exercise instead |
| --------- | --------------------------------- |
| file.semanticSearch | syms.context (whole-token symbol search; paths/typos/prose do NOT match — use file.grep for those) |
| shell.customRun / shell.editCustomRun / shell.runCustomRun | Chain `shell.run` calls sequentially; a repeatable pipeline is a script file, not a custom run |
| test.run | `shell.run` the vitest command (`npx vitest run test/example.test.ts`) |
| wait.for / wait.until / wait.forProcess / wait.forCommand | `shell.check` with `waitForExit: true` + `timeout`; `shell.run` with `untilSuccess: true` + `interval` |
| git.* (changedFiles, diffStaged, diffUnstaged, branchDiff, commitMessage, stage, commit, push, branch, pr) | `shell.run` git CLI (`git status`, `git diff`, `git log`) |
| rule.list / rule.read / rule.create | file.read / file.glob over `.arc/rules/` (rules are files; there is no rule tool) |
| lsp.problems / lsp.problemsFor | lsp with optional `path` |
| skill.read / skill.use | skill with `name` |
| memory.add / memory.list / memory.edit / memory.delete / memory.note | memory with `action` (+ `index` / `content` / `category`) |
| browser.newTab / browser.switchTab / browser.closeTab / browser.listTabs | browser.tab with `action` list/new/switch/close |

## Friction log (required — this is the point of the playground)

Keep a running log from the first tool call. Every entry answers: what did you try,
what did it cost, what broke, and what would have been cheaper? Copy verbatim error
text — paraphrase loses the signal. A "no issues" entry with no evidence is a failed entry.

Per-tool entry template (append as you go, one block per tool or per failure):

```
## tool.name — <one-line verdict>
- Goal: <what you wanted>
- Args (exact): <params you passed>
- Attempts: <n> (list each retry + why: bad param? wrong path? approval? timeout?)
- Outcome: ok / failed / worked-around
- Verbatim output/error (trim to the load-bearing lines):
  <paste>
- Workaround (if any): <what you did instead>
- Inefficiency: <extra round-trips, polling loops, manual re-reads, discovery calls,
  over-fetched context, redundant verification — with counts>
- If you polled shell.check more than once, why didn't waitForExit fit?
- If you re-read a file, why didn't offset/limit or grep scope it first?
- Suggestion: <concrete tool/prompt/docs change that would have saved the calls>
```

Also track these cross-cutting costs (they are the most valuable findings):

- Discovery: every `tool.search` query, whether it returned the tool, and what you tried before searching.
- Removed-tool muscle memory: every time you reached for `git.*`, `test.run`, `wait.*`,
  `shell.customRun*`, `file.semanticSearch`, `rule.*`, `lsp.problems*`, `skill.read/use`,
  `memory.*`, or `browser.newTab*` — what told you it was gone, and how fast was the redirect?
- Approval stalls: which `shell.run` / `runAfter` / hook writes waited on approval, and did `hail-mary`/ standing approval exist?
- Timeout handling: `shell.run` timeout adoption (partial output + background id) vs `waitForExit`
  vs `untilSuccess` — which fit which script, and where did the guidance mislead you?
- Verification tax: `lsp` open-file caveat, vitest-via-shell vs old `test.run`, `checkpoint.compare`
  index-vs-turnId confusion — what did you have to re-do?

## Final report (required at the end)

1. Coverage table: every tool in the matrix above — touched / skipped (why) / blocked (by what).
2. Top 5 friction points, ranked by wasted calls or wall time, each with the verbatim error
   and a concrete fix proposal (tool behavior, description wording, or playground fixture).
3. Inefficiency scorecard: total tool calls, retries, `tool.search` calls, `shell.check` polls
   (and how many would have vanished with `waitForExit`), file re-reads, and context.retrieve uses.
4. Removed-tool redirect grade: for each removed tool you reached for, was the failure message
   + README redirect enough to get you to the replacement in one step? If not, what was missing?
5. Fixture bugs: anything in the playground itself that is wrong or misleading (stale tool name,
   wrong param, un-runnable script, invalid notebook, dead URL) — with file:line.

## Difficulty notes (read before starting)

- Nothing here holds your hand on parameters. Tool descriptions are terse by design; when in
  doubt, `tool.search` the capability, then try the call and read the error. Log the miss.
- Error paths are mandatory, not optional: unknown ids, invalid indices, bad regexes, missing
  files, failing commands, and not-found MCP resources/prompts/skills are all rows to cover.
- Verify every mutation: `lsp` after each edit (scoped with `path` first, then workspace-wide),
  `shell.run` the linter/tests after fixes, `checkpoint.compare` before `checkpoint.revert`.
  Never edit tests to make them pass — fix the source.
- Prefer the blocking primitives: a single `shell.check waitForExit` over a poll loop; a single
  `shell.run untilSuccess` over manual retries; one `syms.context` over N grep/read round-trips.
  When you catch yourself polling or re-reading, say so in the log — that admission is data.
- `handoff` and `clarification.askUser` are dry-run only in the playground: draft the payload,
  do not actually escalate or wait on a human. Record whether the handoff bar ("two failed
  approaches → escalate") would have triggered.
