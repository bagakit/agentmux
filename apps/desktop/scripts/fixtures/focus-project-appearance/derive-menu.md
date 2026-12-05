# Derive menu capture

The private Electron App opens the Focus project menu through its three-dot button and the individual Agent menu through the original card's context gesture. Both paths use the [shared Derive presentation](../../../../../docs/design/presentation/agent-capabilities-and-messaging.md#共享-agent-菜单的动作层级) and the [original action owners](../../../../../docs/design/behavior/agent-capabilities-and-messaging.md#agent-派生动作).

Run from the repository root.

```sh
node apps/desktop/scripts/capture-focus-project-appearance.mjs --evidence .tmp/derive-menu-visual --group-compact
```

- Open both menus with the pointer away from Derive. Hover actions without shifting the menu, move into the reading pane, then move away. Check that the availability disclosure names unsupported actions and explains the Provider restriction.
- Verify that the Agent menu groups Restart and Stop under Session, and placement actions and Close workface under Workface. Use the down arrow from the last Derive action to reach Restart, Stop, then Split Left without focusing a heading.
- Read and select the original instructions. Choose an action to open the shared Derived page. The preview’s Edit prompt button opens the same page with its editor focused. Verify that reading and editing leave delivery idle until explicit confirmation.
- In narrow and short viewports, move through the list without replacing it. Use the right arrow or the touch preview button to read in place. Check that Back and Escape restore the original trigger. Prepare the edited task in the original Launcher and verify its source reference.

The receipt binds the actual Renderer and product CSS. The fixture uses controlled Runtime data and isolates PTY painting, so the proof covers presentation, navigation and the Renderer call path. Native Provider execution and the installed App require their own evidence.

For the [Focus recipient chooser](../../../../../docs/design/behavior/focus-context.md#项目组讨论与建议), run the fixed project scene.

```sh
AGENTMUX_FOCUS_FIXED_TARGET_ONLY=1 node apps/desktop/scripts/capture-focus-project-appearance.mjs --group-discussion --evidence .tmp/derive-recipients
```

Choose a Project action and check that the Derived page shows its confirmed destination without a project picker. Choose Existing Agent, search by Session ID, select a result and check its Host and ID. Reopen the picker in a narrow viewport with reduced motion, dismiss it with Escape and switch to New Agent. The original drafts, queues and Runs must remain unchanged throughout selection.

Run the same command without the environment variable to cover a Collection whose members have no confirmed common project. Only New Agent needs a project choice on the page. Prepare the task, verify its original reference in the selected Launcher, then reopen that Launcher without creating a second one.
