import Database from "better-sqlite3";
import path from "node:path";
import fs from "node:fs";

let db: Database.Database | null = null;

export function getDb(dataDir: string): Database.Database {
  if (db) return db;
  fs.mkdirSync(dataDir, { recursive: true });
  const file = path.join(dataDir, "app.sqlite");
  db = new Database(file);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  migrate(db);
  return db;
}

function migrate(d: Database.Database): void {
  d.exec(`
    -- App-only auth: each session is created on a successful local login
    -- (admin password check today, tech-table password check later). The
    -- splynx_admin_id is the Splynx admin row whose name we attribute
    -- comments to when this session writes back to Splynx.
    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      app_login TEXT NOT NULL,
      splynx_admin_id INTEGER NOT NULL,
      is_admin INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS submissions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL,
      app_login TEXT NOT NULL,
      splynx_admin_id INTEGER NOT NULL,
      source TEXT NOT NULL DEFAULT 'tech',
      comment TEXT,
      tech_comment_override TEXT,
      summary_json TEXT,
      corrected_summary_json TEXT,
      splynx_comment_id INTEGER,
      splynx_corrected_comment_id INTEGER,
      splynx_pdf_file_id INTEGER,
      wa_message_id TEXT,
      status TEXT NOT NULL,
      error TEXT,
      admin_resolved INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_submissions_task ON submissions(task_id);
    CREATE INDEX IF NOT EXISTS idx_submissions_login ON submissions(app_login);
    CREATE INDEX IF NOT EXISTS idx_submissions_status ON submissions(status);
    CREATE INDEX IF NOT EXISTS idx_submissions_created ON submissions(created_at DESC);

    CREATE TABLE IF NOT EXISTS submission_photos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      submission_id INTEGER NOT NULL,
      filename TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      width INTEGER,
      height INTEGER,
      splynx_file_id INTEGER,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (submission_id) REFERENCES submissions(id)
    );

    CREATE INDEX IF NOT EXISTS idx_photos_submission ON submission_photos(submission_id);

    CREATE TABLE IF NOT EXISTS admin_actions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      submission_id INTEGER NOT NULL,
      action TEXT NOT NULL,
      details_json TEXT,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (submission_id) REFERENCES submissions(id)
    );

    -- Ratings live in their own table to enforce data compartmentalisation;
    -- see server/src/types.ts for the type-firewall rationale.
    CREATE TABLE IF NOT EXISTS submission_ratings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      submission_id INTEGER NOT NULL UNIQUE,
      ai_score INTEGER NOT NULL,
      ai_rationale TEXT NOT NULL,
      ai_dimensions_json TEXT NOT NULL,
      admin_score INTEGER,
      admin_rationale TEXT,
      admin_dimensions_json TEXT,
      reviewed_at INTEGER,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      FOREIGN KEY (submission_id) REFERENCES submissions(id)
    );

    CREATE INDEX IF NOT EXISTS idx_ratings_reviewed
      ON submission_ratings(reviewed_at DESC)
      WHERE admin_score IS NOT NULL;

    -- Mutable settings — currently used for the WhatsApp target group JID
    -- (set from the admin UI after onboarding) so we don't need an env-var
    -- redeploy when techs change destinations.
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );

    -- App-managed tech accounts. Admin provisions these via /admin/techs.
    -- splynx_admin_id maps the app user to a Splynx admin row so the comment
    -- the pipeline posts is attributed to the right name in Splynx.
    CREATE TABLE IF NOT EXISTS techs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      login TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      splynx_admin_id INTEGER NOT NULL,
      display_name TEXT NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_techs_login ON techs(login);

    -- App-managed admin accounts. Admins log into /admin and can edit
    -- summaries, override ratings, manage techs, and now provision other
    -- admins. The env-var ADMIN_LOGIN/ADMIN_PASSWORD seeds the first admin
    -- row on first boot (when this table is empty) and remains a permanent
    -- recovery credential — see auth.ts for the order-of-checks.
    CREATE TABLE IF NOT EXISTS admins (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      login TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      splynx_admin_id INTEGER NOT NULL,
      display_name TEXT NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_admins_login ON admins(login);

    -- Cached output of the per-tech monthly pattern-detection Claude call
    -- (server/src/ai/patterns.ts). Admin-only data — never reaches PDF /
    -- WhatsApp / Splynx — see the leak-test for the runtime guarantee.
    -- UNIQUE(app_login, period_start) means re-running the analysis for
    -- the same calendar month upserts cleanly.
    -- Secondary technicians ("helpers") — a roster of people the primary
    -- tech can tag on a submission. They have no app login of their own;
    -- the admin maintains this list manually. Names are stored case-
    -- insensitively unique so "Edward" and "edward" don't both exist.
    CREATE TABLE IF NOT EXISTS secondary_techs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE COLLATE NOCASE,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    -- Many-to-many join: which secondary techs were tagged on which
    -- submission. ON DELETE CASCADE so deleting a submission cleans up
    -- its tags; soft-deleting a secondary tech keeps the historical tags
    -- intact (we set is_active=0 rather than DELETE the row).
    CREATE TABLE IF NOT EXISTS submission_secondary_techs (
      submission_id INTEGER NOT NULL REFERENCES submissions(id) ON DELETE CASCADE,
      secondary_tech_id INTEGER NOT NULL REFERENCES secondary_techs(id) ON DELETE CASCADE,
      PRIMARY KEY (submission_id, secondary_tech_id)
    );
    CREATE INDEX IF NOT EXISTS idx_subm_sec_techs_secondary
      ON submission_secondary_techs(secondary_tech_id);

    CREATE TABLE IF NOT EXISTS tech_patterns (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      app_login TEXT NOT NULL,
      period_start INTEGER NOT NULL,
      period_end INTEGER NOT NULL,
      generated_at INTEGER NOT NULL,
      submission_count INTEGER NOT NULL,
      strengths_json TEXT NOT NULL,
      issues_json TEXT NOT NULL,
      coaching_json TEXT NOT NULL,
      summary_text TEXT NOT NULL,
      raw_response_json TEXT,
      ai_model TEXT,
      UNIQUE (app_login, period_start)
    );
    CREATE INDEX IF NOT EXISTS idx_tech_patterns_login
      ON tech_patterns(app_login, period_start DESC);
  `);

  // Idempotent column renames for databases created with the older schema
  // (when the auth model was Splynx-credential proxy). Safe to run on every
  // boot: PRAGMA table_info checks current shape and ALTER is skipped if
  // the rename has already been applied.
  const cols = (table: string) =>
    new Set(
      (d.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((r) => r.name),
    );
  const subCols = cols("submissions");
  if (subCols.has("splynx_user_id") && !subCols.has("splynx_admin_id")) {
    d.exec(`ALTER TABLE submissions RENAME COLUMN splynx_user_id TO splynx_admin_id`);
  }
  if (subCols.has("splynx_login") && !subCols.has("app_login")) {
    d.exec(`ALTER TABLE submissions RENAME COLUMN splynx_login TO app_login`);
  }
  // 2026-04-30: admin can hide a submission (e.g. duplicate, typo task ID)
  // without deleting it. Hidden rows are filtered out of the default
  // Submissions list view and from all Performance dashboard rollups.
  if (!subCols.has("hidden")) {
    d.exec(`ALTER TABLE submissions ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0`);
    d.exec(`CREATE INDEX IF NOT EXISTS idx_submissions_visible ON submissions(hidden, created_at DESC)`);
  }

  // 2026-05-19: per-job-type AI requirements-coverage check. JSON blob
  // holds an array of {requirement, status, evidence} items as scored
  // by the summariser when the `requirements_check_enabled` setting is
  // on. NULL when the setting was off at submit time, or for legacy
  // submissions. Admin-only data; never reaches WhatsApp / Splynx /
  // PDF — the formatters don't read this column.
  if (!subCols.has("requirements_check_json")) {
    d.exec(`ALTER TABLE submissions ADD COLUMN requirements_check_json TEXT`);
  }

  // 2026-05-21: free-text "stock used" field captured by the tech
  // alongside the regular Notes. Stored verbatim so the office has an
  // audit trail of exactly what the tech typed, and ALSO fed to the AI
  // so the summariser can roll it into the existing materials array
  // (with codes preserved). NULL on legacy rows and on jobs where the
  // tech left the field blank.
  if (!subCols.has("stock_notes")) {
    d.exec(`ALTER TABLE submissions ADD COLUMN stock_notes TEXT`);
  }

  // 2026-11-05: "Who checked?" — one name from the fixed CHECKERS list in
  // types.ts. NULL on legacy rows and on admin manual entries that skip it.
  if (!subCols.has("checked_by")) {
    d.exec(`ALTER TABLE submissions ADD COLUMN checked_by TEXT`);
  }

  // 2026-05-29: admin "tracking flag" annotation on a submission.
  // Independent of the existing admin_score override (which still
  // replaces the AI's effective score on dashboards) — this flag is
  // purely a marker + note for performance-review patterns. None of
  // these columns ever feed into effective_score math. Partial index
  // makes the "count flagged per tech in a period" query cheap.
  if (!subCols.has("admin_flag_note")) {
    d.exec(`ALTER TABLE submissions ADD COLUMN admin_flag_note TEXT`);
  }
  if (!subCols.has("admin_flag_score")) {
    d.exec(`ALTER TABLE submissions ADD COLUMN admin_flag_score INTEGER`);
  }
  if (!subCols.has("admin_flagged_at")) {
    d.exec(`ALTER TABLE submissions ADD COLUMN admin_flagged_at INTEGER`);
  }
  if (!subCols.has("admin_flagged_by")) {
    d.exec(`ALTER TABLE submissions ADD COLUMN admin_flagged_by TEXT`);
  }
  d.exec(
    `CREATE INDEX IF NOT EXISTS idx_submissions_flagged
       ON submissions(app_login, admin_flagged_at)
       WHERE admin_flagged_at IS NOT NULL`,
  );

  // 2026-05-28: per-tech "Zoom billable" allowlist. When 1, the tech
  // sees an extra picker on the submit page to tag the job as one of
  // three Zoom-billable types — that picker overrides the AI's
  // job_type classification on the resulting submission. Other techs
  // never see the picker. Default 0 on existing rows.
  const techCols = cols("techs");
  if (!techCols.has("zoom_billable")) {
    d.exec(`ALTER TABLE techs ADD COLUMN zoom_billable INTEGER NOT NULL DEFAULT 0`);
  }

  // 2026-05-27: client-generated idempotency token, persisted so a
  // retry of the same submit (e.g. lost response, tech re-taps) hits
  // a duplicate check before a second row is inserted. NULL when the
  // client didn't send one (legacy bundle, admin manual submit path).
  // Partial index keeps NULL rows out of the lookup entirely.
  if (!subCols.has("idempotency_key")) {
    d.exec(`ALTER TABLE submissions ADD COLUMN idempotency_key TEXT`);
    d.exec(
      `CREATE INDEX IF NOT EXISTS idx_submissions_idem
         ON submissions(app_login, idempotency_key)
         WHERE idempotency_key IS NOT NULL`,
    );
  }
  const sesCols = cols("sessions");
  if (sesCols.has("splynx_user_id") && !sesCols.has("splynx_admin_id")) {
    d.exec(`ALTER TABLE sessions RENAME COLUMN splynx_user_id TO splynx_admin_id`);
  }
  if (sesCols.has("splynx_login") && !sesCols.has("app_login")) {
    d.exec(`ALTER TABLE sessions RENAME COLUMN splynx_login TO app_login`);
  }

  // 2026-05-06: AI rating now produces structured strengths/improvements
  // bullets instead of a free-form rationale paragraph. Two new nullable
  // JSON columns hold those arrays. ai_rationale stays as the legacy
  // fallback for old rows; new rows write empty string into it. Admin
  // rationale stays as a single textarea (per the operator's design call).
  const ratingCols = cols("submission_ratings");
  if (!ratingCols.has("ai_strengths_json")) {
    d.exec(`ALTER TABLE submission_ratings ADD COLUMN ai_strengths_json TEXT`);
  }
  if (!ratingCols.has("ai_improvements_json")) {
    d.exec(`ALTER TABLE submission_ratings ADD COLUMN ai_improvements_json TEXT`);
  }

  // 2026-05-06: multi-admin support. Audit log now attributes each action
  // to the admin who performed it. Nullable so legacy rows (single env-var
  // admin era) keep showing up as "—" in the actor column.
  const actionCols = cols("admin_actions");
  if (!actionCols.has("actor_login")) {
    d.exec(`ALTER TABLE admin_actions ADD COLUMN actor_login TEXT`);
  }

  // 2026-08-18: tech-authored amendments. A tech may append exactly one
  // amendment to their own submission within 24 hours of submitting it.
  // The original submissions row is never modified; the amendment is a
  // separate row with its own comment, Splynx-comment id, WhatsApp
  // message ids, and status. Enforced-single via UNIQUE(submission_id).
  // See docs in server/src/pipeline/submit-amendment.ts.
  d.exec(`
    CREATE TABLE IF NOT EXISTS submission_amendments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      submission_id INTEGER NOT NULL UNIQUE REFERENCES submissions(id),
      comment TEXT NOT NULL,
      actor_login TEXT NOT NULL,
      splynx_comment_id INTEGER,
      splynx_pdf_file_id INTEGER,
      wa_message_id TEXT,
      wa_zoom_message_id TEXT,
      pdf_path TEXT,
      status TEXT NOT NULL,
      error TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_amendments_submission
      ON submission_amendments(submission_id);
  `);
  const photoCols = cols("submission_photos");
  if (!photoCols.has("amendment_id")) {
    d.exec(`ALTER TABLE submission_photos ADD COLUMN amendment_id INTEGER NULL
              REFERENCES submission_amendments(id)`);
    d.exec(`CREATE INDEX IF NOT EXISTS idx_photos_amendment
              ON submission_photos(amendment_id) WHERE amendment_id IS NOT NULL`);
  }

  // 2026-05-04: rating scale migrated from 1–5 to 1–10. Existing scores are
  // doubled so the meaning of historical ratings (and the few-shot calibration
  // they provide to the AI) is preserved one-for-one. Idempotent via the
  // migrations_meta marker — never re-applies on container restart.
  d.exec(`
    CREATE TABLE IF NOT EXISTS migrations_meta (
      key TEXT PRIMARY KEY,
      applied_at INTEGER NOT NULL
    );
  `);
  const SCORE_MIGRATION_KEY = "scores_1to5_to_1to10";
  const alreadyApplied = d
    .prepare(`SELECT 1 FROM migrations_meta WHERE key = ?`)
    .get(SCORE_MIGRATION_KEY);
  if (!alreadyApplied) {
    const tx = d.transaction(() => {
      d.prepare(`UPDATE submission_ratings SET ai_score = ai_score * 2 WHERE ai_score IS NOT NULL`).run();
      d.prepare(`UPDATE submission_ratings SET admin_score = admin_score * 2 WHERE admin_score IS NOT NULL`).run();

      const rows = d
        .prepare(
          `SELECT id, ai_dimensions_json, admin_dimensions_json FROM submission_ratings`,
        )
        .all() as {
        id: number;
        ai_dimensions_json: string;
        admin_dimensions_json: string | null;
      }[];
      const updateAi = d.prepare(
        `UPDATE submission_ratings SET ai_dimensions_json = ? WHERE id = ?`,
      );
      const updateAdmin = d.prepare(
        `UPDATE submission_ratings SET admin_dimensions_json = ? WHERE id = ?`,
      );
      for (const r of rows) {
        const aiDoubled = doubleDimensionsJson(r.ai_dimensions_json);
        if (aiDoubled !== null) updateAi.run(aiDoubled, r.id);
        if (r.admin_dimensions_json) {
          const adminDoubled = doubleDimensionsJson(r.admin_dimensions_json);
          if (adminDoubled !== null) updateAdmin.run(adminDoubled, r.id);
        }
      }

      d.prepare(
        `INSERT INTO migrations_meta(key, applied_at) VALUES (?, ?)`,
      ).run(SCORE_MIGRATION_KEY, Date.now());
    });
    tx();
  }
}

function doubleDimensionsJson(json: string): string | null {
  try {
    const obj = JSON.parse(json) as Record<string, unknown>;
    const out: Record<string, number> = {};
    for (const k of Object.keys(obj)) {
      const v = obj[k];
      if (typeof v !== "number" || !Number.isFinite(v)) return null;
      out[k] = Math.round(v * 2);
    }
    return JSON.stringify(out);
  } catch {
    return null;
  }
}
