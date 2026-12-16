import React, { useEffect, useState } from 'react';
import { Header } from './components/Header';
import { ScannerTab } from './components/ScannerTab';
import { SettingsTab } from './components/SettingsTab';
import { BannerMessage, StatusBanner } from './components/StatusBanner';
import { AnswerReviewItem } from '../types/answer';
import { Question } from '../types/question';
import { PlatformDetectionResult } from '../types/platform';
import { loadSettings, saveSettings, UserSettings, getActiveProviderConfig } from '../storage/settings';
import { loadTabHomeworkCache, saveTabHomeworkCache, clearTabHomeworkCache } from '../storage/session-cache';
import { getAIProvider } from '../ai';
import { ScanQuestionsResponse, FillApprovedAnswerResponse } from '../types/messages';

export const App: React.FC = () => {
  const isOnboarding = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('onboarding') === '1';
  const [activeTab, setActiveTab] = useState<'assistant' | 'settings'>(isOnboarding ? 'settings' : 'assistant');
  const [theme, setTheme] = useState<'dark' | 'light'>('dark');
  const [settings, setSettings] = useState<UserSettings | null>(null);
  const [platform, setPlatform] = useState<PlatformDetectionResult | null>(null);
  const [items, setItems] = useState<AnswerReviewItem[]>([]);
  const [isScanning, setIsScanning] = useState(false);
  const [isGenerating, setIsGenerating] = useState(false);
  const [isFilling, setIsFilling] = useState(false);
  const [activeFrameId, setActiveFrameId] = useState<number | undefined>(undefined);
  const [banner, setBanner] = useState<BannerMessage | null>(
    isOnboarding
      ? {
          type: 'info',
          text: 'Welcome to StudyPilot! Paste a free Gemini API key below (~30 sec), then open any homework page and press Quick Solve or Alt+S.',
        }
      : null
  );

  // Load user settings on startup and stay synced if the page updates settings (e.g. Next button picker)
  useEffect(() => {
    loadSettings().then((s) => {
      setSettings(s);
      setTheme(s.theme === 'light' ? 'light' : 'dark');
      document.documentElement.setAttribute('data-theme', s.theme === 'light' ? 'light' : 'dark');
    });

    if (typeof chrome === 'undefined' || !chrome.storage?.onChanged) return;
    const onStorageChange = (changes: Record<string, chrome.storage.StorageChange>) => {
      if (changes.studypilot_settings) {
        loadSettings().then((s) => setSettings(s));
      }
    };
    chrome.storage.onChanged.addListener(onStorageChange);
    return () => chrome.storage.onChanged.removeListener(onStorageChange);
  }, []);

  // Detect current platform and restore cached homework questions for this tab,
  // and keep Side Panel synced when the user switches tabs or navigates.
  useEffect(() => {
    const syncActiveTab = async () => {
      detectActiveTabPlatform();
      const tab = await getActiveTab();
      if (tab?.id && tab.url) {
        const cached = await loadTabHomeworkCache(tab.id, tab.url);
        if (cached && cached.items && cached.items.length > 0) {
          setItems(cached.items);
          setActiveFrameId(cached.activeFrameId);
          setBanner({
            type: 'info',
            text: `Restored ${cached.items.length} questions from current session.`,
          });
        } else {
          setItems([]);
          setActiveFrameId(undefined);
        }
      }
    };

    syncActiveTab();

    if (typeof chrome === 'undefined' || !chrome.tabs) return;
    const onActivated = () => {
      void syncActiveTab();
    };
    const onUpdated = (_tabId: number, changeInfo: chrome.tabs.TabChangeInfo, tab: chrome.tabs.Tab) => {
      if (tab.active && changeInfo.status === 'complete') {
        void syncActiveTab();
      }
    };
    chrome.tabs.onActivated?.addListener(onActivated);
    chrome.tabs.onUpdated?.addListener(onUpdated);
    return () => {
      chrome.tabs.onActivated?.removeListener(onActivated);
      chrome.tabs.onUpdated?.removeListener(onUpdated);
    };
  }, []);

  // Auto-save questions to cache whenever items change
  useEffect(() => {
    if (items.length > 0) {
      getActiveTab().then((tab) => {
        if (tab?.id && tab.url) {
          saveTabHomeworkCache(tab.id, tab.url, items, activeFrameId);
        }
      });
    }
  }, [items, activeFrameId]);

  const toggleTheme = () => {
    const nextTheme: 'dark' | 'light' = theme === 'dark' ? 'light' : 'dark';
    setTheme(nextTheme);
    document.documentElement.setAttribute('data-theme', nextTheme);
    if (settings) {
      const updated: UserSettings = { ...settings, theme: nextTheme };
      setSettings(updated);
      saveSettings(updated).catch(() => {});
    }
  };

  const getActiveTab = async (): Promise<chrome.tabs.Tab | null> => {
    if (typeof chrome === 'undefined' || !chrome.tabs) return null;
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    return tab ?? null;
  };

  const getActiveTabId = async (): Promise<number | null> => {
    const tab = await getActiveTab();
    return tab?.id ?? null;
  };

  const handleClear = async () => {
    setItems([]);
    setActiveFrameId(undefined);
    setBanner(null);
    const tabId = await getActiveTabId();
    if (tabId) {
      await clearTabHomeworkCache(tabId);
    }
  };

  const handleOpenSidePanel = async () => {
    const tab = await getActiveTab();
    if (tab?.id && typeof chrome !== 'undefined' && (chrome as any).sidePanel?.open) {
      try {
        await (chrome as any).sidePanel.open({ tabId: tab.id });
        window.close(); // Close small popup as side panel is now open
      } catch (err) {
        console.warn('Could not open sidePanel:', err);
      }
    }
  };

  const ensureContentScriptInjected = async (tabId: number): Promise<boolean> => {
    try {
      // Ping top-frame content script specifically (manifest has all_frames: true)
      await chrome.tabs.sendMessage(tabId, { action: 'PING_CONTENT_SCRIPT' }, { frameId: 0 });
      return true;
    } catch {
      // If ping failed, try programmatic injection into top frame
      try {
        await chrome.scripting.executeScript({
          target: { tabId, frameIds: [0] },
          files: ['content.js'],
        });
        return true;
      } catch (injectErr) {
        console.warn('Could not inject content script:', injectErr);
        return false;
      }
    }
  };

  const detectActiveTabPlatform = async () => {
    const tabId = await getActiveTabId();
    if (!tabId) {
      setPlatform({
        id: 'generic',
        name: 'Browser Tab (Testing Mode)',
        isPlatformPage: false,
        hasExercise: false,
        confidence: 0,
        reason: 'Running in detached or preview environment.',
      });
      return;
    }

    const ready = await ensureContentScriptInjected(tabId);
    if (!ready) {
      setPlatform({
        id: 'generic',
        name: 'Restricted Page',
        isPlatformPage: false,
        hasExercise: false,
        confidence: 0,
        reason: 'Extensions cannot run on internal browser pages (e.g. chrome://).',
      });
      return;
    }

    try {
      const response = await chrome.tabs.sendMessage(tabId, { action: 'DETECT_PLATFORM' }, { frameId: 0 });
      if (response && response.success) {
        setPlatform(response.data);
      }
    } catch (err) {
      console.warn('Platform detection error:', err);
    }
  };

  const performScan = async (): Promise<{
    questions: Question[];
    frameId?: number;
  } | null> => {
    const tabId = await getActiveTabId();
    if (!tabId) return null;

    const ready = await ensureContentScriptInjected(tabId);
    if (!ready) return null;

    let response: ScanQuestionsResponse | null = null;
    let foundFrameId: number | undefined = undefined;

    // 1. Try scanning top frame (frame 0) explicitly
    try {
      const topRes: ScanQuestionsResponse = await chrome.tabs.sendMessage(
        tabId,
        { action: 'SCAN_QUESTIONS' },
        { frameId: 0 }
      );
      if (topRes && topRes.success && topRes.questions && topRes.questions.length > 0) {
        response = topRes;
        foundFrameId = 0;
      }
    } catch (topErr) {
      console.warn('Top frame scan warning:', topErr);
    }

    // 2. If top frame had 0 questions, search all child iframes (Macmillan embeds activity in iframes)
    if (!response || !response.questions || response.questions.length === 0) {
      try {
        const frameResults = await chrome.scripting.executeScript({
          target: { tabId, allFrames: true },
          func: () => {
            const inputs = document.querySelectorAll(
              '[data-rcfinteraction], input:not([type="hidden"]), select, textarea, [contenteditable="true"], [role="textbox"], [role="radio"], [role="checkbox"], [class*="gap"], [class*="blank"], [class*="activity"]'
            );
            return {
              inputsCount: inputs.length,
              url: window.location.href,
            };
          },
        });

        for (const fr of frameResults) {
          if (fr.frameId !== 0 && (fr.result?.inputsCount || 0) > 0) {
            try {
              // Ensure content script is ready in this sub-frame
              await chrome.scripting
                .executeScript({
                  target: { tabId, frameIds: [fr.frameId] },
                  files: ['content.js'],
                })
                .catch(() => {});

              const frameRes: ScanQuestionsResponse = await chrome.tabs.sendMessage(
                tabId,
                { action: 'SCAN_QUESTIONS' },
                { frameId: fr.frameId }
              );

              if (frameRes && frameRes.success && frameRes.questions && frameRes.questions.length > 0) {
                response = frameRes;
                foundFrameId = fr.frameId;
                break;
              }
            } catch (subErr) {
              console.warn('Sub-frame scan warning:', subErr);
            }
          }
        }
      } catch (frameErr) {
        console.warn('Frame discovery error:', frameErr);
      }
    }

    if (!response || !response.questions) {
      return null;
    }

    setActiveFrameId(foundFrameId);

    if (response.platform) {
      setPlatform(response.platform);
    }

    return {
      questions: response.questions,
      frameId: foundFrameId,
    };
  };

  const handleScan = async () => {
    setIsScanning(true);
    setBanner(null);

    const tabId = await getActiveTabId();
    if (!tabId) {
      setIsScanning(false);
      setBanner({
        type: 'warning',
        text: 'No active tab found. Please open an educational exercise page.',
      });
      return;
    }

    try {
      const scanRes = await performScan();
      if (!scanRes || scanRes.questions.length === 0) {
        setItems([]);
        setBanner({
          type: 'info',
          text: `No homework questions detected. ${await describeUndetected(tabId)}`.trim(),
        });
      } else {
        const reviewItems: AnswerReviewItem[] = scanRes.questions.map((q) => ({
          question: q,
          userEditedAnswer: '',
          approved: false,
          fillStatus: 'idle',
        }));
        setItems(reviewItems);
        setBanner({
          type: 'success',
          text: `Detected ${reviewItems.length} question${reviewItems.length === 1 ? '' : 's'}${
            scanRes.frameId !== 0 && scanRes.frameId !== undefined ? ' (inside activity frame)' : ''
          }.`,
        });
      }
    } catch (err) {
      setBanner({
        type: 'error',
        text: `Scan failed: ${(err as Error).message}`,
      });
    } finally {
      setIsScanning(false);
    }
  };

  /** Sends `action` to every frame that holds Macmillan RCF widgets and returns their replies. */
  const collectFromRcfFrames = async (
    tabId: number,
    action: 'INSPECT_PAGE' | 'SNAPSHOT_PAGE'
  ): Promise<Array<Record<string, any>>> => {
    const frameResults = await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      func: () => document.querySelectorAll('[data-rcfinteraction]').length,
    });
    const frameIds = frameResults.filter((r) => (r.result as number) > 0).map((r) => r.frameId);
    if (frameIds.length === 0) frameIds.push(0);

    const replies: Array<Record<string, any>> = [];
    for (const frameId of frameIds) {
      await chrome.scripting.executeScript({ target: { tabId, frameIds: [frameId] }, files: ['content.js'] }).catch(() => {});
      const res = await chrome.tabs.sendMessage(tabId, { action }, { frameId }).catch(() => null);
      if (res?.success) replies.push({ frameId, ...res });
    }
    return replies;
  };

  /** When a scan finds nothing, say what the page does contain so the cause is visible without opening DevTools. */
  const describeUndetected = async (tabId: number): Promise<string> => {
    try {
      const reports = (await collectFromRcfFrames(tabId, 'INSPECT_PAGE')).map((r) => r.report);
      if (reports.length === 0) {
        return 'No Macmillan activity found on the page: the homework may not have fully loaded. Reload the page (F5) and try again.';
      }
      const found = reports
        .flatMap((r) => r.interactions as Array<{ type: string; status: string }>)
        .filter((i) => i.status !== 'passive')
        .map((i) => (i.status === 'UNSUPPORTED' ? `${i.type} (unsupported)` : i.type));
      return found.length
        ? `The page contains: ${found.join(', ')}. For details, copy the "Diagnostic Report" and send it.`
        : 'No answerable component was found on the page.';
    } catch {
      return '';
    }
  };

  const handleDiagnose = async () => {
    setBanner(null);
    const tabId = await getActiveTabId();
    if (!tabId || !(await ensureContentScriptInjected(tabId))) {
      setBanner({ type: 'warning', text: 'No active tab found, or the content script could not be loaded.' });
      return;
    }

    try {
      const replies = await collectFromRcfFrames(tabId, 'INSPECT_PAGE');
      const reports = replies.map((r) => ({ frameId: r.frameId, ...r.report }));
      await navigator.clipboard.writeText(JSON.stringify(reports, null, 2));
      const warnings = reports.flatMap((r) => r.warnings as string[]);
      setBanner({
        type: warnings.length ? 'warning' : 'success',
        text: warnings.length
          ? `Diagnostic report copied to the clipboard. Warning: ${warnings[0]}${warnings.length > 1 ? ` (+${warnings.length - 1})` : ''}`
          : `Diagnostic report copied to the clipboard (${reports.length} frames). No problems found.`,
      });
    } catch (err) {
      setBanner({ type: 'error', text: `Could not get the diagnostic report: ${(err as Error).message}` });
    }
  };

  const handleSnapshot = async () => {
    setBanner(null);
    const tabId = await getActiveTabId();
    if (!tabId || !(await ensureContentScriptInjected(tabId))) {
      setBanner({ type: 'warning', text: 'No active tab found, or the content script could not be loaded.' });
      return;
    }

    try {
      const replies = await collectFromRcfFrames(tabId, 'SNAPSHOT_PAGE');
      if (replies.length === 0) {
        setBanner({ type: 'warning', text: 'No activity found. Make sure the homework has fully loaded.' });
        return;
      }
      const snapshots = replies.map((r) => r.snapshot);
      await navigator.clipboard.writeText(snapshots.map((s) => `<!-- ${s.url} -->\n${s.html}`).join('\n\n'));
      const kb = Math.round(snapshots.reduce((sum, s) => sum + s.html.length, 0) / 1024);
      setBanner({
        type: 'success',
        text: `Page HTML copied to the clipboard (${kb} KB${snapshots.some((s) => s.truncated) ? ', truncated' : ''}). Answer explanations and images were removed.`,
      });
    } catch (err) {
      setBanner({ type: 'error', text: `Could not copy the HTML: ${(err as Error).message}` });
    }
  };

  const handleAutoPilot = async () => {
    if (!settings) return;
    const providerConfig = getActiveProviderConfig(settings);

    if (!providerConfig.apiKey.trim()) {
      setBanner({
        type: 'warning',
        text: `First enter your ${settings.selectedProvider} API key in the AI & Settings tab.`,
      });
      setActiveTab('settings');
      return;
    }

    setIsScanning(true);
    setBanner({
      type: 'info',
      text: '1/3 Scanning page...',
    });

    try {
      // Always scan the page that is open now. Reusing the list from the previous page would solve and fill
      // the old page's questions into the new activity.
      const scanRes = await performScan();
      if (!scanRes || scanRes.questions.length === 0) {
        setIsScanning(false);
        setItems([]);
        const scanTabId = await getActiveTabId();
        setBanner({
          type: 'warning',
          text: `No questions to solve were detected on the page. ${scanTabId ? await describeUndetected(scanTabId) : ''}`.trim(),
        });
        return;
      }
      const questionsToSolve = scanRes.questions;
      const currentReviewItems: AnswerReviewItem[] = scanRes.questions.map((q) => ({
        question: q,
        userEditedAnswer: '',
        approved: true,
        fillStatus: 'idle',
      }));
      setItems(currentReviewItems);
      setIsScanning(false);

      // 2. Generate with AI
      setIsGenerating(true);
      setBanner({
        type: 'info',
        text: `2/3 The AI is solving the questions (${questionsToSolve.length})...`,
      });

      const aiProvider = getAIProvider(providerConfig.providerId);
      const result = await aiProvider.generateAnswers(
        questionsToSolve,
        providerConfig.apiKey,
        providerConfig.modelId
      );

      const solvedItems: AnswerReviewItem[] = currentReviewItems.map((item) => {
        const suggestion = result.suggestions.find((s) => s.questionId === item.question.id);
        const suggestedAnswer = suggestion?.suggestedAnswer || '';
        return {
          ...item,
          suggestion,
          userEditedAnswer: suggestedAnswer,
          approved: Boolean(suggestedAnswer),
          fillStatus: 'idle',
        };
      });

      setItems(solvedItems);
      setIsGenerating(false);

      // 3. Auto-fill into the webpage!
      setBanner({
        type: 'info',
        text: `3/3 Solved! Filling the answers into the fields on the page...`,
      });

      await fillItemsList(solvedItems, scanRes.frameId);
    } catch (err) {
      setIsScanning(false);
      setIsGenerating(false);
      setBanner({
        type: 'error',
        text: `Auto-Pilot error: ${(err as Error).message}`,
      });
    }
  };

  const handleGenerate = async () => {
    if (!settings) return;
    const providerConfig = getActiveProviderConfig(settings);

    if (!providerConfig.apiKey.trim()) {
      setBanner({
        type: 'warning',
        text: `Please enter your ${settings.selectedProvider} API key in Settings first.`,
      });
      setActiveTab('settings');
      return;
    }

    if (items.length === 0) {
      setBanner({
        type: 'info',
        text: 'No questions to analyze. Scan a homework page first.',
      });
      return;
    }

    setIsGenerating(true);
    setBanner(null);

    try {
      const aiProvider = getAIProvider(providerConfig.providerId);
      const questionsToSolve = items.map((i) => i.question);

      const result = await aiProvider.generateAnswers(
        questionsToSolve,
        providerConfig.apiKey,
        providerConfig.modelId
      );

      // Merge suggestions into review items
      const autoApprove = settings.autoApproveAll ?? true;
      const updatedItems: AnswerReviewItem[] = items.map((item) => {
        const suggestion = result.suggestions.find((s) => s.questionId === item.question.id);
        const suggestedAnswer = suggestion?.suggestedAnswer || '';
        const meetsConfidence = (suggestion?.confidence ?? 0) >= (settings.confidenceThreshold ?? 0.7);

        return {
          ...item,
          suggestion,
          userEditedAnswer: suggestedAnswer,
          approved: autoApprove ? Boolean(suggestedAnswer) : meetsConfidence && Boolean(suggestedAnswer),
          fillStatus: 'idle',
        };
      });

      setItems(updatedItems);

      // Auto-fill answers if setting is enabled
      if (settings.autoFillOnGenerate) {
        setBanner({
          type: 'info',
          text: `Generated answers! Automatically filling fields into page...`,
        });
        setIsGenerating(false);
        await fillItemsList(updatedItems);
      } else {
        setBanner({
          type: 'success',
          text: `Generated suggestions using ${aiProvider.name} (${result.modelUsed}).`,
        });
      }
    } catch (err) {
      setBanner({
        type: 'error',
        text: `AI Generation failed: ${(err as Error).message}`,
      });
    } finally {
      setIsGenerating(false);
    }
  };

  const fillItemsList = async (itemList: AnswerReviewItem[], frameIdOverride?: number) => {
    const targetFrameId = frameIdOverride ?? activeFrameId;
    const tabId = await getActiveTabId();
    if (!tabId) return;

    const approvedIndices = itemList
      .map((item, idx) => (item.approved && item.userEditedAnswer ? idx : -1))
      .filter((idx) => idx !== -1);

    if (approvedIndices.length === 0) {
      setBanner({
        type: 'warning',
        text: 'No approved answers to fill. Please review and check "Approve to fill".',
      });
      return;
    }

    setIsFilling(true);

    let successCount = 0;
    let failCount = 0;

    for (const idx of approvedIndices) {
      const item = itemList[idx];

      // Mark filling
      setItems((prev) =>
        prev.map((it, i) => (i === idx ? { ...it, fillStatus: 'filling' } : it))
      );

      try {
        let response: FillApprovedAnswerResponse | null = null;

        // Try primary targeted frame first
        if (targetFrameId !== undefined) {
          try {
            response = (await chrome.tabs.sendMessage(
              tabId,
              {
                action: 'FILL_APPROVED_ANSWER',
                question: item.question,
                answer: item.userEditedAnswer,
              },
              { frameId: targetFrameId }
            )) as FillApprovedAnswerResponse;
          } catch {}
        }

        // If not successful and targeted frame was not 0, try top frame (frame 0) explicitly
        if ((!response || !response.success) && targetFrameId !== 0) {
          try {
            response = (await chrome.tabs.sendMessage(
              tabId,
              {
                action: 'FILL_APPROVED_ANSWER',
                question: item.question,
                answer: item.userEditedAnswer,
              },
              { frameId: 0 }
            )) as FillApprovedAnswerResponse;
          } catch {}
        }

        // Direct DOM execution fallback strictly for fill_in_the_blank text inputs (never bypass safety or touch other question types)
        if ((!response || !response.success) && item.question.type === 'fill_in_the_blank') {
          try {
            const fieldSelector = item.question.fields[0]?.selector;
            const fieldName = item.question.fields[0]?.name;
            if (fieldSelector || fieldName) {
              const execResults = await chrome.scripting.executeScript({
                target: targetFrameId !== undefined ? { tabId, frameIds: [targetFrameId] } : { tabId, allFrames: true },
                func: (selector: string | undefined, ans: string, qName: string | undefined) => {
                  const doc = document;
                  let target: Element | null = null;
                  if (selector) {
                    try {
                      target = doc.querySelector(selector);
                    } catch {}
                  }
                  if (!target && qName) {
                    target = doc.querySelector(
                      `input[name="${CSS.escape(qName)}"], textarea[name="${CSS.escape(qName)}"], #${CSS.escape(qName)}, [data-rcfid="${CSS.escape(qName)}"] input, [data-rcfid="${CSS.escape(qName)}"] textarea`
                    );
                  }
                  if (!target) return false;
                  const tag = target.tagName.toUpperCase();
                  if (tag !== 'INPUT' && tag !== 'TEXTAREA') return false;
                  if (tag === 'INPUT') {
                    const inputType = ((target as HTMLInputElement).type || 'text').toLowerCase();
                    if (!['text', 'search', 'email', 'url', 'tel', 'number', ''].includes(inputType)) return false;
                  }
                  const field = target as HTMLInputElement | HTMLTextAreaElement;
                  if (field.disabled || field.readOnly) return false;
                  field.focus();
                  field.value = ans;
                  field.setAttribute('value', ans);
                  field.dispatchEvent(new Event('input', { bubbles: true }));
                  field.dispatchEvent(new Event('change', { bubbles: true }));
                  field.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true }));
                  field.blur();
                  return field.value === ans;
                },
                args: [fieldSelector, item.userEditedAnswer, fieldName],
              });

              if (execResults.some((r) => r.result === true)) {
                response = { success: true, filled: true };
              }
            }
          } catch (execErr) {
            console.warn('Script execution fallback failed:', execErr);
          }
        }

        if (response && response.success) {
          successCount++;
          setItems((prev) =>
            prev.map((it, i) => (i === idx ? { ...it, fillStatus: 'filled' } : it))
          );
        } else {
          failCount++;
          setItems((prev) =>
            prev.map((it, i) =>
              i === idx
                ? { ...it, fillStatus: 'error', fillErrorMessage: response?.error || 'Field match failed' }
                : it
            )
          );
        }
      } catch (err) {
        failCount++;
        setItems((prev) =>
          prev.map((it, i) =>
            i === idx
              ? { ...it, fillStatus: 'error', fillErrorMessage: (err as Error).message }
              : it
          )
        );
      }

      // Small delay between fills for visual feedback
      await new Promise((r) => setTimeout(r, 120));
    }

    setIsFilling(false);

    if (failCount === 0) {
      setBanner({
        type: 'success',
        text: `Filled ${successCount} approved answer${successCount === 1 ? '' : 's'}. Review carefully before manually submitting.`,
      });
    } else {
      setBanner({
        type: 'warning',
        text: `Filled ${successCount} fields. ${failCount} fields could not be matched.`,
      });
    }
  };

  const handleFillApproved = async () => {
    await fillItemsList(items);
  };

  const handleUpdateAnswer = (index: number, newAnswer: string) => {
    setItems((prev) =>
      prev.map((it, idx) => (idx === index ? { ...it, userEditedAnswer: newAnswer } : it))
    );
  };

  const handleToggleApproval = (index: number) => {
    setItems((prev) =>
      prev.map((it, idx) => (idx === index ? { ...it, approved: !it.approved } : it))
    );
  };

  const handleToggleAllApprovals = () => {
    const fillable = items.filter((i) => Boolean(i.userEditedAnswer));
    const allApproved = fillable.length > 0 && fillable.every((i) => i.approved);
    setItems((prev) =>
      prev.map((it) => ({
        ...it,
        approved: !allApproved && Boolean(it.userEditedAnswer),
      }))
    );
  };

  const handleHighlightField = async (selector: string) => {
    const tabId = await getActiveTabId();
    if (!tabId) return;
    try {
      const sendOpts = activeFrameId !== undefined ? { frameId: activeFrameId } : {};
      await chrome.tabs.sendMessage(
        tabId,
        {
          action: 'HIGHLIGHT_FIELD',
          selector,
        },
        sendOpts
      );
    } catch (err) {
      console.warn('Could not highlight field:', err);
    }
  };

  const handleSaveSettings = async (newSettings: UserSettings) => {
    await saveSettings(newSettings);
    setSettings(newSettings);
  };

  const handlePickNextButton = async () => {
    const tabId = await getActiveTabId();
    if (!tabId || !(await ensureContentScriptInjected(tabId))) {
      setBanner({
        type: 'warning',
        text: 'Open your homework page first, then click "Pick on Page".',
      });
      return;
    }
    try {
      await chrome.tabs.sendMessage(tabId, { action: 'START_PICK_NEXT_BUTTON' }, { frameId: 0 });
      setBanner({
        type: 'info',
        text: 'Click the "Next" button on the homework page (press Esc to cancel).',
      });
      if (!isOnboarding && typeof chrome !== 'undefined' && chrome.extension?.getViews?.({ type: 'popup' })?.includes(window)) {
        window.close();
      }
    } catch {
      setBanner({
        type: 'warning',
        text: 'Could not start picker on this page. Reload the homework page (F5) and try again.',
      });
    }
  };

  if (!settings) {
    return (
      <div
        className="app-container"
        style={{ alignItems: 'center', justifyContent: 'center', color: 'var(--text-secondary)' }}
      >
        Loading StudyPilot...
      </div>
    );
  }

  const activeProvider = getAIProvider(settings.selectedProvider);
  const hasApiKey = Boolean(settings.apiKeys[settings.selectedProvider]?.trim());

  return (
    <div className="app-container">
      <Header
        activeTab={activeTab}
        setActiveTab={setActiveTab}
        platform={platform}
        theme={theme}
        toggleTheme={toggleTheme}
        onOpenSidePanel={handleOpenSidePanel}
      />

      <div style={{ padding: '8px 16px 0 16px' }}>
        <StatusBanner banner={banner} onDismiss={() => setBanner(null)} />
      </div>

      {activeTab === 'assistant' ? (
        <ScannerTab
          items={items}
          isScanning={isScanning}
          isGenerating={isGenerating}
          isFilling={isFilling}
          hasApiKey={hasApiKey}
          activeProviderName={activeProvider.name}
          onScan={handleScan}
          onGenerate={handleGenerate}
          onFillApproved={handleFillApproved}
          onUpdateAnswer={handleUpdateAnswer}
          onToggleApproval={handleToggleApproval}
          onToggleAllApprovals={handleToggleAllApprovals}
          onHighlightField={handleHighlightField}
          onOpenSettings={() => setActiveTab('settings')}
          onClear={handleClear}
          onAutoPilot={handleAutoPilot}
          onDiagnose={handleDiagnose}
          onSnapshot={handleSnapshot}
        />
      ) : (
        <SettingsTab
          settings={settings}
          onSaveSettings={handleSaveSettings}
          onPickNextButton={handlePickNextButton}
        />
      )}
    </div>
  );
};
