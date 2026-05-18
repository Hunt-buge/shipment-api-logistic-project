# Branching & protection model

This repo uses three long-lived branches:

| Branch    | Direct push | Protection                              |
|-----------|-------------|------------------------------------------|
| `main`    | ❌ no       | PR required (0 reviewers), no delete, no force |
| `staging` | ✅ yes      | no delete, no force                      |
| `dev`     | ✅ yes      | no delete, no force                      |

## Flow

- Feature work branches off `main`.
- Land changes on `main` **only via a Pull Request** — direct pushes are
  rejected by branch protection.
- `staging` and `dev` accept direct pushes for integration testing.
- Merged PR head branches are auto-deleted (repo setting).

_First introduced via the PR-flow test on 2026-05-18._
