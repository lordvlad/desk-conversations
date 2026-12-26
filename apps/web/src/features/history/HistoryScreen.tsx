import type { RouteProps } from '../../ext';
import { HistoryDetail } from './HistoryDetail';
import { HistoryList } from './HistoryList';

/** `/history` lists saved conversations, `/history/:id` shows one. */
export function HistoryScreen({ params }: RouteProps) {
  return params.id ? <HistoryDetail id={params.id} /> : <HistoryList />;
}
