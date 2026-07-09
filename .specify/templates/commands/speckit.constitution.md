# /speckit.constitution

Update the project constitution at `.specify/memory/constitution.md`.

## When to use

- Establishing the constitution for the first time
- Adding, removing, or redefining a principle
- Updating governance rules or technology constraints

## Steps

1. Load `.specify/memory/constitution.md` and identify all placeholder tokens.
2. Collect concrete values from user input or repo context.
3. Draft updated constitution; no bracket tokens may remain unexplained.
4. Propagate changes to templates: spec, plan, tasks, and command stubs.
5. Prepend Sync Impact Report as an HTML comment.
6. Validate: no dangling tokens, ISO dates, declarative principles.
7. Write the file and output a summary with version bump rationale.

## Versioning rules

- MAJOR: principle removed or redefined incompatibly
- MINOR: new principle or section added
- PATCH: wording / clarification only
