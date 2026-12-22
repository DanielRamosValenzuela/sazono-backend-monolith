import 'dotenv/config';

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import pg from 'pg';

const require = createRequire(import.meta.url);
const prismaClient = require('@prisma/client');
const { datamodel } = prismaClient.Prisma.dmmf;
const SCHEMA_PATH = new URL('../prisma/schema.prisma', import.meta.url);

const RAW_SQL_INVARIANTS = [
  {
    name: 'bill_discounts_one_active_per_bill_idx',
    table: 'bill_discounts',
    unique: true,
    columns: '(bill_id)',
    where: ['bill_item_id is null', 'voided_at is null'],
  },
  {
    name: 'bill_discounts_one_active_per_item_idx',
    table: 'bill_discounts',
    unique: true,
    columns: '(bill_item_id)',
    where: ['bill_item_id is not null', 'voided_at is null'],
  },
  {
    name: 'cash_sessions_one_open_per_cashier_idx',
    table: 'cash_sessions',
    unique: true,
    columns: '(branch_id, cashier_staff_user_id)',
    where: ["status = 'open'"],
  },
  {
    name: 'cash_sessions_one_open_per_register_idx',
    table: 'cash_sessions',
    unique: true,
    columns: '(branch_id, lower(register_label))',
    where: ["status = 'open'"],
  },
  {
    name: 'table_sessions_counter_branch_status_idx',
    table: 'table_sessions',
    unique: false,
    columns: '(branch_id, status)',
    where: ['is_counter'],
  },
  {
    name: 'table_sessions_one_active_counter_ticket',
    table: 'table_sessions',
    unique: true,
    columns: '(branch_id, ticket_number)',
    where: ['is_counter', "'open'", "'payment_completed'"],
  },
  {
    name: 'table_sessions_one_active_per_table',
    table: 'table_sessions',
    unique: true,
    columns: '(table_id)',
    where: ["'open'", "'payment_completed'", 'is_counter = false'],
  },
  {
    name: 'tables_one_virtual_per_branch',
    table: 'tables',
    unique: true,
    columns: '(branch_id)',
    where: ['is_virtual'],
  },
  {
    name: 'tax_documents_one_active_boleta_per_bill',
    table: 'tax_documents',
    unique: true,
    columns: '(bill_id)',
    where: ["'boleta_afecta'", "'boleta_exenta'", "'voided'", "'rejected'"],
  },
  {
    name: 'terminal_charges_one_active_per_bill',
    table: 'terminal_charges',
    unique: true,
    columns: '(bill_id)',
    where: ["'pending'", "'sent'", "'unknown'"],
  },
  {
    name: 'terminal_charges_one_active_per_terminal',
    table: 'terminal_charges',
    unique: true,
    columns: '(terminal_id)',
    where: ["'pending'", "'sent'", "'unknown'"],
  },
  {
    name: 'bill_splits_one_active_per_bill_idx',
    table: 'bill_splits',
    unique: true,
    columns: '(bill_id)',
    where: ["'open'", "'partially_paid'"],
  },
  {
    name: 'menus_one_published_per_branch',
    table: 'menus',
    unique: true,
    columns: '(branch_id)',
    where: ["'published'"],
  },
  {
    name: 'orders_unpaid_qr_updated_at_idx',
    table: 'orders',
    unique: false,
    columns: '(updated_at)',
    where: ["'awaiting_payment'", "'payment_failed'"],
  },
  {
    name: 'payments_unpaid_created_at_idx',
    table: 'payments',
    unique: false,
    columns: '(created_at)',
    where: ['paid_at is null'],
  },
  {
    name: 'table_zones_branch_lower_name_key',
    table: 'table_zones',
    unique: true,
    columns: '(branch_id, lower(btrim(name)))',
    where: [],
  },
  {
    name: 'tip_agreements_one_active_per_branch',
    table: 'tip_agreements',
    unique: true,
    columns: '(branch_id)',
    where: ["'active'"],
  },
  {
    name: 'tip_agreements_one_pending_per_branch',
    table: 'tip_agreements',
    unique: true,
    columns: '(branch_id)',
    where: ["'pending'"],
  },
];

const IGNORED_TABLES = new Set(['_prisma_migrations']);

const problems = [];

function report(section, ok, message) {
  if (ok) {
    return;
  }

  problems.push(`[${section}] ${message}`);
}

function readFieldShapes() {
  const shapes = new Map();
  let current = null;

  for (const line of readFileSync(SCHEMA_PATH, 'utf8').split(/\r?\n/)) {
    const open = /^model\s+(\w+)\s*\{/.exec(line);

    if (open) {
      current = open[1];
      continue;
    }

    if (line.startsWith('}')) {
      current = null;
      continue;
    }

    const field = current && /^\s+(\w+)\s+\w+(\[\])?(\?)?(\s|$)/.exec(line);

    if (field) {
      let shape = 'required';

      if (field[2]) {
        shape = 'list';
      } else if (field[3]) {
        shape = 'optional';
      }

      shapes.set(`${current}.${field[1]}`, shape);
    }
  }

  return shapes;
}

function scalarColumns(model) {
  return model.fields.filter(
    (field) => field.kind === 'scalar' || field.kind === 'enum',
  );
}

function tableOf(model) {
  return model.dbName ?? model.name;
}

function columnOf(field) {
  return field.dbName ?? field.name;
}

async function checkTablesAndColumns(client) {
  const tables = await client.query(
    `select table_name from information_schema.tables
      where table_schema = 'public' and table_type = 'BASE TABLE'`,
  );
  const dbTables = new Set(
    tables.rows
      .map((row) => row.table_name)
      .filter((name) => !IGNORED_TABLES.has(name)),
  );
  const modelTables = new Set(datamodel.models.map(tableOf));

  for (const table of modelTables) {
    report('tables', dbTables.has(table), `falta la tabla ${table} en la base`);
  }

  for (const table of dbTables) {
    report(
      'tables',
      modelTables.has(table),
      `la tabla ${table} existe en la base pero no en schema.prisma`,
    );
  }

  const columns = await client.query(
    `select table_name, column_name, is_nullable
       from information_schema.columns where table_schema = 'public'`,
  );
  const byTable = new Map();

  for (const row of columns.rows) {
    if (!byTable.has(row.table_name)) {
      byTable.set(row.table_name, new Map());
    }

    byTable.get(row.table_name).set(row.column_name, row);
  }

  const fieldShapes = readFieldShapes();
  let checked = 0;

  for (const model of datamodel.models) {
    const table = tableOf(model);
    const dbColumns = byTable.get(table);

    if (!dbColumns) {
      continue;
    }

    const expectedNames = new Set();

    for (const field of scalarColumns(model)) {
      const name = columnOf(field);
      const row = dbColumns.get(name);

      expectedNames.add(name);
      checked += 1;
      report('columns', Boolean(row), `falta la columna ${table}.${name}`);

      if (!row) {
        continue;
      }

      const shape = fieldShapes.get(`${model.name}.${field.name}`);

      if (shape && shape !== 'list') {
        const optional = shape === 'optional';

        report(
          'nullability',
          (row.is_nullable === 'YES') === optional,
          `${table}.${name}: schema.prisma ${optional ? 'NULL' : 'NOT NULL'}, base ${row.is_nullable === 'YES' ? 'NULL' : 'NOT NULL'}`,
        );
      }
    }

    for (const name of dbColumns.keys()) {
      report(
        'columns',
        expectedNames.has(name),
        `la columna ${table}.${name} existe en la base pero no en schema.prisma`,
      );
    }
  }

  return { tables: modelTables.size, columns: checked };
}

async function checkEnums(client) {
  const rows = await client.query(
    `select t.typname, e.enumlabel
       from pg_type t
       join pg_enum e on e.enumtypid = t.oid
       join pg_namespace n on n.oid = t.typnamespace
      where n.nspname = 'public'
      order by t.typname, e.enumsortorder`,
  );
  const dbEnums = new Map();

  for (const row of rows.rows) {
    dbEnums.set(row.typname, [
      ...(dbEnums.get(row.typname) ?? []),
      row.enumlabel,
    ]);
  }

  const modelEnums = new Map();

  for (const model of datamodel.models) {
    for (const field of model.fields) {
      if (field.kind !== 'enum') {
        continue;
      }

      const values = prismaClient[field.type];

      report('enums', Boolean(values), `no se pudo leer el enum ${field.type}`);

      if (values) {
        modelEnums.set(field.type, Object.values(values));
      }
    }
  }

  for (const [name, values] of modelEnums) {
    const actual = dbEnums.get(name);

    report('enums', Boolean(actual), `falta el enum ${name} en la base`);

    if (!actual) {
      continue;
    }

    const missing = values.filter((value) => !actual.includes(value));
    const extra = actual.filter((value) => !values.includes(value));

    report(
      'enums',
      missing.length === 0 && extra.length === 0,
      `enum ${name}: faltan en la base [${missing.join(', ')}], sobran en la base [${extra.join(', ')}]`,
    );
  }

  for (const name of dbEnums.keys()) {
    report(
      'enums',
      modelEnums.has(name),
      `el enum ${name} existe en la base pero ningun campo de schema.prisma lo usa`,
    );
  }

  return { enums: modelEnums.size };
}

async function checkRawSqlInvariants(client) {
  const rows = await client.query(
    `select indexname, tablename, indexdef from pg_indexes where schemaname = 'public'`,
  );
  const byName = new Map(rows.rows.map((row) => [row.indexname, row]));

  for (const invariant of RAW_SQL_INVARIANTS) {
    const row = byName.get(invariant.name);

    report('invariants', Boolean(row), `falta el indice ${invariant.name}`);

    if (!row) {
      continue;
    }

    const definition = row.indexdef.replace(/\s+/g, ' ').toLowerCase();
    const [, whereClause = ''] = definition.split(' where ');
    const wherePart = whereClause.replace(/::"[a-z_]+"/gi, '');

    report(
      'invariants',
      row.tablename === invariant.table,
      `${invariant.name}: debe estar en ${invariant.table}, esta en ${row.tablename}`,
    );
    report(
      'invariants',
      definition.startsWith('create unique index') === invariant.unique,
      `${invariant.name}: ${invariant.unique ? 'debe ser UNIQUE' : 'no debe ser UNIQUE'}`,
    );
    report(
      'invariants',
      definition.includes(`using btree ${invariant.columns}`),
      `${invariant.name}: las columnas deben ser ${invariant.columns}`,
    );

    for (const fragment of invariant.where) {
      report(
        'invariants',
        wherePart.includes(fragment),
        `${invariant.name}: el predicado parcial ya no contiene "${fragment}" (WHERE actual: ${whereClause || 'ninguno'})`,
      );
    }
  }

  return { invariants: RAW_SQL_INVARIANTS.length };
}

async function main() {
  const connectionString = process.env.DIRECT_URL ?? process.env.DATABASE_URL;

  if (!connectionString) {
    console.error('Falta DIRECT_URL o DATABASE_URL en el entorno.');
    process.exit(2);
  }

  const client = new pg.Client({ connectionString });

  await client.connect();

  try {
    await client.query('BEGIN READ ONLY');

    const summary = {
      ...(await checkTablesAndColumns(client)),
      ...(await checkEnums(client)),
      ...(await checkRawSqlInvariants(client)),
    };

    await client.query('ROLLBACK');

    console.log(
      `Revisado: ${summary.tables} tablas, ${summary.columns} columnas, ${summary.enums} enums, ${summary.invariants} invariantes SQL.`,
    );
  } finally {
    await client.end();
  }

  if (problems.length > 0) {
    console.error(
      `DRIFT: ${problems.length} diferencias entre schema.prisma y la base.`,
    );

    for (const problem of problems) {
      console.error(`  - ${problem}`);
    }

    process.exit(1);
  }

  for (const invariant of RAW_SQL_INVARIANTS) {
    console.log(`  ok ${invariant.name}`);
  }

  console.log('Sin drift.');
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(2);
});
