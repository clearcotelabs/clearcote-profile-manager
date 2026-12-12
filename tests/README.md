# Tests

Four layers:

- **Unit (vitest, runs in CI)** — Run: `npm test`.
  - `fpargs.test.ts` — the shared switch builder (`electron/fpargs.ts`) that BOTH the launcher and
    the UI preview use. This is where SDK parity is pinned: lightStealth, the native metadata
    overrides, locale coherence, webrtcMdns, the canvas bridge, and the captured-profile screen
    guard. Also pins the module's own sha256 against `node:crypto` (the lightStealth seed→row
    mapping must match the Node and Python SDKs, and the renderer can't use `node:crypto`).
  - `launcher.test.ts` — `electron/launcher.ts buildArgs`, i.e. the command line that is ACTUALLY
    spawned: captured-profile gzip round-trip, donor `navigator.languages` recovery, the resolved
    user-data-dir, and extraArgs ordering.
  - `fpmeta.test.ts` — what counts as a valid capture, and the screen-guard wiring.
  - `catalog.test.ts` — version + PRO **revision** resolution (`150.0.7871.114-r9`, bare `r9`) and
    the selector carried to `/download/pro`.
  - `args.test.ts` — the renderer's preview builder. `proxy.test.ts` — proxy parse / redact / relay.
  - GPU model picker: `gpuModels.test.ts` — the model table (`src/lib/gpuModels.ts`): every entry's
    Windows and Linux strings match the engine's exact format (device id as `0x` + 8 upper hex),
    vendor and renderer name the same maker, a stored pair round-trips to its model in either form,
    and random never returns the excluded model. `gpuPicker.test.ts` — what the select shows for a
    stored pair (default / model / Custom for legacy strings, never rewritten on read), what a
    choice, a random pick and a platform switch write, Android hiding it, and its place in the
    schema (`reads` / `hostedBy`, the badge counting the two strings once). `hostgpu.test.ts` —
    `electron/hostgpu.ts`, on real `ConvertTo-Json` shapes (one controller as a bare object, several
    as an array, `&`-escaped ids, null resolution, Microsoft's software renderer) and
    `/sys/class/drm` fixtures; the detector runs with its command runner injected, which pins the
    exact PowerShell command without spawning it. The cross-vendor rule is in `coherence.test.ts`.

  > Note: `args.test.ts` used to be the only arg coverage, and it tests the **preview** builder.
  > The launcher was a separate hand-maintained copy and had silently drifted from it. Both now
  > delegate to `electron/fpargs.ts`; keep new switches there so one test run covers both paths.
  - `team.sync.test.ts` — several computers in one team over an in-memory folder that delivers late: edits, two
    edits at once, deletes, offline, captured fingerprints, what is never shared, logins, who has what open, a new
    invite code. `team.logins.test.ts` — what a login archive holds, and what a forged one cannot write. `team.folder.test.ts` — the
    same folder on a real disk, invite codes, and Delete / Undo through the handlers
  - `profiles.test.ts` — delete to trash + undo + purge (with real files; on Windows also a data
    folder held open, which must leave everything in place), safe ids, `markLaunched` touching only
    `lastLaunchedAt`, and an import that never overwrites.
  - `launch.flow.test.ts` — `launch()` with the network, download and spawn stubbed: licence error
    codes reach the UI, an edit saved during a long first download survives the launch, and the
    plan is learned from a real lease (not from an offline cached one). Also the noise switches an
    engine may not have: against a file holding exactly an engine's switch names, noise per profile
    reaches the command line on r60, and before r60 is left out with a warning.
  - `launchTarget.test.ts` — what the header pill says (custom binary / plan · build / offline), the
    catalog cache and timeout, the settings merge that keeps the learned plan, and the
    update-check switch.
  - `appupdate.test.ts` — the app's own updates: version order, which file each kind of install
    gets, the checksums file, and the download. Overlapping downloads, a short transfer, and
    progress reported to the window, which must never reorder the file. In the app, sending to the
    window lets Node run queued work before it returns (simulated here with
    `process._tickCallback()`); progress counted beside the pipeline instead of inside it failed
    every in-app update with "Checksum mismatch". Also: a mismatch says whether the bytes arrived
    wrong or changed on the way to disk.
  - `launchError.test.ts` — every launch-failure message the app produces, mapped to a title, a
    plain explanation and one action. Uses the real strings (the screenshot's 403 included).
  - `profileList.test.ts` — sort, grouping, relative times, version chips, the free-plan pin check,
    proxy redaction on cards, and unsaved-change detection.
  - Full device library: `vinyzu.test.ts` — the chrome-fingerprints converter (`electron/vinyzu.ts`, a port of
    `convert_dataset.py` + `curate.py`) on hand-made records: vars.py parsing (escapes, adjacent literals),
    Python number rules, WebGL names, table lookups, the quality filter; and the cache refusing a download that
    isn't the pinned file. `fulllibrary.handlers.test.ts` — the shared handlers: samples first, full-library
    devices after (once), still listed offline, used from the cache without a fetch.
    `vinyzu.parity.test.ts` (opt-in, needs the dataset and `generate.py`'s output) — all 10,000 records against
    the Python generator, and a real cache build: read back, built again without a download, removed.
  - `lifecycle.test.ts` — why a browser stopped (the licence watchdog exits 0 like a normal close;
    only its stderr line tells them apart), the graceful stop and its forced fallback, and what
    closing the window does while browsers run.
  - `storage.test.ts` — which builds can go (Latest, pins, running and the custom binary always
    stay), the plan from real catalog rules and offline, temp copies, the rename-first delete (on
    Windows also a build with a file held open, which must be refused whole), and window placement.
  - `profiledata.test.ts` — the exit place kept on a profile, group rename, export with or without
    secrets, and clearing a Chromium profile's cache while keeping cookies, logins and site storage.
  - `launchparts.test.ts` — the start page as a URL (never a switch, always last), a lease's refusal
    memory and shared check-in, "valid but busy", and one download per build.
  - `listfeatures.test.ts` — the proxy-list import (including host:port:user:pass), filters, group
    order, the exit-place label, exit notices, the one-browser swap, and Shift+click ranges.
  - macOS (the host faked as a Mac where it matters; CI also runs the suite on `macos-latest`):
    - `macos.test.ts` — which Macs have a build (Apple Silicon only), the browser inside
      `Chromium.app` (never the framework's files), a picked `.app` resolving to its executable, the
      ditto / unzip / quarantine extraction (and, on a real Mac only, a ditto round-trip that keeps the
      bundle's symlinks), the Mac's Widevine CDM, `--use-mock-keychain`, the tray icon and the picker.
    - `promanifest.test.ts` — the signed PRO release manifest check (`electron/proManifest.ts`): the app
      pins exactly the production release key, the test vectors the SDKs share
      (`fixtures/pro_manifest_vectors.json`, every reason code), Ed25519 against RFC 8032, the order of
      the checks, strict base64url, and what a version selector pins. `promanifest.download.test.ts` —
      the same check through the real download, extract and cache code on a small real archive: an
      unsigned answer, a key the app does not pin, the wrong revision, version or platform and an altered
      archive or binary hash are refused before anything is downloaded; an archive whose bytes or
      binaries are not the signed ones is discarded; an installed build edited on disk (launcher, or
      `chrome.dll` beside it on Windows) is downloaded again and never returned as it is. The test key
      is pinned by the tests only (`helpers/prosign.ts`).
    - `macos.download.test.ts` — the real PRO download and catalog on a faked Mac: `platform=macos`,
      ditto, the bundle's executable back; an Intel Mac refused before any fetch; no licence → the
      reason, in the catalog and in the header pill; Windows and Linux unchanged.
    - `macos.launch.test.ts` — `launch()` on a faked Mac: the executable inside a picked `.app` is
      spawned, `--use-mock-keychain` once and before the start page, a macOS persona by default.
    - `macos.package.test.ts` — the release's file names (no collisions, macOS disk images only), the
      update each platform picks — including copies from before macOS existed — the ad-hoc signing
      hook, and the release / test workflows.
    - `macos.renderer.test.ts` — the OS from Electron's navigator, the browser names in the UI, a
      macOS persona for new profiles on a Mac (Windows elsewhere, unchanged), and the two Mac
      coherence rules.
  - Cloud sessions:
    - `cloudbody.test.ts` — the session a profile becomes (`electron/cloudbody.ts`): identity, persona,
      proxy or included IP, cookies, caps, and every refusal (proxy schemes, http on port 80, ids,
      versions, locales), plus the settings that stay on this PC. Its bodies were also run through
      the service's own validator: none it would send is refused there.
    - `cloudapi.test.ts` — the hosted API client: where the key may go (https only, plain http only
      to this machine), each call, and every failure shape the API returns.
    - `wsclient.test.ts`, `cdpattach.test.ts` — the small WebSocket client and the one-time CDP
      attach that starts a cloud browser, against `helpers/fakews.ts`, a server written separately.
    - `cloud.test.ts` — the session manager: start, retrying while the service has no free browser,
      a failed attach, a stop that stays "stopping" until the service ends the session, polls,
      sessions the service ended, the restart that finds them again, and the file it keeps.
    - `cloudtext.test.ts`, `liveinput.test.ts` — end reasons and usage in words; what the live window
      sends for clicks, keys, wheel, paste and navigation (the shapes the worker accepts).
- **UI end-to-end (opt-in, real browser)** — `editor.e2e.test.ts` and `ui.e2e.test.ts` drive the
  renderer in Chrome against `next dev`, using its in-browser mock of the Electron bridge. They cover
  what only a browser shows: dialogs (Esc on the top one only, focus trap and return, scroll lock,
  fitting a 560px-tall or phone-width window), the unsaved-changes guard, Ctrl+S, the ⋯ menu,
  delete + Undo, keyboard shortcuts, sorting, card content, the update suggestion and its Settings
  switch, and contrast in both themes.
  `qol.e2e.test.ts` covers filters, groups (fold, move, rename, ungroup), multi-select and bulk
  actions, the swap on a one-browser plan, exit notices, export with secrets, the proxy-list import,
  and Settings → General, Storage and Licence. It drives the mock's opt-in hooks
  (`clearcote.mock.launch`/`limit`/`storage`/`target`/`license`/`prefetch` in localStorage, and
  `window.__clearcoteMock.exit()`), which play the desktop app's side.
  `gpu.e2e.test.ts` covers the GPU model picker: this machine's maker listed first, a model writing
  both strings, random staying with the maker and never repeating, Custom… revealing the raw fields,
  a legacy profile opening as Custom with its strings intact, the platform switch rewriting the
  form, Android hiding it, the cross-vendor warning and its deep-link, and "Use real GPU" disabling
  it. Its mock hook is `clearcote.mock.gpu` (`{vendor,name,deviceId}`; absent = unknown host).
  `cloud.e2e.test.ts` covers cloud sessions in the UI: Cloud with and without a key, usage on the
  card, Stop and "Stopping…", the service ending a session, the notice for each refusal, the
  editor's Cloud section, and the live window against a local live-view server (frames in, input
  out, reconnect, stop). Its mock hooks are `clearcote.mock.cloud`/`.sessions`/`.view`/`.account`/
  `.stopMs` and `window.__clearcoteMock.cloudUsage()`/`.cloudEnd()`.
  Run: `npm run next:dev -- -p 3100`, then
  `CLEARCOTE_UI_E2E=1 CLEARCOTE_UI_BROWSER=<chrome.exe> npx vitest run tests/ui.e2e.test.ts tests/editor.e2e.test.ts tests/qol.e2e.test.ts tests/cloud.e2e.test.ts tests/gpu.e2e.test.ts`.
- **App end-to-end (opt-in, the real Electron app)** — `app.e2e.test.ts` starts the built app with a
  throwaway `--user-data-dir` (never your real profiles) and checks the IPC behind trash/undo, the
  real launch target, the host GPU over `host:gpu` (the one place the real PowerShell / `/sys`
  detection runs; `CLEARCOTE_HOST_GPU_VENDOR=nvidia` pins what the machine is known to have),
  `lastLaunchedAt` written by the main process, the plan learned from a lease, and the update check
  on every start. An update downloaded through the window, from a local
  release of random bytes, must land byte-for-byte; plain-Node runs never showed the reordering
  that broke this, only the real window does. With a key it also launches real browsers: Stop must leave
  Chromium's `exit_type` at "Normal" (a hard kill leaves "Crashed"), a browser killed from outside
  must say so on its card, and closing the window must hide to the tray, remember an "ask" answer,
  or close every browser properly before quitting. Build pruning, temp copies and cache clearing
  run against a throwaway cache and temp folder, never the real ones.
  Run: `npm run build`, then `CLEARCOTE_APP_E2E=1 CLEARCOTE_LICENSE_KEY=cc_lic_... npx vitest run tests/app.e2e.test.ts`.
  Set `E2E_OUTCOMES=<file>` to record which of the two accepted outcomes the licence-dependent
  tests took.

  `team.app.e2e.test.ts` runs two built apps as a team over one folder (create, join, share, two versions,
  Delete / Undo). Run: `CLEARCOTE_APP_E2E=1 npx vitest run tests/team.app.e2e.test.ts`.
  `team.browser.e2e.test.ts` does it with real browsers and a site that signs in: see the top of the file.
  `cloud.app.e2e.test.ts` runs the built app against a hosted API and worker on 127.0.0.1
  (`helpers/fakecloud.ts`, which follows the service's rules): the key saved and checked, the
  session the main process builds, one attach and let go, the live window with frames and input,
  polls, a profile refused locally while it runs in the cloud, Stop, the service ending a session,
  the capacity retry, a low balance, a crash and the restart that finds the session again, and
  quitting stopping it. It is also what caught the live window loading no scripts in the packaged
  app: pages are exported flat (`out/cloud.html`) so the relative asset paths resolve.
  Run: `npm run build`, then `CLEARCOTE_APP_E2E=1 npx vitest run tests/cloud.app.e2e.test.ts`.

  `cloud.live.e2e.test.ts` does the same against the real service with your API key (a few
  hundredths of a cent): a real browser, real frames, a page opened from the live window, and a stop
  the service confirms.
  Run: `npm run build`, then `CLEARCOTE_APP_E2E=1 CLEARCOTE_LIVE_API_KEY=cc_live_... npx vitest run tests/cloud.live.e2e.test.ts`.

  > Every suite cleans up after itself: a full run leaves nothing in `%TEMP%`. Create temp folders
  > in hooks, not at module level — a skipped suite's module and describe body still run.
- **Runtime confirmation (manual, needs the binary)** — `confirm-applied.py`. Launches the real
  Clearcote binary with every setting set and probes the in-page surface to confirm each is actually
  applied. Run: `pip install playwright && CLEARCOTE_BINARY=<chrome.exe> python tests/confirm-applied.py`.

## What actually applies (re-confirmed against 151 r16 — `applied.e2e.test.ts`)

`tests/applied.e2e.test.ts` launches through the app's own launcher and reads each setting back off
the page. Run it with `CLEARCOTE_E2E=1 CLEARCOTE_BINARY=<chrome.exe> CLEARCOTE_LICENSE_KEY=...`.
All 15 checks pass on 151 r16: platform + platform version, brand, cores, memory, screen, avail,
colour depth, pixel ratio, touch points, timezone, Accept-Language, storage quota, geolocation, GPU
vendor/renderer, window-frame coherence, and the three noise/GPU switches.

Two things worth recording, both measured rather than assumed:

- **`deviceMemory` is sanitized by the engine, so the app needs no guard.** Asked for 1 it reports
  2, for 6 it reports 4, and for 64 or 128 it reports 32 — Chromium's power-of-two quantization plus
  the desktop [2, 32] clamp (Android [1, 8]). The 8 GB ceiling from the original W3C text was raised
  in crbug.com/454354290, so 16 and 32 are ordinary desktop values. A coherence rule here was
  written and then removed: it would have flagged values the browser silently corrects.
- **`gpuStringSpoof: false` is genuinely narrow.** It swaps the WebGL vendor/renderer for the real
  ones while cores, screen and timezone stay on the persona — verified side by side.

## Noise per profile on a real engine (`noiseperprofile.e2e.test.ts`)

Launches through the app's own launcher, headless (no window), and hashes one 2D canvas on
example.com and example.org. With the setting off the two hashes differ and the switch is not on the
browser's command line; with it on they are equal. Given an engine before r60 as well, it checks that
the switch is not sent there, that the launch warns, and that the noise stays per site.
Run: `CLEARCOTE_E2E=1 CLEARCOTE_BINARY=<r60+ chrome.exe> CLEARCOTE_BINARY_OLD=<older chrome.exe> npx vitest run tests/noiseperprofile.e2e.test.ts`
(the key from `CLEARCOTE_LICENSE_KEY` or `~/.clearcote/license.key`).

Measured 2026-11-19 on Windows, seed 4242: r61 off 1493462469 / -2056195475, on 179762513 on both
sites; r59 with the setting on 1493462469 / -2056195475, no switch, one warning. The same numbers the
SDK (0.70.0, `noisePerProfile`) gives for that seed on the same machine.

## WebRTC without a proxy (`directstun.test.ts`, `launch.flow.test.ts`, `webrtcdirect.live.e2e.test.ts`)

A profile without a proxy launches with this computer's own public address in `--webrtc-ip` and
`--webrtc-direct-stun` (engine r54+), as the SDK does for a launch without a proxy
(`electron/directstun.ts`). `directstun.test.ts` pins the rules with the lookup stubbed: which
profiles it applies to (no proxy, no typed WebRTC IP, no proxy or WebRTC flag among the extra flags,
`CLEARCOTE_GEOIP` not off), no lookup on an engine without the switch, a failed lookup leaving the
launch as it was plus a warning, the 10-minute reuse of one lookup and its end when the network
changes, and the switch only next to exactly the looked-up address. `launch.flow.test.ts` pins the
same four cases on the command line `launch()` really spawns.
`webrtcdirect.live.e2e.test.ts` launches through the app's own launcher, headless, and gathers ICE
candidates in a page with a public STUN server: with the change a host and a server-reflexive
candidate, the server-reflexive address equal to the one the page's HTTP request came from; with the
lookup off (`CLEARCOTE_GEOIP=0`, the launch as it was) none. Given an engine before r54 as well, it
checks that nothing is sent there. It writes "matches" / "differs", never an address.
Run: `CLEARCOTE_E2E=1 CLEARCOTE_BINARY=<r54+ chrome.exe> CLEARCOTE_BINARY_OLD=<older chrome.exe> npx vitest run tests/webrtcdirect.live.e2e.test.ts`
(the key from `CLEARCOTE_LICENSE_KEY` or `~/.clearcote/license.key`; a connection without a system-wide proxy).

Measured 2026-12-08 on Windows, seed 4242: engine 158 r71 with the change 1 host + 1 server-reflexive,
address matches; the same engine with the lookup off 0 candidates; 156 r53 no switch, 0 candidates.

## Historical: the 149-era table

`gpuVendor` / `gpuRenderer` and `location` apply as of **clearcote-browser v0.1.0-pre.10**
(commit `d7bbe67` wired `--fingerprint-gpu-vendor/-renderer` + `--fingerprint-location`, which were
previously declared-but-unread). Run `confirm-applied.py` against a **pre.10+** binary.

| Setting | Switch | Applies? | Probe |
|---|---|:--:|---|
| `fingerprint` (seed) | `--fingerprint` | ✅ | deterministic persona |
| `platform` | `--fingerprint-platform` | ✅ | `navigator.platform` = `Win32`, UA-CH platform `Windows` |
| `brand` | `--fingerprint-brand` | ✅ | UA-CH brands include `Google Chrome` |
| `hardwareConcurrency` | `--fingerprint-hardware-concurrency` | ✅ | `navigator.hardwareConcurrency` |
| `timezone` | `--timezone` | ✅ | `Intl…timeZone` + `Date` offset |
| `acceptLanguage` | `--accept-lang` | ✅ | `navigator.language` (primary) |
| `gpuVendor` / `gpuRenderer` | `--fingerprint-gpu-vendor/-renderer` | ✅ (pre.10+) | WebGL `UNMASKED_VENDOR/RENDERER` (switch > profile > seed) |
| `location` | `--fingerprint-location` | ✅ (pre.10+) | `navigator.geolocation.getCurrentPosition` (permission still required) |
| `webrtcIp` | `--webrtc-ip` | ✅ | WebRTC `srflx` candidate IP |
| `proxy` (incl. auth) | local relay → `--proxy-server` | ✅ | egress IP via the proxy |
| `fingerprintProfile` | `--fingerprint-profile` | ✅ | GPU/screen/voices/fonts/etc. |

### Known engine gaps (the manager emits the switch, but the engine currently ignores it)

| Setting | Status |
|---|---|
| `acceptLanguage` → `navigator.languages` | Partial — only the **primary** tag appears in `navigator.languages` (the header + `navigator.language` are correct). The full-array surface is not implemented yet. |

This is a clearcote-browser engine issue, tracked separately from the profile-manager. Until it
lands, the editor still exposes the full Accept-Language (so profiles are forward-compatible), but
`navigator.languages` shows only the primary tag.
