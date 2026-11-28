'use strict';

exports.config = { transaction: false };

function validationTrigger(name, version) {
  const updated = version === 'current';
  return `
  CREATE TRIGGER ${name} BEFORE UPDATE ON subscriptions FOR EACH ROW
  BEGIN
    DECLARE resolved_division_id INT UNSIGNED DEFAULT NULL;
    DECLARE resolved_buh_id INT UNSIGNED DEFAULT NULL;
    IF OLD.status <> NEW.status AND NOT (
      (OLD.status = 'draft' AND NEW.status IN ('pending_approval', 'cancelled')) OR
      (OLD.status = 'pending_approval' AND NEW.status IN (${updated ? "'draft', 'active'" : "'draft', 'active', 'cancelled'"})) OR
      (OLD.status = 'active' AND NEW.status IN ('suspended', 'expired', 'cancelled')) OR
      (OLD.status = 'suspended' AND NEW.status IN ('active', 'expired', 'cancelled')) OR
      (OLD.status = 'expired' AND NEW.status IN ('pending_approval', 'archived')) OR
      (OLD.status = 'cancelled' AND NEW.status = 'archived')
      ${updated ? `OR (
        OLD.status = 'expired' AND NEW.status = 'active' AND EXISTS (
          SELECT 1 FROM subscription_renewals AS renewal
          JOIN subscription_terms AS prior ON prior.id = renewal.subscription_term_id
          JOIN subscription_terms AS successor ON successor.id = renewal.successor_term_id
          WHERE prior.subscription_id = OLD.id AND successor.subscription_id = OLD.id
            AND prior.status = 'superseded' AND TRIM(successor.status) = 'current'
            AND successor.start_date <= UTC_DATE()
            AND (successor.end_date IS NULL OR successor.end_date >= UTC_DATE())
            AND renewal.renewal_status = 'renewed' AND renewal.workflow_version = 1
        )
      )` : ''}
    ) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Invalid subscription status transition';
    END IF;
    ${updated ? `
    IF (OLD.cancelled_on IS NOT NULL AND NOT (NEW.cancelled_on <=> OLD.cancelled_on)) OR
       (NEW.cancelled_on IS NOT NULL AND NEW.status NOT IN ('cancelled', 'archived')) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'The recorded cancellation date must be preserved';
    END IF;
    IF NEW.status = 'archived' AND OLD.status <> 'archived' AND EXISTS (
      SELECT 1 FROM license_allocations AS allocation
      WHERE allocation.subscription_id = OLD.id AND allocation.status IN ('allocated', 'pending')
    ) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Open allocations must be revoked before archival';
    END IF;
    ` : ''}
    IF NOT (OLD.department_id <=> NEW.department_id)
      OR NOT (OLD.division_id <=> NEW.division_id)
      OR NOT (OLD.buh_id <=> NEW.buh_id) THEN
      IF NEW.department_id IS NOT NULL THEN
        SELECT department.division_id, division.buh_id
        INTO resolved_division_id, resolved_buh_id
        FROM departments AS department
        LEFT JOIN divisions AS division ON division.id = department.division_id
        WHERE department.id = NEW.department_id
        FOR SHARE;
        SET NEW.division_id = resolved_division_id, NEW.buh_id = resolved_buh_id;
      ELSEIF NEW.division_id IS NOT NULL THEN
        SELECT division.buh_id INTO resolved_buh_id
        FROM divisions AS division
        WHERE division.id = NEW.division_id
        FOR SHARE;
        SET NEW.buh_id = resolved_buh_id;
      END IF;
    END IF;
  END`;
}

const original = 'trg_subscriptions_validate_update';
const current = 'trg_subscriptions_lifecycle_update';

exports.up = async db => {
  await db.schema.alterTable('subscriptions', table => table.date('cancelled_on').nullable());
  try {
    await db.raw(validationTrigger(current, 'current'));
    await db.raw('DROP TRIGGER ??', [original]);
  } catch (error) {
    await db.raw('DROP TRIGGER IF EXISTS ??', [current]);
    await db.schema.alterTable('subscriptions', table => table.dropColumn('cancelled_on'));
    throw error;
  }
};

exports.down = async db => {
  const recorded = await db('subscriptions').whereNotNull('cancelled_on').first('id');
  if (recorded) throw new Error('Cannot remove recorded subscription cancellations.');
  await db.raw(validationTrigger(original, 'original'));
  await db.raw('DROP TRIGGER ??', [current]);
  await db.schema.alterTable('subscriptions', table => table.dropColumn('cancelled_on'));
};
