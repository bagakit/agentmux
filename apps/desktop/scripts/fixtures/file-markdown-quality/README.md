# Bounded Markdown document layout

`node apps/desktop/scripts/verify-file-markdown-layout.mjs` compiles the actual shared `AgentMarkdown`, its grammar projection, and the Desktop `file-preview.css` with production Vite settings. It mounts the same `file-markdown-preview` class in a bounded Region with a real decoded document image. This is the smallest real Chromium reproduction of the integration capture's three-column table collapsing to zero height: DOM-only tests still saw every row, while a flex column with bounded height and local overflow shrank the table and code blocks.

Private Electron windows measure normal, narrow and short Regions. The table keeps its intrinsic height, the following heading stays below the table, code retains its content height, and the document scrolls. The same window opens the production layout and Contents controls with fine and coarse pointers, both in the File reader and under the Survey comparison pane's clipping. The controls must occupy a row exactly when their actual width exceeds the text gutter. Each popover stays in the Region, and its choices remain reachable in a 240 × 180 reader.

Three compiled mutations collapse the table, size the outline to a button, or substitute a fixed toolbar width. Each must fail the corresponding geometry assertion. Source hashes, measurements and screenshots are retained with the receipt. The harness removes its temporary profiles and builds.

The fixture injects a decoded local image presentation to create real content pressure. It does not claim Main byte authority, full Workbench identity/draft/restart behavior, or independent aesthetic approval. Those remain with the integration file-surface capture and an author-independent reviewer.
