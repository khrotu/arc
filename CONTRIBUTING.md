# Contributing to Arc

Thank you for your interest in contributing to Arc. There are many ways to contribute, beyond writing code. Please read the relevant section below before making a contribution. It will make it easier for maintainers and smooth out the experience for everyone.

## Contents

* [Ways to Contribute](#ways-to-contribute)
* [Project Layout](#project-layout)
* [Getting Started](#getting-started)
* [Building and Running](#building-and-running)
* [Tests](#tests)
* [Style and Lint](#style-and-lint)
* [Submitting Changes](#submitting-changes)
* [Thank You](#thank-you)

## Ways to Contribute

* Report a bug. Please search the existing issues first. If you cannot find an issue that describes your problem, open a new one with a clear title, steps to reproduce, and what you expected to happen.
* Suggest an enhancement. Please be as detailed as possible and explain why the change would help.
* Improve the documentation.
* Write code to fix an issue. If the change is more than a typo, please open an issue first so we can discuss it.
* Ask a question. If you have a question about the source, please open an issue rather than guessing.

## Project Layout

```text
packages/
  host/          @arc/host: backend engine
  arc/           arc-code: extension (host integration + webview UI)
    webview-ui/  sidebar and fullscreen chat UI (Preact, esbuild)
```

## Getting Started

You will need:

* Node.js `>=18.18.0` (use `>=20` to build the extension)
* pnpm 11 (run `corepack enable` to install it)
* VS Code `^1.95.0` to run the Extension Development Host

Next, clone the repository and install its dependencies:

```sh
git clone https://github.com/khrotu/arc.git
cd arc
pnpm install
```

## Building and Running

```sh
pnpm build      # build all packages
pnpm build:ext  # build the host and the extension
pnpm watch      # rebuild on change
```

The webview UI source is in `packages/arc/webview-ui/src`, which does not have a separate package. Building the extension bundles it into `dist/webview.js` and `dist/styles.css`.

To run Arc from source:

1. Run `pnpm build:ext`.
2. Press F5 in VS Code to launch `Run Arc Extension`, which opens the Extension Development Host with `playground/` as the workspace.

To build a VSIX package, run from the repository root (this outputs `packages/arc/arc-code-<version>.vsix`):

```sh
pnpm package
```

## Tests

```sh
pnpm test                         # run the full suite
pnpm --filter @arc/host test      # run engine tests only
```

* Vitest skips browser tests in `browser-tabs.test.ts` when the Playwright Chromium download is not installed.
* Please add a test with your change where practical:
  * Engine tests are in `packages/host/test/`.
  * Extension tests are in `packages/arc/test/`.
  * Webview tests are in `packages/arc/webview-ui/test/`.

## Style and Lint

* Run `pnpm lint` before committing to check your changes against `eslint.config.mjs`.
* This project uses two-space indentation. Please avoid `any` or `ts-` comments unless you genuinely have to use them.
* Line endings are normalized by `.gitattributes`: use LF for all files except `.ps1` scripts, which should use CRLF.

## Submitting Changes

* Set `dev` (not `main`) as the base branch for pull requests. Maintainers merge `dev` into `main` as one versioned squash commit.
* Please leave version fields and version references as is. Maintainers handle version bumps.
* Format commit messages using [Conventional Commits](https://www.conventionalcommits.org/) (`feat:`, `fix:`, `chore:`, `docs:`, `refactor:`), for example:
  * `feat: add refresh token rotation`
  * `fix: handle null response from /v2/users`
* Keep the first line under 72 characters, and explain the reason for the change in the body when it isn't obvious.

Before you open a pull request, please check:

* [ ] `pnpm test` passes
* [ ] `pnpm build:ext` completes without errors
* [ ] `pnpm lint` passes
* [ ] I have added a test where practical

## Thank You

Your contributions to open source, large or small, make great projects like this possible. Thank you for taking the time to contribute.
