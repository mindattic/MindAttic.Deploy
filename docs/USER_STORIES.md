---
codex: 1
project: MindAttic.Deploy
code: M.DPLY
layer: stories
status: living
updated: 2026-10-03
---
<!-- GENERATED from MindAttic.Tickets/data/Tickets.db by `tickets db render`. Do not edit: this file is rewritten from the database; change stories and tickets with the tickets CLI. -->

# MindAttic.Deploy — User Stories
> ✅ done (shipped & tested) · 🟡 partial · ⬜ planned. Every ✅ cites the test.
>
> This repo has one automated test file, `test/linked.test.js` (node:test, `npm test`), covering
> the linked deploy and the CLI flag guards. Capabilities proven only by a clean build or a manual
> run are marked 🟡 (not ✅), per [HOUSE-LAW-8](../../MindAttic.HouseRules.md#HOUSE-LAW-8).
> They graduate to ✅ once a verifying test lands ([rfc/0001-test-harness.md](rfc/0001-test-harness.md)).

## Epic A — Registry-driven, one-pipeline deploy
- **M.DPLY-US-A1 🟡** As the operator, I can deploy any target by editing only `projects.json`, so there is no per-project deploy machinery or drift. *Given a slug in `sites[]` or `apps[]`, When I run the matching command, Then only that target deploys (a linked-group member deploys its whole group).* *(implemented in `src/deploy.js`; the registry shape is checked by the `registry:` test in `test/linked.test.js`; plain modes have no automated test.)*
- **M.DPLY-US-A2 🟡** As the operator, I can drive the exact same pipeline from either `npm run deploy` or the C# CLI, so both front doors behave identically. *Given the CLI `site`/`uiux`/`app` commands, When invoked, Then they shell into `node --use-system-ca src/deploy.js`.* *(implemented in `Services/DeployRunner.cs`; CLI compiles — `dotnet build -c Release` clean; no behavioral test.)*
- **M.DPLY-US-A3 🟡** As the operator, I get a loud failure (exit 2) on an unknown flag or a run with no mode flag instead of an accidental deploy. *Given `--hlep`, an unknown flag such as `--only`, or a bare `npm run deploy`, When I run deploy, Then it errors and prints usage.* *(implemented: `KNOWN_FLAGS` guard + no-mode guard in `src/deploy.js`; exercised by the `cli:` tests in `test/linked.test.js`; kept 🟡 until the C# CLI path is covered.)*

## Epic C — Root sites (verbatim upload) and the linked group
- **M.DPLY-US-C1 🟡** As the operator, I can upload a root site's files verbatim (not templated) to its FTP path with a Last-Updated stamp. *Given a `sites[]` entry, When I run `--site <slug>`, Then preDeploy hooks run, `stampFile` is stamped, and the `files[]` glob is FTPS-uploaded.* *(implemented: `runSiteMode`/`deployOneSite`/`stampIndex`; requires live FTP — no automated test of the plain mode.)*
- **M.DPLY-US-C2 🟡** As the operator, `mindattic.com` re-splices its MindAttic.Components blocks before upload. *Given mindattic.com's `preDeploy[]`, When I deploy it, Then `package-pull` (skipped inside the linked flow) and `MindAttic.Components/web/build/build-sites.ps1 -Site mindattic.com` (pinning the Components tag from `web/sites.json`) run before the pin commit.* *(implemented via `executePreDeploy`; the hook wiring is checked by the `registry:` test in `test/linked.test.js`; the hook run itself has no automated test.)*
- **M.DPLY-US-C3 🟡** As the operator, deploying any of MindAttic.Web.Shared, ryandebraal.com, mindatticcares.com, Hyperspace or mindattic.com deploys them all from the one MindAttic.Web repo: the next tag is pinned in the pages, hooks and stamps run, a `Pin MindAttic.Web.Shared V<n>` commit is tagged and pushed (or an already-tagged `HEAD` is reused), every asset is verified byte-exact on jsDelivr, then the sites upload — nothing uploads if a gate fails, and the repo is clean and pushed afterwards. *(implemented in `src/linked.js`; covered by `test/linked.test.js` against fixtures; real runs succeed but there is no automated test against the real CDN/host.)*

## Epic D — Blazor / GitHub-Actions apps
- **M.DPLY-US-D1 🟡** As the operator, deploying an app runs its build/sync hooks, commits its `stageOnly` paths, and pushes its branch to fire the project's workflow. *Given an enabled `apps[]` entry, When I run `--app <slug>`, Then hooks run, staged changes commit, and the configured branch is pushed.* *(implemented: `deployOneApp`; would push real branches — no automated test.)*
- **M.DPLY-US-D2 🟡** As the operator, a disabled app prints its note and exits 0 instead of half-deploying. *Given `disabled:true`, When I target it, Then the `disabledNote` prints and nothing fires.* *(implemented: `deployOneApp` early return; no automated test.)*
- **M.DPLY-US-D3 🟡** As the operator, `--dry-run` previews an app/site deploy without committing, pushing, or uploading. *Given `--dry-run` with a mode flag, When I deploy, Then commit/push/FTP are skipped (plain site/app hooks still run, by design; the linked flow runs none).* *(implemented in both modes; the linked dry-run is covered by `test/linked.test.js`, plain modes have no automated test.)*

## Epic E — Credentials
- **M.DPLY-US-E1 🟡** As the operator, FTP credentials resolve MindAttic.Vault (C# CLI) → `MINDATTIC_FTP_JSON` env → `secrets/ftp.json`, never embedded in source/output. *Given no Vault entry and no env var, When I deploy, Then `secrets/ftp.json` is read (or a clear error if absent).* *(implemented: `DeployRunner.RunNode` + `loadFtpSettings`; no automated test.)*
- **M.DPLY-US-E2 ⬜** As the operator, I want `npm run deploy` to resolve MindAttic.Vault as the C# CLI does, so `secrets/ftp.json` can be dropped. *(not implemented in `loadFtpSettings`.)*

## Priority backlog
Dependency-ordered toward the headline goal (every status above provable):
1. **M.DPLY-US-F1 ⬜** Extend the test harness (see [rfc/0001-test-harness.md](rfc/0001-test-harness.md)) to the plain site/app modes and the C# CLI — unblocks promoting Epic A/C/D stories to ✅.
2. **M.DPLY-US-F2 ⬜** Add unit coverage for `expandFiles` glob escaping and `stampIndex` idempotency (pure functions, no network).
3. **M.DPLY-US-E2 ⬜** MindAttic.Vault credential resolution in the Node front door; drop `secrets/ftp.json`.
4. **M.DPLY-US-F3 ⬜** Smoke-deploy step in CI against a throwaway remote (or a mock FTP server) to prove the upload path.

## Tickets
> Permanent log of every change and fix — this repo's ticket system. Rows are append-only: never
> delete or reword one; only move its Status (open → closed / wont-do) and fill in Ref. Status is
> a word, not a glyph, so tickets don't count toward the story index. Keep this section last.

| ID | Date | Type | Status | Summary | Ref |
|---|---|---|---|---|---|
| M.DPLY-T1 | 2026-10-12 | docs | closed | Start the permanent ticket log in USER_STORIES.md | — |
| M.DPLY-T2 | 2026-10-13 | fix | closed | Last Updated stamp keeps the page's own line endings (was always CRLF), so a later page rebuild leaves the stamp line alone | test/stamp.test.js |
| M.DPLY-T3 | 2026-10-14 | chore | closed | NUnit tests for ProjectRoster + DeployConfig (no C# test project exists yet; add MindAttic.Deploy.Cli.Tests with NUnit): Load honours MINDATTIC_DEPLOY_ROOT when the dir exists and ignores it when blank or missing, walks up from the exe dir to the first folder holding both projects.json and src/deploy.js, throws InvalidOperationException when none is found and FileNotFoundException when projects.json is missing; deserialization tolerates comments and trailing commas, applies defaults (branch main, remote origin, empty lists) and round-trips linkedGroups/sites/apps/preDeploy hooks; plus a smoke test that the real projects.json parses with unique slugs - a bad registry breaks every deploy | b72af7b |
| M.DPLY-T4 | 2026-10-14 | chore | wont-do | NUnit tests for DeployRunner argument building: RunSite/RunApp/RunUiux build the right node args (src/deploy.js with --site slug vs --sites, --app slug vs --apps, --uiux, --dry-run, --no-link, --with-tests, --include-disabled) with --use-system-ca always first, and throw ArgumentException when neither slug nor all is given; MINDATTIC_FTP_JSON is set only when the Vault FtpCredentialStore has JSON, inherited env left alone otherwise; node missing (Win32 error 2) returns 127; slugs/paths containing [ do not throw in Markup output - needs a seam (extract arg list builder or injectable process starter) since RunNode spawns node directly | portfolio reset: audit-generated test coverage, out of scope (docs/RELEASE.md) |
| M.DPLY-T5 | 2026-10-14 | chore | wont-do | NUnit tests for MainMenuCommand and AllCommand batching rules: picking every site collapses to one --sites run and every app to one --apps --include-disabled run, partial picks run per slug, multiple picks from the same linked group run the group only once (later members skipped), Batches count (note it currently ignores linked-group collapsing, so the announced batch count can overstate), LabelFor formatting for sites/apps/disabled, non-zero exit codes counted into a return of 1; AllCommand skips empty sections and returns 1 on any failed batch - extract the plan-building into a testable method behind an injectable runner | portfolio reset: audit-generated test coverage, out of scope (docs/RELEASE.md) |
| M.DPLY-T6 | 2026-10-14 | chore | wont-do | NUnit tests for SiteCommand/AppCommand Settings.Validate: error when neither --slug nor --all (blank/whitespace slug counts as missing), success with slug only, all only, or both; and that Execute forwards NoLink/WithTests/IncludeDisabled/DryRun flags unchanged to DeployRunner - guards the CLI contract scripts and slash commands depend on | portfolio reset: audit-generated test coverage, out of scope (docs/RELEASE.md) |
| M.DPLY-T7 | 2026-10-15 | chore | closed | Remove duplicate command copies (/quickload, /quicksave) now centralized at the user level (~/.claude/commands) | M.FLOW-T14 |
| M.DPLY-T8 | 2026-10-16 | chore | closed | install.ps1 adds this repo's 9 .prose/commands stubs for the shared global commands, so any LLM client finds them | mindattic-agent-standard/install.ps1 run 2026-10-16 |
| M.DPLY-T9 | 2026-10-16 | chore | closed | Bug hunt: run an exhaustive /bughunt over the whole repo and fix every real bug found (each fix under its own fix ticket), then hunt again; close this only when a full pass finds nothing | f9dde28f913ae1de0a7c26ff72597a84684e5b99 |
| M.DPLY-T10 | 2026-10-16 | chore | wont-do | Run the full unit test suite and fix every failure (each under its own fix ticket) until it passes; put the passing run in --ref. No test project: close this wont-do saying so | portfolio reset: tests run only on owner request; generic loop |
| M.DPLY-T11 | 2026-10-16 | chore | wont-do | Clean up code and docs: remove dead code, stale comments and outdated or duplicated docs, and simplify where behaviour doesn't change (/simplify); tests stay green | portfolio reset: generic cleanup sweep |
| M.DPLY-T12 | 2026-10-16 | docs | open | docs/overview.md and docs/BIBLE.md describe the post-Azure tool: root sites and the linked group are the live pipeline, apps[] Azure App Service targets are disabled since MAT-T297, and the C# CLI installs to R:\MindAttic\Apps\MindAttic.Deploy; drop stale README.htm/build-readme mentions | user request 2026-10-16: approved repo sweep |
| M.DPLY-T13 | 2026-10-16 | feature | open | Log to MindAttic.Log (3.0.0): every app/CLI entry point writes to the standalone MindAttic.Log.db Vault assigns this app (VaultPaths.LoggingDbPath, MindAttic.Vault 6.0.0) through Serilog's WriteToMindAtticLog, tagged with its Component; log startup, user actions that change data, failures and unhandled exceptions (UI thread, AppDomain, unobserved tasks); tests point the log at a temp file. Pattern: MindAttic.Workflow WorkflowLog (M.FLOW-T92), MindAttic.Orchestrator OrchestratorLog | M.FLOW-T92 |
| M.DPLY-T14 | 2026-10-16 | docs | closed | Update USER_STORIES.md | — |
| M.DPLY-T15 | 2026-10-19 | chore | wont-do | Convert tracked source files to LF line endings via .gitattributes, per HOUSE-LAW-13 (low priority) | — |
| M.DPLY-T16 | 2026-10-20 | docs | closed | Publish MindAttic.Deploy docs to GitHub Pages via the shared Agency DocFX pipeline: run adopt-docs-site.ps1 (README.md as home page, docs/*.md as articles, API reference only where the code builds in CI), enable Pages with build_type=workflow, set the repo homepage URL, retire tools/build-readme.ps1 and README.htm, confirm the docs Actions run is green and https://mindattic.github.io/MindAttic.Deploy/ returns 200. Depends on MAT-T8. | already done: cc939bc (same docs-site adoption as M.DPLY-T22) |
| M.DPLY-T17 | 2026-10-22 | docs | closed | Update USER_STORIES.md | — |
| M.DPLY-T18 | 2026-10-24 | fix | closed | projects.json app 'cursory' is enabled but mindattic/Cursory is archived on GitHub (read-only; superseded by Unity.Cursory), so a real 'npm run deploy -- --apps' push would be rejected; the dry run still reports it as deployable. Disable it with a disabledNote (or remove it), and have the app preflight refuse an archived target repo (found by MAT-T26 sweep) | 9dc29ed |
| M.DPLY-T19 | 2026-10-24 | fix | closed | projects.json app 'personagallery' is enabled but its sourceDir ../MindAttic.Legion.PersonaGallery doesn't exist and mindattic/MindAttic.Legion.PersonaGallery isn't a GitHub repo, so every 'npm run deploy -- --apps' (dry run included) ends '[APP FAIL] personagallery: sourceDir not found' and exits non-zero. Point it at the repo's current name/location or disable it with a note; README's 'Cursory, PersonaGallery and MindAttic.Ideas enabled' line needs the same update (found by MAT-T26 sweep) | ea4a29c |
| M.DPLY-T20 | 2026-10-24 | docs | closed | Update USER_STORIES.md | — |
| M.DPLY-T21 | 2026-11-01 | chore | closed | Update deploy project registry: MindAttic.Ideas renamed to IdeaCms | — |
| M.DPLY-T22 | 2026-11-02 | docs | closed | Adopt MindAttic.Agency docs-site pipeline, publish README to GitHub Pages (HOUSE-LAW-14) | already done: cc939bc |
| M.DPLY-T23 | 2026-11-02 | fix | closed | Bughunt sweep, two passes: find and fix real bugs across tracked source (user request 2026-11-02) | — |
| M.DPLY-T24 | 2026-11-02 | fix | closed | Fix the open items the 2026-11-02 bughunt left for decision (failed step 3/4 resets a clean package repo, dry-run runs no hooks) | — |
| M.DPLY-T25 | 2026-11-10 | chore | closed | Crash recovery: commit the command-catalog sync (.agent/commands/*.md) and regenerated docs/USER_STORIES.md left uncommitted by the session crash | — |
| M.DPLY-T26 | 2026-11-17 | chore | closed | Enable TaxRateCollector and Tutor in projects.json now that both deploy to Azure App Service | — |
| M.DPLY-T27 | 2026-11-17 | chore | closed | Re-enable the prose app entry in projects.json: Prose.Hub hosted mode deploys to mindattic-prose through Prose's azure-deploy.yml (PRS-T1005) | — |
| M.DPLY-T28 | 2026-11-18 | docs | closed | Update USER_STORIES.md | — |
| M.DPLY-T29 | 2026-11-19 | chore | closed | Enable the thinktank app entry: ThinkTank now has .github/workflows/azure-deploy.yml deploying to App Service mindattic-thinktank with GitHub OIDC (TT-T48) | TT-T48 |
| M.DPLY-T30 | 2026-11-21 | feature | closed | Add a gadfly app entry that runs Gadfly's tools/deploy-azure.ps1 as a preDeploy hook, and a per-hook dryRunArg so --dry-run does not run a real deploy (GAD-T222) | 6229c07 |
| M.DPLY-T31 | 2026-11-22 | chore | wont-do | Extract DeployRunner's node arg list builder (or injectable process starter) so RunSite/RunApp/RunUiux are testable without spawning node. | portfolio reset: audit-generated test coverage, out of scope (docs/RELEASE.md) |
| M.DPLY-T32 | 2026-11-22 | chore | wont-do | NUnit tests for DeployRunner arg building (flags, --use-system-ca first, ArgumentException), MINDATTIC_FTP_JSON env handling, node-missing returns 127, [ in Markup output. | portfolio reset: audit-generated test coverage, out of scope (docs/RELEASE.md) |
| M.DPLY-T33 | 2026-11-22 | chore | wont-do | Extract MainMenuCommand/AllCommand plan-building into a testable method behind an injectable runner. | portfolio reset: audit-generated test coverage, out of scope (docs/RELEASE.md) |
| M.DPLY-T34 | 2026-11-22 | chore | wont-do | NUnit tests for MainMenuCommand/AllCommand batching rules, group dedupe, Batches count, LabelFor, exit-code handling and empty-section skipping. | portfolio reset: audit-generated test coverage, out of scope (docs/RELEASE.md) |
| M.DPLY-T35 | 2026-11-22 | docs | closed | 2026-11-22 morning | — |
| M.DPLY-T36 | 2026-11-24 | fix | wont-do | Hunt the whole repo for real bugs with no time limit and fix every confirmed one | portfolio reset: generic bughunt sweep |
| M.DPLY-T37 | 2026-11-25 | feature | closed | Register knowyourmech site (built dist/site, FTP to /mindattic.com/knowyourmech) in projects.json | b12d6bf |
| M.DPLY-T38 | 2026-11-26 | fix | closed | Escape repo path, exe path and project labels in Spectre markup (AllCommand, ListCommand, MainMenuCommand, VersionCommand) so a '[' in a path or slug no longer throws | f9dde28f913ae1de0a7c26ff72597a84684e5b99 |
| M.DPLY-T39 | 2026-11-26 | feature | closed | MindAttic.Deploy: adopt (or confirm) the shared run menu over deploy-lib.ps1, run Redeploy, and confirm its exe lands and starts at R:\MindAttic\Apps\MindAttic.Deploy\Debug and \Release; repoint anything in the repo still naming an old deploy path. Outcome: both builds exist under R: and launch | already done: c6da244; R:\MindAttic\Apps\MindAttic.Deploy\{Debug,Release}\MindAttic.Deploy.exe present |
| M.DPLY-T40 | 2026-11-27 | fix | closed | projects.json's preDeploy hook for gadfly still points at tools\deploy-azure.ps1, deleted by GAD-T804's Azure-decommission cleanup; drop or disable that hook entry | 49a88f9 |
| M.DPLY-T41 | 2026-11-27 | chore | closed | Portfolio reset (MAT-T324): release charter (docs/RELEASE.md, one milestone), bible, and triage of every open ticket into epic>feature>task for: MindAttic.Deploy, MindAttic.Scheduler, MindAttic.Launcher, MindAttic.Psst | MindAttic.Deploy 33aa88f, MindAttic.Scheduler e08b4b7, MindAttic.Launcher bf16082, MindAttic.Psst ee03d89 |
| M.DPLY-T42 | 2026-11-27 | feature | open | Every enabled deploy target is real and deploys cleanly: dead targets are off, the sites pipeline is proven, each run is traceable in the family log, and the docs describe the tool as it is | — |
| M.DPLY-T43 | 2026-11-27 | feature | open | Only live, reachable targets are enabled in the registry | — |
| M.DPLY-T44 | 2026-11-27 | feature | open | The root-site and linked-group pipeline and the apps listing finish clean dry runs. | — |
| M.DPLY-T45 | 2026-11-27 | feature | wont-do | The CLI logs to the family log and README/BIBLE describe the tool as it is after the Azure decommission. | MAT-T462: bucket epic dissolved; M.DPLY-T46 moved to M.DPLY-T42, docs to M.DPLY-T77 |
| M.DPLY-T46 | 2026-11-27 | feature | open | Every deploy run is traceable in the family log (MindAttic.Log owns logging) | — |
| M.DPLY-T47 | 2026-11-27 | feature | wont-do | docs/overview.md and docs/BIBLE.md state current truth. | MAT-T462: docs bucket; M.DPLY-T12 moved to M.DPLY-T77 |
| M.DPLY-T48 | 2026-11-27 | chore | open | projects.json: set disabled:true with a disabledNote citing the Azure decommission (MAT-T297) on prose, taxratecollector, thinktank, tutor and ideacms (all deploy via azure-deploy.yml to Azure App Service), so npm run deploy -- --apps lists no Azure target as deployable. | — |
| M.DPLY-T49 | 2026-11-27 | chore | open | Run npm run deploy -- --sites --dry-run and npm run deploy -- --apps --dry-run; fix any [FAIL] line (under its own fix ticket if not trivial) and note the clean output on this ticket. | — |
| M.DPLY-T50 | 2026-11-29 | feature | closed | Replace the README-rendered GitHub Page with a marketing brochure (.github/brochure.json, shared Agency generator, MAT-T356) | 4a7cc38 |
| M.DPLY-T51 | 2026-11-29 | chore | closed | README.md becomes the standard short pointer to the repo's MindAttic docs wiki page; its full content moves to docs/overview.md, the wiki front page (MAT-T355) | — |
| M.DPLY-T52 | 2026-11-30 | feature | closed | One registry (projects.json) and one engine (src/deploy.js) behind two front doors, with credentials from the Vault | built |
| M.DPLY-T53 | 2026-11-30 | feature | closed | projects.json is the only edit point; npm run deploy and the C# CLI drive the same engine | built: c6da244, f9dde28 |
| M.DPLY-T54 | 2026-11-30 | feature | closed | Adding, retagging or disabling a site or app is an edit to projects.json and nothing else | built: projects.json sites[]/apps[]/linkedGroups, BIBLE M.DPLY-LAW-2 |
| M.DPLY-T55 | 2026-11-30 | feature | closed | MindAttic.Deploy.exe (site, uiux, app, all, list, version, interactive menu) runs node src/deploy.js and never reimplements it | built: MindAttic.Deploy.Cli/Services/DeployRunner.cs, MainMenuCommand |
| M.DPLY-T56 | 2026-11-30 | feature | closed | A run with no mode flag, an unknown flag or a misplaced linked modifier prints usage and exits 2 | built: src/deploy.js mode guard; cli tests in test/linked.test.js |
| M.DPLY-T57 | 2026-11-30 | feature | closed | The CLI reads the FTP credential from MindAttic.Vault and passes it to node; secrets/ftp.json is the fallback | built: DeployRunner.RunNode FtpCredentialStore, BIBLE M.DPLY-LAW-3 |
| M.DPLY-T58 | 2026-11-30 | feature | closed | FTPS deploys of the root sites and the MindAttic.Components linked group, gated and stamped | built |
| M.DPLY-T59 | 2026-11-30 | feature | closed | Verbatim FTPS upload of a root site with its Last Updated stamp | built |
| M.DPLY-T60 | 2026-11-30 | feature | closed | preDeploy hooks run, the stamp is written, and the site files upload over FTPS as they are | built: src/deploy.js runSiteMode/deployOneSite |
| M.DPLY-T61 | 2026-11-30 | feature | closed | Deploying any member deploys the whole MindAttic.Components linked group | built |
| M.DPLY-T62 | 2026-11-30 | feature | closed | A linked deploy pins the next V<n> tag, commits, tags, pushes, checks every asset byte-exact on jsDelivr, and only then uploads; any failed gate aborts before FTP | built: src/linked.js; 38 tests in test/linked.test.js |
| M.DPLY-T63 | 2026-11-30 | feature | closed | A dry run prints the whole plan and every gate that would abort, and touches nothing | built: src/linked.js dry run; test/linked.test.js |
| M.DPLY-T64 | 2026-11-30 | feature | closed | apps[] entries commit and push a branch so the app's own workflow deploys it; disabled apps print their note | built |
| M.DPLY-T65 | 2026-11-30 | feature | closed | App mode runs preDeploy, stages, commits and pushes the branch | built |
| M.DPLY-T66 | 2026-11-30 | feature | closed | npm run deploy -- --app <slug> runs its hooks, commits the staged paths and pushes the branch that fires its workflow | built: src/deploy.js runAppMode/deployOneApp |
| M.DPLY-T67 | 2026-11-30 | feature | closed | A disabled app prints its disabledNote and exits 0 | built: src/deploy.js, BIBLE M.DPLY-LAW-5; 49a88f9 |
| M.DPLY-T68 | 2026-11-30 | feature | open | Apps deploy to the MindAttic server again, from a tool that reads every secret from the Vault and whose engine is proven by tests | — |
| M.DPLY-T69 | 2026-11-30 | feature | open | apps[] targets that have a server deploy workflow are enabled again | — |
| M.DPLY-T70 | 2026-11-30 | feature | open | Each app whose repo has the MindAttic server deploy workflow (MAT-T236) gets an enabled apps[] entry; the rest stay disabled with a note | — |
| M.DPLY-T71 | 2026-11-30 | feature | open | npm run deploy resolves the FTP credential from the Vault too | — |
| M.DPLY-T72 | 2026-11-30 | feature | open | src/deploy.js resolves the FTP credential from %APPDATA%\MindAttic\Ftp\ftp.json before the env var, so secrets/ftp.json can be removed | — |
| M.DPLY-T73 | 2026-11-30 | feature | open | The deploy engine's site and app modes are proven by automated tests | — |
| M.DPLY-T74 | 2026-11-30 | feature | open | expandFiles, stampIndex idempotency, substitute and the app-mode staging are exported and covered by node:test with no network | — |
| M.DPLY-T75 | 2026-11-30 | feature | open | Docs current and the owner deploys an app end to end | — |
| M.DPLY-T76 | 2026-11-30 | feature | open | docs/ and the BIBLE describe 2.0; the owner deploys one app and one root site from the CLI | — |
| M.DPLY-T77 | 2026-11-30 | feature | open | MS-48 closes: the docs describe the tool as it is, and the owner deploys the live sites from it | — |
| M.DPLY-T78 | 2026-11-30 | feature | open | As the owner, I want MediaWiki sites deployed through the sites pipeline, so that no wiki keeps its own deploy script | — |
| M.DPLY-T79 | 2026-12-03 | chore | closed | Commit the regenerated docs/USER_STORIES.md before the workspace reset (MAT-T541) | 2ca3222 |
| M.DPLY-T80 | 2026-12-03 | chore | open | Where a non-epic ticket filed without a parent is seated and flagged, so none enters the plan unseated; move its children to where they really belong | — |
| M.DPLY-T81 | 2026-12-03 | chore | closed | Where a non-epic ticket filed without a parent is seated and flagged, so none enters the plan unseated; move its children to where they really belong | children done |
| M.DPLY-T82 | 2026-12-03 | fix | closed | Use the Release folder: one flat Release deploy, no C:\Apps or Debug/Release paths (MAT-T550) | 5c75b05 |
| M.DPLY-T83 | 2026-12-03 | chore | closed | Where a non-epic ticket filed without a parent is seated and flagged, so none enters the plan unseated; move its children to where they really belong | children done |
| M.DPLY-T84 | 2026-12-04 | feature | open | MS-48 check #2 (exists) fails: R:\MindAttic\Apps\MindAttic.Deploy\Release\MindAttic.Deploy.exe exists | — |
| M.DPLY-T85 | 2026-12-16 | feature | closed | mindattic-privacy site entry: uploads only mindattic.com/privacy/ (game privacy pages) without the linked mindattic.com deploy | d94624b; deploy --site mindattic-privacy uploaded 1 file; live 200 at https://mindattic.com/privacy/com.mindattic.playpublish.demo.html, identical to source |
| M.DPLY-T86 | 2026-12-16 | chore | closed | Where a non-epic ticket filed without a parent is seated and flagged, so none enters the plan unseated; move its children to where they really belong | children done |
| M.DPLY-T87 | 2026-12-16 | feature | open | Intake works as one: wire its features together and prove the epic's acceptance end to end | — |
| M.DPLY-T88 | 2026-12-17 | feature | closed | App icon in assets (icon.ico, icon.png, icon-1024.png), drawn by MindAttic.Agency shared/make-app-icon.ps1; part of MAT-T703 | cf10625 |
| M.DPLY-T89 | 2026-12-17 | chore | closed | Where a non-epic ticket filed without a parent is seated and flagged, so none enters the plan unseated; move its children to where they really belong | children done |
| M.DPLY-T90 | 2026-12-17 | feature | closed | The app's exe carries its own icon (ApplicationIcon on its assets icon), so the taskbar, window and MindAttic Apps shortcut stop showing the stock icon; part of MAT-T703 | b864ece |
| M.DPLY-T91 | 2026-12-17 | chore | closed | Where a non-epic ticket filed without a parent is seated and flagged, so none enters the plan unseated; move its children to where they really belong | children done |
| M.DPLY-T92 | 2026-12-19 | fix | closed | R:\Apps\MindAttic.Deploy CLI fails 'Could not locate the MindAttic.Deploy repo root' for list/--dry-run because ProjectRoster.ResolveRepoRoot only searches upward from the exe; fall back to the workspace checkout (Vault/workspace root + MindAttic.Deploy) so list and dry runs work from the deployed copy, then give its TourGroup console entry a list + dry-run demo (part of MAT-T721) | e85aaff |
| M.DPLY-T93 | 2026-12-19 | chore | closed | Where a non-epic ticket filed without a parent is seated and flagged, so none enters the plan unseated; move its children to where they really belong | children done |
| M.DPLY-T94 | 2026-12-22 | feature | closed | Register tabbywasreal in projects.json: built dist/site, changed-only FTP to /mindattic.com/tabbywasreal | 0b33f8a |
| M.DPLY-T95 | 2026-12-22 | feature | open | Register onethousandmiles in projects.json: built dist/site, changed-only FTP to /mindattic.com/onethousandmiles, for the One Thousand Miles game page | — |
