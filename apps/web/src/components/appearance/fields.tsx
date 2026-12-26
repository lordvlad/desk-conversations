import { ColorInput, Group, NumberInput, SegmentedControl, Slider, Stack, Text } from '@mantine/core';
import { useEffect, useId, useState, type ReactNode } from 'react';
import type { AppearanceSettings } from '@dc/core';
import { settingsStore } from '@dc/store';
import { useSettings } from '../../state/hooks';

/** Reads one appearance field; re-renders only when that field changes. */
export function useAppearanceValue<K extends keyof AppearanceSettings>(key: K): AppearanceSettings[K] {
  return useSettings((s) => s.appearance[key]);
}

export function patchAppearance(patch: Partial<AppearanceSettings>): void {
  settingsStore.getState().setAppearance(patch);
}

type NumericKey = {
  [K in keyof AppearanceSettings]: AppearanceSettings[K] extends number ? K : never;
}[keyof AppearanceSettings];

/** Labelled group: the label names the controls inside for assistive tech. */
export function Field({
  label,
  description,
  children,
}: {
  label: string;
  description?: ReactNode;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <Stack gap={6} role="group" aria-labelledby={`${id}-l`} aria-describedby={description ? `${id}-d` : undefined}>
      <Text id={`${id}-l`} size="sm" fw={600}>
        {label}
      </Text>
      {description && (
        <Text id={`${id}-d`} size="xs" c="dimmed">
          {description}
        </Text>
      )}
      {children}
    </Stack>
  );
}

export type SegmentedRowProps<T extends string> = {
  label: string;
  description?: ReactNode;
  value: T;
  options: { value: T; label: string }[];
  onChange(v: T): void;
};

export function SegmentedRow<T extends string>({ label, description, value, options, onChange }: SegmentedRowProps<T>) {
  return (
    <Field label={label} description={description}>
      <SegmentedControl
        className="dc-seg"
        fullWidth
        value={value}
        data={options}
        onChange={(v) => onChange(v as T)}
        aria-label={label}
      />
    </Field>
  );
}

export type SliderRowProps = {
  field: NumericKey;
  label: string;
  min: number;
  max: number;
  step: number;
  /** shown after the number (e.g. `px`, `%`) */
  unit?: string;
  /** decimals shown/typed in the number field */
  decimals?: number;
  description?: ReactNode;
  disabled?: boolean;
};

/** Slider + number input for one numeric appearance field. Live: every change is applied immediately. */
export function SliderRow({ field, label, min, max, step, unit, decimals = 0, description, disabled }: SliderRowProps) {
  const value = useAppearanceValue(field) as number;
  const [draft, setDraft] = useState<number | string>(value);
  useEffect(() => setDraft(value), [value]);
  const id = useId();

  return (
    <Stack gap={6} className="dc-slider-row">
      <Group justify="space-between" align="flex-end" wrap="nowrap" gap="md">
        <div style={{ minWidth: 0 }}>
          <Text id={`${id}-l`} size="sm" fw={600}>
            {label}
          </Text>
          {description && (
            <Text size="xs" c="dimmed">
              {description}
            </Text>
          )}
        </div>
        <NumberInput
          aria-labelledby={`${id}-l`}
          disabled={disabled}
          value={draft}
          min={min}
          max={max}
          step={step}
          decimalScale={decimals}
          fixedDecimalScale={false}
          allowDecimal={decimals > 0}
          clampBehavior="none"
          rightSection={unit ? <Text size="xs" c="dimmed" pr={6}>{unit}</Text> : undefined}
          rightSectionWidth={unit ? 34 : undefined}
          w={110}
          inputMode={decimals > 0 ? 'decimal' : 'numeric'}
          onChange={(v) => {
            setDraft(v);
            if (typeof v === 'number' && v >= min && v <= max) patchAppearance({ [field]: v });
          }}
          onBlur={() => setDraft(value)}
          styles={{ input: { minHeight: 44 } }}
        />
      </Group>
      <Slider
        thumbLabel={label}
        disabled={disabled}
        value={value}
        min={min}
        max={max}
        step={step}
        label={null}
        thumbSize={28}
        size="md"
        onChange={(v) => patchAppearance({ [field]: v })}
        className="dc-slider"
      />
    </Stack>
  );
}

/** Hex colour input that only commits complete `#rrggbb` values (the store would otherwise reset half-typed ones). */
export function ColorRow({
  label,
  value,
  onCommit,
  allowEmpty,
  emptyLabel,
}: {
  label: string;
  value: string;
  onCommit(hex: string): void;
  /** allow clearing to `''` (theme default) */
  allowEmpty?: boolean;
  emptyLabel?: string;
}) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  return (
    <ColorInput
      label={label}
      value={draft}
      format="hex"
      withEyeDropper={false}
      placeholder={allowEmpty ? emptyLabel : undefined}
      description={allowEmpty && value === '' ? emptyLabel : undefined}
      swatches={['#000000', '#ffffff', '#1e3a5f', '#0b1020', '#fff4c2', '#14301f', '#3b1f2b']}
      swatchesPerRow={7}
      onChange={(v) => {
        setDraft(v);
        const c = v.trim().toLowerCase();
        if (/^#[0-9a-f]{6}$/.test(c)) onCommit(c);
        else if (allowEmpty && c === '') onCommit('');
      }}
      onBlur={() => setDraft(value)}
      styles={{ input: { minHeight: 44 } }}
    />
  );
}
