"use client";

import { Icon } from "./icons";

/** A clear way back to the parent page. */
export function BackLink({ href, label }: { href: string; label: string }) {
  return (
    <Link href={href} className="back-link">
      <Icon name="back" />
      <span>{label}</span>
    </Link>
  );
}
import { Link } from "@/lib/navigation";
