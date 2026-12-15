"use client";

import { useEffect, useId, useState, type CSSProperties } from "react";
import { useI18n } from "@/lib/i18n";
import type { Text } from "@/lib/translate";

/**
 * Mermaid's block diagram layout calls JSON.stringify on d3 selections, which reach <html> through
 * `_parents`. React keeps circular fiber links on <html> when it hydrates the whole document, so the
 * call throws and block diagrams fail. React reads those keys by name, so hiding them from
 * JSON.stringify by making them non-enumerable changes nothing else.
 */
function hideReactKeysFromJson() {
  const root = document.documentElement as unknown as Record<string, unknown>;
  for (const key of Object.keys(root)) {
    if (key.startsWith("__react")) Object.defineProperty(root, key, { enumerable: false });
  }
}

/** Names the diagram from its first line. Data flow diagrams are flowcharts with stores drawn as cylinders. */
function diagramName(code: string): Text {
  const head = code.trimStart();
  if (head.startsWith("erDiagram")) return "Entity relationship diagram";
  if (head.startsWith("block")) return "Block diagram";
  if (/^(flowchart|graph)\b/.test(head)) return /\[\(/.test(code) && /-->\|/.test(code) ? "Data flow diagram" : "Flowchart";
  return "Diagram";
}

/** Renders Mermaid code. Falls back to showing the code when it is not valid. */
export function Diagram({ code }: { code: string }) {
  const { tr } = useI18n();
  const id = `diagram-${useId().replace(/\W/g, "")}`;
  const [svg, setSvg] = useState("");
  const [failed, setFailed] = useState(false);
  const [fullSize, setFullSize] = useState(false);

  useEffect(() => {
    let current = true;
    (async () => {
      try {
        // Loaded on first use, as the package is large.
        const { default: mermaid } = await import("mermaid");
        // "strict" removes HTML and scripts: the code may come from an LLM.
        mermaid.initialize({ startOnLoad: false, securityLevel: "strict", suppressErrorRendering: true, theme: "neutral", fontFamily: "Inter, system-ui, sans-serif" });
        hideReactKeysFromJson();
        const result = await mermaid.render(id, code);
        if (current) setSvg(result.svg);
      } catch {
        if (current) setFailed(true);
      }
    })();
    return () => {
      current = false;
    };
  }, [id, code]);

  const name = tr(diagramName(code));
  const naturalWidth = /viewBox="\S+ \S+ ([\d.]+)/.exec(svg)?.[1];

  return (
    <figure className="diagram">
      {failed && <p className="muted">{tr("This diagram could not be drawn.")}</p>}
      {svg && <div className={`diagram-view ${fullSize ? "full" : ""}`} style={{ "--natural-width": `${naturalWidth}px` } as CSSProperties} role="img" aria-label={name} tabIndex={0} dir="ltr" dangerouslySetInnerHTML={{ __html: svg }} />}
      <figcaption>
        <span className="muted">{name}</span>
        {svg && <button className="text-button" onClick={() => setFullSize(!fullSize)}>{tr(fullSize ? "Fit to width" : "Full size")}</button>}
        <details open={failed || undefined}>
          <summary>{tr("Mermaid code")}</summary>
          <pre tabIndex={0} dir="ltr">{code}</pre>
        </details>
      </figcaption>
    </figure>
  );
}
