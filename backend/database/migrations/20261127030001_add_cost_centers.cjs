'use strict';

const table = 'cost_centers';
exports.config = { transaction: false };

exports.up = async function up(knex) {
  if (await knex.schema.hasTable(table) || await knex.schema.hasColumn('subscriptions', 'cost_center_id')) {
    throw new Error('Cost center schema already exists. Review its definition and migration history.');
  }

  await knex.raw(`
    CREATE TABLE cost_centers (
      id INT UNSIGNED NOT NULL AUTO_INCREMENT,
      department_id INT UNSIGNED NOT NULL,
      cost_center_code VARCHAR(50) NOT NULL,
      cost_center_name VARCHAR(150) NOT NULL,
      status VARCHAR(8) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'active',
      created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
      PRIMARY KEY (id),
      UNIQUE KEY uq_cost_centers_code ((TRIM(cost_center_code))),
      UNIQUE KEY uq_cost_centers_department_name (department_id, (TRIM(cost_center_name))),
      UNIQUE KEY uq_cost_centers_id_department (id, department_id),
      CONSTRAINT fk_cost_centers_department FOREIGN KEY (department_id) REFERENCES departments(id),
      CONSTRAINT chk_cost_centers_nonblank CHECK (
        CHAR_LENGTH(TRIM(cost_center_code)) > 0 AND CHAR_LENGTH(TRIM(cost_center_name)) > 0
      ),
      CONSTRAINT chk_cost_centers_status CHECK (status IN ('active', 'inactive'))
    ) ENGINE=InnoDB DEFAULT CHARACTER SET=utf8mb4 COLLATE=utf8mb4_0900_as_ci
  `);

  try {
    await knex.raw(`
      ALTER TABLE subscriptions
        ADD COLUMN cost_center_id INT UNSIGNED NULL,
        ADD KEY idx_subscriptions_cost_center_department (cost_center_id, department_id),
        ADD CONSTRAINT fk_subscriptions_cost_center_department
          FOREIGN KEY (cost_center_id, department_id) REFERENCES cost_centers(id, department_id),
        ADD CONSTRAINT chk_subscriptions_cost_center_department
          CHECK (cost_center_id IS NULL OR department_id IS NOT NULL)
    `);
  } catch (error) {
    // MySQL commits CREATE TABLE independently. Remove only our empty, unlinked table.
    if (!await knex(table).first('id')) await knex.schema.dropTable(table);
    throw error;
  }
};

exports.down = async function down(knex) {
  if (await knex(table).first('id') || await knex('subscriptions').whereNotNull('cost_center_id').first('id')) {
    throw new Error('Cannot remove cost center schema while saved master records or links exist.');
  }
  await knex.raw(`
    ALTER TABLE subscriptions
      DROP FOREIGN KEY fk_subscriptions_cost_center_department,
      DROP CHECK chk_subscriptions_cost_center_department,
      DROP KEY idx_subscriptions_cost_center_department,
      DROP COLUMN cost_center_id
  `);
  await knex.schema.dropTable(table);
};
