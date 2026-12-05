// MELTY BLOOD Act Cadenza's 24-byte app.cfg (loaded to 0x7b8510 in mbacPC.exe):
//   +0x00  uint32   screenMode         0 = windowed, 1 = full screen (dialog 101: 1002 / 1001)
//   +0x04  uint32   colorDepth         16 or 32 (dialog 101: 1003 / 1004, display mode)
//   +0x08  uint32   textureColorDepth  16 or 32 (dialog 106: 1040 / 1041)
//   +0x0c  float32  frameRate          30.0..180.0, default 60.0 (dialog 106: 1058)
//   +0x10  uint32   reserved           0
//   +0x14  uint32   flags              bit 0: Increase CPU priority (1053)
//                                      bit 1: Disable FPS counter in title bar (1054)
//                                      bit 2: Disable pre-loading of battle data (1055)

export const APP_CFG_SIZE = 24;
export const CFG_SIZE = 4100;

export const FLAG_CPU_PRIORITY = 1;
export const FLAG_NO_FPS_TITLE = 2;
export const FLAG_NO_PRELOAD = 4;

export const PORT_START_APP_CFG = Object.freeze({
  screenMode: 'windowed',
  colorDepth: 32,
  textureColorDepth: 32,
  frameRate: 60,
  cpuPriority: false,
  noFpsTitle: false,
  noPreload: false,
});

const clampRate = (v) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return 60;
  return Math.min(180, Math.max(30, n));
};

export function parseAppCfg(bytes) {
  if (!bytes || bytes.length !== APP_CFG_SIZE) {
    throw new Error(`app.cfg is ${bytes ? bytes.length : 0} bytes, expected ${APP_CFG_SIZE}`);
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const screen = dv.getUint32(0, true);
  const depth = dv.getUint32(4, true);
  const texDepth = dv.getUint32(8, true);
  const rate = dv.getFloat32(12, true);
  const reserved = dv.getUint32(16, true);
  const flags = dv.getUint32(20, true);
  return {
    screenMode: screen ? 'fullscreen' : 'windowed',
    colorDepth: depth === 16 ? 16 : 32,
    textureColorDepth: texDepth === 16 ? 16 : 32,
    frameRate: Math.round(clampRate(rate) * 100) / 100,
    cpuPriority: !!(flags & FLAG_CPU_PRIORITY),
    noFpsTitle: !!(flags & FLAG_NO_FPS_TITLE),
    noPreload: !!(flags & FLAG_NO_PRELOAD),
    reserved,
    rawFlags: flags,
  };
}

export function buildAppCfg(cfg = {}, base = null) {
  const s = { ...PORT_START_APP_CFG, ...cfg };
  const out = new Uint8Array(APP_CFG_SIZE);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, s.screenMode === 'fullscreen' ? 1 : 0, true);
  dv.setUint32(4, s.colorDepth === 16 ? 16 : 32, true);
  dv.setUint32(8, s.textureColorDepth === 16 ? 16 : 32, true);
  dv.setFloat32(12, clampRate(s.frameRate), true);
  dv.setUint32(16, base ? base.reserved : 0, true);
  let flags = base ? (base.rawFlags & ~7) : 0;
  if (s.cpuPriority) flags |= FLAG_CPU_PRIORITY;
  if (s.noFpsTitle) flags |= FLAG_NO_FPS_TITLE;
  if (s.noPreload) flags |= FLAG_NO_PRELOAD;
  dv.setUint32(20, flags >>> 0, true);
  return out;
}

export const portStartAppCfg = () => buildAppCfg(PORT_START_APP_CFG);
