// Offset map between a virtual archive as the game sees it and its stored copy
// (whole or segmented). Pure, zero dependencies.

/**
 * Map between an archive as the game sees it (virtual offsets, the original size)
 * and its stored copy. `segments`: [[virtualStart, length], ...] in file order,
 * stored back to back from offset 0; null or undefined means the copy is whole.
 */
export class OffsetMap {
  constructor(segments, size) {
    this.size = size;
    this.whole = !segments;
    const segs = segments || [[0, size]];
    this.v = new Float64Array(segs.length);
    this.len = new Float64Array(segs.length);
    this.s = new Float64Array(segs.length);
    let s = 0;
    let prevEnd = -1;
    segs.forEach(([v, len], i) => {
      if (!(len > 0) || v < prevEnd || v + len > size) throw new RangeError(`bad segment ${i}: [${v}, +${len}] in a ${size}-byte file`);
      this.v[i] = v; this.len[i] = len; this.s[i] = s;
      s += len; prevEnd = v + len;
    });
    this.storedSize = s;
  }

  _find(v) {
    let lo = 0;
    let hi = this.v.length - 1;
    let ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (this.v[mid] <= v) { ans = mid; lo = mid + 1; } else hi = mid - 1;
    }
    return ans;
  }

  span(v0, v1) {
    const pieces = [];
    if (v1 > this.size) v1 = this.size;
    if (v0 >= v1) return { s0: 0, s1: 0, pieces };
    let i = this._find(v0);
    if (i < 0) i = 0;
    for (; i < this.v.length && this.v[i] < v1; i++) {
      const a = Math.max(v0, this.v[i]);
      const b = Math.min(v1, this.v[i] + this.len[i]);
      if (b > a) pieces.push({ v0: a, v1: b, s0: this.s[i] + (a - this.v[i]) });
    }
    if (!pieces.length) return { s0: 0, s1: 0, pieces };
    const last = pieces[pieces.length - 1];
    return { s0: pieces[0].s0, s1: last.s0 + (last.v1 - last.v0), pieces };
  }

  covers(v0, v1) {
    if (v1 > this.size) v1 = this.size;
    if (v0 >= v1) return true;
    const i = this._find(v0);
    return i >= 0 && this.v[i] + this.len[i] >= v1;
  }
}

/**
 * The piece list of a split file from its compact form in the manifest (tools/make-site.mjs):
 * pieces { tag, digits, count } with chunkSize; every piece but the last is chunkSize bytes.
 */
export function pieceList(f) {
  const p = f.pieces;
  if (!p || !(p.count > 0) || !(f.chunkSize > 0)) return null;
  const out = new Array(p.count);
  for (let k = 0; k < p.count; k++) {
    out[k] = { path: `${f.path}.${p.tag}${String(k).padStart(p.digits, '0')}`, size: k < p.count - 1 ? f.chunkSize : f.storedSize - f.chunkSize * k };
  }
  return out;
}
