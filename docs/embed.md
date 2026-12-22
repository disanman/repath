# A live circuit in a web page

An embed is one circuit in an iframe. It runs in the reader's browser, on the
same engine as the app. The reader runs it, works its switches, buttons and
knobs, and opens it in repath from the link at its foot.

## Get the code

In repath, select **Copy embed code**, beside Share. Paste it in your page:

```html
<iframe src="https://repath-lake.vercel.app/embed?scope=1#cz…"
	title="Circuit in repath" width="100%" height="420"
	style="border:0" loading="lazy"></iframe>
```

If the scope is open when you copy, the embed has one. Set the width and height
to what your page needs.

## The address

`/embed`, some options, then `#` and the circuit. The circuit is what comes
after the `#` in a share link, unchanged: a share link becomes an embed by
putting `embed` in its path.

| Option | What it does |
|---|---|
| `scope=1` | The scope is open from the start. The reader can open and close it either way. |
| `run=1` | The run starts when the embed comes on screen. Without it, the reader starts it. |

An option that is not known is ignored. These two will keep their names and
their meaning, and so will the circuit's format: an old embed goes on working.

To show another circuit in the same iframe, change what is after the `#`.

## What it does by itself

- It solves nothing until it runs, and pauses while it is off screen.
- The wheel and one finger scroll your page, not the circuit. A finger on a
  switch, a button or a knob works it. Two fingers, or Ctrl and the wheel, zoom
  once it has started.
- Several can be on one page. Each is a circuit of its own.

## What it does not do

- It sets no cookies, stores nothing and reports nothing. The circuit is after
  the `#`, which a browser does not send to the server.
- It does not reach your page. It sends no messages and listens for none.
- It has no editor, no inspector and no serial monitor. A board is shown flat.

An embed holds the circuit as it was when you copied the code. If you change
the circuit, copy the code again.

## With a content security policy

Your page needs `frame-src https://repath-lake.vercel.app`. An iframe with a
`sandbox` attribute needs `allow-scripts allow-same-origin`, for repath to load
its own files, and `allow-popups` for the link.
