/**
 * Page splitting for scripts/gen-docs.ts: every generated reference file stays within the
 * lint-doc-size caps (scripts/lint-doc-size.mjs), so the generated tree needs no exemption there.
 */

/** The lint-doc-size caps, in bytes (scripts/lint-doc-size.mjs INDEX_CAP / TOPIC_CAP). */
export const INDEX_CAP = 4096;
export const TOPIC_CAP = 12288;
export const capFor = (rel: string) =>
  /^(readme|index)\.md$/i.test(rel.split("/").pop() ?? "") ? INDEX_CAP : TOPIC_CAP;
export const bytes = (s: string) => Buffer.byteLength(s, "utf8");

/**
 * Cut `body` before every line `at` accepts that sits outside a fenced code block. The pieces keep
 * their own newlines, so concatenated they are `body` again.
 */
function cutBefore(body: string, at: (line: string, prev: string) => boolean): string[] {
  const out: string[] = [];
  let cur = "";
  let fence = false;
  let prev = "";
  for (const line of body.split(/(?<=\n)/)) {
    if (!fence && cur !== "" && at(line, prev)) {
      out.push(cur);
      cur = "";
    }
    if (/^(`{3,}|~{3,})/.test(line)) fence = !fence;
    cur += line;
    prev = line;
  }
  if (cur !== "") out.push(cur);
  return out;
}

/** `## ` sections; a section too large for one part is cut further at its paragraphs. */
function units(body: string, budget: number): string[] {
  return cutBefore(body, (line) => line.startsWith("## ")).flatMap((sec) =>
    bytes(sec) <= budget ? [sec] : cutBefore(sec, (line, prev) => prev === "\n" && line !== "\n"),
  );
}

const partPath = (rel: string, n: number) => (n === 1 ? rel : rel.replace(/\.md$/, `-${n}.md`));
export const leaf = (rel: string) => rel.split("/").pop()!;

/**
 * `header + body` as one page when it fits the cap of `rel`, else split at `## ` headings into
 * `<id>.md`, `<id>-2.md`, ... each within TOPIC_CAP and linked to its neighbours. `title` heads the
 * later parts. Throws when an index is over its cap or one section alone cannot fit a part.
 */
export function paginate(
  rel: string,
  header: string,
  title: string,
  body: string,
): Map<string, string> {
  const whole = header + body.trimEnd() + "\n";
  const out = new Map<string, string>();
  if (bytes(whole) <= capFor(rel)) return out.set(rel, whole);
  if (capFor(rel) === INDEX_CAP) throw new Error(`gen-docs: index ${rel} is over ${INDEX_CAP} B`);
  // Room for the later parts' heading and both navigation lines.
  const budget = TOPIC_CAP - bytes(header) - bytes(title) - 256;
  const parts: string[] = [""];
  for (const u of units(body.trimEnd() + "\n", budget)) {
    if (bytes(u) > budget)
      throw new Error(`gen-docs: ${rel} has a paragraph over ${budget} B: ${u.split("\n")[0]}`);
    const last = parts.length - 1;
    if (parts[last] !== "" && bytes(parts[last]! + u) > budget) parts.push(u);
    else parts[last] += u;
  }
  parts.forEach((secs, i) => {
    const n = i + 1;
    const lines: string[] = [];
    if (n > 1)
      lines.push(
        `# ${title} (part ${n})`,
        "",
        `_Continued from [part ${n - 1}](${leaf(partPath(rel, n - 1))})._`,
        "",
      );
    lines.push(secs.trimEnd());
    if (n < parts.length)
      lines.push("", `_Continued in [part ${n + 1}](${leaf(partPath(rel, n + 1))})._`);
    out.set(partPath(rel, n), header + lines.join("\n") + "\n");
  });
  return out;
}
