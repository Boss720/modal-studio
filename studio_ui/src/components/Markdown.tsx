import { Fragment, type ReactNode } from "react";
import { CopyButton } from "./ui";

/* Small markdown renderer that builds React elements only, so model output is never injected as HTML. */

const INLINE = /(`[^`\n]+`)|(\*\*[^*\n]+(?:\*[^*\n]+)*\*\*)|(\*[^*\s][^*\n]*\*)|(\[[^\]\n]+\]\([^)\s]+\))/g;

function inline(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  for (const m of text.matchAll(INLINE)) {
    const at = m.index ?? 0;
    if (at > last) out.push(text.slice(last, at));
    const [token, code, bold, italic, link] = m;
    if (code) out.push(<code key={at} className="rounded bg-white/10 px-1 py-0.5 font-mono text-[0.88em]">{code.slice(1, -1)}</code>);
    else if (bold) out.push(<strong key={at} className="font-semibold">{inline(bold.slice(2, -2))}</strong>);
    else if (italic) out.push(<em key={at}>{inline(italic.slice(1, -1))}</em>);
    else if (link) {
      const split = link.indexOf("](");
      const href = link.slice(split + 2, -1);
      const label = link.slice(1, split);
      out.push(
        /^(https?:|mailto:)/i.test(href)
          ? <a key={at} href={href} target="_blank" rel="noreferrer noopener" className="text-cyan-300 underline underline-offset-2">{label}</a>
          : token,
      );
    }
    last = at + token.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

function CodeBlock({ code, lang }: { code: string; lang: string }) {
  return (
    <div className="overflow-hidden rounded-lg border border-line bg-canvas">
      <div className="flex items-center justify-between border-b border-line py-0.5 pl-3 pr-1">
        <span className="text-xs text-faint">{lang || "text"}</span>
        <CopyButton text={code} />
      </div>
      <pre className="overflow-x-auto p-3 font-mono text-xs leading-relaxed"><code>{code}</code></pre>
    </div>
  );
}

const FENCE = /^\s*(```|~~~)\s*([\w+#.-]*)/;
const HEADING = /^(#{1,6})\s+(.*)$/;
const BULLET = /^\s*[-*+]\s+(.*)$/;
const ORDERED = /^\s*(\d+)[.)]\s+(.*)$/;
const QUOTE = /^\s*>\s?(.*)$/;
const TABLE_RULE = /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/;
const cells = (row: string) => row.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());

export function Markdown({ source }: { source: string }) {
  const lines = source.split("\n");
  const blocks: ReactNode[] = [];
  let i = 0;

  const startsBlock = (l: string) => FENCE.test(l) || HEADING.test(l) || BULLET.test(l) || ORDERED.test(l) || QUOTE.test(l);

  while (i < lines.length) {
    const line = lines[i];
    const key = i;
    let m: RegExpMatchArray | null;

    if (!line.trim()) {
      i++;
    } else if ((m = line.match(FENCE))) {
      const [, fence, lang] = m;
      const body: string[] = [];
      for (i++; i < lines.length && !lines[i].trim().startsWith(fence); i++) body.push(lines[i]);
      i++;
      blocks.push(<CodeBlock key={key} code={body.join("\n")} lang={lang} />);
    } else if ((m = line.match(HEADING))) {
      const level = m[1].length as 1 | 2 | 3 | 4 | 5 | 6;
      const HeadingEl = `h${level}` as keyof JSX.IntrinsicElements;
      blocks.push(<HeadingEl key={key} className="pt-1 text-[15px] font-semibold">{inline(m[2])}</HeadingEl>);
      i++;
    } else if (BULLET.test(line) || ORDERED.test(line)) {
      const ordered = ORDERED.test(line);
      const re = ordered ? ORDERED : BULLET;
      const start = ordered ? Number(line.match(ORDERED)![1]) : undefined;
      const items: string[] = [];
      while (i < lines.length) {
        const item = lines[i].match(re);
        if (item) items.push(item[item.length - 1]);
        else if (/^\s{2,}\S/.test(lines[i]) && !FENCE.test(lines[i]) && items.length) items[items.length - 1] += `\n${lines[i].trim()}`;
        else break;
        i++;
      }
      const children = items.map((t, j) => <li key={j} className="whitespace-pre-wrap">{inline(t)}</li>);
      blocks.push(
        ordered
          ? <ol key={key} start={start} className="list-decimal space-y-1 pl-5">{children}</ol>
          : <ul key={key} className="list-disc space-y-1 pl-5">{children}</ul>,
      );
    } else if (QUOTE.test(line)) {
      const body: string[] = [];
      while (i < lines.length && (m = lines[i].match(QUOTE))) { body.push(m[1]); i++; }
      blocks.push(<blockquote key={key} className="whitespace-pre-wrap border-l-2 border-line-strong pl-3 text-mute">{inline(body.join("\n"))}</blockquote>);
    } else if (line.includes("|") && TABLE_RULE.test(lines[i + 1] ?? "")) {
      const head = cells(line);
      const rows: string[][] = [];
      for (i += 2; i < lines.length && lines[i].includes("|"); i++) rows.push(cells(lines[i]));
      blocks.push(
        <div key={key} className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-xs">
            <thead><tr>{head.map((c, j) => <th key={j} className="border border-line bg-white/5 px-2 py-1.5 font-semibold">{inline(c)}</th>)}</tr></thead>
            <tbody>{rows.map((r, j) => <tr key={j}>{r.map((c, k) => <td key={k} className="border border-line px-2 py-1.5">{inline(c)}</td>)}</tr>)}</tbody>
          </table>
        </div>,
      );
    } else {
      const body = [line];
      for (i++; i < lines.length && lines[i].trim() && !startsBlock(lines[i]); i++) body.push(lines[i]);
      blocks.push(<p key={key} className="whitespace-pre-wrap">{inline(body.join("\n"))}</p>);
    }
  }
  return <div className="space-y-2.5 break-words text-[13.5px] leading-relaxed">{blocks.map((b, j) => <Fragment key={j}>{b}</Fragment>)}</div>;
}
