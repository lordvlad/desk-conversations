import { Alert, Button, Collapse, Divider, Group, Paper, Radio, Stack, Text } from '@mantine/core';
import { IconChevronDown, IconChevronUp, IconInfoCircle, IconShieldLock } from '@tabler/icons-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { RuntimeEnv } from '@dc/core';
import { capabilityBadges, engineCompatibility, type SttEngine } from '@dc/engines';
import { settingsStore } from '@dc/store';
import { engineCardExtras } from '../../ext/settings';
import { useSettings } from '../../state/hooks';
import { CapabilityBadgeChip } from './badges';
import { CostLine } from './CostLine';
import { languageSummary, supportsLanguage } from './engineInfo';
import { hasConfigFields, resolveConfig, type EngineConfig } from './schema';
import { SchemaForm } from './SchemaForm';
import { WebSpeechLocalPack } from './WebSpeechLocalPack';
import './engines.css';

type Tr = (key: string, opts?: Record<string, unknown>) => string;

export type EngineCardProps = {
  engine: SttEngine;
  env: RuntimeEnv;
  /** the speech language the next session will use (BCP-47) */
  language: string;
};

export function EngineCard({ engine, env, language }: EngineCardProps) {
  const { t, i18n } = useTranslation('engines');
  const tr = t as unknown as Tr;
  const stored = useSettings((s) => s.engineConfigs[engine.id]);
  const extras = engineCardExtras.useItems();
  const [open, setOpen] = useState(false);

  const config = resolveConfig(engine.configSchema, stored);
  const compat = engineCompatibility(engine, env);
  const cap = engine.capabilities(env, config);
  const badges = capabilityBadges(cap, env);
  const id = `dc-engine-${engine.id}`;

  const text = (key: string, fallback: string): string => (i18n.exists(`engines:${key}`) ? tr(key) : fallback);
  // engines may ship their own i18n namespace (`<engineId>.json` with `label`, `description`, …)
  const own = (key: string, fallback: string): string => (i18n.exists(`${engine.id}:${key}`) ? tr(`${engine.id}:${key}`) : fallback);
  const label = own('label', text(`${engine.id}.label`, engine.label));
  const description = own('description', text(`${engine.id}.description`, ''));
  const privacyKey = engine.privacyKey ? engine.privacyKey.replace(/^engines:/, '') : `${engine.id}.privacy`;
  const dynamicPrivacy = engine.privacy?.(config);
  const privacy =
    dynamicPrivacy && i18n.exists(dynamicPrivacy.key)
      ? tr(dynamicPrivacy.key, dynamicPrivacy.params)
      : own('privacy', text(privacyKey, t('privacy.generic')));
  const reasonText = (r: { code: string; message: string }) =>
    i18n.exists(`engines:reasons.${r.code}`) ? tr(`reasons.${r.code}`, { engine: label }) : r.message;

  const summary = languageSummary(cap.languages);
  const languageOk = supportsLanguage(cap.languages, language);
  const showLocalPack = engine.id === 'webspeech' && env.speechRecognition.onDevice && config.processLocally === true;
  const visibleExtras = compat.ok ? extras.filter((x) => (!x.engineIds || x.engineIds.includes(engine.id)) && (x.visible?.(engine, config) ?? true)) : [];
  const configurable = compat.ok && hasConfigFields(engine.configSchema);

  const saveConfig = (next: EngineConfig) => {
    const all = { ...settingsStore.getState().engineConfigs };
    if (Object.keys(next).length === 0) delete all[engine.id];
    else all[engine.id] = next;
    settingsStore.getState().update({ engineConfigs: all });
  };

  return (
    <Paper
      withBorder
      p="md"
      radius="md"
      className="dc-engine-card"
      data-unavailable={compat.ok ? undefined : ''}
      aria-labelledby={`${id}-label`}
      component="section"
    >
      <Stack gap="sm">
        <Radio
          value={engine.id}
          disabled={!compat.ok}
          aria-describedby={`${id}-desc`}
          size="md"
          label={
            <Text id={`${id}-label`} component="span" fw={700} size="lg">
              {label}
            </Text>
          }
          styles={{ body: { alignItems: 'center' }, radio: { cursor: 'pointer' }, label: { cursor: 'pointer', paddingInlineStart: 12 } }}
        />

        <Stack gap={6} id={`${id}-desc`}>
          {description && <Text size="sm">{description}</Text>}
          <Group gap={6} wrap="nowrap" align="flex-start">
            <IconShieldLock size={18} aria-hidden="true" className="dc-engine-privacy-icon" />
            <Text size="sm" c="dimmed">
              <span className="dc-sr-only">{t('privacy.label')}: </span>
              {privacy}
            </Text>
          </Group>
          {compat.ok && <CostLine engine={engine} config={config} />}
          {!compat.ok &&
            compat.reasons.map((r) => (
              <Alert key={r.code} color="orange" variant="light" icon={<IconInfoCircle aria-hidden="true" />} p="xs">
                <Text size="sm">
                  <span className="dc-sr-only">{t('unavailable')}: </span>
                  {reasonText(r)}
                </Text>
              </Alert>
            ))}
        </Stack>

        <Group gap={6} role="list" aria-label={t('badges.label')}>
          {badges.map((b) => (
            <span role="listitem" key={b}>
              <CapabilityBadgeChip id={b} params={{ minutes: cap.maxSessionMinutes }} />
            </span>
          ))}
        </Group>

        <Text size="sm" c="dimmed">
          {summary.kind === 'dynamic'
            ? t('languages.dynamic')
            : summary.more === 0
              ? t('languages.listAll', { count: summary.total, list: summary.sample.join(', ') })
              : t('languages.listSome', { count: summary.total, list: summary.sample.join(', ') })}
          {compat.ok && !languageOk && (
            <>
              {' '}
              <strong>{t('languages.currentUnsupported', { language })}</strong>
            </>
          )}
        </Text>

        {configurable && (
          <>
            <Divider />
            <Button
              variant="subtle"
              size="sm"
              mih={44}
              justify="space-between"
              fullWidth
              aria-expanded={open}
              aria-controls={`${id}-config`}
              rightSection={open ? <IconChevronUp size={16} aria-hidden="true" /> : <IconChevronDown size={16} aria-hidden="true" />}
              onClick={() => setOpen((v) => !v)}
            >
              {t('config.toggle')}
            </Button>
            <Collapse in={open} id={`${id}-config`}>
              <Stack gap="md" pt="xs">
                <SchemaForm idPrefix={id} schema={engine.configSchema} stored={stored} onChange={saveConfig} />
                {showLocalPack && <WebSpeechLocalPack />}
                {stored && Object.keys(stored).length > 0 && (
                  <Group>
                    <Button variant="default" size="sm" mih={44} onClick={() => saveConfig({})}>
                      {t('config.reset')}
                    </Button>
                  </Group>
                )}
              </Stack>
            </Collapse>
          </>
        )}

        {visibleExtras.length > 0 && (
          <>
            <Divider />
            <Stack gap="md">
              {visibleExtras.map((x) => (
                <x.component key={x.id} engine={engine} />
              ))}
            </Stack>
          </>
        )}
      </Stack>
    </Paper>
  );
}
