import { Button, Stack, Text } from '@mantine/core';
import { IconUsersGroup } from '@tabler/icons-react';
import { useTranslation } from 'react-i18next';

/** Home action: opens "Who's here?" so voices can be learned before the conversation starts. */
export function WhosHereButton() {
  const { t } = useTranslation('enrollment');
  return (
    <Stack gap={4}>
      <Button
        component="a"
        href="#/enroll"
        variant="default"
        size="md"
        mih={56}
        fullWidth
        leftSection={<IconUsersGroup size={22} aria-hidden />}
      >
        {t('home.button')}
      </Button>
      <Text size="sm" c="dimmed" ta="center">
        {t('home.hint')}
      </Text>
    </Stack>
  );
}
