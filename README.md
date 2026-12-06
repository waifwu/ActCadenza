# MELTY BLOOD Act Cadenza Ver.B — Web Port

Playable browser port of **MELTY BLOOD Act Cadenza Version B** compiled to WebAssembly, packaged as a self-contained static site with zero backend required.

## Features

- **WebAssembly runtime** — auto-selects JSPI (`mbr-jspi.wasm`) with an Asyncify fallback (`mbr-asyncify.wasm`) for browsers without JSPI.
- **WebGL2 rendering** — sharpened Catmull-Rom upscaling (`upscale`, default), sharp bilinear (`sharp`), nearest-neighbor (`pixels`), and bilinear (`smooth`), plus 32-bit colour and textures by default.
- **Web Audio worklet** — low-latency audio mixer with recycled `Int16Array` buffers, live mute/unmute, and configurable latency.
- **Persistent browser saves** — `app.cfg`, `cfg.cfg`, survival rankings (`_Ranking.dat`), and `Replay/` folders persist in browser OPFS (`mbac/user/`), with `.zip` backup/restore in **Settings**.
- **English or Japanese UI & game text** — **Settings → Language / 言語**, or `?lang=ja` / `?lang=en`. With no saved choice, both the site interface (menus, sidebars, settings, guide, controls, music player, and phone controller) and the game text start in Japanese where the browser's first language is Japanese. In-game story, win quotes, character select, and text graphics come from the game's original files (already part of the game data, nothing extra is downloaded); a few menu lines held in the executable stay in English.
- **Phones & tablets** — automatic multi-touch layout (8-way sliding arcade D-pad or floating stick, `A / B / C / D` jewel buttons, Act Cadenza `A+B Dash`, `Q Quick`, and `B+C Heat` macro deck, landscape auto-fullscreen, PWA manifest).
- **Soundtrack player & Guide** — all 44 Ogg Vorbis BGM tracks streamed directly from `10.p` (`music.html`), plus a quick-reference guide (`guide.html`).

## Default Controls

| Action | Player 1 | Player 2 |
| --- | --- | --- |
| Move | `W` `A` `S` `D` | `T` `F` `G` `H` |
| Weak / Mid / Strong / Shield (`A` `B` `C` `D`) | `N` `M` `,` `.` | `Z` `X` `C` `V` |
| Quick Action (`Q`) / `A+D` shortcut (throw) | `J` / `K` | `1` / `2` |
| Menu confirm / back | `N` or `Enter` / `M` or `Backspace` | — |
| Pause / Resume | `Esc` (works in all modes, including VS and menus) | — |
| Full screen | `Alt+Enter` | — |

- **Remapping & Gamepads:** open **Controls** (`controls.html`) to rebind keyboard keys, assign USB/Bluetooth controllers to players (Gamepad API) and choose which controller button does what (by default buttons 1–8 are A, B, C, D, Q, A+D, A+B and A+B+C, and button 10, Start, is Pause). Act Cadenza's Options screen has no button configuration (the Windows release sets it in its Startup Menu, which this port does not show), so the page rearranges the buttons before the game reads them.
- **Mouse in menus:** optional and off by default; enable in **Settings → Mouse controls** or with `?mouse=1`.

## Pages

- `index.html` / `play.html` — Game page
- `controls.html` — Keyboard & controller setup
- `settings.html` — `app.cfg` video/speed options, browser scaling/audio, and save/replay zip export/import
- `guide.html` — Basics, Quick Action (`Q`), Magic Circuit & Heat, and game modes
- `music.html` — In-browser BGM player (pauses the game while open)

## Hosting & Bundle Layout

- Game files (`~1.14 GiB`) are split into `<= 256 KiB` block-aligned pieces (`.256kNNNN`) described by `data/bundle-manifest.json` and fetched as plain `HTTP 200` requests (no `Range` header dependency).
- `4,733` files total; largest file is `build/mbr-asyncify.wasm` (`5.31 MiB`), well within Cloudflare Pages' 20,000-file and 25 MiB-per-file limits.
- `_headers` sets `Cache-Control: public, max-age=31536000, immutable` on `/data/MBAC/*` while keeping `data/bundle-manifest.json` and `/build/*` revalidated across redeploys.
- Deploys directly on Cloudflare Pages (no build command; output directory `/`) or any static HTTPS/localhost host.
