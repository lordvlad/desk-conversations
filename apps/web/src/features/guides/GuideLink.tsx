import { Button } from '@mantine/core';
import { IconBook } from '@tabler/icons-react';
import { useTranslation } from 'react-i18next';
import type { SttEngine } from '@dc/engines';

export function GuideLink({ engine }: { engine: SttEngine }) {
  const { t } = useTranslation('guides');
  return (
    <Button component="a" href={`#/guide/${engine.id}`} variant="light" mih={44} leftSection={<IconBook size={18} aria-hidden="true" />}>
      {t('open')}
    </Button>
  );
}
