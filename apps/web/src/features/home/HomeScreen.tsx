import { ActionIcon, Alert, Anchor, Button, Group, Paper, Select, Stack, Text } from '@mantine/core';
import {
  IconAlertTriangle,
  IconChevronRight,
  IconCpu,
  IconHistory,
  IconInfoCircle,
  IconMicrophone,
  IconPalette,
  IconPlayerPlayFilled,
  IconSettings,
  IconUsers,
} from '@tabler/icons-react';
import { useState, useSyncExternalStore, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { getRuntimeEnv } from '@dc/core';
import { engineCompatibility, listEngines, subscribeEngines } from '@dc/engines';
import { settingsStore } from '@dc/store';
import { RecoveryBanner } from '../../components/recovery/RecoveryBanner';
import { homeActions, navigate } from '../../ext';
import { defaultSpeechLanguage } from '../../i18n';
import { CaptureError, CaptionSession } from '../../session';
import { useRoster, useSessionStatus, useSettings } from '../../state/hooks';
import { captureErrorMessage } from '../../lib/captureError';
import { defaultSessionTitle } from '../../lib/format';
import { speechLanguageOptions } from '../../lib/languages';
import { whenRosterLoaded } from '../../lib/rosterReady';
import { ScreenShell } from '../../lib/ScreenShell';
import { RecentSessions } from './RecentSessions';
import { compatReasonText, startMode } from './startState';
import { usePresetName } from './usePresetName';
import './home.css';

function SummaryRow({ href, icon, label, value }: { href: string; icon: ReactNode; label: string; value: string }) {
  return (
    <Paper component="a" href={href} withBorder radius="md" px="md" py="xs" mih={60} className="dc-row-link">
      <Group wrap="nowrap" gap="md" mih={44}>
        {icon}
        <div style={{ flex: 1, minWidth: 0 }}>
          <Text size="xs" c="dimmed">
            {label}
          </Text>
          <Text fw={500} lineClamp={1}>
            {value}
          </Text>
        </div>
        <IconChevronRight size={18} aria-hidden />
      </Group>
    </Paper>
  );
}

/** Home: one big Start button, the speech language for this session, quick links to engine/appearance/participants. */
export function HomeScreen() {
  const { t, i18n } = useTranslation('home');
  const { t: tc } = useTranslation();
  const { t: te } = useTranslation('errors');

  const engineId = useSettings((s) => s.engineId);
  const engineConfig = useSettings((s) => s.engineConfigs[s.engineId]);
  const speechLanguage = useSettings((s) => s.speechLanguage);
  const historyEnabled = useSettings((s) => s.historyEnabled);
  const activePresetId = useSettings((s) => s.activePresetId);
  const phase = useSessionStatus((s) => s.phase);
  const rosterNames = useRoster((s) => s.participants.map((p) => p.name).join('\u0000'));
  const engines = useSyncExternalStore(subscribeEngines, listEngines, listEngines);
  const homeItems = homeActions.useItems();
  const presetName = usePresetName(activePresetId);

  const [localStarting, setLocalStarting] = useState(false);
  const [error, setError] = useState<string>();

  const env = getRuntimeEnv();
  const engine = engines.find((e) => e.id === engineId);
  const compat = engine ? engineCompatibility(engine, env) : undefined;
  const capability = engine?.capabilities(env, engineConfig);
  const micSupported = env.getUserMedia;
  const mode = startMode({ phase, localStarting, micSupported, engineUsable: compat?.ok === true });
  const language = speechLanguage ?? defaultSpeechLanguage();
  const participantNames = rosterNames ? rosterNames.split('\u0000').join(', ') : '—';

  const start = async () => {
    setError(undefined);
    setLocalStarting(true);
    try {
      const participants = await whenRosterLoaded();
      const s = settingsStore.getState();
      await CaptionSession.start({
        engineId: s.engineId,
        language: s.speechLanguage ?? defaultSpeechLanguage(),
        title: defaultSessionTitle((date) => t('defaultTitle', { date }), Date.now(), i18n.language),
        participants,
        presetId: s.activePresetId ?? 'default',
        micLabel: t('micLabel'),
      });
      navigate('/live');
    } catch (e) {
      const err = e as Partial<CaptureError> & Error;
      setError(captureErrorMessage(te, { code: err.code, scope: err.scope, message: err.message, engineId: settingsStore.getState().engineId }, (k) => i18n.exists(k)));
    } finally {
      setLocalStarting(false);
    }
  };

  const headerActions = (
    <>
      {historyEnabled && (
        <ActionIcon
          component="a"
          href="#/history"
          variant="subtle"
          color="gray"
          size={44}
          radius="md"
          aria-label={tc('nav.history')}
        >
          <IconHistory size={24} aria-hidden />
        </ActionIcon>
      )}
      <ActionIcon
        component="a"
        href="#/settings"
        variant="subtle"
        color="gray"
        size={44}
        radius="md"
        aria-label={tc('nav.settings')}
      >
        <IconSettings size={24} aria-hidden />
      </ActionIcon>
    </>
  );

  return (
    <ScreenShell title={tc('appName')} size="xs" actions={headerActions}>
      <Stack gap="lg">
        <RecoveryBanner />

        <Text ta="center" c="dimmed" size="lg" mt="xs">
          {t('tagline')}
        </Text>

        {!micSupported && (
          <Alert color="red" icon={<IconAlertTriangle aria-hidden />} title={t('unsupported.title')}>
            {t('unsupported.text')}
          </Alert>
        )}

        {micSupported && !engine && (
          <Alert color="red" icon={<IconAlertTriangle aria-hidden />} title={te('engine.unknownEngine')}>
            <Anchor href="#/settings/engines">{t('compat.change')}</Anchor>
          </Alert>
        )}

        {micSupported && engine && compat && !compat.ok && (
          <Alert
            color="yellow"
            icon={<IconAlertTriangle aria-hidden />}
            title={t('compat.title', { engine: engine.label })}
          >
            <Stack gap={4}>
              {compat.reasons.map((reason) => {
                const text = compatReasonText(reason);
                return (
                  <Text key={reason.code} size="sm">
                    {'raw' in text ? text.raw : (t as unknown as (k: string, o?: object) => string)(`${text.ns}:${text.key}`)}
                  </Text>
                );
              })}
              <Anchor href="#/settings/engines" size="sm" py={8}>
                {t('compat.change')}
              </Anchor>
            </Stack>
          </Alert>
        )}

        {error && (
          <Alert
            color="red"
            icon={<IconAlertTriangle aria-hidden />}
            title={t('startFailed')}
            withCloseButton
            closeButtonLabel={t('dismiss')}
            onClose={() => setError(undefined)}
          >
            {error}
          </Alert>
        )}

        {mode === 'continue' ? (
          <Stack gap="xs">
            <Button
              component="a"
              href="#/live"
              size="xl"
              mih={72}
              fullWidth
              className="dc-home-start"
              leftSection={<IconPlayerPlayFilled size={28} aria-hidden />}
            >
              {t('continue')}
            </Button>
            <Text ta="center" size="sm" c="dimmed">
              {t('continueHint')}
            </Text>
          </Stack>
        ) : (
          <Stack gap="xs">
            <Button
              size="xl"
              mih={72}
              fullWidth
              className="dc-home-start"
              loading={mode === 'starting'}
              loaderProps={{ type: 'dots' }}
              disabled={mode === 'blocked'}
              leftSection={<IconMicrophone size={28} aria-hidden />}
              onClick={() => void start()}
            >
              {t('start')}
            </Button>
            <Text ta="center" size="sm" c="dimmed" role={mode === 'starting' ? 'status' : undefined}>
              {mode === 'starting' ? t('starting') : t('hint')}
            </Text>
          </Stack>
        )}

        {mode !== 'continue' && (
          <Select
            size="md"
            label={t('language.label')}
            description={t('language.hint')}
            data={speechLanguageOptions(language)}
            value={language}
            allowDeselect={false}
            searchable={!env.mobile}
            maxDropdownHeight={320}
            disabled={mode === 'starting'}
            nothingFoundMessage={t('language.nothingFound')}
            onChange={(value) => value && settingsStore.getState().update({ speechLanguage: value })}
          />
        )}

        <Stack gap="xs">
          <SummaryRow
            href="#/settings/engines"
            icon={<IconCpu size={22} aria-hidden />}
            label={t('summary.engine')}
            value={engine?.label ?? engineId}
          />
          <SummaryRow
            href="#/settings/appearance"
            icon={<IconPalette size={22} aria-hidden />}
            label={t('summary.appearance')}
            value={presetName ?? t('summary.customPreset')}
          />
          <SummaryRow
            href="#/participants"
            icon={<IconUsers size={22} aria-hidden />}
            label={t('summary.participants')}
            value={participantNames}
          />
          {capability && !capability.trackInput && (
            <Group gap="xs" wrap="nowrap" align="flex-start">
              <IconInfoCircle size={18} aria-hidden style={{ flex: 'none', marginTop: 2 }} />
              <Text size="sm" c="dimmed">
                {t('trackNote', { engine: engine?.label })}
              </Text>
            </Group>
          )}
        </Stack>

        {homeItems.length > 0 && (
          <Stack gap="xs">
            {homeItems.map((item) => (
              <item.component key={item.id} />
            ))}
          </Stack>
        )}

        {historyEnabled && <RecentSessions />}
      </Stack>
    </ScreenShell>
  );
}
