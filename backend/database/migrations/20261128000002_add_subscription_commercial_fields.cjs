'use strict';

exports.config = { transaction: false };

exports.up = async function up(knex) {
  if (!await knex.schema.hasColumn('subscriptions', 'vendor_portal_url')) {
    await knex.raw('ALTER TABLE subscriptions ADD vendor_portal_url VARCHAR(2048) NULL');
  }
  if (!await knex.schema.hasColumn('subscription_terms', 'maximum_allowed_users')) {
    await knex.raw(`
      ALTER TABLE subscription_terms
        MODIFY billing_cycle VARCHAR(30) NULL,
        ADD maximum_allowed_users INT UNSIGNED NULL,
        ADD purchase_order_number VARCHAR(100) NULL,
        ADD CONSTRAINT chk_subscription_terms_maximum_users CHECK (maximum_allowed_users > 0)
    `);
  }
};

exports.down = async function down(knex) {
  if (await knex('subscriptions').whereNotNull('vendor_portal_url').first('id') ||
      await knex('subscription_terms').where(group => group.whereNotNull('maximum_allowed_users')
        .orWhereNotNull('purchase_order_number').orWhereNull('billing_cycle')).first('id')) {
    throw new Error('Cannot roll back subscription commercial fields while they contain records.');
  }
  await knex.raw(`
    ALTER TABLE subscription_terms
      DROP CHECK chk_subscription_terms_maximum_users,
      DROP COLUMN maximum_allowed_users,
      DROP COLUMN purchase_order_number,
      MODIFY billing_cycle VARCHAR(30) NOT NULL
  `);
  await knex.raw('ALTER TABLE subscriptions DROP COLUMN vendor_portal_url');
};
