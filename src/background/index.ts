import { rcfSelectInMainWorld } from '../page/rcf-select';
import { chromeDeps } from './chrome-deps';
import { UiCommand, handleUiCommand } from '../core/ui-commands';
import { SeriesControl } from '../core/series';
import { loadSettings, saveSettings } from '../storage/settings';

chrome.runtime.onInstalled.addListener((details) => {
  if (details.reason === 'install') {
    console.log('[StudyPilot] Extension installed successfully.');
    // Open the quick-start settings page once on first install so new users can paste a free Gemini key right away
    chrome.tabs.create({ url: chrome.runtime.getURL('index.html?onboarding=1') }).catch(() => {});
  } else if (details.reason === 'update') {
    console.log('[StudyPilot] Extension updated to version:', chrome.runtime.getManifest().version);
  }
});

// Keyboard shortcut (Alt+S by default): trigger Quick Solve directly on the active tab
chrome.commands?.onCommand.addListener(async (command) => {
  if (command !== 'quick-solve') return;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) return;
  try {
    await chrome.tabs.sendMessage(tab.id, { action: 'TRIGGER_QUICK_SOLVE' }, { frameId: 0 });
  } catch {
    // Content script wasn't loaded yet (e.g. tab open before install): inject and retry once
    try {
      await chrome.scripting.executeScript({ target: { tabId: tab.id, frameIds: [0] }, files: ['content.js'] });
      await chrome.tabs.sendMessage(tab.id, { action: 'TRIGGER_QUICK_SOLVE' }, { frameId: 0 });
    } catch {}
  }
});

// Listener for background actions or cross-context requests
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.action === 'GET_EXTENSION_INFO') {
    sendResponse({
      version: chrome.runtime.getManifest().version,
      name: chrome.runtime.getManifest().name,
    });
    return true;
  }
  if (message.action === 'SYNC_RCF_SELECT') {
    const tabId = sender.tab?.id;
    if (tabId === undefined) {
      sendResponse({ success: false, error: 'No sender tab.' });
      if (message.action === 'SAVE_NEXT_SELECTOR') {
    loadSettings()
      .then((settings) => saveSettings({ ...settings, nextButtonSelector: String(message.selector || '') }))
      .then(() => sendResponse({ success: true }))
      .catch((err) => sendResponse({ success: false, error: String(err) }));
    return true;
  }
  return false;
    }
    chrome.scripting
      .executeScript({
        target: { tabId, frameIds: [sender.frameId ?? 0] },
        world: 'MAIN',
        args: [message.selectId, message.index ?? -1],
        func: rcfSelectInMainWorld,
      })
      .then((res) => sendResponse({ success: !!res[0]?.result?.ok, detail: res[0]?.result }))
      .catch((err) => sendResponse({ success: false, error: String(err) }));
    return true;
  }
  if (message.action === 'SAVE_NEXT_SELECTOR') {
    loadSettings()
      .then((settings) => saveSettings({ ...settings, nextButtonSelector: String(message.selector || '') }))
      .then(() => sendResponse({ success: true }))
      .catch((err) => sendResponse({ success: false, error: String(err) }));
    return true;
  }
  return false;
});

// The in-page panel talks to the worker over a port: commands in, progress updates and one result out
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'studypilot-ui') return;
  const tabId = port.sender?.tab?.id;

  // One stop flag per panel connection: the Stop button flips it, a running series checks it
  const control: SeriesControl = { stopped: false };
  port.onDisconnect.addListener(() => {
    control.stopped = true;
  });

  port.onMessage.addListener((command: UiCommand) => {
    if (tabId === undefined) return;
    if (command.cmd === 'stop') {
      control.stopped = true;
      return;
    }
    void handleUiCommand(
      chromeDeps,
      tabId,
      command,
      (message) => {
        try {
          port.postMessage(message);
        } catch {
          // the panel was closed or the page navigated away mid-run
        }
      },
      control
    );
  });
});
