import { NumberInput, PasswordInput, Select, Stack, Switch, TextInput } from '@mantine/core';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { JSONSchema } from '@dc/engines';
import { fieldDefault, resolveConfig, schemaToFields, withConfigValue, type EngineConfig, type SchemaField } from './schema';

export type SchemaFormProps = {
  /** form id prefix (unique per engine) for stable element ids */
  idPrefix: string;
  schema: JSONSchema;
  /** the stored config (`settings.engineConfigs[engineId]`); defaults are applied for display */
  stored: EngineConfig | undefined;
  /** receives the full new stored config */
  onChange(next: EngineConfig): void;
};

type Tr = (key: string, opts?: Record<string, unknown>) => string;

function useFieldTexts() {
  const { t } = useTranslation();
  const tr = t as unknown as Tr;
  return (field: SchemaField) => ({
    label: field.labelKey ? tr(field.labelKey, { defaultValue: field.label }) : field.label,
    description: field.descriptionKey
      ? tr(field.descriptionKey, { defaultValue: field.description ?? '' }) || undefined
      : field.description,
  });
}

function NumberField({
  field,
  label,
  description,
  value,
  fallback,
  onCommit,
}: {
  field: Extract<SchemaField, { kind: 'number' }>;
  label: string;
  description?: string | undefined;
  value: number | undefined;
  fallback: number | undefined;
  onCommit(v: number | undefined): void;
}) {
  const effective = value ?? fallback;
  const [draft, setDraft] = useState<number | string>(effective ?? '');
  useEffect(() => setDraft(effective ?? ''), [effective]);
  return (
    <NumberInput
      label={label}
      description={description}
      value={draft}
      min={field.min}
      max={field.max}
      allowDecimal={!field.integer}
      clampBehavior="none"
      withAsterisk={field.required}
      inputMode={field.integer ? 'numeric' : 'decimal'}
      onChange={(v) => {
        setDraft(v);
        if (typeof v === 'number') onCommit(v);
      }}
      onBlur={() => {
        if (draft === '') onCommit(undefined);
        setDraft(effective ?? '');
      }}
      styles={{ input: { minHeight: 44 } }}
    />
  );
}

export function SchemaForm({ idPrefix, schema, stored, onChange }: SchemaFormProps) {
  const { t } = useTranslation('engines');
  const texts = useFieldTexts();
  const fields = useMemo(() => schemaToFields(schema), [schema]);
  const resolved = resolveConfig(schema, stored);
  const commit = (key: string, raw: unknown) => onChange(withConfigValue(schema, stored, key, raw));

  return (
    <Stack gap="md">
      {fields.map((field) => {
        const { label, description } = texts(field);
        const id = `${idPrefix}-${field.key}`;
        switch (field.kind) {
          case 'boolean':
            return (
              <Switch
                key={field.key}
                id={id}
                label={label}
                description={description}
                checked={resolved[field.key] === true}
                onChange={(e) => commit(field.key, e.currentTarget.checked)}
                styles={{ track: { cursor: 'pointer' }, label: { cursor: 'pointer' } }}
              />
            );
          case 'number':
            return (
              <NumberField
                key={field.key}
                field={field}
                label={label}
                description={description}
                value={typeof stored?.[field.key] === 'number' ? (stored[field.key] as number) : undefined}
                fallback={fieldDefault(field) as number | undefined}
                onCommit={(v) => commit(field.key, v)}
              />
            );
          case 'select':
            return (
              <Select
                key={field.key}
                id={id}
                label={label}
                description={description}
                data={field.options.map((o) => ({ value: o, label: o }))}
                value={resolved[field.key] === undefined ? null : String(resolved[field.key])}
                allowDeselect={!field.required && field.default === undefined}
                withAsterisk={field.required}
                comboboxProps={{ withinPortal: true }}
                onChange={(v) => commit(field.key, v ?? undefined)}
                styles={{ input: { minHeight: 44 } }}
              />
            );
          case 'secret':
            return (
              <PasswordInput
                key={field.key}
                id={id}
                label={label}
                description={description ? `${description} ${t('form.secretNote')}` : t('form.secretNote')}
                value=""
                placeholder="••••••••"
                readOnly
                aria-readonly
                styles={{ input: { minHeight: 44 } }}
              />
            );
          case 'text':
            return (
              <TextInput
                key={field.key}
                id={id}
                label={label}
                description={description}
                value={typeof resolved[field.key] === 'string' ? (resolved[field.key] as string) : ''}
                withAsterisk={field.required}
                autoComplete="off"
                autoCapitalize="off"
                spellCheck={false}
                onChange={(e) => commit(field.key, e.currentTarget.value)}
                styles={{ input: { minHeight: 44 } }}
              />
            );
        }
      })}
    </Stack>
  );
}
