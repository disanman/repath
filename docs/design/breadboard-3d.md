# The breadboard in 3D

**Status: steps 1 to 6 of the ten under "PR by PR" are done** (#134, #135, #136, the run, the previews, and the pointers). The questions
under "Risks, and questions for the owner" are settled with the answers
proposed there. Written for review before the first line of it, as
[breadboard.md](breadboard.md) was.

Every claim about the code is about `main` at dd037a4 (after #130), with the
file it comes from. Every size was measured, and "Measured" at the end says
how.

## What was decided, and what this changes

The owner's decision: the breadboard, the parts on it and the Arduino Uno are
shown in real 3D, with a free camera (orbit, zoom, tilt) on WebGL, and the
circuit is built in that view: parts plugged, jumpers run, a button pressed, a
potentiometer turned. The schematic editor stays 2D.

This reverses two lines that are in the repository today:

- The non-goal "Realistic 3D, or photographs" in
  [breadboard.md](breadboard.md).
- The row "3D visualisation: looks impressive, teaches nothing about
  circuits" under "Won't" in [BACKLOG.md](../../BACKLOG.md).

Neither is edited by this pull request. `breadboard.md` is being edited by the
stage 2 work, and the row should go when the feature ships, not when it is
planned. Step 10 of the plan below changes both.

What 3D is for, so the reversal has a reason the work can be held to: a
beginner's board is read from an angle, on a desk. Which leg is the long one,
whether a jumper goes over or into a row, which way a button sits across the
channel, where a wire lands behind a part: these are seen from the side and
guessed from above. The 3D view must make those easier to see than the flat
one does. Where it only looks better, the flat one was enough.

Three things do **not** change:

- **Mechanical truth stays a non-goal.** No collisions, no physics, no legs
  that bend under load, no part that falls out. Bodies may still pass through
  each other. Only where a leg goes in matters.
- **No photographs and no photorealism.** No scanned textures, no ray traced
  shadows. Materials made in code, the colours the flat view already uses.
- **Every part still needs a footprint**, and now a model as well.

## 3D is a view. The model does not change

This is the rule the rest of the design is built on.

- **The document is untouched.** Holes by printed name (`c12`, `top+7`),
  sockets by catalog pin name (`D13`, `GND2`), `Placement`, `Jumper`, `Board`
  as `breadboard/lower.ts` and `breadboard/board.ts` have them. **Format 3
  stays format 3.** No field is added, none changes meaning, and there is no
  migration.
- **The lowering is untouched.** `lowerBreadboard`, `compileBreadboard`,
  `holeNet`, the mistake checks in `mistakes.ts`, the generated schematic in
  `schematic.ts`: none of them knows how the board is drawn.
- **Nothing 3D is stored.** Not the camera, not a part's height, not the arc
  of a jumper. The camera is a way of looking, as `app.boardView` is: not in
  the document, not in undo, not in a share link.
- **The table is shared.** `layTable` (`table.ts`) says where every hole,
  socket, Uno and battery is, as a point on the table. The 3D view reads the
  same `Table` and adds a height. A hole is at the same `(x, y)` in both views.
- **The tools are shared.** `createBoardTool` and `createBoardPlaceTool`
  (`tools.ts`) work on table points and call `app`. The 3D view turns a
  pointer into a table point and hands it to the same tools. What a drop, a
  move, a bend or a refusal *is* does not get a second implementation.

So a document made in the flat view opens in 3D and the other way round, an
old link works, and a test that builds a board through the tools tests both.

### The space

Table coordinates are `(x, y)` in world units, `y` down the screen, 20 units
to 0.1 in (`PITCH`). The scene uses the same units, so nothing is scaled:

```text
scene X = table x          to the right
scene Z = table y          towards the viewer
scene Y = height           up from the table, 0 on the table top
1 mm    = PITCH / 2.54     7.874 units
```

Heights, from real parts, are the only new geometry facts:

| Thing | Top surface above the table |
|---|---|
| Table | 0 |
| Breadboard, 8.5 mm thick | 8.5 mm |
| Uno PCB, 1.6 mm | 1.6 mm |
| Uno header sockets, 8.5 mm on the PCB | 10.1 mm |

`breadboard/three/space.ts` holds these and the mapping, with no import of
three.js, so the flat code can read a height if it ever needs one.

## Renderer

**Recommendation: three.js, used directly, pinned to an exact version, in a
chunk that is loaded only when a board is shown in 3D.**

Measured on `three@0.187.0`, minified, for a scene that uses what this design
needs (renderer, perspective camera, instanced mesh, box, cylinder, sphere,
tube, extrude, standard and basic materials, two lights, raycaster, canvas
texture):

| Candidate | Minified | Gzip | Brotli |
|---|---|---|---|
| **three.js, named imports** | 672.5 kB | 150.6 kB | 121.1 kB |
| + `OrbitControls` | +27.3 kB | +5.8 kB | |
| + bloom (`EffectComposer`, `UnrealBloomPass`, `OutputPass`) | +22.9 kB | +4.7 kB | |
| + `GLTFLoader` | +101.8 kB | +23.3 kB | |
| + Threlte (`@threlte/core`: `Canvas`, `T`, `useTask`), Svelte's runtime not counted | +269.1 kB | +61.5 kB | |
| Babylon.js (`@babylonjs/core`, deep imports, same scene) | 1 937.3 kB | 411.5 kB | 305.0 kB |
| regl (no scene, no maths, no camera) | 161.4 kB | 43.3 kB | 37.3 kB |

For scale, the app today (see "Measured"): 1 010 kB of JavaScript,
326 kB gzipped, in the files a first visit loads, plus the engine's
891 kB of wasm (311 kB gzipped).

Why three.js directly:

- **It has what the scene needs and nothing has to be written twice**:
  instancing for the holes, tube and extrude geometry for jumpers and the Uno,
  a raycaster and the vector maths for picking, canvas textures for print.
- **Its maths and geometry run in Node with no GL context.** `Vector3`,
  `Matrix4`, `PerspectiveCamera`, `BufferGeometry` and the geometry builders
  need no canvas. That is what lets geometry, camera and picking be tested in
  vitest, as the repository tests everything else.
- **It is imperative, like the code beside it.** `Breadboard.svelte` says of
  itself "Wiring only": the drawing, layout, hit test and tools live in
  `$lib/breadboard`, where they are tested without a browser. A three.js
  scene built by plain TypeScript functions keeps that split.

Rejected:

- **Threlte.** It is a good library, and it would put the scene in Svelte
  components: geometry as markup, state in component context, tests that need
  a mounted component. That is the opposite of how `lib/breadboard` and
  `lib/canvas` are built. It costs 61.5 kB gzipped on top of three.js: its
  `T` component imports three.js as one namespace, so what tree-shaking had
  dropped comes back. And it ties a three.js upgrade to a second release
  schedule.
- **Raw WebGL2, or regl.** The smallest download by far, and then the
  project owns a scene graph, matrix maths, lighting shaders, instancing,
  tube and lathe geometry, text textures and a raycaster. regl has had one
  release since early 2021 and is a WebGL1 library. The download saved is
  real; the code written to save it would be thousands of lines that only
  this project tests.
- **Babylon.js.** More built in (GUI, gizmos, physics hooks) that is not
  wanted here, and 2.7 times the download for the same scene.
- **WebGPU.** caniuse gives it 86.7 % of users against 97.3 % for WebGL2
  (December 2026), three.js's WebGPU renderer is a second, larger build, and
  nothing in this scene needs it. To look at again in a year.

### `OrbitControls` is not used

three.js ships camera controls. They attach their own DOM listeners, and that
is the problem: on this canvas a press is an edit, a pan or an orbit depending
on what is under it, and one place has to decide. `CanvasEditor` already
decides that for the flat views (`canvas/editor.ts`: a finger on empty space
is held back until it moves, a second finger cancels the first one's gesture
and becomes a pinch, `PointerEvent.detail` is counted by hand). Two sets of
listeners on one canvas would fight over exactly those cases.

So the camera is a small pure class, `OrbitRig` in `three/camera.ts`: a
target on the table, an azimuth, a tilt, a distance, and `orbit`, `pan`,
`dolly`, `fit` and `preset` as functions of numbers. No DOM, no three.js
renderer, tested in Node. It also saves the 5.8 kB.

### Loading: the schematic-only user pays nothing

- `Breadboard3D.svelte`, everything under `breadboard/three/` and three.js
  are reached only through one dynamic `import()`. Vite puts them in a chunk
  of their own; the repository already does this once, for the compiler
  worker (`arduino/compile.worker.ts`).
- The import runs only when all three are true: the document has a
  breadboard, the Board view is the one shown, and 3D is the way it is to be
  drawn (below).
- **Checked, not hoped.** A check in the Web job reads the build and fails
  if any file reachable from the entry without a dynamic import contains
  three.js (the string `WebGLRenderer`). A second one, in the browser suite,
  opens a schematic example and asserts no request for the 3D chunk was made.
- **Budget.** The 3D chunk is at most 200 kB gzipped, three.js included. The
  build check fails above it. Raising the number is a decision made in a
  pull request, as `RUST_VERSION` is in `ci.yml`.
- **The version is pinned exactly** (`"three": "0.187.0"`, no caret).
  three.js makes breaking changes in ordinary releases. It is raised on
  purpose, in a pull request of its own.

Estimated cost to someone who does open a board in 3D: 150.6 kB for
three.js plus 25 to 40 kB for this design's own code (models, camera,
picking, the stage), so **about 180 kB gzipped, once, cached after**.
That is 55 % of what the app already downloads as JavaScript, and
about 1.3 % of the 14 MB the Arduino compiler downloads on its first
use.

### WebGL2, and when it is missing

three.js has required WebGL2 since r163. caniuse gives WebGL2 97.26 % of
users: Chrome 56, Firefox 51, Edge 79, Safari and iOS 15. The gap to WebGL1
is 0.27 points, which is not worth a second renderer.

"Supported" is not "works". A browser can refuse a context on a blocklisted
driver, with hardware acceleration turned off, in a locked-down school image
or after too many contexts. And Chrome is ending its silent fallback to
software WebGL (SwiftShader), so more of those cases will now fail outright
instead of running slowly.

So before the chunk is requested, a probe that costs nothing:

```ts
type Probe = 'hardware' | 'software' | 'none';
// 'none':     getContext('webgl2') gives nothing
// 'software': it gives a context, and either it gives none with
//             failIfMajorPerformanceCaveat, or the renderer's name
//             (WEBGL_debug_renderer_info) is a software one:
//             SwiftShader, llvmpipe, Microsoft Basic Render Driver
// 'hardware': anything else
```

The renderer's name is read as well as the flag because the flag alone is
not enough: headless Chromium 151 on SwiftShader gives a context even with
`failIfMajorPerformanceCaveat` (see "Measured").

| Probe | Default | If 3D is chosen by hand |
|---|---|---|
| hardware | 3D | 3D |
| software | Flat, with a note: "3D is slow on this device." | 3D |
| none | Flat. The 3D choice is disabled, with the reason. | not offered |

Also falling back to the flat view, each with one line at the foot of the
board, where refusals are already said:

- **The chunk does not load** (offline, or a tab older than the deploy asking
  for a file that is gone): "3D did not load. Showing the flat board."
- **The context is lost** and not restored within 3 s: the same, and the
  choice goes back to Flat for the session. A context that is restored
  rebuilds the scene from the model, which is all it was ever made from.

While the chunk is on its way the flat board is shown, since it is already
in the main bundle and draws at once, and it is swapped for the 3D one when
that is ready, unless a gesture is in flight.

## What becomes of the flat view

**Recommendation: keep it, as the fallback and as a choice. Do not delete
it, and do not make it a camera preset.**

- **As the fallback** for every case in the table above. Without it, a
  student on a machine with no WebGL has no way to build a board at all.
- **As a choice.** A toggle beside the Board / Schematic switch, shown in
  the Board view: **3D** and **Flat**. `app.boardRender: '3d' | 'flat'`,
  kept per browser in `localStorage`, as the folded shelves are. Not in the
  document: a link opens in whichever the reader's machine can show.
- **Not a camera preset.** "Top" is a 3D camera looking straight down, and
  it looks much like the flat view, but it is not it: it needs the chunk and
  a context. Calling the fallback a preset would hide that it is the one
  that always works.

What keeping it costs, plainly: **every new part is drawn twice**, once with
the 2D painter (`draw.ts`) and once as a model. The flat one is the cheap
one, a few lines of rectangles and circles. The cost is held down by sharing
everything that is not drawing: the table, the tools, the picking of holes,
the colours (`BOARD_COLOURS`, `JUMPER_INK`, `BAND_INK`), the mistake marks'
data.

Rejected:

- **Delete the flat view.** Half the drawing code, and no board for anyone
  whose browser will not give a context. It can be decided again once the 3D
  view has been the default for some releases; the plan keeps it deletable
  by never letting 3D depend on `draw.ts`.
- **An orthographic top-down 3D camera in place of it.** The same picture,
  for 180 kB and a GPU.

## Models

**Recommendation: every part in the stage 1 set is procedural geometry, made
in TypeScript from its footprint and its parameters. No authored assets.**

The reason is the footprint, not the download. A resistor's legs go from 0.3
in to 1 in apart, an LED's from 0.1 in to 0.5 in, a battery's leads anywhere;
a bent leg is drawn from where its two ends are. An authored model has one
shape. Built from the footprint, a leg is in its hole by construction, and a
test can say so.

It also keeps one source for colours and values: bands from `resistorBands`,
LED colour from `ledColour`, the Uno from `BoardShape`.

Each model is a pure function in `breadboard/three/models/`:

```ts
/** A part as a list of pieces: what a test reads, and what the stage draws. */
interface Piece {
	shape: 'box' | 'cylinder' | 'sphere' | 'lathe' | 'tube' | 'extrude' | 'quad';
	/** Sizes, and for a tube or an extrude its path, in scene units. */
	geometry: PieceGeometry;
	/** Position and turn in the part's own frame. */
	at: Transform;
	material: 'plastic' | 'gloss' | 'metal' | 'lens' | 'print' | 'shadow' | 'table' | 'mark';
	colour: string;
	/** Set by the run: how much it glows, 0 to 1. */
	emissive?: number;
	/** A piece that moves during a run: a button's cap, a pot's shaft. */
	role?: 'cap' | 'shaft' | 'lens';
}

type PartModel = (instance: Instance, legs: readonly LegPoint[]) => Piece[];
```

Pieces are plain data, with no three.js type in them. Turning pieces into
meshes is one function in the stage. That gives the 3D view what the
recording painter gives the flat one: something a test in Node can read.

| Part | Model | Comes from |
|---|---|---|
| **830 board** | 8.5 mm high over `BOARD_BODY`, as four moulded blocks with rounded edges: two either side of the centre channel, each with its power rail clipped on, so the seams show. The channel is 3 mm deep. Foam under it, and the tabs a second board clips to. Holes: **one instanced draw for every hole on the table**, each a square with a well drawn in it. | `board.ts`: `HOLES`, `holeOffset`, `STRIPS`; `HOLE_SIZE` |
| **Printed labels** | Column numbers, row letters, `+` and `-`, the red and blue rail lines: painted once to a 2D canvas and used as a texture on the top faces, 4 px per unit, at most 4096 px wide, with mipmaps and anisotropic filtering. Larger and bolder than on the flat board, as it is seen at an angle. | The same strokes `drawBoard` paints, moved into a function that both views call |
| **Resistor** | Body: 6.3 mm by 2.4 mm, a turned solid with a cap's bulge at each end. Bands: one ring of real geometry each, following the body, so they stay sharp at any zoom. Legs: 0.6 mm wire out of each end, one rounded right angle, down into the hole. | `resistorBands`, `BAND_INK`, the two leg points |
| **LED** | 5 mm lens you can see into: the wide post with the cup on the cathode's side, the thin one on the anode's. A flange ring with its flat on the cathode side. Stands 4 mm clear of the board. Legs splay from 0.1 in at the body to wherever the holes are. The anode's leg is drawn longer whenever its end is in the air, which is when the difference can be seen on a real one. | `ledColour(params.colour)`, the leg points |
| **Capacitor** | A ceramic disc, 5 mm across and 2 mm thick, on two legs, with its three digit code on both faces (104 is 100 nF). A value the code cannot say is not printed. | `capacitorCode(params.capacitance)`, leg points |
| **Push button** | A 6 mm square body 3.5 mm high, a metal top plate held by four studs, a round cap that travels, four legs bent in as on the real part. | `partBody` for the body, `live.pressed` for the cap |
| **Potentiometer** | A trimmer: a square blue body, a pale shaft in a dark well, with a slot that turns with the value and reaches further the way the wiper is. | `knobOf(instance)` for the angle, as `drawPot` |
| **Battery** | A 9 V block at its real size, 48.5 by 26.5 by 17.5 mm, lying on the table: a labelled case between two steel ends, `+` and `−` printed at the snap each is by, the round stud plus and the wide open one minus, a red and a black lead to their holes. | `table.batteries`, leg points |
| **Jumper** | A tube 1.4 mm thick in its `JUMPER_INK` colour, a 6 mm dark moulded sleeve and a gold pin at each end. Its path is described below. | `wirePath` |
| **Arduino Uno** | The PCB extruded 1.6 mm from the outline in `UNO_ART`, with real screw holes. Its silkscreen is the existing art and `silkscreen` labels painted to a texture, and each pin's name again on the outside of its header, where it is read from the front. Standing on it: the headers with a hole per socket, a USB-B shell with its opening, the barrel jack with its mouth, the reset button, the socketed DIP chip with its 28 legs, the ICSP pins, two can capacitors, the regulator, the USB chip, the crystal, a few small parts, and the L and ON lights as small pieces that glow. No logo, as now. | `chipOf(kind).board`: `body`, `pins`, `silkscreen`, `lights`; `socketOffset`; `models/uno.ts` |

Decisions inside that table:

- **The battery grows to its real size.** `BATTERY_BODY` in `table.ts` is 5
  by 3 pitches today, 12.7 by 7.6 mm, about a quarter of a real 9 V block
  each way. That is fine as a drawing and wrong as an object beside a board
  at true scale. The table is
  shared, so the flat view's battery grows too. No document changes: a
  battery's place is not stored, only its leads' holes.
- **Holes are drawn wells, not pits.** 830 real pits is 8 300 triangles. Each
  hole is still two triangles, and its shader finds the walls and the floor
  from the way it is looked at, so it has depth from every angle, and a
  rounded edge. A tinted hole has its colour all the way down: the tint is
  read from any side.
- **Lenses are clear.** They were opaque at first, because transparent meshes
  have to be sorted. A lens is now drawn after everything solid and
  multiplies what is behind it by its colour, as tinted plastic does. A lit
  one has its light drawn over it: white at the die, its own colour, darker
  at the edge. The glows are drawn before all of them: one drawn after its own
  lens cuts it in two. Then the far ones first, each with its light, so an LED
  is seen through the one in front of it. That is a sort of a few points a
  frame.
- **Materials, one for every solid.** Colour, roughness and metal are said by
  each vertex, so plastic, lacquer and legs are one mesh and one draw call.
  Metal reflects a small room of lamps made in code (`light.ts`, PMREM once
  at the start), in place of the matcap of the first version. A print has its
  own material, one for each texture. The picture is tone mapped (Neutral),
  so a highlight does not burn out and a value's colour keeps its hue.
- **Light.** The room of lamps and one directional light, fixed to the scene.
  The table under the board is a pool of light that fades to the page's
  colour, so dark parts have something to be seen against.
- **Shadows, still.** The first version had none, for their cost each frame.
  Here nothing moves but a push button's cap, so the shadow map is drawn when
  the board or a cap changes and kept: a camera move, a hover, a tint or a
  frame of a run costs nothing for it. The soft dark patches stay, under what
  is on the table and now under each part on the board, for the contact a
  shadow map is too coarse for. The numbers are under "Measured".

### Jumpers and leads as curved wires

A jumper's path in the document is two ends and optional `bends`, points on
the table "for drawing only". In 3D:

- It leaves each hole straight up for 6 mm, where the sleeve is.
- Between the ends it is one arch, the shape of a springy wire held upright
  at both: it leans over as soon as it leaves the sleeve. Its top is
  `clamp(0.3 × span, 9 mm, 30 mm)` above the higher end, so a short jumper
  sits low and a long one arches.
- **A bend pulls the wire and is not nailed to it.** Seen from above the wire
  is a B-spline with the bends as its handles: it goes most of the way to
  each and turns no corner there. The first version went through each bend at
  the height of the top, and a jumper with two bends was a table with four
  corners. A bend is picked where the wire is, not where the point is
  (`bendPlaces`).
- Each jumper is lifted a little more than the one before it in the list,
  0.4 mm a step in a cycle of eight, so two that cross do not flicker
  through each other.
- A battery's lead leaves its snap, goes round the corner of the block, never
  through it, and comes down into its hole from above. One with far to go
  lies on the table on the way.

A tube has a ring of 8 sides wherever the wire has turned 12°, or is 0.1 mm
off a straight line: few where it is straight, more where it is not. A jumper
is about 500 triangles with its pins and sleeves.

### Assets, if one is ever wanted

Not in this plan. The `PartModel` signature leaves the door open: a model
could return a piece that names a loaded mesh. If that day comes:

- **Licence.** repath is MIT. An asset must be CC0, or made for the project
  and given under MIT. CC BY needs a credit shown in the app and is allowed
  only with one. CC BY-SA (which is what Arduino's own board files are
  under), CC BY-NC and "free for personal use" are refused. So is anything
  with a trademarked logo on it.
- **Format.** Binary glTF (`.glb`), no Draco and no meshopt, since each
  needs a decoder download of its own. In `web/static/models/`, with a
  `LICENSES.md` beside them that names the author and licence of each.
- **Cost.** `GLTFLoader` is 23.3 kB gzipped before the first model.

## Interaction in 3D

### From a pointer to the model

**Recommendation: cast a ray from the pointer, intersect it with the top
plane of each holder, and snap the hit to the lattice with the function the
flat view already uses.**

A pointer gives two answers, and they are found apart: **where** on the
table it is, and **what** is under it.

*Where*, in `three/pick.ts`, pure:

1. The ray from the camera through the pointer.
2. Its hit with each **holder's top**: the rectangle of each board at 8.5
   mm, of each Uno header at 10.1 mm. The nearest one wins.
3. Failing those, its hit with the **table** at 0, for an end put down in
   the air.
4. That hit is the **table point** `(x, y)`, and it goes to the tools as
   `pointer.world`. It is always a point on one of those planes, never a
   point on a part. `holeAt` and `holeAtOffset` snap it to a hole within
   half a pitch, as now.

*What*, as a `Pick`, the type `edit.ts` already has:

1. **Ends first**, as in `pickAt`: a leg's end, a jumper's end or a bend
   whose handle the ray passes within reach of. The handles are points at
   their real height. Of several, the nearest to the camera.
2. Then **bodies and wires together**: a box or cylinder around each part's
   body, a chain of capsules along each jumper, made from the same `Piece`
   list they are drawn from. **The nearest along the ray wins**, whichever
   kind it is. A jumper that arches over a push button is picked, not the
   button under it.
3. Then the **hole** at the table point.

The tools must take that answer as it is. Today they find what is under a
point themselves, from the table point alone: `pickAt` asks part bodies
before jumper wires, and `buttonAt` and `knobAt` test a flat body. From an
angle that is wrong twice: it would pick the button under the jumper, and it
would miss a tall part whose table point lies behind its footprint. So the
question goes through the source: `BoardSource.pick(pointer)`. The flat
view does not give one and the tools call `pickAt` as now. The 3D stage
gives the pick above. Pressing a button and turning a pot go the same way.

Why this and not the alternatives:

- **Raycasting the 830 hole meshes** tests 830 small quads on every pointer
  move and misses when the pointer is between two, so there is no snap
  radius and a finger never hits. The plane is one intersection and
  `holeAtOffset` is arithmetic.
- **Picking by colour on the GPU** (draw ids to a buffer, read one pixel
  back) is exact for any shape, stalls the pipeline on every read, and
  cannot be tested without a GPU. The proxies are convex and few; maths is
  enough.

**During a drag, nothing is picked, and the planes depend on what is
held.** The pick is made once, at the press.

- **A part being moved** uses one plane for the whole gesture: the top of
  the holder under the press, taken as endless. The press point and every
  later point are on it. A move is the difference between two of them
  (`tools.ts`, `by`), so a press that does not move gives no move, however
  tall the part and however low the camera, and nothing jumps at the edge
  of the board.
- **An end being put somewhere** (a leg bent, a jumper run or moved, a part
  placed) needs a place, not a difference. It uses every holder's top, the
  nearest hit, and the table failing those: the "where" above. So a jumper's
  end over an Uno header is found on the header's plane at 10.1 mm, not on
  the board's at 8.5 mm. On the wrong plane it would be about 15 units out
  at the Angle preset, more than the half pitch a socket is found within.

**Tolerance follows depth.** `ToolContext.tolerance` is a pixel distance
turned into world units, one number for the flat view. In perspective a
pixel covers more table far away. The stage sets `unit` and `tolerance` for
each event from the distance to the hit:
`unit = 2 × distance × tan(fov / 2) / viewport height`.

### What the tools need, and two small refactors first

The board's tools read `pointer.world`, `pointer.screen`, `ctx.tolerance`,
`ctx.invalidate` and `ctx.setCursor`, and nothing else of the context (checked
in `tools.ts`). Besides the pick going through the source, above, which is
part of the first of them, two things stand between them and a 3D stage:

1. **They draw their own previews with the 2D painter.** `drawOverlay` in
   both tools calls `drawPart`, `markEnds` and `drawJumperPreview`. The fix
   is to split what the preview *is* from how it is drawn: the tool returns
   a `BoardPreview` (the ghost placement, the ends and which of them a hole
   would refuse, the jumper being run, the point for the touch inset), the
   flat view draws it with the painter as now, the 3D view as meshes. No
   behaviour changes, and the existing tool tests say so.
2. **The pointer bookkeeping lives inside `CanvasEditor`**: the drag
   threshold, the click count, the finger held back on empty space, the
   second finger that turns a drag into a pinch. It is the most carefully
   fixed code in `lib/canvas`, and a second copy would drift. It moves into
   `canvas/pointers.ts`, given two things by its owner: how to turn a screen
   point into a world point, and a navigator to send pans, pinches and wheel
   turns to. `CanvasEditor`'s navigator is its `Viewport`; the 3D stage's is
   the `OrbitRig`.

Each is a pull request of its own with no visible change, before any editing
in 3D.

### Editing gestures

The same gestures as the flat view, since they are the same tools:

- **Place.** The ghost part follows the pointer over the board with its legs
  snapped, and the strips it would join are lit, in the accent or in the
  danger colour where a hole would refuse it.
- **Move, bend, turn, delete, jumper, operate**: as in
  [breadboard.md](breadboard.md), "Drawing and editing".
- **While a part or an end is held it is drawn lifted** 6 mm, with its legs
  out of the holes, and it goes back down on release. This is drawing only.
  It is what makes it plain which holes the legs are over, since from an
  angle a body hides the holes behind it.
- **A press on a push button** moves its cap down; **a drag or the wheel on a
  pot** turns its shaft. `app.pressButton` and `app.turn`, unchanged.

### Camera against edit: who gets the gesture

One rule: **a press that starts on something the tool can use belongs to the
tool. Everything else belongs to the camera.** The stage asks the picker what
is under the press before deciding, as `CanvasEditor.nothingUnder` does now.

Mouse and trackpad:

| Gesture | What it does |
|---|---|
| Left press or drag on a part, a leg end, a jumper, a hole | The tool's, as now |
| Left drag on bare plastic or the table | Pan |
| Middle drag, or Alt + left drag | Pan, always (as `CanvasEditor` now) |
| Right drag, or Ctrl + left drag | Orbit: across turns, up and down tilts |
| Wheel | Zoom towards the point under the pointer. Over a pot during a run it turns the pot, since the tool is asked first, as now |
| Shift + wheel | Pan sideways (as now) |
| Trackpad pinch | Zoom (it arrives as Ctrl + wheel) |

- A right press that does not move is still a right click, so anything that
  listens for the context menu keeps working. Orbit starts after the 3 px the
  editor already counts as a drag.
- Ctrl + drag is there for a Mac trackpad, where it is how a right drag is
  made with one finger.
- Alt stays pan rather than orbit because it already is, in both editors.

Touch:

| Gesture | What it does |
|---|---|
| One finger on a part, an end, or a hole with the jumper tool in hand | The tool's, at once (as now) |
| One finger on anything else | Pan, once it moves (as now) |
| Two fingers, pinching | Zoom about the middle of them |
| Two fingers, turning | Orbit about the point under the middle of them |
| Two fingers, moving together | Up and down: tilt. Sideways: pan |
| A second finger landing during an edit | Cancels the edit, as now |

- These are a map application's gestures, chosen over a model viewer's (one
  finger orbits) because here one finger has to build.
- Tilt against pinch is decided in the first 12 px: both fingers moving the
  same way, more up or down than sideways, with the distance between them
  changing by less than a fifth, is a tilt until they lift.
- **The magnified inset stays, and is always top-down.** A finger hides the
  hole under it, more so at an angle. While a leg or a jumper end is dragged
  by touch the stage draws the same scene a second time, from straight above
  the end, into a small round region above the finger (a second camera and a
  scissor rectangle, no second scene).

**No inertia and no damping.** The camera stops when the hand does. It is
simpler to reason about, it is what reduced motion wants anyway, and it is
what lets the view stop rendering the moment nothing moves.

### The camera

- Perspective, 35° field of view: enough depth to read height, little enough
  that the far rows are not squeezed.
- **Limits.** Tilt from 0° (straight down) to 80°, so the camera never goes
  under the table. Distance from eight holes across the view to three times
  the fit. The target stays within the table's bounds and a margin. The
  camera cannot be lost, and Fit always brings it back.
- **Presets**, as buttons by the 3D / Flat toggle and as keys:

  | Preset | Tilt | Turn | Key |
  |---|---|---|---|
  | Top | 0° | 0° | `1` |
  | Angle | 50° | 0° | `2` |
  | Low | 72° | 0° | `3` |
  | Fit | as it is | as it is | `0` |

  Every preset frames `table.bounds`. A change of preset takes 200 ms; with
  reduced motion it is immediate.
- **It opens on Angle** on a wide window and on **Top** on a narrow one
  (the width at which `+page.svelte` already turns the side panels into
  drawers, `DRAWER_QUERY` in `drawers.ts`), where a hole is small and the
  top view makes it largest.
- The rig builds the camera's axes from the turn and tilt itself, not from
  "look at with up = Y", which has no answer when looking straight down.

### Keyboard

The canvases have no keyboard building today: `Escape`, `R` and Delete
only. In 3D a mouse-free way in matters more, since orbit is one more thing a
pointer is needed for. It is built at the level of the tools, so **the flat
view gets it too**.

| Key | Does |
|---|---|
| Arrow keys | Move the hole cursor one hole. The camera follows to keep it in view |
| Enter or Space | What a press there does: pick up the part or end under the cursor, put down the one held, start or end a jumper; during a run, press a button |
| `R` | Turn the part held or selected (as now) |
| Delete, Backspace | Delete the selection (as now) |
| Escape | Put back what is held (as now) |
| Shift + arrows | Orbit: left and right turn, up and down tilt, 15° a press |
| `+` and `-` | Zoom |
| `0` to `3` | Presets, above |
| `[` and `]` | During a run, turn the pot under the cursor one step |

The hole cursor is a synthetic pointer at the hole's table point, sent
through the same tools, so the keyboard cannot do anything a pointer could
not, and needs no rules of its own. It is drawn as a ring on the hole.

### Mistakes, messages and voltages

Nothing about *what* is said changes: `boardMistakes` returns the strips and
the parts, the issues box lists them, hovering an entry marks them. What
changes is the marks.

- **Strip voltage.** Each hole's quad takes `voltageColour` for its net,
  from `live.netVoltage`, under the same rules as `drawLive`: a floating net
  is left untinted, a marked strip keeps its mark. It is one colour buffer of
  830 entries a board, written when the frame shown changes.
- **A strip that is marked** (hovered net, a mistake, a failed solve's net)
  gets a thin raised frame around its five holes, or along a rail, in the
  accent, the warning or the danger colour. One instanced mesh of frames a
  board, at most 130.
- **A part that is marked** (selected, blamed, named by a mistake) gets a
  flat frame on the board around its footprint, from the `Body.bounds` the
  flat view already outlines, and its body is tinted a quarter of the way to
  the mark's colour. A true outline needs a second pass over the whole
  frame; the frame on the board reads from above and from an angle, and
  costs a quad.
- **A jumper that is marked** is tinted and drawn 30 % thicker.
- **The hover readout** (hole, strip, net, volts) stays the HTML box that
  `Breadboard.svelte` positions at the pointer. It needs no change.
- **Part names** (`R1`, `D1`) and strip notes ("0 V: BT1 -") are HTML
  labels over the canvas, each placed at its part's projected point after a
  render. Real text, sharp at any zoom, in the app's font. They do not hide
  behind parts; at most a few dozen exist.
- **Refusals** ("c12 already has R1's leg in it") stay at the foot of the
  board.

## Showing the run

From the same `LiveBoard` the flat view's `drawLive` takes. Nothing new is
computed.

- **LED.** The lens's emissive colour is `ledColour(...).rgb` scaled by
  `brightness(instanceCurrent)`, with the same 0.05 floor below which it is
  leakage and not light. Around it, a **cheap glow**: one quad that faces
  the camera, additive, with a soft round texture, sized and faded as
  `drawLight` sizes its halo. A second faint quad lies on the board under
  the LED, so the light seems to land on something.
- **A burnt LED** has a charred lens with a crack, whatever the light toggle
  says, as now: it is a fact about the circuit.
- **The Uno's L and ON** glow from `lights` and `segmentCurrent`, through
  the brightness function `drawBoardLights` uses, moved out so both call it.
- **A push button's cap** is 0.6 mm lower while it is in `live.pressed`. The
  real travel is 0.25 mm, which cannot be seen.
- **A pot's shaft** is turned to its value, over the 270° a trimmer has.
- **No current dots**, as on the flat board, for the same reason.

**Bloom is rejected.** Real bloom is a chain of full-screen passes on float
render targets. Its code is small, 4.7 kB gzipped; its frames are not. It
costs several milliseconds each on an integrated GPU at full resolution,
turns off the canvas's own antialiasing unless more is done, and costs the
same whether one LED is lit or none. The glow quad costs one small draw per
lit LED. Bloom can come back as a quality setting if the cheap glow reads as
cheap.

### Performance budget

The target: **60 frames a second on an integrated GPU** (Intel UHD 620 or
newer, at 1920 by 1080) and on a mid-range phone from 2021, while orbiting
the fullest stage 1 example.

- **Render on demand.** There is no render loop. `invalidate()` asks for one
  frame on the next animation frame, and it is called by a camera move, a
  change to the board, a hover, and each new frame of a run. **An idle board
  renders nothing**, which is what keeps a laptop's fan off and is the same
  bargain the 2D layers make.
- **During a run** the scene is not rebuilt. Per frame, only this is
  written: the hole colours, each LED's emissive and glow, a cap's height, a
  shaft's angle.
- **On an edit** only the part that changed is rebuilt. Each model is cached
  by the part's id and a signature of what shapes it (kind, the parameters
  that show, the leg points). A drag moves one part's meshes. *Until step 6
  there are no edits here:* the solids are joined into one mesh and made again
  whole when the document changes, which is what turning a pot in a run does.
- **Numbers**, for a full board (30 parts, 60 jumpers, an Uno), asserted in
  a test rather than hoped for:

  | | Budget |
  |---|---|
  | Triangles | 60 000 |
  | Draw calls | 200 |
  | Textures | 8, none above 4096 px |
  | Device pixel ratio | capped at 2 |

  Every solid of the board, its parts and its jumpers is one mesh, and holes
  are one more. What moves or changes by itself in a run is apart: each cap,
  and each LED's lens.

  Textures were 6 until the models were redone. The two more are of a fixed
  size and are not painted again: the room metal reflects and the shadow map,
  2048 by 2048. The others are a board's print, an Uno's, the sheet of the
  parts' labels, the glow, and three.js's own 16 px table for shine.
- Antialiasing is the context's own (MSAA). No post-processing at all.
- **Leaving the view frees it.** Switching to Schematic unmounts the board,
  as now. The stage disposes its geometries, materials and textures and
  gives the context back, since a browser allows about sixteen.

## Testing

As elsewhere, the tests go in the private suite; this says what kind.

**In Node, with no GPU** (vitest). three.js's maths and geometry classes need
no context, and everything below is plain data or maths:

- **The space.** A hole's scene point is its table point plus its holder's
  height, for all 830 holes and every Uno socket.
- **Models.** For each part: every leg's tip is exactly on its hole; a
  resistor has the bands `resistorBands` gives, in order, in `BAND_INK`
  colours; an LED's flat is on the cathode's side; a rigid part turned a
  quarter turn has its legs where `turnStep` puts them; no piece has a NaN
  or a zero size; each stays within its triangle budget.
- **Solids.** Each shape is closed and faces outward, and every piece of every
  example has the triangles it is counted as.
- **Jumpers.** A curve starts and ends on its holes, is pulled by each bend
  and has no corner anywhere, never dips below the board between them, and
  its top follows the span.
- **Camera.** Orbit, pan and dolly keep within the limits; each preset
  frames `table.bounds` at three aspect ratios; straight down is well
  defined; a dolly keeps the point under the pointer under the pointer.
- **Picking.** For every hole and each preset: project the hole to the
  screen, cast the ray back, get that hole. A part in front of a hole is
  picked before it, and a jumper over a push button before the button.
  Tolerance grows with distance. The ray from a point that misses
  everything gives a table point.
- **Drags.** At each preset: a press on the top of a tall part that does
  not move gives no move; a part dragged off the edge of the board moves
  evenly; a jumper's end dragged to the screen point of an Uno socket is in
  that socket.
- **The scene as pieces.** For a given board and a given run: the LED's
  emissive for a given current, the tint of each hole for given voltages, a
  pressed cap's height, a pot's angle, the frames for a given mistake. This
  is the 3D view's recording painter.
- **The tools, through a 3D pointer.** A press at the screen point of a
  hole, sent through the picker into the unchanged tools, plugs the leg in
  that hole. The existing tool tests keep covering the rest.

**In the browser suite** (Playwright, headless Chromium on software WebGL):

- A schematic example makes **no request** for the 3D chunk; a board example
  makes one.
- The 3D view mounts with a WebGL2 context; the scene has the pieces the
  board has, read through the same handle the flat board's checks read.
- An example runs and its LED is lit: by the piece's emissive value, and by
  a **relative** pixel check, the lens brighter lit than unlit, read with
  `readPixels` in the same task as the render.
- Gestures at the three widths: a drag on a part moves the part and not the
  camera; a right drag turns the camera and not the part; a part placed by a
  click at a hole's projected point is in that hole.
- The fallback: with `getContext` stubbed to refuse WebGL2, the flat board
  is shown, with its note, and builds as before.
- Idle: over half a second with nothing changing, no frame is rendered.
- The budget: `renderer.info` for the fullest example is within the table
  above. Frame rate is **not** asserted, since software rendering on a CI
  runner says nothing about a real GPU.

Checked by hand for this document: the Chromium that the repository's
Playwright installs (151), headless, gives a WebGL2 context on SwiftShader
with **no extra flag** (see "Measured"). Chrome is withdrawing that automatic
fallback, so the browser project sets `--enable-unsafe-swiftshader` in its
launch arguments from the first 3D check, and a Playwright upgrade cannot
turn the suite red by surprise. The probe calls that context "software", so
the checks choose 3D by hand, through `localStorage`, as a person would.

**Screenshots.** The suite has no pixel comparisons today, and 3D is a poor
place to start them: the same scene differs between GPUs, drivers, operating
systems and antialiasing modes, and a golden image made on a Windows laptop
fails on the Linux runner. So:

- Not until the last step of the plan, and then few: one example at the
  three presets.
- Made and compared **only on the CI runner** (software rendering is at
  least the same from run to run there), at 1280 by 720, pixel ratio 1,
  antialiasing off, reduced motion on, with a small allowed difference.
- Never the only check of anything. A screenshot catches "the board went
  black"; the piece and pixel checks above say what is wrong.

## Accessibility and reduced motion

A WebGL canvas is one opaque element to a screen reader, as the 2D canvases
are now (`role="application"`, `aria-label="Breadboard"`). The 3D view must
not be worse than that, and can be better.

- **Everything by keyboard** (the table above): build, operate, move the
  camera. No gesture is pointer-only; orbit has keys and presets.
- **The board as text.** `describeBoard(schematic, breadboard)`, a pure
  function, gives one line a part and a jumper in the words the trace
  already uses: "R1, 220 Ω: c12 to c16", "red jumper: top+3 to a12". It is a
  visually hidden list beside the canvas, kept up to date, and both views
  get it. The issues box is already real text.
- **The cursor speaks.** A live region says what the hover readout shows as
  the hole cursor moves: "c12, strip 12 a-e, R1.a and D1.anode, 2.31 V".
- **Not by colour alone.** A voltage tint has its number in the readout, a
  mistake its sentence in the issues box, a lit LED its current in the
  inspector. A resistor's bands are colour by nature; its value is in the
  inspector and in the text list.
- **Focus** is visible on the canvas and on the hole cursor, and the preset
  and 3D / Flat buttons are ordinary buttons.
- **Reduced motion** (`prefers-reduced-motion: reduce`):
  - a preset change is a cut, not a move;
  - a held part is not animated up or down, it is simply drawn lifted;
  - a button's cap and a pot's shaft jump to their place;
  - the view never moves by itself in any mode: no idle rotation, no
    inertia, no intro sweep.
  An LED that blinks because the sketch blinks it is the circuit, not
  decoration, and is shown as the flat view shows it.
- **A person who cannot use 3D at all**, for any reason, has Flat one button
  away, and it remembers.

## Risks, and questions for the owner

Risks first:

- **Building by touch at an angle** is the hardest part to get right: a
  finger, small holes and perspective together. The top-down inset and the
  narrow-window default of Top are the answer here; if they are not enough,
  touch may need to snap to Top while a part is held.
- **Two drawings of every part** is a standing cost, taken on knowingly (see
  "What becomes of the flat view").
- **Bodies pass through each other.** In the flat view nobody sees it. In 3D
  an LED standing in a resistor is plain. Still not solved here.
- **`CanvasEditor`'s pointer code is moved** for step 6. It is delicate, and
  the schematic depends on it. The step changes no behaviour and has the
  schematic's tool and browser checks to say so.
- **three.js breaks between releases.** Pinned, and raised on purpose.
- **Software WebGL in CI** may go away under the suite. The flag above, and
  the fact that geometry, camera, picking and the scene's pieces are all
  checked in Node, limit what that could cost.

Questions, each with the answer this design assumes until told otherwise:

1. **Is the flat board kept?** Proposed: yes, as the fallback and as a
   choice, and it is asked again after 3D has been the default for a few
   releases.
2. **Which is the default once both work?** Proposed: 3D wherever the probe
   says "hardware", Flat elsewhere. Until step 10 the default is Flat and 3D
   is opt-in, because a push to `main` is a deploy.
3. **What does a board open on?** Proposed: Angle on a wide window, Top on a
   narrow one. The camera is not saved with the document.
4. **Does the battery grow to its real size in the flat view too?**
   Proposed: yes; one table for both views.
5. **Bloom?** Proposed: no. A glow quad per lit LED.
6. **Shadows?** Proposed: none, beyond a soft dark patch under each thing on
   the table. *Changed when the models were redone:* a shadow map that is
   drawn only when the board or a cap changes, and the patches.
7. **Overlapping bodies?** Proposed: left as they are for the first release.
   Later, a rule and not physics: a part whose body overlaps another is drawn
   standing higher on longer legs.
8. **May `BACKLOG.md`'s "Won't" row and `breadboard.md`'s non-goal be
   rewritten in step 10**, with "mechanical truth" and "photorealism" kept as
   the non-goals? Proposed: yes.

## PR by PR

Each step is one pull request, mergeable on its own, with `main` shippable
after it. **Until step 10, 3D is opt-in**: the 3D / Flat toggle is there, and
Flat is the default.

1. **A read-only 3D view of an existing board, behind the lazy chunk.**
   three.js pinned. `breadboard/three/`: `space.ts`, `camera.ts` (the rig,
   presets, fit), the board with its instanced holes and print texture, the
   Uno as a slab with headers, parts and jumpers as their simplest true
   shapes (a body in the part's colour over legs in the right holes, a
   jumper as its curve). `Breadboard3D.svelte` behind `import()`. The probe,
   the toggle, `app.boardRender`, the fallback notes. Camera by mouse and
   wheel only. No hover, no run, no editing: with 3D chosen the board is
   looked at, and the palette is off as it is on the schematic view.
   *Checked by:* Node tests of the space, the rig, the board's and the
   curve's geometry; the build check that the entry does not reach three.js
   and that the chunk is within budget; browser checks that a schematic
   example requests no 3D chunk, that a board example in 3D has a WebGL2
   context and the board's pieces, that a stubbed `getContext` gives the
   flat board, and that an idle view renders no frame.
   *Done in #134.* The build has no dev handle, so the 3D canvas says what
   it drew in `data-` attributes (frames, draw calls, triangles, how many
   boards, parts, jumpers and holes), and the browser checks read those.
   The build check is `web/scripts/check-bundle.mjs`, run in the Web job.
2. **The real models.** Resistor with bands, LED, capacitor, push button,
   potentiometer, the battery at its real size with its leads (and
   `BATTERY_BODY` with it), the detailed Uno with its silkscreen texture,
   jumper sleeves and pins. The print painting shared with `draw.ts`.
   *Checked by:* the model tests under "Testing"; the triangle budget; the
   flat view's drawing tests still passing with the larger battery, and each
   example's leads still reaching.
   *Done in #135.* The battery lies with its long side along the board and
   its snaps on its left end, in both views. A leg's bend is two straight
   wires that meet, not an arc: legs stay one instanced mesh. What stands on
   the Uno is a table in `models/holder.ts`, each footprint one the art
   draws; a test holds the two together.
3. **Picking, hover and selection.** `pick.ts`, used by a small tool of the
   3D view's own, as the schematic view has one in `drawn.ts`. A hovered
   hole lights its net and shows the readout; a click selects a part or a
   jumper for the inspector; strip and part frames for the selection.
   *Checked by:* the picking round trip in Node; a browser check that a
   hover at a hole's projected point shows that hole's name.
   *Done in #136.* `three/pick.ts`, `three/look.ts` for the tool and
   `three/marks.ts` for the frames. Ends come before bodies with no test of
   what hides them, as in `pickAt`. A hole is hovered where it is seen: a
   body or a wire in front of it names none. The frames are thin bars
   0.4 mm high, instanced, and a marked net's holes change colour in place:
   the board is not made again for a hover. A selection makes it again, to
   tint the part or thicken the jumper. The canvas gives its camera's pose
   in `data-pose`, so a browser check finds a hole on the screen with a
   projection of its own.
4. **The run.** Hole tints, LED emissive and glow, the burnt LED, the Uno's
   lights, the pressed cap, the pot's shaft; pressing a button and turning a
   pot during a run. Per-frame updates without a rebuild.
   *Checked by:* the piece tests for a given `LiveBoard`; the browser check
   that runs each board example in 3D and finds its LED lit, by value and by
   the relative pixel check.
   *Done in the run's pull request.* `three/live.ts` turns a `LiveBoard` into
   what changes: tinted holes, lenses with an emissive colour, glows, a crack,
   a lowered cap. `liveboard.svelte.ts` reads that run once a frame for both
   views, and `lightLevel` (`schematic/led.ts`) is the one floor under which a
   light is not shown. The stage applies the look to what it has drawn, with
   no board made again; a frame is drawn only for a new instant. During a run
   `three/look.ts` operates: a press holds a push button, a drag or the wheel
   turns a pot, and the camera leaves those presses alone. Undo is refused
   during a run, as on the flat board. The canvas says which lights are lit in
   `data-lit`, and a check reads a pixel through `data-probe`.
5. **Previews as data, and the pick through the source.** `BoardPreview`
   out of the two tools; the flat view draws it. `BoardSource.pick`, which
   the flat view leaves to `pickAt`. No visible change, nothing 3D.
   *Checked by:* the existing tool and drawing tests, unchanged in what they
   assert.
   *Done in the previews' pull request.* `breadboard/preview.ts` has
   `BoardPreview` and `drawPreview`, the flat painter's way of showing one
   (the ghost part, the strips lit with the ends a hole would refuse, the
   jumper, the inset). `createBoardTool` and `createBoardPlaceTool` return a
   `BoardTool`: a `Tool` with `preview()`, and their `drawOverlay` is
   `drawPreview` of it. `BoardSource.pick(at)` takes the table point and the
   screen point, not a pointer, because a wheel turn over a pot has no pointer;
   an `EditorPointer` and an `EditorWheel` both fit. A source that picks is
   believed in everything the tools ask of the table during a press: the part,
   leg, jumper, bend or hole pressed, the part a right click turns, and, during
   a run, the push button held and the pot turned, by drag and by wheel. The
   jumper tool still starts from `holeAt(pointer.world)`, since a 3D press
   always has a table point. What a drag moves by is still the difference of
   `pointer.world`: the plane that makes it right is step 7's. Before the
   change, the tools' overlay, previews, hover and refusals were pinned by
   tests that pass on the old code and on the new.
6. **The pointer bookkeeping out of `CanvasEditor`.** `canvas/pointers.ts`
   with a navigator; `CanvasEditor` uses it. No visible change, nothing 3D.
   *Checked by:* the schematic's and the board's tool tests and browser
   gesture checks, unchanged.
   *Done in the pointers' pull request.* `Pointers` in `canvas/pointers.ts`
   takes a `PointerOwner`: the element, a `Navigator` (`panBy`, `zoomAt`,
   `pinch`, which a `Viewport` already is), the tool and its context, the
   screen-to-world map, `viewChanged`, `setCursor`, and `nothingUnder`. It
   owns the listeners, the drag threshold, the click count, the fingers and
   the pinch, and what a press belongs to (`claim`: the `tool`, a `pan`, or a
   finger on nothing to `hold` back). `CanvasEditor` keeps the layers, the
   fit, the resize, the keys and the pick radius, and is the first owner. The
   flat editor's rule for a press (middle button or Alt pans; a finger on
   nothing is held; the rest is the tool's) is the one place `claim` is
   decided, so step 7 adds a case there for the camera (a right press or
   Ctrl turns it, a mouse on bare plastic pans) rather than a second copy of
   the bookkeeping, and gives the navigator an orbit. What the editor does
   with a pointer was written down first, as tests that pass on both: they
   say, and the move keeps, that a drag is counted from the last move and not
   from the press (the board's tool measures from the press itself), that a
   finger is captured twice, that a lost capture is not heard, that a pan
   reports the world under the pointer before its own move, and that the
   finger left over from a pinch is hovering, not pressing. There is no Space
   drag and no long press in the editor: Space is a key, and a held finger is
   a tap whenever it lifts.
7. **Editing in 3D, mouse and trackpad.** The stage as a second owner of
   `pointers.ts` and of the board tools. Place, move, bend, turn, jumper,
   delete, with the lifted part and the lit strips; camera against edit as
   in the table. The palette comes back on in 3D.
   *Checked by:* tools driven through a 3D pointer in Node; browser checks
   that each gesture edits or moves the camera and never both; a trace
   recorded in 3D replays to the same board in the flat view.
   *Done in #166.* `three/editor.ts` is the second owner
   of `canvas/pointers.ts`, and the tools are the flat view's, unchanged: it
   hands them `BoardSource.pick` from the camera's ray. What it adds to the
   table above:
   - A press is the tool's when it is on a part, a jumper, a bend, a leg or
     an end, or on a hole with the jumper tool in hand, or with a part in
     hand (a drop takes hold of nothing). On bare table it is held back, and
     pans once it moves; unmoved it is replayed to the tool, which clears the
     selection. The middle button and Alt pan; the right button and Ctrl turn;
     a right press that does not move is the tool's.
   - A gesture that grabs a part, a jumper or a bend reads the pointer on the
     horizontal plane at the height of the point it grabbed (`three/hands.ts`),
     so that point stays under the pointer and a press that does not move
     moves nothing. The doc said the top of the holder under the press; the
     picked point is the same for a part lying on a board and also right for
     a tall part seen from the side. Ends, legs that bend and drops read where
     the ray lands: the top of the nearest holder, else the table.
   - A pan holds the plane the press landed on, so the board's plastic and not
     the table beneath it stays under the pointer.
   - The camera does not move while a tool holds a gesture: no wheel, no
     preset keys.
   - What is held is drawn by `three/ghost.ts` from `BoardPreview`: the part
     lifted 4 mm with its legs out of the holes, or the jumper with the held
     end lifted, the original taken out of the drawn scene (the board is made
     again only when that set changes), the strips and holes it would take
     framed, and red for a hole that refuses. `Stage.setGhost` draws it lit.
   - `BoardPreview.jumper` says which jumper it replaces and which end is in
     hand, for this; the flat view ignores both.
   - Four faults in `pointers.ts` were fixed first, in both views, each with
     its own commit: a held-back press replayed on `pointercancel`; the pointer's
     world read before a pan or pinch moved the view; `lostpointercapture` not
     heard; a drag counted from the last move and not from the press.
   - A press on a push button no longer selects it, as on the flat board.
   - The sleeve of a jumper's plug is its end as seen: a press on it takes the
     end (`plugEnd` in `models/jumper.ts` says which end a piece of the jumper is
     of), and a press on the wire between takes the wire. The ends are also found
     within reach of the hole, as before, for a plug seen from straight above.
   - `Stage.setScene` keeps what each item was made into, by item and the
     signature of its pieces, and joins the blocks again (`concat`): taking a
     held part out of the scene, turning a trimmer or selecting a part tessellates
     that item and no other, and a scene that is the same as the one drawn
     draws nothing and leaves the shadow map as it is. The ghost and the marks
     are meshes of their own and never touch the shadow map.
8. **Touch.** One and two fingers as in the table, tilt against pinch, the
   top-down inset.
   *Checked by:* the gesture decisions as pure functions in Node; browser
   checks with touch at the three widths.
   *Done in #173.* What step 7 built is what a finger uses: `Editor3D` already
   gave a finger the tool's presses and a wider reach (14 px against 6) and
   held a press on bare table back. What this adds:
   - `three/touch.ts` decides what two fingers ask of the camera, as pure
     functions: `stepTouch` takes the gesture so far and the fingers now, and
     returns the pan, the zoom, the turn and the tilt of this step. Nothing is
     asked until the pair has gone 12 px, counted as the middle's travel, the
     change of the distance between the fingers, or the arc the line between
     them has turned. The fingers are heard one event each, so what is counted
     is what they do together. A tilt is the fingers going the same way (cosine
     0.75), more up and down than sideways, with the distance changing by under
     a fifth; anything else is a pinch. It is decided once and held until a
     finger lifts. On deciding, everything since the landing is given at once.
   - A pinch pans by the middle, zooms about it, and turns by the turn of the
     line between the fingers, about the point under the middle: after each the
     table point under the middle is put back under it, so they add. A tilt keeps
     the sideways part for the pan and gives the rest as the tilt, up the screen
     being towards the horizon, as for an upward right drag.
   - `Pointers` hands the navigator the two fingers always in the order they
     landed (it gave the one that moved first, so the turn of the line between
     them changed sign from one event to the next), and says when the pair ends
     (`pinchEnd`) so the decision is forgotten. The flat view's pinch does not
     care about the order.
   - The inset is `BoardPreview.inset`, as in the flat view: `ghostOf` passes it
     on, `three/inset.ts` places the square (above the finger, below it where
     there is no room above, inside the view) and `Stage.setInset` draws the scene a
     second time from an orthographic camera straight above the end, into that
     square with a scissor, after the counts of the frame are taken. It is square,
     not round as the flat inset is: a scissor is a rectangle, and a round one
     would take a render target and a quad for corners nobody sees. A frame in
     the page marks it. It frames eight holes across at any zoom.
   - Where the window is narrow the board still opens on Top (`DRAWER_QUERY`).
   - Nothing in the doc's list was left out. Not done: snapping to Top while a
     part is held, which the risk note kept in reserve; with the inset it was not
     needed to build the LED circuit at 390 px.
9. **Mistakes, names and access.** Marks for mistakes and failed solves,
   HTML labels, the hole cursor and its keys (both views), `describeBoard`,
   the live region, the reduced-motion pass.
   *Checked by:* one fixture a mistake giving its frames; the keyboard
   building a board with no pointer, in Node and in a browser; the text list
   for each example.
10. **3D by default.** The default follows the probe. CHANGELOG entry. The
    "Won't" row leaves BACKLOG and the non-goal in `breadboard.md` is
    rewritten; new limitations rows (bodies overlap, the flat view as the
    fallback). The budget asserted on the fullest example, and
    the three screenshots.
    *Checked by:* every board example opened, run and edited in both views
    in the browser suite; the budget; the screenshots on the runner.

Steps 1 to 4 can be reviewed as pictures. Steps 5 and 6 are the ones that
touch code the schematic depends on, and are where review is worth most.

## Measured

Taken on 19 December 2026, on `main` at dd037a4, with the repository's own
lockfile (Vite 8, Svelte 5).

**The app today**, from `vite build`:

| File | Minified | Gzip | Brotli |
|---|---|---|---|
| `nodes/2.*.js`, the app | 920.5 kB | 291.1 kB | 239.7 kB |
| Eight other chunks loaded with it | 89.1 kB | 34.6 kB | 31.2 kB |
| **JavaScript on a first visit** | **1 009.6 kB** | **325.7 kB** | **270.9 kB** |
| `workers/compile.worker-*.js`, loaded on the first Compile | 3.6 kB | 1.7 kB | 1.5 kB |
| `repath_bg.*.wasm`, the engine | 891.1 kB | 311.2 kB | 237.6 kB |
| Two style sheets | 48.0 kB | 10.2 kB | 9.0 kB |

The whole editor is one chunk. The only code split today is the compiler
worker. kB is 1000 bytes throughout, as Vite prints it.

**The candidates**: each entry built alone with Vite 8 in library mode,
minified, as one file, then compressed with Node's zlib at its defaults. The
three.js entry imports only what "Renderer" lists and makes one of each, so
tree-shaking keeps what a real scene would. The added rows are the
difference between that entry and the same entry with the addition.

| Entry | Minified | Gzip | Brotli |
|---|---|---|---|
| `three@0.187.0`, the scene above | 672.5 kB | 150.6 kB | 121.1 kB |
| the same with `OrbitControls` | 699.8 kB | 156.4 kB | 125.6 kB |
| the same with the bloom passes | 695.4 kB | 155.3 kB | 124.6 kB |
| the same with `GLTFLoader` | 774.3 kB | 173.9 kB | 139.3 kB |
| the same with `@threlte/core@8.7.0` and Svelte's runtime | 981.2 kB | 224.7 kB | 180.4 kB |
| Svelte 5's runtime alone, taken off the Threlte row | 39.6 kB | 12.6 kB | 11.3 kB |
| `@babylonjs/core@9.40.0`, the same scene | 1 937.3 kB | 411.5 kB | 305.0 kB |
| `regl@2.1.1`, one triangle | 161.4 kB | 43.3 kB | 37.3 kB |

three.js does not shrink much below this: the renderer reaches most of the
library, whatever is imported by name.

**WebGL2 support**: `usage_perc_y` of `webgl2`, `webgl` and `webgpu` in the
caniuse dataset on that day: 97.26 %, 97.53 % and 86.74 %.

**Headless WebGL**: Playwright's Chromium 151.0.7922.34, headless, on
Windows 11, asked for a `webgl2` context on a blank page. It gave one with
no flag, with `--enable-unsafe-swiftshader` and with `--disable-gpu` alike:
"ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)), SwiftShader
driver)",
`MAX_TEXTURE_SIZE` 8192, `MAX_SAMPLES` 4. It gave the same context with
`failIfMajorPerformanceCaveat: true`. The CI runner is Linux; step 1
repeats this there.

**The models and light, redone** (21 December 2026). Before is `main` at
bbeea2c. Triangles and draw calls are of one frame, at the Angle preset; the
shadow pass is apart, as it is drawn only when the board or a cap changes.
The counts are exact. The times were taken with other heavy work on the
machine: compare before with after, and take none of them as a floor.

| Scene | Triangles | Draw calls | Shadow pass |
|---|---|---|---|
| LED example | 4 492 → 5 906 | 19 → 7 | 3 822 triangles, 1 call |
| Uno blink | 4 730 → 7 732 | 23 → 10 | 5 432, 1 |
| Uno button | 7 394 → 11 456 | 28 → 11 | 9 152, 2 |
| Uno potentiometer | 4 954 → 7 886 | 22 → 9 | 5 988, 1 |
| Every kind of part, four LEDs lit | 18 862 | 28 | 13 266, 2 |
| The full board of the budget, counted in a test | 58 288 | | |

GPU time of a frame with the shadows kept, by timer query, AMD Radeon RX 6600,
Chromium on Direct3D 11, 1920 by 1080:

| Scene | Pixel ratio 1 | Pixel ratio 2 |
|---|---|---|
| LED example | 0.04 → 0.21 ms | 0.14 → 0.74 ms |
| Uno button | 0.03 → 0.19 ms | 0.09 → 0.65 ms |

Nearly all of it is per pixel: the reflected room, then the table. An Intel UHD
620 has about a twentieth of that card's throughput, so 4 to 5 ms at 1080p
would be expected of it. That is an estimate: none was at hand to measure.

With no GPU (SwiftShader, 1920 by 1080, on a busy machine) a frame went from 72
to about 300 ms, and no one part of it is to blame: the reflected room is a
third, shadows a quarter, antialiasing a fifth. A board is flat by default
there, as the probe says. For one who picks 3D all the same it is the same
picture with half the pixels (`drawnRatio`), about 165 ms: slower than it
was, and still not a thing to build in. The first board of a visit takes 4.6 s
there, where it took 2.2: 1.5 of it is the reflected room, which three.js
filters at 256 pixels a side at the least. It is not blurred before that: two
more passes over it (0.6 s) that no one can see.

A new board, its shadows and its first frame took 15 to 23 ms before and takes
15 to 30 ms, on the same card. The lenses' materials are kept from one board to
the next: made again they cost 20 to 40 ms more, for their shaders.

What the 3D board adds to a visit is 163.9 kB gzipped (160.8 before), of a budget of 200 kB.
