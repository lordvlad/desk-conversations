import { Loader, UnstyledButton } from '@mantine/core';
import { IconChevronRight } from '@tabler/icons-react';
import type { ReactNode } from 'react';
import './list.css';

export type ListRowProps = {
  icon?: ReactNode;
  title: ReactNode;
  /** second line: what the row does */
  hint?: ReactNode;
  /** current setting, shown at the end of the row */
  value?: ReactNode;
  href?: string;
  onClick?(): void;
  loading?: boolean;
  'aria-haspopup'?: 'dialog';
};

/** One row of a `.dc-list`: the whole row is the link or button. */
export function ListRow({ icon, title, hint, value, href, onClick, loading, ...rest }: ListRowProps) {
  const link = href ? { component: 'a' as const, href } : { onClick, disabled: loading };
  return (
    <UnstyledButton className="dc-list-row" aria-busy={loading || undefined} {...link} {...rest}>
      {(icon || loading) && (
        <span className="dc-list-icon" aria-hidden="true">
          {loading ? <Loader size={20} /> : icon}
        </span>
      )}
      <span className="dc-list-text">
        <span className="dc-list-title">{title}</span>
        {hint ? <span className="dc-list-hint">{hint}</span> : null}
      </span>
      {value ? <span className="dc-list-value">{value}</span> : null}
      <IconChevronRight className="dc-list-chevron" size={18} aria-hidden="true" />
    </UnstyledButton>
  );
}
