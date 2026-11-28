'use strict';

// MySQL commits DDL implicitly. Create the table and its constraints together.
exports.config = { transaction: false };

exports.up = function up(knex) {
  return knex.raw(`
  CREATE TABLE vendor_contacts (
    id INT UNSIGNED NOT NULL AUTO_INCREMENT,
    vendor_id INT UNSIGNED NOT NULL,
    contact_name VARCHAR(255) NOT NULL,
    contact_email VARCHAR(255) NOT NULL,
    contact_phone VARCHAR(30) NULL,
    is_primary BOOLEAN NOT NULL DEFAULT FALSE,
    status VARCHAR(20) NOT NULL DEFAULT 'active',
    created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    PRIMARY KEY (id),
    KEY idx_vendor_contacts_vendor_id (vendor_id),
    CONSTRAINT chk_vendor_contacts_name_nonblank CHECK (CHAR_LENGTH(TRIM(contact_name)) > 0),
    CONSTRAINT chk_vendor_contacts_email_nonblank CHECK (CHAR_LENGTH(TRIM(contact_email)) > 0),
    CONSTRAINT chk_vendor_contacts_is_primary CHECK (is_primary IN (FALSE, TRUE)),
    CONSTRAINT fk_vendor_contacts_vendor FOREIGN KEY (vendor_id) REFERENCES vendors (id)
      ON DELETE RESTRICT ON UPDATE RESTRICT
  ) ENGINE=InnoDB DEFAULT CHARACTER SET=utf8mb4 COLLATE=utf8mb4_0900_as_ci
  `);
};

exports.down = async function down(knex) {
  if (await knex('vendor_contacts').first('id')) {
    throw new Error('Cannot drop vendor_contacts while records exist.');
  }

  return knex.schema.dropTable('vendor_contacts');
};
