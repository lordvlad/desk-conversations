import { Badge, Button, Group, Menu, Modal, Select, Stack, Text, TextInput } from '@mantine/core';
import {
  IconDeviceFloppy,
  IconDownload,
  IconRefresh,
  IconTrash,
  IconUpload,
} from '@tabler/icons-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Preset } from '@dc/core';
import {
  BUILTIN_PRESETS,
  PresetFormatError,
  defaultAppearance,
  deletePreset,
  listPresets,
  parsePresetFile,
  savePreset,
  serializePresets,
  settingsStore,
} from '@dc/store';
import { useSettings } from '../../state/hooks';
import { ConfirmDialog } from '../../lib/ConfirmDialog';
import { downloadFile } from '../../lib/download';
import { checkPresetFile, presetFileName } from './files';
import { appearanceEquals, exportEntries, uniquePresetName, validatePresetName } from './presets';

type Tr = (key: string, opts?: Record<string, unknown>) => string;
type Status = { kind: 'ok' | 'error'; text: string };

export type PresetBarProps = {
  /** compact = just the preset select + reset (live quick panel) */
  compact?: boolean;
};

export function PresetBar({ compact }: PresetBarProps) {
  const { t } = useTranslation(['appearance', 'common']);
  const tr = t as unknown as Tr;
  const appearance = useSettings((s) => s.appearance);
  const activeId = useSettings((s) => s.activePresetId);
  const [userPresets, setUserPresets] = useState<Preset[]>([]);
  const [status, setStatus] = useState<Status | null>(null);
  const [saveOpen, setSaveOpen] = useState(false);
  const [name, setName] = useState('');
  const [confirm, setConfirm] = useState<'delete' | 'reset' | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const reload = useCallback(async () => {
    try {
      setUserPresets(await listPresets());
    } catch {
      setStatus({ kind: 'error', text: t('presets.loadFailed') });
    }
  }, [t]);
  useEffect(() => void reload(), [reload]);

  const builtin = BUILTIN_PRESETS.find((p) => p.id === activeId);
  const user = userPresets.find((p) => p.id === activeId);
  const activePreset = builtin ?? user;
  const modified = activePreset !== undefined && !appearanceEquals(appearance, activePreset.appearance);
  const activeName = builtin ? tr(builtin.nameKey) : (user?.name ?? t('presets.custom'));

  const run = async (action: () => Promise<Status | void>) => {
    try {
      const s = await action();
      if (s) setStatus(s);
    } catch {
      setStatus({ kind: 'error', text: t('presets.failed') });
    }
  };

  const apply = (id: string | null) => {
    const p = BUILTIN_PRESETS.find((x) => x.id === id) ?? userPresets.find((x) => x.id === id);
    if (!p) return;
    settingsStore.getState().replaceAppearance({ ...p.appearance }, p.id);
    setStatus({ kind: 'ok', text: t('presets.applied', { name: 'nameKey' in p ? tr(p.nameKey) : p.name }) });
  };

  const nameError = validatePresetName(name, userPresets);

  const saveNew = () =>
    run(async () => {
      if (nameError) return;
      const saved = await savePreset({ name, appearance });
      settingsStore.getState().update({ activePresetId: saved.id });
      setSaveOpen(false);
      await reload();
      return { kind: 'ok', text: t('presets.saved', { name: saved.name }) };
    });

  const update = () =>
    run(async () => {
      if (!user) return;
      await savePreset({ id: user.id, name: user.name, appearance });
      await reload();
      return { kind: 'ok', text: t('presets.updated', { name: user.name }) };
    });

  const remove = () =>
    run(async () => {
      if (!user) return;
      await deletePreset(user.id);
      settingsStore.getState().update({ activePresetId: null });
      await reload();
      return { kind: 'ok', text: t('presets.deleted', { name: user.name }) };
    });

  const exportPresets = (scope: 'all' | 'current') => {
    const entries = exportEntries(scope, { userPresets, currentName: activeName, current: appearance });
    downloadFile({
      filename: presetFileName(new Date(), scope === 'all' ? 'all' : 'single'),
      mime: 'application/json',
      content: serializePresets(entries),
    });
    setStatus({ kind: 'ok', text: t('presets.exported', { count: entries.length }) });
  };

  const importFile = async (file: File) => {
    const check = checkPresetFile(file);
    if (!check.ok) {
      setStatus({ kind: 'error', text: t(`presets.import.file.${check.code}`) });
      return;
    }
    await run(async () => {
      let entries;
      try {
        entries = parsePresetFile(await file.text());
      } catch (e) {
        const code = e instanceof PresetFormatError ? e.code : 'invalid-json';
        return { kind: 'error', text: t(`presets.import.error.${code}`) };
      }
      const taken = userPresets.map((p) => p.name);
      let last: Preset | undefined;
      for (const entry of entries) {
        const unique = uniquePresetName(entry.name, taken);
        taken.push(unique);
        last = await savePreset({ name: unique, appearance: entry.appearance });
      }
      await reload();
      if (entries.length === 1 && last) apply(last.id);
      return { kind: 'ok', text: t('presets.import.done', { count: entries.length }) };
    });
  };

  const selectData = [
    { group: t('presets.builtin'), items: BUILTIN_PRESETS.map((p) => ({ value: p.id, label: tr(p.nameKey) })) },
    ...(userPresets.length > 0 ? [{ group: t('presets.mine'), items: userPresets.map((p) => ({ value: p.id, label: p.name })) }] : []),
  ];

  return (
    <Stack gap="sm" className="dc-preset-bar">
      <Group align="flex-end" gap="sm" wrap="wrap">
        <Select
          label={t('presets.label')}
          placeholder={t('presets.custom')}
          data={selectData}
          value={activePreset?.id ?? null}
          allowDeselect={false}
          onChange={apply}
          comboboxProps={{ withinPortal: true }}
          style={{ flex: '1 1 200px', minWidth: 0 }}
          styles={{ input: { minHeight: 44 } }}
        />
        {modified && (
          <Badge color="orange" variant="light" size="lg" radius="sm" styles={{ root: { textTransform: 'none' } }}>
            {t('presets.modified')}
          </Badge>
        )}
        <Button
          variant="default"
          mih={44}
          leftSection={<IconRefresh size={16} aria-hidden="true" />}
          onClick={() => setConfirm('reset')}
        >
          {t('presets.reset')}
        </Button>
      </Group>

      {!compact && (
        <Group gap="sm" wrap="wrap">
          <Button
            variant="default"
            mih={44}
            leftSection={<IconDeviceFloppy size={16} aria-hidden="true" />}
            onClick={() => {
              setName('');
              setSaveOpen(true);
            }}
          >
            {t('presets.saveAs')}
          </Button>
          {user && (
            <>
              <Button variant="default" mih={44} onClick={() => void update()} disabled={!modified}>
                {t('presets.update')}
              </Button>
              <Button
                variant="default"
                color="red"
                mih={44}
                leftSection={<IconTrash size={16} aria-hidden="true" />}
                onClick={() => setConfirm('delete')}
              >
                {t('presets.delete')}
              </Button>
            </>
          )}
          <Menu position="bottom-start" withinPortal>
            <Menu.Target>
              <Button variant="default" mih={44} leftSection={<IconDownload size={16} aria-hidden="true" />}>
                {t('presets.export')}
              </Button>
            </Menu.Target>
            <Menu.Dropdown>
              <Menu.Item onClick={() => exportPresets('current')}>{t('presets.exportCurrent')}</Menu.Item>
              <Menu.Item onClick={() => exportPresets('all')} disabled={userPresets.length === 0}>
                {t('presets.exportAll')}
              </Menu.Item>
            </Menu.Dropdown>
          </Menu>
          <Button
            variant="default"
            mih={44}
            leftSection={<IconUpload size={16} aria-hidden="true" />}
            onClick={() => fileInput.current?.click()}
          >
            {t('presets.import.button')}
          </Button>
          <input
            ref={fileInput}
            type="file"
            accept=".json,application/json"
            hidden
            aria-label={t('presets.import.button')}
            onChange={(e) => {
              const file = e.currentTarget.files?.[0];
              e.currentTarget.value = '';
              if (file) void importFile(file);
            }}
          />
        </Group>
      )}

      <Text
        size="sm"
        role={status?.kind === 'error' ? 'alert' : 'status'}
        c={status?.kind === 'error' ? 'red' : 'dimmed'}
        aria-live="polite"
        mih={status ? undefined : 0}
      >
        {status?.text}
      </Text>

      <Modal opened={saveOpen} onClose={() => setSaveOpen(false)} title={t('presets.saveAs')} centered>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void saveNew();
          }}
        >
          <Stack gap="md">
            <TextInput
              label={t('presets.nameLabel')}
              value={name}
              onChange={(e) => setName(e.currentTarget.value)}
              error={name !== '' && nameError ? t(`presets.nameError.${nameError}`) : undefined}
              maxLength={80}
              data-autofocus
              autoComplete="off"
              styles={{ input: { minHeight: 44 } }}
            />
            <Group justify="flex-end" gap="sm">
              <Button variant="default" mih={44} onClick={() => setSaveOpen(false)}>
                {t('common:cancel')}
              </Button>
              <Button type="submit" mih={44} disabled={nameError !== null}>
                {t('common:save')}
              </Button>
            </Group>
          </Stack>
        </form>
      </Modal>

      <ConfirmDialog
        opened={confirm === 'delete'}
        title={t('presets.delete')}
        confirmLabel={t('common:delete')}
        onConfirm={async () => {
          await remove();
          setConfirm(null);
        }}
        onClose={() => setConfirm(null)}
      >
        {t('presets.deleteConfirm', { name: user?.name ?? '' })}
      </ConfirmDialog>
      <ConfirmDialog
        opened={confirm === 'reset'}
        title={t('presets.reset')}
        confirmLabel={t('common:reset')}
        confirmColor="blue"
        onConfirm={() => {
          settingsStore.getState().replaceAppearance({ ...defaultAppearance }, 'default');
          setStatus({ kind: 'ok', text: t('presets.resetDone') });
          setConfirm(null);
        }}
        onClose={() => setConfirm(null)}
      >
        {t('presets.resetConfirm')}
      </ConfirmDialog>
    </Stack>
  );
}
