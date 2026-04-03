# Detectors (overview)

runmyrepo **does not** treat every folder as the same kind of app. At each project root we compute a **file signature** (manifests, lockfiles, compose, etc.), then run an **ordered list of detectors** — **first match wins**.

## Quick facts

- **Order:** Node → Flutter → Python → Java → Go → Rust → .NET → Ruby → PHP → Docker (`packages/detectors/src/index.ts`).
- **Output:** A `ProjectType`, optional framework/language, and **suggested launch profiles** (command, args, expected ports/URLs).
- **Special cases:** Flutter/React Native platform subfolders (`android`, `ios`, …) are folded into the parent project. Docker is skipped when stronger manifests exist in the same folder (see guard rules in `docker-detector.ts`).
- **Node:** Optional **README cross-check** lowers confidence when the repo looks like a **library** whose README emphasizes tests over a dev server — we don’t pretend there is localhost when there isn’t.

## Full specification

**[DETECTORS.md](./DETECTORS.md)** — every root signal, every `ProjectType`, monorepo scan notes, Node README rules, and examples.

Use that file when changing detection behavior or updating tests.
