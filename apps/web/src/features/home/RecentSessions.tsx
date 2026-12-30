import { Anchor, Group, Stack, Title } from '@mantine/core';
import { ListRow } from '../../lib/ListRow';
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
      <div className="dc-list">
        {items.map(({ session }) => {
          const duration = sessionDurationMs(session);
          return (
            <ListRow
              key={session.id}
              href={`#/history/${encodeURIComponent(session.id)}`}
              title={session.title}
              hint={[formatDateTime(session.startedAt, i18n.language), duration === undefined ? '' : formatDuration(duration, i18n.language)]
                .filter(Boolean)
                .join(', ')}
            />
          );
        })}
      </div>
    </Stack>
  );
}
