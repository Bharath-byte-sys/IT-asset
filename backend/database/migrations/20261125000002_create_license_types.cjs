'use strict';

// MySQL DDL commits implicitly.
exports.config = { transaction: false };

exports.up = async function up(knex) {
  if (await knex.schema.hasTable('license_types')) {
    throw new Error('license_types already exists. Review its definition and migration history.');
  }
  await knex.raw(`
  CREATE TABLE license_types (
    id INT UNSIGNED NOT NULL AUTO_INCREMENT,
    code VARCHAR(50) NOT NULL,
    name VARCHAR(100) NOT NULL,
    description TEXT NULL,
    is_exclusive BOOLEAN NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'active',
    created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    PRIMARY KEY (id),
    UNIQUE KEY uq_license_types_code (code),
    UNIQUE KEY uq_license_types_name (name),
    CONSTRAINT chk_license_types_code CHECK (CHAR_LENGTH(TRIM(code)) > 0),
    CONSTRAINT chk_license_types_name CHECK (CHAR_LENGTH(TRIM(name)) > 0),
    CONSTRAINT chk_license_types_exclusive CHECK (is_exclusive IN (0, 1)),
    CONSTRAINT chk_license_types_status CHECK (CAST(status AS BINARY) IN ('active', 'inactive'))
  ) ENGINE=InnoDB DEFAULT CHARACTER SET=utf8mb4 COLLATE=utf8mb4_0900_as_ci
  `);
  try {
    await knex.raw(`
  CREATE TRIGGER trg_license_types_preserve_exclusivity
  BEFORE UPDATE ON license_types FOR EACH ROW
  BEGIN
    IF NEW.is_exclusive <> OLD.is_exclusive THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'License type exclusivity is fixed for each type';
    END IF;
  END
    `);
  } catch (error) {
    // The DDL above committed. Clean up only the empty table this migration just created.
    if (!await knex('license_types').first('id')) {
      await knex.schema.dropTable('license_types');
    }
    throw error;
  }
};

exports.down = async function down(knex) {
  if (!await knex.schema.hasTable('license_types')) return;
  if (await knex('license_types').first('id')) {
    throw new Error('Cannot drop license_types while records exist.');
  }
  await knex.schema.dropTable('license_types');
};
