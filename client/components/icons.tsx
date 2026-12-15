const PATHS = {
  plus: "M8 3v10M3 8h10",
  check: "M3 8.5l3.2 3.2L13 5",
  copy: "M5.5 5.5h8v8h-8zM3.5 10.5h-1v-8h8v1",
  chat: "M2.5 3h11v8H7l-3 2.5V11H2.5z",
  data: "M2 12.5v-9h4l1.5 2H14v7z",
  settings: "M2 5h6M12 5h2M2 11h2M8 11h6M10 3v4M6 9v4",
  panel: "M2 3h12v10H2zM6 3v10",
  send: "M3 8h10M9 4l4 4-4 4",
  arrow: "M5 11l6-6M6 5h5v5",
  close: "M4 4l8 8M12 4l-8 8",
  file: "M4 2h5l3 3v9H4zM9 2v3h3",
  pen: "M3 13l.7-3L11 2.7 13.3 5 6 12.3zM9.3 4.4l2.3 2.3",
  chevron: "m6 4 4 4-4 4",
  back: "M13 8H3M7 4 3 8l4 4",
  download: "M8 2.5V10M5 7l3 3 3-3M3 12.5h10",
  report: "M4 2h5l3 3v9H4zM9 2v3h3M6 8h4M6 10.5h4",
  table: "M2 3h12v10H2zM2 6.5h12M2 10h12M6.5 3v10",
  jobs: "M2.5 3.5h11M2.5 8h11M2.5 12.5h6M12 11v3M10.5 12.5h3",
  export: "M8 10V2.5M5 5.5l3-3 3 3M3 9.5v4h10v-4",
  database: "M3 4c0-1.1 2.2-2 5-2s5 .9 5 2-2.2 2-5 2-5-.9-5-2zM3 4v8c0 1.1 2.2 2 5 2s5-.9 5-2V4M3 8c0 1.1 2.2 2 5 2s5-.9 5-2",
  health: "M1.5 8.5h3l1.5-4 3 8 1.8-4h3.7",
  bank: "M2 6.5 8 3l6 3.5zM3.5 6.5v5M6.5 6.5v5M9.5 6.5v5M12.5 6.5v5M2 13h12",
  cart: "M1.5 3h2l1.6 7h7l1.4-5H4M6.2 12.8v.4M11.2 12.8v.4",
  layers: "M8 2.5 14 6 8 9.5 2 6zM2.5 9 8 12.5 13.5 9",
  trash: "M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5M7 7v4M9 7v4",
};

export type IconName = keyof typeof PATHS;

export function Icon({ name, className = "" }: { name: IconName; className?: string }) {
  return <svg className={`icon ${className}`} viewBox="0 0 16 16" aria-hidden="true"><path d={PATHS[name]} /></svg>;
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
