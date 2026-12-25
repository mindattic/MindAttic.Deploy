'use strict';
// src/log.js: the engine's rows in MindAttic.Log. Every test writes to a temp database; the CLI runs only use
// command lines that deploy nothing (--help, a refused flag).
const test   = require('node:test');
const assert = require('node:assert/strict');
const fs     = require('fs');
const os     = require('os');
const path   = require('path');
const { spawnSync } = require('child_process');
const { DatabaseSync } = require('node:sqlite');
const { DeployLog, addSecret, redact, describeArgs, logDbPath, DB_ENV_VAR, RUN_ENV_VAR } = require('../src/log');

const SCRIPT = path.join(__dirname, '..', 'src', 'deploy.js');

const tempDb = () => path.join(fs.mkdtempSync(path.join(process.env.TEST_SCRATCH || os.tmpdir(), 'deploy-log-')), 'MindAttic.Log.db');

function rows(file) {
    const db = new DatabaseSync(file);
    try { return db.prepare('SELECT * FROM MindAttic_Log ORDER BY Id').all(); }
    finally { db.close(); }
}

function run(file, ...args) {
    return spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', env: { ...process.env, [DB_ENV_VAR]: file, [RUN_ENV_VAR]: 'run-1' } });
}

test('a row is in the database as soon as it is logged, tagged with the app, the component and the run', () => {
    const file = tempDb();
    const log = new DeployLog({ file, runId: 'r1' });
    log.info('Site', 'Site x: ok', { properties: { sent: ['index.htm'] } });
    const [row] = rows(file); // before close: Ctrl+C runs no handler
    log.close();
    assert.equal(row.Application, 'MindAttic.Deploy');
    assert.equal(row.Category, 'Site');
    assert.equal(row.Level, 2);
    assert.equal(row.CorrelationId, 'r1');
    assert.deepEqual(JSON.parse(row.PropertiesJson), { Component: 'MindAttic.Deploy', sent: ['index.htm'] });
});

test('a locked database keeps the rows and the deploy goes on; they are written once it is free', () => {
    const file = tempDb();
    const warnings = [];
    const log = new DeployLog({ file, warn: (l) => warnings.push(l) });
    log.info('Site', 'one');
    const other = new DatabaseSync(file);
    other.exec('BEGIN IMMEDIATE');
    log.info('Site', 'two');
    log.info('Site', 'three');
    other.exec('COMMIT');
    other.close();
    log.close();
    assert.deepEqual(rows(file).map((r) => r.Message), ['one', 'two', 'three']);
    assert.deepEqual(warnings, []);
});

test('a database still locked at exit gives one warning', () => {
    const file = tempDb();
    const warnings = [];
    const log = new DeployLog({ file, warn: (l) => warnings.push(l) });
    log.info('Site', 'one');
    const other = new DatabaseSync(file);
    other.exec('BEGIN IMMEDIATE');
    log.info('Site', 'two');
    log.close();
    other.exec('COMMIT');
    other.close();
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /logging is off for this run, 1 row\(s\)/);
});

test('a database that cannot be opened gives one warning and nothing throws', () => {
    const blocker = path.join(path.dirname(tempDb()), 'a-file');
    fs.writeFileSync(blocker, 'not a folder');
    const warnings = [];
    const log = new DeployLog({ file: path.join(blocker, 'MindAttic.Log.db'), warn: (l) => warnings.push(l) });
    log.info('Engine', 'one');
    log.error('Engine', 'two', { error: new Error('x') });
    log.close();
    assert.equal(warnings.length, 1);
});

test('redact: the FTP password, credential shapes, URL user info and quoted JSON never get through', () => {
    addSecret('hunter2-ftp');
    assert.equal(redact('530 login hunter2-ftp refused'), '530 login [redacted] refused');
    assert.equal(redact('Invalid command: Contains control characters. (PASS abc\u0001def)'), 'Invalid command: Contains control characters. (PASS [redacted])');
    assert.equal(redact("fatal: unable to access 'https://me:s3cret@github.com/x/y.git/'"), "fatal: unable to access 'https://[redacted]@github.com/x/y.git/'");
    assert.ok(!redact('token ghp_abcdefghijklmnop rejected').includes('ghp_abc'));
    assert.ok(!redact('Server=x;Password=topsecret;').includes('topsecret'));
    let message;
    try { JSON.parse('topsecret'); } catch (e) { message = e.message; }
    assert.ok(!redact(`MINDATTIC_FTP_JSON env var is not valid JSON: ${message}`).includes('topsecret'));
    const url = 'https://cdn.jsdelivr.net/gh/mindattic/MindAttic.Components@V5/web/a.css';
    assert.equal(redact(url), url);
});

test('describeArgs: flags by name, values only for --site and --app', () => {
    const values = new Set(['site', 'app']);
    assert.equal(describeArgs(['--site', 'mindattic.com', '--dry-run'], values), '--site mindattic.com --dry-run');
    assert.equal(describeArgs(['--password', 'topsecret'], values), '--password [argument]');
    assert.equal(describeArgs(['topsecret'], values), '[argument]');
});

test('logDbPath: the override, then the vault root, then %APPDATA%', () => {
    const tail = path.join('Logging', 'MindAttic.Deploy', 'MindAttic.Log.db');
    assert.equal(logDbPath({ [DB_ENV_VAR]: 'x.db', APPDATA: 'A' }), 'x.db');
    assert.equal(logDbPath({ MINDATTIC_VAULT_ROAMING_ROOT: 'V', APPDATA: 'A' }), path.join('V', tail));
    assert.equal(logDbPath({ APPDATA: 'A' }), path.join('A', 'MindAttic', tail));
    assert.throws(() => logDbPath({}));
});

test('cli: --help logs the start and the end and prints nothing extra', () => {
    const file = tempDb();
    const r = run(file, '--help');
    assert.equal(r.status, 0);
    assert.equal(r.stderr, '');
    const got = rows(file);
    assert.match(got[0].Message, /^deploy\.js \S+ started: --help$/);
    assert.match(got[1].Message, /^Run ended with exit code 0 /);
    assert.ok(got.every((x) => x.CorrelationId === 'run-1'));
});

test('cli: a refused command line is logged without its stray value', () => {
    const file = tempDb();
    const r = run(file, '--sites', 'topsecret');
    assert.equal(r.status, 2);
    const got = rows(file);
    assert.ok(got.some((x) => /Refused, nothing deployed: unexpected argument/.test(x.Message)));
    assert.ok(!JSON.stringify(got).includes('topsecret'));
});

test('cli: a log that cannot be opened adds one line to stderr and keeps the exit code', () => {
    const blocker = path.join(path.dirname(tempDb()), 'a-file');
    fs.writeFileSync(blocker, 'not a folder');
    const r = run(path.join(blocker, 'MindAttic.Log.db'), '--help');
    assert.equal(r.status, 0);
    assert.equal(r.stderr.match(/logging is off/g).length, 1);
});
