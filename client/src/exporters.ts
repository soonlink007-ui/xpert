// 已存信息导出：把选中的信息生成常用文档下载（Excel / Word / PDF / Markdown / CSV / 纯文本）。
// 全部在浏览器本地生成，不经过任何外部服务。

export type ExportEntry = {
  title: string;
  url: string;
  source: string;
  snippet: string;
  kindLabel: string;
  handle: string | null;
  tags: string;
  statusLabel: string;
  note: string;
  originLabel: string;
  // 入库来源：搜索者是我手动搜索存入还是 Muse 存入（含离线推荐）+ 插入时间
  insertLabel: string;
  confirmLabel: string;
  imageUrl: string;
  videoUrl: string;
  insertedAt: string;
  createdAt: string;
};

export type ExportOptions = {
  includeSnippet: boolean;
  includeNotes: boolean;
  includeLinks: boolean;
  heading: string;
};

export type ExportFormat = "excel" | "word" | "pdf" | "markdown" | "csv" | "text";

export const EXPORT_FORMATS: { id: ExportFormat; label: string; hint: string; ext: string }[] = [
  { id: "excel", label: "Excel 表格", hint: "用 Excel / WPS 打开，一行一条", ext: "xls" },
  { id: "word", label: "Word 文档", hint: "用 Word / WPS 打开，可继续编辑", ext: "doc" },
  { id: "pdf", label: "PDF 文档", hint: "排版好的文档，适合保存和转发", ext: "pdf" },
  { id: "markdown", label: "Markdown", hint: "带链接的文本，适合贴到笔记里", ext: "md" },
  { id: "csv", label: "CSV 表格", hint: "通用表格文本，各种软件都能开", ext: "csv" },
  { id: "text", label: "纯文本", hint: "最简单的文本，哪里都能粘贴", ext: "txt" },
];

function stamp(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
}

export function exportFilename(format: ExportFormat): string {
  const ext = EXPORT_FORMATS.find((f) => f.id === format)?.ext ?? "txt";
  return `Xpert信息导出-${stamp()}.${ext}`;
}

function fmtTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString("zh-CN", { hour12: false });
}

function escHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function buildMarkdown(entries: ExportEntry[], opts: ExportOptions): string {
  const lines = [`# ${opts.heading}`, ``, `共 ${entries.length} 条 · 导出于 ${fmtTime(new Date().toISOString())}`, ``];
  for (const e of entries) {
    lines.push(`## ${e.title}`);
    lines.push(
      `- ${e.handle ? `@${e.handle} · ` : ""}${e.kindLabel} · ${e.originLabel} · ${e.insertLabel} · 插入于 ${fmtTime(e.insertedAt)} · 确认状态：${e.confirmLabel} · ${e.statusLabel}`,
    );
    if (opts.includeSnippet && e.snippet) lines.push(`- 摘要：${e.snippet}`);
    if (opts.includeNotes && e.tags) lines.push(`- 标签：${e.tags}`);
    if (opts.includeNotes && e.note) lines.push(`- 备注：${e.note}`);
    if (opts.includeLinks) lines.push(`- 链接：${e.url}`);
    if (opts.includeLinks && e.imageUrl) lines.push(`- 图片：${e.imageUrl}`);
    if (opts.includeLinks && e.videoUrl) lines.push(`- 视频：${e.videoUrl}`);
    lines.push(``);
  }
  return lines.join("\n");
}

export function buildText(entries: ExportEntry[], opts: ExportOptions): string {
  const lines = [opts.heading, `共 ${entries.length} 条 · 导出于 ${fmtTime(new Date().toISOString())}`, ""];
  entries.forEach((e, i) => {
    lines.push(`${i + 1}. ${e.title}`);
    lines.push(
      `   ${e.handle ? `@${e.handle} · ` : ""}${e.kindLabel} · ${e.originLabel} · ${e.insertLabel} · 插入于 ${fmtTime(e.insertedAt)} · 确认状态：${e.confirmLabel} · ${e.statusLabel}`,
    );
    if (opts.includeSnippet && e.snippet) lines.push(`   ${e.snippet}`);
    if (opts.includeNotes && (e.tags || e.note)) {
      lines.push(
        `   ${e.tags ? `标签：${e.tags}` : ""}${e.tags && e.note ? "；" : ""}${e.note ? `备注：${e.note}` : ""}`,
      );
    }
    if (opts.includeLinks) lines.push(`   ${e.url}`);
    if (opts.includeLinks && e.imageUrl) lines.push(`   图片：${e.imageUrl}`);
    if (opts.includeLinks && e.videoUrl) lines.push(`   视频：${e.videoUrl}`);
    lines.push("");
  });
  return lines.join("\n");
}

export function buildCsv(entries: ExportEntry[], opts: ExportOptions): string {
  const esc = (s: string) => `"${s.replace(/"/g, '""')}"`;
  const rows = [
    ["标题", "账号", "类型", "来源", "搜索者", "确认状态", "状态", "标签", "摘要", "备注", "链接", "图片链接", "视频链接", "插入时间"].map(esc).join(","),
  ];
  for (const e of entries) {
    rows.push(
      [
        e.title,
        e.handle ? `@${e.handle}` : "",
        e.kindLabel,
        e.originLabel,
        e.insertLabel,
        e.confirmLabel,
        e.statusLabel,
        opts.includeNotes ? e.tags : "",
        opts.includeSnippet ? e.snippet : "",
        opts.includeNotes ? e.note : "",
        opts.includeLinks ? e.url : "",
        opts.includeLinks ? e.imageUrl : "",
        opts.includeLinks ? e.videoUrl : "",
        fmtTime(e.insertedAt),
      ]
        .map(esc)
        .join(","),
    );
  }
  return `﻿${rows.join("\r\n")}`;
}

/** Excel 可直接打开的表格文档（.xls） */
export function buildExcel(entries: ExportEntry[], opts: ExportOptions): string {
  const head = ["标题", "账号", "类型", "来源", "搜索者", "确认状态", "状态", "标签", "摘要", "备注", "链接", "图片链接", "视频链接", "插入时间"]
    .map((h) => `<th style="background:#0a0a0a;color:#ffffff;padding:8px;text-align:left;">${h}</th>`)
    .join("");
  const body = entries
    .map((e) => {
      const cells = [
        e.title,
        e.handle ? `@${e.handle}` : "",
        e.kindLabel,
        e.originLabel,
        e.insertLabel,
        e.confirmLabel,
        e.statusLabel,
        opts.includeNotes ? e.tags : "",
        opts.includeSnippet ? e.snippet : "",
        opts.includeNotes ? e.note : "",
        opts.includeLinks ? e.url : "",
        opts.includeLinks ? e.imageUrl : "",
        opts.includeLinks ? e.videoUrl : "",
        fmtTime(e.insertedAt),
      ]
        .map((c) => `<td style="padding:8px;vertical-align:top;border-bottom:1px solid #e4e4e7;">${escHtml(c)}</td>`)
        .join("");
      return `<tr>${cells}</tr>`;
    })
    .join("");
  return `<html xmlns:x="urn:schemas-microsoft-com:office:excel"><head><meta charset="utf-8"></head><body><h2>${escHtml(opts.heading)}（共 ${entries.length} 条）</h2><table border="0" cellspacing="0"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></body></html>`;
}

/** Word 可直接打开的文档（.doc） */
export function buildWord(entries: ExportEntry[], opts: ExportOptions): string {
  const items = entries
    .map((e, i) => {
      const meta = `${e.handle ? `@${e.handle} · ` : ""}${e.kindLabel} · ${e.originLabel} · ${e.insertLabel} · 插入于 ${fmtTime(e.insertedAt)} · 确认状态：${e.confirmLabel} · ${e.statusLabel}`;
      return [
        `<h3 style="margin:18px 0 4px;">${i + 1}. ${escHtml(e.title)}</h3>`,
        `<p style="color:#555555;margin:2px 0;">${escHtml(meta)}</p>`,
        opts.includeSnippet && e.snippet ? `<p style="margin:4px 0;">${escHtml(e.snippet)}</p>` : "",
        opts.includeNotes && e.tags ? `<p style="margin:2px 0;">标签：${escHtml(e.tags)}</p>` : "",
        opts.includeNotes && e.note ? `<p style="margin:2px 0;">备注：${escHtml(e.note)}</p>` : "",
        opts.includeLinks
          ? `<p style="margin:2px 0;"><a href="${escHtml(e.url)}">${escHtml(e.url)}</a></p>`
          : "",
        opts.includeLinks && e.imageUrl
          ? `<p style="margin:2px 0;">图片：<a href="${escHtml(e.imageUrl)}">${escHtml(e.imageUrl)}</a></p>`
          : "",
        opts.includeLinks && e.videoUrl
          ? `<p style="margin:2px 0;">视频：<a href="${escHtml(e.videoUrl)}">${escHtml(e.videoUrl)}</a></p>`
          : "",
      ].join("");
    })
    .join("");
  return `<html xmlns:w="urn:schemas-microsoft-com:office:word"><head><meta charset="utf-8"><title>${escHtml(opts.heading)}</title></head><body style="font-family:'PingFang SC','Microsoft YaHei',sans-serif;line-height:1.6;"><h1>${escHtml(opts.heading)}</h1><p style="color:#555555;">共 ${entries.length} 条 · 导出于 ${fmtTime(new Date().toISOString())}</p>${items}</body></html>`;
}

/* ---------- PDF：先把文字排版画到画布上，再拼成标准 PDF（中文不会乱码） ---------- */

type PdfLine = { text: string; size: number; bold: boolean; color: string; spaceBefore: number };

function wrapText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const lines: string[] = [];
  let current = "";
  for (const ch of text) {
    if (ch === "\n") {
      lines.push(current);
      current = "";
      continue;
    }
    const trial = current + ch;
    if (ctx.measureText(trial).width > maxWidth && current) {
      lines.push(current);
      current = ch;
    } else {
      current = trial;
    }
  }
  if (current) lines.push(current);
  return lines.length ? lines : [""];
}

export async function buildPdf(entries: ExportEntry[], opts: ExportOptions): Promise<Blob> {
  const PAGE_W = 1240; // A4 @150dpi
  const PAGE_H = 1754;
  const MARGIN = 100;
  const contentW = PAGE_W - MARGIN * 2;
  const font = (size: number, bold: boolean) =>
    `${bold ? "bold " : ""}${size}px "PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif`;

  // 先排版成行
  const measure = document.createElement("canvas").getContext("2d");
  if (!measure) throw new Error("pdf-canvas-unavailable");
  const lines: PdfLine[] = [];
  const push = (text: string, size: number, bold: boolean, color: string, spaceBefore: number) => {
    measure.font = font(size, bold);
    wrapText(measure, text, contentW).forEach((t, i) =>
      lines.push({ text: t, size, bold, color, spaceBefore: i === 0 ? spaceBefore : 0 }),
    );
  };
  push(opts.heading, 46, true, "#0a0a0a", 0);
  push(`共 ${entries.length} 条 · 导出于 ${fmtTime(new Date().toISOString())}`, 26, false, "#71717a", 14);
  entries.forEach((e, i) => {
    push(`${i + 1}. ${e.title}`, 32, true, "#0a0a0a", 36);
    push(
      `${e.handle ? `@${e.handle} · ` : ""}${e.kindLabel} · ${e.originLabel} · ${e.insertLabel} · 插入于 ${fmtTime(e.insertedAt)} · 确认状态：${e.confirmLabel} · ${e.statusLabel}`,
      24,
      false,
      "#71717a",
      8,
    );
    if (opts.includeSnippet && e.snippet) push(e.snippet, 27, false, "#27272a", 8);
    if (opts.includeNotes && e.tags) push(`标签：${e.tags}`, 25, false, "#27272a", 6);
    if (opts.includeNotes && e.note) push(`备注：${e.note}`, 25, false, "#27272a", 6);
    if (opts.includeLinks) push(e.url, 23, false, "#1d9bf0", 6);
  });

  // 分页绘制
  const pageImages: { bytes: Uint8Array; width: number; height: number }[] = [];
  let idx = 0;
  while (idx < lines.length || pageImages.length === 0) {
    const canvas = document.createElement("canvas");
    canvas.width = PAGE_W;
    canvas.height = PAGE_H;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("pdf-canvas-unavailable");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, PAGE_W, PAGE_H);
    ctx.textBaseline = "top";
    let y = MARGIN;
    while (idx < lines.length) {
      const line = lines[idx];
      if (!line) break;
      const lineH = line.size * 1.45;
      if (y + line.spaceBefore + lineH > PAGE_H - MARGIN && y > MARGIN) break;
      y += line.spaceBefore;
      ctx.font = font(line.size, line.bold);
      ctx.fillStyle = line.color;
      ctx.fillText(line.text, MARGIN, y);
      y += lineH;
      idx += 1;
    }
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.88));
    if (!blob) throw new Error("pdf-render-failed");
    pageImages.push({ bytes: new Uint8Array(await blob.arrayBuffer()), width: PAGE_W, height: PAGE_H });
    if (idx >= lines.length) break;
  }

  // 拼装 PDF（每页一张图）
  const enc = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const offsets: number[] = [];
  let length = 0;
  const write = (data: Uint8Array | string) => {
    const bytes = typeof data === "string" ? enc.encode(data) : data;
    chunks.push(bytes);
    length += bytes.length;
  };
  const obj = (num: number, body: () => void) => {
    offsets[num] = length;
    write(`${num} 0 obj\n`);
    body();
    write(`\nendobj\n`);
  };

  const pageCount = pageImages.length;
  const catalogNum = 1;
  const pagesNum = 2;
  const firstPageNum = 3;
  const totalObjs = firstPageNum + pageCount * 3 - 1;

  write(`%PDF-1.4\n`);
  obj(catalogNum, () => write(`<< /Type /Catalog /Pages ${pagesNum} 0 R >>`));
  obj(pagesNum, () => {
    const kids = pageImages.map((_, i) => `${firstPageNum + i * 3} 0 R`).join(" ");
    write(`<< /Type /Pages /Kids [${kids}] /Count ${pageCount} >>`);
  });
  pageImages.forEach((img, i) => {
    const pageNum = firstPageNum + i * 3;
    const contentNum = pageNum + 1;
    const imageNum = pageNum + 2;
    obj(pageNum, () =>
      write(
        `<< /Type /Page /Parent ${pagesNum} 0 R /MediaBox [0 0 595 842] /Resources << /XObject << /Im${i} ${imageNum} 0 R >> >> /Contents ${contentNum} 0 R >>`,
      ),
    );
    const stream = `q 595 0 0 842 0 0 cm /Im${i} Do Q`;
    obj(contentNum, () => write(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`));
    obj(imageNum, () => {
      write(
        `<< /Type /XObject /Subtype /Image /Width ${img.width} /Height ${img.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${img.bytes.length} >>\nstream\n`,
      );
      write(img.bytes);
      write(`\nendstream`);
    });
  });

  const xrefPos = length;
  write(`xref\n0 ${totalObjs + 1}\n`);
  write(`0000000000 65535 f \n`);
  for (let n = 1; n <= totalObjs; n += 1) {
    write(`${String(offsets[n] ?? 0).padStart(10, "0")} 00000 n \n`);
  }
  write(`trailer\n<< /Size ${totalObjs + 1} /Root ${catalogNum} 0 R >>\nstartxref\n${xrefPos}\n%%EOF`);

  const total = chunks.reduce((sum, c) => sum + c.length, 0);
  const out = new Uint8Array(total);
  let pos = 0;
  for (const c of chunks) {
    out.set(c, pos);
    pos += c.length;
  }
  return new Blob([out.buffer as ArrayBuffer], { type: "application/pdf" });
}

export async function exportEntries(
  format: ExportFormat,
  entries: ExportEntry[],
  opts: ExportOptions,
): Promise<{ filename: string }> {
  const filename = exportFilename(format);
  let blob: Blob;
  switch (format) {
    case "excel":
      blob = new Blob([buildExcel(entries, opts)], { type: "application/vnd.ms-excel;charset=utf-8" });
      break;
    case "word":
      blob = new Blob([buildWord(entries, opts)], { type: "application/msword;charset=utf-8" });
      break;
    case "pdf":
      blob = await buildPdf(entries, opts);
      break;
    case "markdown":
      blob = new Blob([buildMarkdown(entries, opts)], { type: "text/markdown;charset=utf-8" });
      break;
    case "csv":
      blob = new Blob([buildCsv(entries, opts)], { type: "text/csv;charset=utf-8" });
      break;
    default:
      blob = new Blob([buildText(entries, opts)], { type: "text/plain;charset=utf-8" });
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  return { filename };
}
