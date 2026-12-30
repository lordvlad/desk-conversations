import { ActionIcon, Alert, Anchor, Button, Group, Select, Stack, Text } from '@mantine/core';
import {
  IconAlertTriangle,
  IconCpu,
  IconHistory,
  IconInfoCircle,
  IconMicrophone,
  IconPalette,
  IconPlayerPlayFilled,
  IconSettings,
  IconUsers,
} from '@tabler/icons-react';
import { useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { getRuntimeEnv } from '@dc/core';
import { engineCompatibility, listEngines, subscribeEngines } from '@dc/engines';
import { settingsStore } from '@dc/store';
import { RecoveryBanner } from '../../components/recovery/RecoveryBanner';
import { speakerColors } from '../../components/transcript/speakerStyle';
import { homeActions, navigate } from '../../ext';
import { defaultSpeechLanguage } from '../../i18n';
import { CaptureError, CaptionSession } from '../../session';
import { useRoster, useSessionStatus, useSettings } from '../../state/hooks';
import { captureErrorMessage } from '../../lib/captureError';
import { defaultSessionTitle } from '../../lib/format';
import { speechLanguageOptions } from '../../lib/languages';
import { whenRosterLoaded } from '../../lib/rosterReady';
import { ListRow } from '../../lib/ListRow';
import { ScreenShell } from '../../lib/ScreenShell';
import { RecentSessions } from './RecentSessions';
import { compatReasonText, startMode } from './startState';
import { usePresetName } from './usePresetName';
import './home.css';

/** Home: who is at the table, what will be used, and a Start button docked within thumb reach. */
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
  const roster = useRoster((s) => s.participants);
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
      <Stack gap="lg" className="dc-home">
        <RecoveryBanner />

        <div className="dc-home-intro">
          <p className="dc-home-headline">{t('tagline')}</p>
          <p className="dc-home-lead">{t(mode === 'continue' ? 'continueHint' : 'hint')}</p>
        </div>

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

        {mode !== 'continue' && (
          <Select
            size="md"
            label={t('language.label')}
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

        <div className="dc-list">
          <ListRow
            href="#/participants"
            icon={<IconUsers size={22} />}
            title={t('summary.participants')}
            hint={
              roster.length > 0 ? (
                <span className="dc-home-people">
                  {roster.map((p) => (
                    <span key={p.id} className="dc-home-person" style={{ borderColor: speakerColors(p.color).bg }}>
                      {p.name}
                    </span>
                  ))}
                </span>
              ) : (
                '—'
              )
            }
          />
          <ListRow href="#/settings/engines" icon={<IconCpu size={22} />} title={t('summary.engine')} value={engine?.label ?? engineId} />
          <ListRow
            href="#/settings/appearance"
            icon={<IconPalette size={22} />}
            title={t('summary.appearance')}
            value={presetName ?? t('summary.customPreset')}
          />
        </div>
        {capability && !capability.trackInput && (
          <Group gap="xs" wrap="nowrap" align="flex-start" mt={-8}>
            <IconInfoCircle size={18} aria-hidden style={{ flex: 'none', marginTop: 2 }} />
            <Text size="sm" c="dimmed">
              {t('trackNote', { engine: engine?.label })}
            </Text>
          </Group>
        )}

        <div className="dc-list">
          {homeItems.map((item) => (
            <item.component key={item.id} />
          ))}
        </div>

        {historyEnabled && <RecentSessions />}

        <div className="dc-home-dock">
          {mode === 'continue' ? (
            <Button component="a" href="#/live" size="xl" mih={68} fullWidth className="dc-home-start" leftSection={<IconPlayerPlayFilled size={28} aria-hidden />}>
              {t('continue')}
            </Button>
          ) : (
            <Button
              size="xl"
              mih={68}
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
          )}
          {mode === 'starting' && (
            <Text ta="center" size="sm" c="dimmed" role="status">
              {t('starting')}
            </Text>
          )}
        </div>
      </Stack>
    </ScreenShell>
  );
}
