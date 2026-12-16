import React, { useState } from 'react';
import { Check, Crosshair, ExternalLink, Eye, EyeOff, Loader2, ShieldCheck, Zap } from 'lucide-react';
import { AIProviderId } from '../../types/ai';
import { UserSettings } from '../../storage/settings';
import { getAllAIProviders, getAIProvider } from '../../ai';

interface SettingsTabProps {
  settings: UserSettings;
  onSaveSettings: (newSettings: UserSettings) => Promise<void>;
  onPickNextButton?: () => void;
}

const KEY_HELP_LINKS: Record<AIProviderId, { label: string; url: string }> = {
  gemini: { label: 'Get free key', url: 'https://aistudio.google.com/apikey' },
  openai: { label: 'OpenAI API keys', url: 'https://platform.openai.com/api-keys' },
  anthropic: { label: 'Anthropic Console', url: 'https://console.anthropic.com/settings/keys' },
};

export const SettingsTab: React.FC<SettingsTabProps> = ({ settings, onSaveSettings, onPickNextButton }) => {
  const [localSettings, setLocalSettings] = useState<UserSettings>(settings);
  const [isCustomModel, setIsCustomModel] = useState<boolean>(() => {
    const prov = getAIProvider(settings.selectedProvider);
    const saved = settings.selectedModels[settings.selectedProvider];
    return Boolean(saved) && !prov.getAvailableModels().some((m) => m.id === saved);
  });
  const [showKey, setShowKey] = useState(false);
  const [isTesting, setIsTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ success: boolean; message: string } | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [savedSuccess, setSavedSuccess] = useState(false);

  // Sync external changes (theme toggle or Next button picked on page) without clobbering active typing
  React.useEffect(() => {
    setLocalSettings((prev) => {
      if (prev.theme === settings.theme && prev.nextButtonSelector === settings.nextButtonSelector) return prev;
      return {
        ...prev,
        theme: settings.theme,
        nextButtonSelector: settings.nextButtonSelector,
      };
    });
  }, [settings.theme, settings.nextButtonSelector]);

  const updateAndAutoSave = (updater: (prev: UserSettings) => UserSettings) => {
    setLocalSettings((prev) => {
      const updated = updater(prev);
      onSaveSettings(updated).catch(() => {});
      return updated;
    });
    setSavedSuccess(false);
  };

  const providers = getAllAIProviders();
  const currentProvider = getAIProvider(localSettings.selectedProvider);
  const availableModels = currentProvider.getAvailableModels();

  const handleProviderChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const newProviderId = e.target.value as AIProviderId;
    const providerObj = getAIProvider(newProviderId);
    const modelForProvider = localSettings.selectedModels[newProviderId] || providerObj.getDefaultModelId();
    const updated: UserSettings = {
      ...localSettings,
      selectedProvider: newProviderId,
      selectedModels: {
        ...localSettings.selectedModels,
        [newProviderId]: modelForProvider,
      },
    };
    setLocalSettings(updated);
    setIsCustomModel(!providerObj.getAvailableModels().some((m) => m.id === modelForProvider));
    onSaveSettings(updated).catch(() => {});
    setTestResult(null);
  };

  const handleApiKeyChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = e.target.value;
    setLocalSettings((prev) => {
      const updated: UserSettings = {
        ...prev,
        apiKeys: {
          ...prev.apiKeys,
          [prev.selectedProvider]: val,
        },
      };
      // Auto-save without letting the async round-trip clobber newer keystrokes
      onSaveSettings(updated).catch(() => {});
      return updated;
    });
    setTestResult(null);
    setSavedSuccess(false);
  };

  const handleModelChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const val = e.target.value;
    setIsCustomModel(false);
    setLocalSettings((prev) => {
      const updated: UserSettings = {
        ...prev,
        selectedModels: {
          ...prev.selectedModels,
          [prev.selectedProvider]: val,
        },
      };
      onSaveSettings(updated).catch(() => {});
      return updated;
    });
  };

  const handleTestConnection = async () => {
    const currentKey = localSettings.apiKeys[localSettings.selectedProvider] || '';
    const currentModel = localSettings.selectedModels[localSettings.selectedProvider] || '';

    setIsTesting(true);
    setTestResult(null);

    try {
      const res = await currentProvider.testConnection(currentKey, currentModel);
      setTestResult(res);
    } catch (err) {
      setTestResult({
        success: false,
        message: `Error testing connection: ${(err as Error).message}`,
      });
    } finally {
      setIsTesting(false);
    }
  };

  const handleSave = async () => {
    setIsSaving(true);
    try {
      await onSaveSettings(localSettings);
      setSavedSuccess(true);
      setTimeout(() => setSavedSuccess(false), 2500);
    } finally {
      setIsSaving(false);
    }
  };

  const getPlaceholder = (providerId: AIProviderId) => {
    switch (providerId) {
      case 'gemini':
        return 'AIzaSy... (Get free key from Google AI Studio)';
      case 'openai':
        return 'sk-proj-... (OpenAI platform)';
      case 'anthropic':
        return 'sk-ant-... (Anthropic Console)';
      default:
        return 'Enter API Key';
    }
  };

  const currentApiKey = localSettings.apiKeys[localSettings.selectedProvider] || '';
  const rawModelId = localSettings.selectedModels[localSettings.selectedProvider] ?? '';
  const currentModelId = isCustomModel ? rawModelId : rawModelId || currentProvider.getDefaultModelId();

  return (
    <div className="tab-content">
      {/* Provider Selector */}
      <div className="form-group">
        <label className="form-label">AI Provider</label>
        <select
          className="form-select"
          value={localSettings.selectedProvider}
          onChange={handleProviderChange}
        >
          {providers.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        <span className="form-hint">Choose your preferred AI reasoning engine.</span>
      </div>

      {/* Model Selector */}
      <div className="form-group">
        <label className="form-label">Model Selection</label>
        <select
          className="form-select"
          value={!isCustomModel && availableModels.some((m) => m.id === currentModelId) ? currentModelId : 'custom'}
          onChange={(e) => {
            if (e.target.value !== 'custom') {
              handleModelChange(e);
            } else {
              setIsCustomModel(true);
              setLocalSettings((prev) => ({
                ...prev,
                selectedModels: {
                  ...prev.selectedModels,
                  [prev.selectedProvider]: '',
                },
              }));
            }
          }}
        >
          {availableModels.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
            </option>
          ))}
          <option value="custom">Custom Model ID...</option>
        </select>
        {(isCustomModel || !availableModels.some((m) => m.id === currentModelId)) && (
          <input
            type="text"
            className="form-input"
            style={{ marginTop: '6px' }}
            value={rawModelId}
            onChange={(e) => {
              const val = e.target.value;
              updateAndAutoSave((prev) => ({
                ...prev,
                selectedModels: {
                  ...prev.selectedModels,
                  [prev.selectedProvider]: val,
                },
              }));
            }}
            placeholder="Enter custom model ID (e.g. gemini-2.5-flash-lite)"
          />
        )}
        <span className="form-hint">
          {!isCustomModel
            ? availableModels.find((m) => m.id === currentModelId)?.description || `Current model: ${currentModelId || 'None'}`
            : `Custom model: ${rawModelId || 'Enter model ID above'}`}
        </span>
      </div>

      {/* API Key */}
      <div className="form-group">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
          <label className="form-label" style={{ margin: 0 }}>
            {currentProvider.name} API Key
          </label>
          <a
            href={KEY_HELP_LINKS[localSettings.selectedProvider].url}
            target="_blank"
            rel="noopener noreferrer"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '4px',
              fontSize: '11px',
              color: 'var(--accent-primary)',
              textDecoration: 'none',
              fontWeight: 600,
            }}
          >
            {KEY_HELP_LINKS[localSettings.selectedProvider].label} <ExternalLink size={11} />
          </a>
        </div>
        <div className="input-with-button">
          <input
            type={showKey ? 'text' : 'password'}
            className="form-input"
            value={currentApiKey}
            onChange={handleApiKeyChange}
            placeholder={getPlaceholder(localSettings.selectedProvider)}
          />
          <button
            className="icon-btn"
            style={{ width: '36px', height: '36px', flexShrink: 0 }}
            onClick={() => setShowKey(!showKey)}
            title={showKey ? 'Hide key' : 'Show key'}
          >
            {showKey ? <EyeOff size={15} /> : <Eye size={15} />}
          </button>
        </div>
        <span className="form-hint">
          Changes save automatically. Shortcut: press <strong>Alt+S</strong> on any homework page to Quick Solve.
        </span>
      </div>

      {/* Connection Test */}
      <div>
        <button
          className="btn btn-secondary btn-sm"
          onClick={handleTestConnection}
          disabled={isTesting || !currentApiKey.trim()}
          style={{ width: '100%' }}
        >
          {isTesting ? (
            <>
              <Loader2 size={13} className="spin" /> Verifying Connection...
            </>
          ) : (
            <>
              <Zap size={13} /> Test API Connection
            </>
          )}
        </button>

        {testResult && (
          <div
            className={`banner banner-${testResult.success ? 'success' : 'error'}`}
            style={{ marginTop: '8px' }}
          >
            <span>{testResult.message}</span>
          </div>
        )}
      </div>

      {/* Automation Preferences */}
      <div className="security-note">
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontWeight: 600 }}>
          <Zap size={14} />
          <span>Automation & Auto-Fill</span>
        </div>
        <label className="approval-toggle" style={{ marginTop: '3px' }}>
          <input
            type="checkbox"
            checked={localSettings.autoFillOnGenerate}
            onChange={(e) => {
              const checked = e.target.checked;
              updateAndAutoSave((prev) => ({
                ...prev,
                autoFillOnGenerate: checked,
              }));
            }}
          />
          <span style={{ fontSize: '11px' }}>
            Automatically fill fields as soon as AI generates answers
          </span>
        </label>
        <label className="approval-toggle" style={{ marginTop: '2px' }}>
          <input
            type="checkbox"
            checked={localSettings.autoApproveAll}
            onChange={(e) => {
              const checked = e.target.checked;
              updateAndAutoSave((prev) => ({
                ...prev,
                autoApproveAll: checked,
              }));
            }}
          />
          <span style={{ fontSize: '11px' }}>
            Auto-approve all suggestions by default
          </span>
        </label>
      </div>

      {/* Security notice & Session storage toggle */}
      <div className="security-note">
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontWeight: 600 }}>
          <ShieldCheck size={14} />
          <span>Local-First & Client-Side Privacy</span>
        </div>
        <div>
          StudyPilot runs 100% in your browser without any middleman server. API keys communicate
          directly with {currentProvider.name}.
        </div>
        <label className="approval-toggle" style={{ marginTop: '4px' }}>
          <input
            type="checkbox"
            checked={localSettings.saveKeyToSessionOnly}
            onChange={(e) => {
              const checked = e.target.checked;
              updateAndAutoSave((prev) => ({
                ...prev,
                saveKeyToSessionOnly: checked,
              }));
            }}
          />
          <span style={{ fontSize: '11px' }}>
            {localSettings.saveKeyToSessionOnly
              ? 'Temporary mode (the key is erased when the browser session ends)'
              : 'Persistent mode: the API key survives reloads and browser restarts (recommended)'}
          </span>
        </label>
      </div>

      {/* Auto-advance (optional "solve everything" mode) */}
      <div className="form-group">
        <label className="form-label">Next button selector (optional)</label>
        <div className="input-with-button">
          <input
            type="text"
            className="form-input"
            value={localSettings.nextButtonSelector}
            onChange={(e) => {
              const val = e.target.value;
              updateAndAutoSave((prev) => ({ ...prev, nextButtonSelector: val }));
            }}
            placeholder="Leave empty to auto-detect, or click Pick"
          />
          {onPickNextButton && (
            <button
              className="btn btn-secondary btn-sm"
              style={{ flexShrink: 0, display: 'inline-flex', alignItems: 'center', gap: '4px', whiteSpace: 'nowrap' }}
              onClick={onPickNextButton}
              title="Click the Next button directly on your homework page"
            >
              <Crosshair size={13} /> Pick
            </button>
          )}
        </div>
        <span className="form-hint">
          Only used by &quot;Solve All&quot;. Leave empty to auto-detect, or press <strong>Pick</strong> and click the Next button on the page.
        </span>
      </div>

      {/* Save Button */}
      <div style={{ marginTop: 'auto', paddingTop: '10px' }}>
        <button
          className="btn btn-primary"
          style={{ width: '100%' }}
          onClick={handleSave}
          disabled={isSaving}
        >
          {isSaving ? (
            <>
              <Loader2 size={15} className="spin" /> Saving...
            </>
          ) : savedSuccess ? (
            <>
              <Check size={15} /> Settings Saved
            </>
          ) : (
            'Save Settings'
          )}
        </button>
      </div>
    </div>
  );
};
