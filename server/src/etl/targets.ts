import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import * as z from "zod";
import { providerById, providerFor, type ProviderId } from "../capacity/index.js";
import { connect, dialectOf, friendly, type Dialect } from "./database.js";
import { quote } from "./dialect.js";

// Git-ignored: it holds database passwords in plain text (demo only), like api.config.json.
const FILE = path.resolve(process.env.TARGETS_CONFIG ?? path.join(import.meta.dirname, "../../targets.config.json"));

const storeSchema = z.object({
  /** Connection strings as pasted. */
  connections: z.array(z.object({
    id: z.string(), name: z.string().optional(), url: z.string(), addedAt: z.string(),
  })),
  /** Where each project is loaded: a saved connection and a database on its server. */
  projects: z.record(z.string(), z.object({ connectionId: z.string(), database: z.string() })),
  /** Databases whose schema was read as a reference (production, staging). Never used as export targets. */
  sources: z.array(z.object({ connectionId: z.string(), database: z.string() })).default([]),
});
type Store = z.infer<typeof storeSchema>;

function read(): Store {
  if (!existsSync(FILE)) return { connections: [], projects: {}, sources: [] };
  const store = storeSchema.parse(JSON.parse(readFileSync(FILE, "utf8")));
  // Connections saved before names existed.
  store.connections.forEach((c, i) => (c.name ??= `Connection ${i + 1}`));
  return store;
}

/** The name the user gave a connection. The connection string itself never leaves the server. */
const nameOf = (c: Store["connections"][number]) => c.name!;

export const connectionName = z.string().transform((n) => n.replace(/\s+/g, " ").trim()).pipe(z.string().min(1).max(40));

function write(store: Store) {
  writeFileSync(`${FILE}.tmp`, JSON.stringify(store, null, 2), { mode: 0o600 });
  renameSync(`${FILE}.tmp`, FILE);
}

export const databaseOf = (url: string) => decodeURIComponent(new URL(url).pathname.slice(1));

export function withDatabase(url: string, database: string): string {
  const next = new URL(url);
  next.pathname = `/${encodeURIComponent(database)}`;
  return next.toString();
}

/** The connection string without its password, for the browser and logs. */
export function maskUrl(url: string): string {
  const u = new URL(url);
  if (u.password) u.password = "••••";
  u.search = "";
  return decodeURIComponent(u.toString());
}

/** "SaaS-dataset" becomes "saas_dataset": valid unquoted in every database. */
export function toDatabaseName(project: string): string {
  const name = project.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 60);
  return /^[a-z]/.test(name) ? name : `db_${name}`.slice(0, 60);
}

const isYes = (value: string | undefined) => /^(true|yes|1)$/i.test(value ?? "");

/**
 * SQL Server tools hand out "Server=host,1433;Database=x;User Id=sa;Password=..." (ADO.NET) or
 * "jdbc:sqlserver://host:1433;databaseName=x;user=sa;password=...". Both become a sqlserver:// URL; other text stays.
 */
export function toUrl(text: string): string {
  const jdbc = /^jdbc:sqlserver:\/\/([^;]*);?/i.exec(text);
  if (!jdbc && !/^[\w ]+=[^;]*;/.test(text)) return text;
  const values = new Map<string, string>();
  for (const [, key, quoted, braced, value] of (jdbc ? text.slice(jdbc[0].length) : text).matchAll(/([\w ]+?)\s*=\s*(?:"([^"]*)"|\{([^}]*)\}|([^;]*))\s*(?:;|$)/g)) {
    values.set(key.toLowerCase().replaceAll(" ", ""), (quoted ?? braced ?? value).trim());
  }
  const get = (...names: string[]) => names.map((n) => values.get(n)).find((v) => v);
  const server = jdbc?.[1] || get("server", "datasource", "address", "addr", "servername");
  if (!server) return text;
  const [, host, instance, port] = /^(?:tcp:)?([^\\,:]*)(?:\\([^,:]*))?(?:[,:]\s*(\d+))?$/.exec(server) ?? [];
  if (host === undefined) return text;
  const local = ["", ".", "(local)"].includes(host) ? "localhost" : host;
  const portNumber = port ?? get("port", "portnumber");
  const options = new URLSearchParams();
  const instanceName = instance || get("instancename");
  if (instanceName && !portNumber) options.set("instance", instanceName);
  const encrypt = get("encrypt");
  if (encrypt) options.set("encrypt", String(!/^(false|no|0|optional)$/i.test(encrypt)));
  if (isYes(get("trustservercertificate"))) options.set("trustServerCertificate", "true");
  const user = encodeURIComponent(get("userid", "uid", "user", "username") ?? "");
  const password = encodeURIComponent(get("password", "pwd") ?? "");
  return `sqlserver://${user}:${password}@${local}${portNumber ? `:${portNumber}` : ""}/${encodeURIComponent(get("database", "initialcatalog", "databasename") ?? "")}${options.size ? `?${options}` : ""}`;
}

export const urlInput = z
  .string()
  .trim()
  .max(2000)
  .transform(toUrl)
  .refine((url) => {
    try {
      providerFor(url);
      return !!new URL(url).hostname;
    } catch {
      return false;
    }
  }, "Use a postgresql://, mysql://, sqlserver:// or oracle:// connection string with a host.");

/** Products the ETL agent can load into. The others get capacity checks only. */
export const canLoad = (url: string) => ["postgres", "mysql", "sqlserver"].includes(providerFor(url).id);

export interface Target {
  /** Full connection string to the project's database. Server only. */
  url: string;
  dialect: Dialect;
  database: string;
  /** Connection name and database, such as "local-pg / saas_dataset". Safe to show. */
  label: string;
  /** The database is a schema source (production, staging): exports must refuse it. */
  isSource: boolean;
}

/** The database a project loads into, or undefined when none is set. */
export function getTarget(project: string): Target | undefined {
  const store = read();
  const entry = store.projects[project];
  const connection = entry && store.connections.find((c) => c.id === entry.connectionId);
  if (!entry || !connection) return undefined;
  const url = withDatabase(connection.url, entry.database);
  return {
    url, dialect: dialectOf(url), database: entry.database, label: `${nameOf(connection)} / ${entry.database}`,
    isSource: isSource(store, connection.id, entry.database),
  };
}

const isSource = (store: Store, connectionId: string, database: string) =>
  store.sources.some((s) => s.connectionId === connectionId && s.database === database);

/** What the browser may see: no passwords. */
export function getPublicTargets() {
  const store = read();
  return {
    connections: store.connections.map((c) => ({
      id: c.id,
      name: nameOf(c),
      dialect: providerFor(c.url).id,
      exportable: canLoad(c.url),
      sources: store.sources.filter((s) => s.connectionId === c.id).map((s) => s.database),
      projects: Object.entries(store.projects).filter(([, p]) => p.connectionId === c.id).map(([name]) => name),
    })),
    projects: Object.fromEntries(
      Object.entries(store.projects).map(([name, p]) => {
        const target = getTarget(name);
        const connection = store.connections.find((c) => c.id === p.connectionId);
        return [name, { connectionId: p.connectionId, connectionName: connection ? nameOf(connection) : "", database: p.database, dialect: target?.dialect }];
      }),
    ),
  };
}

/** Creates the database on the connection's server unless it exists. Returns true when it was created. */
export async function ensureDatabase(url: string, database: string): Promise<boolean> {
  const dialect = dialectOf(url);
  // Connect to the server without the new database: Postgres needs some other database, MySQL none.
  // The string's own database may be the one that was dropped, so Postgres falls back to "postgres".
  const named = databaseOf(url);
  const db = dialect === "postgres"
    ? await connect(withDatabase(url, named && named !== database ? named : "postgres")).catch(() => connect(withDatabase(url, "postgres")))
    : await connect(withDatabase(url, dialect === "sqlserver" ? "master" : ""));
  try {
    if (dialect === "sqlserver") {
      const found = await db.query("SELECT 1 AS found FROM sys.databases WHERE name = @p1", [database]);
      if (found.length) return false;
      await db.query(`CREATE DATABASE ${quote(dialect, database)}`);
      return true;
    }
    if (dialect === "postgres") {
      const found = await db.query("SELECT 1 FROM pg_database WHERE datname = $1", [database]);
      if (found.length) return false;
      await db.query(`CREATE DATABASE ${quote(dialect, database)}`);
      return true;
    }
    const found = await db.query("SELECT 1 FROM information_schema.schemata WHERE schema_name = ?", [database]);
    if (found.length) return false;
    await db.query(`CREATE DATABASE IF NOT EXISTS ${quote(dialect, database)}`);
    return true;
  } catch (error) {
    throw friendly(error);
  } finally {
    await db.close();
  }
}

export type TargetInput =
  /** A pasted connection string. Its database is used, or a new one named after the project when it has none or `createDatabase`. */
  | { name: string; url: string; createDatabase: boolean }
  /** A connection saved for another project: a new database named after this project, on the same server. */
  | { connectionId: string };

/** Checks the connection, creates the database when asked, and saves the target. */
export async function setTarget(project: string, input: TargetInput): Promise<Target> {
  const store = read();
  let connection: Store["connections"][number] | undefined;
  let database: string;
  if ("connectionId" in input) {
    connection = store.connections.find((c) => c.id === input.connectionId);
    if (!connection) throw new TargetError("This saved connection no longer exists.");
    assertCanLoad(connection.url);
    database = toDatabaseName(project);
    // A schema read from production must not be overwritten: test data goes to its own database.
    if (isSource(store, connection.id, database)) database = `${database}_test_data`.slice(0, 63);
    await ensureDatabase(connection.url, database);
  } else {
    assertCanLoad(input.url);
    const named = databaseOf(input.url);
    database = input.createDatabase || !named ? toDatabaseName(project) : named;
    const known = store.connections.find((c) => c.url === input.url);
    if (known && isSource(store, known.id, database)) {
      if (database === named && !input.createDatabase) throw new TargetError(`${database} is the database this schema was read from. Export to a new database instead.`);
      database = `${database}_test_data`.slice(0, 63);
    }
    if (database !== named) await ensureDatabase(input.url, database);
    const db = await connect(withDatabase(input.url, database)); // proves the database is reachable
    await db.close();
    connection = store.connections.find((c) => c.url === input.url);
    if (!connection) {
      assertNameFree(store, input.name);
      connection = { id: randomUUID(), name: input.name, url: input.url, addedAt: new Date().toISOString() };
      store.connections.push(connection);
    }
  }
  store.projects[project] = { connectionId: connection.id, database };
  write(store);
  return getTarget(project)!;
}

export function removeTarget(project: string) {
  const store = read();
  delete store.projects[project];
  write(store);
}

/** Keeps the target after a project is renamed. */
export function renameTarget(from: string, to: string) {
  const store = read();
  if (!store.projects[from]) return;
  store.projects[to] = store.projects[from];
  delete store.projects[from];
  write(store);
}

/** Saves a server from Settings, after checking that it answers. Projects then reuse it from the export dialog. */
function assertNameFree(store: Store, name: string, except?: string) {
  if (store.connections.some((c) => c.id !== except && nameOf(c).toLowerCase() === name.toLowerCase())) {
    throw new TargetError(`A connection named "${name}" already exists.`);
  }
}

function assertCanLoad(url: string) {
  if (!canLoad(url)) throw new TargetError(`Loading into ${providerFor(url).label} is not supported yet; ask the chat about its capacity instead. Export to SQL Server, PostgreSQL or MySQL.`);
}

export async function addConnection(name: string, dialect: ProviderId, url: string): Promise<{ id: string; name: string }> {
  const provider = providerFor(url);
  if (provider.id !== dialect) throw new TargetError(`This connection string is ${provider.label}, not ${providerById(dialect).label}.`);
  // Postgres needs some database to connect to; the others connect without one.
  const probe = await provider.connect(dialect === "postgres" ? withDatabase(url, databaseOf(url) || "postgres") : url).catch((error) => {
    throw friendly(error);
  });
  await probe.close();
  const store = read();
  const same = store.connections.find((c) => c.url === url);
  if (same) throw new TargetError(`This connection is already saved as "${nameOf(same)}".`);
  assertNameFree(store, name);
  const connection = { id: randomUUID(), name, url, addedAt: new Date().toISOString() };
  store.connections.push(connection);
  write(store);
  return { id: connection.id, name };
}

export function renameConnection(id: string, name: string): boolean {
  const store = read();
  const connection = store.connections.find((c) => c.id === id);
  if (!connection) return false;
  assertNameFree(store, name, id);
  connection.name = name;
  write(store);
  return true;
}

/** The connection string of a saved connection pointed at one of its databases. Server only. */
export function connectionUrl(id: string, database?: string): string | undefined {
  const connection = read().connections.find((c) => c.id === id);
  if (!connection) return undefined;
  if (database === undefined) return providerFor(connection.url).id === "postgres" ? withDatabase(connection.url, databaseOf(connection.url) || "postgres") : connection.url;
  return withDatabase(connection.url, database);
}

/** Remembers a database whose schema was read, so no export ever writes into it. */
export function markSource(connectionId: string, database: string) {
  const store = read();
  if (isSource(store, connectionId, database)) return;
  store.sources.push({ connectionId, database });
  write(store);
}

/** A connection is removed only when no project uses it. */
export function removeConnection(id: string): boolean {
  const store = read();
  if (Object.values(store.projects).some((p) => p.connectionId === id)) return false;
  store.connections = store.connections.filter((c) => c.id !== id);
  store.sources = store.sources.filter((s) => s.connectionId !== id);
  write(store);
  return true;
}

export class TargetError extends Error {}
