# Structured reading continuity

The FileSurface owns an editable draft and its Preview. The structured reader keeps the valid view, page and branch while the same file is parsed again. [File format behavior](../../../../../docs/design/behavior/files-and-git.md#格式能力与按需扩展) · [File presentation](../../../../../docs/design/presentation/files-and-git.md)

From the repository root, run `node apps/desktop/scripts/verify-structured-reading.mjs` for FileSurface, parser lifecycle and Notebook coverage. The gate loads and tests the same production preview with two targeted mutations.

Run `node apps/desktop/scripts/capture-structured-reading.mjs` for a private Electron window with two File Regions bound to one Store document. The probe opens record 60, switches to Table page 2, updates the draft through the Source Region and holds the real parser Worker receipt to show Reading. It then releases the receipt, returns to Tree and checks the original branch, draft, Region addresses, revision and file write count. The optional `AMUX_STRUCTURED_READING_ELECTRON` points to an existing Electron executable.

The preview uses the actual renderer and Worker. The fixture supplies the File port and edits through the original Store entry point. It leaves visual judgment to an independent reviewer.
