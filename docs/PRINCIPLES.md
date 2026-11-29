# Principles

Every design and scope choice is checked against this list. When two principles pull apart, the lower number wins.

## 1. The editor speaks human and stays correct

This is the most important principle. Elementor is the benchmark: terminology that a non-technical person understands and a developer still finds accurate.

- Every setting has a friendly label and the real technical term.
- Every setting has an info icon. Its tooltip explains what the setting changes in plain, educational language and links to the official documentation (MDN for CSS, the framework's own docs otherwise).
- A setting without a tooltip and a docs link is a bug. `tandem check` fails on it.

Details are in `EDITOR-UX.md`.

## 2. Code is the source of truth

Tandem edits the project's real source files. It keeps no parallel format and no runtime in the shipped product. Remove Tandem and the project still builds and runs.

## 3. Any harness

Tandem talks to agents through files on disk and MCP. It contains no model and requires no specific agent. Anything that needs an agent is written as a request the connected agent picks up.

## 4. Any stack

The core knows nothing about frameworks. Selection, inspection and live preview work on anything that renders in a browser. Stack knowledge lives in adapters. An adapter makes editing faster. It is never what makes editing possible.

## 5. Every edit lands

A change made in the editor always reaches the code:

- With an adapter that can apply it, Tandem rewrites the source directly.
- Otherwise the change becomes an exact change request for the agent (element, source location, property, old value, new value).

The user never has to describe a visual change in words.

## 6. Say so when unsure

When Tandem can't map an element to its source or can't apply a change safely, it says so and hands the change to the agent. It applies a change only when it is certain of the target.

## 7. Every edit is undoable, and undo is Tandem's own

- Undo and redo come from Tandem's edit log. Git is not involved: Tandem creates no commits, stashes or branches.
- Dragging a control counts as one undo step.
- If the same spot in the file changed after an edit, undo refuses and explains why. Newer work is never overwritten.

## 8. Writebacks are minimal

A writeback changes only the characters that need to change. It leaves formatting, ordering and everything else in the file alone. The result in `git diff` reads like a careful hand edit.

## 9. The agent sees every manual edit

Every edit is logged where the agent can read it. Agent instructions shipped by Tandem tell the agent to check recent edits before changing a file the user touched.

## 10. Tandem extends itself

Tandem ships skills and instructions so the connected agent can build what is missing:

- An editor for a component Tandem can't edit yet.
- An adapter for a stack Tandem doesn't support yet.

Generated editors and adapters are saved in the project so they are reused and improved.

## 11. Everything built can be edited

Projects that opt into Tandem's conventions get a schema and demo data for every component, a gallery page showing each one in each state, and an editor panel generated from the schema. Adoption is gradual, one component at a time.

## 12. Seamless start

Setup is one install and three commands, with no configuration questions. `tandem init` detects the stack and reports what it found. Any extra manual step is a bug in the setup.

## 13. Local, development only, open source

Tandem runs on the developer's machine against a local project. It does not edit production sites. Project data stays on the machine.
