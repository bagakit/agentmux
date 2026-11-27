# Mesh settings review

Uses the production SettingsPanel, Mesh components, theme and layout inside a private Electron window. Network data is controlled in entry.tsx; this does not prove Farm deployment, native manufacturer protocols or real networking. The separate mesh-desktop-service and real Mesh editor tests cover original Core/Host/Native consumers.

Read docs/design/behavior/mesh.md and docs/design/presentation/settings-and-observation.md#mesh-网络工作面. Inspect actual configured network, selected route, dark/light, narrow view, failed new listener preserving previous observation, lower fields, endpoint offer and saved connections. Added first-use disabled, unavailable settings+network, and settings unavailable with authenticated network observed. Initial/unavailable include wide dark/light and narrow dark/light.

Use capture.cjs with the private preview URL, absolute or relative private userData directory and an existing output directory. The script never starts/stops user Agents, modifies installed App configuration or installs a package. A screenshot/fixture is not proof of UI aesthetics; an independent Agent opens the full images and records approval. New visual code requires a fresh build and recapture.

`--gateway-join` follows the original connection, confirmation, and in-place identity setup in wide and narrow Settings. The isolated identity receipt is controlled. The driver samples an active intermediate animation, checks the original gateway selection after the identity becomes ready, then emulates reduced motion and verifies the signal has no active animations. A real Host restart, configuration receipt, and identity fence are tested independently.

`--gateway-check` opens the saved code disclosure and presses Check connection in the production Settings page. The private probe holds the observation while it captures the press and waiting states, then releases the controlled HTTP 403 dial result. It opens technical details in wide and narrow Settings. In narrow Settings with reduced motion, it checks that the waiting label remains visible and that the authenticated result replaces the refusal.

`--cluster-settings` captures Mesh, its machine section, all four Node panels, and Quick’s landing and journeys. It also checks the 430 px section picker and horizontal overflow, then verifies that reduced motion removes the task entrance animation.

`--cluster-frame` opens Mesh, Node and the configured Quick gateway flow at 2280 px and measures their shared title, Close action and reading column. In short, narrow Mesh, it sends a native wheel event hit-tested on the map, verifies that the page scrolls while the map stays put, and uses the map’s zoom control separately. The last saved machine must be reachable using the same scroll pane. [Cluster presentation contract](../../../../../docs/design/presentation/settings-and-observation.md#remote-execution-设置页).

## Runtime Settings inputs

Run `node apps/desktop/scripts/verify-settings-inputs-runtime.mjs` from the repository root. It verifies mounted form behavior and two product source mutations, then captures the original Settings panels in private Electron at 1280px dark and 520px light.

The captures exercise Provider search and selection, the new Executor Provider and arguments, the remote SSH port, a masked read-only Tailcat address beside its copy action, a submitted Mesh code error, Node publication paths and the shared Remote preparation selector. The review should check field boundaries, focus, narrow layouts, error text and truncation against the Settings and input presentation contracts. Provider and preview configuration facts are from the built app preview. Node, Tailcat and Mesh responses are controlled observations. The capture does not start or replace user Sessions or prove transport or clipboard access. The behavioral gate covers the original route and save owners independently.

`--mesh-device-pairing` opens a saved device from the Mesh map in its exact Devices row, then follows the Quick shortcut to the same directory. Review the map action, expanded row, Quick action and narrow Devices directory. The fixture controls paired and pending Node observations.

`--mesh-observation-refresh` holds a read in the original Mesh and Devices pages to capture the shared refresh control with existing data visible. It checks the static loading glyph with reduced motion, the narrow discovery list, and the Node editor opened from the separate identity's resource row. Core replies are controlled for capture. The [Mesh observation contract](../../../../../docs/design/behavior/mesh.md#网络总览与集群主机状态) defines the actual source and refresh lifecycle.

`--mesh-geography-overlay` opens the production Settings geography with co-located Farm nodes and unlocated saved Hosts. A real Electron pointer selects a marker while its row is outside the isolated directory viewport. Wide and narrow captures verify hit-testing and actual row visibility. Zoom receipts compare the transformed atlas and marker anchor with fixed marker, icon and text dimensions. The narrow observation runs with reduced motion.

`--local-diagnostics` captures the copy action on the Mesh overview and in a Node Gateway with an unavailable original identity. Wide and narrow windows use the production settings components. A private clipboard stub confirms the copied state without replacing the operator’s clipboard. The Mesh home interaction test checks the exact report and both failure stages. See [Mesh diagnostics](../../../../../docs/design/behavior/mesh.md#mesh-工作面与配置).
