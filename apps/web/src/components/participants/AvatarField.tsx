import { Button, Popover, TextInput, UnstyledButton } from '@mantine/core';
import type { Participant } from '@dc/core';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ParticipantAvatar } from './ParticipantAvatar';

export const AVATAR_EMOJI: readonly string[] = [
  '🙂', '😀', '😎', '🤓', '🥳', '🤠',
  '👩', '👨', '🧑', '👧', '👦', '🧓',
  '👵', '👴', '🧑‍🏫', '🧑‍⚕️', '🧑‍💻', '🧑‍🎓',
  '🦊', '🐱', '🐶', '🐻', '🦉', '🐼',
];

const MAX_CODE_POINTS = 8;

export type AvatarFieldProps = {
  participant: Pick<Participant, 'name' | 'color' | 'avatar'>;
  onChange(avatar: string | undefined): void;
};

/** Avatar button (shows the current avatar) with a popover of emoji to pick from, a free text field and "no avatar". */
export function AvatarField({ participant, onChange }: AvatarFieldProps) {
  const { t } = useTranslation('participants');
  const [opened, setOpened] = useState(false);
  const pick = (value: string | undefined) => {
    onChange(value);
    setOpened(false);
  };

  return (
    <Popover opened={opened} onChange={setOpened} position="bottom-start" withArrow shadow="md" trapFocus returnFocus>
      <Popover.Target>
        <UnstyledButton
          onClick={() => setOpened((o) => !o)}
          aria-label={t('fields.avatarPick')}
          aria-haspopup="dialog"
          aria-expanded={opened}
          style={{ borderRadius: '50%', lineHeight: 0 }}
        >
          <ParticipantAvatar participant={participant} size={48} />
        </UnstyledButton>
      </Popover.Target>
      <Popover.Dropdown>
        <div role="group" aria-label={t('fields.avatar')}>
          <div className="dc-emoji-grid">
            {AVATAR_EMOJI.map((emoji) => (
              <button
                key={emoji}
                type="button"
                className="dc-emoji-btn"
                aria-pressed={participant.avatar === emoji}
                onClick={() => pick(emoji)}
              >
                {emoji}
              </button>
            ))}
          </div>
          <TextInput
            mt="sm"
            size="md"
            label={t('fields.avatarCustom')}
            defaultValue={participant.avatar && !AVATAR_EMOJI.includes(participant.avatar) ? participant.avatar : ''}
            onChange={(e) => {
              const value = Array.from(e.currentTarget.value.trim()).slice(0, MAX_CODE_POINTS).join('');
              onChange(value || undefined);
            }}
          />
          <Button mt="sm" fullWidth variant="default" size="md" mih={44} onClick={() => pick(undefined)}>
            {t('fields.avatarNone')}
          </Button>
        </div>
      </Popover.Dropdown>
    </Popover>
  );
}
