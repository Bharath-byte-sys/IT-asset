'use strict';

// MySQL commits DDL implicitly. Existing rows keep null commercial metadata.
exports.config = { transaction: false };

exports.up = async db => {
  await db.raw('ALTER TABLE vendors ADD COLUMN address VARCHAR(1000) NULL, ADD COLUMN gst_number CHAR(15) NULL');
  try {
    await db.raw(`
      ALTER TABLE products
        ADD COLUMN default_license_type_id INT UNSIGNED NULL,
        ADD CONSTRAINT fk_products_default_license_type FOREIGN KEY (default_license_type_id)
          REFERENCES license_types (id) ON DELETE RESTRICT ON UPDATE RESTRICT
    `);
  } catch (error) {
    await db.raw('ALTER TABLE vendors DROP COLUMN address, DROP COLUMN gst_number');
    throw error;
  }
};

exports.down = async db => {
  const populatedVendor = await db('vendors').whereNotNull('address').orWhereNotNull('gst_number').first('id');
  const populatedProduct = await db('products').whereNotNull('default_license_type_id').first('id');
  if (populatedVendor || populatedProduct) throw new Error('Cannot remove saved vendor or product commercial fields.');
  await db.raw(`
    ALTER TABLE products DROP FOREIGN KEY fk_products_default_license_type,
      DROP COLUMN default_license_type_id
  `);
  await db.raw('ALTER TABLE vendors DROP COLUMN address, DROP COLUMN gst_number');
};
