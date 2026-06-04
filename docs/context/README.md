# Shanoo Context Layer

This directory is a reasoning layer for the current workspace, not a code map.

Use it to answer questions like:

- Which part of the system is authoritative?
- What business rules are safe to rely on?
- What must clients not infer on their own?

Rules for using this layer:

- Treat each file as independently replaceable.
- Prefer current code over older docs if they conflict.
- If a rule is unclear, keep it unknown rather than filling the gap.
- Do not use this directory as an endpoint catalog or implementation walkthrough.

Current file set:

- `source-of-truth.md` — where authoritative decisions live and how to reason safely.
- `product-surfaces.md` — what each repo is responsible for.
- `account-context.md` — how identity and active account context differ.
- `capabilities.md` — what capability flags mean and what they do not mean.
- `shipment-custody.md` — how shipment state and physical custody must be reasoned about.
- `shipment-ownership.md` — how owner, fulfillment, and operator fields are meant to behave.
- `authorization-and-visibility.md` — what clients may show versus what the backend may allow.
- `change-discipline.md` — change rules that keep behavior and documentation aligned.
