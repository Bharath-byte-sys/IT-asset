# Stale TypeScript files (archived 2026-12-02 during the new-laptop restore)

These 90 `.ts`/`.tsx` files were present in the OneDrive recovery but were never tracked by git.
The project was converted to JavaScript (see docs/javascript-conversion.md: "Remaining project
.ts/.tsx files: None"), and every file here except `frontend/src/types/auth.ts` (types only) has a
current `.js`/`.jsx` counterpart. No JavaScript file imported any of them.

They were moved here, not deleted, because their presence broke tooling: Vitest selected
`frontend/vite.config.ts` and ran 3 outdated `.tsx` tests instead of the 15 current `.jsx` tests,
and Playwright could select `playwright.config.ts` / `playwright.ui-qa.config.ts`.
Paths below this folder mirror their original locations. Restore one with a plain move if needed.
