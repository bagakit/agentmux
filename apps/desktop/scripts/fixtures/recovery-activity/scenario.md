# Recovery activity visual fixture

Run `node apps/desktop/scripts/capture-recovery-activity.mjs` from the repository. The capture uses the production Settings panel and theme in a private Electron window. The read supplies controlled queue and exact operation observations.

- Open Session recovery and read current activity, the queue steps and the dependency waits in a wide dark window.
- Select a Session with an unconfirmed Start and open its original operation in a light window.
- Narrow the window with activity and expand the original operation with long identities.
- Review an ended original Run, a scheduled verification and a cancelled recovery with the earlier frontend receipt still unconfirmed. Open the pending Run and inspect the earlier Run’s accepted continuation.
- Open a narrow window when the selected Host cannot be read.

The capture qualifies the renderer with those observations. For actual Runtime, recovery, public RPC and compiled CLI, use the focused Core test named `reports recovery activity`. The [Settings behavior](../../../../../docs/design/behavior/settings-and-observation.md#会话连续性设置) and [Recovery presentation](../../../../../docs/design/presentation/session-recovery.md#settings-中的恢复观测) describe the feature. Follow the [visual review guide](../../../../../docs/guides/agent-visual-e2e-review.md) and open every full PNG before sign-off.
