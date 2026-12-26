import { Anchor, Group, Paper, Stack, Text, Title } from '@mantine/core';
import { IconChevronRight } from '@tabler/icons-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { listSessions, type SessionListItem } from '@dc/store';
import { formatDateTime, formatDuration, sessionDurationMs } from '../../lib/format';

import './home.css';

const PREVIEW_COUNT = 3;

/** The last few saved conversations (only mounted when history is enabled). Renders nothing when there are none. */
export function RecentSessions() {
  const { t, i18n } = useTranslation('home');
  const [items, setItems] = useState<SessionListItem[]>([]);

  useEffect(() => {
    let cancelled = false;
    listSessions({ limit: PREVIEW_COUNT })
      .then((list) => {
        if (!cancelled) setItems(list);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  if (items.length === 0) return null;

  return (
    <Stack gap="xs" component="section" aria-labelledby="home-recent">
      <Group justify="space-between" align="baseline">
        <Title order={2} size="h5" id="home-recent">
          {t('history.title')}
        </Title>
        <Anchor href="#/history" size="sm" py={10}>
          {t('history.all')}
        </Anchor>
      </Group>
      {items.map(({ session }) => {
        const duration = sessionDurationMs(session);
        return (
          <Paper
            key={session.id}
            component="a"
            href={`#/history/${encodeURIComponent(session.id)}`}
            withBorder
            radius="md"
            px="md"
            py="sm"
            mih={56}
            className="dc-row-link"
          >
            <Group justify="space-between" wrap="nowrap">
              <div style={{ minWidth: 0 }}>
                <Text fw={500} lineClamp={1}>
                  {session.title}
                </Text>
                <Text size="sm" c="dimmed">
                  {formatDateTime(session.startedAt, i18n.language)}
                  {duration !== undefined && ` · ${formatDuration(duration, i18n.language)}`}
                </Text>
              </div>
              <IconChevronRight size={18} aria-hidden />
            </Group>
          </Paper>
        );
      })}
    </Stack>
  );
}
