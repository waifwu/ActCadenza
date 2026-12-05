// The manifest of files the port needs, and the pure checks against it.
//
// Sizes and SHA-256 values were taken with `shasum -a 256` from one install of
// MELTY BLOOD Act Cadenza Ver.B (PC), Ver.1.03A with the mirror moon English patch
// v1.1, on 2026-12-04; they are facts about the files, not their contents.
//
// Hash policy:
//  - mbacPC.exe: `required`. The recompiled code is generated from exactly this
//    file, so any other exe is unusable. A mismatch is an error.
//  - archives and the movie: `advisory`. Their hashes come from a single copy, so
//    a mismatch at the exact size is a warning (the file is kept and usable, but
//    differs from the reference copy). The archives are stored whole: this game's
//    `.p` files do not have the table lib/pfile.js reads (it is ReACT's), so there
//    is no table self-check and nothing is trimmed (no entry has `kind: 'p'` or
//    `lookup`).
//  - comap.dat: `none`. It is the registration made on the player's own computer
//    and differs from install to install; only its size is checked here. Whether
//    it fits is decided by the game itself (recompiler/README.md, "Registration").
//
// The hash is computed while the file is copied (lib/sha256.js), so it costs
// CPU (about 180 MB/s in V8) but no extra I/O.

export const MANIFEST_VERSION = 1;

/** OPFS directory names. The imported tree is never written by the file-access module. */
export const GAME_DIR = 'game';
export const USER_DIR = 'user';
export const STATE_FILE = 'import-state.json';

/** The one folder under game/ (and user/), mounted as the game folder (lib/paths.js). */
export const GAME_FOLDER = 'MBAC';

const f = (name, size, sha256, extra = {}) => ({ dir: GAME_FOLDER, name, size, sha256, ...extra });

// What the game opens from its folder: the eight archives, the registration and, through
// DirectShow, the opening movie. cfg.cfg, app.cfg and _Ranking.dat are the game's own
// settings and records; it writes them itself (user area) and they are not imported.
export const MANIFEST = Object.freeze([
  f('mbacPC.exe', 876544, '7a0a30ee9a3a7c9f0b26809e274d256a3a5ba91683930ad3ba2077f1da1f70f7',
    { kind: 'exe', hashPolicy: 'required', note: 'Ver.1.03A with the English patch v1.1' }),
  f('00.p', 94888244, '83cdbc8e6ea3173f955db8b2ffbde21f2a381a28a2bc491838e83ddce08a1655', { kind: 'archive' }),
  f('01.p', 42625493, '324ff02688b1088f6b5211deb2a4e65297a12aaf2ab403a8add770286a306376', { kind: 'archive' }),
  f('02.p', 460825786, 'bf47507af39b71399e4019ec9fdc4c3d229a49dd4de5ba6cc43f1b6ba6ba2cb8', { kind: 'archive' }),
  f('03.p', 3665421, 'c6e00951da987e1f277038e0777ce46440be814b0e43dd8b82b3884b3ef5f73e', { kind: 'archive' }),
  f('04.p', 43958671, '063b026070869b0d72fdb2ebe64baf71ed409636a4eea2b07fca1759ba00e242', { kind: 'archive' }),
  f('05.p', 459705930, '1e13fdfe233d146ee323a565f820930fd7f2e5d3e2dacd4660a55a0f9f0e8d38', { kind: 'archive' }),
  f('06.p', 44754970, '8bbe318e09e0a2fdadd9bd4cb5866bc22d4ca2b6b6974e1c6c9c53f95df06cc2', { kind: 'archive' }),
  f('10.p', 32763399, '25e3e7a1c96a15947b2023f838cf9c4f28e01ea442c413d011d4d33f9ad701db', { kind: 'archive' }),
  f('MBAC_OP.mpg', 43743236, '71d12e8c4737df67f5765a7011613cc12ef2e1cd8f1fccb905a8c8b2226bb4f0', { kind: 'movie' }),
  f('comap.dat', 1028, null, { kind: 'registration', hashPolicy: 'none', note: 'made by the registration on your own computer' }),
].map((e) => Object.freeze({ hashPolicy: 'advisory', ...e })));

export const MANIFEST_TOTAL_BYTES = MANIFEST.reduce((s, e) => s + e.size, 0); // 1,227,808,722

/** "MBAC/mbacPC.exe" */
export const entryKey = (e) => `${e.dir}/${e.name}`;

const lc = (s) => s.toLowerCase();

/**
 * Match picked files to manifest entries by file name, case-insensitively
 * (folder structure is ignored: every required name is unique).
 *
 * candidates: [{ name, size, path, ref }]  (ref is opaque: a File or handle)
 * Returns {
 *   matches: [{ entry, candidate|null, rejected:[{candidate, reason}] }]  one per manifest entry
 *   ignored: number of picked files that are not in the manifest
 * }
 * When several files share a name, the one with the manifest size wins; the
 * others are listed in `rejected` with the reason. When none has the right
 * size, the match is null and every candidate is rejected ("expected X bytes,
 * found Y").
 */
export function matchCandidates(manifest, candidates) {
  const byName = new Map();
  for (const e of manifest) byName.set(lc(e.name), { entry: e, list: [] });
  let ignored = 0;
  for (const c of candidates) {
    const slot = byName.get(lc(c.name));
    if (slot) slot.list.push(c); else ignored++;
  }
  const matches = [];
  for (const { entry, list } of byName.values()) {
    let chosen = null;
    const rejected = [];
    for (const c of list) {
      if (!chosen && c.size === entry.size) { chosen = c; continue; }
      rejected.push({
        candidate: c,
        reason: c.size === entry.size
          ? `duplicate of ${chosen.path} (same size); the first one found is used`
          : `wrong size: expected ${fmtBytes(entry.size)}, found ${fmtBytes(c.size)}`,
      });
    }
    matches.push({ entry, candidate: chosen, rejected });
  }
  return { matches, ignored };
}

/**
 * Judge one imported file. `found`: { size, sha256?, pcheck? } where pcheck is
 * the lib/pfile.js checkPTable/checkPArchive result.
 * Returns { status: 'ok'|'warning'|'error', problems:[{ check, expected, found, severity }] }.
 */
export function verifyEntry(entry, found) {
  const problems = [];
  const add = (check, expected, got, severity = 'error') => problems.push({ check, expected, found: got, severity });
  if (found.size !== entry.size) add('size', fmtBytes(entry.size), fmtBytes(found.size));
  if (entry.hashPolicy !== 'none' && found.sha256 !== undefined && found.sha256 !== null && found.sha256 !== entry.sha256) {
    add('sha256', entry.sha256, found.sha256, entry.hashPolicy === 'required' ? 'error' : 'warning');
  }
  if (entry.kind === 'p') {
    const pc = found.pcheck;
    if (!pc) add('archive table', 'self-check run', 'not checked');
    else {
      for (const msg of pc.errors) add('archive table', 'valid table ending at end of file', msg);
      if (pc.ok && entry.entries !== undefined && pc.count !== entry.entries) {
        add('archive entries', String(entry.entries), String(pc.count), 'warning');
      }
    }
  }
  const status = problems.some((p) => p.severity === 'error') ? 'error' : problems.length ? 'warning' : 'ok';
  return { status, problems };
}

/**
 * Compare what is stored in OPFS with the manifest.
 * stored: [{ dir, name, size }] for every file under game/ (dir is the folder name).
 * Returns { missing:[entry], extra:[{dir,name,size}], present:[{entry, stored}] }.
 * Names compare case-insensitively.
 */
export function diffStored(manifest, stored) {
  const want = new Map(manifest.map((e) => [lc(entryKey(e)), e]));
  const present = [];
  const extra = [];
  const seen = new Set();
  for (const s of stored) {
    const k = lc(`${s.dir}/${s.name}`);
    const e = want.get(k);
    if (e && !seen.has(k)) { present.push({ entry: e, stored: s }); seen.add(k); } else extra.push(s);
  }
  const missing = manifest.filter((e) => !seen.has(lc(entryKey(e))));
  return { missing, extra, present };
}

export function fmtBytes(n) {
  if (typeof n !== 'number' || !Number.isFinite(n)) return String(n);
  const s = n.toLocaleString('en-US');
  if (n < 1024 * 1024) return `${s} B`;
  return `${s} B (${(n / 1048576).toFixed(1)} MiB)`;
}
