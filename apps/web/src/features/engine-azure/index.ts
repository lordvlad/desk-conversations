import { createAzureEngine, registerEngine, parseAzureConfig } from '@dc/engines';
import { registerEngineCardExtra } from '../../ext';
import { AzureSignIn } from './AzureSignIn';
import { AZURE_ENGINE_ID, azureTokenProvider, completeRedirectIfPending } from './msal';

// The engine itself is DOM-free; the MSAL-backed token provider (silent refresh) is injected here.
registerEngine(createAzureEngine({ tokenProvider: azureTokenProvider }));

registerEngineCardExtra({
  id: 'azure-signin',
  order: 10,
  engineIds: [AZURE_ENGINE_ID],
  component: AzureSignIn,
  visible: (_engine, config) => parseAzureConfig(config).authMode === 'entra',
});

// Back from login.microsoftonline.com: finish the authorization-code + PKCE exchange (no-op on every other page load).
void completeRedirectIfPending();
