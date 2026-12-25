#!/usr/bin/env node
/*
 * deploy.js -- two pipelines under one roof: root sites (including the linked
 * mindattic-web group, see linked.js) and apps. A run without a mode flag
 * prints usage and exits 2.
 *
 *   Root sites (--site / --sites):
 *     For each site in projects.json.sites, run preDeploy hooks,
 *     stamp index.htm with a Last Updated timestamp, then FTPS-upload
 *     the configured files glob to the site's ftpRemotePath. Members of the
 *     linked group go through src/linked.js instead (pin, commit, tag, push,
 *     CDN gate, then FTP).
 *
 *   Apps (--app / --apps):
 *     For each app in projects.json.apps (Blazor / GitHub-Actions-driven),
 *     run preDeploy hooks (package-pull, powershell, dotnet-build), stage
 *     any `stageOnly` paths, commit (if staged changes), and push the
 *     configured branch. The push triggers the project's existing
 *     .github/workflows/<workflow>.yml. Disabled apps print their note
 *     and skip without firing. An enabled app whose repo is archived on
 *     GitHub is refused by a preflight check (fires an error, not a push),
 *     even on --dry-run.
 *
 * Flags (also accept `--flag=value` form):
 *   --site <slug>          : site mode    -- deploy a root site. A member of a linked group
 *                            (projects.json linkedGroups) deploys the WHOLE group -- see src/linked.js
 *   --sites                : site mode    -- deploy every root site (the linked group goes through the linked flow)
 *   --uiux | --package     : linked mode  -- publish MindAttic.Components (the shared jsDelivr web package) and deploy the whole linked group
 *   --no-link              : site mode    -- escape hatch: deploy ONLY the named site, skipping the linked flow
 *   --with-tests           : linked mode  -- also run MindAttic.Components/web/tests (npm run test:local) as a gate
 *   --app <slug>           : app mode     -- deploy a single Blazor app (via GitHub Actions)
 *   --apps                 : app mode     -- deploy every ENABLED app (use --include-disabled to surface stubs)
 *   --include-disabled     : app mode     -- include `disabled: true` apps in --apps iteration
 *   --dry-run              : any mode     -- preview without firing: app skips commit/push; site skips hooks+stamp+FTP
 *
 * Credentials live in secrets/ftp.json (or MINDATTIC_FTP_JSON env in CI).
 */

'use strict';

const fs            = require('fs');
const fsp           = require('fs/promises');
const path          = require('path');
const child_process = require('child_process');
const crypto        = require('crypto');
const { Readable, Writable } = require('stream');
const ftp           = require('basic-ftp');
const { stampIndex } = require('./stamp');
const { DeployLog, addSecret, describeArgs, commitOf, listed } = require('./log');

const repoRoot    = path.resolve(__dirname, '..');
const projectsPath = path.join(repoRoot, 'projects.json');
const secretsPath  = path.join(repoRoot, 'secrets', 'ftp.json');

// Normalize argv: split `--foo=bar` into `--foo` `bar` so the simple parser below works.
const argv = process.argv.slice(2).flatMap((a) => {
    if (a.startsWith('--') && a.includes('=')) {
        const eq = a.indexOf('=');
        return [a.slice(0, eq), a.slice(eq + 1)];
    }
    return [a];
});

// Flags that take a value; the parser below and the log's command line both need them.
const VALUE_FLAGS = new Set(['site', 'app']);

const log = new DeployLog();
log.watchProcess();
log.info('Engine', `deploy.js ${require('../package.json').version} started: ${describeArgs(argv, VALUE_FLAGS) || '(no arguments)'}`);

// Refuses the command line: the row says why, stderr says it with `text`, exit 2 = usage error.
function refuse(why, text) {
    log.warn('Engine', `Refused, nothing deployed: ${why}`);
    process.stderr.write(text);
    process.exit(2);
}

const USAGE = `\
deploy.js -- two pipelines under one roof (sites / apps).
A mode flag is required: --site, --sites, --uiux, --app or --apps.

Flags (also accept --flag=value form):
  --site <slug>        site mode:    deploy a root site (a linked-group member deploys the WHOLE group:
                       pin + commit + tag + push every repo, CDN gate, then FTP for every site in the group)
  --sites              site mode:    deploy every root site (linked group first, via the linked flow)
  --uiux | --package   linked mode:  publish MindAttic.Components and deploy the whole linked group
  --no-link            site mode:    ESCAPE HATCH -- deploy only the named site (loud warning)
  --with-tests         linked mode:  also run MindAttic.Components/web/tests as a gate before publishing
  --app <slug>         app mode:     deploy a single Blazor app via GitHub Actions
  --apps               app mode:     deploy every enabled app
  --include-disabled   app mode:     include disabled apps in --apps iteration
  --dry-run            preview without firing (no site hooks, no FTP, no git push)

  --help, -h           show this help and exit

Run: node src/deploy.js [flags]
`;

if (argv.includes('--help') || argv.includes('-h')) {
    process.stdout.write(USAGE);
    process.exit(0);
}

// Reject unknown flags up front (usage, exit 2) so a typo can never fall
// through to a deploy.
const KNOWN_FLAGS = new Set([
    'site', 'sites', 'app', 'apps', 'include-disabled', 'dry-run',
    'uiux', 'package', 'no-link', 'with-tests',
    'help',
]);
for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
        const name = a.slice(2);
        if (!KNOWN_FLAGS.has(name)) {
            refuse(`unknown flag --${name}`, `deploy.js: unknown flag --${name}\n\n${USAGE}`);
        }
        if (VALUE_FLAGS.has(name)) i++;
    } else if (a.startsWith('-') && a !== '-') {
        refuse(`unknown flag ${a}`, `deploy.js: unknown flag ${a}\n\n${USAGE}`);
    } else {
        // A stray positional (e.g. `--sites mindattic.com`, meaning `--site mindattic.com`) would otherwise
        // be ignored and the run would deploy EVERY site.
        refuse('unexpected argument', `deploy.js: unexpected argument '${a}' (only --site and --app take a value)\n\n${USAGE}`);
    }
}

function boolFlag(name) {
    return argv.includes('--' + name);
}

function stringFlag(name) {
    const i = argv.indexOf('--' + name);
    if (i < 0) return undefined;
    const v = argv[i + 1];
    if (v === undefined || v.startsWith('--')) {
        throw new Error(`Flag --${name} requires a value (got ${v === undefined ? 'end of args' : 'another flag: ' + v}).`);
    }
    return v;
}

// These parse argv and can throw on a malformed flag (e.g. `--site` with no
// value). They run at module scope, outside main()'s catch, so wrap them here
// to surface the clean `deploy.js: ...` error instead of a V8 stack trace.
let siteSlug, allSites, appSlug, allApps, dryRun, includeDisabled, uiuxMode, noLink, withTests;
try {
    siteSlug        = stringFlag('site');
    allSites        = boolFlag('sites');
    appSlug         = stringFlag('app');
    allApps         = boolFlag('apps');
    dryRun          = boolFlag('dry-run');
    includeDisabled = boolFlag('include-disabled');
    uiuxMode        = boolFlag('uiux') || boolFlag('package');
    noLink          = boolFlag('no-link');
    withTests       = boolFlag('with-tests');
} catch (e) {
    refuse('a flag is missing its value', `deploy.js: ${e.message}\n`);
}

// Linked-deploy modifiers are meaningless on their own; reject them instead of silently ignoring them
// (e.g. `--no-link` in app mode would otherwise look like it did something).
if (noLink && !siteSlug && !allSites) {
    refuse('--no-link without a site flag', `deploy.js: --no-link only applies with --site <slug> or --sites.\n`);
}
if (withTests && !siteSlug && !allSites && !uiuxMode) {
    refuse('--with-tests without a linked deploy', `deploy.js: --with-tests only applies to a linked deploy (--site <member>, --sites or --uiux).\n`);
}

// Site and app modes are separate runs; main() would silently drop the site flags if both were given.
if ((siteSlug || allSites || uiuxMode) && (appSlug || allApps)) {
    refuse('site and app flags together', `deploy.js: site flags (--site/--sites/--uiux) and app flags (--app/--apps) cannot be combined; run them separately.\n`);
}

// No mode flag: there is no default pipeline, so refuse rather than guess.
// Exit 2 = usage error, same as an unknown flag.
if (!siteSlug && !allSites && !uiuxMode && !appSlug && !allApps) {
    refuse('no mode given', `deploy.js: no mode given (use --site, --sites, --uiux, --app or --apps).\n\n${USAGE}`);
}

// Single FTPS connect path for site mode and the linked deploy. Validates the
// server certificate by default; a legacy/self-signed host can opt out by
// setting "rejectUnauthorized": false in secrets/ftp.json.
function accessFtp(client, ftpCfg) {
    const secureOptions = { rejectUnauthorized: ftpCfg.rejectUnauthorized !== false };
    // When connecting by IP (or any host that won't appear in the server's
    // cert), set "servername" in secrets/ftp.json to a hostname the cert
    // actually covers. TLS then validates the (still fully-checked) cert chain
    // and matches identity against that name via SNI, instead of the bare IP
    // which can never be in a cert. For this GoDaddy shared host the cert SANs
    // are *.prod.phx3.secureserver.net and prod.phx3.secureserver.net.
    if (ftpCfg.servername) secureOptions.servername = ftpCfg.servername;
    return client.access({
        host:     ftpCfg.host,
        port:     ftpCfg.port || 21,
        user:     ftpCfg.user,
        password: ftpCfg.password,
        secure:   ftpCfg.secure !== false,
        secureOptions,
    });
}

// The FTP host, once the settings are read; rows name it. A plain dry run never reads them.
let ftpHost = null;

function loadFtpSettings() {
    const cfg = readFtpSettings();
    addSecret(cfg?.password);
    ftpHost = cfg?.host || null;
    return cfg;
}

function readFtpSettings() {
    if (process.env.MINDATTIC_FTP_JSON) {
        try { return JSON.parse(process.env.MINDATTIC_FTP_JSON); }
        catch (e) { throw new Error('MINDATTIC_FTP_JSON env var is not valid JSON: ' + e.message); }
    }
    if (!fs.existsSync(secretsPath)) {
        throw new Error(`secrets/ftp.json not found. Copy ftp.json.template -> ftp.json and fill in credentials, or set MINDATTIC_FTP_JSON.`);
    }
    return JSON.parse(fs.readFileSync(secretsPath, 'utf8'));
}

// --- site-mode helpers ------------------------------------------------------

function expandFiles(sourceDir, patterns) {
    const all = fs.readdirSync(sourceDir).filter((f) => {
        try { return fs.statSync(path.join(sourceDir, f)).isFile(); }
        catch (_) { return false; }
    });
    const out = new Set();
    for (const pat of patterns) {
        if (pat.includes('*')) {
            // Escape every regex metacharacter except `*`, then turn `*` into `.*`.
            // (Previously only `.` was escaped, so a glob with e.g. `+` or `(` would
            // be interpreted as a regex operator rather than a literal.)
            const re = new RegExp('^' + pat.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$');
            all.filter((f) => re.test(f)).forEach((f) => out.add(f));
        } else if (fs.existsSync(path.join(sourceDir, pat))) {
            out.add(pat);
        }
    }
    return [...out].sort();
}


// The shared package repo comes from projects.json (the first linkedGroups entry with a `package`),
// never from a hard-coded folder name.
let loadedConfig = null;

function runPackagePull() {
    const g = Object.values((loadedConfig && loadedConfig.linkedGroups) || {}).find((x) => x.package);
    if (!g) throw new Error('package-pull hook: projects.json has no linkedGroups entry with a `package`.');
    const pkgRepo = path.resolve(repoRoot, g.package.sourceDir);
    if (!fs.existsSync(path.join(pkgRepo, '.git'))) {
        throw new Error(`${g.package.repo} is not a git repo at ${pkgRepo}. Clone https://github.com/${g.package.repo}.git into that folder before re-running deploy.`);
    }
    process.stdout.write(`  [hook] git -C ${pkgRepo} pull --no-edit --no-rebase\n`);
    const r = child_process.spawnSync('git', ['-C', pkgRepo, 'pull', '--no-edit', '--no-rebase'], { stdio: 'inherit' });
    if (r.status !== 0) {
        throw new Error(`git pull on ${g.package.repo} failed (exit ${r.status}). Resolve the conflict / uncommitted changes and re-run.`);
    }
}

function runPowershellHook(file, args) {
    const abs = path.resolve(repoRoot, file);
    if (!fs.existsSync(abs)) {
        throw new Error(`PowerShell script not found: ${abs}`);
    }
    const resolvedArgs = (args || []).map((a) => {
        if (a.startsWith('-') || path.isAbsolute(a)) return a;
        if (a.includes('/') || a.includes('\\') || a.startsWith('..')) return path.resolve(repoRoot, a);
        return a;
    });
    process.stdout.write(`  [hook] powershell -File ${abs}${resolvedArgs.length ? ' ' + resolvedArgs.join(' ') : ''}\n`);
    const r = child_process.spawnSync(
        'powershell',
        ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', abs, ...resolvedArgs],
        { stdio: 'inherit' }
    );
    if (r.error) throw new Error(`failed to launch powershell (is it on PATH?): ${r.error.message}`);
    return r.status;
}

function runDotnetBuildHook(project, configuration) {
    const abs = path.resolve(repoRoot, project);
    if (!fs.existsSync(abs)) {
        throw new Error(`dotnet project not found: ${abs}`);
    }
    const cfg = configuration || 'Release';
    process.stdout.write(`  [hook] dotnet build ${abs} -c ${cfg}\n`);
    const r = child_process.spawnSync('dotnet', ['build', abs, '-c', cfg, '--nologo'], { stdio: 'inherit' });
    if (r.error) throw new Error(`failed to launch dotnet (is it on PATH?): ${r.error.message}`);
    return r.status;
}

// opts (linked deploy only): { tag, skipPackagePull }.
//   - skipPackagePull: the linked flow already verified the repo (clean, on main, not behind origin), so
//     the `git pull` hook is redundant there.
//   - tag: appended to a powershell hook that declares `tagArg` (e.g. "-Tag") so the sync
//     script splices the SAME package tag the linked flow pins and publishes.
async function executePreDeploy(profile, opts = {}) {
    for (const hook of profile.preDeploy || []) {
        const required = hook.required !== false;
        try {
            if (hook.kind === 'package-pull') {
                if (opts.skipPackagePull) {
                    process.stdout.write(`  [hook] package-pull skipped (the linked deploy already verified the repo)\n`);
                } else {
                    runPackagePull();
                }
            } else if (hook.kind === 'powershell') {
                const hookArgs = [...(hook.args || [])];
                if (opts.tag && hook.tagArg) hookArgs.push(hook.tagArg, opts.tag);
                // A hook that ships something (Gadfly's deploy-azure.ps1) declares the flag that makes it a rehearsal.
                if (dryRun && hook.dryRunArg) hookArgs.push(hook.dryRunArg);
                const code = runPowershellHook(hook.file, hookArgs);
                if (code !== 0) throw new Error(`hook exited ${code}`);
            } else if (hook.kind === 'dotnet-build') {
                const code = runDotnetBuildHook(hook.project, hook.configuration);
                if (code !== 0) throw new Error(`hook exited ${code}`);
            } else {
                throw new Error(`Unknown preDeploy kind: ${hook.kind}`);
            }
        } catch (e) {
            if (required) throw e;
            log.warn('Hook', `Optional ${hook.kind} hook of ${profile.slug} failed, the deploy went on: ${e.message}`, { error: e });
            process.stdout.write(`  [hook] (optional) ${e.message} -- continuing\n`);
        }
    }
}

// One site, logged: what was sent where, from which commit, how it ended and how long it took. This pipeline
// never deletes a remote file, so `deleted` is always 0.
async function deployOneSite(client, site, opts = {}) {
    const started = Date.now();
    const mode = dryRun ? 'dry run' : 'live';
    const target = `${ftpHost || ''}${site.ftpRemotePath || '/'}`;
    const seen = { sent: [], failed: [] };
    const facts = () => ({
        site: site.slug, mode, host: ftpHost, remotePath: site.ftpRemotePath || '/', commit: commitOf(repoRoot, site.sourceDir),
        sent: listed(seen.sent), failed: listed(seen.failed), deleted: 0, seconds: log.secondsSince(started),
    });
    log.info('Site', `Site ${site.slug} (${mode}) -> ${target}: started`);
    try {
        const r = await sendSite(client, site, opts, seen);
        const p = facts();
        const what = dryRun ? 'nothing sent' : `${r.uploaded} file(s) sent, ${r.failed} failed, 0 deleted`;
        log[r.failed ? 'error' : 'info']('Site', `Site ${site.slug} (${mode}) -> ${target}: ${r.failed ? 'FAILED' : 'ok'}, ${what}, commit ${p.commit || 'unknown'}, ${p.seconds} s`, { properties: p });
        return r;
    } catch (e) {
        const p = facts();
        log.error('Site', `Site ${site.slug} (${mode}) -> ${target}: FAILED after ${p.seconds} s: ${e.message}`, { error: e, properties: p });
        throw e;
    }
}

// `seen` collects the names of the files sent, and of the failed ones with the reason.
async function sendSite(client, site, opts, seen) {
    const sourceDir = path.resolve(repoRoot, site.sourceDir);
    if (!fs.existsSync(sourceDir)) {
        throw new Error(`sourceDir not found for site '${site.slug}': ${sourceDir}`);
    }

    process.stdout.write(`\nSite: ${site.slug}  (${sourceDir} -> ${site.ftpRemotePath})${dryRun ? '  [DRY-RUN]' : ''}\n`);

    // A dry-run runs no hook for any site (BIBLE: --dry-run changes nothing): hooks git pull, build and
    // run sync scripts, so it only lists them. The linked deploy runs its group's hooks itself, earlier.
    if (!opts.skipHooks) {
        if (dryRun) {
            for (const h of site.preDeploy || []) {
                process.stdout.write(`  [hook] (dry-run) would run ${h.kind}${h.file ? ' ' + h.file : ''}${h.required === false ? ' (optional)' : ''}\n`);
            }
        } else {
            await executePreDeploy(site);
        }
    }

    const rawRemote = site.ftpRemotePath || '/';
    const remoteDir = rawRemote === '/' ? '/' : rawRemote.replace(/\/$/, '');

    // Recursive whole-tree upload (site.uploadDir). Used for nested output like
    // the IdiotProof replay archive (/idiotproof/replays/<ticker>/<ts>/...),
    // which the flat `files` glob cannot express. Non-destructive: basic-ftp's
    // uploadFromDir overwrites matching files and adds new ones but never
    // deletes remote files absent locally.
    if (site.uploadDir && site.changedOnly) {
        return uploadChangedTree(client, site, sourceDir, remoteDir, seen);
    }
    if (site.uploadDir) {
        const listLocal = (dir, base) => fs.readdirSync(dir, { withFileTypes: true })
            .flatMap((e) => (e.isDirectory() ? listLocal(path.join(dir, e.name), `${base}${e.name}/`) : [base + e.name]));
        const names = listLocal(sourceDir, '');
        const total = names.length;
        if (dryRun) {
            process.stdout.write(`  [ftp]   (dry-run) would recursively upload ${total} file(s) ${sourceDir} -> ${remoteDir}\n`);
            return { uploaded: 0, failed: 0 };
        }
        try {
            await client.ensureDir(remoteDir);
            await client.uploadFromDir(sourceDir, remoteDir);
            process.stdout.write(`  [ok]   recursively uploaded ${total} file(s) -> ${remoteDir}\n`);
            seen.sent = names;
            return { uploaded: total, failed: 0 };
        } catch (e) {
            seen.failed.push(`recursive upload: ${e.message}`);
            process.stdout.write(`  [FAIL] recursive upload ${e.message}\n`);
            return { uploaded: 0, failed: 1 };
        }
    }

    const files = expandFiles(sourceDir, site.files || ['index.htm']);

    if (dryRun) {
        if (site.stampFile) process.stdout.write(`  [stamp] (dry-run) would stamp ${site.stampFile}\n`);
        for (const f of files) {
            const remoteShown = remoteDir === '/' ? `/${f}` : `${remoteDir}/${f}`;
            process.stdout.write(`  [ftp]   (dry-run) would upload ${f.padEnd(24)} -> ${remoteShown}\n`);
        }
        return { uploaded: 0, failed: 0 };
    }

    if (site.stampFile && opts.skipStamp) {
        process.stdout.write(`  [stamp] (skipped: the linked deploy stamped and committed ${site.stampFile})\n`);
    } else if (site.stampFile) {
        const stampPath = path.join(sourceDir, site.stampFile);
        if (fs.existsSync(stampPath)) {
            const date = stampIndex(stampPath);
            process.stdout.write(`  [stamp] ${site.stampFile} <- ${date}\n`);
        } else {
            process.stdout.write(`  [stamp] (skipped: ${site.stampFile} not found in ${sourceDir})\n`);
        }
    }

    if (files.length === 0) {
        process.stdout.write(`  [warn] no files matched ${JSON.stringify(site.files)} in ${sourceDir}\n`);
        return { uploaded: 0, failed: 0 };
    }

    await client.ensureDir(remoteDir);

    let uploaded = 0, failed = 0;
    for (const f of files) {
        const localPath = path.join(sourceDir, f);
        try {
            await client.uploadFrom(localPath, f);
            const size = fs.statSync(localPath).size;
            const remoteShown = remoteDir === '/' ? `/${f}` : `${remoteDir}/${f}`;
            process.stdout.write(`  [ok]   ${f.padEnd(24)} ${String(size).padStart(7)} bytes -> ${remoteShown}\n`);
            uploaded++;
            seen.sent.push(f);
        } catch (e) {
            seen.failed.push(`${f}: ${e.message}`);
            process.stdout.write(`  [FAIL] ${f.padEnd(24)} ${e.message}\n`);
            failed++;
        }
    }
    return { uploaded, failed };
}

// Changed-only tree upload (site.uploadDir + site.changedOnly). The remote folder keeps a manifest
// (relative path -> sha256) of what was last uploaded; only files whose hash differs are sent, then the
// manifest is rewritten. A missing or unreadable manifest means every file is sent once. Like uploadDir,
// it never deletes remote files. A local copy of the manifest under artifacts/ lets --dry-run show the
// changed set without connecting.
const MANIFEST_NAME = '.deploy-manifest.json';

function hashTree(sourceDir) {
    const out = {};
    const walk = (dir) => {
        for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
            const abs = path.join(dir, e.name);
            if (e.isDirectory()) { walk(abs); continue; }
            const rel = path.relative(sourceDir, abs).split(path.sep).join('/');
            if (rel === MANIFEST_NAME) continue;
            out[rel] = crypto.createHash('sha256').update(fs.readFileSync(abs)).digest('hex');
        }
    };
    walk(sourceDir);
    return out;
}

async function downloadManifest(client, remoteFile) {
    const chunks = [];
    const sink = new Writable({ write(chunk, _enc, cb) { chunks.push(chunk); cb(); } });
    try {
        await client.downloadTo(sink, remoteFile);
        return JSON.parse(Buffer.concat(chunks).toString('utf8')).files || {};
    } catch {
        return {};
    }
}

async function uploadChangedTree(client, site, sourceDir, remoteDir, seen) {
    const local = hashTree(sourceDir);
    const total = Object.keys(local).length;
    const remoteFile = `${remoteDir === '/' ? '' : remoteDir}/${MANIFEST_NAME}`;
    const cachePath = path.join(repoRoot, 'artifacts', 'ftp-manifests', `${site.slug}.json`);
    const changedFrom = (prev) => Object.keys(local).filter((rel) => prev[rel] !== local[rel]);

    if (dryRun) {
        const cached = fs.existsSync(cachePath) ? JSON.parse(fs.readFileSync(cachePath, 'utf8')).files || {} : null;
        if (!cached) {
            process.stdout.write(`  [ftp]   (dry-run) changed-only: no local copy of the remote manifest yet; up to ${total} file(s) ${sourceDir} -> ${remoteDir} (the real run compares against ${remoteFile})\n`);
            return { uploaded: 0, failed: 0 };
        }
        const changed = changedFrom(cached);
        process.stdout.write(`  [ftp]   (dry-run) changed-only: ${changed.length} of ${total} file(s) differ from the last upload -> ${remoteDir}\n`);
        for (const rel of changed.slice(0, 40)) process.stdout.write(`  [ftp]   (dry-run) would upload ${rel}\n`);
        if (changed.length > 40) process.stdout.write(`  [ftp]   (dry-run) ...and ${changed.length - 40} more\n`);
        return { uploaded: 0, failed: 0 };
    }

    const remote = await downloadManifest(client, remoteFile);
    const changed = changedFrom(remote);
    process.stdout.write(`  [ftp]   changed-only: ${changed.length} of ${total} file(s) differ from ${remoteFile}\n`);
    const next = { ...remote };
    let uploaded = 0, failed = 0;
    for (const rel of changed) {
        const remotePath = `${remoteDir === '/' ? '' : remoteDir}/${rel}`;
        try {
            await client.ensureDir(path.posix.dirname(remotePath));
            await client.uploadFrom(path.join(sourceDir, ...rel.split('/')), remotePath);
            next[rel] = local[rel];
            process.stdout.write(`  [ok]   ${rel}\n`);
            uploaded++;
            seen.sent.push(rel);
        } catch (e) {
            seen.failed.push(`${rel}: ${e.message}`);
            process.stdout.write(`  [FAIL] ${rel} ${e.message}\n`);
            failed++;
        }
    }
    if (uploaded > 0 || Object.keys(remote).length === 0) {
        const body = JSON.stringify({ site: site.slug, updatedUtc: new Date().toISOString(), files: next }, null, 2);
        try {
            await client.uploadFrom(Readable.from([Buffer.from(body, 'utf8')]), remoteFile);
            fs.mkdirSync(path.dirname(cachePath), { recursive: true });
            fs.writeFileSync(cachePath, body, 'utf8');
        } catch (e) {
            seen.failed.push(`${MANIFEST_NAME}: ${e.message}`);
            process.stdout.write(`  [FAIL] ${MANIFEST_NAME} ${e.message} (the next run re-sends what this one sent)\n`);
            failed++;
        }
    }
    return { uploaded, failed };
}

// --- app mode (Blazor apps / GitHub-Actions-driven deploys) -----------------

function gitSync(sourceDir, args, opts) {
    const r = child_process.spawnSync('git', ['-C', sourceDir, ...args], { stdio: opts?.capture ? 'pipe' : 'inherit', encoding: 'utf8' });
    if (r.error) throw new Error(`failed to launch git (is it on PATH?): ${r.error.message}`);
    return { status: r.status, stdout: r.stdout || '', stderr: r.stderr || '' };
}

// Same gh-api check as mindattic-agent-standard/clone-repo.ps1's MAT-T49 guard: fail OPEN on any
// gh/network problem (no gh on PATH, not authenticated, offline) so an app whose status we can't
// confirm never gets blocked -- this preflight only refuses a *confirmed* archived repo.
function isRepoArchived(repo) {
    const r = child_process.spawnSync('gh', ['api', `repos/${repo}`, '--jq', '.archived'], { encoding: 'utf8' });
    if (r.error || r.status !== 0) return false;
    return r.stdout.trim() === 'true';
}

// One app, logged: disabled, pushed (from which commit) or failed, and how long it took.
async function deployOneApp(app) {
    const started = Date.now();
    const mode = dryRun ? 'dry run' : 'live';
    const target = `${app.repo}@${app.branch || 'main'}`;
    const facts = () => ({
        app: app.slug, mode, repo: app.repo, branch: app.branch || 'main', workflow: app.workflow,
        commit: commitOf(repoRoot, app.sourceDir, `refs/heads/${app.branch || 'main'}`), seconds: log.secondsSince(started),
    });
    if (!app.disabled) log.info('App', `App ${app.slug} (${mode}) -> ${target}: started`);
    try {
        const r = await fireApp(app);
        if (r.disabled) {
            log.info('App', `App ${app.slug} is disabled, nothing deployed: ${app.disabledNote || 'no note'}`, { properties: { app: app.slug, mode, disabled: true } });
        } else {
            const p = facts();
            log.info('App', `App ${app.slug} (${mode}) -> ${target}: ${r.fired ? 'pushed, GitHub Actions deploys it' : 'ok, nothing pushed'}, commit ${p.commit || 'unknown'}, ${p.seconds} s`, { properties: p });
        }
        return r;
    } catch (e) {
        const p = facts();
        log.error('App', `App ${app.slug} (${mode}) -> ${target}: FAILED after ${p.seconds} s: ${e.message}`, { error: e, properties: p });
        throw e;
    }
}

async function fireApp(app) {
    const sourceDir = path.resolve(repoRoot, app.sourceDir);
    process.stdout.write(`\nApp: ${app.slug}  (${sourceDir} -> ${app.repo}@${app.branch})\n`);

    // Before the sourceDir check: a disabled app whose folder isn't cloned still prints its note.
    if (app.disabled) {
        process.stdout.write(`  [disabled] ${app.disabledNote || 'Deploy profile is disabled.'}\n`);
        return { fired: false, disabled: true };
    }

    if (!fs.existsSync(sourceDir)) {
        throw new Error(`sourceDir not found for app '${app.slug}': ${sourceDir}`);
    }

    // Generic preflight (MAT-T26 sweep / M.DPLY-T18): an enabled app whose target repo has since
    // been archived on GitHub would have its push rejected. Refuse before preDeploy/commit/push
    // run at all -- including on --dry-run, so a dry run never reports an archived app as deployable.
    if (isRepoArchived(app.repo)) {
        throw new Error(`${app.repo} is archived on GitHub (read-only); a push would be rejected. Set "disabled": true with a "disabledNote" in projects.json, or point repo/sourceDir/preDeploy at the active successor repo.`);
    }

    if (dryRun && (app.preDeploy || []).length > 0) {
        process.stdout.write(`  [dry-run] note: preDeploy hooks still RUN (package-pull / dotnet build / sync scripts may mutate state or upload assets); only the git commit + push are skipped.\n`);
    }
    await executePreDeploy(app);

    if (Array.isArray(app.stageOnly) && app.stageOnly.length > 0) {
        for (const p of app.stageOnly) {
            process.stdout.write(`  [git] add ${p}\n`);
            const a = gitSync(sourceDir, ['add', '--', p]);
            if (a.status !== 0) throw new Error(`git add ${p} failed (exit ${a.status})`);
        }
    }

    const st = gitSync(sourceDir, ['status', '--porcelain'], { capture: true });
    if (st.status !== 0) throw new Error(`git status failed (exit ${st.status})`);
    const hasStaged = st.stdout.split('\n').some((line) => line.length > 0 && line[0] !== ' ' && line[0] !== '?');

    if (hasStaged) {
        const msgTemplate = app.commitMessage || `Deploy via MindAttic.Deploy ({utc})`;
        const utc = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
        const msg = msgTemplate.replace(/\{utc\}/g, utc);
        if (dryRun) {
            process.stdout.write(`  [git] (dry-run) commit -m "${msg}"\n`);
        } else {
            process.stdout.write(`  [git] commit -m "${msg}"\n`);
            const c = gitSync(sourceDir, ['commit', '-m', msg]);
            if (c.status !== 0) throw new Error(`git commit failed (exit ${c.status})`);
        }
    } else {
        process.stdout.write(`  [git] no staged changes; will push existing branch HEAD\n`);
    }

    const branch = app.branch || 'main';
    if (dryRun) {
        process.stdout.write(`  [git] (dry-run) push origin ${branch}\n`);
    } else {
        process.stdout.write(`  [git] push origin ${branch}\n`);
        const p = gitSync(sourceDir, ['push', 'origin', branch]);
        if (p.status !== 0) throw new Error(`git push origin ${branch} failed (exit ${p.status})`);
    }

    const actionsUrl = `https://github.com/${app.repo}/actions/workflows/${app.workflow}`;
    process.stdout.write(`  [actions] ${actionsUrl}\n`);
    return { fired: !dryRun, disabled: false, actionsUrl };
}

async function runAppMode(config) {
    const apps = config.apps || [];
    if (apps.length === 0) throw new Error('projects.json has no `apps` array.');
    let targets = apps;
    if (appSlug) {
        targets = apps.filter((a) => a.slug === appSlug);
        if (targets.length === 0) {
            throw new Error(`No app with slug '${appSlug}' (available: ${apps.map((a) => a.slug).join(', ')}).`);
        }
    } else if (allApps && !includeDisabled) {
        // --apps without explicit slug: skip disabled apps so the user does not accidentally fire a
        // real push to master via --apps thinking it would be a no-op for everything.
        const skipped = apps.filter((a) => a.disabled).map((a) => a.slug);
        targets = apps.filter((a) => !a.disabled);
        if (skipped.length > 0) {
            log.info('App', `Skipped ${skipped.length} disabled app(s): ${skipped.join(', ')}`);
            process.stdout.write(`\nSkipping ${skipped.length} disabled app(s): ${skipped.join(', ')}  [pass --include-disabled to surface their notes]\n`);
        }
        if (targets.length === 0) {
            process.stdout.write(`\nNo enabled apps in projects.json/apps[].\n`);
            return;
        }
    }

    process.stdout.write(`\nDeploying ${targets.length} app(s)${dryRun ? '  [DRY-RUN]' : ''}\n`);

    let fired = 0, disabled = 0, errors = 0;
    for (const app of targets) {
        try {
            const r = await deployOneApp(app);
            if (r.fired) fired++;
            else if (r.disabled) disabled++;
        } catch (e) {
            errors++;
            process.stdout.write(`\n  [APP FAIL] ${app.slug}: ${e.message}\n`);
        }
    }
    process.stdout.write(`\nDone. ${fired} fired, ${disabled} disabled, ${errors} errored.\n`);
    if (errors > 0) process.exit(1);
}

// --- main -------------------------------------------------------------------

async function runSiteMode(config, targetsOverride) {
    const sites = config.sites || [];
    if (sites.length === 0) {
        throw new Error('projects.json has no `sites` array.');
    }
    let targets = sites;
    if (targetsOverride) {
        targets = targetsOverride;
    } else if (siteSlug) {
        targets = sites.filter((s) => s.slug === siteSlug);
        if (targets.length === 0) {
            throw new Error(`No site with slug '${siteSlug}' in projects.json (available: ${sites.map((s) => s.slug).join(', ')}).`);
        }
    }

    const ftpCfg = dryRun ? null : loadFtpSettings();
    const client = new ftp.Client(60_000);
    client.ftp.verbose = false;

    process.stdout.write(`\nDeploying ${targets.length} site(s)${dryRun ? '  [DRY-RUN -- no FTP connect, no uploads]' : ` via ftp://${ftpCfg.host}:${ftpCfg.port || 21}/`}\n`);

    let totalUploaded = 0, totalFailed = 0;
    const siteErrors = [];
    try {
        if (!dryRun) {
            await accessFtp(client, ftpCfg);
        }
        for (const site of targets) {
            try {
                const r = await deployOneSite(client, site);
                totalUploaded += r.uploaded;
                totalFailed   += r.failed;
            } catch (e) {
                siteErrors.push({ slug: site.slug, error: e.message });
                process.stdout.write(`\n  [SITE FAIL] ${site.slug}: ${e.message}\n`);
            }
        }
    } finally {
        client.close();
    }

    process.stdout.write(`\nDone. ${totalUploaded} uploaded, ${totalFailed} failed${siteErrors.length ? `, ${siteErrors.length} site(s) errored before upload` : ''}.\n`);
    if (totalFailed > 0 || siteErrors.length > 0) process.exit(1);
}

// Linked group (MindAttic.Components + ryandebraal.com + mindatticcares.com + Hyperspace + mindattic.com): see src/linked.js.
async function runLinkedMode(config, plan) {
    const linked = require('./linked');
    const started = Date.now();
    const mode = dryRun ? 'dry run' : 'live';
    const name = `Linked deploy ${plan.groupName} (${mode})`;
    log.info('Linked', `${name}: started, sites ${plan.sites.map((s) => s.slug).join(', ')}`);
    const result = await linked.runLinked(
        { config, plan, dryRun, withTests, repoRoot },
        {
            log: (s) => process.stdout.write(s),
            expandFiles,
            deployOneSite,
            executeHooks: (site, opts) => executePreDeploy(site, opts),
            stamp: stampIndex,
            createClient: () => { const c = new ftp.Client(60_000); c.ftp.verbose = false; return c; },
            accessFtp,
            loadFtpSettings,
        }
    );
    const seconds = log.secondsSince(started);
    const bad = result.sites.filter((s) => s.error || s.failed).map((s) => s.slug);
    const outcome = result.aborted ? `ABORTED, nothing uploaded: ${result.reason}`
        : bad.length ? `${bad.length} site(s) FAILED: ${bad.join(', ')}`
        : dryRun && result.wouldAbort.length ? `${result.wouldAbort.length} gate(s) would abort a real run`
        : 'ok';
    log[result.ok ? 'info' : 'error']('Linked', `${name}: ${outcome}; tag ${result.tag || 'none'}, ${seconds} s`, {
        properties: {
            group: plan.groupName, mode, tag: result.tag, reused: result.reused, commit: result.commit, commits: result.commits,
            sites: result.sites, wouldAbort: result.wouldAbort, seconds,
        },
    });
    if (!result.ok) process.exit(1);
}

async function main() {
    const config = JSON.parse(await fsp.readFile(projectsPath, 'utf8'));
    loadedConfig = config;
    if (appSlug || allApps) {
        await runAppMode(config);
    } else {
        // Mode flags were validated at startup, so this is --site / --sites / --uiux.
        const plan = require('./linked').planTargets(config, { siteSlug, allSites, uiux: uiuxMode, noLink });
        for (const w of plan.warnings) {
            log.warn('Site', w);
            process.stdout.write(`\n  [WARN] ${w}\n`);
        }
        if (plan.kind !== 'linked' && withTests) {
            throw new Error('--with-tests only applies to a linked deploy; this run is a plain site deploy (non-member site or --no-link).');
        }
        if (plan.kind === 'linked') await runLinkedMode(config, plan);
        else await runSiteMode(config, plan.sites);
    }
}

main().catch((e) => {
    log.error('Engine', `Run failed: ${e.message}`, { error: e });
    process.stderr.write(`deploy.js: ${e.message}\n`);
    process.exit(1);
});
