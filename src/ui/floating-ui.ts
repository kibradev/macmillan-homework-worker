import { ItemView, Progress, Session } from '../core/autopilot';
import { UiCommand, UiMessage } from '../core/ui-commands';
import { MACMILLAN_THEME_CSS } from './macmillan-theme';

/** The slice of chrome.runtime.Port the panel needs (so tests can drive it without a browser). */
export interface PortLike {
  postMessage(message: unknown): void;
  onMessage: { addListener(listener: (message: any) => void): void };
  onDisconnect: { addListener(listener: () => void): void };
  disconnect(): void;
}

export interface FloatingUiOptions {
  connect: () => PortLike;
  document?: Document;
  /** How long a success message stays visible (ms). Errors stay until dismissed or replaced. */
  toastMs?: number;
}

export interface FloatingUi {
  host: HTMLElement;
  quickSolve(): void;
  destroy(): void;
}

type Tone = 'idle' | 'busy' | 'success' | 'warning' | 'error';

const SVG_NS = 'http://www.w3.org/2000/svg';

function icon(doc: Document, path: string, filled: boolean): SVGElement {
  const svg = doc.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'sp-icon');
  svg.setAttribute('aria-hidden', 'true');
  const p = doc.createElementNS(SVG_NS, 'path');
  p.setAttribute('d', path);
  if (filled) {
    p.setAttribute('fill', 'currentColor');
  } else {
    p.setAttribute('fill', 'none');
    p.setAttribute('stroke', 'currentColor');
    p.setAttribute('stroke-width', '2.5');
    p.setAttribute('stroke-linecap', 'round');
    p.setAttribute('stroke-linejoin', 'round');
  }
  svg.appendChild(p);
  return svg;
}

const BOLT = 'M13 2 3 14h7l-1 8 10-12h-7l1-8z';
const CHEVRON = 'm6 15 6-6 6 6';

const STAGE_LABEL: Record<string, string> = {
  scan: 'Scanning…',
  solve: 'Solving…',
  fill: 'Filling…',
};

export function mountFloatingUi(options: FloatingUiOptions): FloatingUi {
  const doc = options.document ?? document;
  const toastMs = options.toastMs ?? 6000;

  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] => {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };

  // ---- state ----
  let session: Session | null = null;
  let items: ItemView[] = [];
  let busy = false;
  let currentPort: PortLike | null = null;
  let seriesRunning = false;
  let stopping = false;
  let open = false;
  let needsApiKey = false;
  let keyProvider: 'gemini' | 'openai' | 'anthropic' = 'gemini';
  let status: { text: string; tone: Tone } = { text: 'Ready. "Quick Solve" (Alt+S) scans the page, solves it and fills in the answers.', tone: 'idle' };
  let fastLabel: string | null = null;
  let labelTimer: ReturnType<typeof setTimeout> | undefined;
  let toastTimer: ReturnType<typeof setTimeout> | undefined;
  let toastVisible = false;

  // ---- DOM ----
  const host = doc.createElement('div');
  host.id = 'studypilot-root';
  const shadow = host.attachShadow({ mode: 'open' });
  const style = el('style');
  style.textContent = MACMILLAN_THEME_CSS;

  const root = el('div', 'sp');
  const toast = el('div', 'sp-toast');
  toast.hidden = true;
  toast.setAttribute('role', 'status');
  toast.title = 'Click to dismiss';

  const panel = el('section', 'sp-panel');
  panel.hidden = true;
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-label', 'StudyPilot');

  const head = el('header', 'sp-head');
  head.appendChild(el('span', undefined, 'StudyPilot'));
  const closeBtn = el('button', 'sp-close', '×');
  closeBtn.type = 'button';
  closeBtn.setAttribute('aria-label', 'Close panel');
  head.appendChild(closeBtn);

  const statusBar = el('div', 'sp-status');
  statusBar.setAttribute('role', 'status');
  statusBar.setAttribute('aria-live', 'polite');
  const spinner = el('span', 'sp-spinner');
  spinner.hidden = true;
  const statusText = el('span');
  statusBar.append(spinner, statusText);

  // One-step inline API key setup shown only when the user clicks Solve without a key configured
  const keyBox = el('div', 'sp-keybox');
  keyBox.hidden = true;
  const keyHead = el('div', 'sp-keybox-head');
  const keyTitle = el('span', undefined, 'Quick setup: paste your API key');
  const keyLink = el('a', 'sp-keybox-link', 'Get free Gemini key ↗');
  keyLink.href = 'https://aistudio.google.com/apikey';
  keyLink.target = '_blank';
  keyLink.rel = 'noopener noreferrer';
  keyHead.append(keyTitle, keyLink);
  const keyRow = el('div', 'sp-keybox-row');
  const keyInput = el('input', 'sp-keybox-input');
  keyInput.type = 'password';
  keyInput.placeholder = 'AIzaSy...';
  keyInput.setAttribute('aria-label', 'API key');
  const keySaveBtn = el('button', 'sp-btn sp-keybox-save', 'Save & Solve');
  keySaveBtn.type = 'button';
  keyRow.append(keyInput, keySaveBtn);
  keyBox.append(keyHead, keyRow);

  const list = el('ol', 'sp-list');

  const actions = el('div', 'sp-actions');
  const actionButtons: Record<string, HTMLButtonElement> = {};
  for (const [act, label] of [['scan', 'Scan'], ['solve', 'Solve'], ['fill', 'Fill']] as const) {
    const b = el('button', 'sp-btn', label);
    b.type = 'button';
    b.dataset.act = act;
    actionButtons[act] = b;
    actions.appendChild(b);
  }
  const retryFailedBtn = el('button', 'sp-btn sp-btn-retry', 'Retry failed');
  retryFailedBtn.type = 'button';
  retryFailedBtn.hidden = true;
  actions.appendChild(retryFailedBtn);
  // Optional mode, kept apart from the one-click solve: solve, press Next, continue
  const seriesBox = el('div', 'sp-series');
  seriesBox.appendChild(el('div', 'sp-series-title', 'Auto-advance'));
  seriesBox.appendChild(
    el('p', 'sp-series-hint', 'A separate option: solves each activity, presses Next and moves on to the following one. It never presses Check/Submit and stops if anything goes wrong.')
  );
  const seriesRow = el('div', 'sp-series-row');
  const numberField = (labelText: string, value: number, min: number, max: number) => {
    const wrap = el('label', 'sp-field');
    wrap.appendChild(el('span', undefined, labelText));
    const input = el('input', 'sp-number');
    input.type = 'number';
    input.min = String(min);
    input.max = String(max);
    input.value = String(value);
    input.setAttribute('aria-label', labelText);
    wrap.appendChild(input);
    seriesRow.appendChild(wrap);
    return input;
  };
  const maxInput = numberField('Max activities', 10, 1, 100);
  const delayInput = numberField('Delay (sec)', 5, 1, 60);
  const seriesStart = el('button', 'sp-btn sp-series-start', 'Solve All');
  seriesStart.type = 'button';
  seriesRow.appendChild(seriesStart);
  const confirmBox = el('div', 'sp-confirm');
  confirmBox.hidden = true;
  const confirmText = el('p', 'sp-confirm-text');
  const confirmRow = el('div', 'sp-series-row');
  const confirmYes = el('button', 'sp-btn', 'Start');
  confirmYes.type = 'button';
  const confirmNo = el('button', 'sp-btn', 'Cancel');
  confirmNo.type = 'button';
  confirmRow.append(confirmYes, confirmNo);
  confirmBox.append(confirmText, confirmRow);
  const stopBtn = el('button', 'sp-btn sp-stop', 'Stop');
  stopBtn.type = 'button';
  stopBtn.hidden = true;
  seriesBox.append(seriesRow, confirmBox, stopBtn);

  panel.append(head, statusBar, keyBox, list, actions, seriesBox);

  const dock = el('div', 'sp-dock');
  const fast = el('button', 'sp-fast');
  fast.type = 'button';
  fast.setAttribute('aria-label', 'Scan, solve and fill in this page');
  const fastText = el('span');
  fast.append(icon(doc, BOLT, true), fastText);
  const toggle = el('button', 'sp-toggle');
  toggle.type = 'button';
  toggle.setAttribute('aria-label', 'Open or close panel');
  toggle.appendChild(icon(doc, CHEVRON, false));
  dock.append(fast, toggle);

  root.append(toast, panel, dock);
  shadow.append(style, root);

  // ---- rendering ----
  function renderList() {
    list.textContent = '';
    if (items.length === 0) {
      list.appendChild(el('li', 'sp-empty', 'No questions yet. Use "Scan" to find the questions on the page.'));
      return;
    }
    for (const item of items) {
      const li = el('li', 'sp-item');
      li.dataset.status = item.status;
      li.dataset.id = item.id;
      li.appendChild(el('span', 'sp-num', String(item.index)));

      const body = el('div');
      body.appendChild(el('p', 'sp-prompt', item.prompt));
      const input = el('input', 'sp-answer');
      input.type = 'text';
      input.value = item.answer;
      input.placeholder = 'No answer';
      input.disabled = busy;
      input.setAttribute('aria-label', `Answer to question ${item.index}`);
      input.addEventListener('input', () => {
        item.answer = input.value;
        if (session) session.answers[item.id] = { ...session.answers[item.id], answer: input.value };
      });
      body.appendChild(input);
      if (item.explanation && item.status !== 'failed') body.appendChild(el('p', 'sp-why', item.explanation));
      if (item.status === 'failed') body.appendChild(el('p', 'sp-error', item.error || 'Could not match the field.'));
      li.appendChild(body);

      const mark = el('span', 'sp-mark', item.status === 'filled' ? '✓' : item.status === 'failed' ? '✗' : '');
      li.appendChild(mark);
      list.appendChild(li);
    }
  }

  function renderChrome() {
    root.dataset.open = String(open);
    root.dataset.busy = String(busy);
    panel.hidden = !open;
    toast.hidden = open || !toastVisible;
    toast.dataset.tone = status.tone;
    toast.textContent = status.text;

    statusBar.dataset.tone = status.tone === 'busy' ? 'idle' : status.tone;
    statusText.textContent = status.text;
    spinner.hidden = !busy;

    fast.disabled = busy;
    fastText.textContent = fastLabel ?? 'Quick Solve';
    for (const b of Object.values(actionButtons)) b.disabled = busy;
    const failedCount = items.filter((i) => i.status === 'failed').length;
    retryFailedBtn.hidden = failedCount === 0 || !session;
    retryFailedBtn.disabled = busy;
    retryFailedBtn.textContent = `Retry failed (${failedCount})`;
    keyBox.hidden = !needsApiKey;
    keyInput.disabled = busy;
    keySaveBtn.disabled = busy;
    if (keyProvider === 'openai') {
      keyLink.textContent = 'Get OpenAI key ↗';
      keyLink.href = 'https://platform.openai.com/api-keys';
      keyInput.placeholder = 'sk-proj-...';
    } else if (keyProvider === 'anthropic') {
      keyLink.textContent = 'Get Anthropic key ↗';
      keyLink.href = 'https://console.anthropic.com/settings/keys';
      keyInput.placeholder = 'sk-ant-...';
    } else {
      keyLink.textContent = 'Get free Gemini key ↗';
      keyLink.href = 'https://aistudio.google.com/apikey';
      keyInput.placeholder = 'AIzaSy...';
    }
    seriesStart.disabled = busy;
    maxInput.disabled = busy;
    delayInput.disabled = busy;
    stopBtn.hidden = !seriesRunning;
    stopBtn.disabled = stopping;
    stopBtn.textContent = stopping ? 'Stopping…' : 'Stop';
  }

  function setStatus(text: string, tone: Tone, showToast = true) {
    status = { text, tone };
    toastVisible = showToast && tone !== 'idle';
    clearTimeout(toastTimer);
    if (toastVisible && (tone === 'success' || tone === 'busy')) {
      toastTimer = setTimeout(() => {
        toastVisible = false;
        renderChrome();
      }, tone === 'success' ? toastMs : toastMs * 4);
    }
    renderChrome();
  }

  function setFastLabel(label: string | null, resetAfterMs?: number) {
    clearTimeout(labelTimer);
    fastLabel = label;
    if (label && resetAfterMs) {
      labelTimer = setTimeout(() => {
        fastLabel = null;
        renderChrome();
      }, resetAfterMs);
    }
    renderChrome();
  }

  function applyProgress(progress: Progress) {
    if (progress.items) items = progress.items;
    if (progress.needsApiKey) {
      needsApiKey = true;
      keyProvider = progress.providerId ?? 'gemini';
      open = true;
    } else if (progress.stage === 'solve' || progress.stage === 'fill' || progress.stage === 'done') {
      needsApiKey = false;
    }

    if (progress.series?.finished) {
      const ok = progress.stage === 'done';
      setStatus(progress.text, ok ? 'success' : 'error');
      setFastLabel(ok ? `✓ ${progress.series.completed ?? 0} activities` : 'Stopped', toastMs);
    } else if (progress.series) {
      setStatus(progress.text, 'busy', true);
      setFastLabel(`Activity ${progress.series.current}/${progress.series.max}`);
    } else if (progress.stage === 'error') {
      setStatus(progress.text, 'error');
      setFastLabel('Error', toastMs);
    } else if (progress.stage === 'done') {
      const failed = progress.summary?.failed ?? 0;
      setStatus(progress.text, failed > 0 ? 'warning' : 'success');
      setFastLabel(failed > 0 ? `${progress.summary!.filled}/${progress.summary!.total} filled` : '✓ Filled', toastMs);
    } else {
      setStatus(progress.text, 'busy', true);
      setFastLabel(STAGE_LABEL[progress.stage] ?? null);
    }
    renderList();
  }

  // ---- talking to the background ----
  function run(command: UiCommand) {
    if (busy) return;

    let port: PortLike;
    try {
      port = options.connect();
    } catch {
      setStatus('The extension was updated. Reload the page (F5) and try again.', 'error');
      return;
    }

    busy = true;
    currentPort = port;
    seriesRunning = command.cmd === 'series';
    stopping = false;
    let finished = false;
    setFastLabel('Starting…');
    renderList();

    port.onMessage.addListener((message: UiMessage) => {
      if (message.type === 'progress') {
        applyProgress(message.progress);
        return;
      }
      finished = true;
      busy = false;
      currentPort = null;
      seriesRunning = false;
      stopping = false;
      if (message.session) {
        session = message.session;
      } else if (command.cmd === 'scan' || command.cmd === 'autopilot') {
        session = null;
        items = [];
      }
      // A stage label ("Solving…") must not outlive the run that set it
      if (fastLabel === 'Starting…' || Object.values(STAGE_LABEL).includes(fastLabel ?? '')) fastLabel = null;
      renderChrome();
      renderList();
      try {
        port.disconnect();
      } catch {
        /* already closed */
      }
    });

    port.onDisconnect.addListener(() => {
      if (finished) return;
      busy = false;
      currentPort = null;
      seriesRunning = false;
      stopping = false;
      setStatus('Connection lost. Reload the page (F5) and try again.', 'error');
      setFastLabel('Error', toastMs);
      renderList();
    });

    port.postMessage(command);
  }

  function needSession(): Session | null {
    if (session && session.questions.length > 0) return session;
    open = true;
    setStatus('Scan for questions first.', 'warning', false);
    return null;
  }

  const triggerQuickSolve = () => {
    open = false;
    toastVisible = false;
    run({ cmd: 'autopilot' });
  };

  // ---- events ----
  fast.addEventListener('click', triggerQuickSolve);
  keySaveBtn.addEventListener('click', () => {
    const val = keyInput.value.trim();
    if (!val || busy) return;
    needsApiKey = false;
    keyInput.value = '';
    run({ cmd: 'save_key', apiKey: val, providerId: keyProvider });
  });
  keyInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      keySaveBtn.click();
    }
  });
  retryFailedBtn.addEventListener('click', () => {
    const s = needSession();
    const failedIds = items.filter((i) => i.status === 'failed').map((i) => i.id);
    if (s && failedIds.length > 0) run({ cmd: 'retry_failed', session: s, failedIds });
  });
  toggle.addEventListener('click', () => {
    open = !open;
    if (open) toastVisible = false;
    renderChrome();
  });
  closeBtn.addEventListener('click', () => {
    open = false;
    renderChrome();
  });
  toast.addEventListener('click', () => {
    toastVisible = false;
    renderChrome();
  });
  actionButtons.scan.addEventListener('click', () => run({ cmd: 'scan' }));
  actionButtons.solve.addEventListener('click', () => {
    const s = needSession();
    if (s) run({ cmd: 'solve', session: s });
  });
  actionButtons.fill.addEventListener('click', () => {
    const s = needSession();
    if (s) run({ cmd: 'fill', session: s });
  });

  const seriesOptions = () => ({
    max: Math.min(100, Math.max(1, Math.floor(Number(maxInput.value) || 10))),
    delaySeconds: Math.min(60, Math.max(1, Number(delayInput.value) || 5)),
  });
  seriesStart.addEventListener('click', () => {
    if (busy) return;
    const { max, delaySeconds } = seriesOptions();
    confirmText.textContent = `Will solve up to ${max} activities, pressing Next after each one and waiting ${delaySeconds} s in between. It never presses Check/Submit. Start?`;
    confirmBox.hidden = false;
  });
  confirmNo.addEventListener('click', () => {
    confirmBox.hidden = true;
  });
  confirmYes.addEventListener('click', () => {
    confirmBox.hidden = true;
    open = true;
    run({ cmd: 'series', ...seriesOptions() });
  });
  stopBtn.addEventListener('click', () => {
    if (!currentPort || stopping) return;
    stopping = true;
    try {
      currentPort.postMessage({ cmd: 'stop' } satisfies UiCommand);
    } catch {
      /* the connection is already gone */
    }
    renderChrome();
  });

  // Typing in the panel must not trigger the site's own keyboard shortcuts
  for (const type of ['keydown', 'keyup', 'keypress'] as const) {
    root.addEventListener(type, (event) => event.stopPropagation());
  }

  renderList();
  renderChrome();
  doc.documentElement.appendChild(host);

  return {
    host,
    quickSolve: triggerQuickSolve,
    destroy() {
      clearTimeout(labelTimer);
      clearTimeout(toastTimer);
      host.remove();
    },
  };
}
