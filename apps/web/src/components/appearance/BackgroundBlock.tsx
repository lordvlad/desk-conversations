import { Button, FileInput, Group, Stack, Text } from '@mantine/core';
import { IconUpload } from '@tabler/icons-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { BackgroundType } from '@dc/core';
import { discardAssetIfUnused, storeAsset } from './assetActions';
import { ColorRow, SegmentedRow, SliderRow, patchAppearance, useAppearanceValue } from './fields';
import { checkImageFile, formatBytes, IMAGE_ACCEPT, MAX_IMAGE_BYTES } from './files';
import { useAssetName } from './useAssetName';

export function BackgroundBlock() {
  const { t, i18n } = useTranslation('appearance');
  const type = useAppearanceValue('backgroundType');
  const color = useAppearanceValue('backgroundColor');
  const from = useAppearanceValue('gradientFrom');
  const to = useAppearanceValue('gradientTo');
  const assetId = useAppearanceValue('backgroundImageAssetId');
  const assetName = useAssetName(assetId);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const pickImage = async (file: File | null) => {
    if (!file) return;
    setError(null);
    const check = checkImageFile(file);
    if (!check.ok) {
      setError(t(`background.image.error.${check.code}`, { max: formatBytes(MAX_IMAGE_BYTES, i18n.language) }));
      return;
    }
    setBusy(true);
    try {
      const previous = assetId;
      const id = await storeAsset('image', file, check.mime);
      patchAppearance({ backgroundImageAssetId: id, backgroundType: 'image' });
      if (previous && previous !== id) await discardAssetIfUnused(previous);
    } catch {
      setError(t('background.image.error.store'));
    } finally {
      setBusy(false);
    }
  };

  const removeImage = () => {
    const previous = assetId;
    patchAppearance({ backgroundImageAssetId: '', ...(type === 'image' ? { backgroundType: 'solid' as const } : {}) });
    void discardAssetIfUnused(previous);
  };

  return (
    <Stack gap="md">
      <SegmentedRow<BackgroundType>
        label={t('background.type.label')}
        value={type}
        onChange={(v) => patchAppearance({ backgroundType: v })}
        options={[
          { value: 'solid', label: t('background.type.solid') },
          { value: 'gradient', label: t('background.type.gradient') },
          { value: 'image', label: t('background.type.image') },
        ]}
      />

      <ColorRow
        label={type === 'solid' ? t('background.color') : t('background.baseColor')}
        value={color}
        allowEmpty
        emptyLabel={t('background.themeDefault')}
        onCommit={(v) => patchAppearance({ backgroundColor: v })}
      />
      {color !== '' && (
        <Group>
          <Button variant="default" size="sm" mih={44} onClick={() => patchAppearance({ backgroundColor: '' })}>
            {t('background.useThemeDefault')}
          </Button>
        </Group>
      )}

      {type === 'gradient' && (
        <Stack gap="md">
          <Group grow align="flex-start" gap="sm">
            <ColorRow label={t('background.gradient.from')} value={from} onCommit={(v) => patchAppearance({ gradientFrom: v })} />
            <ColorRow label={t('background.gradient.to')} value={to} onCommit={(v) => patchAppearance({ gradientTo: v })} />
          </Group>
          <SliderRow field="gradientAngle" label={t('background.gradient.angle')} min={0} max={360} step={5} unit="°" />
        </Stack>
      )}

      {type === 'image' && (
        <Stack gap="xs">
          <FileInput
            label={t('background.image.label')}
            description={t('background.image.hint', { max: formatBytes(MAX_IMAGE_BYTES, i18n.language) })}
            placeholder={t('background.image.placeholder')}
            accept={IMAGE_ACCEPT}
            value={null}
            onChange={(f) => void pickImage(f)}
            leftSection={<IconUpload size={16} aria-hidden="true" />}
            disabled={busy}
            error={error}
            styles={{ input: { minHeight: 44 } }}
          />
          <Group gap="sm" justify="space-between" wrap="wrap">
            <Text size="sm" role="status">
              {assetId
                ? assetName
                  ? t('background.image.current', { name: assetName })
                  : t('background.image.missing')
                : t('background.image.none')}
            </Text>
            {assetId && (
              <Button variant="default" size="sm" mih={44} onClick={removeImage}>
                {t('background.image.remove')}
              </Button>
            )}
          </Group>
        </Stack>
      )}

      {type !== 'solid' && (
        <SliderRow
          field="backgroundOpacity"
          label={t('background.opacity')}
          description={t('background.opacityHint')}
          min={0}
          max={1}
          step={0.05}
          decimals={2}
        />
      )}
    </Stack>
  );
}
