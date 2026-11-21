# goal relations

<!-- amux:content -->
Related, assignee and Supervisor fields accept a Session string or a qualified member:

```json
{"kind":"space-member","source":{"runtimeId":"SOURCE","spaceId":"SPACE","regionId":"REGION","admission":{"kind":"creation","operationId":"ADMISSION"}},"execution":{"runtimeId":"EXECUTION","agentSessionId":"SESSION"}}
```

For an independent association, use its original `admission.kind: "association"`
and operation. Read the member and admission through the original `space inspect`
or snapshot. Use the full reference in `--relation-access`, with
`{reference:REFERENCE,access:{source:{hostId:HOST}}}` per newly added relation.
The Source carrier may include its configured `via:{routeId,adoptedRoute}`.
Access is for this call. Saving an unchanged relation does not recheck it remotely.
Saving a new relation verifies the original Source admission, independent of Run liveness
or Coordinator availability.
