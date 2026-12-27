import { Badge, Button, Checkbox, Group, Stack, Text, TextInput, Title } from '@mantine/core';
import { IconCheck, IconDownload, IconPlus } from '@tabler/icons-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ParticipantAvatar } from '../../components/participants/ParticipantAvatar';
import { useRoster } from '../../state/hooks';
import { enrollStore, useEnroll } from './enrollStore';
import { orderedPeople } from './people';

/** Choose who is here: tick roster participants ("Me" first), add new people inline, or skip the whole round. */
export function PeopleStep({ backTo }: { backTo: string }) {
  const { t } = useTranslation('enrollment');
  const participants = useRoster((s) => s.participants);
  const selected = useEnroll((s) => s.flow.selected);
  const modelsReady = useEnroll((s) => s.models.status === 'ready');
  const [name, setName] = useState('');
  const [adding, setAdding] = useState(false);
  const people = orderedPeople(participants);

  const add = async () => {
    if (!name.trim() || adding) return;
    setAdding(true);
    try {
      await enrollStore.getState().addPerson(name);
      setName('');
    } finally {
      setAdding(false);
    }
  };

  return (
    <Stack gap="lg">
      <Stack gap="xs">
        <Title order={2} size="h3">
          {t('people.title')}
        </Title>
        <Text c="dimmed">{t('people.intro')}</Text>
      </Stack>

      <Stack component="ul" gap="xs" aria-label={t('people.groupLabel')} m={0} p={0} style={{ listStyle: 'none' }}>
        {people.map((p) => {
          const checked = selected.includes(p.id);
          return (
            <li key={p.id}>
              <Checkbox.Card
                className="dc-enroll-card"
                data-checked={checked}
                checked={checked}
                p="sm"
                radius="md"
                onClick={() => enrollStore.getState().toggle(p.id)}
              >
                <Group wrap="nowrap" gap="md" mih={44}>
                  <Checkbox.Indicator size="md" />
                  <ParticipantAvatar participant={p} />
                  <Stack gap={4} style={{ flex: 1, minWidth: 0 }}>
                    <Text fw={600} lineClamp={1}>
                      {p.name}
                    </Text>
                    {(p.isMe || p.profileId) && (
                      <Group gap={6}>
                        {p.isMe && (
                          <Badge variant="light" color="blue" size="md">
                            {t('people.me')}
                          </Badge>
                        )}
                        {p.profileId && (
                          <Badge variant="light" color="green" size="md" leftSection={<IconCheck size={12} aria-hidden />}>
                            {t('people.enrolled')}
                          </Badge>
                        )}
                      </Group>
                    )}
                  </Stack>
                </Group>
              </Checkbox.Card>
            </li>
          );
        })}
      </Stack>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          void add();
        }}
      >
        <Group align="flex-end" wrap="nowrap" gap="xs">
          <TextInput
            flex={1}
            size="md"
            label={t('people.addLabel')}
            placeholder={t('people.addPlaceholder')}
            maxLength={60}
            value={name}
            onChange={(e) => setName(e.currentTarget.value)}
          />
          <Button type="submit" variant="light" size="md" mih={44} loading={adding} disabled={!name.trim()} leftSection={<IconPlus size={18} aria-hidden />}>
            {t('people.add')}
          </Button>
        </Group>
      </form>
      <Stack gap="xs">
        <Button
          size="lg"
          mih={56}
          disabled={selected.length === 0}
          leftSection={modelsReady ? undefined : <IconDownload size={20} aria-hidden />}
          onClick={() => enrollStore.getState().start()}
        >
          {t('people.start', { count: selected.length })}
        </Button>
        {selected.length === 0 && (
          <Text size="sm" c="dimmed" ta="center">
            {t('people.noneSelected')}
          </Text>
        )}
        {!modelsReady && (
          <Text size="sm" c="dimmed" ta="center">
            {t('people.modelNote')}
          </Text>
        )}
        <Button component="a" href={`#${backTo}`} variant="subtle" size="md" mih={44}>
          {t('people.skip')}
        </Button>
      </Stack>
    </Stack>
  );
}
