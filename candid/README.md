# Candid

A small Mac app for our production desk. Make selects from footage and artwork, send an editable cut to Final Cut Pro, prepare a shot for Blender or Motion, and render review and website assets. Work stays local.

## Start here

Double-click **Candid.command** in this folder. It builds the app on first use. The local build requires Apple silicon, macOS 14+, the Swift toolchain, and FFmpeg and ffprobe in a Homebrew bin directory. Blender is optional. There is no installer or background service.

1. Drop a folder or choose **Add media**. Candid reads the top level in filename order. Use MOV, MP4, M4V, JPEG, PNG or TIFF. Stills start at three seconds.
2. Choose **Launch**, **Reel** or **Square**. Fit preserves the whole frame with black bars. Fill crops to the centre. Set this separately on each shot.
3. **Quick cut** shortens a longer assembly to 15, 30 or 60 seconds. It keeps one section per shot, sharing time across shots and favouring contrast and moderate motion sampled twice per second. It does not detect story beats or edit sound. Use it for selects and check the result yourself.
4. Scrub the bar. Press I to start on the current frame and O to include the current frame as the last. Readouts are minutes, seconds and frames at 30 fps. The out time is the first excluded frame. Space plays the selection. **Play all** previews the sequence, with possible pauses while loading clips. Duplicate for multiple selects from one file. Each note becomes a Final Cut to-do marker at the start of the select.
5. **Export** can open an FCPXML in the default handler, write just the timeline and cut, or generate a full package. Choose an existing destination. Each export gets a new version folder. Final Cut controls the actual library import.

One draft is automatically saved under `~/Library/Application Support/works.terraform.candid.studio/`. Use **Save copy** for a named JSON project and **Open cut** to resume it. Opening a saved cut loads a working copy. Undo covers the last 30 sequence changes in this session. Keep original files in place. JSON and FCPXML reference them by local path.

## Deliverables

| Action | Output |
|---|---|
| Timeline | Cut.json and Timeline.fcpxml with editable shots, trims, framing and markers |
| Full package | Timeline plus Review.mp4 with stereo audio, silent Web.mp4 up to 1280 pixels, Shots.html and framed JPEGs |
| Save frame | Source-resolution PNG of the selected frame for graphics work |
| VFX | Silent ProRes 422 HQ plate at source dimensions, up to 12 extra frames each side and a shot brief |
| Blender | VFX files and a fresh Scene.blend with the plate as a camera background, frame markers and transparent PNG output. Keep the folder together. The plate is a viewport reference. |

Use SDR footage that QuickTime can play. One 30 fps timeline, one video layer, first audio stream, straight cuts. Variable-rate, anamorphic, HDR, multichannel and mixed-rate sources need a manual check. The review render uses FFmpeg, so confirm framing, colour and sync in Final Cut before publishing. Export cancellation takes effect between stages. This tool never modifies an existing Final Cut library or Blender project.

## Agent workflow

Set `job` to an existing private job directory. From the repository root, use the same engine without launching a window. Keep production files in a private job folder. The input folder should contain just the media for the cut.

```sh
./candid/build.sh
bin=".context/tmp/Candid.app/Contents/MacOS/Candid"
"$bin" assemble "$job/media" "$job/Launch.json" --seconds 15 --reel
"$bin" export "$job/Launch.json" "$job" --timeline
"$bin" export "$job/Launch.json" "$job"
```

Omit the duration to use full clips. Omit the format for landscape, or use `--square`. The assembly command requires a fresh filename. An agent can reorder shots and set source-relative `start`, exclusive `end`, `note` and `fill` in a copy of the JSON. Keep IDs unique and source metadata intact. Open the copy in Candid to review it.

Run `./candid/test.sh` for media, XML, optional Blender and recorder tests. After building, run `./candid/Tests/smoke.sh` and `./candid/Tests/desktop.sh` for the installed bundle workflow and native window checks. The Blender check uses a new factory-startup background process. The XML check uses the 1.13 DTD bundled with Final Cut Pro Creator Studio when present.

## Record an interaction

Use Node.js 20 or later. The recorder has no dependencies. Supply a browser page from your own test harness and a fresh, existing directory outside the repository.

```js
import { recordInteractions } from './interactions.mjs'

await recordInteractions({
  dir,
  observe: () => page.$eval('h1', el => el.textContent.trim()),
  capture: () => page.screenshot({ type: 'png' }),
  steps: [{
    action: 'Open the second scene',
    async perform() {
      await page.click('button.next')
      await page.waitForSelector('[data-scene="2"][data-ready]')
    },
    expected: 'Second scene'
  }]
})
```

Use trusted actions on a local fixture with synthetic content. Wait for the page to settle inside each action. Return small JSON values from `observe` and PNG bytes from `capture`. The recorder compares the resulting state with the expected value, saves both frames and writes `interactions.json`. It stops on the first mismatch or exception. A passing state check leaves visual quality to a reviewer.

Run `node --test candid/interactions.test.mjs` from the repository root.
