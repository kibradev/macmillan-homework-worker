import { AIProviderConfig, AIProviderId } from '../types/ai';

export interface UserSettings {
  selectedProvider: AIProviderId;
  apiKeys: Record<AIProviderId, string>;
  selectedModels: Record<AIProviderId, string>;
  saveKeyToSessionOnly: boolean;
  theme: 'dark' | 'light' | 'system';
  confidenceThreshold: number;
  autoFillOnGenerate: boolean;
  autoApproveAll: boolean;
  /** CSS selector of the Next button, for "solve everything". Empty: search by label. */
  nextButtonSelector: string;
}

const DEFAULT_SETTINGS: UserSettings = {
  selectedProvider: 'gemini',
  apiKeys: {
    gemini: '',
    openai: '',
    anthropic: '',
  },
  selectedModels: {
    gemini: 'gemini-2.5-flash-lite',
    openai: 'gpt-4o-mini',
    anthropic: 'claude-3-5-haiku-20241022',
  },
  saveKeyToSessionOnly: false,
  theme: 'dark',
  confidenceThreshold: 0.7,
  autoFillOnGenerate: true,
  autoApproveAll: true,
  nextButtonSelector: '',
};

const STORAGE_KEY = 'studypilot_settings';
const SESSION_KEYS_KEY = 'studypilot_session_keys';

function hasChromeStorage(): boolean {
  return typeof chrome !== 'undefined' && !!chrome.storage;
}

function createDefaultSettings(): UserSettings {
  return {
    ...DEFAULT_SETTINGS,
    apiKeys: { ...DEFAULT_SETTINGS.apiKeys },
    selectedModels: { ...DEFAULT_SETTINGS.selectedModels },
  };
}

export async function loadSettings(): Promise<UserSettings> {
  let settings = createDefaultSettings();

  try {
    if (hasChromeStorage()) {
      // 1. Load general settings & persistent keys from chrome.storage.local
      const localResult = await chrome.storage.local.get([STORAGE_KEY, 'studypilot_persistent_keys']);
      // Never log the loaded object: it contains the API keys
      console.log('[StudyPilot Storage] Loaded settings from chrome.storage.local.');

      if (localResult[STORAGE_KEY]) {
        const stored = localResult[STORAGE_KEY];
        settings = {
          ...settings,
          ...stored,
          apiKeys: { ...settings.apiKeys, ...(stored.apiKeys || {}) },
          selectedModels: { ...settings.selectedModels, ...(stored.selectedModels || {}) },
        };
      }

      if (!settings.saveKeyToSessionOnly && localResult.studypilot_persistent_keys) {
        settings.apiKeys = {
          ...settings.apiKeys,
          ...localResult.studypilot_persistent_keys,
        };
      }

      // 2. Load session keys (used in session-only mode, or as session overrides)
      if (chrome.storage.session) {
        const sessionResult = await chrome.storage.session.get([SESSION_KEYS_KEY]);
        if (sessionResult[SESSION_KEYS_KEY]) {
          settings.apiKeys = {
            ...settings.apiKeys,
            ...sessionResult[SESSION_KEYS_KEY],
          };
        }
      }

      // Only fill in default model when empty; never overwrite a user's explicit model choice
      if (!settings.selectedModels.gemini) {
        settings.selectedModels.gemini = DEFAULT_SETTINGS.selectedModels.gemini;
      }
      if (settings.selectedModels.anthropic === 'claude-3-5-haiku-latest') {
        settings.selectedModels.anthropic = DEFAULT_SETTINGS.selectedModels.anthropic;
      }
    } else {
      // Dev mode fallback
      const local = localStorage.getItem(STORAGE_KEY);
      if (local) {
        const stored = JSON.parse(local);
        settings = {
          ...settings,
          ...stored,
          apiKeys: { ...settings.apiKeys, ...(stored.apiKeys || {}) },
          selectedModels: { ...settings.selectedModels, ...(stored.selectedModels || {}) },
        };
      }
      const session = sessionStorage.getItem(SESSION_KEYS_KEY);
      if (session) {
        settings.apiKeys = { ...settings.apiKeys, ...JSON.parse(session) };
      }
    }
  } catch (err) {
    console.warn('[StudyPilot] Failed to load settings from storage, using defaults:', err);
  }

  return settings;
}

export async function saveSettings(settings: UserSettings): Promise<void> {
  const { apiKeys, saveKeyToSessionOnly, ...restSettings } = settings;

  try {
    if (hasChromeStorage()) {
      if (saveKeyToSessionOnly) {
        // Session-only: scrub ALL persistent copies (including legacy localStorage backup), keep keys only in session
        await chrome.storage.local.set({
          [STORAGE_KEY]: { ...restSettings, saveKeyToSessionOnly: true, apiKeys: { gemini: '', openai: '', anthropic: '' } },
        });
        await chrome.storage.local.remove(['studypilot_persistent_keys']);
        try {
          localStorage.removeItem('studypilot_backup_keys');
        } catch {}
        if (chrome.storage.session) {
          await chrome.storage.session.set({
            [SESSION_KEYS_KEY]: apiKeys,
          });
        }
      } else {
        // Persistent mode: store in chrome.storage.local only (avoid leaking duplicate copies to localStorage)
        await chrome.storage.local.set({
          [STORAGE_KEY]: {
            ...settings,
            saveKeyToSessionOnly: false,
            apiKeys,
          },
          studypilot_persistent_keys: apiKeys,
        });
        try {
          localStorage.removeItem('studypilot_backup_keys');
        } catch {}
        if (chrome.storage.session) {
          await chrome.storage.session.remove([SESSION_KEYS_KEY]);
        }
      }
    } else {
      // Dev fallback
      if (saveKeyToSessionOnly) {
        localStorage.setItem(
          STORAGE_KEY,
          JSON.stringify({ ...restSettings, saveKeyToSessionOnly: true, apiKeys: { gemini: '', openai: '', anthropic: '' } })
        );
        localStorage.removeItem('studypilot_backup_keys');
        sessionStorage.setItem(SESSION_KEYS_KEY, JSON.stringify(apiKeys));
      } else {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
        localStorage.removeItem('studypilot_backup_keys');
        sessionStorage.removeItem(SESSION_KEYS_KEY);
      }
    }
  } catch (err) {
    console.error('[StudyPilot] Error saving settings:', err);
    throw err;
  }
}

export function getActiveProviderConfig(settings: UserSettings): AIProviderConfig {
  const provider = settings.selectedProvider;
  return {
    providerId: provider,
    apiKey: settings.apiKeys[provider] || '',
    modelId: settings.selectedModels[provider] || '',
    saveKeyToSessionOnly: settings.saveKeyToSessionOnly,
  };
}
