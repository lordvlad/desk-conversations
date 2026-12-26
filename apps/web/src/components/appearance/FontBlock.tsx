import { Alert, Button, FileInput, Group, Select, Stack, Text, TextInput } from '@mantine/core';
import { useDebouncedCallback } from '@mantine/hooks';
import { IconInfoCircle, IconUpload } from '@tabler/icons-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { FontFamilySetting } from '@dc/core';
import { APPEARANCE_OPTIONS } from '@dc/store';
import { fontStack } from '../../appearance/cssVars';
import { discardAssetIfUnused, storeAsset } from './assetActions';
import { checkFontFile, FONT_ACCEPT, formatBytes, MAX_FONT_BYTES } from './files';
import { patchAppearance, useAppearanceValue } from './fields';
import { useAssetName } from './useAssetName';

const GOOGLE_DEBOUNCE_MS = 800;

type Tr = (key: string, opts?: Record<string, unknown>) => string;

/** Font family select (each option in its own face) plus the two custom-font inputs. */
export function FontBlock() {
  const { t, i18n } = useTranslation('appearance');
  const tr = t as unknown as Tr;
  const family = useAppearanceValue('fontFamily');
  const google = useAppearanceValue('customGoogleFont');
  const assetId = useAppearanceValue('customFontAssetId');
  const assetName = useAssetName(assetId);
  const [draft, setDraft] = useState(google);
  const [fileError, setFileError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => setDraft(google), [google]);

  const commitGoogle = useDebouncedCallback((v: string) => patchAppearance({ customGoogleFont: v }), {
    delay: GOOGLE_DEBOUNCE_MS,
    flushOnUnmount: true,
  });

  const stackFor = (f: FontFamilySetting) => fontStack({ fontFamily: f, customGoogleFont: google });

  const pickFile = async (file: File | null) => {
    if (!file) return;
    setFileError(null);
    const check = checkFontFile(file);
    if (!check.ok) {
      setFileError(t(`font.fileError.${check.code}`, { max: formatBytes(MAX_FONT_BYTES, i18n.language) }));
      return;
    }
    setBusy(true);
    try {
      const previous = assetId;
      const id = await storeAsset('font', file, check.mime);
      patchAppearance({ customFontAssetId: id, fontFamily: 'custom-local' });
      if (previous && previous !== id) await discardAssetIfUnused(previous);
    } catch {
      setFileError(t('font.fileError.store'));
    } finally {
      setBusy(false);
    }
  };

  const removeFile = () => {
    const previous = assetId;
    patchAppearance({ customFontAssetId: '', ...(family === 'custom-local' ? { fontFamily: 'system' as const } : {}) });
    void discardAssetIfUnused(previous);
  };

  return (
    <Stack gap="sm">
      <Select
        label={t('font.family.label')}
        data={APPEARANCE_OPTIONS.fontFamily.map((f) => ({ value: f, label: tr(`font.family.${f}`) }))}
        value={family}
        allowDeselect={false}
        onChange={(v) => v && patchAppearance({ fontFamily: v as FontFamilySetting })}
        comboboxProps={{ withinPortal: true }}
        renderOption={({ option }) => (
          <span style={{ fontFamily: stackFor(option.value as FontFamilySetting), fontSize: '1.05em' }}>{option.label}</span>
        )}
        styles={{ input: { minHeight: 44, fontFamily: stackFor(family) } }}
      />

      {family === 'custom-google' && (
        <Stack gap="xs">
          <TextInput
            label={t('font.google.label')}
            description={t('font.google.hint')}
            placeholder="Merriweather"
            value={draft}
            maxLength={100}
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            onChange={(e) => {
              setDraft(e.currentTarget.value);
              commitGoogle(e.currentTarget.value);
            }}
            onBlur={() => commitGoogle.flush()}
            styles={{ input: { minHeight: 44 } }}
          />
          <Alert variant="light" color="blue" icon={<IconInfoCircle aria-hidden="true" />} p="xs">
            <Text size="sm">{t('font.google.privacy')}</Text>
          </Alert>
        </Stack>
      )}

      {family === 'custom-local' && (
        <Stack gap="xs">
          <FileInput
            label={t('font.local.label')}
            description={t('font.local.hint', { max: formatBytes(MAX_FONT_BYTES, i18n.language) })}
            placeholder={t('font.local.placeholder')}
            accept={FONT_ACCEPT}
            value={null}
            onChange={(f) => void pickFile(f)}
            leftSection={<IconUpload size={16} aria-hidden="true" />}
            disabled={busy}
            error={fileError}
            styles={{ input: { minHeight: 44 } }}
          />
          <Group gap="sm" justify="space-between" wrap="wrap">
            <Text size="sm" role="status">
              {assetId
                ? assetName
                  ? t('font.local.current', { name: assetName })
                  : t('font.local.missing')
                : t('font.local.none')}
            </Text>
            {assetId && (
              <Button variant="default" size="sm" mih={44} onClick={removeFile}>
                {t('font.local.remove')}
              </Button>
            )}
          </Group>
        </Stack>
      )}
    </Stack>
  );
}
