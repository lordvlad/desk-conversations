import { Button, Stack, Text } from '@mantine/core';
import { IconBell, IconMicrophone, IconSettings } from '@tabler/icons-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { PermissionView } from '../permissions';

type Tr = (key: string, opts?: Record<string, unknown>) => string;

export type PermissionRowProps = {
  view: PermissionView;
  /** the last request call failed (plugin error) */
  failed: boolean;
  onAllow(): Promise<void>;
  onOpenSettings(): Promise<void>;
};

/** One permission: title, rationale/explanation and the single action that fits its state. */
export function PermissionRow({ view, failed, onAllow, onOpenSettings }: PermissionRowProps) {
  const { t } = useTranslation('android');
  const tr = t as unknown as Tr;
  const [busy, setBusy] = useState(false);
  const base = `permissions.${view.id}`;
  const headingId = `dc-android-perm-${view.id}`;

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Stack gap="xs" role="group" aria-labelledby={headingId} className="dc-android-perm">
      <div className="dc-android-perm-head">
        {view.id === 'microphone' ? <IconMicrophone size={22} aria-hidden /> : <IconBell size={22} aria-hidden />}
        <Text id={headingId} fw={600}>
          {tr(`${base}.title`)}
        </Text>
      </div>
      <Text size="sm">{tr(`${base}.${view.text}`)}</Text>
      {failed && (
        <Text size="sm" c="red" role="alert">
          {tr(`${base}.failed`)}
        </Text>
      )}
      {view.action === 'allow' ? (
        <Button size="md" mih={44} loading={busy} onClick={() => void run(onAllow)} className="dc-android-perm-action">
          {tr(`${base}.allow`)}
        </Button>
      ) : (
        <Button
          size="md"
          mih={44}
          variant="default"
          leftSection={<IconSettings size={18} aria-hidden />}
          loading={busy}
          onClick={() => void run(onOpenSettings)}
          className="dc-android-perm-action"
        >
          {tr(`${base}.openSettings`)}
        </Button>
      )}
    </Stack>
  );
}
