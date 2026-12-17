import { contextBridge, ipcRenderer } from "electron";
import type {
  Profile, Settings, LaunchResult, GeoResult, ExportResult, ImportResult,
  FpImportResult, FpListResult, LibraryProfile, LicenseStatus, DownloadProgress,
} from "./types";
import type { VersionOption } from "./catalog";
import type { CachedBuild } from "./cache";
import type { UpdateInfo, DownloadResult } from "./appupdate";
import type { LaunchTarget } from "./launchTarget";
import type { TrashResult, RestoreResult, ClearManyResult, ClearMode } from "./profiles";
import type { ExitEvent } from "./launcher";
import type { StopOutcome } from "./procstop";
import type { FullLibraryStatus } from "./fullLibrary";
import type { TempCopy } from "./cache";
import type { ProxyCheck } from "./proxycheck";
import type { CloudSessionState, CloudStartResult, CloudEnded } from "./cloud";
import type { HostGpu } from "./hostgpu";
import type { HostHardware } from "./hosthardware";
import type { StartRequest, SyncRun } from "./jetsync";
import type { JetStatus, KeyState } from "./jetsetup";
import type { SavedTask } from "./tasks";
import type { EditStep } from "./taskskill";
import type { ExtensionEntry } from "./extensions";
import type { TeamEvent, TeamResult, TeamStatus } from "./team/sync";

type ExtResult = { ok: true; extension: ExtensionEntry } | { ok: false; error: string };

/** Subscribe to a main-process event; returns the unsubscribe function. */
function on<T>(channel: string, cb: (data: T) => void): () => void {
  const handler = (_e: unknown, data: T) => cb(data);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

// The narrow, typed surface the renderer is allowed to call. No fs / child_process
// in the renderer — everything goes through these IPC channels.
const api = {
  profiles: {
    list: (): Promise<Profile[]> => ipcRenderer.invoke("profiles:list"),
    get: (id: string): Promise<Profile | null> => ipcRenderer.invoke("profiles:get", id),
    save: (p: Profile): Promise<Profile> => ipcRenderer.invoke("profiles:save", p),
    /** Moves the profile + its data to the trash; undo with restore(trashId). */
    remove: (id: string): Promise<TrashResult> => ipcRenderer.invoke("profiles:delete", id),
    restore: (trashId: string): Promise<RestoreResult> => ipcRenderer.invoke("profiles:restore", trashId),
    openData: (id: string): Promise<{ ok: boolean; error?: string }> => ipcRenderer.invoke("profiles:openData", id),
    /** Delete the browser's caches, keeping cookies, logins and site storage. */
    clearCache: (id: string): Promise<{ ok: boolean; freedBytes?: number; error?: string }> =>
      ipcRenderer.invoke("profiles:clearCache", id),
    /** Rename (or, with "", dissolve) a group on every profile in it; returns how many changed. */
    renameGroup: (from: string, to: string): Promise<number> => ipcRenderer.invoke("profiles:renameGroup", from, to),
  },
  /** Where a profile's proxy exits, saved onto the profile for its card. */
  checkProfileGeo: (id: string): Promise<GeoResult & { profile?: Profile }> => ipcRenderer.invoke("geo:checkProfile", id),
  /** A browser stopped without the app asking (closed, crashed, killed, licence watchdog). */
  onBrowserExited: (cb: (ev: ExitEvent) => void) => on<ExitEvent>("browser:exited", cb),
  storage: {
    plan: () => ipcRenderer.invoke("storage:plan"),
    prune: (): Promise<{ removed: number; freedBytes: number; skipped: number }> => ipcRenderer.invoke("storage:prune"),
    temp: (): Promise<TempCopy[]> => ipcRenderer.invoke("storage:temp"),
    cleanTemp: (): Promise<{ removed: number; inUse: number; freedBytes: number }> => ipcRenderer.invoke("storage:cleanTemp"),
    profileSizes: (): Promise<{ id: string; name: string; bytes: number; cacheBytes: number; running: boolean }[]> =>
      ipcRenderer.invoke("storage:profileSizes"),
    /** Clear the cache ("cache") or all browser data ("all") of several profiles; running ones are refused. */
    clearProfiles: (ids: string[], mode: ClearMode): Promise<ClearManyResult> => ipcRenderer.invoke("storage:clearProfiles", ids, mode),
    /** Download the build "Latest" resolves to now, before any launch needs it. */
    prefetch: (): Promise<{ ok: boolean; version?: string; major?: number; downloaded?: boolean; error?: string }> =>
      ipcRenderer.invoke("build:prefetch"),
    onPrefetchProgress: (cb: (p: { pct: number; seenMB: number; totalMB: number; version: string }) => void) =>
      on("prefetch:progress", cb),
  },
  /** Open one of our own pages in the system browser (other hosts are refused). */
  openExternal: (url: string): Promise<boolean> => ipcRenderer.invoke("openExternal", url),
  /** What a profile on "Latest" launches right now (drives the header pill). */
  launchTarget: (): Promise<LaunchTarget> => ipcRenderer.invoke("launchTarget"),
  launch: (p: Profile, opts?: { teamAnyway?: boolean }): Promise<LaunchResult> => ipcRenderer.invoke("launch", p, opts),
  stop: (id: string): Promise<StopOutcome> => ipcRenderer.invoke("stop", id),
  running: (): Promise<string[]> => ipcRenderer.invoke("running"),
  /** Run one task on many profiles with Jet (electron/jetsync.ts). */
  sync: {
    list: (): Promise<SyncRun[]> => ipcRenderer.invoke("sync:list"),
    start: (req: StartRequest): Promise<{ ok: true; runId: string } | { ok: false; error: string }> => ipcRenderer.invoke("sync:start", req),
    approve: (runId: string, profileId?: string): Promise<number> => ipcRenderer.invoke("sync:approve", runId, profileId),
    cancel: (runId: string, profileId?: string): Promise<number> => ipcRenderer.invoke("sync:cancel", runId, profileId),
    stop: (runId: string, profileId?: string): Promise<number> => ipcRenderer.invoke("sync:stop", runId, profileId),
    clear: (): Promise<void> => ipcRenderer.invoke("sync:clear"),
    onChanged: (cb: (runs: SyncRun[]) => void) => on<SyncRun[]>("sync:changed", cb),
  },
  /** Extensions kept on this computer and loaded into profiles (electron/extensions.ts). */
  extensions: {
    list: (): Promise<ExtensionEntry[]> => ipcRenderer.invoke("extensions:list"),
    addStore: (ref: string): Promise<ExtResult> => ipcRenderer.invoke("extensions:addStore", ref),
    addCrxData: (base64: string, fileName?: string): Promise<ExtResult> => ipcRenderer.invoke("extensions:addCrxData", base64, fileName),
    /** Desktop only: pick a .crx file or an unpacked folder; null when the picker was closed. */
    addCrx: (): Promise<ExtResult | null> => ipcRenderer.invoke("extensions:addCrx"),
    addFolder: (): Promise<ExtResult | null> => ipcRenderer.invoke("extensions:addFolder"),
    update: (id: string): Promise<ExtResult> => ipcRenderer.invoke("extensions:update", id),
    checkAll: (): Promise<{ updated: string[]; available: string[]; failed: string[] }> => ipcRenderer.invoke("extensions:checkAll"),
    set: (id: string, patch: { autoUpdate?: boolean }): Promise<ExtResult> => ipcRenderer.invoke("extensions:set", id, patch),
    remove: (id: string): Promise<{ ok: boolean; profilesChanged?: number; error?: string }> => ipcRenderer.invoke("extensions:remove", id),
    assign: (id: string, ids: string[], on: boolean): Promise<number> => ipcRenderer.invoke("extensions:assign", id, ids, on),
    onChanged: (cb: () => void) => on<void>("extensions:changed", cb),
  },
  /** Saved tasks (electron/tasks.ts). */
  tasks: {
    list: (): Promise<SavedTask[]> => ipcRenderer.invoke("tasks:list"),
    save: (t: Partial<SavedTask>): Promise<SavedTask> => ipcRenderer.invoke("tasks:save", t),
    remove: (id: string): Promise<boolean> => ipcRenderer.invoke("tasks:delete", id),
    onChanged: (cb: () => void) => on<void>("tasks:changed", cb),
    /** The steps the task replays (Jet's skill): read, saved by hand, or forgotten (electron/taskskill.ts). */
    steps: (id: string) => ipcRenderer.invoke("tasks:steps", id),
    saveSteps: (id: string, steps: EditStep[]) => ipcRenderer.invoke("tasks:saveSteps", id, steps),
    resetSteps: (id: string) => ipcRenderer.invoke("tasks:resetSteps", id),
  },
  /** Getting Jet ready without a terminal (electron/jetsetup.ts). */
  jetSetup: {
    status: (): Promise<JetStatus> => ipcRenderer.invoke("jet:status"),
    install: (): Promise<{ ok: true; status: JetStatus } | { ok: false; error: string }> => ipcRenderer.invoke("jet:install"),
    checkKey: (key?: string): Promise<KeyState> => ipcRenderer.invoke("jet:checkKey", key),
  },
  /** Profiles shared with a team through a folder of the team's own (electron/team/sync.ts). */
  team: {
    status: (): Promise<TeamStatus> => ipcRenderer.invoke("team:status"),
    pickFolder: (): Promise<string | null> => ipcRenderer.invoke("team:pickFolder"),
    create: (folder: string, name: string, me: string): Promise<TeamResult> => ipcRenderer.invoke("team:create", folder, name, me),
    join: (folder: string, code: string, me: string): Promise<TeamResult> => ipcRenderer.invoke("team:join", folder, code, me),
    invite: (): Promise<{ ok: boolean; code?: string; error?: string }> => ipcRenderer.invoke("team:invite"),
    leave: (): Promise<TeamResult> => ipcRenderer.invoke("team:leave"),
    renew: (): Promise<TeamResult> => ipcRenderer.invoke("team:renew"),
    rejoin: (code: string): Promise<TeamResult> => ipcRenderer.invoke("team:rejoin", code),
    share: (ids: string[]): Promise<TeamResult> => ipcRenderer.invoke("team:share", ids),
    unshare: (ids: string[]): Promise<TeamResult> => ipcRenderer.invoke("team:unshare", ids),
    resolve: (id: string, key: string): Promise<TeamResult> => ipcRenderer.invoke("team:resolve", id, key),
    sync: (): Promise<TeamStatus> => ipcRenderer.invoke("team:sync"),
    openFolder: (): Promise<boolean> => ipcRenderer.invoke("team:openFolder"),
    onChanged: (cb: (s: TeamStatus) => void) => on<TeamStatus>("team:changed", cb),
    onNews: (cb: (n: TeamEvent[]) => void) => on<TeamEvent[]>("team:news", cb),
  },
  /** A running profile's local DevTools endpoint (launched with automation), or null. */
  cdpEndpoint: (id: string): Promise<string | null> => ipcRenderer.invoke("cdp:endpoint", id),
  /** Profiles running on Clearcote's servers. The API key never reaches the window: the viewer gets
   *  a 60-second view URL, nothing else. */
  cloud: {
    list: (): Promise<CloudSessionState[]> => ipcRenderer.invoke("cloud:list"),
    start: (p: Profile): Promise<CloudStartResult> => ipcRenderer.invoke("cloud:start", p),
    stop: (id: string): Promise<{ ok: boolean; error?: string }> => ipcRenderer.invoke("cloud:stop", id),
    /** Bring the profile's viewer window forward (opening it when closed). */
    open: (id: string): Promise<boolean> => ipcRenderer.invoke("cloud:open", id),
    viewUrl: (
      id: string,
      control?: boolean,
    ): Promise<{ ok: true; viewUrl: string; interactive: boolean } | { ok: false; error: string; ended?: boolean }> =>
      ipcRenderer.invoke("cloud:viewUrl", id, control),
    account: (key?: string): Promise<{ ok: boolean; balanceEur?: number; error?: string; code?: string; status?: number }> =>
      ipcRenderer.invoke("cloud:account", key),
    onChanged: (cb: (list: CloudSessionState[]) => void) => on<CloudSessionState[]>("cloud:changed", cb),
    onEnded: (cb: (ev: CloudEnded) => void) => on<CloudEnded>("cloud:ended", cb),
  },
  /** The GPU driving this machine's display — its maker orders the editor's GPU model picker and
   *  backs the cross-vendor coherence warning. Detected once per app run. */
  hostGpu: (): Promise<HostGpu & { hardware?: HostHardware }> => ipcRenderer.invoke("host:gpu"),
  listVersions: (): Promise<VersionOption[]> => ipcRenderer.invoke("versions:list"),
  /** PRO rebuild revisions ("150.0.7871.114-r10", …), newest first. [] when unlicensed. */
  listRevisions: (): Promise<string[]> => ipcRenderer.invoke("versions:revisions"),
  // Subscribe to browser-download progress during a launch. Returns an unsubscribe fn.
  onDownloadProgress: (cb: (p: DownloadProgress) => void): (() => void) => {
    const handler = (_e: unknown, data: DownloadProgress) => cb(data);
    ipcRenderer.on("download:progress", handler);
    return () => ipcRenderer.removeListener("download:progress", handler);
  },
  settings: {
    get: (): Promise<Settings> => ipcRenderer.invoke("settings:get"),
    set: (s: Settings): Promise<Settings> => ipcRenderer.invoke("settings:set", s),
  },
  license: {
    check: (key?: string): Promise<LicenseStatus> => ipcRenderer.invoke("license:check", key),
    /** Sign in on clearcotelabs.com for the key (electron/devicelogin.ts); the key is saved, never returned. */
    loginStart: () => ipcRenderer.invoke("license:loginStart"),
    loginPoll: (id: string) => ipcRenderer.invoke("license:loginPoll", id),
  },
  cache: {
    list: (): Promise<CachedBuild[]> => ipcRenderer.invoke("cache:list"),
    remove: (tag: string): Promise<boolean> => ipcRenderer.invoke("cache:remove", tag),
  },
  update: {
    /** Newest release vs this build — asked on every app start. `force` asks even when update
     *  checks are turned off (the Settings button). Null when off or GitHub is unreachable. */
    check: (force?: boolean): Promise<UpdateInfo | null> => ipcRenderer.invoke("update:check", force),
    /** Download the matching asset and verify it against the release's SHA256SUMS. */
    download: (info: UpdateInfo): Promise<DownloadResult> => ipcRenderer.invoke("update:download", info),
    /** Open the verified installer, or reveal it in Explorer. The user does the installing. */
    run: (file: string): Promise<void> => ipcRenderer.invoke("update:run", file),
    reveal: (file: string): Promise<void> => ipcRenderer.invoke("update:reveal", file),
    openReleases: (url: string): Promise<void> => ipcRenderer.invoke("update:openReleases", url),
  },
  onUpdateProgress: (cb: (p: { pct: number; seenMB: number; totalMB: number }) => void): (() => void) => {
    const handler = (_e: unknown, data: { pct: number; seenMB: number; totalMB: number }) => cb(data);
    ipcRenderer.on("update:progress", handler);
    return () => ipcRenderer.removeListener("update:progress", handler);
  },
  resolveBinary: (): Promise<string | null> => ipcRenderer.invoke("resolveBinary"),
  pickBinary: (): Promise<string | null> => ipcRenderer.invoke("pickBinary"),
  geoCheck: (p: Profile): Promise<GeoResult> => ipcRenderer.invoke("geo:check", p),
  proxyCheck: (p: Profile, opts?: { udp?: boolean }): Promise<ProxyCheck> => ipcRenderer.invoke("proxy:check", p, opts),
  exportProfiles: (opts?: { includeSecrets?: boolean; ids?: string[] }): Promise<ExportResult> =>
    ipcRenderer.invoke("profiles:export", opts),
  importProfiles: (): Promise<ImportResult> => ipcRenderer.invoke("profiles:import"),
  migrateImport: (text: string, filename?: string): Promise<unknown> => ipcRenderer.invoke("migrate:import", text, filename),
  importCookies: (id: string, text: string): Promise<unknown> => ipcRenderer.invoke("cookies:import", id, text),
  fp: {
    import: (): Promise<FpImportResult> => ipcRenderer.invoke("fp:import"),
    library: (): Promise<FpListResult> => ipcRenderer.invoke("fp:library"),
    use: (lib: LibraryProfile): Promise<FpImportResult> => ipcRenderer.invoke("fp:use", lib),
    fullLibrary: {
      status: (): Promise<FullLibraryStatus> => ipcRenderer.invoke("fp:fullLibrary"),
      add: (): Promise<FullLibraryStatus & { ok: boolean; error?: string }> => ipcRenderer.invoke("fp:fullLibrary:add"),
      remove: (): Promise<FullLibraryStatus & { ok: boolean; error?: string }> => ipcRenderer.invoke("fp:fullLibrary:remove"),
    },
  },
};

contextBridge.exposeInMainWorld("clearcote", api);

export type ClearcoteApi = typeof api;
