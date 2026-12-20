# Recovery point retention visual review

Run `node apps/desktop/scripts/capture-settings-evaluation.mjs --recovery-retention --sizes 1280x860,480x680 --modes dark,light`.

The isolated Electron Renderer expands Recovery point retention in Diagnostics & recovery.
The narrow light view shows the default limit on a workbench with no recovery points.
For each selected viewport, it loads a saved limit, checks the extra points,
enters a lower limit, opens the shared confirmation and holds the apply receipt
pending. Review the full
setting, intermediate opening frame, confirmation and pending state in both
widths and themes, plus the current protection reasons in light mode. The short-window
image runs with reduced motion and a long generation ID. The opening frame samples the actual shared
animation at 40% progress. The review follows the [Settings presentation](../../../../../docs/design/presentation/settings-and-observation.md#settings-控制工作面)
and [backup retention behavior](../../../../../docs/design/behavior/persistence.md#备份与正式还原).

The original Renderer consumes synthetic retention observations. The Unix
owner and CLI behavior are verified separately using disposable backups. The
capture does not access an installed App, original Host or user data.
