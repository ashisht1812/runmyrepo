# Contributing

Thanks for improving runmyrepo. This project is meant to be useful, understandable, and welcoming to people who just want their repos to run.

runmyrepo is currently a free, open-source project. Contributions are voluntary, and the project does not offer paid services, paid support, subscriptions, consulting, or commercial plans at this time.

## Ways To Help

- Report bugs with clear reproduction steps.
- Improve detector accuracy for a framework or ecosystem.
- Add tests for launch/setup behavior.
- Improve docs, error messages, or onboarding.
- Triage issues by reproducing them on a fresh clone.

## Local Setup

```bash
pnpm install
pnpm dev
```

## Project Structure

| Path | Purpose |
| :--- | :--- |
| `apps/desktop` | Electron app: main process, preload, React renderer |
| `packages/shared` | Models, schemas, shared launch/setup logic |
| `packages/detectors` | Project detectors for supported ecosystems |
| `tests/validation` | Larger validation harness and repo matrix |
| `docs` | Architecture and behavior specs |

## Before Opening A PR

Run:

```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

For Electron launch, setup, process, or packaging changes, also run:

```bash
pnpm smoke
```

For release-related changes, run:

```bash
pnpm package:dir
```

## Pull Request Guidelines

- Keep changes focused and easy to review.
- Explain user-visible behavior changes in the PR description.
- Add or update tests for shared launch/setup behavior.
- Document detector behavior changes in `docs/DETECTORS.md`.
- Do not commit generated output from `apps/desktop/out` or `apps/desktop/release`.
- Do not include secrets, personal project paths, private repo URLs, or local app data.

## Detector Changes

Detector updates should include:

- The ecosystem or framework being detected.
- The files or commands used as evidence.
- The launch command and expected URL/port when known.
- Cases where runmyrepo should avoid pretending a library is a runnable app.

## Code Of Conduct

By participating, you agree to follow the [Code of Conduct](CODE_OF_CONDUCT.md).
