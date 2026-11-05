import PDFDocument from "pdfkit";
import type { ExternalSummary } from "../types.js";
import type { SplynxTaskRaw } from "../splynx/types.js";
import { deriveJobCardFlags } from "../format/external.js";

interface GeneratePdfArgs {
  task: SplynxTaskRaw;
  summary: ExternalSummary;
  comment: string;
  /** Photos kept in the args for backwards-compat — current PDF layout
   *  doesn't embed them (the analysis section describes each), and they
   *  remain available in Splynx Attachments. */
  photos: { buffer: Buffer; width: number; height: number }[];
  techName: string;
  submittedAt: Date;
  secondaryTechNames?: string[];
  checkedBy?: string | null;
}

const ACCENT = "#34a853"; // top decorative bar
const HEADING_COLOR = "#0b1116";
const LABEL_COLOR = "#0b1116";
const BODY_COLOR = "#1c1f23";
const MUTED_COLOR = "#5b6066";
const FLAG_COLOR = "#c5221f"; // red, for the 🚩 Flags section

/**
 * Render the Job Completion Summary PDF. Sections are skipped automatically
 * when their corresponding fields on the AI-produced summary are empty, so
 * legacy submissions (whose summary_json was saved before the structured
 * fields existed) still produce a usable, smaller report.
 *
 * Type firewall: this function accepts ExternalSummary only — InternalRating
 * cannot reach here. See server/src/types.ts and __tests__/leak.test.ts.
 */
export async function generatePdf(args: GeneratePdfArgs): Promise<Buffer> {
  return new Promise<Buffer>((resolve, reject) => {
    const doc = new PDFDocument({
      size: "A4",
      margin: 50,
      info: {
        Title: `Job Completion Summary — Task ${args.task.id}`,
        Author: "DK Connect Task Updater",
        Subject: args.summary.headline,
      },
    });

    const chunks: Buffer[] = [];
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);

    // Top accent bar
    const m = 50;
    doc.rect(m, m - 30, doc.page.width - m * 2, 4).fill(ACCENT);
    doc.fillColor(HEADING_COLOR);

    // Title
    doc.font("Helvetica-Bold").fontSize(16).text("Job Completion Summary", m, m - 18, {
      width: doc.page.width - m * 2,
    });
    doc.moveDown(1.5);

    // 1. Job/Task Overview
    section(doc, "1. Job/Task Overview");
    const ov = args.summary.overview;
    const dateValue = ov.job_date.trim() || formatDate(args.submittedAt);
    bulletLabel(doc, "Service type", ov.service_type, true);
    bulletLabel(doc, "Client", ov.client_name, true);
    bulletLabel(doc, "Location", ov.location || args.task.address || "");
    bulletLabel(doc, "Date", dateValue);
    bulletLabel(doc, "Task ID", `#${args.task.id}`);
    if (ov.job_start_time.trim()) bulletLabel(doc, "Job Start Time", ov.job_start_time);
    if (ov.job_end_time.trim()) bulletLabel(doc, "Job End Time", ov.job_end_time);
    if (ov.job_duration.trim()) bulletLabel(doc, "Job Duration", ov.job_duration);
    doc.moveDown(0.6);

    // Flags — only render when the AI surfaced job-card issues. Coloured
    // red so the operator can't miss them while scanning the report.
    const flags = deriveJobCardFlags(args.summary.job_card);
    if (flags.length > 0) {
      doc.font("Helvetica-Bold").fontSize(13).fillColor(FLAG_COLOR).text("🚩 Flags");
      doc.moveDown(0.2);
      for (const f of flags) {
        doc
          .font("Helvetica")
          .fontSize(10)
          .fillColor(FLAG_COLOR)
          .text(`• ${f}`, { width: doc.page.width - 100 });
      }
      doc.fillColor(HEADING_COLOR);
      doc.moveDown(0.6);
    }

    // 2. Work Completed
    if (args.summary.work_completed.length > 0) {
      section(doc, "2. Work Completed");
      for (const item of args.summary.work_completed) bullet(doc, item);
      doc.moveDown(0.6);
    }

    // 3. Photos Analysis
    if (args.summary.photo_descriptions.length > 0) {
      section(doc, "3. Photos Analysis");
      args.summary.photo_descriptions.forEach((desc, i) => {
        bulletLabel(doc, `Photo ${i + 1}`, desc, true);
      });
      doc.moveDown(0.6);
    }

    // 4. Materials/Equipment
    if (args.summary.materials.length > 0) {
      section(doc, "4. Materials/Equipment");
      for (const item of args.summary.materials) bullet(doc, item);
      doc.moveDown(0.6);
    }

    // 5. Issues & Notes
    if (args.summary.issues_notes.length > 0) {
      section(doc, "5. Issues & Notes");
      for (const item of args.summary.issues_notes) bullet(doc, item);
      doc.moveDown(0.6);
    }

    // Tech's verbatim notes — kept on the report for traceability, but small
    // and below the main analysis.
    if (args.comment.trim()) {
      doc.moveDown(0.4);
      doc
        .font("Helvetica-Bold")
        .fontSize(10)
        .fillColor(MUTED_COLOR)
        .text("Technician's notes (verbatim)", m);
      doc
        .font("Helvetica")
        .fontSize(9)
        .fillColor(MUTED_COLOR)
        .text(sanitizeForPdf(args.comment), m, doc.y + 2, { width: doc.page.width - m * 2 });
      doc.fillColor(HEADING_COLOR);
    }

    // 6. Photos — embedded grid. Always start a fresh page so the report's
    // text portion stays cleanly readable.
    if (args.photos.length > 0) {
      doc.addPage();
      doc.font("Helvetica-Bold").fontSize(13).fillColor(HEADING_COLOR).text("6. Photos");
      doc.moveDown(0.4);
      drawPhotoGrid(doc, args);
    }

    // Footer
    const footerY = doc.page.height - 40;
    doc
      .strokeColor("#dddddd")
      .lineWidth(0.5)
      .moveTo(m, footerY - 6)
      .lineTo(doc.page.width - m, footerY - 6)
      .stroke();
    doc
      .font("Helvetica")
      .fontSize(8)
      .fillColor(MUTED_COLOR)
      .text(
        `Generated by Task Updater  •  ${formatDateTime(args.submittedAt)}  •  Tech: ${args.techName}${
          (args.secondaryTechNames ?? []).filter((n) => n.trim()).length > 0
            ? ` (with ${(args.secondaryTechNames ?? []).map((n) => n.trim()).filter(Boolean).join(", ")})`
            : ""
        }${args.checkedBy?.trim() ? `  •  Checked by: ${args.checkedBy.trim()}` : ""}`,
        m,
        footerY,
        { width: doc.page.width - m * 2, align: "center" },
      );

    doc.end();
  });
}

/**
 * Tech-authored amendment PDF. Deliberately minimal: red "AMENDMENT"
 * banner, back-reference to the original submission's id and timestamp,
 * verbatim comment, then a photo grid (only the amendment's photos).
 * The original submission's report.pdf is NOT re-rendered — the office
 * still has that on Splynx as a separate attachment.
 */
export async function generateAmendmentPdf(args: {
  taskId: number;
  taskAddress: string;
  originalSubmissionId: number;
  originalSubmittedAt: Date;
  amendmentAddedAt: Date;
  amendmentComment: string;
  techName: string;
  photos: { buffer: Buffer; width: number; height: number }[];
}): Promise<Buffer> {
  return new Promise<Buffer>((resolve, reject) => {
    const doc = new PDFDocument({
      size: "A4",
      margin: 50,
      info: {
        Title: `Amendment — Task ${args.taskId} (submission ${args.originalSubmissionId})`,
        Author: "DK Connect Task Updater",
        Subject: `Amendment added ${formatDateTime(args.amendmentAddedAt)}`,
      },
    });

    const chunks: Buffer[] = [];
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);

    const m = 50;
    // Top red accent bar so the amendment PDF is visually distinct at a
    // glance from the regular Job Completion Summary PDF.
    doc.rect(m, m - 30, doc.page.width - m * 2, 4).fill(FLAG_COLOR);
    doc.fillColor(FLAG_COLOR);
    doc.font("Helvetica-Bold").fontSize(16).text("AMENDMENT", m, m - 18, {
      width: doc.page.width - m * 2,
    });
    doc.fillColor(HEADING_COLOR);
    doc.moveDown(1.5);

    section(doc, "Reference");
    bulletLabel(doc, "Amends submission", `#${args.originalSubmissionId}`);
    bulletLabel(doc, "Task", `#${args.taskId}`);
    if (args.taskAddress.trim()) bulletLabel(doc, "Location", args.taskAddress);
    bulletLabel(doc, "Original submitted", formatDateTime(args.originalSubmittedAt));
    bulletLabel(doc, "Amendment added", formatDateTime(args.amendmentAddedAt));
    bulletLabel(doc, "Added by", args.techName);
    doc.moveDown(0.6);

    if (args.amendmentComment.trim()) {
      section(doc, "Additional notes");
      doc
        .font("Helvetica")
        .fontSize(10)
        .fillColor(BODY_COLOR)
        .text(sanitizeForPdf(args.amendmentComment), m, doc.y, {
          width: doc.page.width - m * 2,
        });
      doc.fillColor(HEADING_COLOR);
      doc.moveDown(0.6);
    }

    if (args.photos.length > 0) {
      doc.addPage();
      doc
        .font("Helvetica-Bold")
        .fontSize(13)
        .fillColor(HEADING_COLOR)
        .text("Amendment photos");
      doc.moveDown(0.4);
      // Reuse the same grid renderer as the main report. The photo type
      // shape it needs matches exactly.
      drawPhotoGridPhotos(doc, args.photos);
    }

    const footerY = doc.page.height - 40;
    doc
      .strokeColor("#dddddd")
      .lineWidth(0.5)
      .moveTo(m, footerY - 6)
      .lineTo(doc.page.width - m, footerY - 6)
      .stroke();
    doc
      .font("Helvetica")
      .fontSize(8)
      .fillColor(MUTED_COLOR)
      .text(
        `Amendment generated by Task Updater  •  ${formatDateTime(
          args.amendmentAddedAt,
        )}  •  Tech: ${args.techName}`,
        m,
        footerY,
        { width: doc.page.width - m * 2, align: "center" },
      );

    doc.end();
  });
}

function drawPhotoGrid(doc: PDFKit.PDFDocument, args: GeneratePdfArgs): void {
  drawPhotoGridPhotos(doc, args.photos);
}

function drawPhotoGridPhotos(
  doc: PDFKit.PDFDocument,
  photos: { buffer: Buffer; width: number; height: number }[],
): void {
  const m = 50;
  const gap = 8;
  const labelHeight = 12;
  const cols = 2;
  const rowsPerPage = 3; // 6 photos per page
  const pageW = doc.page.width;
  const pageH = doc.page.height;
  const colWidth = (pageW - m * 2 - gap * (cols - 1)) / cols;
  // Aim for 3 rows per page including labels — back into per-cell height.
  const cellHeight = (pageH - m * 2 - 30 - gap * (rowsPerPage - 1)) / rowsPerPage;
  const imgHeight = cellHeight - labelHeight - 4;

  let col = 0;
  let row = 0;
  let baseY = doc.y;

  for (let i = 0; i < photos.length; i++) {
    const photo = photos[i]!;
    const x = m + col * (colWidth + gap);
    const y = baseY + row * (cellHeight + gap);

    // Centre the image in its cell while preserving aspect ratio.
    try {
      doc.image(photo.buffer, x, y, {
        fit: [colWidth, imgHeight],
        align: "center",
        valign: "center",
      });
    } catch {
      doc.rect(x, y, colWidth, imgHeight).stroke("#cccccc");
      doc.fillColor("#999").fontSize(9).text("(unreadable)", x + 4, y + 4);
      doc.fillColor(HEADING_COLOR);
    }

    // Label = "Photo N" referencing the description in section 3.
    doc
      .font("Helvetica-Bold")
      .fontSize(9)
      .fillColor(HEADING_COLOR)
      .text(`Photo ${i + 1}`, x, y + imgHeight + 2, {
        width: colWidth,
        align: "center",
        lineBreak: false,
      });

    col += 1;
    if (col >= cols) {
      col = 0;
      row += 1;
      if (row >= rowsPerPage && i < photos.length - 1) {
        doc.addPage();
        doc.font("Helvetica-Bold").fontSize(13).fillColor(HEADING_COLOR).text("6. Photos (cont.)");
        doc.moveDown(0.4);
        baseY = doc.y;
        row = 0;
      }
    }
  }
}

// ---------- layout helpers ----------

function section(doc: PDFKit.PDFDocument, title: string): void {
  ensureSpace(doc, 60);
  doc.moveDown(0.4);
  doc.font("Helvetica-Bold").fontSize(13).fillColor(HEADING_COLOR).text(title);
  doc.moveDown(0.2);
}

function bullet(doc: PDFKit.PDFDocument, text: string): void {
  ensureSpace(doc, 24);
  const m = 50;
  const indent = m + 16;
  const startY = doc.y;
  doc.font("Helvetica").fontSize(10).fillColor(BODY_COLOR);
  doc.text("•", m + 6, startY, { lineBreak: false });
  doc.text(text, indent, startY, { width: doc.page.width - indent - m });
  doc.moveDown(0.15);
}

function bulletLabel(
  doc: PDFKit.PDFDocument,
  label: string,
  value: string,
  inlineColon = true,
): void {
  if (!value || !value.trim()) return;
  ensureSpace(doc, 24);
  const m = 50;
  const indent = m + 16;
  const startY = doc.y;
  doc.font("Helvetica").fontSize(10).fillColor(BODY_COLOR);
  doc.text("•", m + 6, startY, { lineBreak: false });

  // Bold label, then value continued on the same paragraph.
  doc.font("Helvetica-Bold").fillColor(LABEL_COLOR).text(`${label}${inlineColon ? ":" : ""} `, indent, startY, {
    continued: true,
  });
  doc.font("Helvetica").fillColor(BODY_COLOR).text(value, {
    continued: false,
    width: doc.page.width - indent - m,
  });
  doc.moveDown(0.15);
}

function ensureSpace(doc: PDFKit.PDFDocument, needed: number): void {
  const bottom = doc.page.height - 50;
  if (doc.y + needed > bottom) doc.addPage();
}

/**
 * Strip carriage returns and other stray control characters before
 * handing free-text content to PDFKit. Without this, Windows-typed
 * textarea content (CRLF line endings) renders the bare `\r` (0x0D) as
 * a visible glyph in Helvetica — it appears as a Ð / Eth-shaped
 * character at the end of every line in the produced PDF.
 *
 * Use for any field that originates from user input (tech notes,
 * stock_notes, admin overrides). AI-produced fields don't need this —
 * Claude returns clean strings — but applying it broadly is cheap and
 * keeps the PDF rendering robust against future input paths.
 */
function sanitizeForPdf(s: string): string {
  return s
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    // Strip remaining C0 control chars (except \n and \t) so a future
    // copy-paste from a weird source can't introduce another glyph
    // surprise.
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, "");
}

function formatDate(d: Date): string {
  return d.toLocaleDateString("en-ZA", { year: "numeric", month: "long", day: "numeric" });
}

function formatDateTime(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
