# Releasing runmyrepo (maintainer notes)

## 1. Bump the version

Update `version` in `devlauncher/apps/desktop/package.json`. The packaged app
reports this via `app.getVersion()`, and the in-app update check compares
against the latest GitHub release tag.

## 2. Build the installer

From `devlauncher/`:

```bash
pnpm package
```

The NSIS installer lands in `devlauncher/apps/desktop/release/` as
`runmyrepo-Setup-<version>.exe`. For a faster unpacked build to smoke-test:
`pnpm package:dir` from `apps/desktop` → `release/win-unpacked/`.

**Smoke-test the actual installer on a real machine before publishing** —
install it, run it, paste a repo URL, uninstall. Packaged builds fail in ways
dev builds don't (native module paths especially).

## 3. Publish the GitHub release

1. Compute the checksum: `Get-FileHash release/runmyrepo-Setup-<version>.exe -Algorithm SHA256`
2. Create the release at [Releases](https://github.com/ashisht1812/runmyrepo/releases),
   tag `v<version>` (e.g. `v0.1.0`), attach the `.exe`, and paste the SHA256
   into the release notes.

The in-app **Check for updates** button reads `releases/latest`, so publishing
the release activates update notifications for existing installs.

## 4. Update the website download link

The landing page (source: [run-it-now](https://github.com/ashisht1812/run-it-now))
should point at the latest asset by exact filename:

```
https://github.com/ashisht1812/runmyrepo/releases/latest/download/runmyrepo-Setup-<version>.exe
```

Update the version segment whenever a new installer ships. (The correct owner
is `ashisht1812` — older notes sometimes used a wrong org name.)
