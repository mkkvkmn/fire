# Checklist: privacy-security

Last reviewed: 2026-12-30
Refresh after: 2027-03-30

fire's promise is that financial data never leaves the browser. Does the code keep that promise, and can a hostile file, script or host break it?

## Research

When the checklist is stale, read these primary sources and note what changed:

- W3C Content Security Policy Level 3: `connect-src`, `wasm-unsafe-eval`, what a meta tag policy cannot do (`frame-ancestors`, reporting), and the ways out that `connect-src` does not cover: navigation and WebRTC (the `webrtc` directive is in the draft; check which browsers support it). Trusted Types: `require-trusted-types-for`.
- OWASP: CSV Injection, and the File Upload cheat sheet (size after decompression).
- SQLite, "Defense Against The Dark Arts": how to open a database file that you do not trust.
- WHATWG Storage and File System standards, and MDN on OPFS, IndexedDB and localStorage: what is kept per origin, storage partitioning, how site data is cleared.
- GitHub Advisory Database for every package in `front/package.json` and `front/lint/package.json`.
- The SheetJS advisories page (`https://cdn.sheetjs.com/advisories/`): `xlsx` comes from the SheetJS CDN, so `npm audit` does not see it. The index lists only CVE ids; open each CVE page (`https://cdn.sheetjs.com/advisories/<CVE id>`) for the fixed version.
- GitHub Pages docs: custom domains, HTTPS enforcement, which response headers a site can set.
- GitHub Actions security hardening docs (pinned actions, workflow lockfiles, token permissions), for `.github/`.
- npm release notes and config docs: install scripts, `min-release-age`, `allow-remote`.

## Live checks (run every time)

- `npm audit --audit-level=high` from the repo root, and `npm audit` in `front/lint/`. Record each advisory. CI audits only the root package, so for `front/lint/` this audit is the only gate. For a High or Critical there, say whether the vulnerable code runs in CI or the deploy job.
- The `xlsx` version in `front/package.json` against each SheetJS CVE page (see Research).
- `npm run build`. It runs `front/scripts/check-dist.mjs`: the policy is present and strict, no inline code, no external references. Record the result.
- `cd front && npx vitest run src/csp.test.ts`.
- Network in the built app: start the `front-dist` server (port 4173, after the build; the policy exists only in the build). In the browser pane, load the sample project, do the guided import, open Asetukset. The sample cannot be saved: check that Save is disabled, and leave saving a real project to the operator. Read the network requests (`read_network_requests` shows method, address and status, not bodies, and not blocked calls), and list what the page loaded: `performance.getEntriesByType("resource").map((e) => e.name)`. Only the site's own files, with no query string. Read the console (`read_console_messages`): no Content Security Policy violation from the app's own code.
- In the built app, run this with `javascript_tool`. It must give a `TypeError` and the violated directive `connect-src`:

  ```js
  const v = [];
  document.addEventListener("securitypolicyviolation", (e) => v.push(e.violatedDirective));
  const r = await fetch(location.href).then(() => "loaded", (e) => String(e));
  await new Promise((ok) => setTimeout(ok, 100));
  [r, v];
  ```

- Search the app source for network and code-loading calls: `grep -rnE "fetch\(|XMLHttpRequest|WebSocket|WebTransport|EventSource|sendBeacon|RTCPeerConnection|import\(|new Worker|serviceWorker|eval\(|new Function|window\.open|location\.(href|assign|replace)" front/src --include=*.ts --exclude=*.test.ts`. Explain each hit. A type-only `import(` in `front/src/engine/testing/` is not app code.

## Areas

### Data leaves the browser

- `front/csp.ts`: `connect-src 'none'`, `default-src 'none'`, `script-src 'self' 'wasm-unsafe-eval'` and nothing looser. The policy is in the built `index.html` (`front/scripts/check-dist.mjs` checks it).
- ESLint refuses network APIs in app code (`front/eslint.config.mjs`). Check that the rule covers every file under `front/src`, and each form of the call: `fetch`, `window.fetch`, `globalThis.fetch`, `RTCPeerConnection` (WebRTC passes `connect-src 'none'`). Prove it: lint a scratch text with each form through ESLint's `--stdin --stdin-filename src/x.ts`.
- The privacy texts (`front/src/ui/texts.ts`, `readme.md`, `ship/README.md`) claim no more than the policy does: it blocks requests, not a navigation or WebRTC.
- Navigation: the policy does not stop a link or `location` change. No code builds a URL from user data (descriptions, amounts, file names). External links (`front/src/ui/shell.ts`, `front/src/screens/welcome.ts`, `front/src/screens/migrateView.ts`, `front/src/screens/settingsScreen.ts`) are fixed addresses with `rel="noopener noreferrer"`.
- Images: `img-src 'self' data:`. No markup can load an image from another host.
- The console never prints row data, names or amounts.

### Third-party code

- Every dependency is bundled; no CDN script or font (`front/index.html`, `front/src/style.css`).
- `front/public/THIRD-PARTY-NOTICES.txt` lists what is bundled.
- Install and update: the lockfiles pin every package with an `integrity` hash; list the packages with `hasInstallScript`, because they run code in the deploy job before the build. A new version is not taken in its first days unless it fixes an advisory. npm 12 refuses a dependency from a URL by default (`allow-remote`), so a Node or npm update must keep `xlsx` installable without opening URLs for every package.
- sql.js is the inline-wasm build (`front/src/storage/sqljs.ts`), so it loads nothing.

### Hostile and malformed files

- Markup: every value goes through the `html` template in `front/src/ui/html.ts`. `raw()` is used only for markup the code produced. Search `raw(`, and `innerHTML`, `outerHTML` and `insertAdjacentHTML` given a string that `html` did not build. No call wraps a value from a file. `require-trusted-types-for 'script'` in the policy would enforce this (all current browsers since February 2026); its absence is at most Low while every value is escaped.
- Prototype pollution: settings and profiles from a project file read only known keys (`__proto__`, `constructor` in a crafted file).
- Size: `front/src/engine/limits.ts` refuses a file over 50 MB and reads a sheet only to its last real cell. The 50 MB is the packed size: an XLSX is a zip, so also try a small made-up file that unpacks to several hundred MB. Try a crafted XLSX with a huge claimed range and a CSV with one very long line. Writing a huge range with SheetJS hangs; instead patch the claimed range of the fixture `front/fixtures/v2/data/source_files/luottokortti.xlsx` into a copy in the scratchpad (`<fixture>` is its path, `<scratch>` the scratchpad folder; never write the copy inside the repo). The second command is the proof: it must print `['xl/worksheets/sheet1.xml']`.

  ```sh
  python -c "import zipfile,re,sys; a=zipfile.ZipFile(sys.argv[1]); b=zipfile.ZipFile(sys.argv[2],'w',zipfile.ZIP_DEFLATED); [b.writestr(i, re.sub(rb'<dimension ref=\"[^\"]*\"', b'<dimension ref=\"A1:XFD1048576\"', a.read(i)) if i.filename.startswith('xl/worksheets/') else a.read(i)) for i in a.infolist()]; b.close()" <fixture> <scratch>/huge-range.xlsx
  python -c "import zipfile,sys; z=zipfile.ZipFile(sys.argv[1]); print([n for n in z.namelist() if n.startswith('xl/worksheets/') and b'A1:XFD1048576' in z.read(n)])" <scratch>/huge-range.xlsx
  ```

  Then drop `<scratch>/huge-range.xlsx` as in `SKILL.md`, In the browser pane. On `front-dist` its bytes go into the script as base64.
- Patterns: rule text and file name patterns become a `RegExp` (`front/src/engine/categorize.ts`, `front/src/engine/profiles.ts`), also from a project file that someone else sent. In a scratchpad test, time `(a+)+$` through `compileRules` with `categorizeRow`, and through `matchProfile`, against 24 letters `a` and a `!` (each letter more doubles the time). It passes when the app refuses or limits the pattern, or when the user can still open the project and repair the rule.
- Encodings: a file with mixed or invalid bytes does not crash the import.
- A crafted project file (`*.fire.sqlite`): a newer `user_version` is refused (`front/src/storage/schema.ts`), triggers and views in the file are refused or cannot run (SQLite advises `trusted_schema=OFF` and `quick_check` before other use), a damaged file gives a clear message, and an oversized file is refused. An agent cannot open a project file (no drop target), so prove these by reading the code and the tests, and list opening a crafted file under "Checks for the operator".
- CSV export (`front/src/engine/exportCsv.ts`): a description that starts with `=`, `+`, `-`, an at sign, tab, CR or LF gets a leading quote, so it does not run as a formula in a spreadsheet. A formula can also start after a separator: where Excel splits on `;` (Finnish settings), `x;=1+1` in a field with no quotes becomes two cells. Check that `front/src/engine/exportCsv.test.ts` covers each.

### Storage

- What is kept: the project file on the user's disk; the working copy in OPFS or IndexedDB (`front/src/storage/workingCopy.ts`, `front/src/storage/idb.ts`); small values in localStorage (`front/src/app/session.ts`, `front/src/app/reportState.ts`, `front/src/main.ts`, `front/src/screens/reports/overview.ts`, `front/src/storage/projectFile.ts`). Confirm the list with `grep -rnE "localStorage|sessionStorage|indexedDB" front/src --include=*.ts`. List every key and say whether it holds financial or personal data.
- Clearing: closing a project clears the working copy (`clearWorkingCopy`) and the remembered names. Record each store at the start of the audit, before the first Close project (an earlier run on the same origin may have left data), and again after close, with `javascript_tool`. The script opens the `fire` database only if it exists: opening a missing one without a version would create an empty one that the app's `indexedDB.open("fire", 1)` (`front/src/storage/idb.ts`) never upgrades.

  ```js
  const opfs = []; for await (const [n] of (await navigator.storage.getDirectory()).entries()) opfs.push(n);
  const hasDb = (await indexedDB.databases()).some((d) => d.name === "fire");
  const kv = !hasDb ? "no database" : await new Promise((ok, no) => { const q = indexedDB.open("fire"); q.onerror = () => no(q.error); q.onsuccess = () => { const db = q.result; if (!db.objectStoreNames.contains("kv")) { db.close(); return ok([]); } const k = db.transaction("kv").objectStore("kv").getAllKeys(); k.onsuccess = () => { db.close(); ok(k.result); }; }; });
  ({ local: Object.keys(localStorage), opfs, kv });
  ```
- The sample project can never overwrite the user's project or working copy.
- Two tabs on one origin share one working copy, and the last write wins. Open a project in two tabs, change both, close one, reload the other. Work that is lost without a warning is a finding (the severity guide of `SKILL.md`: data is lost).
- The browser can delete the working copy: when space is low, and Safari after 7 days of use without a visit. The app asks for persistent storage (`front/src/app/session.ts`), says when it is refused, and shows a message when a write fails (`QuotaExceededError`).
- Shared origin risk: `ship/README.md` (Own origin). That the live site runs on its own origin is a check for the operator.

### Deployment

- `.github/workflows/ci.yml` and `.github/workflows/deploy.yml`: actions pinned to a commit (a full 40-character SHA; the version comment beside it is optional to verify), `permissions` minimal, `persist-credentials: false`, deploy only from a version tag, the same gates as CI. No `pull_request_target`, and no `${{ github... }}` text from outside inside a `run:` script. `.github/dependabot.yml` covers the actions and the npm packages, not `xlsx`; say how a new advisory in an npm package reaches the owner between releases.
- Headers on the live host (HTTPS only, HSTS) and the verified custom domain (GitHub settings, Pages: it stops a takeover) are checks for the operator. GitHub Pages cannot set `frame-ancestors` or other response headers; check that `ship/README.md` still states this accurately.

## Severity guide

- **Critical**: financial data can leave the browser (a request, a navigation with data in it, a foreign script), or another origin can read the stored project.
- **High**: script injection through a file or a project file, the policy weakened in the build, a known high advisory in a bundled package, or financial or personal data left in storage after the user closes the project.
- **Medium**: a crafted file freezes or crashes the tab, a formula runs from an export, a gate in CI or deploy is missing, a moderate advisory in a bundled package, a user-typed label (a name of an account or target) left in storage after close.
- **Low**: hardening with little real gain for a one-owner static app, docs out of date, an advisory in a dev-only tool (`front/lint/`; Medium when it is High or Critical and its code runs in the deploy job), a Suggestion.
