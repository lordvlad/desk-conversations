import { Alert, Button, Container, Group, Stack, Text, TextInput, Title } from '@mantine/core';
import { IconAlertTriangle, IconEar, IconMicrophone } from '@tabler/icons-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { parseJoinParams, sanitizeName } from '@dc/rtc';
import { ColorField } from '../../components/participants/ColorField';
import type { RouteProps } from '../../ext';
import { useDocumentTitle } from '../live/hooks';
import { GuestScreen, type GuestProfile } from './GuestScreen';
import './guests.css';

const NAME_KEY = 'dc.guest.name';
const COLOR_KEY = 'dc.guest.color';

const read = (k: string): string | undefined => {
  try {
    return localStorage.getItem(k) ?? undefined;
  } catch {
    return undefined;
  }
};
const write = (k: string, v: string) => {
  try {
    localStorage.setItem(k, v);
  } catch {
    /* private mode: nothing is remembered */
  }
};

type MicError = 'micDenied' | 'micUnavailable' | 'needsHttps';

/** Audio constraints for guest phones: they also hear other people, so all processing is on (DESIGN §5.7). */
export const GUEST_AUDIO: MediaTrackConstraints = {
  echoCancellation: true,
  noiseSuppression: true,
  autoGainControl: true,
  channelCount: 1,
};

async function acquireMic(): Promise<{ stream?: MediaStream; error?: MicError }> {
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) return { error: 'needsHttps' };
  try {
    return { stream: await navigator.mediaDevices.getUserMedia({ audio: GUEST_AUDIO }) };
  } catch (e) {
    const name = (e as DOMException).name;
    return { error: name === 'NotAllowedError' || name === 'SecurityError' ? 'micDenied' : 'micUnavailable' };
  }
}

function JoinForm({ onJoin }: { onJoin(profile: GuestProfile, mic: MediaStream | undefined): void }) {
  const { t } = useTranslation('guests');
  const [name, setName] = useState(read(NAME_KEY) ?? '');
  const [color, setColor] = useState(read(COLOR_KEY) ?? `palette:${1 + Math.floor(Math.random() * 7)}`);
  const [busy, setBusy] = useState(false);
  const [micError, setMicError] = useState<MicError>();
  const clean = sanitizeName(name, '');
  const go = async (withMic: boolean) => {
    setBusy(true);
    setMicError(undefined);
    let stream: MediaStream | undefined;
    if (withMic) {
      const r = await acquireMic();
      if (!r.stream) {
        setMicError(r.error);
        setBusy(false);
        return;
      }
      stream = r.stream;
    }
    write(NAME_KEY, clean);
    write(COLOR_KEY, color);
    onJoin({ name: clean || t('join.namePlaceholder'), color, listenerOnly: !withMic }, stream);
  };
  return (
    <Container size="xs" py="xl">
      <Stack gap="lg">
        <Title order={1} size="h2">
          {t('join.title')}
        </Title>
        <Text>{t('join.intro')}</Text>
        <TextInput
          label={t('join.name')}
          placeholder={t('join.namePlaceholder')}
          value={name}
          maxLength={40}
          size="md"
          autoComplete="given-name"
          styles={{ input: { fontSize: 16 } }}
          onChange={(e) => setName(e.currentTarget.value)}
        />
        <ColorField value={color} onChange={setColor} />
        {micError && (
          <Alert color="orange" icon={<IconAlertTriangle aria-hidden />} role="alert">
            {t(`join.${micError}`)}
          </Alert>
        )}
        <Stack gap="xs">
          <Button size="lg" mih={56} loading={busy} leftSection={<IconMicrophone size={22} aria-hidden />} onClick={() => void go(true)}>
            {t('join.withMic')}
          </Button>
          <Text size="sm" c="dimmed">
            {t('join.micHint')}
          </Text>
        </Stack>
        <Stack gap="xs">
          <Button size="lg" mih={56} variant="default" disabled={busy} leftSection={<IconEar size={22} aria-hidden />} onClick={() => void go(false)}>
            {t('join.listenOnly')}
          </Button>
          <Text size="sm" c="dimmed">
            {t('join.listenHint')}
          </Text>
        </Stack>
      </Stack>
    </Container>
  );
}

/** Chromeless guest page for `#join=<room>&k=<secret>`: name/colour/mic choice, then the read-only transcript. */
export function GuestRoute({ query }: RouteProps) {
  const { t } = useTranslation('guests');
  const { t: tc } = useTranslation('common');
  const params = useMemo(() => parseJoinParams(query), [query]);
  const [joined, setJoined] = useState<{ profile: GuestProfile; mic?: MediaStream }>();
  useDocumentTitle(`${t('join.title')} · ${tc('appName')}`);
  if (!params) {
    return (
      <Container size="xs" py="xl">
        <Alert color="red" icon={<IconAlertTriangle aria-hidden />} role="alert" title={t('join.title')}>
          {t('join.invalid')}
        </Alert>
        <Group mt="md">
          <Button component="a" href="#/" variant="default" mih={44}>
            {tc('goHome')}
          </Button>
        </Group>
      </Container>
    );
  }
  if (!joined) return <JoinForm onJoin={(profile, mic) => setJoined({ profile, mic })} />;
  return <GuestScreen params={params} profile={joined.profile} mic={joined.mic} />;
}
