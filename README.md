# IT Asset Management System

Subscription and license management with React sign-in, an Express authentication
API, and separate dashboards for IT Admin, IT Manager, and Business User.

## Run locally

Use Node.js 22.12 or later and the existing MySQL 8 database
`it_asset_management`. Set up and start the backend in one terminal. The
setup guide covers local credentials, the two targeted authentication
migrations, and permission seeding. [Backend setup](backend/README.md)

From the project root, run these commands in separate PowerShell terminals.

```powershell
npm.cmd --prefix .\backend start
```

```powershell
npm.cmd --prefix .\frontend run dev
```

Open the local sign-in page at `http://localhost:5173/login`. Use the
account's official work email and permanent password. Vite forwards same-origin
`/api/v1` requests to the main backend at port 5000. The app opens the
eligible dashboard and restores a valid session on refresh.
[Private permanent-password setup](backend/README.md#private-permanent-password-setup)

The main launcher reports a verified healthy instance on port 5000 and
reuses it. The database check is available at
`http://localhost:5173/api/v1/health` while both services are running.

Keep backend credentials in the ignored `backend/.env` file and keep approved
account assignments in the ignored `backend/private-imports/` directory.
Vite variables are public client configuration.

For the standalone UI preview, set `VITE_AUTH_MODE=mock` and start Vite
on a separate port with `npm.cmd --prefix .\frontend run dev -- --port 5175`.
The preview validates sample inputs in the browser and stays on `/login`.
Use the standard port 5173 for real sign-in.

## Sample data

The fictional sample records (references `SMP-`, employees `SMP0001`–`SMP0036`) live in the main
`it_asset_management` database alongside real data, for local testing on `http://localhost:5173`.
Their financial records carry the application's `DEMO / NOT REAL PROCUREMENT` marker, so they are
excluded from official expenditure and cannot be posted. The four sample sign-in accounts are disabled.
The separate `it_asset_management_demo` database was removed on 2026-12-03; its launchers are archived in
`restore-archive/demo-database-2026-12-03/`.

## Check and build

From `frontend/`, run:

```sh
npm test
npm run test:e2e
npm run build
```

Playwright uses installed Google Chrome in headless mode and starts a temporary
mock-mode Vite server at `http://127.0.0.1:5175`. Screenshots are written
to `frontend/test-results/`. The test suites can run without MySQL. See the
backend setup guide for the corresponding backend checks.

## Project structure

- `frontend/src/components` contains the branded sign-in UI and shared inputs.
- `frontend/src/modules/auth` contains session state, validation, sign-in, and password change.
- `frontend/src/modules/dashboard` and `frontend/src/routes` contain role dashboard views and navigation.
- `frontend/src/api` and `frontend/src/services` contain the JavaScript API client and auth service.
- `backend/src` contains the Express API, Knex data access, and auth and authorization middleware.
- `backend/database` contains migrations and seeds.
- The API reference describes session cookies, CSRF, and dashboard routes. [Authentication API](docs/api-contract.md)
- The login mascot is a transparent PNG in the frontend assets directory. [Mascot asset](frontend/src/assets/README.md)

The initial frontend preview's checks are recorded separately. [Historical preview verification](docs/verification.md)

The project now uses JavaScript and JSX. See the [conversion report](docs/javascript-conversion.md)
for the complete file inventory, dependency changes, verification results, and RBAC readiness.
