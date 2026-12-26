<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/banner-dark.svg">
  <img src="assets/banner-light.svg" alt="loupe: see every image in your Claude Code session, full screen and zoomable, in your terminal" width="100%">
</picture>

**Thumbnails in the transcript, and a full-screen viewer with real-pixel zoom and pan — without leaving the terminal.**

<p>
  <a href="#install"><img src="https://img.shields.io/badge/Claude%20Code-mod-d97757?style=flat-square" alt="Claude Code mod"></a>
  <a href="https://herdr.dev"><img src="https://img.shields.io/badge/herdr-full%20screen-F2B84B?style=flat-square" alt="Full screen in herdr"></a>
  <img src="https://img.shields.io/badge/macOS-sips-555555?style=flat-square&logo=apple&logoColor=white" alt="macOS">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue?style=flat-square" alt="License: MIT"></a>
</p>

[Features](#features) · [Quick start](#quick-start) · [Install](#install) · [Keys & mouse](#keys--mouse) · [How it works](#how-it-works) · [Development](#development)

</div>

---

<div align="center">
  <a href="docs/gifs/tour.mp4">
    <img src="docs/gifs/tour.webp" alt="loupe in 18 seconds: Claude reads a colour specimen sheet and a dusk landscape, and both show up as thumbnails under the Read row; /loupe opens the newest one full screen in a zoomed herdr pane; h steps back to the specimen sheet; i, i zoom it to 3× until the swatch labels are sharp; d pans right; q closes the viewer and the Claude session is back" width="900" />
  </a>
  <br/>
  <sub>▶ <a href="docs/gifs/tour.mp4">Watch the tour as a video</a></sub>
</div>

## Why loupe

Screenshots, mockups and charts pass through a Claude Code session all the time, but the transcript only shows `[Image #1]`. loupe draws them where they appear, and opens any of them large enough to read the small print.

## Features

<table>
<tr>
<td width="42%" valign="middle">

### Thumbnails, then full screen

Images Claude reads with `Read`, puts in a reply as `![](/path/shot.png)`, or gets back from MCP tools show up as **thumbnails** under the row that produced them. Inside [herdr](https://herdr.dev), **`/loupe`** opens them in a herdr pane **zoomed over the whole window**; `q` closes it and you are back in the session.

</td>
<td><img src="docs/gifs/open.webp" alt="A Claude Code session with two thumbnails under the Read row; /loupe opens the newest image full screen, h steps to the other one, q closes the viewer and the session is back" /></td>
</tr>
<tr>
<td width="42%" valign="middle">

### Real-pixel zoom

**1×, 2×, 3×, 4×, 6×, 8×.** Each level is **part of the original image** drawn at full size, not an upscaled thumbnail, so 8-pixel labels become readable. `i` / `o` step, `0` fits the whole image; the **wheel** zooms about the pointer.

</td>
<td><img src="docs/gifs/zoom.webp" alt="The colour specimen sheet at fit; i zooms to 2×, 3× and 4× until the swatch names and hex codes are sharp; 0 fits the whole sheet again" /></td>
</tr>
<tr>
<td width="42%" valign="middle">

### Pan around

**`w` `a` `s` `d`** move half of what is visible, and a **left drag** pans with the mouse. The view stops at the image's edges.

</td>
<td><img src="docs/gifs/pan.webp" alt="The specimen sheet at 3×; d, s, a, a, w, d walk the view right, down, left, up and back to where it started" /></td>
</tr>
<tr>
<td width="42%" valign="middle">

### The whole session

**`h` / `l`** step through **every image of the session**; the zoom resets on each one. **`z`** toggles 2× at the centre, a **double-click** at the point you clicked. The status bar shows where you are, e.g. `2/2 · 1× · dusk.png`, and its **buttons** do the same with the mouse.

</td>
<td><img src="docs/gifs/browse.webp" alt="The specimen sheet; i zooms to 2×; l steps to the dusk landscape at fit; z toggles 2× and back; h returns to the specimen sheet at fit" /></td>
</tr>
</table>

Converted files and crops live in `$TMPDIR/claude-loupe`; files older than a day are **pruned at session start**.

<details>
<summary>Still screenshots: fit and 3×</summary>

<br>

![loupe-view in a zoomed herdr pane: a colour specimen sheet fitted to the window, with the status bar of buttons and key hints](docs/screenshots/fit.png)

<p align="center">
  <img src="docs/screenshots/zoom-3x.png" alt="The same sheet at 3×: the 8-pixel swatch labels are now sharp and readable" width="100%">
  <br><sub>Fit, then <code>i</code> <code>i</code>: 3×, drawn from the pixels of the original, not an upscaled thumbnail.</sub>
</p>

</details>

## Quick start

1. [Install](#install) and start a new Claude Code session.
2. Ask Claude to look at a screenshot: a thumbnail appears.
3. Press `⤢ view #n` under it: a preview pane opens on the right. Inside herdr, press `f` (`⛶ full`) there, or run `/loupe`, for the full-screen viewer; zoom with `i` or the wheel. `q` closes it; a preview pane you opened is still there.

## Requirements

- **Claude Code** with mods (plugins with a hooks module) enabled.
- **A terminal that draws kitty graphics**, such as [herdr](https://herdr.dev) or kitty.
- **macOS**: conversion, and cropping in the preview pane, use the built-in `sips`.
- `CLAUDE_CODE_FORCE_TERMINAL_IMAGES=1`, so Claude Code draws images even when it cannot detect support.
- Optional: **herdr**, for the full-window viewer. Nothing else to install: `bin/loupe-view` is a script for the `perl` that comes with macOS.

## Install

```sh
git clone https://github.com/ggwhite/loupe.git ~/src/loupe
```

In `~/.claude/settings.json` (`CLAUDE_CODE_PLUGIN_DIRS` is colon-separated, so append to what is there):

```json
{
  "env": {
    "CLAUDE_CODE_PLUGIN_DIRS": "/path/to/other-mod:/Users/you/src/loupe",
    "CLAUDE_CODE_FORCE_TERMINAL_IMAGES": "1"
  }
}
```

Start a new session. `/loupe` opens the newest image; `/loupe clear` forgets this session's images and deletes their cache files.

## Keys & mouse

The full-screen viewer (`bin/loupe-view`):

| Key | Mouse | Action |
| --- | --- | --- |
| `h` / `l` | Click the left / right tenth of the screen, `[‹]` / `[›]` | Previous / next image (the zoom resets) |
| `i` / `o` | Wheel up / down (about the pointer), `[+]` / `[−]` | Zoom in / out one level |
| `z` | Double-click (about the clicked point) | Toggle 2× |
| `0` | `[fit]` | Fit the whole image |
| `w` `a` `s` `d` | Left drag | Pan (keys move half of what is visible) |
| `q` or `Esc` | `[✕]` | Quit and close the pane |

The right and middle buttons do nothing. herdr passes mouse events to the pane with its default `mouse_capture = true`; the right button stays herdr's pane menu unless `right_click_passthrough_modifier` is set. On a narrow window the key hints shrink to `h/l i/o wasd 0 z q`, or are left out.

`bin/loupe-view 1 a.png b.png` also runs on its own in any terminal that reads kitty images from a file path.

<details>
<summary><b>In-Claude preview pane</b>: the <code>⤢ view</code> button and <code>/loupe</code> outside herdr</summary>

<br>

A thumbnail's `⤢` always opens the viewer in a Claude Code pane on the right, which takes the focus; `/loupe` opens it too outside herdr. Same keys as the full-screen viewer, with these differences:

| Key | Action |
| --- | --- |
| `x` or `Esc` | Close the viewer |
| `f` | `⛶ full`: open the full-screen viewer at this image (inside herdr only); the pane stays open behind it |
| `+` / `−` buttons | Zoom one level, like `i` / `o` |

The title line shows where you are, e.g. `2 of 5 · 2× · settings-page.png`. There is no mouse zoom or drag here.

</details>

## How it works

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/architecture-dark.svg">
  <img src="assets/architecture-light.svg" alt="A thumbnail's view button opens the in-Claude preview pane. Inside herdr, /loupe or f in that pane splits a pane, zooms it and runs bin/loupe-view (kitty graphics); outside herdr /loupe opens the in-Claude pane" width="100%">
</picture>

- **herdr.** With `HERDR_ENV=1` and `HERDR_PANE_ID` set at session start, `/loupe` and `f` in the preview pane run `herdr pane split --pane $HERDR_PANE_ID --direction right --focus --cwd $HOME`, then `herdr pane zoom --pane <new> --on`, then `herdr pane run <new>` on a small script that starts `bin/loupe-view <n> <png> ...` with every image of the session (herdr refuses longer lines in a new shell). If a step fails, loupe closes the pane it split; `/loupe` then falls back to the in-Claude pane, and after `f` the preview pane is still there.
- **loupe-view.** Alternate screen, hidden cursor, kitty graphics by file path (`a=t,f=100,t=f`), since herdr does not draw directly transmitted images. It asks for the cell size (`CSI 16 t`, 1:2 if no answer), redraws on resize, and restores the terminal on every way out, mouse reporting (`?1000`, `?1002`, `?1006`) included.
- **Zoom by part.** From the image size and the cell box, loupe works out the visible pixels. `loupe-view` sends the terminal each image once and then only names that part of it (`a=p` with `x`, `y`, `w`, `h`), so a zoom or a pan costs one short command. herdr drops images above about 5 million pixels, so there a larger one is sent scaled down at fit, and zoomed as a full-resolution part with room to pan. A Claude Code pane draws whole files only, so the preview pane cuts the part out with `sips -c <h> <w> --cropOffset <y> <x>`, once per part.
- **PNG everywhere.** JPEG, GIF, WebP, HEIC, ... are converted once with `sips -s format png` and reused while the source is unchanged. A tool's result doesn't wait for the conversion. Images subagents read are converted only when the viewer shows them.
- **Cache.** `$TMPDIR/claude-loupe` (or `/tmp/claude-loupe`); files older than a day are pruned at session start, and a running session's files are kept fresh every hour.

<details>
<summary><b>Limits</b></summary>

<br>

- **Pane width.** A docked Claude Code pane is capped at 45% of the terminal's columns. The herdr viewer avoids the cap; elsewhere it applies.
- **Full-screen viewer** needs herdr and a terminal that reads kitty images from a file path (`t=f`), so not a remote session whose files are elsewhere. It shows the images loupe had when it opened.
- **No `=` / `-` keys** in the Claude Code pane: hotkeys are single letters or digits. Under 40 columns the buttons are left out and `i: in` / `o: out` join the key line.
- **Zoom depth** stops at one image pixel per terminal cell, so small images may not zoom at all.

</details>

## Development

```sh
claude plugin test ~/src/loupe        # run the tests
claude plugin validate ~/src/loupe    # check the manifest and hooks module
npx -y -p typescript tsc -p .         # type-check (from the repository root)
bin/loupe-view --self-test            # check loupe-view's fit and crop math against hooks/layout.ts
python3 tests/bench/bench.py          # time the viewer, herdr and Read; give it two directories to compare them
```

The engine writes its type definitions into `.claude-plugin/types/` the first time it loads the mod. The banner and diagram are hand-written SVGs in `assets/`.

The clips in `docs/gifs/` are recorded from a real terminal window with `docs/gifs/record.sh` (screenshots of a herdr session driven with `herdr pane send-keys`, encoded with `img2webp`); see the comment at its top to re-record them.

## License

[MIT](LICENSE) © 2026 ggwhite
