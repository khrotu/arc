# Demo Skill - Arc Playground Conventions

This skill teaches conventions for working in the Arc Agent Playground.

## File naming

- TypeScript files go in `src/`, PowerShell scripts in `scripts/`, data in `data/`
- Generated files go in `data/` with descriptive names like `output.txt` or `generated.txt`

## Edit conventions

- Use `file.edit` with a SEARCH/REPLACE block for in-place changes, `file.write` for new files
- Always pass `runAfter` (e.g. `pwsh scripts/build.ps1`) or run validation afterward: `pwsh scripts/build.ps1` and `pwsh scripts/lint.ps1`
- Check for `REPLACE_ME` sentinels with `file.grep` before finalizing
- Verify with `lsp` scoped to the file (`path="src/index.ts"`), then workspace-wide
- There is no `test.run` tool - run vitest via `shell.run` (`npx vitest run test/example.test.ts`)

## Shell conventions

- PowerShell scripts use `pwsh` as the shell command
- Prefer one `shell.check` with `waitForExit: true` over polling loops
- Prefer `shell.run` with `untilSuccess: true` over manual retries
- Interactive scripts need stdin via `shell.write` (`inputEscaped` for `\n` / `\u0003`); stop servers with `shell.kill`
- There are no `shell.customRun*` tools - chain `shell.run` calls or write a script
- There are no `git.*` or `wait.*` tools - use `shell.run` for git CLI and condition waits

## Search conventions

- `syms.context` is whole-token symbol search (replaces the removed `file.semanticSearch`); paths, typos, and prose do NOT match - use `file.grep` for those
- One `syms.context` call beats N grep/read round-trips; log the call-count difference

## Memory / skill conventions

- Skills load via `skill` with `name` (no `skill.read` / `skill.use`)
- Memory is one `memory` tool with `action="list|add|edit|delete|note"` (no `memory.*` sub-tools)
- Rules in `.arc/rules/` have no tool - read them with `file.read` / `file.glob`

## Browser conventions

- Tabs are managed with `browser.tab` (`action="list|new|switch|close"` - no `browser.newTab*` tools)
- Intercept with `browser.intercept`, restore with `browser.unintercept`
- Compare `browser.readDom` vs `browser.readPage` and log which answered faster
