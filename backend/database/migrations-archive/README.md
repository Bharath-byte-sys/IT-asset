# Archived migrations

`20261127140001_add_subscription_lifecycle.cjs.duplicate` is a byte-identical copy of
`database/migrations/20261127140003_add_subscription_lifecycle.cjs`. The 140003 file is the
one recorded as applied (batch 44) in docs/phase1-main-development-integration.md.

Running both on a fresh database fails with a duplicate `subscriptions.cancelled_on` column,
so the copy was moved here (outside the Knex migrations directory) on 2026-12-02 during the
new-laptop restore. It is preserved, not deleted.
