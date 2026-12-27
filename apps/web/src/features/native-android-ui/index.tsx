import { IconBrandAndroid } from '@tabler/icons-react';
import { registerBottomBarItem, registerEngineCardExtra, registerHomeAction, registerSessionHook, registerSettingsSection } from '../../ext';
import { isNativeAndroid } from '../native-android/env';
import { AndroidSettings } from './components/AndroidSettings';
import { NativeSpeechEngineExtra, SherpaEngineExtra } from './components/EngineExtras';
import { PermissionsCard } from './components/PermissionsCard';
import { PlaybackCaptureButton } from './components/PlaybackCaptureButton';
import { androidForegroundHook } from './foregroundWiring';

// Everything here only exists inside the Capacitor Android shell; on the web nothing is registered.
if (isNativeAndroid()) {
  registerHomeAction({ id: 'android-permissions', order: 5, component: PermissionsCard });
  registerSettingsSection({
    id: 'android',
    order: 45,
    titleKey: 'android:title',
    descriptionKey: 'android:description',
    icon: <IconBrandAndroid size={22} />,
    component: AndroidSettings,
  });
  registerEngineCardExtra({ id: 'android-sherpa-models', engineIds: ['sherpa-onnx'], component: SherpaEngineExtra });
  registerEngineCardExtra({ id: 'android-native-speech-pack', engineIds: ['native-speech'], component: NativeSpeechEngineExtra });
  registerBottomBarItem({ id: 'playback-capture', order: 30, component: PlaybackCaptureButton });
  registerSessionHook(androidForegroundHook);
}
