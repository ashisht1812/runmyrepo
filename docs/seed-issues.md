# Seed issues (copy into GitHub)

`gh` CLI is not required: open **Issues → New issue** and paste each block, or use **Transfer issue** from a private notes doc.

---

## Title: Improve Docker-based project detection and run path

**Body:**

Many repos use Docker Compose as the primary way to run. We should better detect `docker-compose.yml` / `compose.yaml`, surface a clear “run via Docker” path, and avoid false positives when Docker is optional.

**Labels (suggestion):** enhancement, detectors

---

## Title: Stronger setup detection for Python (venv, poetry, uv)

**Body:**

Python projects vary widely (requirements.txt, Poetry, uv, conda). Improve detector coverage and setup steps so common layouts work without manual tweaking.

**Labels:** enhancement, setup

---

## Title: Clearer errors and flow for private GitHub repos

**Body:**

Today private repos need auth. Improve UX: explain GitHub token / SSH early, link to token creation, and avoid generic clone failures.

**Labels:** enhancement, ux

---

## Title: UI polish for setup pipeline (progress, retries, cancel)

**Body:**

Long installs feel stuck without feedback. Add clearer phases, optional cancel, and compact error surfaces for multi-step setup.

**Labels:** enhancement, ui

---

## Title: Edge cases for monorepos (workspace root, multiple apps)

**Body:**

Monorepos often have multiple runnable packages. Improve choosing the right workspace member and documenting ambiguity in the UI.

**Labels:** enhancement, detectors

---

## Title: Document “hard repo” goals and acceptance tests

**Body:**

Define a small public set of repos that are notoriously annoying to run; track pass/partial/fail over time so improvements are measurable.

**Labels:** documentation, good first issue

---

## Title: Reduce GitHub API rate-limit friction (token onboarding)

**Body:**

Unauthenticated metadata hits limits quickly. Improve in-app or README onboarding for `GITHUB_TOKEN` / `GH_TOKEN` and surface rate-limit errors with a direct fix.

**Labels:** enhancement, documentation
