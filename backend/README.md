# Backend setup

The Node.js, CommonJS JavaScript, and Express backend uses Knex and MySQL 8. It serves
authentication and role-based dashboard data from the existing local database
`it_asset_management`.

## Configure the local database

From `backend/`, run `npm install`. Copy `.env.example` to `.env` if
needed. Set `DB_USER` and `DB_PASSWORD` in the ignored `.env` file. Use
`DB_HOST=127.0.0.1`, `DB_PORT=3306`, and `DB_NAME=it_asset_management`
for the standard local setup. The backend and Knex share these settings.

To check the connection with a read-only query, run
`node src/scripts/test-migration-db.js`.

## Prepare authentication

Migrations, seeds, account provisioning, and import writes require explicit approval.
The JavaScript conversion does not require database changes.

These steps assume the existing employee, role, permission, user, and session
tables are in place. Review migration history first. Run each targeted migration
only if the history lists it as pending.

```sh
npx knex migrate:list --knexfile knexfile.cjs --env development
npx knex migrate:up 20261118000013_add_auth_password_lifecycle.cjs --knexfile knexfile.cjs --env development
npx knex migrate:up 20261118000014_add_session_password_change_only.cjs --knexfile knexfile.cjs --env development
npx knex seed:run --specific=002_dashboard_permissions.cjs --knexfile knexfile.cjs --env development
```

The migrations add password lifecycle fields to `users` and a password-change
restriction to `sessions`. The idempotent seed adds the dashboard policy's
permissions and role grants to `permissions` and `role_permissions`.
These commands preserve employee records and leave unrelated migrations pending.

Account provisioning uses the approved manifest at
`private-imports/local-login-accounts.json`. It links new users to the
existing employee and role IDs. Use
`node src/scripts/local-login-accounts.js --dry-run` to review the
manifest against the database. The command validates the nine approved
assignments and matches any existing accounts. Write operations are available
to the local operator through the active provisioning function. Keep the
manifest and all credential material private.

## Start the local API

Set `AUTH_ENABLED=true` in `backend/.env` once the authentication
schema and permissions are ready. Use `FRONTEND_ORIGIN=http://localhost:5173`
and `PORT=5000` with the standard Vite setup. Keep `NODE_ENV=development`
for local development. Employee Code sign-in and its recovery modes are
retired in this workspace:

```dotenv
AUTH_ENABLED=true
AUTH_DEV_EMPLOYEE_CODE_DIRECT_LOGIN=false
AUTH_LOCAL_EMPLOYEE_CODE_PASSWORDS=false
AUTH_LOCAL_EXPIRED_PASSWORD_RECOVERY=false
```

Restart the project backend after changing these settings. Old Preview,
Employee Code recovery, and temporary-password sessions cannot authenticate
with the retired settings.

Run `npm.cmd start` from `backend/`. The API listens on loopback port 5000
and checks the main MySQL database at `/api/v1/health`. The main Vite
server forwards same-origin API calls from `http://localhost:5173`.
Use `npm.cmd run dev` in the backend when automatic restarts are wanted.
[Authentication API and dashboard routes](../docs/api-contract.md)

## Private permanent-password setup

From a private, interactive VS Code terminal in `backend/`, run this command
after the backend has restarted with the retirement settings:

```sh
npm run accounts:setup-permanent
```

The command verifies and shows the current official names and email addresses
for the four existing accounts:

| User ID | Employee ID | Role |
| --- | --- | --- |
| 1 | 94 | IT Admin |
| 2 | 72 | IT Manager |
| 5 | 9 | Business User |
| 6 | 64 | Business User |

Enter **M** to type and confirm four passwords privately. Input is hidden.
Enter **G** to generate four distinct passwords. Generated passwords appear
once, paired with email, after the commit. Save them privately. Enter **Q**
to cancel. Run the command without arguments.

The password policy requires 15 to 256 characters and rejects the Employee
Code of the linked employee. The command locks and revalidates the selected
accounts, sets their Argon2id hashes, clears temporary and recovery state,
and revokes their sessions in one transaction. It verifies the five
unselected user rows before committing. Users 3, 4, 7, 8, and 9 need separate
permanent-password setup if they still rely on temporary credentials.

After setup, use the official email and permanent password at
`http://localhost:5173/login`. The four accounts land on their existing
Admin, IT Manager, or Business User dashboard. The IT Admin can verify
Employee Codes in **Organization > Employees** and **Organization > BUH**.
Business User organization access still requires verified scope data.

## Password recovery

The default server starts with email delivery disabled. The Forgot Password
dialog accepts an official email and returns the same instructions for every
valid address. The API issues no token until an approved transport is connected.

Before connecting an email provider, have IT approve the service, verify the
sender and confirm the official frontend URL. Keep provider credentials,
sender settings and connection details in backend environment variables.
Use an approved transport with TLS. Set `FRONTEND_ORIGIN` to the official
frontend origin. Outside localhost, the link builder requires HTTPS.
The frontend host must serve the React app at `/reset-password`.
Configure mail security and link rewriting so reset fragments are preserved.
Disable logging or archiving of reset message content and reset API request bodies.

An approved provider bootstrap can call `startServer({ sendRecoveryEmail })`
from `src/server.js`. The asynchronous transport receives `{ to, resetUrl }`
and resolves when the provider accepts the private message. It must reject
failed sends and apply a connection/request timeout. No SMTP or email provider
credentials are bundled. For an isolated development test, inject an in-memory
transport and use a synthetic account.

## Check

These commands run from `backend/` and use isolated test services.

```sh
npm test
```

## Phase 1 vendor, product, and subscription schema

[Initial schema migration notes](../docs/phase1-database-schema.md). The
[Phase 1 integrity audit](../docs/phase1-database-integrity.md) describes the
deployed schema and later migrations, including Cost Centers, license pools,
allocations, approvals and official financial posting controls.

The 11 initial Phase 1 migrations in `database/migrations` use unsigned INT
identifiers, InnoDB and utf8mb4. Vendor and product duplicate keys trim
surrounding spaces and use the existing case-insensitive, accent-sensitive
collation. Products require a reviewed category. The composite product key
enforces that a subscription uses a product from its chosen vendor.

Subscriptions default to `draft`. Existing contracts with a verified supported
status can be imported with that initial status. Updates may retain the
current status or follow the transitions in this table.

| From | Allowed next status |
| --- | --- |
| draft | pending_approval, cancelled |
| pending_approval | draft, active, cancelled |
| active | suspended, expired, cancelled |
| suspended | active, expired, cancelled |
| expired | pending_approval, archived |
| cancelled | archived |
| archived | Terminal |

A department supplies its actual division and BUH from the existing hierarchy.
A division without a department supplies its BUH. All three null scope IDs
mean an organization-wide contract. The draft editor supports organization
scope. Editing the responsible IT Manager and owner remains an open UI item.

Use `current` for the sole current term. The renewal completion workflow
closes the prior term and applicable financial period, inserts a new term
and financial record, and marks renewal complete in one transaction. Earlier
terms remain accessible. The ledger allows a one-time close of an
open financial period and retains the original currency, amounts, and audit
fields. Create invoices only when invoice evidence exists.

The cost rules support `dedicated`, `seat_based`, `equal_split`, `percentage`,
and `manual`. The current versioned rule service locks the subscription when
saving and requires percentage allocations to sum to `100.0000`.
Finance classifications include `COS`, `OPEX`, and `G&A`. See the
[financial verification](../docs/phase1-finance-and-security.md) for current
methods and recognition requirements.

At posting time, store the relevant BUH, division, and department IDs as an
allocation snapshot. Set `period_month` to the first day of the month. Use
all-null scope IDs with `allocation_basis` set to `organization_wide` or
`unallocated` as appropriate. A locked row is immutable. The posting
workflow must also prevent recalculation and new allocations to a closed
period. Define the reporting currency and conversion policy before aggregating
allocation amounts across subscriptions. The invoice and financial history
tables store original billing currency separately.

### Import preparation and deferred relationships

1. Review the 19 Vendor Master rows and approve a source-name crosswalk.
   Verify whether Hostinger maps to Hostinger PTE and whether SLACK and Slack
   identify the same supplier. Treat Claude Code as a product candidate and
   verify its billing supplier. Keep Tata teleservices unresolved until its
   supplier mapping is supported by evidence.
2. Dry-run the 150 subscription rows against the approved supplier, product,
   category, and organization mappings. Preserve account, domain, mailbox,
   phone and service identifiers as text. Use `external_vendor_account_id`
   for the original per-contract identifier when it fits. Retain the raw
   row and source provenance for multiple identifiers and unmapped fields.
   Preserve the original currencies and decimal amounts. Leave missing
   dates, quantities, and invoice details blank.
3. Import the verified catalog and contacts first, then subscriptions and
   terms, financial history, and actual invoices. Calculate allocations
   after validating the approved rules and currency basis.

The purchasing entities Illumine Industries Pvt Ltd and Illumine International
Inc need a future purchasing legal-entity relationship. Retain the source
entity in the import crosswalk until its company master and subscription
relationship are approved. Cost Centers already link to subscriptions through
a department-scoped foreign key. Multi-center cost allocation still requires
an approved policy. The current license and approval paths are documented in
the [API contract](../docs/api-contract.md).
