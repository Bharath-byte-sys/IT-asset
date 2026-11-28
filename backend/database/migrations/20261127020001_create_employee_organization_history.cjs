'use strict';

const table = 'employee_organization_history';
exports.config = { transaction: false };

exports.up = async function up(knex) {
  if (await knex.schema.hasTable(table)) {
    throw new Error('Employee organization history already exists. Review its schema and migration history.');
  }

  await knex.raw(`
    CREATE TABLE employee_organization_history (
      id INT UNSIGNED NOT NULL AUTO_INCREMENT,
      employee_id INT UNSIGNED NOT NULL,
      buh_id INT UNSIGNED NULL,
      division_id INT UNSIGNED NULL,
      department_id INT UNSIGNED NULL,
      buh_label VARCHAR(200) NULL,
      division_name VARCHAR(150) NULL,
      department_name VARCHAR(150) NULL,
      effective_from DATE NOT NULL,
      effective_to DATE NULL,
      source VARCHAR(10) NOT NULL,
      reason VARCHAR(400) NULL,
      actor_user_id INT UNSIGNED NULL,
      recorded_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      open_employee_id INT UNSIGNED GENERATED ALWAYS AS
        (CASE WHEN effective_to IS NULL THEN employee_id ELSE NULL END) STORED,
      PRIMARY KEY (id),
      UNIQUE KEY uq_employee_org_history_open (open_employee_id),
      KEY idx_employee_org_history_start (employee_id, effective_from, id),
      KEY idx_employee_org_history_end (employee_id, effective_to, id),
      CONSTRAINT chk_employee_org_history_dates
        CHECK (effective_to IS NULL OR effective_to >= effective_from),
      CONSTRAINT chk_employee_org_history_source
        CHECK ((source = 'baseline' AND reason IS NULL AND actor_user_id IS NULL)
          OR (source IN ('assignment', 'transfer') AND reason IS NOT NULL
            AND CHAR_LENGTH(TRIM(reason)) > 0 AND actor_user_id IS NOT NULL AND department_id IS NOT NULL)),
      CONSTRAINT chk_employee_org_history_snapshots
        CHECK ((buh_id IS NULL) = (buh_label IS NULL)
          AND (division_id IS NULL) = (division_name IS NULL)
          AND (department_id IS NULL) = (department_name IS NULL)
          AND (buh_id IS NULL OR division_id IS NOT NULL)
          AND (division_id IS NULL OR department_id IS NOT NULL)),
      CONSTRAINT fk_employee_org_history_employee FOREIGN KEY (employee_id) REFERENCES employees(id),
      CONSTRAINT fk_employee_org_history_buh FOREIGN KEY (buh_id) REFERENCES buh_master(id),
      CONSTRAINT fk_employee_org_history_division FOREIGN KEY (division_id) REFERENCES divisions(id),
      CONSTRAINT fk_employee_org_history_department FOREIGN KEY (department_id) REFERENCES departments(id),
      CONSTRAINT fk_employee_org_history_actor FOREIGN KEY (actor_user_id) REFERENCES users(id)
    ) ENGINE=InnoDB DEFAULT CHARACTER SET=utf8mb4 COLLATE=utf8mb4_0900_as_ci
  `);

  try {
    // This is the date the existing assignment was observed, with no inferred previous dates.
    await knex.raw(`
      INSERT INTO employee_organization_history
        (employee_id, department_id, division_id, buh_id, department_name, division_name, buh_label,
          effective_from, source)
      SELECT e.id, d.id, v.id, b.id, d.department_name, v.division_name,
        CASE WHEN code_owner.id IS NULL THEN b.buh_code
          WHEN LOCATE(b.buh_code, code_owner.full_name) = 0 AND CHAR_LENGTH(TRIM(code_owner.full_name)) > 0
            THEN TRIM(code_owner.full_name)
          ELSE CONCAT('BUH ', b.id) END,
        UTC_DATE(), 'baseline'
      FROM employees e
      LEFT JOIN departments d ON d.id = e.department_id
      LEFT JOIN divisions v ON v.id = d.division_id
      LEFT JOIN buh_master b ON b.id = v.buh_id
      LEFT JOIN employees code_owner ON code_owner.employee_code = b.buh_code
    `);

    await knex.raw(`
      CREATE TRIGGER trg_employee_org_history_append
      BEFORE INSERT ON employee_organization_history
      FOR EACH ROW
      BEGIN
        DECLARE employee_lock INT UNSIGNED;
        DECLARE previous_end DATE;
        SELECT id INTO employee_lock FROM employees WHERE id = NEW.employee_id FOR UPDATE;
        SELECT effective_to INTO previous_end FROM employee_organization_history
          WHERE employee_id = NEW.employee_id AND effective_to IS NOT NULL
          ORDER BY effective_to DESC, id DESC LIMIT 1 FOR SHARE;
        IF NEW.effective_to IS NOT NULL OR NEW.effective_from > UTC_DATE()
          OR (NEW.source = 'baseline' AND (previous_end IS NOT NULL OR NEW.effective_from <> UTC_DATE()))
          OR (NEW.source <> 'baseline' AND (previous_end IS NULL OR NEW.effective_from <> previous_end))
        THEN
          SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Organization periods must append after the previous end';
        END IF;
      END
    `);

    await knex.raw(`
      CREATE TRIGGER trg_employee_org_history_close_only
      BEFORE UPDATE ON employee_organization_history
      FOR EACH ROW
      BEGIN
        IF OLD.effective_to IS NOT NULL OR NEW.effective_to IS NULL OR NEW.effective_to > UTC_DATE()
          OR NOT (
            NEW.id <=> OLD.id AND NEW.employee_id <=> OLD.employee_id
            AND NEW.buh_id <=> OLD.buh_id AND NEW.division_id <=> OLD.division_id
            AND NEW.department_id <=> OLD.department_id AND NEW.effective_from <=> OLD.effective_from
            AND CAST(NEW.buh_label AS BINARY) <=> CAST(OLD.buh_label AS BINARY)
            AND CAST(NEW.division_name AS BINARY) <=> CAST(OLD.division_name AS BINARY)
            AND CAST(NEW.department_name AS BINARY) <=> CAST(OLD.department_name AS BINARY)
            AND CAST(NEW.source AS BINARY) <=> CAST(OLD.source AS BINARY)
            AND CAST(NEW.reason AS BINARY) <=> CAST(OLD.reason AS BINARY)
            AND NEW.actor_user_id <=> OLD.actor_user_id AND NEW.recorded_at <=> OLD.recorded_at
          )
        THEN
          SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Organization history can only close its current period';
        END IF;
      END
    `);

    await knex.raw(`
      CREATE TRIGGER trg_employee_org_history_no_delete
      BEFORE DELETE ON employee_organization_history
      FOR EACH ROW
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Organization history cannot be deleted'
    `);
  } catch (error) {
    // The create's DDL is already committed. Remove only this migration's unfinished baseline.
    const changed = await knex(table).whereNot('source', 'baseline').orWhereNotNull('effective_to').first('id');
    if (!changed) await knex.schema.dropTable(table);
    throw error;
  }
};

exports.down = async function down(knex) {
  if (await knex(table).first('id')) {
    throw new Error('Cannot drop captured employee organization history.');
  }
  await knex.schema.dropTable(table);
};
