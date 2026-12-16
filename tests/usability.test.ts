import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { extractQuestionsFromGenericDOM, revealTranscriptIfNeeded } from '../src/extractor/dom-scanner';
import { handleUiCommand, UiCommand, UiMessage } from '../src/core/ui-commands';
import { SeriesDeps } from '../src/core/series';
import { mountFloatingUi, PortLike } from '../src/ui/floating-ui';
import { UserSettings } from '../src/storage/settings';

if (typeof (globalThis as any).CSS === 'undefined') {
  (globalThis as any).CSS = { escape: (s: string) => s.replace(/([^\w-])/g, '\\$1') };
}

const makeSettings = (geminiKey = ''): UserSettings => ({
  selectedProvider: 'gemini',
  apiKeys: { gemini: geminiKey, openai: '', anthropic: '' },
  selectedModels: { gemini: 'gemini-2.5-flash-lite', openai: 'gpt-4o-mini', anthropic: 'claude-3-5-haiku-20241022' },
  saveKeyToSessionOnly: false,
  theme: 'dark',
  confidenceThreshold: 0.7,
  autoFillOnGenerate: true,
  autoApproveAll: true,
  nextButtonSelector: '',
});

test('revealTranscriptIfNeeded - opens captions button, captures lazy transcript, closes drawer, and passes it to scanner', async () => {
  const doc = new JSDOM(`<!doctype html><html><body>
    <div class="audioInterface">
      <audio src="track.mp3"></audio>
      <button class="audioScriptButton" type="button">Show captions</button>
      <div class="scriptScroller"></div>
    </div>
    <div class="question-card"><p>Where does Anna live? <input type="text" id="q1" /></p></div>
  </body></html>`).window.document;

  let open = false;
  const btn = doc.querySelector('.audioScriptButton') as HTMLButtonElement;
  const scroller = doc.querySelector('.scriptScroller') as HTMLElement;
  btn.addEventListener('click', () => {
    open = !open;
    scroller.innerHTML = open ? '<p>Anna: I moved to Lisbon last summer and love it here.</p>' : '';
  });

  const transcript = await revealTranscriptIfNeeded(doc, 300);
  assert.match(transcript ?? '', /moved to Lisbon last summer/);
  assert.equal(open, false, 'captions drawer should be toggled back closed after capturing');

  const qs = extractQuestionsFromGenericDOM(doc, { preloadedTranscript: transcript });
  assert.equal(qs.length, 1);
  assert.match(qs[0].contextText ?? '', /\[Audio Transcript \/ Tapescript\]:\nAnna: I moved to Lisbon/);
});

test('handleUiCommand - save_key persists the key and immediately runs autopilot', async () => {
  let saved: UserSettings = makeSettings('');
  const filled: Array<[string, string]> = [];
  const deps: SeriesDeps = {
    loadSettings: async () => saved,
    saveSettings: async (s) => {
      saved = s;
    },
    getProvider: () =>
      ({
        id: 'gemini',
        name: 'Gemini',
        getAvailableModels: () => [],
        getDefaultModelId: () => 'gemini-2.5-flash-lite',
        testConnection: async () => ({ success: true, message: 'OK' }),
        generateAnswers: async (qs) => ({
          suggestions: qs.map((q) => ({ questionId: q.id, suggestedAnswer: 'Lisbon', confidence: 0.95, explanation: 'ok' })),
          modelUsed: 'gemini-2.5-flash-lite',
          providerId: 'gemini',
        }),
      }),
    scanFrames: async () => ({
      frameId: 1,
      questions: [{ id: 'q_1', index: 1, type: 'fill_in_the_blank', promptText: 'City: [_____]', fields: [{ id: 'f1', selector: '#q1', fieldType: 'input' }] }],
    }),
    describeEmpty: async () => '',
    fill: async (_t, _f, q, ans) => {
      filled.push([q.id, ans]);
      return { success: true };
    },
    activityId: async () => null,
    clickNext: async () => ({ clicked: false }),
    wait: async () => {},
  };

  const out: UiMessage[] = [];
  await handleUiCommand(deps, 1, { cmd: 'save_key', apiKey: 'AIzaTest123', providerId: 'gemini' }, (m) => out.push(m));

  assert.equal(saved.apiKeys.gemini, 'AIzaTest123');
  assert.deepEqual(filled, [['q_1', 'Lisbon']]);
  assert.ok(out.some((m) => m.type === 'progress' && m.progress.stage === 'done'));
});

test('handleUiCommand - retry_failed only retries the failed question IDs without calling AI again', async () => {
  let aiCalls = 0;
  const fillAttempts: string[] = [];
  const deps: SeriesDeps = {
    loadSettings: async () => makeSettings('key'),
    getProvider: () => {
      aiCalls++;
      throw new Error('AI must not be called on retry_failed');
    },
    scanFrames: async () => null,
    describeEmpty: async () => '',
    fill: async (_t, _f, q) => {
      fillAttempts.push(q.id);
      return { success: true };
    },
    activityId: async () => null,
    clickNext: async () => ({ clicked: false }),
    wait: async () => {},
  };

  const session = {
    frameId: 1,
    questions: [
      { id: 'q_1', index: 1, type: 'fill_in_the_blank' as const, promptText: 'A', fields: [{ id: 'f1', selector: '#a', fieldType: 'input' as const }] },
      { id: 'q_2', index: 2, type: 'fill_in_the_blank' as const, promptText: 'B', fields: [{ id: 'f2', selector: '#b', fieldType: 'input' as const }] },
    ],
    answers: {
      q_1: { answer: 'first' },
      q_2: { answer: 'second' },
    },
  };

  const out: UiMessage[] = [];
  await handleUiCommand(deps, 1, { cmd: 'retry_failed', session, failedIds: ['q_2'] }, (m) => out.push(m));

  assert.equal(aiCalls, 0);
  assert.deepEqual(fillAttempts, ['q_2']);
  const doneMsg = out.find((m) => m.type === 'progress' && m.progress.stage === 'done');
  assert.ok(doneMsg && doneMsg.type === 'progress');
  assert.deepEqual(doneMsg.progress.summary, { total: 2, filled: 2, failed: 0 });
});

test('Floating UI - shows inline API key box when key is missing, supports Retry failed, and exposes quickSolve()', () => {
  const dom = new JSDOM('<!doctype html><html><body></body></html>');
  const sent: UiCommand[] = [];
  let onMsg: ((m: UiMessage) => void) | undefined;

  const port: PortLike = {
    postMessage: (m) => sent.push(m as UiCommand),
    onMessage: { addListener: (fn) => (onMsg = fn) },
    onDisconnect: { addListener: () => {} },
    disconnect: () => {},
  };

  const ui = mountFloatingUi({ connect: () => port, document: dom.window.document, toastMs: 50 });
  const root = ui.host.shadowRoot!;

  // 1. quickSolve() (used by Alt+S) starts autopilot
  ui.quickSolve();
  assert.deepEqual(sent[0], { cmd: 'autopilot' });

  // 2. Backend reports needsApiKey -> panel opens and shows inline key input
  onMsg!({ type: 'progress', progress: { stage: 'error', text: 'API key missing', needsApiKey: true, providerId: 'gemini' } });
  onMsg!({ type: 'result', session: null });

  const keyBox = root.querySelector('.sp-keybox') as HTMLElement;
  assert.equal(keyBox.hidden, false);
  assert.equal((root.querySelector('.sp-panel') as HTMLElement).hidden, false);

  const keyInput = root.querySelector('.sp-keybox-input') as HTMLInputElement;
  keyInput.value = 'AIzaSyInlineKey';
  (root.querySelector('.sp-keybox-save') as HTMLButtonElement).click();
  assert.deepEqual(sent[1], { cmd: 'save_key', apiKey: 'AIzaSyInlineKey', providerId: 'gemini' });

  // 3. Partial failure reveals "Retry failed (1)" button and sends retry_failed
  const fakeSession = {
    frameId: 1,
    questions: [
      { id: 'q_1', index: 1, type: 'fill_in_the_blank' as const, promptText: 'Q1', fields: [] },
      { id: 'q_2', index: 2, type: 'fill_in_the_blank' as const, promptText: 'Q2', fields: [] },
    ],
    answers: { q_1: { answer: 'a' }, q_2: { answer: 'b' } },
  };
  onMsg!({
    type: 'progress',
    progress: {
      stage: 'done',
      text: '1 filled in, 1 failed.',
      items: [
        { id: 'q_1', index: 1, type: 'fill_in_the_blank', prompt: 'Q1', answer: 'a', status: 'filled' },
        { id: 'q_2', index: 2, type: 'fill_in_the_blank', prompt: 'Q2', answer: 'b', status: 'failed', error: 'no match' },
      ],
      summary: { total: 2, filled: 1, failed: 1 },
    },
  });
  onMsg!({ type: 'result', session: fakeSession });

  const retryBtn = root.querySelector('.sp-btn-retry') as HTMLButtonElement;
  assert.equal(retryBtn.hidden, false);
  assert.equal(retryBtn.textContent, 'Retry failed (1)');
  retryBtn.click();
  assert.equal(sent[2].cmd, 'retry_failed');
  if (sent[2].cmd === 'retry_failed') {
    assert.deepEqual(sent[2].failedIds, ['q_2']);
  }

  ui.destroy();
});
