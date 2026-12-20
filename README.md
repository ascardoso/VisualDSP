# Faust Blocks

A visual language for building instruments and audio effects. You wire blocks together in the browser and hear the result as you go. Underneath, every patch is a [Faust](https://faust.grame.fr) program, so it can leave the app as Faust source, a Max external, or an Audio Unit or VST3 plugin.

**[Try it in your browser](https://ascardoso.github.io/VisualDSP/)**, with nothing to install. To export Max externals and plugins, run it on your Mac as described below.

## Run it

You need [Node.js](https://nodejs.org) (developed with version 24).

```bash
npm install
```

```bash
npm run dev
```

Then open http://localhost:5199 and click **Start audio**. The **Designs** menu has a polyphonic synth, a dub echo, a wavefolder written in a Code block, and three synths made of MusicKit blocks.

Chrome is the best choice if you want to play from a MIDI keyboard: Safari has no MIDI support. You can always use the on-screen piano instead.

## Make a patch

- **Add a block:** click it in the palette, or drag it onto the canvas.
- **Connect blocks:** drag from an output on the right of one block to an input on the left of another. Several wires into one input are added together.
- **Control a knob with a signal:** wire into the jack beside it. Double-click a knob to reset it.
- **See a signal:** click a wire. The scope shows its waveform or spectrum. With no wire picked, it shows the patch's output.
- **Delete:** use the × on a block, or select something and press Delete.
- **Undo and redo:** Cmd/Ctrl+Z and Shift+Cmd/Ctrl+Z.
- **Feed an effect:** Audio In plays a built-in drum loop. **Load audio file** swaps in your own.
- **Play:** use the A to ; keys, the on-screen piano, or **Connect MIDI**. Z and X change the octave.
- **Start over:** **New** gives you an empty design. Undo brings the last one back.
- **Keep several designs:** **Add to menu** puts the current one under **Designs**, where later edits are saved as you work. **Rename** changes its name there too.

The patch you are working on is kept in the browser. Use **Save** and **Open** to keep patches as `.json` files.

### Blocks

| Family | Blocks |
| --- | --- |
| Source | Note, Audio In, Oscillator, Noise, LFO |
| Shape | Envelope, Filter, Gain, Drive |
| Math | Add, Multiply, Range, Transpose, Value |
| Effect | Delay, Reverb, Mix, Pan |
| Patch | Code, Voice Mix, Output, and Inlet and Outlet for use inside groups |
| MusicKit | Table Osc, Raw Osc, Tick Noise, Attack-Release, Glide, Follower, Burst Switch, Sample Delay, String Tuning, Brightness, One-Pole, One-Zero, Allpass, Biquad, Table Shaper, Multiply-Add, Scale-Add |

**Notes and voices.** A patch with a Note block plays 8 voices. Blocks before **Voice Mix** run once per voice. Blocks after it run once for all voices, which is where echoes and reverbs belong.

**Feedback.** You can wire a loop. The wire that closes it is dashed and marked z⁻¹, because it carries a one-sample delay.

**MusicKit blocks.** These are the building blocks of the NeXT MusicKit's instruments, rewritten in Faust. They mix freely with the others. Hover over one to see what it does and which of the original unit generators it stands for. They calculate in floating point, so they sound close to the originals but not identical. The rest of the 33 unit generators have the same job as a block in another family: scaleUG is Gain, interpUG is Mix, and so on.

### Groups

Select several blocks and press Cmd/Ctrl+G to turn them into one. Double-click a group to open it, choose which inner knobs appear on it, and use **Add to My blocks** to reuse it in other patches. Shift+Cmd/Ctrl+G ungroups.

### Designs as blocks

The top of the palette lists your designs and the examples under **Designs**. Click one, or drag it in, to add a copy of it as a single block: wire Poly synth into Dub echo, and Dub echo into Output. A design's Audio In becomes the jacks on the left, its Output the jacks on the right. The block is a group, so you can open it, choose its knobs or ungroup it.

It is a copy: later changes to the design do not reach it. A patch can hold one synth, followed by as many effects as you like.

### Code blocks

A Code block holds your own Faust. The inputs and outputs of `process` become jacks, and its sliders become knobs:

```faust
process(x) = x * hslider("amount", 1, 0, 4, 0.01) : ma.tanh;
```

`stdfaust.lib` is already imported. **Open large editor** gives long code a window of its own.

## Import Faust code

**Import .dsp** opens a Faust program (`.dsp`, `.lib`, `.txt`, or code inside a `.md` file) as a new design.

**Exported from this app:** your blocks come back as you arranged them, groups included. The design travels in the last line of the file. Files from before that line existed are rebuilt from the code: same blocks, wires and knob positions, in a new layout and without groups. If you edit the code of an exported file, the edit wins: it still opens as blocks when they can express it, otherwise as a Code block.

**Any other Faust code** becomes one Code block, wired up and ready to play:

- Effects are fed by Audio In.
- Synths, meaning programs with a `freq`, `key` or `gate` slider, are played by a Note block. If the program defines `effect`, it gets a Code block of its own after Voice Mix.

## Export

| Button | You get | Where |
| --- | --- | --- |
| Export .dsp | Faust source | Browser download |
| Export for Max | An external for Max, plus a demo patch | `exports/max/<name>/` |
| Export Audio Unit | A plugin for GarageBand, Logic, REAPER and others | `exports/au/<name>/` |
| Export VST3 | A plugin for REAPER, Ableton Live, Cubase and others | `exports/vst3/<name>/` |

Exported knobs get readable names, such as `time` or `envelope_2_attack`, and start where you left them.

The Max and plugin exports compile C++ on your Mac, so they only work on macOS, with the app running through `npm run dev`. They also need the [native tools](#native-tools).

### Max

Open the demo patch next to the external to try it. Set knobs with messages such as `time 375`. Synths also take MIDI notes as `midievent 144 <pitch> <velocity>`.

Max finds the external when it sits in the same folder as your patch. To use it everywhere, copy the `.mxo` into `Documents/Max 8/Library` or `Documents/Max 9/Library`.

If you change Max's sample rate, reopen the patch: the external reads the rate only when it is created.

### Audio Unit and VST3

Both formats hold the same plugin. GarageBand and Logic take only Audio Units.

Click **Install** after exporting, then restart your music app and look under Audio Units or VST3 for **Faust Blocks**. Patches with a Note block become instruments, patches with only Audio In become effects, and patches with neither become instruments that sound all the time. Synths respond to pitch bend (±2 semitones) and the sustain pedal.

- The plugin has its own panel, built from your patch: one card per block, left to right as you placed them, and a small keyboard on synths. Drag a knob up or down, hold Shift for fine steps, and double-click to go back to the exported value. Lower on a key plays louder.
- Menu choices, such as saw or square, are fixed when you export. The panel shows the one you picked in the block's icon.
- A plugin is identified by its patch name. Exporting under the same name replaces it; a new name makes a new plugin.
- To uninstall, delete its `.component` from `~/Library/Audio/Plug-Ins/Components`, or its `.vst3` from `~/Library/Audio/Plug-Ins/VST3`.
- Every VST3 export is run through Steinberg's validator before you get it.

### Sharing

Exports run on Apple silicon and Intel, but they are not signed with an Apple developer certificate. Another Mac will probably block them at first.

## Native tools

The Max and plugin exports need these:

1. Apple's command line tools: `xcode-select --install`
2. [Faust 2.95.5](https://github.com/grame-cncm/faust/releases) for macOS. Copy its `bin`, `include` and `share` folders into `tools/faust/`.
3. For Max only, [max-sdk-base](https://github.com/Cycling74/max-sdk-base), cloned into `tools/max-sdk-base/`. Developed with commit `c03a292`.
4. For VST3 only, Steinberg's [VST3 SDK](https://www.steinberg.net/developers/), developed with 3.8.1. Copy `base`, `pluginterfaces`, `public.sdk` and `LICENSE.txt` from its `vst3sdk` folder into `tools/vst3sdk/`. CMake and Xcode are not needed. The first export also compiles the SDK, which takes about 10 seconds more; the result is kept in `tools/vst3-kit/`. Delete that folder after changing the SDK.

Nothing is installed system-wide. Keep the desktop Faust version in step with the one inside `@grame/faustwasm`, so exports sound like the app.

## Develop

```bash
npm test
```

The tests cover the compiler, groups and exports. When the desktop Faust is present, they also build each example as C++, as an Audio Unit and, if the SDK is there, as a VST3 plugin, play them all, and check that the sound matches the app's. Without it, those tests are skipped.

```bash
npm run build
```

This type-checks the project and writes a static version to `dist/`. That version has everything except the Max and plugin exports. Every push to `main` is tested, built and published to GitHub Pages by `.github/workflows/pages.yml`.

| File | Role |
| --- | --- |
| `src/blocks.ts` | The block library: each block's jacks, knobs and Faust expression |
| `src/musickit.ts` | The Faust functions behind the MusicKit blocks |
| `src/compile.ts` | Turns a patch into one Faust program |
| `src/group.ts` | Groups, and flattening them before compiling |
| `src/engine.ts` | Compiles Faust in the browser and plays it, crossfading between versions |
| `src/designs.ts` | The designs you keep in the menu |
| `src/CodeEditor.tsx` | The large editor for Code blocks |
| `src/export.ts` | Prepares a patch for export, with readable knob names |
| `src/import.ts` | Turns a Faust program into a patch |
| `src/origin.ts` | Stores the design in exported code, and gets the blocks back out |
| `src/maxpat.ts` | Writes the Max demo patch |
| `src/App.tsx`, `src/BlockNode.tsx` | The editor |
| `server/plugin.ts` | Local endpoints behind the native export buttons |
| `server/max.ts` | Builds Max externals |
| `server/wrap.ts` | What both plugin formats start from: the patch as C++, its knobs and its panel |
| `server/au.ts`, `server/cpp/au.cpp`, `server/cpp/auview.mm` | Builds Audio Units |
| `server/vst3.ts`, `server/cpp/vst3.mm` | Builds VST3 plugins |
| `server/cpp/synth.h` | The plugin's voices, notes and knobs, in either format |
| `server/cpp/panel.mm` | The plugin's own window, drawn with macOS's native tools |

To add a block, add an entry to `src/blocks.ts` and an icon to `src/icons.ts`.

## Not there yet

- Menu choices, such as the oscillator shape, that you can change inside a plugin.
- Hardware boards such as the Daisy. The Delay block reserves about 1 MB per delay, which would need trimming first.

## Built with

[Faust](https://faust.grame.fr) and [faustwasm](https://github.com/grame-cncm/faustwasm), [React Flow](https://reactflow.dev), React and Vite.

## License

[MIT](LICENSE). This covers the code in this project. Faust, faustwasm, the Max SDK and the VST3 SDK keep their own licenses; faustwasm, which the app uses to compile Faust in the browser, is LGPL-2.1. VST3 exports contain code from the VST3 SDK (MIT) and carry its license inside. VST is a trademark of Steinberg Media Technologies GmbH.
