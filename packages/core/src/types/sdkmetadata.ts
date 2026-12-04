import type { SdkInfo } from './sdkinfo';

export interface SdkMetadata {
  sdk?: SdkInfo;
  /** Framework versions collected by SDKs for experimental config reporting. */
  frameworks?: Record<string, string>;
  /** Option keys explicitly supplied to the outermost init call. */
  optionsSetByUser?: string[];
  /** Names of the integrations the user added in the outermost init call. */
  integrationsSetByUser?: string[];
  /** Sorted names of the default integrations an `integrations` function dropped. */
  removedDefaultIntegrations?: string[];
}
