import { registerEngineCardExtra } from '../../ext';
import { CredentialEditor } from '../../components/engines/CredentialEditor';
import { LoopbackTest } from '../../components/engines/LoopbackTest';

// Generic engine-card tools: they render for every engine that opts in through its declaration
// (`credentialFields` → credential editor, `loopbackTest` → 5 s Test button).
registerEngineCardExtra({
  id: 'credentials',
  order: 10,
  component: CredentialEditor,
  visible: (engine, config) => (engine.credentialFields?.length ?? 0) > 0 && (engine.usesStoredKey?.(config) ?? true),
});
registerEngineCardExtra({
  id: 'loopback-test',
  order: 20,
  component: LoopbackTest,
  visible: (engine) => engine.loopbackTest === true,
});
