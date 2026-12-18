import type { Dataset, Table } from "../pipeline/schema.js";
import { friendly, type Db } from "./database.js";
import { createTableSql, foreignKeys, quote } from "./dialect.js";

/** What a table looks like in the target before loading. */
export interface TargetTable {
  name: string;
  exists: boolean;
  columns: string[];
  rows: number;
}

export type TableAction = "create" | "keep" | "empty" | "recreate";

export interface SchemaPlan {
  tables: { name: string; action: TableAction; reason: string }[];
  /** Statements in order. Foreign keys come after loading. */
  statements: string[];
}

const currentSchema = (db: Db) => ({ postgres: "current_schema()", mysql: "database()", sqlserver: "SCHEMA_NAME()" })[db.dialect];

/** SQL agent tool inspect_target: which tables exist, their columns and row counts. Catalog names in capitals, as SQL Server may be case sensitive. */
export async function inspectTarget(db: Db, dataset: Dataset): Promise<TargetTable[]> {
  const columns = await db.query<{ table_name: string; column_name: string }>(
    `SELECT TABLE_NAME AS table_name, COLUMN_NAME AS column_name FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = ${currentSchema(db)}`,
  );
  return Promise.all(
    dataset.tables.map(async (t) => {
      const found = columns.filter((c) => c.table_name === t.name).map((c) => c.column_name);
      if (!found.length) return { name: t.name, exists: false, columns: [], rows: 0 };
      return { name: t.name, exists: true, columns: found, rows: await countRows(db, t.name) };
    }),
  );
}

export async function countRows(db: Db, table: string): Promise<number> {
  const [row] = await db.query<{ n: string | number }>(`SELECT COUNT(*) AS n FROM ${quote(db.dialect, table)}`);
  return Number(row.n);
}

const sameColumns = (table: Table, found: string[]) =>
  found.length === table.columns.length && table.columns.every((c) => found.includes(c.name));

/**
 * SQL agent tool plan_schema. The target ends up holding exactly this version:
 * missing tables are created, matching empty ones kept, matching ones with rows emptied,
 * and ones with other columns dropped and created again.
 */
export function planSchema(db: Db, dataset: Dataset, target: TargetTable[]): SchemaPlan {
  const d = db.dialect;
  const plan: SchemaPlan = { tables: [], statements: [] };
  // Old foreign keys between these tables would block loading tables in parallel; they are added again at the end.
  for (const t of target.filter((t) => t.exists)) plan.statements.push(`-- drop foreign keys on ${t.name}`);
  for (const table of dataset.tables) {
    const found = target.find((t) => t.name === table.name)!;
    if (!found.exists) {
      plan.tables.push({ name: table.name, action: "create", reason: "Not in the target" });
      plan.statements.push(createTableSql(d, dataset, table));
    } else if (!sameColumns(table, found.columns)) {
      plan.tables.push({ name: table.name, action: "recreate", reason: `Has other columns (${found.columns.length} instead of ${table.columns.length})` });
      plan.statements.push(`DROP TABLE ${quote(d, table.name)}${d === "postgres" ? " CASCADE" : ""}`, createTableSql(d, dataset, table));
    } else if (found.rows > 0) {
      plan.tables.push({ name: table.name, action: "empty", reason: `Same columns, ${found.rows} old rows` });
      plan.statements.push(d !== "mysql" ? `TRUNCATE TABLE ${quote(d, table.name)}` : `DELETE FROM ${quote(d, table.name)}`);
    } else {
      plan.tables.push({ name: table.name, action: "keep", reason: "Same columns, empty" });
    }
  }
  return plan;
}

/**
 * Foreign keys on the given tables, from the database's catalog. On SQL Server also those of other tables that
 * point to them: it has no DROP TABLE ... CASCADE and no switch to turn the checks off.
 */
async function existingForeignKeys(db: Db, tables: string[]): Promise<{ table: string; name: string }[]> {
  if (!tables.length) return [];
  if (db.dialect === "sqlserver") {
    const keys = await db.query<{ table: string; name: string; parent: string }>(
      `SELECT OBJECT_NAME(parent_object_id) AS [table], name, OBJECT_NAME(referenced_object_id) AS parent
       FROM sys.foreign_keys WHERE schema_id = SCHEMA_ID()`,
    );
    return keys.filter((k) => tables.includes(k.table) || tables.includes(k.parent)).map(({ table, name }) => ({ table, name }));
  }
  const rows = await db.query<{ table_name: string; constraint_name: string }>(
    `SELECT table_name AS table_name, constraint_name AS constraint_name FROM information_schema.table_constraints
     WHERE constraint_type = 'FOREIGN KEY' AND table_schema = ${currentSchema(db)}`,
  );
  return rows.filter((r) => tables.includes(r.table_name)).map((r) => ({ table: r.table_name, name: r.constraint_name }));
}

/** SQL agent tool apply_schema: runs the plan. Stops at the first failing statement. */
export async function applySchema(db: Db, dataset: Dataset, target: TargetTable[]): Promise<{ statements: number; droppedForeignKeys: number }> {
  const d = db.dialect;
  const old = await existingForeignKeys(db, target.filter((t) => t.exists).map((t) => t.name));
  for (const fk of old) {
    await run(db, d !== "mysql"
      ? `ALTER TABLE ${quote(d, fk.table)} DROP CONSTRAINT IF EXISTS ${quote(d, fk.name)}`
      : `ALTER TABLE ${quote(d, fk.table)} DROP FOREIGN KEY ${quote(d, fk.name)}`);
  }
  const plan = planSchema(db, dataset, target);
  const statements = plan.statements.filter((s) => !s.startsWith("--"));
  if (d === "mysql") await run(db, "SET FOREIGN_KEY_CHECKS = 0");
  for (const sql of statements) await run(db, sql);
  if (d === "mysql") await run(db, "SET FOREIGN_KEY_CHECKS = 1");
  return { statements: statements.length, droppedForeignKeys: old.length };
}

async function run(db: Db, sql: string) {
  try {
    await db.query(sql);
  } catch (error) {
    throw new Error(`${friendly(error).message} (in: ${sql.split("\n")[0].slice(0, 120)})`);
  }
}

export interface RelationshipResult {
  added: string[];
  /** Foreign keys left out because some rows point to missing parents. */
  skipped: { name: string; orphans: number }[];
}

/** SQL agent tool add_relationships: adds each foreign key once no row points to a missing parent. */
export async function addRelationships(db: Db, dataset: Dataset): Promise<RelationshipResult> {
  const d = db.dialect;
  const result: RelationshipResult = { added: [], skipped: [] };
  for (const fk of foreignKeys(d, dataset)) {
    const [row] = await db.query<{ n: string | number }>(
      `SELECT COUNT(*) AS n FROM ${quote(d, fk.table)} c WHERE c.${quote(d, fk.column)} IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM ${quote(d, fk.parent)} p WHERE p.${quote(d, fk.parentColumn)} = c.${quote(d, fk.column)})`,
    );
    const orphans = Number(row.n);
    if (orphans > 0) {
      result.skipped.push({ name: fk.name, orphans });
      continue;
    }
    await run(db, fk.sql);
    result.added.push(fk.name);
  }
  return result;
}
