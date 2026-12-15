import {
  ApiBlueprint,
  PageBlueprint,
  coreApis,
  createFrontendPlugin,
} from '@backstage/frontend-plugin-api';
import { executionsApiRef, ExecutionsClient } from './api/ExecutionsApi';
import { TemplatePulseIcon } from './components/TemplatePulseIcon';
import { rootRouteRef, taskRouteRef, entityRouteRef } from './routes';

const executionsApi = ApiBlueprint.make({
  params: defineParams =>
    defineParams({
      api: executionsApiRef,
      deps: { discoveryApi: coreApis.discovery, fetchApi: coreApis.fetch },
      factory: options => new ExecutionsClient(options),
    }),
});

const executionsPage = PageBlueprint.make({
  params: {
    path: '/template-pulse',
    routeRef: rootRouteRef,
    title: 'Template Pulse',
    icon: <TemplatePulseIcon />,
    loader: () =>
      import('./dashboard/TemplatePulsePage').then(m => <m.TemplatePulsePage />),
  },
});

/** A native new-frontend-system plugin, including its page and API factory. @public */
export const templatePulsePlugin = createFrontendPlugin({
  pluginId: 'template-pulse',
  title: 'Template Pulse',
  icon: <TemplatePulseIcon />,
  routes: { root: rootRouteRef },
  externalRoutes: { task: taskRouteRef, entity: entityRouteRef },
  extensions: [executionsApi, executionsPage],
});
