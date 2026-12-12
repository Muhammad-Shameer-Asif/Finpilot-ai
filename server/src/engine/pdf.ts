/* Minimal deterministic PDF text extraction (text-based PDFs, multi-page).
   Parses content streams, inflates FlateDecode streams, and pulls Tj/TJ/'/"
   text-showing operators. Scanned/image-only PDFs return little/no text —
   callers must then route to human review (OCR of scanned PDFs is not
   performed and is never pretended). No external service, no invented text. */

function unescapePdfString(s: string): string {
  return s.replace(/\\([nrtbf()\\])/g, (_, c: string) =>
    c === "n" ? "\n" : c === "r" ? "\r" : c === "t" ? "\t" : c)
    .replace(/\\(\d{1,3})/g, (_, oct: string) => String.fromCharCode(parseInt(oct, 8)));
}

export function extractTextFromContentStream(content: string): string {
  const parts: string[] = [];
  // (text) Tj  and  (text) '  and  (text) "
  for (const m of content.matchAll(/\(((?:\\.|[^\\()])*)\)\s*(?:Tj|'|")/g)) parts.push(unescapePdfString(m[1] ?? ""));
  // [(a) 10 (b)] TJ
  for (const m of content.matchAll(/\[((?:[^\]])*)\]\s*TJ/g)) {
    const inner = [...(m[1] ?? "").matchAll(/\(((?:\\.|[^\\()])*)\)/g)].map(x => unescapePdfString(x[1] ?? "")).join("");
    if (inner) parts.push(inner);
  }
  // hex strings <48656C6C6F> Tj
  for (const m of content.matchAll(/<([0-9A-Fa-f\s]{4,})>\s*Tj/g)) {
    const hex = (m[1] ?? "").replace(/\s/g, "");
    let s = "";
    for (let i = 0; i + 1 < hex.length; i += 2) s += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16));
    if (s.trim()) parts.push(s);
  }
  return parts.join("\n");
}

async function inflate(bytes: Uint8Array): Promise<Uint8Array | null> {
  for (const format of ["deflate", "deflate-raw"] as const) {
    try {
      const ds = new DecompressionStream(format);
      const stream = new Blob([bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer]).stream().pipeThrough(ds);
      return new Uint8Array(await new Response(stream).arrayBuffer());
    } catch { /* try next format */ }
  }
  return null;
}

export async function extractPdfText(bytes: Uint8Array): Promise<{ text: string; pages: number; streams: number }> {
  const latin = new TextDecoder("latin1").decode(bytes);
  const pages = Math.max(1, (latin.match(/\/Type\s*\/Page[^s]/g) ?? []).length);
  const texts: string[] = [];
  let streams = 0;
  let idx = 0;
  for (;;) {
    const start = latin.indexOf("stream", idx);
    if (start < 0) break;
    let dataStart = start + 6;
    if (latin[dataStart] === "\r") dataStart++;
    if (latin[dataStart] === "\n") dataStart++;
    const end = latin.indexOf("endstream", dataStart);
    if (end < 0) break;
    idx = end + 9;
    const dict = latin.slice(Math.max(0, start - 400), start);
    if (/\/Subtype\s*\/Image|\/Type\s*\/XObject/.test(dict) && !/FlateDecode/.test(dict)) continue;
    const raw = bytes.slice(dataStart, end);
    streams++;
    let content = "";
    if (/FlateDecode/.test(dict)) {
      const inflated = await inflate(raw);
      if (inflated) content = new TextDecoder("latin1").decode(inflated);
    } else {
      content = new TextDecoder("latin1").decode(raw);
    }
    if (content.includes("Tj") || content.includes("TJ")) {
      const t = extractTextFromContentStream(content);
      if (t.trim()) texts.push(t);
    }
  }
  return { text: texts.join("\n"), pages, streams };
}
