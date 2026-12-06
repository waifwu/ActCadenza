// The language of the game's own text (Settings: Game text; ?lang=en|ja).
//
// The game files are the Japanese game with the mirror moon English release on top of it:
// 00.p-05.p and 10.p are the Japanese disc's archives unchanged, and 06.p, which the game looks
// a name up in first, holds the English pictures, scripts, font and win messages under the names
// of the Japanese ones (and the win voices under other numbers, to fit the English win messages).
// So Japanese needs no other files. It is the same game with those entries of 06.p out of the
// way: in 06.p's table as the game reads it, their names are replaced by names the game never
// asks for, and its lookups go on to the originals. Nothing that is stored changes; the patched
// table is handed to the file layer (GameFs.overlay) and shown in place of the real one.
//
// 06.p is not only a translation, though. It also carries the game's later data, so only what is
// text is put out of the way (isEnglishText):
//  - every entry of HIDDEN_TYPES: pictures with lettering, win messages, the font, win voices;
//  - of the .txt files, only the story scenes' scripts (STORY_SCRIPT);
// and only where an original archive has the name too. What stays, in both languages:
//  - the entries only 06.p has (win voices under new numbers, the Survival pictures);
//  - the engine's own .txt tables. VECTOR.TXT is how a hit throws a character and for how long;
//    06.p's differs from the disc's in play ("99 KOダウン": 20 where the disc has 999). BGM.TXT
//    is the music list (the same in both today);
//  - the 24 *_C.CT files and G_CHAOS.DAT: twelve of the .CT files differ from the disc's in
//    three bytes, and with the disc's copy a life bar was drawn differently.
// So nothing that decides how the game plays comes from a different file in Japanese, which is
// what a replay saved in one language needs to fit the other.
// Text that the executable itself holds (some menu lines) stays as it is.

import { PK_HEADER_SIZE, PK_ENTRY_SIZE, pkEntryCount, pkTableBytes, pkMaxCount, decodePkTable } from './pkfile.js';

export const LANGUAGES = Object.freeze(['en', 'ja']);
/** The archive that holds the English release's files. */
export const ENGLISH_ARCHIVE = '06.p';
/**
 * The archives a lookup goes on to when 06.p does not have the name. 10.p (the music, 00.OGG..)
 * is left out: it shares no name with 06.p, so nothing of 06.p could fall through to it.
 */
export const ORIGINAL_ARCHIVES = Object.freeze(['00.p', '01.p', '02.p', '03.p', '04.p', '05.p']);
/** Pictures, win messages, the font, win voices: text in every entry. */
export const HIDDEN_TYPES = Object.freeze(['ex3', 'wmt', 'fnt', 'ogg']);
/**
 * A story scene's script, by the names the game builds for .\story\battle: NAME_START.TXT,
 * NAME_ENDING.TXT, NAMEnn.TXT. Every other .txt is a table of the engine's and stays.
 */
export const STORY_SCRIPT = /(?:_START|_ENDING|\d\d)\.TXT$/;

const NAME_LEN = 63;
const fold = (name) => name.toUpperCase(); // the game compares names without regard to ASCII case
const typeOf = (name) => { const i = name.lastIndexOf('.'); return i < 0 ? '' : name.slice(i + 1).toLowerCase(); };

/** Whether an entry of 06.p by this name is English text (and not data the game plays by). */
export function isEnglishText(name) {
  const type = typeOf(name);
  return HIDDEN_TYPES.includes(type) || (type === 'txt' && STORY_SCRIPT.test(fold(name)));
}

/** The name entry `index` gets: nothing the game asks for starts with '~'. */
const hiddenName = (index) => `~HID${String(index).padStart(4, '0')}.ZZZ`;

/**
 * 06.p's table for Japanese. `table`: the real header and table bytes; `originals`: the decoded
 * tables ({ entries: [{ name }] }) of the other archives. Returns { bytes, hidden, count }, where
 * bytes is a copy of `table` that differs only in the names of the `hidden` entries.
 */
export function japaneseTable(table, originals) {
  const { count, entries } = decodePkTable(table);
  const have = new Set();
  for (const t of originals) for (const e of t.entries) have.add(fold(e.name));
  const bytes = table.slice(0, pkTableBytes(count));
  let hidden = 0;
  entries.forEach((e, i) => {
    if (!isEnglishText(e.name) || !have.has(fold(e.name))) return;
    const name = hiddenName(i);
    const base = PK_HEADER_SIZE + i * PK_ENTRY_SIZE;
    for (let c = 0; c < NAME_LEN; c++) {
      bytes[base + c] = (c < name.length ? name.charCodeAt(c) : 0) ^ (((i * c + 0x1a) * 3) & 0xff);
    }
    hidden++;
  });
  return { bytes, hidden, count };
}

async function readTable(fs, path) {
  const size = fs.size(path);
  const count = pkEntryCount(await fs.readAt(path, 0, PK_HEADER_SIZE));
  if (count > pkMaxCount(size)) throw new Error(`${path}: the table does not fit the file`);
  const bytes = await fs.readAt(path, 0, pkTableBytes(count));
  if (bytes.length !== pkTableBytes(count)) throw new Error(`${path}: the table could not be read whole`);
  return bytes;
}

/**
 * Put the English entries of 06.p out of the game's way, before the game starts. `dir` is the
 * game folder's path as the game names it. Throws, with nothing changed, when a table cannot be
 * read or nothing would be hidden (06.p is not the English release's): the caller then goes on
 * in English.
 */
export async function applyJapanese(fs, dir) {
  const path = (name) => `${dir}\\${name}`;
  const [table, ...others] = await Promise.all([ENGLISH_ARCHIVE, ...ORIGINAL_ARCHIVES].map((n) => readTable(fs, path(n))));
  const r = japaneseTable(table, others.map(decodePkTable));
  if (!r.hidden) throw new Error(`${ENGLISH_ARCHIVE} has no entry that an original archive has too`);
  fs.overlay(path(ENGLISH_ARCHIVE), 0, r.bytes);
  return { hidden: r.hidden, count: r.count };
}
