import { ArrowLeft, ArrowRight, ArrowUpRight, Check, ChevronRight, Copy, Database, Download, Ellipsis, FileChartColumn, FileText, Folder, HeartPulse, Landmark, Layers, ListChecks, Mail, Paperclip, MessageCircleQuestion, MessageSquare, PanelLeft, Pencil, Plus, Settings, ShoppingCart, Table, Trash2, Upload, X } from "lucide-react";

const ICONS = {
  plus: Plus,
  check: Check,
  copy: Copy,
  chat: MessageSquare,
  data: Folder,
  settings: Settings,
  panel: PanelLeft,
  send: ArrowRight,
  arrow: ArrowUpRight,
  close: X,
  file: FileText,
  pen: Pencil,
  chevron: ChevronRight,
  back: ArrowLeft,
  download: Download,
  report: FileChartColumn,
  table: Table,
  jobs: ListChecks,
  export: Upload,
  database: Database,
  health: HeartPulse,
  bank: Landmark,
  cart: ShoppingCart,
  layers: Layers,
  trash: Trash2,
  more: Ellipsis,
  question: MessageCircleQuestion,
  mail: Mail,
  clip: Paperclip,
};

export type IconName = keyof typeof ICONS;

/** A Lucide icon. Size and stroke come from `.icon` in globals.css. */
export function Icon({ name, className = "" }: { name: IconName; className?: string }) {
  const Lucide = ICONS[name];
  return <Lucide className={`icon ${className}`} aria-hidden="true" />;
}

/** Three linked table rows. */
export function Logo() {
  return (
    <svg className="logo" viewBox="0 0 32 32" aria-hidden="true">
      <path d="M10 8h12M22 8 10 16M10 16h12M22 16l-12 8M10 24h12" />
      {[8, 16, 24].flatMap((y) => [10, 22].map((x) => <circle key={`${x}-${y}`} cx={x} cy={y} r="3" />))}
    </svg>
  );
}
