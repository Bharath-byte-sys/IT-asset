'use strict';

const { isDeepStrictEqual } = require('node:util');
const original = require('./20261119000003_create_user_organization_scopes.cjs');

const table = 'user_organization_scopes';
const expectedColumns = [
  ['id', 'int unsigned', 'NO', null, 'auto_increment'],
  ['user_id', 'int unsigned', 'NO', null, ''],
  ['buh_id', 'int unsigned', 'YES', null, ''],
  ['division_id', 'int unsigned', 'YES', null, ''],
  ['department_id', 'int unsigned', 'YES', null, ''],
  ['created_at', 'timestamp(3)', 'NO', 'CURRENT_TIMESTAMP(3)', 'DEFAULT_GENERATED'],
];
const expectedIndexes = [
  ['PRIMARY', 'id', 0],
  ['idx_user_org_scope_buh', 'buh_id', 1],
  ['idx_user_org_scope_department', 'department_id', 1],
  ['idx_user_org_scope_division', 'division_id', 1],
  ['uq_user_org_scope_buh', 'user_id', 0],
  ['uq_user_org_scope_buh', 'buh_id', 0],
  ['uq_user_org_scope_department', 'user_id', 0],
  ['uq_user_org_scope_department', 'department_id', 0],
  ['uq_user_org_scope_division', 'user_id', 0],
  ['uq_user_org_scope_division', 'division_id', 0],
];
const expectedReferences = [
  ['fk_user_org_scope_buh', 'buh_id', 'buh_master'],
  ['fk_user_org_scope_department', 'department_id', 'departments'],
  ['fk_user_org_scope_division', 'division_id', 'divisions'],
  ['fk_user_org_scope_user', 'user_id', 'users'],
];

function verifyDefinition(valid, detail) {
  if (!valid) throw new Error('Unexpected user_organization_scopes ' + detail + '. Review the existing table before reconciling.');
}

async function validateTable(knex) {
  const inCurrentSchema = name => knex('information_schema.' + name)
    .whereRaw('TABLE_SCHEMA = DATABASE()').where('TABLE_NAME', table);

  const [definition, columns, indexes, references, checks, triggers] = await Promise.all([
    inCurrentSchema('TABLES').first({ type: 'TABLE_TYPE', engine: 'ENGINE', collation: 'TABLE_COLLATION' }),
    inCurrentSchema('COLUMNS').select({
      name: 'COLUMN_NAME', type: 'COLUMN_TYPE', nullable: 'IS_NULLABLE', value: 'COLUMN_DEFAULT', extra: 'EXTRA',
    }).orderBy('ORDINAL_POSITION'),
    inCurrentSchema('STATISTICS').select({
      name: 'INDEX_NAME', column: 'COLUMN_NAME', nonUnique: 'NON_UNIQUE', type: 'INDEX_TYPE',
      visible: 'IS_VISIBLE', direction: 'COLLATION', prefix: 'SUB_PART', expression: 'EXPRESSION',
    }).orderByRaw('BINARY INDEX_NAME').orderBy('SEQ_IN_INDEX'),
    knex('information_schema.KEY_COLUMN_USAGE as k')
      .join('information_schema.REFERENTIAL_CONSTRAINTS as r', function joinReference() {
        this.on('r.CONSTRAINT_SCHEMA', 'k.CONSTRAINT_SCHEMA')
          .andOn('r.TABLE_NAME', 'k.TABLE_NAME').andOn('r.CONSTRAINT_NAME', 'k.CONSTRAINT_NAME');
      })
      .whereRaw('k.TABLE_SCHEMA = DATABASE()').where('k.TABLE_NAME', table)
      .select({
        name: 'k.CONSTRAINT_NAME', column: 'k.COLUMN_NAME', parent: 'k.REFERENCED_TABLE_NAME',
        parentColumn: 'k.REFERENCED_COLUMN_NAME', onUpdate: 'r.UPDATE_RULE', onDelete: 'r.DELETE_RULE',
        match: 'r.MATCH_OPTION',
      })
      .select(knex.raw('k.REFERENCED_TABLE_SCHEMA = DATABASE() AS sameSchema'))
      .orderBy('k.CONSTRAINT_NAME').orderBy('k.ORDINAL_POSITION'),
    knex('information_schema.TABLE_CONSTRAINTS as t')
      .join('information_schema.CHECK_CONSTRAINTS as c', function joinCheck() {
        this.on('c.CONSTRAINT_SCHEMA', 't.CONSTRAINT_SCHEMA').andOn('c.CONSTRAINT_NAME', 't.CONSTRAINT_NAME');
      })
      .whereRaw('t.TABLE_SCHEMA = DATABASE()').where({ 't.TABLE_NAME': table, 't.CONSTRAINT_TYPE': 'CHECK' })
      .select({ name: 't.CONSTRAINT_NAME', enforced: 't.ENFORCED', clause: 'c.CHECK_CLAUSE' }),
    knex('information_schema.TRIGGERS').whereRaw('EVENT_OBJECT_SCHEMA = DATABASE()')
      .where('EVENT_OBJECT_TABLE', table).select('TRIGGER_NAME'),
  ]);

  verifyDefinition(definition?.type === 'BASE TABLE' && definition.engine === 'InnoDB' &&
    definition.collation === 'utf8mb4_0900_as_ci', 'storage definition');
  verifyDefinition(isDeepStrictEqual(columns.map(({ name, type, nullable, value, extra }) =>
    [name, type, nullable, value, extra]), expectedColumns), 'columns');
  verifyDefinition(isDeepStrictEqual(indexes.map(({ name, column, nonUnique }) =>
    [name, column, Number(nonUnique)]), expectedIndexes) && indexes.every(index =>
    index.type === 'BTREE' && index.visible === 'YES' && index.direction === 'A' &&
    index.prefix === null && index.expression === null), 'indexes');
  verifyDefinition(isDeepStrictEqual(references.map(({ name, column, parent }) =>
    [name, column, parent]), expectedReferences) && references.every(reference =>
    reference.parentColumn === 'id' && Number(reference.sameSchema) === 1 &&
    reference.onUpdate === 'NO ACTION' && reference.onDelete === 'NO ACTION' &&
    reference.match === 'NONE'), 'foreign keys');
  const [check] = checks;
  // Compare MySQL's canonical expression, retaining its parentheses and operators.
  const clause = check?.clause.replace(/[\s\x60]/gu, '').toLowerCase();
  verifyDefinition(checks.length === 1 && check.name === 'chk_user_org_scope_one_target' &&
    check.enforced === 'YES' &&
    clause === '((((buh_idisnotnull)+(division_idisnotnull))+(department_idisnotnull))=1)', 'scope-target check');
  verifyDefinition(triggers.length === 0, 'triggers');
}

exports.config = { transaction: false };

exports.up = async function up(knex) {
  // Reuse the original DDL and leave its existing migration ledger entry intact.
  if (!await knex.schema.hasTable(table)) await original.up(knex);
  await validateTable(knex);
};

exports.down = async function down() {
  throw new Error('Scope reconciliation is forward-only. Dropping the restored table would remove access grants.');
};
