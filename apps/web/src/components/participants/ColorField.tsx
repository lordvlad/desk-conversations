import { ColorInput, Input } from '@mantine/core';
import { IconCheck } from '@tabler/icons-react';
import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { PALETTES, PALETTE_SIZE, paletteIndex, readableTextColor } from '../../appearance/palettes';
import { useSettings } from '../../state/hooks';

const HEX = /^#[0-9a-f]{6}$/i;
const COMMIT_DELAY_MS = 400;

export type ColorFieldProps = {
  /** `palette:N` or `#rrggbb` */
  value: string;
  onChange(color: string): void;
};

/** Palette swatches of the active speaker palette (stored as `palette:N`, so a palette switch recolours everyone) + a custom colour. */
export function ColorField({ value, onChange }: ColorFieldProps) {
  const { t } = useTranslation('participants');
  const palette = useSettings((s) => s.appearance.speakerPalette);
  const colors = PALETTES[palette];
  const selected = paletteIndex(value);
  const [custom, setCustom] = useState(selected === undefined ? value : '');
  const edited = useRef(false);
  const labelId = useId();
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  useEffect(() => {
    if (!edited.current) setCustom(selected === undefined ? value : '');
  }, [value, selected]);

  useEffect(() => {
    if (!edited.current) return;
    if (!HEX.test(custom) || custom.toLowerCase() === value.toLowerCase()) return;
    const timer = setTimeout(() => onChangeRef.current(custom), COMMIT_DELAY_MS);
    return () => clearTimeout(timer);
  }, [custom, value]);

  return (
    <div>
      <Input.Label id={labelId}>{t('fields.color')}</Input.Label>
      <div className="dc-swatches" role="radiogroup" aria-labelledby={labelId}>
        {colors.slice(0, PALETTE_SIZE).map((hex, i) => {
          const checked = selected === i;
          return (
            <button
              key={i}
              type="button"
              role="radio"
              aria-checked={checked}
              aria-label={t('fields.colorPalette', { n: i + 1 })}
              className="dc-swatch"
              onClick={() => {
                edited.current = false;
                setCustom('');
                onChange(`palette:${i}`);
              }}
            >
              <span className="dc-swatch__dot" style={{ background: hex, color: readableTextColor(hex) }}>
                {checked && <IconCheck size={18} stroke={3} aria-hidden />}
              </span>
            </button>
          );
        })}
      </div>
      <ColorInput
        mt="xs"
        size="md"
        label={t('fields.colorCustom')}
        placeholder="#rrggbb"
        format="hex"
        withEyeDropper={false}
        value={custom}
        onChange={(v) => {
          edited.current = true;
          setCustom(v);
        }}
      />
    </div>
  );
}
