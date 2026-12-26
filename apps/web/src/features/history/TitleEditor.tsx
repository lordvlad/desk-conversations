import { ActionIcon, Group, TextInput } from '@mantine/core';
import { IconCheck, IconX } from '@tabler/icons-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { renamedTitle } from './helpers';

export type TitleEditorProps = {
  title: string;
  /** called with the cleaned new title (never for an unchanged or empty one) */
  onSave(title: string): void | Promise<void>;
  onCancel(): void;
};

/** Inline rename field: Enter saves, Escape cancels, an unchanged or empty title just closes. */
export function TitleEditor({ title, onSave, onCancel }: TitleEditorProps) {
  const { t } = useTranslation('history');
  const { t: tc } = useTranslation();
  const [draft, setDraft] = useState(title);
  const [busy, setBusy] = useState(false);

  const save = async () => {
    const next = renamedTitle(draft, title);
    if (!next) return onCancel();
    setBusy(true);
    try {
      await onSave(next);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Group gap="xs" wrap="nowrap" align="center">
      <TextInput
        flex={1}
        size="md"
        aria-label={t('rename.field')}
        value={draft}
        maxLength={120}
        disabled={busy}
        data-autofocus
        autoFocus
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => setDraft(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            void save();
          } else if (e.key === 'Escape') {
            e.preventDefault();
            onCancel();
          }
        }}
      />
      <ActionIcon size={44} radius="md" loading={busy} aria-label={tc('save')} onClick={() => void save()}>
        <IconCheck size={20} aria-hidden />
      </ActionIcon>
      <ActionIcon size={44} radius="md" variant="default" disabled={busy} aria-label={tc('cancel')} onClick={onCancel}>
        <IconX size={20} aria-hidden />
      </ActionIcon>
    </Group>
  );
}
