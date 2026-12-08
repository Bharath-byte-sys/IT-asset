'use strict';

exports.config = { transaction: false };

exports.up = async function up(knex) {
  await knex.raw([
    'ALTER TABLE asset_procurements',
    'MODIFY COLUMN purchase_date DATE NULL,',
    'ADD CONSTRAINT chk_asset_procurements_posted_date',
    "CHECK (status <> 'posted' OR purchase_date IS NOT NULL)",
  ].join(' '));
};

exports.down = async function down(knex) {
  if (await knex('asset_procurements').whereNull('purchase_date').first('id')) {
    throw new Error('Save a purchase date for each undated procurement before reverting the draft date migration.');
  }
  await knex.raw([
    'ALTER TABLE asset_procurements',
    'DROP CHECK chk_asset_procurements_posted_date,',
    'MODIFY COLUMN purchase_date DATE NOT NULL',
  ].join(' '));
};
