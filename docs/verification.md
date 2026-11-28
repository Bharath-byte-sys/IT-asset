# BUH and Employee Code visibility verification — 2026-11-21

Implementation and automated verification are complete. The private Admin
password change, confirmation of normal browser login, and final checks in that
real session remain pending. The user explicitly selected **Not yet — keep
development authentication enabled**. No password was reset and no development
authentication flag was disabled.

## Cause and authentication change

Development Preview deliberately strips `employees.employee_code`, linked
Head Employee Codes, and BUH Codes that equal Employee Codes before sending
directory responses. React displays "Hidden in preview" for the missing values.
The normal authorized Admin serialization already maps `buh_master.buh_code`
and `employees.employee_code` directly from MySQL. No hardcoded codes were added.

The live read-only account audit found the Admin account still requires password
change, its temporary credential is expired, and its stored Argon2 password
matches its Employee Code. All nine local accounts remain temporary at the
initial audit. This is not evidence of a successful permanent Admin login.

When both Preview and expired-password recovery are enabled, Preview previously
took priority. The new **Set my permanent password** checkbox sends
`purpose: "password-change"` to the existing login endpoint. The controller
skips Preview for that request and uses the existing restricted password-change
process. CSRF, stored-password verification, active-account checks, expiry,
private-manifest approval and direct-loopback recovery restrictions still apply.
Preview tokens themselves still cannot change passwords or mutate Organization.

The backend now applies code protection to normal Admin directory responses as
well while development Employee Code authentication is enabled. This includes
read, detail, nested BUH/Head fields, and mutation responses. The API reports
`employeeCodesHidden` for login and session restoration; React explains the
protection and limits code search while it applies. Existing Admin role and
`employees.view` permission requirements remain in force.

## Private browser steps still required

1. Open http://127.0.0.1:5173/login. Sign out first if Development Preview is open.
2. Enter your official Admin email and current temporary password privately.
   Select **Set my permanent password**, then **Login**.
3. Enter and confirm a private password of 15–256 characters different from your
   Employee Code. The existing process stores an Argon2 hash, clears the temporary
   password state, revokes that account's sessions, and returns to login.
4. Leave the setup checkbox unchecked, sign in with the new password, and refresh
   the Admin dashboard. Confirm that Development Preview is absent. Do not send
   the private password in chat.
5. Only after the user confirms that normal login and refresh work, change these
   three lines in `backend/.env` and restart the backend:

   ```dotenv
   AUTH_LOCAL_EMPLOYEE_CODE_PASSWORDS=false
   AUTH_LOCAL_EXPIRED_PASSWORD_RECOVERY=false
   AUTH_DEV_EMPLOYEE_CODE_DIRECT_LOGIN=false
   ```

Keep `AUTH_ENABLED=true` and `VITE_AUTH_MODE=api`. All three development flags
are currently unchanged at `true`. Other temporary accounts will need their own
private password setup or the existing approved recovery workflow once the flags
are disabled.

After disabling them, verify the BUH and Employees pages in the real normal Admin
session: seven actual BUH Codes and all 126 Employee Codes, existing linked names,
search/filters/drilldowns, and visibility after refresh. These real-session
checks have **not** been claimed as passed.

## Actual verification results

| Check | Result |
| --- | --- |
| Backend `npm test` | 87 passed, 0 failed |
| Frontend `npm test` | 44 passed, 0 failed |
| Frontend `npm run build` | Passed |
| Frontend `npm run test:directories` | 4 passed, 0 failed; isolated synthetic API/session fixtures |
| Normal Admin browser fixture, 1440px and 375px | Seven synthetic BUH Codes and 126 synthetic Employee Codes; Head names and employment Divisions, Employee BUH/Division/Department names, status filter, code search, cascaded filters, drilldowns, refresh, and dark/light theme passed |
| Protected browser fixtures | Preview and permanent Admin with development passwords enabled keep all fixture codes hidden, including after refresh |
| MySQL source vs repository/controller, with visibility enabled internally | All 7 actual BUH Codes and all 126 actual Employee Codes matched source columns in memory; no actual code values were printed or sent to a browser |
| MySQL linked Head data | All 7 linked Head identities, names, and department-linked Division names matched |
| MySQL Employee relationships | All 126 Employee names and existing Division/Department/BUH links matched |
| MySQL filtering and search | All 54 BUH/Division/Department filter groups matched source relationships; Employee Code and name search matched direct SQL |
| MySQL protected serialization | Preview and development-password policy each removed 126 Employee Codes, 7 credential-valued BUH Codes, and linked Head Codes while preserving names and relationships |
| Live unauthenticated API | `GET /api/v1/org/buh` and `GET /api/v1/employees` returned 401 |
| Backend authorization fixtures | Wrong roles and missing grants return 403; Preview writes and password changes are denied; setup requires CSRF and cannot bypass disabled expired recovery |
| Real private Admin password change/login | Pending user action and confirmation |
| Real normal Admin directory/refresh verification | Pending user confirmation, then disabling development authentication |

The first desktop browser run failed because its next filter action happened
before the previous search reset had committed. The test now waits for the
observable URL, search field and row count changes; the full four-test rerun passed.
No application filter change was needed.

The first read-only comparison also assumed protected and unprotected BUH rows
would have identical order; masked codes change sort order. The completed
comparison matches records by database ID. All values and relationships matched.

SHA-256 digests of every row of `buh_master`, `divisions`, `departments` and
`employees` were identical before and after implementation and verification:

- 7 BUHs and 7 Head assignments preserved.
- 12 Divisions and 5 BUH ownership links preserved.
- All 35 Department relationships preserved.
- All 126 Employees preserved. The existing 125 linked Employee Department
  assignments and one unassigned Employee were left unchanged.

The automated backend tests use isolated services; tests that inspect migration
definitions do not execute migrations. No migrations, new tables/columns,
Organization data changes, real password resets, Git commits or GitHub pushes
were performed. Generated build/test artifacts contain synthetic browser data.

## Files changed

- `backend/src/modules/auth/auth.validation.js`
- `backend/src/modules/auth/auth.controller.js`
- `backend/src/modules/auth/auth.runtime.js`
- `backend/src/middleware/authenticate.js`
- `backend/src/modules/organization/organization.controller.js`
- `backend/src/modules/organization/organization.service.js`
- `frontend/src/components/LoginCard.jsx`
- `frontend/src/modules/auth/DevelopmentPreviewNotice.jsx`
- `frontend/src/styles/login.css`
- `frontend/src/modules/admin/organization/organizationPages.js`
- `frontend/src/modules/admin/organization/OrganizationPage.jsx`
- `frontend/src/modules/admin/organization/BuhDetails.jsx`
- `backend/tests/auth-api.test.js`
- `backend/tests/organization-api.test.js`
- `backend/tests/scaffold.test.js`
- `frontend/tests/auth-api.test.jsx`
- `backend/README.md`
- `frontend/playwright.directory.config.js`
- `frontend/package.json`
- `frontend/tests/directory-e2e/visibility.spec.js`
- `docs/verification.md` — this report (earlier verification history follows).

---


# Delivery and verification

This is a historical record from before the JavaScript conversion. Current commands,
file names, and verification results are in [the conversion report](javascript-conversion.md).

Verified on 17 November 2026. The workspace was empty before implementation.
All listed source/configuration files were created for this task. No existing
backend, unrelated code or environment files were overwritten.

## Executed checks

| Area | Command/check | Result |
| --- | --- | --- |
| Frontend | npm run typecheck (also run inside build) | Passed |
| Frontend | npm test | 6 tests passed |
| Frontend | npm run build | Passed; production output in frontend/dist |
| Browser | npm run test:e2e | 6 Chrome tests passed |
| Backend | npm run typecheck | Passed |
| Backend | npm test | 4 tests passed without a server or database |
| Backend | npm run build | Passed |
| Configuration | Existence, blank credentials, safe frontend settings and empty migration/seed directories | Passed; environment values were not printed |

Browser checks covered 1440, 1024, 768 and 375 pixel widths, readable branding,
six circular badges, no detected horizontal overflow, clipping or element
overlap, root redirect, required/email validation, visibility toggle, Enter
submission, loading, password clearing and staying on /login. The reset dialog
was checked for validation, preview feedback, focus placement, Tab/Shift+Tab
wrapping, Escape, close button and returning focus to the trigger.

Mock submissions made zero backend authentication requests. No session storage,
local storage or cookies were created. API/unknown-mode rejection and default
mock behavior without a mode environment variable were verified in unit tests.

Desktop (1440px) and mobile (375px) screenshots were also visually inspected.
Screenshots are in frontend/test-results/login-responsive-layout-at-<width>px/.
The temporary Vite server used by the browser tests was stopped after the tests.

## Deliberately unperformed or unavailable

- Exact comparison with the supplied design: the reference screenshot and original
  otter bitmap were not attached. The UI clearly identifies its temporary placeholder.
- Real authentication, sessions, tokens, email delivery and live backend API integration:
  future work. Every scaffolded auth HTTP endpoint currently fails with HTTP 501.
- Backend server startup, MySQL connections/checks, migrations, seeds, imports,
  table changes and database creation: not performed, as requested.
- Firefox, Safari and other browser engines: not tested; browser QA used installed Chrome.
- No commit or push was made. No hosted site was created or published.

## Run from the project root

```sh
cd frontend
npm install
npm run dev
```

Add the original otter image at frontend/src/assets/mascot.png when available.
The frontend detects it and preserves its proportions; no fake PNG was created.
Real authentication and database integration remain for a later milestone.

## Created source and configuration files

Generated node_modules, dist and browser test artifacts are excluded from this list.

```text
.gitignore
README.md
backend/.env
backend/.env.example
backend/README.md
backend/database/imports/.gitkeep
backend/database/migrations/.gitkeep
backend/database/seeds/.gitkeep
backend/knexfile.cjs
backend/package-lock.json
backend/package.json
backend/src/api/index.ts
backend/src/app.ts
backend/src/config/database.ts
backend/src/config/env.ts
backend/src/errors.ts
backend/src/middleware/authenticate.ts
backend/src/middleware/authorize.ts
backend/src/middleware/errorHandler.ts
backend/src/modules/auth/auth.controller.ts
backend/src/modules/auth/auth.repository.ts
backend/src/modules/auth/auth.routes.ts
backend/src/modules/auth/auth.service.ts
backend/src/modules/auth/auth.validation.ts
backend/src/server.ts
backend/tests/scaffold.test.ts
backend/tsconfig.json
docs/api-contract.md
docs/verification.md
frontend/.env
frontend/.env.example
frontend/index.html
frontend/package-lock.json
frontend/package.json
frontend/playwright.config.ts
frontend/public/favicon.svg
frontend/src/App.tsx
frontend/src/api/auth.api.ts
frontend/src/api/client.ts
frontend/src/api/index.ts
frontend/src/assets/README.md
frontend/src/components/FeatureBadge.tsx
frontend/src/components/FeatureOrbit.tsx
frontend/src/components/InputField.tsx
frontend/src/components/LoginBrandSection.tsx
frontend/src/components/LoginCard.tsx
frontend/src/components/PasswordField.tsx
frontend/src/main.tsx
frontend/src/mocks/auth.mock.ts
frontend/src/modules/auth/ForgotPasswordDialog.tsx
frontend/src/modules/auth/LoginPage.tsx
frontend/src/modules/auth/validation.ts
frontend/src/routes/AppRoutes.tsx
frontend/src/services/auth.service.ts
frontend/src/styles/login.css
frontend/src/styles/theme.css
frontend/src/types/auth.ts
frontend/src/vite-env.d.ts
frontend/tests/auth.test.tsx
frontend/tests/e2e/login.spec.ts
frontend/tests/setup.ts
frontend/tsconfig.json
frontend/vite.config.ts
```
