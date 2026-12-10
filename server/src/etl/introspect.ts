import type { Db } from "./database.js";
import { quote } from "./dialect.js";

const MYSQL_SYSTEM = ["information_schema", "mysql", "performance_schema", "sys"];

/** Databases on the server that the saved user may open. */
export async function listDatabases(db: Db): Promise<string[]> {
  if (db.dialect === "postgres") {
    const rows = await db.query<{ name: string }>(
      "SELECT datname AS name FROM pg_database WHERE NOT datistemplate AND has_database_privilege(datname, 'CONNECT') ORDER BY datname",
    );
    return rows.map((r) => r.name);
  }
  const rows = await db.query<{ name: string }>("SELECT schema_name AS name FROM information_schema.schemata ORDER BY schema_name");
  return rows.map((r) => r.name).filter((n) => !MYSQL_SYSTEM.includes(n));
}

interface ColumnInfo {
  table: string;
  name: string;
  type: string;
  nullable: boolean;
  comment: string | null;
}

interface ConstraintInfo {
  table: string;
  name: string;
  /** Such as "PRIMARY KEY (id)" or "FOREIGN KEY (user_id) REFERENCES users(id)". */
  definition: string;
}

export interface SchemaSnapshot {
  database: string;
  dialect: Db["dialect"];
  tables: { name: string; rows: number; comment: string | null }[];
  columns: ColumnInfo[];
  constraints: ConstraintInfo[];
}

/**
 * Reads the design of the connected database from its catalog: tables, columns, types, NOT NULL,
 * keys, unique and check constraints, enum values, comments, and estimated row counts.
 * No row of data is read.
 */
export async function readSchemaSnapshot(db: Db, database: string): Promise<SchemaSnapshot> {
  return db.dialect === "postgres" ? readPostgres(db, database) : readMysql(db, database);
}

async function readPostgres(db: Db, database: string): Promise<SchemaSnapshot> {
  const tables = await db.query<{ name: string; rows: string; comment: string | null }>(
    `SELECT c.relname AS name, GREATEST(c.reltuples, 0)::bigint AS rows, obj_description(c.oid, 'pg_class') AS comment
     FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = current_schema() AND c.relkind IN ('r', 'p') AND NOT c.relispartition ORDER BY c.relname`,
  );
  // format_type gives the type as written in DDL, such as varchar(120) or numeric(10,2).
  const columns = await db.query<{ table: string; name: string; type: string; nullable: boolean; comment: string | null; enum: string[] | null }>(
    `SELECT c.relname AS table, a.attname AS name, format_type(a.atttypid, a.atttypmod) AS type, NOT a.attnotnull AS nullable,
            col_description(c.oid, a.attnum) AS comment,
            (SELECT array_agg(e.enumlabel::text ORDER BY e.enumsortorder) FROM pg_enum e WHERE e.enumtypid = a.atttypid) AS enum
     FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = current_schema() AND c.relkind IN ('r', 'p') AND NOT c.relispartition AND a.attnum > 0 AND NOT a.attisdropped
     ORDER BY c.relname, a.attnum`,
  );
  const constraints = await db.query<{ table: string; name: string; definition: string }>(
    `SELECT c.relname AS table, k.conname AS name, pg_get_constraintdef(k.oid) AS definition
     FROM pg_constraint k JOIN pg_class c ON c.oid = k.conrelid JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = current_schema() AND k.contype IN ('p', 'u', 'f', 'c')
     ORDER BY c.relname, CASE k.contype WHEN 'p' THEN 0 WHEN 'u' THEN 1 WHEN 'c' THEN 2 ELSE 3 END, k.conname`,
  );
  // An enum column becomes text with a CHECK listing its values, so the copy needs no custom types.
  const enumChecks: ConstraintInfo[] = columns
    .filter((c) => c.enum?.length)
    .map((c) => ({
      table: c.table,
      name: `${c.table}_${c.name}_values`,
      definition: `CHECK (${quote("postgres", c.name)} IN (${parseArray(c.enum!).map((v) => `'${v.replaceAll("'", "''")}'`).join(", ")}))`,
    }));
  return {
    database,
    dialect: "postgres",
    tables: tables.map((t) => ({ name: t.name, rows: Number(t.rows), comment: t.comment })),
    columns: columns.map((c) => ({ table: c.table, name: c.name, type: c.enum?.length ? "text" : c.type, nullable: c.nullable, comment: c.comment })),
    constraints: [...constraints, ...enumChecks],
  };
}

/** pg returns arrays of custom types as "{a,b}" text. */
function parseArray(value: string[] | string): string[] {
  if (Array.isArray(value)) return value;
  return value.replace(/^\{|\}$/g, "").split(",").map((v) => v.replace(/^"|"$/g, ""));
}

async function readMysql(db: Db, database: string): Promise<SchemaSnapshot> {
  const tables = await db.query<{ name: string; rows: string | null; comment: string | null }>(
    `SELECT table_name AS name, table_rows AS \`rows\`, table_comment AS comment FROM information_schema.tables
     WHERE table_schema = database() AND table_type = 'BASE TABLE' ORDER BY table_name`,
  );
  // column_type keeps lengths and enum values, such as enum('active','closed').
  const columns = await db.query<{ table: string; name: string; type: string; nullable: string; comment: string | null }>(
    `SELECT table_name AS \`table\`, column_name AS name, column_type AS type, is_nullable AS nullable, column_comment AS comment
     FROM information_schema.columns WHERE table_schema = database() ORDER BY table_name, ordinal_position`,
  );
  const keys = await db.query<{ table: string; name: string; kind: string; column: string; parent: string | null; parentColumn: string | null }>(
    `SELECT k.table_name AS \`table\`, k.constraint_name AS name, t.constraint_type AS kind, k.column_name AS \`column\`,
            k.referenced_table_name AS parent, k.referenced_column_name AS parentColumn
     FROM information_schema.key_column_usage k
     JOIN information_schema.table_constraints t
       ON t.constraint_schema = k.constraint_schema AND t.table_name = k.table_name AND t.constraint_name = k.constraint_name
     WHERE k.table_schema = database() ORDER BY k.table_name, k.constraint_name, k.ordinal_position`,
  );
  const grouped = new Map<string, typeof keys>();
  for (const k of keys) grouped.set(`${k.table}\u0001${k.name}`, [...(grouped.get(`${k.table}\u0001${k.name}`) ?? []), k]);
  const q = (n: string) => quote("mysql", n);
  const constraints: ConstraintInfo[] = [...grouped.values()].map((parts) => {
    const [first] = parts;
    const cols = parts.map((p) => q(p.column)).join(", ");
    const definition =
      first.kind === "PRIMARY KEY" ? `PRIMARY KEY (${cols})`
        : first.kind === "UNIQUE" ? `UNIQUE (${cols})`
          : `FOREIGN KEY (${cols}) REFERENCES ${q(first.parent!)} (${parts.map((p) => q(p.parentColumn!)).join(", ")})`;
    return { table: first.table, name: first.name, definition };
  });
  // CHECK constraints exist from MySQL 8.0.16; older servers have no such view.
  const checks = await db
    .query<{ table: string; name: string; clause: string }>(
      `SELECT t.table_name AS \`table\`, c.constraint_name AS name, c.check_clause AS clause
       FROM information_schema.check_constraints c JOIN information_schema.table_constraints t
         ON t.constraint_schema = c.constraint_schema AND t.constraint_name = c.constraint_name AND t.constraint_type = 'CHECK'
       WHERE c.constraint_schema = database()`,
    )
    .catch(() => []);
  return {
    database,
    dialect: "mysql",
    tables: tables.map((t) => ({ name: t.name, rows: Number(t.rows ?? 0), comment: t.comment || null })),
    columns: columns.map((c) => ({ table: c.table, name: c.name, type: c.type, nullable: c.nullable === "YES", comment: c.comment || null })),
    constraints: [...constraints, ...checks.map((c) => ({ table: c.table, name: c.name, definition: `CHECK (${c.clause})` }))],
  };
}

const sqlText = (text: string) => `'${text.replaceAll("'", "''")}'`;

/**
 * The snapshot as a .sql file of CREATE TABLE statements, for the chat to attach as the schema to follow.
 * Foreign keys reference parents by name, so load order does not matter to the reader.
 */
export function snapshotToSql(s: SchemaSnapshot, connectionName: string): string {
  const q = (n: string) => quote(s.dialect, n);
  const out = [
    `-- Schema reference: database ${s.database} (${s.dialect === "postgres" ? "PostgreSQL" : "MySQL"}) on connection "${connectionName}".`,
    `-- Read from the catalog only; no rows were read. ${s.tables.length} tables.`,
    "-- Replicate these tables, columns, types, keys and constraints exactly. Row counts are the source's estimates.",
    "",
  ];
  for (const table of s.tables) {
    const columns = s.columns.filter((c) => c.table === table.name);
    const lines = [
      ...columns.map((c) => `  ${q(c.name)} ${c.type}${c.nullable ? "" : " NOT NULL"}`),
      ...s.constraints.filter((c) => c.table === table.name).map((c) => `  CONSTRAINT ${q(c.name)} ${c.definition}`),
    ];
    out.push(`-- ${table.name}: about ${table.rows} rows in the source${table.comment ? `. ${table.comment.replace(/\s+/g, " ")}` : ""}`);
    out.push(`CREATE TABLE ${q(table.name)} (\n${lines.join(",\n")}\n);`);
    for (const c of columns.filter((c) => c.comment)) {
      out.push(
        s.dialect === "postgres"
          ? `COMMENT ON COLUMN ${q(table.name)}.${q(c.name)} IS ${sqlText(c.comment!)};`
          : `-- ${table.name}.${c.name}: ${c.comment!.replace(/\s+/g, " ")}`,
      );
    }
    out.push("");
  }
  return out.join("\n").trim();
}
