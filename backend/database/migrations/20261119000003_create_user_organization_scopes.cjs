'use strict';

// Use explicit foreign keys for every scope kind. InnoDB's default FK action
// restricts parent deletion and updates, without declaring actions on CHECK columns.
exports.config = { transaction: false };

exports.up = async function up(knex) {
  if (await knex.schema.hasTable('user_organization_scopes')) {
    throw new Error('user_organization_scopes already exists. Review its schema and migration history.');
  }

  return knex.raw(`
  CREATE TABLE user_organization_scopes (
    id INT UNSIGNED NOT NULL AUTO_INCREMENT,
    user_id INT UNSIGNED NOT NULL,
    buh_id INT UNSIGNED NULL,
    division_id INT UNSIGNED NULL,
    department_id INT UNSIGNED NULL,
    created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    PRIMARY KEY (id),
    UNIQUE KEY uq_user_org_scope_buh (user_id, buh_id),
    UNIQUE KEY uq_user_org_scope_division (user_id, division_id),
    UNIQUE KEY uq_user_org_scope_department (user_id, department_id),
    KEY idx_user_org_scope_buh (buh_id),
    KEY idx_user_org_scope_division (division_id),
    KEY idx_user_org_scope_department (department_id),
    CONSTRAINT chk_user_org_scope_one_target CHECK (
      (buh_id IS NOT NULL) + (division_id IS NOT NULL) + (department_id IS NOT NULL) = 1
    ),
    CONSTRAINT fk_user_org_scope_user FOREIGN KEY (user_id) REFERENCES users (id),
    CONSTRAINT fk_user_org_scope_buh FOREIGN KEY (buh_id) REFERENCES buh_master (id),
    CONSTRAINT fk_user_org_scope_division FOREIGN KEY (division_id) REFERENCES divisions (id),
    CONSTRAINT fk_user_org_scope_department FOREIGN KEY (department_id) REFERENCES departments (id)
  ) ENGINE=InnoDB DEFAULT CHARACTER SET=utf8mb4 COLLATE=utf8mb4_0900_as_ci
  `);
};

exports.down = async function down(knex) {
  if (!await knex.schema.hasTable('user_organization_scopes')) return;
  if (await knex('user_organization_scopes').first('id')) {
    throw new Error('Cannot drop user_organization_scopes while access grants exist.');
  }
  return knex.schema.dropTable('user_organization_scopes');
};
