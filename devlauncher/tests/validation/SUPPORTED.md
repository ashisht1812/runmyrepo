# RunMyRepo — validation coverage (stress matrix)

This file summarizes **what the automated validation worker is designed to prove** after the strict launch verifier shipped in 2026-04.

The **`repos-matrix.json`** stress set is split by tier prefix:

| Prefix | Intended coverage |
|--------|-------------------|
| `D-node-web` | Next/Astro/Remix/Vite/SvelteKit/Nuxt + Nx/Turborepo exemplars + bun/turbo (OpenCut) |
| `D-node-desktop` | Electron + Tauri-adjacent repos (`runtimeModeHint: process` where applicable) |
| `D-python` | FastAPI/Flask/Django/Streamlit/Gradio/Poetry tool |
| `D-java` | Spring / Quarkus / Micronaut / Ktor |
| `D-go` | Gin/Fiber/Echo/Chi + sample app |
| `D-rust` | Axum/Actix/Rocket + CLI (ripgrep) |
| `D-dotnet` | ASP.NET + WPF/WinForms source (process-class) |
| `D-ruby` | Rails tutorial / Sinatra / Hanami / Rack |
| `D-php` | Laravel / Symfony demo / Slim / Bagisto |
| `D-flutter` | Official samples/gallery/codelabs |
| `D-docker` | Compose-heavy apps |
| `D-library` | Framework sources (classification-only) |
| `D-edge` | fake-repo + awesome list |

## Verifier modes (`worker.ts`)

| Mode | When | Proof |
|------|------|--------|
| `http` | `inferLaunchRuntimeMode` → `http` (typical web stacks) | **Strict HTTP**: status must be in the acceptable set (stricter than the app, which treats any status below 500 as running; 404 passes only for Flask), response body non-empty, redirects followed. |
| `window` | `process` on **Windows** (Electron/Tauri/WPF-style) | **HWND**: BFS over child PIDs from `Win32_Process` until `MainWindowHandle != 0`. |
| `stdout` / `task` | `task` runtime (CLI, Flutter tooling, etc.) | Log tail matches readiness regex **or** strict HTTP fallback if probe URLs exist. |

Non-Windows **process** mode falls back to strict HTTP only (no HWND API in this harness).

## Ecosystems in `repos-matrix.json`

Each row may set `ecosystem` and `sizeHint` for reporting. Detectors and setup steps remain authoritative for **what actually runs**; these fields are for KPI rollups only.

## Marketing alignment

- **Showcase** rows (`showcase: true`) still represent the “HTTP 2xx without secrets” cohort in `results.md`.
- **Strict launch verified** counts (see `runner.ts` KPI) replace the legacy “any status from `fetch`” behavior that treated HTTP 500 as success.
