# /speckit.implement

Execute the task list produced by `/speckit.tasks`.

## When to use

After a task list exists in `specs/<feature-slug>-tasks.md`.

## Steps

1. Read the task list, plan, spec, and constitution.
2. Work through tasks in order; mark each complete as you go.
3. Run `uv run pytest`, `uv run ruff check`, and `uv run mypy .` after each logical
   chunk of work.
4. When all tasks are checked off, verify the Definition of Done.
5. Report completion with a summary of what was built.

## Rules

- Never skip the Definition of Done checklist.
- If a blocker arises, surface it immediately rather than working around it silently.
- Do not insert unvalidated data into Supabase (P3).
