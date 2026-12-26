import { Badge, Button, Group, Menu, Paper, SegmentedControl, Stack, Switch, TagsInput, Text, TextInput } from '@mantine/core';
import { IconArrowMerge, IconCheck, IconTrash } from '@tabler/icons-react';
import type { Participant, ParticipantSide } from '@dc/core';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { participantActions } from '../../ext';
import { AvatarField } from './AvatarField';
import { ColorField } from './ColorField';
import { ParticipantAvatar } from './ParticipantAvatar';
import { normalizeAliases } from './rules';

const NAME_COMMIT_DELAY_MS = 600;
const SIDES: readonly ParticipantSide[] = ['left', 'center', 'right'];

export type ParticipantCardProps = {
  participant: Participant;
  /** everyone this participant can be merged into (empty hides the merge button) */
  mergeTargets: readonly Participant[];
  canDelete: boolean;
  /** number of recent captions by this participant while a session runs (0 hides the hint) */
  recentCount: number;
  /** focus the name field on mount (just added) */
  autoFocus?: boolean;
  onChange(next: Participant): void;
  onMeChange(isMe: boolean): void;
  onRequestMerge(into: Participant): void;
  onRequestDelete(): void;
};

/** One editable roster entry: name, avatar, colour, side, Me, aliases, merge/delete and registry-provided actions. */
export function ParticipantCard({
  participant,
  mergeTargets,
  canDelete,
  recentCount,
  autoFocus,
  onChange,
  onMeChange,
  onRequestMerge,
  onRequestDelete,
}: ParticipantCardProps) {
  const { t } = useTranslation('participants');
  const extraActions = participantActions.useItems();
  const [name, setName] = useState(participant.name);
  const nameRef = useRef<HTMLInputElement>(null);
  const latest = useRef({ participant, onChange });
  latest.current = { participant, onChange };

  // follow outside changes (merge, other screens) unless the user is typing in the field
  useEffect(() => {
    if (document.activeElement !== nameRef.current) setName(participant.name);
  }, [participant.name]);

  useEffect(() => {
    if (autoFocus) nameRef.current?.focus();
  }, [autoFocus]);

  // persist while typing (debounced) so a screen change never loses the edit
  useEffect(() => {
    const trimmed = name.trim();
    if (!trimmed || trimmed === latest.current.participant.name) return;
    const timer = setTimeout(() => {
      const { participant: current, onChange: commit } = latest.current;
      if (trimmed !== current.name) commit({ ...current, name: trimmed });
    }, NAME_COMMIT_DELAY_MS);
    return () => clearTimeout(timer);
  }, [name]);

  const commitName = () => {
    const trimmed = name.trim();
    if (!trimmed) setName(participant.name);
    else if (trimmed !== participant.name) onChange({ ...participant, name: trimmed });
  };

  const sideLabels: Record<ParticipantSide, string> = {
    left: t('sides.left'),
    center: t('sides.center'),
    right: t('sides.right'),
  };

  return (
    <Paper component="li" withBorder radius="md" p="md">
      <Stack gap="md">
        <Group gap="sm" wrap="nowrap" align="flex-end">
          <AvatarField participant={participant} onChange={(avatar) => onChange({ ...participant, avatar })} />
          <TextInput
            ref={nameRef}
            flex={1}
            size="md"
            label={t('fields.name')}
            value={name}
            maxLength={60}
            onChange={(e) => setName(e.currentTarget.value)}
            onBlur={commitName}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commitName();
            }}
          />
        </Group>

        <Group gap="xs">
          {participant.profileId && (
            <Badge color="green" variant="light" size="lg" leftSection={<IconCheck size={14} aria-hidden />}>
              {t('enrolled')}
            </Badge>
          )}
          {recentCount > 0 && (
            <Badge color="gray" variant="outline" size="lg">
              {t('recent', { count: recentCount })}
            </Badge>
          )}
        </Group>

        <ColorField value={participant.color} onChange={(color) => onChange({ ...participant, color })} />

        <div>
          <Text component="span" size="sm" fw={500} id={`side-${participant.id}`}>
            {t('fields.side')}
          </Text>
          <SegmentedControl
            fullWidth
            size="md"
            mt={4}
            aria-labelledby={`side-${participant.id}`}
            value={participant.side}
            onChange={(side) => onChange({ ...participant, side: side as ParticipantSide })}
            data={SIDES.map((side) => ({ value: side, label: sideLabels[side] }))}
          />
        </div>

        <Switch
          size="md"
          label={t('fields.me')}
          description={t('fields.meHint')}
          checked={participant.isMe}
          onChange={(e) => onMeChange(e.currentTarget.checked)}
        />

        <TagsInput
          size="md"
          label={t('fields.aliases')}
          description={t('fields.aliasesHint')}
          placeholder={t('fields.aliasesPlaceholder')}
          splitChars={[',']}
          acceptValueOnBlur
          clearable
          value={participant.aliases}
          onChange={(aliases) => onChange({ ...participant, aliases: normalizeAliases(aliases, participant.name) })}
        />

        <Group gap="xs">
          {mergeTargets.length > 0 && (
            <Menu position="bottom-start" withinPortal styles={{ item: { minHeight: 44 } }}>
              <Menu.Target>
                <Button
                  variant="default"
                  size="md"
                  mih={44}
                  leftSection={<IconArrowMerge size={18} aria-hidden />}
                  aria-label={t('actions.mergeAria', { name: participant.name })}
                >
                  {t('actions.merge')}
                </Button>
              </Menu.Target>
              <Menu.Dropdown>
                <Menu.Label>{t('actions.mergeInto')}</Menu.Label>
                {mergeTargets.map((target) => (
                  <Menu.Item key={target.id} onClick={() => onRequestMerge(target)}>
                    {target.name}
                  </Menu.Item>
                ))}
              </Menu.Dropdown>
            </Menu>
          )}
          {extraActions.map((item) => (
            <item.component key={item.id} participant={participant} />
          ))}
          <Button
            variant="subtle"
            color="red"
            size="md"
            mih={44}
            disabled={!canDelete}
            leftSection={<IconTrash size={18} aria-hidden />}
            aria-label={t('actions.deleteAria', { name: participant.name })}
            onClick={onRequestDelete}
          >
            {t('actions.delete')}
          </Button>
        </Group>
      </Stack>
    </Paper>
  );
}
