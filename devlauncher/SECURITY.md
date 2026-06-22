# Security Policy

## Supported Versions

Security fixes target the latest published version of runmyrepo.

## Reporting a Vulnerability

Please report security issues privately through GitHub Security Advisories for this repository when available. If private advisories are unavailable, contact the maintainer through GitHub and ask for a private reporting channel before sharing exploitable details.

Do not include exploitable details in public issues, discussions, or pull requests.

Include:

- Affected version or commit
- Steps to reproduce
- Impact and expected behavior
- Any relevant logs or screenshots

The maintainer will acknowledge reports as soon as possible and coordinate a fix before public disclosure.

## Scope

Security-sensitive areas include:

- Launching and stopping local processes
- Opening external URLs
- Reading project files and `.env.example` files
- SQLite app data under the user profile
- Clone and GitHub metadata flows

## Privacy

For local data and network behavior, see [docs/PRIVACY.md](docs/PRIVACY.md).
