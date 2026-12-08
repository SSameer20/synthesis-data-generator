"use client";

import { useCallback, useEffect, useState } from "react";
import { getFiles, getRun, startRun, type FileNode, type Run } from "@/lib/api";
import { FileTree } from "./file-tree";
import { GeneratePanel } from "./generate-panel";
import { SchemaPreview } from "./schema-preview";
import { TablePreview } from "./table-preview";

const POLL_MS = 1000;

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function Dashboard() {
  const [files, setFiles] = useState<FileNode[] | null>(null);
  const [filesError, setFilesError] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  // Kept here, not in the panel, so a run survives browsing files.
  const [run, setRun] = useState<Run | null>(null);

  const refreshFiles = useCallback(async () => {
    try {
      setFiles(await getFiles());
      setFilesError("");
    } catch (error) {
      setFilesError(errorMessage(error));
    }
  }, []);

  useEffect(() => {
    void refreshFiles();
  }, [refreshFiles]);

  async function generate(prompt: string, project?: string) {
    setRun({ status: "running", step: "guardrail" });
    try {
      const { runId } = await startRun(prompt, project);
      let current = await getRun(runId);
      while (current.status === "running") {
        setRun(current);
        await new Promise((resolve) => setTimeout(resolve, POLL_MS));
        current = await getRun(runId);
      }
      await refreshFiles();
      setRun(current);
    } catch (error) {
      setRun({ status: "failed", error: errorMessage(error) });
    }
  }

  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand">Synthesis</div>
        <button className={`nav-item ${selected ? "" : "active"}`} onClick={() => setSelected(null)}>
          Generate
          {run?.status === "running" && <span className="spinner" aria-label="Running" />}
        </button>

        <div className="sidebar-heading">
          <span>Data</span>
          <button className="text-button" onClick={refreshFiles}>Refresh</button>
        </div>
        <nav className="tree" aria-label="Data files">
          {filesError ? (
            <p className="hint error-text">{filesError}</p>
          ) : files?.length === 0 ? (
            <p className="hint">No datasets yet.</p>
          ) : (
            <FileTree nodes={files ?? []} selected={selected} onSelect={setSelected} />
          )}
        </nav>
      </aside>

      <main className="main">
        {/* Hidden rather than unmounted, so a half-written prompt is kept. */}
        <div hidden={selected !== null}>
          <GeneratePanel
            run={run}
            projects={files?.map((f) => f.name) ?? []}
            onGenerate={generate}
            onOpen={setSelected}
          />
        </div>
        {selected?.endsWith(".csv") && <TablePreview key={selected} path={selected} />}
        {selected?.endsWith(".json") && <SchemaPreview key={selected} path={selected} />}
      </main>
    </div>
  );
}
