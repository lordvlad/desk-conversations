import { IconUsersGroup } from '@tabler/icons-react';
import { useTranslation } from 'react-i18next';
import { ListRow } from '../../lib/ListRow';

/** Home action: opens "Who's here?" so voices can be learned before the conversation starts. */
export function WhosHereButton() {
  const { t } = useTranslation('enrollment');
  return <ListRow href="#/enroll" icon={<IconUsersGroup size={22} />} title={t('home.button')} hint={t('home.hint')} />;
}
