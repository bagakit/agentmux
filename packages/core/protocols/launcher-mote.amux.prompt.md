---
tag: launcher-mote
form: prompt
title: Delegate Agent creation
description: Ask the selected Mote to create an Agent for a project task.
examples:
- label: Create a project Agent
  template: create
  parameters:
    project: Sample
    host: local
    directory: project
    request: Review the changes.
---

# Delegate Agent creation

## create

~~~text
Help me create an Agent for the following task in this project. Use the project's Host and working directory when creating it.

Project: {{project}}
Host: {{host}}
Working directory: {{directory}}

{{request}}
~~~
