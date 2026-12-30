# Template Pulse frontend

See template usage, success rates, and run times at `/template-pulse`. Filter runs by date, template, user, or team. Use **Copy link** to share a view.

Requires Backstage 1.57 or later with the new frontend system, React 18, Node.js 24.x (24.15+) or 26.x (26.13+), and the Template Pulse backend.

```sh
yarn workspace app add @abayramli/backstage-plugin-template-pulse
```

Add the plugin to your app and import the Backstage UI stylesheet once:

```tsx
import '@backstage/ui/css/styles.css';
import { createApp } from '@backstage/frontend-defaults';
import templatePulse from '@abayramli/backstage-plugin-template-pulse';

createApp({ features: [/* existing features, */ templatePulse] });
```

Follow the [installation guide](https://github.com/alibayramli/template-pulse#add-to-backstage) to add the backend and choose who can view runs.

Update all Template Pulse packages together. To search all runs still stored by Scaffolder, add the [database history module](https://github.com/alibayramli/template-pulse/tree/main/plugins/scaffolder-backend-module-template-pulse).

[Live demo](https://alibayramli.github.io/template-pulse-demo/)
