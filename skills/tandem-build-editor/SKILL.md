---
name: tandem-build-editor
description: Build a Tandem editor for a component Tandem cannot edit yet, such as a canvas or three.js scene. Use for a Tandem request of type "build-editor", or when the user presses "Build an editor for this".
---

# Build an editor for a component

Tandem shows controls for anything it can describe. Your job is to describe this
component's tunable parameters. Most components need only a description file. Build a
custom control only when no existing control type fits.

## Steps

1. Claim the request (`tandem_claim_request`). Read the component named in `target.source`.
   When there is no source, find the component from `target.html` and `target.selector`.
2. Find the parameters a person would want to tune: speeds, sizes, colors, counts, labels,
   on and off switches. Leave out values that only make sense to change in code.
3. Make each parameter a named top-level constant with a plain literal value, if it is not
   one already:

   ```js
   const ROTATION_SPEED = 0.6;
   const CUBE_COLOR = '#4f46e5';
   ```

   Tandem rewrites the literal of a bound constant directly. Keep the refactor minimal and
   do not change behavior.
4. Write `.tandem/editors/<component-id>.yaml`:

   ```yaml
   id: spinning-cube
   title: Spinning cube
   match:
     selector: "#scene"        # or  tag: canvas
   source: src/scene.js
   settings:
     - id: rotation-speed
       friendly: Spin speed
       technical: rotation.y increment
       group: Motion
       control: slider          # four-sides, length, number, slider, select, color, text
       min: 0
       max: 5
       step: 0.1
       summary: How fast the cube turns.
       explain: >
         The cube's rotation around its vertical axis grows by this many radians each second.
         It is not the camera moving. The camera stays still.
       docs: https://threejs.org/docs/#api/en/core/Object3D.rotation
       binding:
         file: src/scene.js
         const: ROTATION_SPEED
   ```

5. Run `tandem check --project .` and fix every problem it reports.
6. Complete the request with `status: "done"` and name the editor file in `result`.

## Rules for every setting

These come from Tandem's first principle: the editor speaks human and stays correct.

- `friendly`: two or three plain words that describe what the user sees change.
- `technical`: the real name a developer would search for.
- `summary`: one plain sentence saying what it changes.
- `explain`: a short explanation that teaches the concept and says what it is commonly
  confused with. Write for someone smart who has never seen the term.
- `docs`: a link to the official documentation of the library that owns the concept
  (three.js docs for three.js, MDN for CSS and HTML). It must resolve.
- Use commas, periods or parentheses where a dash would go.
- A setting without a `binding` still works. Its changes come back to you as change requests.
  Add a binding whenever the parameter can be a plain constant.

Generated editors are saved in the project so they are reused and improved. Tell the user
to commit `.tandem/editors/`.
