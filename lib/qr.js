// Minimal, zero-dependency ISO/IEC 18004 QR Code SVG generator (Byte mode, ECC-L, versions 1-10).
// Supports URLs up to 271 UTF-8 bytes cleanly with all 8 mask patterns scored per spec.

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
})();

function gfMul(a, b) {
  return a && b ? GF_EXP[GF_LOG[a] + GF_LOG[b]] : 0;
}

function rsGenerator(degree) {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1);
    const root = GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], root);
    }
    poly = next;
  }
  return poly;
}

function rsRemainder(data, ecLen) {
  const gen = rsGenerator(ecLen);
  const rem = new Uint8Array(ecLen);
  for (let i = 0; i < data.length; i++) {
    const factor = data[i] ^ rem[0];
    rem.copyWithin(0, 1);
    rem[ecLen - 1] = 0;
    if (factor) {
      for (let j = 0; j < ecLen; j++) rem[j] ^= gfMul(gen[j + 1], factor);
    }
  }
  return rem;
}

// Version 1-10 ECC-L parameters: [dataCodewords, ecPerBlock, g1Blocks, g1Data, g2Blocks, g2Data, alignCenters]
const VERSIONS = [
  null,
  [19, 7, 1, 19, 0, 0, []],
  [34, 10, 1, 34, 0, 0, [6, 18]],
  [55, 15, 1, 55, 0, 0, [6, 22]],
  [80, 20, 1, 80, 0, 0, [6, 26]],
  [108, 26, 1, 108, 0, 0, [6, 30]],
  [136, 18, 2, 68, 0, 0, [6, 34]],
  [156, 20, 2, 78, 0, 0, [6, 22, 38]],
  [194, 24, 2, 97, 0, 0, [6, 24, 42]],
  [232, 30, 2, 116, 0, 0, [6, 26, 46]],
  [274, 18, 2, 68, 2, 69, [6, 28, 50]],
];

function chooseVersion(byteLen) {
  for (let v = 1; v < VERSIONS.length; v++) {
    const countBits = v <= 9 ? 8 : 16;
    const capBits = VERSIONS[v][0] * 8;
    if (4 + countBits + byteLen * 8 <= capBits) return v;
  }
  throw new RangeError(`QR payload too long (${byteLen} bytes)`);
}

function formatBits(mask) {
  // ECC level L = 01 (binary)
  const data = (0b01 << 3) | (mask & 7);
  let r = data << 10;
  for (let i = 14; i >= 10; i--) {
    if ((r >>> i) & 1) r ^= 0x537 << (i - 10);
  }
  return ((data << 10) | r) ^ 0x5412;
}

function versionBits(v) {
  let r = v << 12;
  for (let i = 17; i >= 12; i--) {
    if ((r >>> i) & 1) r ^= 0x1f25 << (i - 12);
  }
  return (v << 12) | r;
}

function encodeCodewords(bytes, v) {
  const [totalData, ecLen, g1n, g1d, g2n, g2d] = VERSIONS[v];
  const bits = [];
  const pushBits = (val, n) => { for (let i = n - 1; i >= 0; i--) bits.push((val >>> i) & 1); };
  pushBits(0b0100, 4); // Byte mode
  pushBits(bytes.length, v <= 9 ? 8 : 16);
  for (const b of bytes) pushBits(b, 8);
  const capBits = totalData * 8;
  const term = Math.min(4, capBits - bits.length);
  for (let i = 0; i < term; i++) bits.push(0);
  while (bits.length & 7) bits.push(0);
  const data = new Uint8Array(totalData);
  let pos = 0;
  for (let i = 0; i < bits.length; i += 8) {
    let b = 0;
    for (let k = 0; k < 8; k++) b = (b << 1) | bits[i + k];
    data[pos++] = b;
  }
  const pad = [0xec, 0x11];
  for (let p = 0; pos < totalData; p ^= 1) data[pos++] = pad[p];

  const blocks = [];
  let off = 0;
  for (let i = 0; i < g1n; i++) {
    const d = data.subarray(off, off + g1d);
    blocks.push({ d, e: rsRemainder(d, ecLen) });
    off += g1d;
  }
  for (let i = 0; i < g2n; i++) {
    const d = data.subarray(off, off + g2d);
    blocks.push({ d, e: rsRemainder(d, ecLen) });
    off += g2d;
  }

  const out = [];
  const maxD = Math.max(g1d, g2d);
  for (let i = 0; i < maxD; i++) {
    for (const b of blocks) if (i < b.d.length) out.push(b.d[i]);
  }
  for (let i = 0; i < ecLen; i++) {
    for (const b of blocks) out.push(b.e[i]);
  }
  return new Uint8Array(out);
}

const MASKS = [
  (r, c) => ((r + c) & 1) === 0,
  (r) => (r & 1) === 0,
  (_, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => (((r >> 1) + Math.floor(c / 3)) & 1) === 0,
  (r, c) => ((r * c) & 1) + ((r * c) % 3) === 0,
  (r, c) => ((((r * c) & 1) + ((r * c) % 3)) & 1) === 0,
  (r, c) => ((((r + c) & 1) + ((r * c) % 3)) & 1) === 0,
];

function penalty(m, n) {
  let score = 0;
  // Rule 1: runs of 5+
  for (let r = 0; r < n; r++) {
    let run = 1, last = m[r * n];
    for (let c = 1; c < n; c++) {
      const v = m[r * n + c];
      if (v === last) { run++; if (run === 5) score += 3; else if (run > 5) score += 1; }
      else { run = 1; last = v; }
    }
  }
  for (let c = 0; c < n; c++) {
    let run = 1, last = m[c];
    for (let r = 1; r < n; r++) {
      const v = m[r * n + c];
      if (v === last) { run++; if (run === 5) score += 3; else if (run > 5) score += 1; }
      else { run = 1; last = v; }
    }
  }
  // Rule 2: 2x2 blocks
  for (let r = 0; r < n - 1; r++) {
    for (let c = 0; c < n - 1; c++) {
      const v = m[r * n + c];
      if (v === m[r * n + c + 1] && v === m[(r + 1) * n + c] && v === m[(r + 1) * n + c + 1]) score += 3;
    }
  }
  // Rule 3: finder-like 1:1:3:1:1 patterns
  const matchPat = (get, len) => {
    for (let i = 0; i <= len - 11; i++) {
      const a = get(i), b = get(i + 1), c = get(i + 2), d = get(i + 3), e = get(i + 4),
        f = get(i + 5), g = get(i + 6), h = get(i + 7), j = get(i + 8), k = get(i + 9), l = get(i + 10);
      if ((a && !b && c && d && e && !f && g && !h && !j && !k && !l)
        || (!a && !b && !c && !d && e && !f && g && h && j && !k && l)) score += 40;
    }
  };
  for (let r = 0; r < n; r++) matchPat((c) => m[r * n + c], n);
  for (let c = 0; c < n; c++) matchPat((r) => m[r * n + c], n);
  // Rule 4: dark ratio
  let dark = 0;
  for (let i = 0; i < m.length; i++) if (m[i]) dark++;
  const pct = (dark * 100) / m.length;
  score += Math.floor(Math.abs(pct - 50) / 5) * 10;
  return score;
}

/** Encode a UTF-8 string into a QR matrix `{ size, modules }` (Uint8Array of 0/1). */
export function encodeQr(text) {
  const bytes = new TextEncoder().encode(String(text));
  const v = chooseVersion(bytes.length);
  const n = 17 + 4 * v;
  const codewords = encodeCodewords(bytes, v);

  const fn = new Uint8Array(n * n);
  const base = new Uint8Array(n * n);
  const setFn = (r, c, val) => {
    if (r < 0 || r >= n || c < 0 || c >= n) return;
    fn[r * n + c] = 1;
    base[r * n + c] = val ? 1 : 0;
  };

  // Finder patterns + 1-module separators
  const finder = (r0, c0) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const inside = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const dark = inside && (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4));
        setFn(r0 + dr, c0 + dc, dark);
      }
    }
  };
  finder(0, 0);
  finder(0, n - 7);
  finder(n - 7, 0);

  // Alignment patterns
  const centers = VERSIONS[v][6];
  for (const r of centers) {
    for (const c of centers) {
      if (fn[r * n + c]) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
          setFn(r + dr, c + dc, dark);
        }
      }
    }
  }

  // Timing patterns
  for (let i = 8; i < n - 8; i++) {
    setFn(6, i, (i & 1) === 0);
    setFn(i, 6, (i & 1) === 0);
  }

  // Reserve format info + dark module
  for (let i = 0; i <= 8; i++) {
    if (i !== 6) { setFn(8, i, 0); setFn(i, 8, 0); }
  }
  for (let i = 0; i < 8; i++) setFn(8, n - 1 - i, 0);
  for (let i = 0; i < 7; i++) setFn(n - 1 - i, 8, 0);
  setFn(n - 8, 8, 1);

  // Version info (v >= 7)
  if (v >= 7) {
    const vb = versionBits(v);
    for (let i = 0; i < 18; i++) {
      const bit = (vb >>> i) & 1;
      const a = Math.floor(i / 3), b = n - 11 + (i % 3);
      setFn(a, b, bit);
      setFn(b, a, bit);
    }
  }

  // Place data bits
  let bitIdx = 0;
  const totalBits = codewords.length * 8;
  let upward = true;
  for (let col = n - 1; col > 0; col -= 2) {
    if (col === 6) col--;
    for (let step = 0; step < n; step++) {
      const r = upward ? n - 1 - step : step;
      for (let dc = 0; dc < 2; dc++) {
        const c = col - dc;
        if (fn[r * n + c]) continue;
        let bit = 0;
        if (bitIdx < totalBits) {
          bit = (codewords[bitIdx >> 3] >>> (7 - (bitIdx & 7))) & 1;
          bitIdx++;
        }
        base[r * n + c] = bit;
      }
    }
    upward = !upward;
  }

  // Evaluate all 8 masks
  let best = null, bestScore = Infinity;
  for (let mask = 0; mask < 8; mask++) {
    const m = base.slice();
    const fnMask = MASKS[mask];
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        if (!fn[r * n + c] && fnMask(r, c)) m[r * n + c] ^= 1;
      }
    }
    const fb = formatBits(mask);
    const bit = (k) => (fb >>> k) & 1;
    // Copy 1 around top-left finder
    for (let i = 0; i <= 5; i++) m[8 * n + i] = bit(14 - i);
    m[8 * n + 7] = bit(8);
    m[8 * n + 8] = bit(7);
    m[7 * n + 8] = bit(6);
    for (let i = 0; i <= 5; i++) m[(5 - i) * n + 8] = bit(5 - i);
    // Copy 2 (bottom-left + top-right)
    for (let i = 0; i < 7; i++) m[(n - 1 - i) * n + 8] = bit(14 - i);
    for (let i = 0; i < 8; i++) m[8 * n + (n - 8 + i)] = bit(7 - i);

    const sc = penalty(m, n);
    if (sc < bestScore) { bestScore = sc; best = m; }
  }
  return { size: n, modules: best };
}

/** Render a crisp scannable QR code as an SVG string (4-module quiet zone). */
export function qrSvg(text, { margin = 4, dark = '#061024', light = '#ffffff', label = 'QR code' } = {}) {
  const { size, modules } = encodeQr(text);
  const full = size + margin * 2;
  let d = '';
  for (let r = 0; r < size; r++) {
    let c = 0;
    while (c < size) {
      if (!modules[r * size + c]) { c++; continue; }
      const start = c;
      while (c < size && modules[r * size + c]) c++;
      d += `M${start + margin},${r + margin}h${c - start}v1h-${c - start}z`;
    }
  }
  const safeLabel = String(label).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${full} ${full}" role="img" aria-label="${safeLabel}" shape-rendering="crispEdges">`
    + `<rect width="${full}" height="${full}" fill="${light}"/>`
    + `<path d="${d}" fill="${dark}"/></svg>`;
}
