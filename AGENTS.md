## Architecture

Use only these technologies:

- Go 1.27+ (`go.mod` pins 1.27.3)
- TypeScript, Vite and Svelte 5 for the UI (`ui/`)
- Docker
- Kubernetes (API, e.g. client-go), only in `cmd/kubeswap`
- Markdown
- YAML
- Makefile
- bash

## Testing Changes

- On RSCH-IPAT-D06 there is no host `go`: run Go commands, including `make test-dev` and `make test-all`, in the `golang:1.27` container (run `docker pull golang:1.27` first when `go.mod`'s Go is newer than the cached image, because the image sets `GOTOOLCHAIN=local` and refuses to build), and run `make test-ui` and UI builds in `node:26`, per the recipe in `/opt/ai/artisanal-inference/docs/reference/llama-swap-fork-ops.md` ("There is no host Go"). Keep `simple-responder_*` out of `./build` there, because the `internal/process` ForkedGrandchild tests fail inside the container once it exists.
- Read `docs/development/testing.md` before testing changes.
- Name tests by the type under test: `TestProxy_<name>`, `TestProcessGroup_<name>`, etc.
- Check new tests quickly with `go test -v -run <new tests>`.
- After changing Go source, run `make test-dev` (short tests; its `staticcheck` step is non-fatal and silently skipped where the tool is absent, as in the `golang:1.27` container); after changing `ui/`, run `make test-ui`; before committing, run `make test-all` (race detector, `./internal/...`).
- After pushing a `gb10-*` branch, dispatch CI on it, because upstream's workflows trigger on pushes to `main` only, so a push here starts nothing: `gh workflow run "<name>" -R dpeet/llama-swap --ref <branch>` for each workflow the change touches (Go changes → `Linux CI` and `Windows CI`; `ui/` → `UI Tests`; the schema → `Validate JSON Schema`), then find each run with `gh run list -R dpeet/llama-swap -b <branch> --event workflow_dispatch` and `gh run watch <id> -R dpeet/llama-swap --exit-status`, and treat a red run as unfinished work, because Windows CI covers a platform the Linux container can't and the local suite passes regardless. Also check `gh run list -R dpeet/llama-swap --event schedule -L 10`; a red scheduled run is yours only if it is newer than the last fix and its workflow is still active (`gh workflow list --all`), because disabling a workflow doesn't erase its old failures.
- After an upstream rebase, check every newly imported `internal/process` test that expects a clean (nil) `Stop` for `CmdStop: testCmdStop` (see its comment in `process_command_test.go`), leaving tests that assert `ErrForcedKill` alone, because upstream's `killProcess` returns no error, so upstream's Windows CI never sees the fork's `ErrForcedKill` and the test arrives red on the fork's Windows CI.
- Build test binaries into `./build`.
- Run `make eval-docs-agent` only when the user asks — it scores the Help page's Docs Agent against a local model after a change to its system prompt, `docs/kb/` content, the MCP tool descriptions, or docs search ranking. See `evals/docs-agent/README.md` for the tuning loop.
- When synthetic metrics data is needed, follow `docs/development/synthetic-data.md`.

## Documentation

- When a change adds, removes, or changes the meaning of a configuration option, add or update its knowledge-base guide under `docs/kb/guides/`, not just `docs/config.example.yaml` and `config-schema.json`. Prefer extending an existing guide on the same topic over a new file for a single setting.
- Follow the frontmatter contract and writing guidelines in `docs/kb/README.md` (required `title`/`summary`/`category`, `config_keys` referencing real schema keys, keep it short, show a working config, say what goes wrong).
- Run `make test-dev` afterward, because `TestKB_FrontmatterIsValid` in `internal/docagent` checks the frontmatter and that `config_keys` resolve.

## Generated copies in docs/

- `docs/config-schema.json` and `docs/docs-agent-prompt.md` are copies of `config-schema.json` and the prompt in `ui/src/lib/prompts/docsAgent.ts`, embedded by the `docs` package for llama-swap and the public `docbot` package. After changing either original run `go generate ./docs`, because `TestDocs_GeneratedFilesAreCurrent` fails until you do.

## Development rules

- Treat comments like code: their value outweighs their maintenance cost. Avoid comments that describe the code around them.
- Before adding or changing a monitor in `internal/perf/monitor`, read `docs/development/performance-monitor.md`, because registering one spans several files its checklist names.

## Upstream servers

- Before adding or changing support for an inference server (detection, capabilities, usage extraction), read `docs/development/upstream-compat.md`.

## Tools under `cmd/`

- Before adding, changing or documenting a program under `cmd/` (or any standalone tool), read `cmd/AGENTS.md`.

## Git commits

This is a permanently divergent personal fork (`dpeet/llama-swap`, no upstream PRs or issue tracker in use), so commit straight to it.

- Run `gofmt -w <file>` on changed Go files before committing.
- Subject: `<area>: <what changed, in plain words>`, where the area is the package path or top-level dir touched (`internal/router:`, `ui:`, `docker:`; join two with a comma: `internal/server, ui:`).
- Body: why the change was needed and what it does, as paragraphs written one line each (no hard wrap), because that's how the rest of the owner's tooling renders commit text.
