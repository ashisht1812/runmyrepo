# Privacy

runmyrepo is designed as a local-first developer tool.

## What The App Reads

runmyrepo reads files under scan roots that you choose. It looks for project metadata such as:

- `package.json`, lockfiles, workspace files, and framework config
- `pyproject.toml`, `requirements.txt`, `Cargo.toml`, `go.mod`, `.csproj`, and similar ecosystem files
- README files for launch hints
- `.env.example` and related example files for setup guidance

It should not require scanning your whole drive. Use specific project folders such as `E:\Projects`.

## What The App Stores

runmyrepo stores local app data on your machine, including:

- Scan roots and settings
- Project inventory metadata
- Launch profiles and run history
- Setup analysis and cache entries

On Windows, app data is stored under the user profile through Electron's app data path.

## Network Access

runmyrepo may access the network when you:

- Preview or clone a GitHub repository
- Check for updates
- Run a project whose own commands access the network

The app does not include analytics or telemetry in this repository.

## Local Processes

When you launch a project, runmyrepo starts local development commands on your machine. Those commands are the project's own scripts and may read files, open ports, or access the network according to that project's behavior.

Review unfamiliar repositories before running setup or launch commands.

## Sensitive Files

Do not share logs or screenshots that include secrets, private repository URLs, access tokens, or real `.env` values. Prefer `.env.example` when reporting issues.
