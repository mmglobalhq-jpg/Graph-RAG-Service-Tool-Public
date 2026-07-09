# /speckit.tasks

Break an approved plan into discrete, trackable tasks.

## When to use

After `/speckit.plan` produces an Approved plan.

## Steps

1. Read the plan and constitution.
2. Copy `.specify/templates/tasks-template.md` to `specs/<feature-slug>-tasks.md`.
3. Decompose each plan phase into atomic tasks.
4. Tag each task with the principle(s) it serves (P1–P5).
5. Ensure testing tasks cover both happy path and escalation path.

## Rules

- Every task MUST be independently completable and verifiable.
- Testing tasks are non-optional.
