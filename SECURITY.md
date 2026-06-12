# Security Policy

## Supported versions

Only the latest release of runmyrepo receives security fixes.

## Reporting a vulnerability

Please **do not** open a public issue for security problems. Instead, report
them privately via [GitHub Security Advisories](https://github.com/ashisht1812/runmyrepo/security/advisories/new)
or email **ashish.thorat.in@gmail.com**.

Include steps to reproduce and the version you tested. You should receive a
response within a few days.

## Scope notes

runmyrepo is a local desktop tool that, by design, runs install and launch
commands (e.g. `npm install`, `pnpm dev`) for repositories **you choose to
clone or scan**. Running an untrusted repository's scripts is equivalent to
running untrusted code — review what you clone. Reports about that inherent
behavior are out of scope; sandbox escapes, command injection beyond the
project's own scripts, or IPC abuse from the renderer are in scope.
