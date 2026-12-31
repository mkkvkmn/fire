# Checklist: maintainability

Last reviewed: 2026-12-30
Refresh after: 2027-06-30

Can a new contributor, or the owner a year from now, change fire safely? Is the code clean and as small as the job allows?

## Research

When the checklist is stale, read these primary sources and note what changed:

- The typescript-eslint docs on supported TypeScript versions: `front/lint/` exists only because it needs the TypeScript 5 compiler API.
- The support pages (end-of-life dates) of Node.js, ESLint and Vite, and the migration guides for the major versions in `front/package.json`.
- Google Engineering Practices on complexity in code review.

## Live checks (run every time)

- `npm run check` and `npm run build` from the repo root. Record the results and the warnings.
- `npm outdated` in the repo root and in `front/lint/`. Write the end-of-life date of the Node version in `.github/workflows/` and of the ESLint and Vite versions in use. Past it, or under 4 months left, is a finding.
- Unused code: for each `export` in `front/src`, list the files that use it. No user: dead. Only its own file: drop the `export`. Only tests: dead, unless it checks real behaviour. Do the same for text keys (`front/src/ui/texts.ts`), CSS classes (`front/src/style.css`) and packages. Check each hit by hand: some names are built from parts.
- Size: `find front/src -name "*.ts" ! -name "*.test.ts" | xargs wc -l | sort -n | tail`. Compare the total with the last log: what grew, and why?
- List the source files in `front/src/engine/`, `front/src/project/`, `front/src/storage/`, `front/src/analytics/` and `front/src/app/` that no test imports.

## Areas

### Structure

- The layers in `front/AGENTS.md` hold: `front/src/engine/` has no DOM, storage or I/O; `front/src/project/` has no DOM; screens do not reach into storage directly.
- One source of truth: one class list (`front/src/ui/classification.ts`), one number parser (`front/src/ui/numberField.ts`), one date parser (`front/src/engine/dates.ts`).
- Files over about 1000 lines: pure logic is in a model with tests, as in `front/src/screens/settings/model.ts`.

### Clean code and over-engineering

Read the five largest files and the code added since the last audit; sample the rest. Look for:

- An abstraction with one user: an interface, class or generic type with one implementation, a one-call helper that hides more than it explains.
- An option nobody sets: a parameter that always gets the same value, a flag with one state.
- A layer that only passes through. A shared function that grew flags for its callers: put it back into each caller, delete what that caller does not use, then share what is still the same.
- The same logic twice, also in other words. Copies that change for different reasons may stay.
- Code for a finished migration or a removed feature. Prove it: users can still have old project files and v2 folders (`front/src/storage/schema.ts`, `front/src/engine/legacy/`).
- Defensive code for a case that cannot happen: a check that the types rule out, a fallback nothing reaches. Keep the checks on data from outside (files, stored values, browser APIs).
- A comment that repeats the code or is no longer true.
- A function or file that does more than one thing: name the jobs it mixes, size alone is not a finding. A name that misleads, or two words for one thing.
- A dependency that a few own lines would replace.

Each finding quotes `file:line`, shows who uses the code (the search and its result) and names the simpler form: what goes, what stays, about how many lines less, and the test that proves the same behaviour. If there is no such test, the fix starts with it.

The fix leaves less code or fewer concepts. A "cleanup" that adds a class, layer, option or file for one use is over-engineering too: never recommend it, and report one that was made.

### Tests

- For five tests, break the tested line in a scratchpad copy. Report a test that still passes, and one that checks only what its own mock returns.
- The engine is covered by step tests and by parity over `front/fixtures/v2`. Each storage migration (`front/src/storage/schema.ts`) has a test that opens a file of the old version.

### Types and docs

- List the `any`, `as` casts, non-null assertions and `eslint-disable` in `front/src` that hide a real case.
- `AGENTS.md` (repo root), `front/AGENTS.md`, `readme.md` (repo root) and `ship/README.md` match the code: commands, paths, limits, the security policy text. The header comment of each source file is still true.

## Severity guide

- **Critical**: `npm run check` or the build fails on a clean checkout, or CI no longer runs a gate it claims to run.
- **High**: a core module (engine, storage, migrations) has no tests for a behaviour that can lose or corrupt data, or a broken layer rule blocks testing.
- **Medium**: duplicated logic that has drifted, a large file that mixes logic and DOM with no tests, over-engineering that caused a defect or slows every change near it, a tool past its end of life, docs that give a wrong command or path.
- **Low**: every other simplification (it still gets fixed), dead code, a stale comment, a major version behind. Taste alone is never above Low.
