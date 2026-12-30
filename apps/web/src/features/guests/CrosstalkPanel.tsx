import { Badge, Button, Collapse, Group, SegmentedControl, Stack, Text } from '@mantine/core';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useStore } from 'zustand';
import { DEDUP_STRENGTHS, type DedupDecision, type DedupStrength } from '@dc/rtc';
import { dedupLog } from './dedupLog';
import { setCrosstalk } from './hostManager';

function Entry({ d, names }: { d: DedupDecision; names: (id: string) => string }) {
  const { t } = useTranslation('guests');
  return (
    <Stack gap={2} p="xs" style={{ border: '1px solid var(--mantine-color-default-border)', borderRadius: 6 }}>
      <Group gap="xs">
        <Badge size="sm" variant="light" color={d.kind === 'retracted' ? 'orange' : 'gray'}>
          {t(`crosstalk.kind.${d.kind}`)}
        </Badge>
        <Badge size="sm" variant="outline">
          {t(`crosstalk.reason.${d.reason}`)}
        </Badge>
        <Text size="xs" c="dimmed">
          {t('crosstalk.metrics', { cover: Math.round(d.cover * 100), corr: d.corr.toFixed(2), lag: Math.round(d.lagMs) })}
        </Text>
      </Group>
      <Text size="sm">
        <b>{names(d.sourceId)}:</b> {d.text}
      </Text>
      <Text size="xs" c="dimmed">
        {t('crosstalk.against', { name: names(d.ownerSourceId), text: d.ownerText })}
      </Text>
    </Stack>
  );
}

/** Strength selector and the "what was dropped and why" list. */
export function CrosstalkPanel({ names }: { names: (sourceId: string) => string }) {
  const { t } = useTranslation('guests');
  const strength = useStore(dedupLog, (s) => s.strength);
  const entries = useStore(dedupLog, (s) => s.entries);
  const [open, setOpen] = useState(false);
  return (
    <Stack gap="xs">
      <Text size="sm" fw={600} id="dc-crosstalk-label">
        {t('crosstalk.label')}
      </Text>
      <SegmentedControl
        fullWidth
        size="md"
        aria-labelledby="dc-crosstalk-label"
        value={strength}
        onChange={(v) => setCrosstalk(v as DedupStrength)}
        data={DEDUP_STRENGTHS.map((m) => ({ value: m, label: t(`crosstalk.${m}`) }))}
      />
      <Text size="sm" c="dimmed" aria-live="polite">
        {t(`crosstalk.${strength}Hint`)}
      </Text>
      <Group gap="xs">
        <Button variant="subtle" size="compact-sm" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
          {t('crosstalk.debug', { count: entries.length })}
        </Button>
        {entries.length > 0 && (
          <Button variant="subtle" size="compact-sm" color="gray" onClick={() => dedupLog.getState().clear()}>
            {t('crosstalk.clear')}
          </Button>
        )}
      </Group>
      <Collapse in={open}>
        <Stack gap="xs">
          {entries.length === 0 ? (
            <Text size="sm" c="dimmed">
              {t('crosstalk.none')}
            </Text>
          ) : (
            entries.slice(0, 50).map((d, i) => <Entry key={`${d.segId}:${d.at}:${i}`} d={d} names={names} />)
          )}
        </Stack>
      </Collapse>
    </Stack>
  );
}
