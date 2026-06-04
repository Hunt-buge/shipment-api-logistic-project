# Branching & protection model

This repo uses three long-lived branches, promoted in one direction:

```
dev  ──►  staging  ──►  main
```

| Branch    | Direct push | Protection                                     | Role                          |
| --------- | ----------- | ---------------------------------------------- | ----------------------------- |
| `dev`     | ✅ yes      | no delete, no force                            | active work + first testing   |
| `staging` | ✅ yes      | no delete, no force                            | pre-prod validation by others |
| `main`    | ❌ no       | PR required (0 reviewers), no delete, no force | stable / production           |

## Promotion flow

1. **Work on `dev`.** Commit and push directly to `dev`. Test there.
2. **`dev` good → `staging`.** Merge `dev` into `staging`, push `staging`.
   Someone else validates on `staging`.
3. **`staging` good → `main`.** Open a Pull Request from `staging` into
   `main` and merge it. Direct pushes to `main` are rejected by branch
   protection — the PR is the only path in.

Changes only ever move **upward** (`dev` → `staging` → `main`); nothing is
committed directly to `main`.

## Notes

- `staging` and `dev` are protected from deletion, so the `staging`→`main`
  PR head branch survives the merge even though the repo auto-deletes
  merged PR branches.
- Keep the three branches reconciled from a shared base so promotions stay
  clean fast-forwards/merges.

_Promotion model adopted 2026-05-18._
