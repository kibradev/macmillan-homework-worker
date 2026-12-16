import { ExtensionRequestMessage } from '../types/messages';
import { detectCurrentPlatform, getPlatformAdapter } from '../platform/registry';
import { findDeepElement, flashHighlight } from '../filler/form-filler';
import { inspectRcfPage, snapshotRcfActivity } from '../extractor/rcf-inspector';
import { FloatingUi, mountFloatingUi } from '../ui/floating-ui';
import { findNextButton } from '../extractor/next-button';
import { getUniqueCssSelector } from '../extractor/dom-scanner';
import { validateNavigationSafety } from '../filler/safety-validator';

// Signal script presence
console.log('[StudyPilot] Content script initialized on:', window.location.href);

const w = window as unknown as { __studypilotLoaded?: boolean };
if (!w.__studypilotLoaded) {
w.__studypilotLoaded = true;
let floatingUi: FloatingUi | null = null;
const ensureFloatingUi = (): FloatingUi => {
  if (!floatingUi) {
    floatingUi = mountFloatingUi({ connect: () => chrome.runtime.connect({ name: 'studypilot-ui' }) });
  }
  return floatingUi;
};

function startNextButtonPicker(): void {
  const existing = document.getElementById('studypilot-picker-banner');
  if (existing) existing.remove();

  const banner = document.createElement('div');
  banner.id = 'studypilot-picker-banner';
  banner.textContent = 'StudyPilot: Click the "Next" button on the page (press Esc to cancel)';
  Object.assign(banner.style, {
    position: 'fixed',
    top: '16px',
    left: '50%',
    transform: 'translateX(-50%)',
    zIndex: '2147483647',
    background: '#171717',
    color: '#fff',
    padding: '10px 18px',
    borderRadius: '8px',
    fontFamily: "'Open Sans', Arial, sans-serif",
    fontSize: '13px',
    fontWeight: '600',
    boxShadow: '0 4px 16px rgba(0,0,0,0.35)',
    pointerEvents: 'none',
  });
  document.documentElement.appendChild(banner);

  let hovered: HTMLElement | null = null;
  let prevOutline = '';

  const clearHover = () => {
    if (hovered) {
      hovered.style.outline = prevOutline;
      hovered = null;
    }
  };

  const cleanup = () => {
    clearHover();
    document.removeEventListener('mouseover', onOver, true);
    document.removeEventListener('click', onClick, true);
    document.removeEventListener('keydown', onKey, true);
    banner.remove();
  };

  const showNotice = (msg: string, isError = false) => {
    const toast = document.createElement('div');
    toast.textContent = msg;
    Object.assign(toast.style, {
      position: 'fixed',
      top: '16px',
      left: '50%',
      transform: 'translateX(-50%)',
      zIndex: '2147483647',
      background: isError ? '#DC2636' : '#0D842F',
      color: '#fff',
      padding: '10px 18px',
      borderRadius: '8px',
      fontFamily: "'Open Sans', Arial, sans-serif",
      fontSize: '13px',
      fontWeight: '600',
      boxShadow: '0 4px 16px rgba(0,0,0,0.35)',
    });
    document.documentElement.appendChild(toast);
    setTimeout(() => toast.remove(), 3500);
  };

  const onOver = (e: MouseEvent) => {
    const raw = e.target as HTMLElement | null;
    if (!raw || raw.closest('#studypilot-root')) return;
    const target = (raw.closest('button, a, [role="button"], [role="link"]') as HTMLElement | null) || raw;
    if (target === hovered) return;
    clearHover();
    hovered = target;
    prevOutline = target.style.outline;
    target.style.outline = '3px solid #3C6ED2';
  };

  const onClick = (e: MouseEvent) => {
    const raw = e.target as HTMLElement | null;
    if (!raw || raw.closest('#studypilot-root')) return;
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();

    const target = (raw.closest('button, a, [role="button"], [role="link"]') as HTMLElement | null) || raw;
    const safety = validateNavigationSafety(target);
    cleanup();

    if (!safety.isSafe) {
      showNotice(`StudyPilot: Blocked — ${safety.reason}`, true);
      return;
    }

    const selector = getUniqueCssSelector(target);
    chrome.runtime
      .sendMessage({ action: 'SAVE_NEXT_SELECTOR', selector })
      .then(() => showNotice(`StudyPilot: Saved Next button (${selector})`))
      .catch(() => showNotice('StudyPilot: Could not save selector.', true));
  };

  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      cleanup();
    }
  };

  document.addEventListener('mouseover', onOver, true);
  document.addEventListener('click', onClick, true);
  document.addEventListener('keydown', onKey, true);
}
chrome.runtime.onMessage.addListener((message: ExtensionRequestMessage, _sender, sendResponse) => {
  const handleMessage = async () => {
    switch (message.action) {
      case 'PING_CONTENT_SCRIPT': {
        return { success: true, url: window.location.href };
      }

      case 'DETECT_PLATFORM': {
        const platform = detectCurrentPlatform(window.location.href, document);
        return { success: true, data: platform };
      }

      case 'SCAN_QUESTIONS': {
        const platform = detectCurrentPlatform(window.location.href, document);
        const adapter = getPlatformAdapter(window.location.href, document);
        const questions = await adapter.extractQuestions(document);
        return {
          success: true,
          questions,
          platform,
        };
      }

      case 'FILL_APPROVED_ANSWER': {
        const adapter = getPlatformAdapter(window.location.href, document);
        const result = await adapter.fillAnswer(document, message.question, message.answer);
        return {
          success: result.success,
          filled: result.success,
          error: result.error,
        };
      }

      case 'GET_ACTIVITY_ID': {
        const activity = document.querySelector('.dev-rcf-content, [data-rcfxmlid]');
        return { success: true, id: activity?.getAttribute('data-rcfxmlid') || activity?.id || null };
      }

      case 'CLICK_NEXT': {
        const found = findNextButton(document, message.selector);
        if (!found.element) return { success: true, clicked: false, reason: found.reason };
        found.element.click(); // one click, nothing else
        return { success: true, clicked: true };
      }

      case 'SNAPSHOT_PAGE': {
        return { success: true, snapshot: snapshotRcfActivity(document) };
      }

      case 'INSPECT_PAGE': {
        return { success: true, report: inspectRcfPage(document) };
      }

      case 'HIGHLIGHT_FIELD': {
        const el = findDeepElement(document, message.selector);
        if (el) {
          flashHighlight(el);
          el.scrollIntoView({ behavior: 'smooth', block: 'center' });
          return { success: true };
        }
        return { success: false, error: 'Element not found.' };
      }

      case 'TRIGGER_QUICK_SOLVE': {
        if (window.top === window) {
          ensureFloatingUi().quickSolve();
        }
        return { success: true };
      }

      case 'START_PICK_NEXT_BUTTON': {
        if (window.top === window) {
          startNextButtonPicker();
        }
        return { success: true };
      }

      default:
        return { success: false, error: 'Unknown action.' };
    }
  };

  handleMessage()
    .then((res) => sendResponse(res))
    .catch((err) => sendResponse({ success: false, error: (err as Error).message }));

  return true; // Keep message channel open for async response
});

// The in-page button and panel: only in the top page of a Macmillan site (the activity itself is an iframe)
if (window.top === window && detectCurrentPlatform(window.location.href, document).id === 'macmillan') {
  ensureFloatingUi();
}
}
