"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";
import { filePage, projectPage, type FileNode } from "@/lib/api";
import { useI18n } from "@/lib/i18n";
import { Icon } from "./icons";

interface Props {
  nodes: FileNode[];
  selected: string | null;
  /** Set on the top level only, where folders are projects. */
  onRename?: (project: string) => void;
  onDelete?: (project: string) => void;
  /** Without a version, exports the project's latest one. Passed down to version folders. */
  onExport?: (project: string, version?: string) => void;
}

export function FileTree(props: Props) {
  return (
    <ul>
      {props.nodes.map((node) => (
        <li key={node.path}>{node.children ? <Folder {...props} node={node} /> : <File {...props} node={node} />}</li>
      ))}
    </ul>
  );
}

function Folder({ node, selected, onRename, onDelete, onExport }: Props & { node: FileNode }) {
  const { tr } = useI18n();
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  // Projects and their version folders have their own pages; other folders only open.
  const [project, version] = node.path.split("/");
  const href = !node.path.includes("/") ? projectPage(project) : /^v\d+$/.test(version ?? "") && node.path.split("/").length === 2 ? projectPage(project, version) : null;
  const active = href !== null && pathname === href;
  // Open the folder when one of its files is selected from elsewhere, such as a run result.
  const [lastSelected, setLastSelected] = useState<string | null>(null);
  if (selected !== lastSelected) {
    setLastSelected(selected);
    if (selected?.startsWith(`${node.path}/`)) setOpen(true);
  }

  return (
    <>
      <div className="tree-row">
        {href ? (
          <>
            <button className="tree-toggle" aria-expanded={open} aria-label={tr(open ? "Close {name}" : "Open {name}", { name: node.name })} onClick={() => setOpen(!open)}>
              <svg className="chevron" viewBox="0 0 16 16" aria-hidden="true"><path d="m6 4 4 4-4 4" /></svg>
            </button>
            <Link className={`tree-item with-toggle ${active ? "active" : ""}`} aria-current={active ? "page" : undefined} href={href} onClick={() => setOpen(true)}>
              <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2 12.5v-9h4l1.5 2H14v7z" /></svg>
              <span dir="ltr">{node.name}</span>
            </Link>
          </>
        ) : (
          <button className="tree-item" aria-expanded={open} onClick={() => setOpen(!open)}>
            <svg className="chevron" viewBox="0 0 16 16" aria-hidden="true"><path d="m6 4 4 4-4 4" /></svg>
            <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2 12.5v-9h4l1.5 2H14v7z" /></svg>
            <span dir="ltr">{node.name}</span>
          </button>
        )}
        {!onRename && onExport && /^[^/]+\/v\d+$/.test(node.path) && (
          <span className="row-actions">
            <button title={tr("Export this version")} aria-label={tr("Export {name}", { name: node.path })} onClick={() => onExport(node.path.split("/")[0], node.name)}><Icon name="export" /></button>
          </span>
        )}
        {onRename && onDelete && (
          <span className="row-actions">
            {onExport && <button title={tr("Export latest version")} aria-label={tr("Export {name}", { name: node.name })} onClick={() => onExport(node.name)}><Icon name="export" /></button>}
            <button title={tr("Rename")} aria-label={tr("Rename {name}", { name: node.name })} onClick={() => onRename(node.name)}><Icon name="pen" /></button>
            <button className="delete" title={tr("Delete")} aria-label={tr("Delete {name}", { name: node.name })} onClick={() => onDelete(node.name)}><Icon name="trash" /></button>
          </span>
        )}
      </div>
      {open && <FileTree nodes={node.children!} selected={selected} onExport={onExport} />}
    </>
  );
}

function File({ node, selected }: Props & { node: FileNode }) {
  const active = node.path === selected;
  return (
    <Link className={`tree-item file ${active ? "active" : ""}`} aria-current={active ? "page" : undefined} href={filePage(node.path)}>
      <svg viewBox="0 0 16 16" aria-hidden="true">
        {node.name.endsWith(".csv") ? <path d="M2 3h12v10H2zM2 6.5h12M2 10h12M6.5 3v10" /> : <path d="M4 2h5l3 3v9H4zM9 2v3h3" />}
      </svg>
      <span dir="ltr">{node.name}</span>
    </Link>
  );
}
