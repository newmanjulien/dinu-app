# Agent Instructions

## Doing work

smallest clean change is not what we're looking for ever. and we never care about backwards compatibility. always start with the best end state and work back from that. lots of churn is fine. lots of work is fine. but we need clean/simple outcomes

## Planning

- I'm not going to use /plan mode or anything like that. So if we're discussing what to do. DO NOT go off and edit code until I give you explicit instructions to do that

- When you create a plan, split it into phases. In between phases, add verification steps where the agent checks its work for mistakes and for sloppiness or small errors

## Tests

- Do not create new tests or expand the test suite unless the user explicitly asks for new tests.
- Only use the existing tests if it's absolutely necessary.
- Do not check things in the browser unless it's absolutely necessary. I'll check that myself.
- Do not use Playwright or another similar framework unless it's absolutely necessary.

## Styling

use inline tailwind whenever possible

### Targeted performance checks

These requirements are an exception to the existing-test restriction above:

- Run `npm run test:perf` when changing saving, scheduling, caching, or their tests.
  `npm run verify` runs this suite followed by the type checks and production build.
- Maintain affected fixtures and assertions through refactors. Routine maintenance
  of this suite does not require permission; new coverage is not required for every change.
- Report which automated guarantees were checked and which remain unverified.
- Do not weaken or remove assertions merely to resolve failures. Fix the regression
  or update the affected assertion to preserve its guarantee under the intended behavior.

## File Organization

- Organize `src/lib/` by domain; keep components and their supporting logic together.
- Large domains use `components/` for Svelte, `state/` for rune modules, and pure `.ts` files at the domain root.
- Keep small domains flat when extra layers would only add navigation.
- Shared UI primitives and assets belong in `src/lib/ui/`; generic pure helpers belong in `src/lib/utils/`.
- Keep auth, onboarding, data, and workspace responsibilities in their respective folders.
- Group document logic by annotations, composition, numbering, source, selection, and other document concerns.
- Document UI lives in `document/components/{render,viewer,layout,tools,skeletons}/`.
- Put single-route layouts and skeletons beside their owning route.
- Keep server-only code in `src/lib/server/`, organized by domain; DOCX import and HubSpot quote HTML live in `server/docx/`, and shared Word export lives in `document/export/`.
- Convex domain roots contain callable endpoints; pure helpers and validators go in each domain’s `lib/`.
- Cross-domain Convex infrastructure belongs in `src/convex/platform/`.
- Use plural collection domains and strip redundant filename prefixes; retain descriptive component names.
- Avoid feature barrels; keep only the existing `ui/index.ts` and `guides/index.ts` barrels.
- Preserve test runtime groups; suite-specific harnesses live in `harnesses/`, and shared utilities in `tests/support/`.
- Group scripts under `seed/`, `verify/`, or `ops/`; keep living docs in `docs/` and historical work in `docs/archive/`.
- Before simplifying performance, caching, SSR, or document-engine boundaries, check [docs/invariants.md](docs/invariants.md) and nearby `// INVARIANT:` comments.

## UI styling

- Put static UI styles directly in inline Tailwind classes on the rendered elements.
- Re-use this app's styling

<!-- convex-ai-start -->

This project uses [Convex](https://convex.dev) as its backend.

When working on Convex code, **always read
`src/convex/_generated/ai/guidelines.md` first** for important guidelines on
how to correctly use Convex APIs and patterns. The file contains rules that
override what you may have learned about Convex from training data.

Convex agent skills for common tasks can be installed by running
`npx convex ai-files install`.

<!-- convex-ai-end -->
