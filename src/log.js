/**
 * log.js -- the deploy engine's rows in MindAttic.Log.
 *
 * Rows go to the MindAttic.Log.db Vault assigns this app (%APPDATA%\MindAttic\Logging\MindAttic.Deploy, the path of
 * VaultPaths.LoggingDbPath), in the schema of MindAttic.Log's LogSchema.CreateTableSqlite, so the Log Reader shows
 * them beside the C# CLI's. Serilog is .NET only; this is the workspace's Node writer pattern (MindAttic.Components
 * electron-main/log/sink.ts).
 *
 * Logging never fails or holds up a deploy:
 *   - every row is written as it is logged, so Ctrl+C (which ends node without running any handler) loses nothing;
 *   - a locked database is waited on briefly, then left alone for a while; its rows are kept and tried again;
 *   - a database that can't be opened, or rows still unwritten at exit, give one line on stderr.
 *
 * Never logged: passwords, tokens, connection strings, environment dumps. Every text passes `redact`.
 */

'use strict';

const fs            = require('fs');
const os            = require('os');
const path          = require('path');
const crypto        = require('crypto');
const child_process = require('child_process');

const APPLICATION = 'MindAttic.Deploy';
const COMPONENT   = 'MindAttic.Deploy';

/** Overrides the database file (tests point it at a temp file). The C# CLI reads the same variable. */
const DB_ENV_VAR  = 'MINDATTIC_DEPLOY_LOG_DB';
/** The C# CLI's run id, so its rows and the engine's share a CorrelationId. */
const RUN_ENV_VAR = 'MINDATTIC_DEPLOY_RUN';

const LEVEL = { info: 2, warn: 3, error: 4, fatal: 5 }; // MindAttic.Log's LogSeverity

const BUSY_MS      = 250;   // how long one write waits for another process's lock
const BUSY_EXIT_MS = 1000;  // the same for the last write, at exit
const RETRY_MS     = 5000;  // how long a locked database is left alone
const MAX_QUEUED   = 5000;  // rows kept while it is locked; the oldest go first
const MAX_LISTED   = 500;   // file names listed in one row

const CREATE_TABLE = `
CREATE TABLE IF NOT EXISTS MindAttic_Log (
    Id              INTEGER PRIMARY KEY AUTOINCREMENT,
    TimestampUtc    TEXT    NOT NULL,
    Level           INTEGER NOT NULL,
    Application     TEXT    NOT NULL,
    Category        TEXT    NULL,
    Message         TEXT    NOT NULL,
    MessageTemplate TEXT    NULL,
    Exception       TEXT    NULL,
    PropertiesJson  TEXT    NULL,
    CorrelationId   TEXT    NULL,
    MachineName     TEXT    NULL
);
CREATE INDEX IF NOT EXISTS IX_MindAttic_Log_TimestampUtc ON MindAttic_Log(TimestampUtc);
CREATE INDEX IF NOT EXISTS IX_MindAttic_Log_Level ON MindAttic_Log(Level);
CREATE INDEX IF NOT EXISTS IX_MindAttic_Log_Application ON MindAttic_Log(Application);
CREATE INDEX IF NOT EXISTS IX_MindAttic_Log_CorrelationId ON MindAttic_Log(CorrelationId);`;

const INSERT = `INSERT INTO MindAttic_Log
  (TimestampUtc, Level, Application, Category, Message, MessageTemplate, Exception, PropertiesJson, CorrelationId, MachineName)
  VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, ?)`;

// --- what may be written ----------------------------------------------------

const REDACTED = '[redacted]';
const secrets  = new Set();

/** Registers a value (the FTP password) to be masked wherever it appears. */
function addSecret(value) {
    if (typeof value === 'string' && value.length >= 4) secrets.add(value);
}

const PATTERNS = [
    // Node's JSON.parse errors quote the text they failed on, which for the FTP settings is the credential itself.
    [/Unexpected token[\s\S]*? is not valid JSON/g, 'Unexpected token (text left out)'],
    [/"[\s\S]*" is not valid JSON/g, '(text left out) is not valid JSON'],
    // basic-ftp quotes the whole command when it holds a control character.
    [/\bPASS\s+(?!###)[^)\r\n]+/g, `PASS ${REDACTED}`],
    // user:token@host in a git remote URL.
    [/([a-z][a-z0-9+.-]*:\/\/)[^\s/@"']+@/gi, `$1${REDACTED}@`],
    [/\b(?:gh[pousr]_|github_pat_)[A-Za-z0-9_]+/g, REDACTED],
    [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/g, `$1 ${REDACTED}`],
    [/("(?:password|passwd|pwd|secret|token|api[-_]?key|access[-_]?token|authorization|cookie)"\s*:\s*")[^"]*/gi, `$1${REDACTED}`],
    [/\b((?:password|passwd|pwd|secret|token|api[-_]?key)\s*[=:]\s*)(?!\[redacted\])[^\s,;"'&]+/gi, `$1${REDACTED}`],
];

/** `text` without registered secrets or anything shaped like a credential. */
function redact(text) {
    let out = String(text);
    for (const s of secrets) out = out.split(s).join(REDACTED);
    for (const [re, to] of PATTERNS) out = out.replace(re, to);
    return out;
}

function redactDeep(value) {
    if (typeof value === 'string') return redact(value);
    if (Array.isArray(value)) return value.map(redactDeep);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redactDeep(v)]));
    return value;
}

/**
 * The command line as it may be logged: flags by name, and values only for the flags in `valueFlags` (names
 * without `--`). Any other bare word could be a pasted secret, so it is only counted.
 */
function describeArgs(argv, valueFlags) {
    const out = [];
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (!a.startsWith('-')) { out.push('[argument]'); continue; }
        out.push(redact(a));
        const next = argv[i + 1];
        if (a.startsWith('--') && valueFlags.has(a.slice(2)) && next !== undefined && !next.startsWith('-')) {
            out.push(redact(next));
            i++;
        }
    }
    return out.join(' ');
}

// --- where ------------------------------------------------------------------

/** VaultPaths.LoggingDbPath('MindAttic.Deploy'), or the file MINDATTIC_DEPLOY_LOG_DB names. */
function logDbPath(env = process.env) {
    const file = (env[DB_ENV_VAR] || '').trim();
    if (file) return file;
    let root = (env.MINDATTIC_VAULT_ROAMING_ROOT || '').trim();
    if (!root) {
        const home = (env.HOME || '').trim();
        const appData = (env.APPDATA || '').trim() || (env.XDG_CONFIG_HOME || '').trim() || (home && path.join(home, '.config'));
        if (!appData) throw new Error('neither MINDATTIC_VAULT_ROAMING_ROOT nor APPDATA is set');
        root = path.join(appData, 'MindAttic');
    }
    return path.join(root, 'Logging', APPLICATION, 'MindAttic.Log.db');
}

/** node:sqlite without its ExperimentalWarning, which would add a line to every run's output. */
function loadSqlite() {
    const emit = process.emitWarning;
    process.emitWarning = (warning, ...rest) => {
        const type = rest[0] && typeof rest[0] === 'object' ? rest[0].type : rest[0];
        if (type !== 'ExperimentalWarning') emit.call(process, warning, ...rest);
    };
    try { return require('node:sqlite'); }
    finally { process.emitWarning = emit; }
}

/** SQLITE_BUSY (5) or SQLITE_LOCKED (6), extended codes included. */
function isLocked(e) {
    const code = e && e.errcode;
    return typeof code === 'number' && ((code & 0xff) === 5 || (code & 0xff) === 6);
}

// --- the log ----------------------------------------------------------------

class DeployLog {
    /** opts: { file, warn(line), runId } -- all optional. */
    constructor(opts = {}) {
        this.file    = opts.file;
        this.warnOut = opts.warn || ((line) => process.stderr.write(line));
        this.runId   = opts.runId || process.env[RUN_ENV_VAR] || crypto.randomUUID();
        this.started = Date.now();
        this.queue   = [];
        this.retryAt = 0;
        this.db      = null;
        this.off     = false;
    }

    info(category, message, details)  { this.write('info', category, message, details); }
    warn(category, message, details)  { this.write('warn', category, message, details); }
    error(category, message, details) { this.write('error', category, message, details); }
    fatal(category, message, details) { this.write('fatal', category, message, details); }

    /** details: { error, properties }. Never throws. */
    write(level, category, message, details = {}) {
        if (this.off) return;
        try {
            const { error, properties } = details;
            this.queue.push([
                new Date().toISOString(), LEVEL[level], APPLICATION, category, redact(message),
                error === undefined || error === null ? null : redact(error.stack || error),
                JSON.stringify({ Component: COMPONENT, ...redactDeep(properties || {}) }),
                this.runId, os.hostname(),
            ]);
            this.flush();
        } catch (e) {
            this.turnOff(e);
        }
    }

    /** Writes the queued rows. A locked database keeps them for a later call, except at the last one. */
    flush(last = false) {
        if (this.off || this.queue.length === 0) return;
        if (!last && Date.now() < this.retryAt) return;
        try {
            if (!this.db) this.db = this.open();
            if (last) this.db.exec(`PRAGMA busy_timeout=${BUSY_EXIT_MS};`);
            this.db.exec('BEGIN IMMEDIATE');
            const insert = this.db.prepare(INSERT);
            for (const row of this.queue) insert.run(...row);
            this.db.exec('COMMIT');
            this.queue = [];
        } catch (e) {
            try { if (this.db) this.db.exec('ROLLBACK'); } catch (_) { /* no transaction was open */ }
            if (last || !isLocked(e)) { this.turnOff(e); return; }
            this.retryAt = Date.now() + RETRY_MS;
            if (this.queue.length > MAX_QUEUED) this.queue = this.queue.slice(-MAX_QUEUED);
        }
    }

    open() {
        const file = this.file || logDbPath();
        const { DatabaseSync } = loadSqlite();
        fs.mkdirSync(path.dirname(file), { recursive: true });
        const db = new DatabaseSync(file);
        try {
            db.exec(`PRAGMA busy_timeout=${BUSY_MS};`);
            db.exec('PRAGMA journal_mode=WAL;');
            db.exec('PRAGMA synchronous=NORMAL;');
            db.exec(CREATE_TABLE);
            return db;
        } catch (e) {
            try { db.close(); } catch (_) { /* the first error is the one to report */ }
            throw e;
        }
    }

    /** One line on stderr, then silence: the deploy goes on without a log. */
    turnOff(e) {
        if (this.off) return;
        this.off = true;
        const lost = this.queue.length;
        this.queue = [];
        try { this.warnOut(`deploy.js: logging is off for this run, ${lost} row(s) not written to MindAttic.Log (${redact((e && e.message) || e)})\n`); }
        catch (_) { /* no stderr */ }
        this.closeDb();
    }

    closeDb() {
        const db = this.db;
        this.db = null;
        try { if (db) db.close(); } catch (_) { /* the process is ending or the log is off */ }
    }

    close() {
        this.flush(true);
        this.closeDb();
    }

    /**
     * Logs an exception that ends the process and, on every exit node gets to run (a normal end, process.exit, a
     * crash), the exit code and duration. Neither handler changes how the process ends. There is deliberately no
     * SIGINT handler: it would stop Ctrl+C from ending a run at once, and the pipeline would go on to the next target.
     */
    watchProcess() {
        process.on('uncaughtExceptionMonitor', (error, origin) => {
            this.fatal('Engine', `Unhandled exception (${origin}): ${(error && error.message) || error}`, { error });
        });
        process.on('exit', (code) => {
            const seconds = this.secondsSince(this.started);
            this.write(code === 0 ? 'info' : code === 2 ? 'warn' : 'error', 'Engine', `Run ended with exit code ${code} after ${seconds} s`,
                { properties: { exitCode: code, seconds } });
            this.close();
        });
    }

    secondsSince(ms) { return Math.round((Date.now() - ms) / 100) / 10; }
}

/** The commit checked out in `root`/`dir` (or that `ref` names there), or null when git can't say. Never throws. */
function commitOf(root, dir, ref = 'HEAD') {
    try {
        const args = ['-C', path.resolve(root, dir), 'rev-parse', '--verify', '--quiet', ref];
        const r = child_process.spawnSync('git', args, { encoding: 'utf8', timeout: 3000, windowsHide: true });
        return !r.error && r.status === 0 ? r.stdout.trim() : null;
    } catch (_) {
        return null;
    }
}

/** `files` as a row lists them: at most MAX_LISTED names. */
function listed(files) {
    return files.length > MAX_LISTED ? [...files.slice(0, MAX_LISTED), `...and ${files.length - MAX_LISTED} more`] : files;
}

module.exports = { DeployLog, addSecret, redact, describeArgs, logDbPath, commitOf, listed, DB_ENV_VAR, RUN_ENV_VAR };
