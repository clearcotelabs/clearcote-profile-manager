# Team space: sync between teammates without a Clearcote server

How `electron/team/` works. Not built: an S3-compatible bucket beside the folder (it would be a second `Space`),
shared templates and tasks, and a page with the team's activity.

## Goal

A team shares profiles (settings, logins, who is using what) through a folder they already own: Dropbox,
OneDrive, Google Drive, Syncthing, a network drive. Clearcote hosts nothing and can read nothing.

Not a goal: roles or launch-only members (whoever holds the team key can read everything, and no server is
there to say otherwise), and editing one profile together in real time.

## Rule that makes a synced folder safe

**No file is ever written twice, and no two people ever write the same file name.** Every change is a new
file whose name carries a revision and the writer's member id. Sync tools then never see two versions of
one path, so they never create "conflicted copy" files, and a half-synced state is simply "the newest
file has not arrived yet".

## Folder layout

```
<team folder>/
  team.json                                 plain: format, team id, epoch; the team's name, sealed (= key check)
  e1/                                       everything below is sealed with the epoch's team key
    members/<member>.bin                    name, joined at
    profiles/<opaque>/<rev>-<member>.bin    settings, or "deleted": one file per saved revision
    fingerprints/<opaque>.bin               captured fingerprints a shared profile refers to
    state/<opaque>/<rev>-<member>.bin       the logins a closed browser left: who, when, which sites, which blob
    blobs/<random>.bin                      the logins themselves
    presence/<member>/<n>.bin               what a member has open, and what they closed when
```

After a new invite code the team is `team-2.json` and `e2/`. The highest number counts.

A folder that already has other things in it gets one subfolder, `Clearcote team`. `<opaque>` is an HMAC of
the profile id under the team key, because an id contains the profile's name.

## Revisions

Each revision carries what its writer had seen: `{member: highest rev}`, a version vector. A revision that
another one has seen is superseded. More than one left over means people changed the profile without seeing
each other; a timestamp or a plain counter would let the one who was offline silently win or lose.

- **Two current versions:** no computer touches its own copy, and the window asks which one to keep. The
  answer is a new revision that has seen them all. The same change made twice is no conflict.
- **Deleting** is a revision too. An edit made without having seen the delete wins over it.
- **A profile a teammate deletes** goes to the trash here, unless its browser was ever opened here: then it
  stays as a personal profile, because what that browser holds may exist nowhere else.
- **Files that are missing or do not open** mean "not arrived yet", never "deleted". Without `team.json` a
  pass does nothing at all.
- Superseded revisions beyond the newest 5 (logins: 1) are removed by whoever writes the next one.

## Encryption

- Team key: 32 random bytes, made on the creator's PC.
- Each file: AES-256-GCM, random 12-byte nonce, layout `"CCT1" | nonce | tag | ciphertext`. The file's relative
  path is the additional authenticated data, so a file moved or renamed inside the folder fails to open
  instead of being read as something else.
- `team.json` holds the team's name sealed with the key, so a wrong invite says so instead of showing an
  empty team.
- On each PC the key is kept with Electron `safeStorage` (DPAPI / Keychain), never in `settings.json` in
  the clear. Where Linux has no key store it is in a file only that account can read, and the window says so.
  The helper has no team channels at all, so a web page can neither join a team nor read its key. Edits made
  in the web version of a shared profile are picked up by the desktop app; deleting or launching one there is
  refused.

## What is shared and what stays local

The local store stays the working copy, so the app works with the folder offline. A profile is either
personal or shared.

| Shared (in the settings revision) | Stays on this PC |
|---|---|
| Everything that defines the identity: seed, persona, proxy, start page, notes, tags, group, task values, `encryptionKey` | `userDataDir`, `lastGeo`, `lastLaunchedAt`, which logins are in place here |

Switches that run a program or touch files (`electron/riskyargs.ts`, the helper's list) are neither sent nor
accepted: a teammate must not be able to start a program here. Extensions travel as ids; each computer needs
the extension installed itself.

## Logins

Cookies (those that outlive a restart), `Default/Local Storage` and `Default/IndexedDB`. A profile with
`teamLogins: false` keeps them on each computer.

**Why cookies go over DevTools.** The cookie database is sealed with a key of the computer. A build that takes
`--profile-encryption-key` could share the file, but not every build does, and cookies that are there already
would have to be written again. Every build has `Storage.getCookies` and `Storage.setCookies`, over the same
pipe a launch already uses: no port, and nothing a page can see. The pipe stays open while the browser runs.

**While it runs**, the cookies are read when a tab opens, navigates or closes, every 5 seconds, and once more
before the app stops the browser. A person closing the window tells no one, so the last reading counts: a
cookie set in the last moment before that can be missed.

**When it has closed**, cookies and the two folders are packed (`logins.ts`), sealed, and put in
`team-outbox/` on this disk. The next pass sends them, so a crash, a full quit or an unplugged folder loses
nothing. Over 200 MB unpacked IndexedDB is left out, then localStorage, and the window says so.

**At a launch** the app first syncs (10 seconds at most). When the team's newest logins are not the ones in
place here, the folders are replaced before the browser starts, and the cookies before its first page loads:
replaced, not merged, so signed out there is signed out here. When they were announced but have not arrived,
the launch says so, and can go on with the older ones. A browser that stops before the cookies are in sends
nothing.

**An archive comes from a teammate, so it is not trusted:** paths can only land in the two folders, sizes have
to add up, and what it unpacks to is capped.

**Open in two places:** two current versions, as with settings. Both are kept, and the next launch waits until
someone has chosen. Cookie jars are never merged.

## Who has it open

While a browser runs, its member writes a new small file about once a minute, and removes the one before. It
counts for 4 minutes after it was seen to change **on this PC**, so two computers' clocks need not agree.
Only right after the app starts is the file's own time used.

This asks, it does not lock: a slow sync can let two people in. Then both windows say so as soon as it
shows, and the logins are kept apart as above.

## A new invite code

A new key and epoch. Everything current is sealed again into `e<n+1>/` under the same revisions, then
`team-<n+1>.json` is written, then the old folder is removed. It refuses while any file has not arrived, so
nothing is dropped unseen. Cut short before the head file, the old team simply goes on.

The others see a higher epoch and are asked for the code. They keep their member id and what they have; what
they sent under the old key too late to be carried over is sent again.

It does not undo what someone has already read. The window says to stop sharing the folder first, and to
change the proxy logins and passwords that person saw.

## Code

```
electron/team/
  seal.ts      seal/open, invite codes, opaque names                  (pure)
  revs.ts      version vectors, what is current, what can go          (pure)
  content.ts   what of a profile is shared, what differs              (pure)
  logins.ts    the login archive, and the two folders it is made of
  space.ts     the folder: list / read / create / remove
  local.ts     this computer's profiles, state and outbox
  sync.ts      TeamSync: the passes, launches, presence, conflicts, invite codes
```

`launcher.ts` asks `TeamSync.begin()` before every launch, from the window or a task. `TeamSync` takes its
folder and its local store as parameters, so `tests/team.sync.test.ts` runs several computers over one
in-memory folder that delivers late.

## Not tested

- The real sync tools: Dropbox, OneDrive (Files On-Demand placeholders), Google Drive, Syncthing.
- Between operating systems. Cookies do not depend on one; localStorage and IndexedDB are LevelDB files,
  which should not either.
- Very large IndexedDB: an archive is sent whole after every close, so a heavy site costs upload each time.
