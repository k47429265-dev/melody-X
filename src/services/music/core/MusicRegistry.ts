import type { MusicProvider } from './MusicProvider.ts';
import type { MusicProviderId, MusicProviderInfo } from './types.ts';

/**
 * Central registry managing modular music provider adapters.
 */
export class MusicRegistry {
  private readonly providers = new Map<MusicProviderId, MusicProvider>();
  private readonly disabledIds = new Set<MusicProviderId>();

  register(provider: MusicProvider, enabled = true): void {
    this.providers.set(provider.id, provider);
    if (!enabled) {
      this.disabledIds.add(provider.id);
    } else {
      this.disabledIds.delete(provider.id);
    }
  }

  unregister(providerId: MusicProviderId): boolean {
    this.disabledIds.delete(providerId);
    return this.providers.delete(providerId);
  }

  get(providerId: MusicProviderId): MusicProvider | undefined {
    return this.providers.get(providerId);
  }

  enable(providerId: MusicProviderId): void {
    this.setEnabled(providerId, true);
  }

  disable(providerId: MusicProviderId): void {
    this.setEnabled(providerId, false);
  }

  setEnabled(providerId: MusicProviderId, enabled: boolean): void {
    if (enabled) {
      this.disabledIds.delete(providerId);
    } else {
      this.disabledIds.add(providerId);
    }
  }

  isEnabled(providerId: MusicProviderId): boolean {
    const provider = this.providers.get(providerId);
    if (!provider) return false;
    return !this.disabledIds.has(providerId) && provider.getProviderInfo().enabled;
  }

  getAllProviders(): MusicProvider[] {
    return Array.from(this.providers.values());
  }

  getEnabledProviders(options?: { includeMock?: boolean }): MusicProvider[] {
    const includeMock = options?.includeMock ?? false;
    return this.getAllProviders().filter((provider) => {
      const info = provider.getProviderInfo();
      if (!includeMock && info.isMock) return false;
      return !this.disabledIds.has(provider.id) && info.enabled;
    });
  }

  getProviderInfos(): MusicProviderInfo[] {
    return this.getAllProviders().map((provider) => {
      const info = provider.getProviderInfo();
      return {
        ...info,
        enabled: !this.disabledIds.has(provider.id) && info.enabled,
      };
    });
  }
}
