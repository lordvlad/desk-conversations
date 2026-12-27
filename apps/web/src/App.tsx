import { MantineProvider, createTheme } from '@mantine/core';
import { Suspense } from 'react';
import { useTranslation } from 'react-i18next';
import { mantineSchemeFor } from './appearance/cssVars';
import { useResolvedTheme } from './appearance/runtime';
import { RouteOutlet, appHosts, navigate } from './ext';
import { UpdateNotice } from './components/UpdateNotice';

const theme = createTheme({
  primaryColor: 'blue',
  defaultRadius: 'md',
  fontFamily: `system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif`,
  headings: { fontFamily: `system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif` },
});

function NotFound() {
  const { t } = useTranslation();
  return (
    <div style={{ padding: 24 }}>
      <p>{t('notFound')}</p>
      <button onClick={() => navigate('/')}>{t('goHome')}</button>
    </div>
  );
}

/** App-wide hosts (`registerAppHost`): dialogs and other UI that can appear on any screen. */
function AppHosts() {
  return appHosts.useItems().map(({ id, component: Host }) => <Host key={id} />);
}

export function App() {
  const resolved = useResolvedTheme();
  return (
    <MantineProvider theme={theme} forceColorScheme={mantineSchemeFor(resolved)}>
      <div className="dc-app">
        <Suspense fallback={null}>
          <RouteOutlet fallback={<NotFound />} />
        </Suspense>
        <AppHosts />
        <UpdateNotice />
      </div>
    </MantineProvider>
  );
}
