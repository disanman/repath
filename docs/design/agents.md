# Circuits by AI agents

**Status: design, with the first steps being built.** Each step under "PR by
PR" is marked when it is merged.

Claims about the code are about `main` when this was written, with the file
they come from. Claims about MCP are from the specification of 2026-07-28 and
version 2 of the official TypeScript SDK, both read for this and not
remembered.

## Why

An agent that is asked for "an RC filter at 1 kHz" or "an Uno that blinks an
LED" can already write SPICE, and nobody can see what it wrote. repath can draw
the circuit, check it, run it and open it from a link. What is missing is a way
in that an agent can use: today the only one is a mouse.

The backlog also wants a **headless CLI** (`repath run circuit.json`). It is the
same work seen from the other side: repath without a browser.

## Goals

- An agent finds parts, describes a circuit, is told what is wrong with it,
  runs it, reads numbers, looks at a picture and hands over a file and a link.
- Schematics and breadboards, in one language.
- The answer is repath's own: same catalog, checks, lowering, engine and
  drawing code as the app. No rule is written twice.
- An error says enough to fix it without a second question.

## Non-goals

- A hosted server. See "Security".
- An agent inside repath. The agent is the user's own; repath is a tool.
- Teaching the agent electronics. Checks say what is wrong with this circuit.

## What already runs without a browser

Checked by bundling each module for Node and running it.

| Module | State |
|---|---|
| `format.ts`, `share.ts`, `units.ts`, `measure.ts`, `search.ts`, `spice.ts` | Pure. `share.ts` needs `CompressionStream` with `deflate-raw`: Node 20.12 or later. The package asks for 22, which CI runs |
| `schematic/model`, `nets`, `netlist`, `blocks`, `culprits`, `led`, `flow` | Pure |
| `breadboard/board`, `footprints`, `lower`, `stored`, `mistakes`, `table`, `schematic` | Pure |
| `engine.ts` | Runs once the wasm is given as bytes (`initSync`), as the tests do |
| `canvas/painter`, `schematic/draw`, `breadboard/draw` | Pure functions of a view and a `Painter`. They need a 2D context and a global `Path2D` |
| `arduino/sketch.ts` | Pure |
| `arduino/compile.worker.ts` | Browser only: it fetches. The toolchain it drives runs in Node unchanged |
| `state.svelte.ts` | Runes. Holds four rules a headless reader needs, below |
| `document.ts`, `commands/`, the tools | Browser. Not needed |

What has to come out of `state.svelte.ts`, each a move that changes nothing:

1. Opening a document: registering its blocks and imported parts, and refusing
   one that does not hold together (`openParsed`).
2. The defaults and limits of the run settings (`applySettings`).
3. Which compile warnings a breadboard mistake replaces (`warnings`).
4. The one-line choice between compiling a drawing and compiling a board
   (`compileCircuit`).

They are taken out only when a step needs them, because a push to `main`
publishes the site.

## Shape

**One headless core, with two thin faces: an MCP server over stdio, and a
CLI.** Both in one package, `cli/`, with one program:

```text
repath mcp --dir <folder>        the MCP server
repath check|run <file>          the CLI

cli/src/core    documents in, documents out. No files, no MCP, no DOM, no runes
cli/src/host    what touches the machine: the folder, the worker, the compiler, the canvas
cli/src/mcp     tool names, schemas and descriptions. Nothing else
```

`cli/src/core` imports the app's modules through `$lib`, and a bundle makes one
file of it. The web app never imports from `cli/`, so its bundle cannot grow;
`cli/` has its own `package.json` and lockfile, so its dependencies cannot
reach the site either.

Rejected:

- **The core as a package of its own, shared with the app.** The app's
  `src/lib` already is the shared library. Moving a hundred files to say so
  would collide with every branch in flight and change nothing.
- **A Rust server over `repath-core`.** The engine is the smaller half. The
  catalog, nets, netlist, lowering, checks and drawing are TypeScript, and
  would all be written again.
- **Driving the real app in a headless browser.** Reuses everything, and costs
  a browser to download, seconds to start, and an interface made of clicks.
- **A CLI alone, with a skill that explains it.** Agents with a shell would
  manage; many clients give them none. The CLI comes with the package anyway,
  over the same core.

## The language

This decides whether the rest works. Agents are bad at coordinates and good at
names, so a circuit is named parts and what their pins are on. Nobody writes an
x or a y.

```json
{
  "view": "schematic",
  "parts": {
    "V1": { "type": "vsource",
            "params": { "waveform": "sine", "value": "1 V", "frequency": "1 kHz" },
            "pins": { "plus": "in", "minus": "GND" } },
    "R1": { "type": "resistor", "params": { "resistance": "1.6k" },
            "pins": { "a": "in", "b": "out" } },
    "C1": { "type": "capacitor", "params": { "capacitance": "100n" },
            "pins": { "a": "out", "b": "GND" } }
  },
  "run": { "stop": "5 ms" }
}
```

```json
{
  "view": "breadboard",
  "parts": {
    "U1": { "type": "ic:ArduinoUno" },
    "R1": { "type": "resistor", "params": { "resistance": 330 },
            "pins": { "a": "U1.D13", "b": "D1.anode" } },
    "D1": { "type": "led", "pins": { "cathode": "GND" }, "holes": { "anode": "c16" } }
  }
}
```

**A pin is on a net name or on another pin.** `"out"` is a net; `"U1.D13"` is
a pin, told apart by the dot, which no name can contain (`nameRefusal` in
`entry.ts`). Pins that say the same net are joined; so is a pin with the pin it
names. `GND` is 0 V: the ground symbol on a schematic, and on a breadboard the
Uno's GND, or the first battery's minus where there is no Uno.

Why pins under each part, and not a list of nets (`"out": ["R1.b", "C1.a"]`):
a pin appears once, so it cannot be put on two nets by mistake; an unconnected
pin is visibly missing; a change to a part is a change in one place.

**Values are what a person would write.** `"4k7"`, `"100 nF"` and `4700` are
read by the parser the inspector uses. A wrong unit is refused, as there.

**Layout is ours.** On a schematic the drawing is made by the code that draws a
schematic from a breadboard (`breadboard/schematic.ts`): it already takes a
connectivity and lays the parts out in rows of signal flow, with ground symbols
and labels. It is opened up to take any connectivity. A net the agent named
carries its name as a label, so the name is in the file, and is there when it is
read back or opened in the app. A net it did not name is just wire. The layout
today swaps a name longer than the seven characters a label can print for a
made-up one; a name the agent chose is kept whole instead, and only its print is
cut, as the app cuts any long label.

**On a breadboard, three levels, mixed freely:**

- Give `pins` only: repath chooses the holes and the jumpers.
- Give `holes` for some legs or parts: they are kept, the rest is chosen.
- Give `jumpers` too: then the board is exactly the holes and jumpers given,
  and `pins`, if given, is checked against what that board really joins.

The last one is for a board that must be a certain way, a wrong one included:
"build this mistake" is a thing a teacher asks for.

The placer is the one thing here the app does not have, since there a person does
it. It only chooses. How far a leg bends, what a hole is and what a board joins
are the app's to say, and every board it makes is compiled by the app and compared
with what was asked: one that differs is a fault of ours and is never saved. It is
greedy and deterministic. It follows the current from the Uno or the battery, puts
each part where it needs the fewest jumpers, and gives 0 V and the supply a rail
once three things hang from them. It does not search for the shortest wiring.

### Whole or in pieces

**One shape, applied whole or as a patch, and always checked as a whole.**

- `write_circuit` takes a whole description. Applying the same one twice gives
  the same file, byte for byte.
- `edit_circuit` takes the same shape with only what changes, as a JSON merge
  patch (RFC 7386): `null` removes. `{"parts": {"R1": {"params":
  {"resistance": "2k2"}}}}` changes a value; `{"parts": {"C2": null}}` removes a
  part.

Internally an edit reads the description out of the file, merges, and applies
the result whole. So there is one path to get right, and an edit is all or
nothing by construction: the new document exists complete, or nothing is
written.

Rejected:

- **Fine-grained operations** (`add_part`, `connect`, `move`). Ten round trips
  for a filter, half-built states that fail checks for no fault of the agent,
  and a tool for each verb. An operation is a small patch.
- **Only whole descriptions.** Changing one resistor in a 60-part drawing would
  mean writing it all again, at the cost and risk of a slip somewhere else.
- **SPICE text.** Agents know it well. It has no Uno, no breadboard, no logic
  parts and numbers for nets; positional pins are its best-known source of
  mistakes. repath can import `.subckt`, and that stays the way in for models.
- **The document itself.** That is coordinates.

### What survives an edit

- **References are names.** `R1` is `R1` until it is renamed, whatever else is
  added or taken away. Ids inside the document stay out of sight.
- **A drawing someone laid out is not redrawn behind their back.** Changing
  values never moves anything. A change to what is connected redraws the
  schematic. If the drawing on file is not the one repath would have made, a
  person arranged it, and the edit is refused until it says `"redraw": true`.
  Telling the two apart needs no mark in the file, because the layout is
  deterministic: draw it again and compare.
- **On a board, parts stay in their holes.** A change to `pins` takes out the
  jumpers that contradict it and adds the ones that are missing.

### What the language does not say

Blocks, imported subcircuits, groups, dragged labels and the scope's settings.
A document that has them can be read, run, drawn and have its values changed;
the parts the language cannot say are kept as they are. An edit that would have
to redraw one is refused, saying so.

## Tools

Ten. A test of the list was whether two of them could be confused.

| Tool | What it does |
|---|---|
| `search_parts` | Find part types by what they are called or for |
| `describe_parts` | Some types in full: pins, parameters with units, defaults and ranges, breadboard legs |
| `list_circuits` | The files in the folder |
| `write_circuit` | Create a circuit, or replace one whole |
| `edit_circuit` | Change part of one |
| `read_circuit` | The circuit as its description, with its checks and revision |
| `program_chip` | Put a sketch or a HEX file on an Uno or an ATmega328P |
| `simulate` | Run it and measure: `transient`, `ac` or `dc`; work its buttons and knobs; hold it to limits |
| `render_circuit` | A PNG of the schematic or the breadboard |
| `share_link` | A link that opens the circuit in the app |

- **Checks are not a tool.** Every write, edit, read and program returns them. An agent
  that must remember to check will not.
- **There is no save.** The file is the state; see below.
- **Tools, not resources, for reading a circuit.** Many clients show resources
  to the person and not to the model. The language reference is a resource
  (`repath://guide`) for those that can use it, and its essentials are in the
  tool descriptions for the rest.
- **`list_circuits` came from trying it.** Asked to change a circuit it did not
  make, an agent has no other way to learn what the file is called.
- **No prompts yet.** A prompt is a shortcut for a person. Worth adding once it
  is known what people ask for.

Input schemas are strict: an unknown key is an error with the nearest known
one, never ignored. Every tool has an output schema and returns the same as
text. Tool annotations say what reads and what writes.
The list of tools is under 20 000 characters, about 5 000 tokens, and a test
holds it there: every agent reads it before it does anything. To stay under it,
the parts of an answer that are not in each run (LEDs, chips, what burned out)
are sent as one line of words, and the patch of `edit_circuit` names the shapes
`write_circuit` has already said. Values are still checked against all of it.

### Measuring, not sampling

`simulate` answers questions; it never returns a waveform. The agent names
signals: `V(out)`, `V(R1.a)`, `V(out,in)`, `I(R1)`. For each it gets least,
greatest, average, RMS, and frequency and duty where there are any: the
scope's own numbers (`measure.ts`). It can ask for levels at given times, and
for a later start so the settling does not count. With them come what a person
would see on screen: parts that burned out, LEDs and how often they blinked,
serial output, what the program used that is not simulated.

For `ac` it gets gain and phase at the frequencies asked for, the peak, and the
−3 dB points. For `dc` a source is walked from one value to another, and each
signal gets its range, its level at the values asked for, and where it changes
fastest: the gain of a stage, or its threshold.

An agent that needs the shape of a wave can ask for levels at more times, up to
a limit. CSV to a file can come later if that is not enough.

### Working it, and holding it to something

These are fields of `simulate`, not tools of their own. Each is about one run,
and an agent that had to set a run up in three calls would leave one out.

**`actions`** are what a hand does while it runs: `{"at": "0.1 s", "part": "S1",
"to": "pressed", "for": "50 ms"}`, or `"set": {"position": "75%"}` for a knob or
a supply. They go through what the app does when a person clicks a switch or
turns a knob during a run (`contacts.ts`, `retune.ts`), so a contact bounces the
same and the same values can change live. All are given to the engine before the
run starts, at their times, so the same question has the same answer. What the
app could change only by starting again is refused, with what would do. The file
is never changed: a press is not part of a circuit.

**`limits`** are what the circuit must do: a signal, a number of the answer or
its level, and a least and a greatest. The answer lists each with what it was. A
limit that fails is an answer and not a fault: the call worked, and the agent
has to read on. A run that stopped early never passes.

On the command line the same question is a JSON file, `repath run --question`,
and the exit code is 1 when a limit is not kept. That makes a circuit something
a script can test.

### Programs

The Arduino compiler is GCC built to WebAssembly, and it runs in Node as it is,
in a thread that is kept between sketches. The Arduino core is compiled too, and
is kept in the user's cache folder, so that is once for each version of the
compiler and not once a session. Measured on a busy machine: 34 to 36 s for the
first sketch ever, 15 s for the first of a later session, 3 to 4 s after that.
What is left of the 15 s is loading the compiler.

Many clients give up on a call after a minute. A client that sends a progress
token is told each file as it is compiled, which keeps most of them waiting. For
the rest, a call is answered after 50 s with `still_compiling`, the work goes on,
and the same call again gets its result. `--warm` builds the core when the server
starts, for who prefers it; it is not the default, since most circuits have no
Arduino. The compiler is 44 MB, which is why it is a folder
beside the program and not inside it. From a checkout it is the one the app
serves, staged by `npm run avr`. If it is not there, `program_chip` says so and
takes a HEX file. Nothing is downloaded at run time.

The sketch and the HEX are kept in the document, as the app does, but
`read_circuit` returns only their size, and the sketch if asked: a 30 kB HEX in
every answer would drown the circuit.

## State, files and revisions

MCP has no sessions any more: a server that needs state across calls passes a
handle in plain sight. Here the handle is a file name, **and the file is the
only state.** `write_circuit` writes `blink.repath`; every other tool takes
`"file": "blink.repath"`.

So a server that is restarted has lost nothing, the person can open, copy or
diff the file at any moment, the CLI works on the same files, and handing over
is already done.

Every result carries a `revision`, a short hash of the file's bytes.
`edit_circuit` and `program_chip` require it, and so does `write_circuit` over
a file that exists. If the file has changed since, by another agent or by the
person saving from the app, nothing is written and the error gives the current
revision and says to read again. Writes go to a temporary file which is then
renamed, so nobody ever reads half of one.

Calls that write the same file wait for each other, and the revision is read
again just before the rename. That covers every agent on this server. It does
not cover a save by another program in the instant between that read and the
rename: a file has no conditional write, and the app would not honour a lock.
The window is well under a millisecond, and is accepted.

Rejected: documents in memory with a save tool. It loses work when the client
restarts the server, and invents a second place where the truth can be.

## Errors

Every fault is reported, not the first. Each has the place, what is wrong and
what would be right:

```json
{ "code": "unknown_pin", "at": "parts.D1.pins.annode",
  "message": "D1 (led) has no pin annode.",
  "valid": ["anode", "cathode"], "did_you_mean": "anode" }
```

- `valid` lists the choices when there are few; `did_you_mean` is the nearest,
  and is left out when nothing is near.
- Codes are stable and tested. Messages may be reworded.
- **An error means nothing was written. A check means it was**, and is
  something to look at: a short, an LED the wrong way round, a rail nothing
  powers. A wrong circuit can be saved and run, because running it wrong is
  half of what the breadboard is for.
- A solve that fails names the parts and nets to blame, as the app's red marks
  do (`culprits.ts`), and never the engine's own node names.

These are tool errors (`isError`), which clients show the model, and not
protocol errors, which they may not.

## Limits

| What | Limit | Then |
|---|---|---|
| Wall time of a run | 20 s, up to 120 s if asked | Stops, returns what was measured so far, and says how far it got |
| Parts in a circuit | 500 | Refused |
| Signals measured, levels asked for | 16, 50 | Refused, with the limit |
| Serial text returned | 2 000 characters | Cut, and says so |
| File read | 8 MB | Refused |
| Picture | 1 600 px on the long side, 1 000 by default | Smaller |
| Share link in an answer | 8 000 characters, the app's own limit | Left out, unless asked for again |

**Runs happen in a worker thread.** The engine is synchronous, so in the main
thread a long run would also stop the server from hearing that it was
cancelled. The run advances in short pieces and looks at the clock between
them; if a piece itself hangs, the main thread ends the worker. Cancelling a
request ends its run.

**Deterministic.** The same description gives the same file. The same file gives
the same measurements, for a run that gets to its end: the engine has no
randomness but the tolerance sample, which is a seed in the document. The time a
run took varies and is not in the answer. A run stopped by the clock is the
exception: how far it got depends on the machine, so its numbers do too, and it
is marked as partial.

## Security

- **stdio only. There is no network listener, on any interface, and no option
  for one.** A hosted server is out of scope and is the owner's decision. The
  package does not call `listen`, and a test holds the bundle to that.
- **It makes no requests either.** The share link is made on this machine; the
  circuit is in the part of the link after `#`, which a browser does not send.
- **One folder.** `--dir` is required, with no default. Names are relative to
  it; absolute paths, `..`, drive letters, streams (`a.repath:b`) and reserved
  names are refused. Every folder on the way is resolved, and one that leads
  outside through a link is refused. A file that is itself a link is refused.
  Only `.repath` files are read or written.
- **No shell and no evaluation.** The one compiler is WebAssembly with files of
  its own in memory. `#include "/etc/passwd"` finds nothing, which was tried.
- **Text from a circuit is data.** Names, sketches and serial output come from
  whoever made the file, and may be written to steer an agent. They are only
  ever returned in fields that say what they are, cut to length, with control
  characters taken out. That lowers the risk; it does not remove it, and the
  client's own approval of each tool is still the guard that counts.
- **One file outside that folder**: the compiled Arduino core, in the cache
  folder the system gives the user (`%LOCALAPPDATA%\repath`,
  `~/Library/Caches/repath`, `$XDG_CACHE_HOME/repath`). Nothing in a request can
  name it. It is written whole and then renamed, only this user can read it, and
  its hash is checked: one that is cut short is made again. The hash is against
  accidents. Somebody who can write in the user's own cache can already do more.
- What is left: an agent can overwrite circuits in the folder it was given.
  Revisions stop it doing so by accident.

## Pictures

The PNG is drawn by the app's own drawing code on a canvas made for Node
(`@napi-rs/canvas`, MIT, prebuilt for each platform). What the agent sees is
what the person will see. It covers both views with no second renderer.

Rejected: an SVG turned into a PNG. The SVG export proposed in #114 draws
schematics and not boards, and would still need a rasteriser, the common one
being MPL-2.0. The export is right for what it is for, a file for people, and
`render_circuit` can offer it as a format once it is merged.

## Later: a live session with the open app

The wish is to watch the agent work. The obvious way, the server listening on a
port the page connects to, is what "Security" rules out: any page open in the
browser can try a local port.

There is a way with no port. The app opens a file with the File System Access
API, sees it change and shows the new version. The file is already the state, so
the agent needs nothing new. It works in Chromium only, needs a click to grant,
and has to settle what happens when both edit: the app would have to respect
revisions as agents do. Sketched here; not planned.

## Measuring quality

- **Contract tests** for each tool, through the SDK's own client, against the
  built program over real stdio.
- **Round trips**: description to file to description is the same; every example
  in the app reads out and, where the language can say it, builds back to the
  same nets (`circuitPartition`).
- **Golden documents** for the layouts, so a change in one is seen.
- **Tasks with a verdict.** "Blink an LED with an Uno on a breadboard", "RC
  low-pass at 1 kHz", "a divider that gives 3.3 V from 9 V". Each has a checker
  that opens the file left behind, runs it and judges what it *does*, against
  hand analysis: it does not matter how the circuit was reached. There are 19 of
  them (`tests/cli/tasks.ts`), from a divider to a dimmer with an Uno, and three
  that cannot be done, where the right answer is to say so. In CI each checker is
  given a right circuit, which has to pass, and a plausible wrong one, which has
  not to. The same checkers judge what a real agent left in a folder:
  `REPATH_JUDGE=<folder> npx vitest run tasks` in `cli/`.
- **Mistakes, on purpose**: wrong pins, holes that do not exist, stale
  revisions, shorts, a run that never ends. The test is whether the reply holds
  what is needed to fix it.

### What agents did with it

December 2026: seven sessions with two models, a small one and a middle one,
each with three to five tasks and nothing but the tools. Every circuit they left
passed its checker, and the three that cannot be done were declined with the
reason. So the verdicts say little, and the calls that were refused, or answered
beside the point, say what to correct:

| What happened | What changed |
|---|---|
| A limit on `D1` in amperes was told that amperes are not volts | It is told that D1 is a part, and which of its signals there are |
| A press has a bounce, and was read as 811 Hz | No frequency for cycles that are not alike |
| A pulse that comes back had an overshoot of 10⁹ | None past ten times the step |
| An action at 0 was refused | It is how the run starts |
| A supply on the net `vcc` was refused, for its rail was called 5V | A supply takes the name of the net it is put on |
| `V(out)` was not taken as a probe, nor `50%` as a limit on a duty | Both are |
| `is: "high"` on a voltage never passed, and nothing said why | It is refused, with what to give |
| A third of all calls described one part each | `describe_parts` takes several |
| A source's current was held to a `max`, and is below 0 | The sign is said where a signal is |
| `corner_hz` was given an `at`, twice | The field says what it is for |
| A name on a net of one pin was lost in a schematic | It is kept, and said to join nothing |

What they still have to live with is in the backlog: a crowded breadboard is hard
to read in its picture, and it keeps no net names.

## Packaging

For now it is run from a checkout: `npm ci && npm run build` in `cli/`, then
point a client at `cli/dist/repath.mjs`.

```sh
claude mcp add repath -- node /path/to/repath/cli/dist/repath.mjs mcp --dir /path/to/circuits
```

Other clients take the same thing as JSON, each in a file of its own. They are in
[cli/README.md](../../cli/README.md):

```json
{ "mcpServers": { "repath": {
  "command": "node",
  "args": ["/path/to/repath/cli/dist/repath.mjs", "mcp", "--dir", "/path/to/circuits"] } } }
```

Publishing is the owner's decision. The name `repath` is taken on npm, so it
would be scoped or `repath-mcp`.

**SDK**: `@modelcontextprotocol/server` 2.x (Apache-2.0), not the older
`@modelcontextprotocol/sdk`. Its `serveStdio` answers clients of the current
revision and of the 2025 ones that start with `initialize`, from the same
tools. It brings no web server; the old package brings Express and Hono.

## Risks

| Risk | Answer |
|---|---|
| The automatic schematic is ugly for a dense circuit | It falls back to labels on pins, which is always right and never pretty. Judge it on pictures, and improve the one layout the app uses too |
| A change in the app breaks the CLI | The CLI's checks run in the required `Web` job, on the same pull request |
| Tool descriptions drift from what the code does | Lists of types, pins and limits in them are made from the code |
| Format 4 (#113, flipped parts) | Reading and writing go through `format.ts`, so it is picked up. Layout never flips |
| `@napi-rs/canvas` has no build for a platform | It is loaded on the first picture. Everything else works without it |

## Open questions, with the answer being built

1. *Should a breadboard keep net names?* The document has no place for them. No:
   its nets are read back by pin. A place for them would be a format change to
   weigh by itself.
2. *Should an agent operate switches and knobs during a run?* Yes: `actions` in
   `simulate`.
3. *Limits kept in the document* (also in the backlog)? Not yet. They are asked
   in `simulate`; in the file they need a place in the format, and in the app.
4. *DC sweeps?* Yes, as a third `analysis`.

## PR by PR

1. This document. **Merged.**
2. **The core and the CLI. Merged.** `cli/`, the schematic layout opened to any
   connectivity, the language for schematics, `repath check` and `repath run`.
3. **The MCP server. Merged.** The folder, revisions, the worker; `search_parts`,
   `describe_parts`, `write_circuit`, `edit_circuit`, `read_circuit`, `simulate`,
   `share_link`. An RC filter from end to end.
4. **Breadboards and pictures. Merged.** The placer, `render_circuit`.
5. **Programs. Merged.** `program_chip`, serial output. A blinking LED from end to end.
6. **Working a circuit, DC sweeps and limits.** `actions` and `limits` in
   `simulate`, `repath run --question`, the Arduino core kept between sessions.
7. **The task set**, tried with agents, and the tools corrected from what they
   got wrong.
8. Packaging for people without a checkout, if the owner decides to publish.
