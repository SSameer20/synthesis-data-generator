"use client";

import { useEffect, useRef, useState } from "react";
import { errorMessage } from "@/lib/api";

interface Props {
  kind: "project" | "chat" | "connection" | "job";
  current: string;
  /** Returns what is wrong with a name, if anything. */
  validate: (name: string) => string | undefined;
  /** Saves the name. A thrown error is shown in the dialog. */
  onSave: (name: string) => Promise<void>;
  onClose: () => void;
}

export function RenameDialog({ kind, current, validate, onSave, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [value, setValue] = useState(current);
  const [saving, setSaving] = useState(false);
  const [serverError, setServerError] = useState("");

  useEffect(() => {
    dialog.current?.showModal();
  }, []);

  const name = value.trim();
  const issue = (name && validate(name)) || serverError;

  async function save() {
    setSaving(true);
    try {
      await onSave(name);
    } catch (error) {
      setServerError(errorMessage(error));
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
        <h2 id="rename-title">Rename {kind}</h2>
        <input
          autoFocus
          aria-label={`${kind[0].toUpperCase()}${kind.slice(1)} name`}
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
          <button className="button primary" disabled={saving || !name || name === current || !!issue}>Save</button>
        </div>
      </form>
    </dialog>
  );
}
