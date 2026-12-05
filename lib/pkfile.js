// Reader for MELTY BLOOD Act Cadenza's PKFileInfo (.p) archive tables.
//
// Format (verified against mbacPC.exe 0x431ddd..0x431f24):
//   0x00..0x0f  16-byte header starting with "PKFileInfo\0"
//   0x10..0x13  uint32 flags
//   0x14..0x17  uint32 entry count XOR 0xe3df59ac
//   0x18..      count entries of 0x48 (72) bytes each:
//                 +0x00..0x3e  63-byte filename XORed per byte c of entry i with ((i * c + 0x1a) * 3) & 0xff
//                 +0x3f        NUL padding
//                 +0x40..0x43  uint32 file offset from start of archive
//                 +0x44..0x47  uint32 file size XOR 0xe3df59ac

export const PK_HEADER_SIZE = 24;
export const PK_ENTRY_SIZE = 72;
const PK_MAGIC = [0x50, 0x4b, 0x46, 0x69, 0x6c, 0x65, 0x49, 0x6e, 0x66, 0x6f, 0x00]; // "PKFileInfo\0"
const PK_XOR = 0xe3df59ac;

/** Read and validate the 24-byte header; returns entry count or throws on mismatch. */
export function pkEntryCount(header) {
  if (header.length < PK_HEADER_SIZE) throw new Error('PKFileInfo header too short');
  for (let i = 0; i < PK_MAGIC.length; i++) {
    if (header[i] !== PK_MAGIC[i]) throw new Error('not a PKFileInfo archive');
  }
  const dv = new DataView(header.buffer, header.byteOffset, header.byteLength);
  return (dv.getUint32(20, true) ^ PK_XOR) >>> 0;
}

export const pkTableBytes = (count) => PK_HEADER_SIZE + count * PK_ENTRY_SIZE;
export const pkMaxCount = (fileSize) => Math.floor(Math.max(0, fileSize - PK_HEADER_SIZE) / PK_ENTRY_SIZE);

/** Decode the table bytes (length >= pkTableBytes(count)) into { count, entries: [{ name, offset, size }] }. */
export function decodePkTable(bytes) {
  const count = pkEntryCount(bytes);
  const need = pkTableBytes(count);
  if (bytes.length < need) throw new Error(`PKFileInfo table truncated (${bytes.length} of ${need} bytes)`);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const entries = [];
  const nameBuf = new Uint8Array(64);
  const dec = new TextDecoder('utf-8');
  for (let i = 0; i < count; i++) {
    const base = PK_HEADER_SIZE + i * PK_ENTRY_SIZE;
    let len = 0;
    for (let c = 0; c < 63; c++) {
      const b = bytes[base + c] ^ (((i * c + 0x1a) * 3) & 0xff);
      if (b === 0) break;
      nameBuf[len++] = b;
    }
    const name = dec.decode(nameBuf.subarray(0, len));
    const offset = dv.getUint32(base + 0x40, true);
    const size = (dv.getUint32(base + 0x44, true) ^ PK_XOR) >>> 0;
    entries.push({ name, offset, size });
  }
  return { count, entries };
}
