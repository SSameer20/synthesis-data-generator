"use client";

import { useEffect, useRef, useState } from "react";
import { errorMessage } from "@/lib/api";
import { useI18n } from "@/lib/i18n";

interface Props {
  title: string;
  message: string;
  action: string;
  /** A thrown error is shown in the dialog. */
  onConfirm: () => Promise<void>;
  onClose: () => void;
}

export function ConfirmDialog({ title, message, action, onConfirm, onClose }: Props) {
  const { tr, msg } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    dialog.current?.showModal();
  }, []);

  async function confirm() {
    setWorking(true);
    try {
      await onConfirm();
    } catch (e) {
      setError(errorMessage(e));
      setWorking(false);
    }
  }

  return (
    <dialog ref={dialog} onClose={onClose} aria-labelledby="confirm-title" aria-describedby="confirm-message">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void confirm();
        }}
      >
        <h2 id="confirm-title">{title}</h2>
        <p id="confirm-message" className="confirm-message">{message}</p>
        <p className="error-text" role="status">{msg(error)}</p>
        <div className="dialog-actions">
          <button type="button" className="button" onClick={onClose}>{tr("Cancel")}</button>
          <button className="button danger" autoFocus disabled={working}>{action}</button>
        </div>
      </form>
    </dialog>
  );
}
