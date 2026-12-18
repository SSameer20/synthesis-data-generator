import PDFDocument from "pdfkit";
import { PRODUCTS, type Dialect } from "./database.js";
import type { BatchInfo } from "./etl-agent.js";
import type { ExportJob } from "./exports.js";

const COLORS = { text: "#1d1b22", muted: "#6b6876", line: "#e3e0ea", accent: "#5b3fd1", head: "#f4f2f8", green: "#1d5f33", amber: "#74500a", red: "#94211c" };
const MARGIN = 48;

const STATUS: Record<ExportJob["status"], { label: string; color: string }> = {
  running: { label: "Running", color: COLORS.accent },
  done: { label: "Completed", color: COLORS.green },
  partial: { label: "Completed with issues", color: COLORS.amber },
  failed: { label: "Failed", color: COLORS.red },
};

const STEP_NAMES: Record<string, string> = {
  start_export: "Start export",
  ensure_database: "Ensure database exists (SQL agent)",
  inspect_target: "Inspect target (SQL agent)",
  plan_schema: "Plan schema (SQL agent)",
  check_capacity: "Capacity check (SQL agent)",
  apply_schema: "Create schema (SQL agent)",
  check_source: "Check source files",
  queue_batches: "Queue batches",
  run_queue: "Load batches",
  retry_failed: "Retry failed batches",
  quality_check: "Quality check",
  load_missing: "Load missing rows",
  add_relationships: "Add foreign keys (SQL agent)",
};

export function formatMs(ms: number | undefined): string {
  if (ms === undefined || Number.isNaN(ms)) return "–";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  return `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`;
}

const n = (value: number | undefined) => (value === undefined ? "–" : value.toLocaleString("en"));
const time = (iso: string | undefined) => (iso ? new Date(iso).toISOString().replace("T", " ").slice(0, 19) + " UTC" : "–");

/** Batch time figures for the report and the page. */
export function batchStats(batches: BatchInfo[]) {
  const timed = batches.filter((b) => b.durationMs !== undefined && b.status === "done");
  const durations = timed.map((b) => b.durationMs!);
  const total = durations.reduce((a, b) => a + b, 0);
  return {
    count: batches.filter((b) => b.status !== "split").length,
    done: batches.filter((b) => b.status === "done").length,
    failed: batches.filter((b) => b.status === "failed").length,
    split: batches.filter((b) => b.status === "split").length,
    retried: batches.filter((b) => b.attempts > 1 || !!b.parent).length,
    rows: timed.reduce((a, b) => a + b.rows, 0),
    totalMs: total,
    averageMs: durations.length ? total / durations.length : undefined,
    minMs: durations.length ? Math.min(...durations) : undefined,
    maxMs: durations.length ? Math.max(...durations) : undefined,
  };
}

/** Each tool the agents ran, in order, with its time. Insert batches are summed under their step. */
export function stepTimeline(job: ExportJob) {
  return job.activity
    .filter((a) => a.tool && a.tool !== "insert_batch")
    .map((a) => ({ step: STEP_NAMES[a.tool!] ?? a.tool!, agent: a.agent === "sql" ? "SQL agent" : "ETL agent", result: a.event, durationMs: a.durationMs, error: a.error }));
}

interface Column {
  label: string;
  width: number;
  align?: "left" | "right";
}

/** A clean, sectioned PDF report of one export. */
export function exportReport(job: ExportJob): Promise<Buffer> {
  const doc = new PDFDocument({ size: "A4", margin: MARGIN, bufferPages: true, info: { Title: `Export report: ${job.name}`, } });
  const chunks: Buffer[] = [];
  doc.on("data", (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve) => doc.on("end", () => resolve(Buffer.concat(chunks))));
  const width = doc.page.width - MARGIN * 2;
  const bottom = () => doc.page.height - MARGIN - 20;
  const ensure = (space: number) => {
    if (doc.y + space > bottom()) doc.addPage();
  };

  const heading = (text: string) => {
    ensure(60);
    doc.moveDown(0.8);
    doc.font("Helvetica-Bold").fontSize(13).fillColor(COLORS.text).text(text, MARGIN, doc.y);
    const y = doc.y + 3;
    doc.moveTo(MARGIN, y).lineTo(MARGIN + width, y).lineWidth(0.6).strokeColor(COLORS.line).stroke();
    doc.y = y + 8;
  };
  const paragraph = (text: string, color = COLORS.text) => {
    ensure(20);
    doc.font("Helvetica").fontSize(9.5).fillColor(color).text(text, MARGIN, doc.y, { width });
    doc.moveDown(0.3);
  };
  const pairs = (rows: [string, string][]) => {
    for (const [label, value] of rows) {
      ensure(16);
      const y = doc.y;
      doc.font("Helvetica").fontSize(9.5).fillColor(COLORS.muted).text(label, MARGIN, y, { width: 150 });
      doc.font("Helvetica").fillColor(COLORS.text).text(value, MARGIN + 155, y, { width: width - 155 });
      doc.y = Math.max(doc.y, y + 14);
    }
  };
  const table = (columns: Column[], rows: string[][], colors?: (row: number, col: number) => string | undefined) => {
    const scale = width / columns.reduce((a, c) => a + c.width, 0);
    const widths = columns.map((c) => c.width * scale);
    const drawHeader = () => {
      const y = doc.y;
      doc.rect(MARGIN, y, width, 18).fill(COLORS.head);
      let x = MARGIN;
      doc.font("Helvetica-Bold").fontSize(8.5).fillColor(COLORS.muted);
      columns.forEach((c, i) => {
        doc.text(c.label, x + 5, y + 5, { width: widths[i] - 10, align: c.align ?? "left", lineBreak: false });
        x += widths[i];
      });
      doc.y = y + 18;
    };
    ensure(40);
    drawHeader();
    rows.forEach((row, r) => {
      doc.font("Helvetica").fontSize(8.5);
      const height = Math.max(16, ...row.map((cell, i) => doc.heightOfString(cell, { width: widths[i] - 10 }) + 7));
      if (doc.y + height > bottom()) {
        doc.addPage();
        drawHeader();
      }
      const y = doc.y;
      let x = MARGIN;
      row.forEach((cell, i) => {
        doc.fillColor(colors?.(r, i) ?? COLORS.text).text(cell, x + 5, y + 4, { width: widths[i] - 10, align: columns[i].align ?? "left" });
        x += widths[i];
      });
      doc.moveTo(MARGIN, y + height).lineTo(MARGIN + width, y + height).lineWidth(0.4).strokeColor(COLORS.line).stroke();
      doc.y = y + height;
    });
    doc.moveDown(0.5);
  };

  const status = STATUS[job.status];
  const totalMs = job.finishedAt ? Date.parse(job.finishedAt) - Date.parse(job.startedAt) : undefined;
  const stats = batchStats(job.batches);
  const steps = stepTimeline(job);
  const loaded = job.tables.reduce((a, t) => a + t.loadedRows, 0);
  const valid = job.tables.reduce((a, t) => a + t.validRows, 0);
  const source = job.tables.reduce((a, t) => a + t.sourceRows, 0);
  const inTarget = job.tables.reduce((a, t) => a + (t.targetRows ?? 0), 0);
  const tokens = job.activity.reduce((a, x) => a + (x.tokens ?? 0), 0);
  const loadMs = job.activity.filter((a) => a.tool === "run_queue" || a.tool === "retry_failed" || a.tool === "load_missing").reduce((a, x) => a + (x.durationMs ?? 0), 0);

  // Title block
  doc.font("Helvetica").fontSize(9).fillColor(COLORS.accent).text("ETL REPORT", MARGIN, MARGIN);
  doc.moveDown(0.3);
  doc.font("Helvetica-Bold").fontSize(20).fillColor(COLORS.text).text(job.name, { width });
  doc.font("Helvetica").fontSize(10).fillColor(COLORS.muted).text(`${job.project} / ${job.version}  to  ${job.target.label} (${PRODUCTS[job.target.dialect as Dialect] ?? job.target.dialect})`);
  doc.moveDown(0.6);
  const badgeY = doc.y;
  doc.roundedRect(MARGIN, badgeY, 150, 22, 4).fill(status.color);
  doc.font("Helvetica-Bold").fontSize(10).fillColor("#ffffff").text(status.label, MARGIN, badgeY + 6, { width: 150, align: "center" });
  doc.y = badgeY + 30;

  // Key figures
  const figures: [string, string][] = [
    ["Total time", formatMs(totalMs)],
    ["Rows in target", `${n(inTarget)} / ${n(valid)}`],
    ["Batches", `${n(stats.count)} (${n(stats.failed)} failed)`],
    ["Avg batch time", formatMs(stats.averageMs)],
  ];
  const boxWidth = (width - 3 * 8) / 4;
  const boxY = doc.y;
  figures.forEach(([label, value], i) => {
    const x = MARGIN + i * (boxWidth + 8);
    doc.roundedRect(x, boxY, boxWidth, 46, 6).lineWidth(0.6).strokeColor(COLORS.line).stroke();
    doc.font("Helvetica").fontSize(8).fillColor(COLORS.muted).text(label.toUpperCase(), x + 10, boxY + 9, { width: boxWidth - 20 });
    doc.font("Helvetica-Bold").fontSize(13).fillColor(COLORS.text).text(value, x + 10, boxY + 22, { width: boxWidth - 20 });
  });
  doc.y = boxY + 56;

  heading("1. Summary");
  pairs([
    ["Export", job.name],
    ["Project / version", `${job.project} / ${job.version}`],
    ["Target", `${job.target.label} (${job.target.dialect})`],
    ["Status", status.label],
    ["Started", time(job.startedAt)],
    ["Finished", time(job.finishedAt)],
    ["Total time", formatMs(totalMs)],
    ["Source rows", `${n(source)} (${n(source - valid)} left out by source checks)`],
    ["Loaded / in target", `${n(loaded)} loaded, ${n(inTarget)} in target`],
    ["LLM tokens", n(tokens)],
    ["Report created", time(new Date().toISOString())],
  ]);
  if (job.error) {
    heading("Failure reason");
    paragraph(job.error, COLORS.red);
  }

  heading("2. Process timeline");
  paragraph("Every tool the agents called, in order. The SQL agent owns the target schema; the ETL agent owns batches, retries and quality checks.", COLORS.muted);
  const stepTotal = steps.reduce((a, s) => a + (s.durationMs ?? 0), 0);
  table(
    [{ label: "#", width: 4 }, { label: "Step", width: 26 }, { label: "Agent", width: 12 }, { label: "Result", width: 44 }, { label: "Time", width: 10, align: "right" }, { label: "Share", width: 8, align: "right" }],
    steps.map((s, i) => [String(i + 1), s.step, s.agent, s.error ? `Failed: ${s.error}` : s.result, formatMs(s.durationMs), stepTotal && s.durationMs ? `${Math.round((s.durationMs / stepTotal) * 100)}%` : "–"]),
    (r, c) => (c === 3 && steps[r].error ? COLORS.red : undefined),
  );

  heading("3. Schema plan and tables");
  table(
    [{ label: "Table", width: 22 }, { label: "Schema action", width: 14 }, { label: "Source", width: 11, align: "right" }, { label: "Valid", width: 11, align: "right" }, { label: "Loaded", width: 11, align: "right" }, { label: "In target", width: 11, align: "right" }, { label: "Check", width: 14 }],
    job.tables.map((t) => [t.name, t.action ?? "–", n(t.sourceRows), n(t.validRows), n(t.loadedRows), n(t.targetRows), t.status === "checked" ? "Matches" : t.status]),
    (r, c) => (c === 6 ? (job.tables[r].status === "checked" ? COLORS.green : job.tables[r].status === "mismatch" || job.tables[r].status === "failed" ? COLORS.red : undefined) : undefined),
  );

  heading("4. Batches");
  pairs([
    ["Batches", `${n(stats.count)} loaded in parallel by 4 workers`],
    ["Done / failed / split", `${n(stats.done)} / ${n(stats.failed)} / ${n(stats.split)}`],
    ["Retried", n(stats.retried)],
    ["Load time (wall clock)", formatMs(loadMs)],
    ["Sum of batch times", `${formatMs(stats.totalMs)} (4 workers in parallel)`],
    ["Average batch time", formatMs(stats.averageMs)],
    ["Fastest / slowest", `${formatMs(stats.minMs)} / ${formatMs(stats.maxMs)}`],
    ["Rows per second", loadMs ? n(Math.round((stats.rows / loadMs) * 1000)) : "–"],
  ]);
  doc.moveDown(0.4);
  const STEP: Record<string, string> = { run_queue: "Load", retry_failed: "Retry", load_missing: "Repair" };
  table(
    [{ label: "Batch", width: 20 }, { label: "Step", width: 9 }, { label: "Table", width: 18 }, { label: "Rows", width: 16, align: "right" }, { label: "Tries", width: 7, align: "right" }, { label: "Time", width: 10, align: "right" }, { label: "Status", width: 20 }],
    job.batches.map((b) => [b.id, STEP[b.tool] ?? b.tool, b.table, `${n(b.rows)} (${b.firstRow}–${b.lastRow})`, String(b.attempts), formatMs(b.durationMs), b.error ? `${b.status}: ${b.error}` : b.status]),
    (r, c) => (c === 6 ? (job.batches[r].status === "done" ? COLORS.green : job.batches[r].status === "failed" ? COLORS.red : job.batches[r].status === "split" ? COLORS.amber : undefined) : undefined),
  );

  heading("5. Quality checks");
  const checks = job.activity.filter((a) => a.tool === "check_capacity" || a.tool === "quality_check" || a.tool === "check_source" || a.tool === "add_relationships");
  if (checks.length) {
    table(
      [{ label: "Check", width: 22 }, { label: "Result", width: 68 }, { label: "Time", width: 10, align: "right" }],
      checks.map((a) => [STEP_NAMES[a.tool!] ?? a.tool!, a.error ? `Failed: ${a.error}` : a.event, formatMs(a.durationMs)]),
    );
  }
  paragraph("Quality check compares row counts, keys missing in the target and 25 sampled rows per table cell by cell. Missing or different rows are loaded again, at most twice.", COLORS.muted);

  heading("6. Issues");
  if (job.issues.length) for (const issue of job.issues) paragraph(`•  ${issue}`, COLORS.amber);
  else paragraph("No issues. Every table in the target matches the source.", COLORS.green);

  heading("7. Final status");
  paragraph(
    job.status === "done" ? `The export completed in ${formatMs(totalMs)}. ${n(inTarget)} rows in ${job.tables.length} tables match the source, with keys and relationships in place.`
      : job.status === "partial" ? `The export finished in ${formatMs(totalMs)} with ${job.issues.length} issue${job.issues.length === 1 ? "" : "s"} listed above. ${n(inTarget)} of ${n(valid)} valid rows are in the target.`
      : job.status === "failed" ? `The export failed after ${formatMs(totalMs)}: ${job.error ?? "see the timeline above"}.`
      : "The export is still running; this report shows its progress so far.",
    status.color,
  );

  // Page numbers
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    // Writing below the bottom margin would make pdfkit add a blank page.
    doc.page.margins.bottom = 0;
    doc.font("Helvetica").fontSize(8).fillColor(COLORS.muted).text(`${job.name} · page ${i + 1} of ${range.count}`, MARGIN, doc.page.height - MARGIN + 10, { width, align: "right", lineBreak: false });
  }
  doc.end();
  return done;
}
