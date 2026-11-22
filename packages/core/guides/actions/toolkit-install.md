# toolkit install

<!-- amux:content -->
Install a local JavaScript extension with `--path` set to the absolute package
directory on the execution Host. `--cwd` selects the separate working
directory and defaults to `~/.agentmux` on that Host. See
`amux --help toolkit create` for working directory expansion.

Install enables autostart and may run the extension immediately. For manual
execution, pass this JSON shape to `toolkit create ID --input FILE`. Replace
`PACKAGE_DIRECTORY` with the Host's absolute package path.

```json
{"kind":"package","packagePath":"PACKAGE_DIRECTORY","enabled":true,"autoStart":false,"statusBar":"icon","args":[]}
```

The saved tool references its package directory. Edit the package's
`manifest.json` and files there. The `agentmux.toolkit.package.v1` manifest
declares `name`, `icon` and relative `entry`, plus optional
`actions: [{id,label,entry,args?}]` and `display: {entry,args?}`.

`ls` shows package metadata availability and `configRevision`. `inspect`
reports the effective definition revision, content SHA256 and source entries.
An unavailable package retains its configuration and original execution facts.
`stop` can still target the retained execution. A new execution requires
readable source.
