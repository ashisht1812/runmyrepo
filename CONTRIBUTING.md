# Contributing to runmyrepo

Thanks for your interest in contributing!

## How to contribute

1. **Fork** the repository
2. **Create a branch** for your change (`git checkout -b my-feature`)
3. **Make your changes** and test them locally
4. **Commit** with a clear message (`git commit -m "feat: add X"`)
5. **Push** to your fork (`git push origin my-feature`)
6. **Open a Pull Request** against `main`

## Development setup

The runnable app is in **`devlauncher/`** (legacy directory name in this repo; see the main README). From the repository root:

```bash
cd devlauncher
pnpm install
pnpm dev
```

Requires Node.js 18+ and pnpm 9.

## What makes a good contribution

- Add support for new tech stacks (detectors)
- Improve detection accuracy
- Fix edge cases in setup analysis
- Improve UI/UX
- Write or improve documentation

## Code style

- TypeScript throughout
- Prefer `type` over `interface`
- Keep functions small and testable
- No unnecessary comments; use clear naming instead

## Reporting bugs

Open an issue with:

- Steps to reproduce
- Expected vs actual behavior
- OS and Node.js version

## License

By contributing, you agree that your contributions will be licensed under the MIT License.
