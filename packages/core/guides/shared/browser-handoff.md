# Browser handoff

<!-- amux:content -->
Use explicit authorization within its original scope. Ask again only for a material
change, unresolved choice or required confirmation. Preserve all host, sensitive-data
and payment safeguards.
When the host requires a manual step, use its handoff procedure. Keep the filled page,
identify the exact Browser and confirmed Tab/Region from `resource.locations` when available,
and explain the reason, remaining step and how to continue. Do not repeat a pending
handoff. Recheck the original target when the person responds.

When an Agent holds an embedded page, the person can choose Take control in its
Browser toolbar to interact. Stop alone leaves input with the Agent. Returning
control never resumes an old program.

For embedded `browser.run`, check `runRequiresHandoff` in `browser targets`. A new page
can have `control.owner: "human"` without a handoff requirement. True means wait for the
person to return or give control in the Browser toolbar. False grants no permission.
Omission means unknown. A `BROWSER_HUMAN_CONTROL_ACTIVE` refusal leaves this program
unsent. Task checkpoints still require trusted human approval. For a shared external tab,
check its own share grant and connection. Reconnect a disconnected tab. Only the person
can grant sharing again after revocation.

Report the actual tool refusal separately from a website decision. Confirm the site's
result from the original page or response. After a stop or missing receipt, inspect
the original operation and current page before continuing. Never repeat an action
whose effect is unknown.
