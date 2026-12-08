"use client";

import { useEffect, useRef, useState } from "react";
import { renameProject } from "@/lib/api";

// Same rule as the server.
const VALID_NAME = /^[A-Za-z0-9](?:[A-Za-z0-9 _-]{0,62}[A-Za-z0-9_-])?$/;

interface Props {
  project: string;
  projects: string[];
  onRenamed: (name: string) => void;
  onClose: () => void;
}

export function RenameDialog({ project, projects, onRenamed, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [value, setValue] = useState(project);
  const [saving, setSaving] = useState(false);
  const [serverError, setServerError] = useState("");

  useEffect(() => {
    dialog.current?.showModal();
  }, []);

  const name = value.trim();
  const taken = projects.some((p) => p !== project && p.toLowerCase() === name.toLowerCase());
  const issue = taken
    ? "A project with this name already exists."
    : name && !VALID_NAME.test(name)
      ? "Use up to 64 letters, numbers, spaces, hyphens or underscores."
      : serverError;

  async function save() {
    setSaving(true);
    try {
      onRenamed((await renameProject(project, name)).name);
    } catch (error) {
      setServerError(error instanceof Error ? error.message : String(error));
      setSaving(false);
    }
  }

  return (
    <dialog ref={dialog} onClose={onClose} aria-labelledby="rename-title">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <h2 id="rename-title">Rename project</h2>
        <input
          autoFocus
          aria-label="Project name"
          aria-invalid={!!issue}
          aria-describedby="rename-issue"
          value={value}
          onFocus={(e) => e.target.select()}
          onChange={(e) => {
            setValue(e.target.value);
            setServerError("");
          }}
        />
        <p id="rename-issue" className="error-text" role="status">{issue}</p>
        <div className="dialog-actions">
          <button type="button" className="button" onClick={onClose}>Cancel</button>
          <button className="button primary" disabled={saving || !name || name === project || !!issue}>Save</button>
        </div>
      </form>
    </dialog>
  );
}
