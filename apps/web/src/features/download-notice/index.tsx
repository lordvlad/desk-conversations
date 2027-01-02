import { registerAppHost } from '../../ext';
import { DownloadNotices } from './DownloadNotices';

registerAppHost({ id: 'download-notices', order: 20, component: DownloadNotices });
