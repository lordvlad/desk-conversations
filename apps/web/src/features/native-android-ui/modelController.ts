import { refreshInstalledModels } from '../native-android/installedModels';
import { SherpaOnnxEngine } from '../native-android/plugins/sherpaOnnxEngine';
import { createModelController } from './modelManager';

/** Process-wide download/delete controller (a running download survives leaving the settings page). */
export const modelController = createModelController(SherpaOnnxEngine, refreshInstalledModels);
