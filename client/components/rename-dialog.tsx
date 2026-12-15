"use client";

import { useEffect, useRef, useState } from "react";
import { errorMessage } from "@/lib/api";
import { useI18n } from "@/lib/i18n";
import type { Text } from "@/lib/translate";

const TITLES = { project: "Rename project", chat: "Rename chat", connection: "Rename connection", job: "Rename job" } as const satisfies Record<string, Text>;

interface Props {
  kind: keyof typeof TITLES;
  current: string;
  /** Returns what is wrong with a name, if anything. */
  validate: (name: string) => string | undefined;
  /** Saves the name. A thrown error is shown in the dialog. */
  onSave: (name: string) => Promise<void>;
  onClose: () => void;
}

export function RenameDialog({ kind, current, validate, onSave, onClose }: Props) {
  const { tr, msg } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  const [value, setValue] = useState(current);
  const [saving, setSaving] = useState(false);
  const [serverError, setServerError] = useState("");

  useEffect(() => {
    dialog.current?.showModal();
  }, []);

  const name = value.trim();
  const issue = (name && validate(name)) || msg(serverError);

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
        <h2 id="rename-title">{tr(TITLES[kind])}</h2>
        <input
          autoFocus
          aria-label={tr("Name")}
          dir="auto"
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
          <button type="button" className="button" onClick={onClose}>{tr("Cancel")}</button>
          <button className="button primary" disabled={saving || !name || name === current || !!issue}>{tr("Save")}</button>
        </div>
      </form>
    </dialog>
  );
}
