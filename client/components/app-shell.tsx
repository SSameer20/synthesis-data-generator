"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { deleteConversation, deleteProject, errorMessage, filePage, projectPage, getConversations, getFiles, getJobs, renameExport, type ExportSummary, renameConversation, renameProject, type Attachment, type ConversationSummary, type FileNode, type Status } from "@/lib/api";
import { useI18n } from "@/lib/i18n";
import type { Text } from "@/lib/translate";
import { ConfirmDialog } from "./confirm-dialog";
import { ExportDialog } from "./export-dialog";
import { FileTree } from "./file-tree";
import { Icon, Logo } from "./icons";
import { InlineCode } from "./inline-code";
import { RenameDialog } from "./rename-dialog";

const REFRESH_MS = 2000;

// Same rules as the server.
const PROJECT_NAME = /^[A-Za-z0-9](?:[A-Za-z0-9 _-]{0,62}[A-Za-z0-9_-])?$/;
const MAX_CHAT_NAME = 60;

export interface Draft {
  text: string;
  project?: string;
  /** A version of the tagged project, from @project-v2. */
  version?: string;
  /** Export jobs tagged with @. */
  jobs?: { id: string; name: string }[];
  attachments: Attachment[];
}

interface Shell {
  projects: string[];
  /** Export jobs, newest first, for @ tags. */
  jobs: ExportSummary[];
  refresh: () => Promise<void>;
  /** Changes when a project is renamed or deleted, so an open chat can reload. */
  renames: number;
  /** Unsent messages by conversation id, kept while browsing other pages. */
  drafts: RefObject<Map<string, Draft>>;
  /** Project dialogs, shared by the sidebar and the project page. */
  projectActions: {
    rename: (project: string) => void;
    export: (project: string, version?: string) => void;
    remove: (project: string) => void;
  };
}

/** Outside the component, which starts anew after a visit to the landing page. Only the browser writes to it. */
const savedDrafts = new Map<string, Draft>();

const ShellContext = createContext<Shell | null>(null);
export const useShell = () => useContext(ShellContext)!;

const STATUS: Record<Status, { shape: string; label: Text }> = {
  running: { shape: "circle", label: "In progress" },
  needs_input: { shape: "triangle", label: "Waiting for your answer" },
  replied: { shape: "star", label: "Done" },
  done: { shape: "star", label: "Done" },
  partial: { shape: "square", label: "Some rows failed" },
  rejected: { shape: "square", label: "Blocked" },
  failed: { shape: "square", label: "Failed" },
};

export function AppShell({ children }: { children: ReactNode }) {
  const { tr, msg } = useI18n();
  const pathname = usePathname();
  const router = useRouter();
  const [files, setFiles] = useState<FileNode[] | null>(null);
  const [conversations, setConversations] = useState<ConversationSummary[] | null>(null);
  const [error, setError] = useState("");
  const [renaming, setRenaming] = useState<string | null>(null);
  const [renamingJob, setRenamingJob] = useState<ExportSummary | null>(null);
  const [renamingChat, setRenamingChat] = useState<ConversationSummary | null>(null);
  const [renames, setRenames] = useState(0);
  const [exporting, setExporting] = useState<{ project: string; version?: string } | null>(null);
  const [deleting, setDeleting] = useState<{ kind: "chat"; chat: ConversationSummary } | { kind: "project"; project: string } | null>(null);
  const [collapsed, setCollapsed] = useState(false);
  const [jobs, setJobs] = useState<ExportSummary[] | null>(null);
  const [open, setOpen] = useState({ chats: true, jobs: true, data: true });
  const [allChats, setAllChats] = useState(false);
  const [projectFilter, setProjectFilter] = useState("");
  const drafts = useRef(savedDrafts);

  const refresh = useCallback(async () => {
    try {
      const [newFiles, newConversations, newJobs] = await Promise.all([getFiles(), getConversations(), getJobs()]);
      setFiles(newFiles);
      setConversations(newConversations);
      setJobs(newJobs);
      setError("");
    } catch (e) {
      setError(errorMessage(e));
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Keep the status marks live, also for chats that are not open.
  const running = (conversations?.some((c) => c.status === "running") || jobs?.some((j) => j.status === "running")) ?? false;
  // A new export starts from a dialog, so look again when the page changes.
  useEffect(() => {
    void refresh();
  }, [pathname, refresh]);
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(refresh, REFRESH_MS);
    return () => clearInterval(timer);
  }, [running, refresh]);

  // On phones the open sidebar covers the page, so close it after each choice.
  useEffect(() => {
    if (window.matchMedia("(max-width: 720px)").matches) setCollapsed(true);
  }, [pathname]);

  const projects = files?.map((f) => f.name) ?? [];
  const selected = pathname.startsWith("/files/") ? pathname.slice(7).split("/").map(decodeURIComponent).join("/") : null;

  // The open chat stays visible, also when it is an old one.
  // Ignored once the input is gone, so a forgotten filter cannot hide projects.
  const needle = files && files.length > FILTER_FROM ? projectFilter.trim().toLowerCase() : "";
  const shownFiles = (files ?? []).filter((f) => f.name.toLowerCase().includes(needle));
  const shownChats = conversations?.filter((c, i) => allChats || i < RECENT_CHATS || pathname === `/${c.id}`) ?? [];
  const recentJobs = jobs?.slice(0, RECENT_JOBS) ?? [];

  function toggle(section: "chats" | "jobs" | "data") {
    setOpen({ ...open, [section]: collapsed || !open[section] });
    setCollapsed(false);
  }

  function projectNameIssue(name: string) {
    if (projects.some((p) => p !== renaming && p.toLowerCase() === name.toLowerCase())) return tr("A project with this name already exists.");
    if (!PROJECT_NAME.test(name)) return tr("Use up to 64 letters, numbers, spaces, hyphens or underscores.");
  }

  async function saveChatName(id: string, name: string) {
    await renameConversation(id, name);
    setRenamingChat(null);
    void refresh();
  }

  async function saveProjectName(from: string, name: string) {
    const { name: to } = await renameProject(from, name);
    setRenaming(null);
    for (const draft of drafts.current.values()) if (draft.project === from) draft.project = to;
    setRenames(renames + 1);
    if (selected?.startsWith(`${from}/`)) router.replace(filePage(to + selected.slice(from.length)));
    const page = projectPage(from);
    if (pathname === page || pathname.startsWith(`${page}/`)) router.replace(projectPage(to) + pathname.slice(page.length));
    void refresh();
  }

  async function confirmDelete() {
    if (!deleting) return;
    if (deleting.kind === "chat") {
      const { id } = deleting.chat;
      await deleteConversation(id);
      drafts.current.delete(id);
      if (pathname === `/${id}`) router.replace("/new");
    } else {
      const { project } = deleting;
      await deleteProject(project);
      for (const draft of drafts.current.values()) if (draft.project === project) draft.project = draft.version = undefined;
      setRenames(renames + 1);
      const page = projectPage(project);
      if (selected === project || selected?.startsWith(`${project}/`) || pathname === page || pathname.startsWith(`${page}/`)) router.replace("/new");
    }
    setDeleting(null);
    void refresh();
  }

  return (
    <ShellContext
      value={{
        projects, jobs: jobs ?? [], refresh, renames, drafts,
        projectActions: {
          rename: setRenaming,
          export: (project, version) => setExporting({ project, version }),
          remove: (project) => setDeleting({ kind: "project", project }),
        },
      }}
    >
      <div className={`shell ${collapsed ? "collapsed" : ""}`}>
        <a className="skip-link" href="#main">{tr("Skip to content")}</a>
        <aside className="sidebar">
          <div className="brand">
            <Link href="/" aria-label={tr("Synthesis, home page")}><span className="brand-mark"><Logo /></span><span className="label">Synthesis</span></Link>
            <button className="icon-button" aria-label={tr(collapsed ? "Open sidebar" : "Collapse sidebar")} aria-expanded={!collapsed} onClick={() => setCollapsed(!collapsed)}>
              <Icon name="panel" />
            </button>
          </div>
          <Link href="/new" className="new-chat" aria-current={pathname === "/new" ? "page" : undefined} title={tr("New chat")}><span className="label">{tr("New chat")}</span><Icon name="plus" /></Link>

          <nav className="sections" aria-label={tr("Main")}>
            {error && <p className="hint error-text label">{msg(error)}</p>}
            <SectionButton icon="chat" title={tr("Chats")} open={open.chats} onClick={() => toggle("chats")} />
            {open.chats && (
              <ul className="branch chats">
                {shownChats.map((c) => (
                  <li key={c.id} className="tree-row">
                    <Link href={`/${c.id}`} className={pathname === `/${c.id}` ? "active" : ""} aria-current={pathname === `/${c.id}` ? "page" : undefined} title={c.title}>
                      <span className={`shape ${STATUS[c.status].shape}`} role="img" aria-label={tr(STATUS[c.status].label)} title={tr(STATUS[c.status].label)} />
                      <span className="ellipsis" dir="auto"><InlineCode text={c.title} /></span>
                    </Link>
                    <span className="row-actions">
                      <button title={tr("Rename")} aria-label={tr("Rename {name}", { name: c.title })} onClick={() => setRenamingChat(c)}><Icon name="pen" /></button>
                      <button className="delete" title={tr("Delete")} aria-label={tr("Delete {name}", { name: c.title })} onClick={() => setDeleting({ kind: "chat", chat: c })}><Icon name="trash" /></button>
                    </span>
                  </li>
                ))}
                {conversations && conversations.length > RECENT_CHATS && (
                  <li><button className="show-all" aria-expanded={allChats} onClick={() => setAllChats(!allChats)}>{allChats ? tr("Show fewer") : tr("Show all {n}", { n: conversations.length })}</button></li>
                )}
                {conversations?.length === 0 && <li className="hint">{tr("No chats yet.")}</li>}
              </ul>
            )}
            <hr />
            <SectionButton icon="data" title={tr("Data")} open={open.data} onClick={() => toggle("data")} />
            {open.data && (
              <div className="branch tree">
                {files && files.length > FILTER_FROM && (
                  <input className="tree-filter" type="search" dir="auto" placeholder={tr("Find a project")} aria-label={tr("Find a project")} value={projectFilter} onChange={(e) => setProjectFilter(e.target.value)} />
                )}
                <FileTree nodes={shownFiles} selected={selected} onRename={setRenaming} onDelete={(project) => setDeleting({ kind: "project", project })} onExport={(project, version) => setExporting({ project, version })} />
                {files?.length === 0 && <p className="hint">{tr("No datasets yet.")}</p>}
                {!!files?.length && shownFiles.length === 0 && <p className="hint" role="status">{tr("No matching projects.")}</p>}
              </div>
            )}
            <hr />
            <SectionButton icon="jobs" title={tr("Jobs")} open={open.jobs} onClick={() => toggle("jobs")} />
            {open.jobs && (
              <ul className="branch chats jobs-branch">
                {recentJobs.map((j) => {
                  const href = `/exports/${j.id}`;
                  return (
                  <li key={j.id} className="tree-row">
                    <Link href={href} className={pathname === href ? "active" : ""} aria-current={pathname === href ? "page" : undefined} title={`${j.name} → ${j.target.label} · ${tr(STATUS[j.status].label)}`}>
                      <span className={`shape ${STATUS[j.status].shape}`} role="img" aria-label={tr(STATUS[j.status].label)} />
                      <span className="ellipsis" dir="auto">{j.name}</span>
                      <span className="job-kind">{j.target.database}</span>
                    </Link>
                    <span className="row-actions">
                      <button title={tr("Rename")} aria-label={tr("Rename {name}", { name: j.name })} onClick={() => setRenamingJob(j)}><Icon name="pen" /></button>
                    </span>
                  </li>
                  );
                })}
                {jobs && recentJobs.length === 0 && <li className="hint">{tr("No exports yet.")}</li>}
                <li><Link href="/jobs" className={`all-jobs ${pathname === "/jobs" ? "active" : ""}`}>{tr("All jobs")}</Link></li>
              </ul>
            )}
          </nav>

          <Link href="/settings" className={`section-button ${pathname === "/settings" ? "active" : ""}`} title={tr("Settings")}>
            <Icon name="settings" /><span className="label">{tr("Settings")}</span>
          </Link>
        </aside>
        <main className="main" id="main" tabIndex={-1}>{children}</main>
      </div>
      {renaming && (
        <RenameDialog kind="project" current={renaming} validate={projectNameIssue} onSave={(name) => saveProjectName(renaming, name)} onClose={() => setRenaming(null)} />
      )}
      {renamingChat && (
        <RenameDialog
          kind="chat"
          current={renamingChat.title}
          validate={(name) => (name.length > MAX_CHAT_NAME ? tr("Use up to {n} characters.", { n: MAX_CHAT_NAME }) : undefined)}
          onSave={(name) => saveChatName(renamingChat.id, name)}
          onClose={() => setRenamingChat(null)}
        />
      )}
      {renamingJob && (
        <RenameDialog
          kind="job"
          current={renamingJob.name}
          validate={(name) => (name.length > MAX_CHAT_NAME ? tr("Use up to {n} characters.", { n: MAX_CHAT_NAME }) : undefined)}
          onSave={async (name) => {
            await renameExport(renamingJob.id, name);
            setRenamingJob(null);
            setRenames(renames + 1); // an open export page reloads
            void refresh();
          }}
          onClose={() => setRenamingJob(null)}
        />
      )}
      {exporting && <ExportDialog project={exporting.project} version={exporting.version} onClose={() => setExporting(null)} />}
      {deleting && (
        <ConfirmDialog
          title={tr(deleting.kind === "chat" ? "Delete chat" : "Delete project")}
          message={
            deleting.kind === "chat"
              ? tr('"{name}" will be removed. Its project and data stay.', { name: deleting.chat.title })
              : tr('"{name}" and all its versions, data files and logs will be removed for good.', { name: deleting.project })
          }
          action={tr("Delete")}
          onConfirm={confirmDelete}
          onClose={() => setDeleting(null)}
        />
      )}
    </ShellContext>
  );
}

const RECENT_JOBS = 6;
const RECENT_CHATS = 6;
/** A filter for the data tree appears above this many projects. */
const FILTER_FROM = 10;

function SectionButton({ icon, title, open, onClick }: { icon: "chat" | "jobs" | "data"; title: string; open: boolean; onClick: () => void }) {
  return (
    <button className="section-button" aria-expanded={open} title={title} onClick={onClick}>
      <Icon name={icon} /><span className="label">{title}</span><Icon name="chevron" className="chevron label" />
    </button>
  );
}
