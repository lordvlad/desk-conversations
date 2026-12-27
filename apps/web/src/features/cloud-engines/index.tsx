import { assemblyAiEngine, gladiaEngine, speechmaticsEngine } from '@dc/engines';
import { registerEngine, registerEngineCardExtra } from '../../ext';
import { ApiKeyField } from './ApiKeyField';

// AssemblyAI, Speechmatics and Gladia: BYOK, tokens are minted directly or through the relay (DESIGN §3).
registerEngine(assemblyAiEngine);
registerEngine(speechmaticsEngine);
registerEngine(gladiaEngine);
registerEngineCardExtra({ id: 'relay-engines-key', order: 10, engineIds: ['assemblyai', 'speechmatics', 'gladia'], component: ApiKeyField });
