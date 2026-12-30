# Template Pulse database history

Read runs still saved in Scaffolder's database. Requires Backstage's new backend system and Node.js 24.x (24.15+) or 26.x (26.13+).

```sh
yarn workspace backend add @abayramli/backstage-plugin-scaffolder-backend-module-template-pulse
```

Add it alongside your Scaffolder backend:

```ts
backend.add(import('@abayramli/backstage-plugin-scaffolder-backend-module-template-pulse'));
```

Registering the module enables database history and **All history** when `templatePulse.historySource` is unset.

Follow the [installation guide](https://github.com/alibayramli/template-pulse#add-to-backstage) for the frontend, backend, and permissions. Update all Template Pulse packages together.

Works with SQLite and PostgreSQL without changing Scaffolder's tables. Supports the built-in `IS_TASK_OWNER` rule. For custom task storage or permission rules, use `templatePulse.historySource: service`. Check this module after upgrading Scaffolder.

## Using history

- The template and user filters each start with up to 100 choices. Type a name or reference to find more.
- Totals cover all matching runs. Template and user lists show up to 10,000 entries each by default (`templatePulse.maxHistoryRows`).
- Use the arrows below the **Runs** table to change pages. The server saves the run order for up to two minutes. If the list expires, select **Reload this view**.
- If more than 50,000 runs match, narrow the filters to page beyond the first batch.
- SQLite applies its 50,000-run limit before the run search and status filters. Narrow the date range or select a template if you reach the limit.
- If you run multiple Scaffolder servers, configure a shared Backstage cache so any server can load the next page.
