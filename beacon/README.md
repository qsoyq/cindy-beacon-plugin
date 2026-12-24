# Beacon

Beacon patrols Cindy automations on every online computer. When a run fails or a timed schedule is overdue, it opens **one** triage task (read-only by default, optional auto-fix) with the model you chose in settings and notifies you the way you describe. The notification instruction is optional: leave it empty for in-app alerts only, or follow the suggestion card in settings to install the bark-push plugin and fill in its instruction with one click.

Between issues only plugin code runs, with no model calls. Tokens are spent only when new issues appear.

## Getting started

1. After installing, open the plugin settings:
   - **Patrol host**: click "Patrol from this computer". One computer per account is enough; it checks automations on every online computer.
   - **Triage model**: click "Choose model"; a fixed model or a smart route both work. A smart route lets Cindy pick the source when the triage task is created. Without a model, issues only raise an in-app alert and no triage task is created.
   - Adjust the **patrol interval** (default 42 minutes), **scope** (default: all) and **notification instruction** if needed.
2. The first patrol only records a baseline and never reports past failures. Later patrols report only new issues.
3. Open the panel with "Use" on the plugin page to see recent findings, open triage tasks or patrol now.

## What a patrol does

- Reads automations on every online computer; offline computers are skipped and listed in the triage material.
- **Failed runs**: runs that finished with a failure since the previous patrol (each run is reported once).
- **Overdue schedules**: timed automations more than 30 minutes past their due time without a run.
- New issues from one patrol go into a single triage task pinned to the chosen model, by default using Auto approval with read-only instructions: no modifying, pausing, deleting or re-running automations, no file edits and no new schedules.
- Turn on **auto-fix** under Handling in settings (off by default, needs confirmation) to run the task with Full access to investigate and fix: it may change files, configuration and automations and re-run once to verify, but must not delete automations or data, push or publish. A lower cap in the Model & tasks card steps the permission down.
- If the chosen model is unavailable in Cindy, the triage is skipped and an in-app alert is shown.

## Compatibility

Requires Cindy 0.1.137 or later. Newer capabilities are detected at run time:

| Capability | Version | On older clients |
| --- | --- | --- |
| Account-wide patrol host | 0.1.174 | A "Patrol from this computer" switch; enable it on one computer only |
| Open triage tasks from the panel | 0.1.174 | The task title is shown; find it in the task list |
| Compact automation list | 0.1.160 | Falls back to the full list |
| Model picker, Auto approval and attached material | 0.1.120 | No model can be chosen, so no triage; patrol and in-app alerts still work |

## Data and permissions

- The `scheduler` host tools are used only to read automations and run records; Beacon never changes an automation.
- `tasks` is used only for triage tasks, which stay visible in the sidebar.
- Settings and patrol progress live in the plugin's own storage. Beacon stores no notification secrets.
