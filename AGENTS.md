# Sidecar Studio (`antigravity-sidecar-studio`) — Maintainer Guide

- **Reuse First**: Before adding helpers or rules, search `sidecars/studio/lib/` and `sidecars/studio/public/shared.js`.
- **Rule Boundary**: Keep maintainer rules in this root `AGENTS.md` (excluded from release zips); keep end-user runtime rules only in `rules/AGENTS.md` (globally injected).
- **Verification**: Run `npm --prefix sidecars/studio test` (self-tests + repo guards) and `npm --prefix sidecars/studio run test:prop`.
- **Release**: Run `node scripts/release.mjs <x.y.z> --dry-run --notes-file <path>`, then without `--dry-run`. Use local Git identity `Lu0H1N <128958606+burnerous@users.noreply.github.com>` and set `HTTP_PROXY` / `HTTPS_PROXY` to `http://127.0.0.1:7897` when pushing or invoking `gh`.
