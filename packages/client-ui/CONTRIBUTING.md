# Maintaining the component and pattern library

Someone adopting a control should be able to find its import, render its important states, and predict what a click or key will do. Someone adopting a pattern should be able to implement the same task in another host and check the result against the same cases. The [package README](README.md) is the entry point for both readers.

Maintain each decision where readers will look for it. Supported entries and usage belong in the README, long-term direction in the [roadmap](ROADMAP.md), and a pattern's observable contract in its own page. Update the affected document in the same change as the behavior. The host project tracks implementation tasks and review evidence.

Write every document and example with fictional identifiers, event order and portable imports. Omit real dates, clock times, machine paths and private evidence locations. Link to material distributed with the package. A host documents its own product rules, source links and integration commands on its side of the boundary.

## Decide what belongs here

| Kind of change | What the library owns | What the caller supplies |
| --- | --- | --- |
| Basic control, such as a field or toggle | Native semantics, accessible name wiring, focus behavior, state styling and relevant component CSS | Value, label, validation result, available actions and theme |
| Interaction pattern, such as finding an Agent's work | The user's question, necessary facts, transitions, expected outcomes and reusable presentation | Original identities and observations, permitted actions, execution and confirmation |
| Host integration | The small interface a control or pattern needs from its caller | Navigation, document and portal selection, persistence, clipboard, remote reads and the host's own layout |

Start from a real consumer. Locate its current owner and look for another surface solving the same task. A single native control can stay a single file. Keep field primitives with the existing `input/` entry. Group components, styles and examples around a shared behavior when consumers need to find them together. A desktop popover and a phone sheet can implement the same pattern. A menu for executing commands and a searchable text field need different keyboard behavior even when their panels look alike.

When current surfaces share an interaction, migrate them to the same owner and remove the superseded implementation. Share the control's interaction and state vocabulary while each host supplies its layout, authoritative records and actions. Use the real task and its recovery paths to decide which variations belong in the library.

Keep the dependency direction visible in both code and types. The application imports the library and adapts its records into values and callbacks. A basic control or a portable pattern must be exercisable with a neutral host and plain input. Check its transitive imports for application stores, app routes, business services and product-only types. Put any such wiring in the consuming adapter. Domain-specific entries declare their own dependencies.

## Describe the change

- **For a control**, document its import and styles, a minimal example, meaningful states and the value or event the host receives. Show states that can coexist, such as selected with visible keyboard focus, or a failed save with an editable draft.
- **For a pattern**, name the task in the user's words. Describe what the host knows, what remains unknown, who acts, how a result gets confirmed, and what happens if the subject changes. Give concrete input, action and expected outcome cases that another team can run. Keep portable examples in the package. Each host links back from its own integration notes and records the cases it verified. [Find an Agent's work](docs/patterns/agent-work-location.md) is the first example.
- **For a public entry**, document its React, CSS, DOM, Node and host requirements as applicable. Prefer a named entry a reader can try directly. Keep portable control types usable without an application's stores. Keep Note codecs, terminal machinery and domain adapters reachable by the consumers that need them.

## Verify the experience

Review each component being adopted in the library through the complete task in its real hosts, including behavior-preserving migrations. Check what people read first, whether the next action and its consequence are clear, and whether disclosure, cancellation, and recovery preserve focus, reading position, and unsaved input where applicable. Motion should clarify the change and settle when it ends. Record the behavior worth sharing and the differences that the host task needs.

| When changing | Exercise | Inspect the result |
| --- | --- | --- |
| Input, focus or selection | Use the real consumer with its keyboard path. Exercise pointer, touch or IME composition where applicable. Open, cancel, reopen and change the subject mid-interaction. | Inspect the active element, selection, draft, accessible name and number of actions received by the caller. |
| A visible state or transition | Show the control at rest and in its meaningful combinations. Try narrow width, long translated labels, keyboard focus, supported themes and reduced motion. Interrupt and reverse a transition. | Check hit targets, contrast, readability and adjacent control positions. On a visual change have an independent reviewer view the actual images, then recapture revisions. |
| Stream or scrolling | Append and prepend content while following and while reading older content. Switch views and return. Add unrelated retained views with the active workload fixed. | Inspect the reader's anchor and input responsiveness in the affected surface. Record frame or latency measurements with the workload and device. |
| Business feedback or navigation | Drive the normal host entry with confirmed, missing, stale and failed observations. Deliberately break the identity match or focus return in an isolated test. | Verify the intended action happens once on the exact target, unrelated work stays usable, and the check catches the injected defect. |

Keep a runnable example close to each promoted public entry. Record which host, input method and state the evidence covers. Run the package checks from a source checkout of the package. Downstream maintainers exercise their normal product path. For documentation changes verify that every public link resolves inside the distributed artifact, sample imports work and examples use synthetic data.

```sh
pnpm run typecheck
pnpm test
```

## Maintain the portable entries

Add portable entries and their styles to `scripts/supported-entries.mjs`. Run `pnpm run generate:entries` to write the exact workspace exports. The same entry definitions produce the distribution exports for compiled JavaScript, declarations and CSS. Declare workspace entries in `scripts/workspace-entries.mjs` when a caller needs to import across the package boundary. Check the real callers and document the consumer contract when changing their entry. The generated manifest exposes each named entry and the package-owned artwork directories.

Add a runnable example under `examples/` and link to it from the README. After building, run `node scripts/verify-supported-entries.mjs`. It resolves the examples against source and compiled types, measures the actual browser inputs, and runs their actions with Chromium. The reference browser host supplies one sprite and switches the shared theme. Record licensing and external installation evidence separately for a distribution candidate.

## Qualify a standalone archive

From the package directory, run the private archive gate after installing the repository dependencies.

```sh
node scripts/verify-standalone-tarball.mjs
```

The gate builds the portable entries and declarations from the supported entry definitions. It installs the resulting archive with ordinary npm dependencies in a separate React app. The app exercises the documented styles, the theme model in Node, the location pattern, and focus and scroll locks across two documents. It also runs the packaged searchable chooser, value selection and toolbar examples with browser input. Browsing keeps the original value or action state until explicit activation. The app supplies its own React and React DOM, theme mounting and location adapter. Install the private archive in place of a workspace dependency and keep imports on the named portable entries.

The searchable chooser also has a focused installation check with `node scripts/verify-standalone-tarball.mjs --chooser`. This builds and installs the real archive, checks the original export graph, and operates the chooser in an independent React host. The full command adds other browser scenarios and archive mutations.

The archive includes dependency versions and patch file hashes in `PROVENANCE.json`, and credits the included vector glyphs in `THIRD_PARTY_NOTICES.md`. The gate checks each applicable patch against the installed package. Its local receipt lists the hashes of files from those patched packages that contributed code to the bundle under `archive.patchedInputs`. Brand artwork, Provider portraits and fonts stay in the workspace. The gate keeps the tested archive, the scroll-lock regression archive when exercised, and its receipt. It cleans up its external test app. Public distribution requires the project license decision and a separate release review.

Review changes to public types, CSS tokens, roles, keyboard behavior, meanings of states and host events as compatibility changes. Document the affected entry and sequence of consumer changes before release.
