import { MantineProvider, createTheme, defaultVariantColorsResolver, type VariantColorsResolver } from '@mantine/core';
import { Suspense } from 'react';
import { useTranslation } from 'react-i18next';
import { mantineSchemeFor } from './appearance/cssVars';
import { useResolvedTheme } from './appearance/runtime';
import { RouteOutlet, appHosts, navigate } from './ext';
import { UpdateNotice } from './components/UpdateNotice';

/** Ultramarine; the shade actually painted per theme comes from `--dc-accent` (styles/app.css). */
const ink = ['#eef0ff', '#dce0fb', '#b6bdf3', '#8d98ec', '#6b79e6', '#5465e2', '#465ae1', '#2b3fd1', '#2638bd', '#1c2e9e'] as const;

/** Filled buttons need dark text on the yellow accent of the dark theme, which Mantine would paint white. */
const variantColorResolver: VariantColorsResolver = (input) => {
  const resolved = defaultVariantColorsResolver(input);
  if (input.variant !== 'filled' || (input.color && input.color !== 'ink')) return resolved;
  return { ...resolved, background: 'var(--dc-accent)', hover: 'var(--dc-accent-hover)', color: 'var(--dc-on-accent)' };
};

const theme = createTheme({
  colors: { ink },
  primaryColor: 'ink',
  variantColorResolver,
  defaultRadius: 'md',
  fontFamily: 'var(--dc-ui-font)',
  headings: { fontFamily: 'var(--dc-ui-font)' },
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
