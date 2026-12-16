import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { loadFixture } from './fixture-loader';
import { extractQuestionsFromGenericDOM } from '../src/extractor/dom-scanner';
import { inspectRcfPage } from '../src/extractor/rcf-inspector';
import { classifyQuestionType } from '../src/extractor/question-classifier';
import { fillFormField } from '../src/filler/form-filler';
import { validateElementSafety, validateNavigationSafety } from '../src/filler/safety-validator';
import { findNextButton } from '../src/extractor/next-button';
import { AI_SYSTEM_PROMPT, parseAndValidateAIResponse } from '../src/ai/base';
import { GeminiProvider } from '../src/ai/gemini';
import { loadSettings, saveSettings } from '../src/storage/settings';
import { loadTabHomeworkCache, normalizeCacheUrl, saveTabHomeworkCache } from '../src/storage/session-cache';
import { runSeries, SeriesControl, SeriesDeps } from '../src/core/series';
import { MacmillanPlatformAdapter } from '../src/platform/macmillan';

const dom = (html: string) => new JSDOM(`<!doctype html><html><body>${html}</body></html>`).window.document;

// -------------------------------------------------------------------------------------------------
// 1. Fill-in-the-blank: mock/homework-mock.html (mixed form with radio + inputs + select)

test('mock/homework-mock.html - all 5 questions (including fill-in-the-blank and radios) are extracted and filled', async () => {
  const doc = loadFixture('mock/homework-mock.html');
  const qs = extractQuestionsFromGenericDOM(doc);

  assert.equal(qs.length, 5, `expected 5 questions, got ${qs.length}: ${JSON.stringify(qs.map((q) => [q.type, q.promptText]))}`);
  assert.deepEqual(
    qs.map((q) => q.type),
    ['multiple_choice', 'fill_in_the_blank', 'dropdown', 'true_false', 'fill_in_the_blank']
  );

  // Fill-in-the-blank prompts keep the [_____] marker and the verb hint (catch)
  assert.match(qs[1].promptText, /she \[_____\] \(catch\) the express train/);
  assert.match(qs[4].promptText, /Actions speak louder than/);

  // Every radio option has a unique selector (not all sharing input[name="q1_conditional"])
  for (const opt of qs[0].options ?? []) {
    assert.equal(doc.querySelectorAll(opt.elementSelector!).length, 1, `non-unique radio selector: ${opt.elementSelector}`);
  }

  // Dropdown options exclude the "-- Select preposition --" placeholder
  assert.deepEqual(qs[2].options?.map((o) => o.label), ['in', 'at', 'for', 'with']);

  // Fill all 5 answers, picking the 2nd radio option (proves unique radio selector works)
  assert.equal((await fillFormField(doc, qs[0], 'If I had studied harder, I would have passed the exam.')).success, true);
  assert.equal((await fillFormField(doc, qs[1], 'caught')).success, true);
  assert.equal((await fillFormField(doc, qs[2], 'in')).success, true);
  assert.equal((await fillFormField(doc, qs[3], 'False')).success, true);
  assert.equal((await fillFormField(doc, qs[4], 'words')).success, true);

  const radios = Array.from(doc.querySelectorAll('input[name="q1_conditional"]')) as HTMLInputElement[];
  assert.equal(radios[1].checked, true, '2nd radio option must be checked');
  assert.equal(radios[0].checked, false, '1st radio option must remain unchecked');
  assert.equal((doc.getElementById('q2_input') as HTMLInputElement).value, 'caught');
  assert.equal((doc.getElementById('q3_select') as HTMLSelectElement).value, 'in');
  assert.equal((doc.querySelector('input[name="q4_tf"][value="False"]') as HTMLInputElement).checked, true);
  assert.equal((doc.getElementById('q5_input') as HTMLInputElement).value, 'words');
});

// -------------------------------------------------------------------------------------------------
// 2. Macmillan standard typein, typeinGroup, prefix/suffix, example exclusion & word box

test('Macmillan typein & typeinGroup - extracts multi-gap passage, preserves prefix/suffix, ignores examples, passes word bank', async () => {
  const doc = dom(`
    <div class="dev-rcf-content activity">
      <div class="rubric"><p>Complete the text with the correct form of the words in the box.</p></div>
      <div class="wordBox"><ul><li class="dragItem">a</li><li class="dragItem">I</li><li class="dragItem">catch</li><li class="dragItem">upgrade</li></ul></div>
      <div class="mm_interactive">
        <div class="mm_blockText">
          <p class="example">Example: She <span data-rcfid="typein_ex" data-rcfinteraction="typein" class="typein example"><input type="text" value="went" readonly></span> home.</p>
          <p>Yesterday <span data-rcfid="typein_1" data-rcfinteraction="typein" class="typein"><span class="prefix">c</span><input type="text" class="text"><span class="suffix"></span></span> the bus and then <span data-rcfid="typein_2" data-rcfinteraction="typeinGroup" class="typeinGroup"><span class="typein"><input type="text" class="text"></span></span> my phone.</p>
          <p>Finally, <span data-rcfid="typein_3" data-rcfinteraction="markedTextInput" class="typein"><span class="prefix"></span><input type="text" class="text"><span class="suffix">ed</span></span> early.</p>
        </div>
      </div>
    </div>
  `);

  const qs = extractQuestionsFromGenericDOM(doc);
  assert.equal(qs.length, 3, `expected 3 gaps (example excluded), got ${qs.length}`);
  assert.ok(qs.every((q) => q.type === 'fill_in_the_blank'));

  // Prefix "c" and suffix "ed" are preserved and explicitly explained to the AI
  assert.match(qs[0].promptText, /c\[BLANK 1\]/);
  assert.match(qs[0].promptText, /Given prefix "c"/);
  assert.match(qs[0].promptText, /Answer ONLY for \[BLANK 1\]/);
  assert.match(qs[2].promptText, /\[BLANK 3\]ed/);
  assert.match(qs[2].promptText, /Given suffix "ed"/);

  // Full passage and word bank (including 1-char words "a" and "I") reach the AI as context
  assert.match(qs[0].contextText ?? '', /\[Full text\]:/);
  assert.match(qs[0].contextText ?? '', /\[Word bank\]: a \/ I \/ catch \/ upgrade/);

  // RCF inspector matches gap count cleanly with zero warnings
  const report = inspectRcfPage(doc);
  assert.equal(report.gapsOnPage, 3);
  assert.equal(report.questionsDetected, 3);
  assert.deepEqual(report.warnings, []);

  // Filling works even if an input already holds the word "upgrade" or "submit"
  const inputs = Array.from(doc.querySelectorAll('p:not(.example) input')) as HTMLInputElement[];
  inputs[1].value = 'upgrade';
  const events: string[] = [];
  inputs[1].addEventListener('input', () => events.push('input'));
  inputs[1].addEventListener('change', () => events.push('change'));
  inputs[1].addEventListener('keyup', () => events.push('keyup'));

  assert.equal((await fillFormField(doc, qs[0], 'aught')).success, true);
  assert.equal((await fillFormField(doc, qs[1], 'upgraded')).success, true);
  assert.equal((await fillFormField(doc, qs[2], 'arriv')).success, true);

  assert.deepEqual(inputs.map((i) => i.value), ['aught', 'upgraded', 'arriv']);
  assert.ok(events.includes('input') && events.includes('change') && events.includes('keyup'));
});

test('Macmillan locating typed inputs are NOT double-scanned as typein gaps', () => {
  const doc = loadFixture('tests/fixtures/macmillan-locating.html');
  const qs = extractQuestionsFromGenericDOM(doc);
  assert.equal(qs.length, 2);
  assert.ok(qs.every((q) => q.promptText.includes('Find and correct the error')));
});

test('Nested generic containers do not duplicate fill-in-the-blank questions', () => {
  const doc = dom(`
    <div class="activity-body">
      <div class="question-card">
        <fieldset>
          <legend>Complete the verb</legend>
          <p>He <input type="text" id="nested_1" /> every day.</p>
        </fieldset>
      </div>
    </div>
  `);
  const qs = extractQuestionsFromGenericDOM(doc);
  assert.equal(qs.length, 1);
  assert.equal(qs[0].fields[0].selector, '#nested_1');
});

// -------------------------------------------------------------------------------------------------
// 3. Form filler, choice matching, checkbox single-click & safety validator

test('Multiple choice - exact option text "a" beats A-D letter shortcut (does not pick index 0)', async () => {
  const doc = dom(`
    <div class="question-card">
      <div class="question-title">Choose the article</div>
      <label><input type="radio" name="art" value="an" /> an</label>
      <label><input type="radio" name="art" value="the" /> the</label>
      <label><input type="radio" name="art" value="a" /> a</label>
    </div>
  `);
  const [q] = extractQuestionsFromGenericDOM(doc);
  assert.equal((await fillFormField(doc, q, 'a')).success, true);
  assert.equal((doc.querySelector('input[value="a"]') as HTMLInputElement).checked, true);
  assert.equal((doc.querySelector('input[value="an"]') as HTMLInputElement).checked, false);
});

test('Native checkbox group - single click checks once and never toggles back off', async () => {
  const doc = dom(`
    <div class="question-card">
      <div class="question-title">Select all fruits</div>
      <label><input type="checkbox" name="f" value="apple" /> Apple</label>
      <label><input type="checkbox" name="f" value="carrot" /> Carrot</label>
      <label><input type="checkbox" name="f" value="banana" /> Banana</label>
    </div>
  `);
  const [q] = extractQuestionsFromGenericDOM(doc);
  assert.equal(q.type, 'multiple_select');

  assert.equal((await fillFormField(doc, q, 'Apple || Banana')).success, true);
  const boxes = Array.from(doc.querySelectorAll('input[type="checkbox"]')) as HTMLInputElement[];
  assert.deepEqual(boxes.map((b) => b.checked), [true, false, true]);

  // Running again keeps them checked
  assert.equal((await fillFormField(doc, q, 'Apple || Banana')).success, true);
  assert.deepEqual(boxes.map((b) => b.checked), [true, false, true]);
});

test('Safety validator - allows text inputs containing "grade"/"submit" value, blocks Check/Finish custom Next buttons', () => {
  const doc = dom(`
    <input type="text" id="t" value="upgrade" />
    <input type="submit" id="s" value="Submit" />
    <button class="chk">Check answers</button>
    <button class="fin">Finish</button>
    <style>.gone { display: none; }</style>
    <button class="gone">Next</button>
    <button class="ok">Next</button>
  `);
  assert.equal(validateElementSafety(doc.getElementById('t')).isSafe, true);
  assert.equal(validateElementSafety(doc.getElementById('s')).isSafe, false);
  assert.equal(validateNavigationSafety(doc.querySelector('.chk')).isSafe, false);
  assert.equal(validateNavigationSafety(doc.querySelector('.fin')).isSafe, false);
  assert.equal(findNextButton(doc, '.chk').element, undefined);
  assert.equal(findNextButton(doc, '.fin').element, undefined);
  // CSS-hidden Next button is ignored so the visible one is unambiguous
  assert.equal(findNextButton(doc).element?.className, 'ok');
});

test('Question classifier - matching is reachable and checkbox groups classify as multiple_select', () => {
  assert.equal(
    classifyQuestionType(
      [
        { id: 'f1', selector: '#a', fieldType: 'input' },
        { id: 'f2', selector: '#b', fieldType: 'input' },
      ],
      undefined,
      'Match each word with its definition'
    ),
    'matching'
  );
  assert.equal(
    classifyQuestionType([
      { id: 'c1', selector: '#c1', fieldType: 'checkbox' },
      { id: 'c2', selector: '#c2', fieldType: 'checkbox' },
    ]),
    'multiple_select'
  );
});

// -------------------------------------------------------------------------------------------------
// 4. AI prompt, Gemini 2.5 thinking parts & response parser edge cases

test('AI prompt & parser - fill-in-the-blank guidance, thinking parts, deduplication and NaN confidence', async () => {
  assert.match(AI_SYSTEM_PROMPT, /\[_____\] or \[BLANK N\]/);
  assert.match(AI_SYSTEM_PROMPT, /prefix or suffix/i);

  const qs = [{ id: 'q_1', index: 1, type: 'fill_in_the_blank' as const, promptText: 'She [_____] home.', fields: [{ id: 'f1', selector: '#i', fieldType: 'input' as const }] }];

  // Deduplicates repeated questionId and guards NaN confidence
  const parsed = parseAndValidateAIResponse(
    JSON.stringify({
      suggestions: [
        { questionId: 'q_1', suggestedAnswer: 'went', confidence: Number.NaN, explanation: 'first' },
        { questionId: 'q_1', suggestedAnswer: 'wrong', confidence: 0.9, explanation: 'duplicate' },
      ],
    }),
    qs
  );
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].suggestedAnswer, 'went');
  assert.equal(parsed[0].confidence, 0.85);

  // Invalid JSON inside braces throws clean parser error
  assert.throws(() => parseAndValidateAIResponse('oops {not: valid json}', qs), /Failed to parse AI response as JSON/);

  // Gemini thinking part is skipped in favor of the actual JSON text part
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({
        candidates: [
          {
            content: {
              parts: [
                { thought: true, text: 'Let me think carefully about the past tense of go...' },
                { text: JSON.stringify({ suggestions: [{ questionId: 'q_1', suggestedAnswer: 'went', confidence: 0.99, explanation: 'past' }] }) },
              ],
            },
          },
        ],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    )) as typeof fetch;

  try {
    const res = await new GeminiProvider().generateAnswers(qs, 'fake-key', 'gemini-2.5-flash');
    assert.equal(res.suggestions[0].suggestedAnswer, 'went');
  } finally {
    globalThis.fetch = realFetch;
  }
});

// -------------------------------------------------------------------------------------------------
// 5. Storage privacy, URL cache matching, series stop & platform domain scope

test('Settings storage - switching to session-only scrubs persistent keys and keeps user model choice', async () => {
  const localStore: Record<string, any> = {};
  const sessionStore: Record<string, any> = {};
  const prevChrome = (globalThis as any).chrome;
  (globalThis as any).chrome = {
    storage: {
      local: {
        get: async (keys: string[]) => Object.fromEntries(keys.map((k) => [k, localStore[k]])),
        set: async (obj: Record<string, any>) => Object.assign(localStore, obj),
        remove: async (keys: string[]) => keys.forEach((k) => delete localStore[k]),
      },
      session: {
        get: async (keys: string[]) => Object.fromEntries(keys.map((k) => [k, sessionStore[k]])),
        set: async (obj: Record<string, any>) => Object.assign(sessionStore, obj),
        remove: async (keys: string[]) => keys.forEach((k) => delete sessionStore[k]),
      },
    },
  };

  try {
    const base = await loadSettings();
    assert.equal(base.selectedModels.anthropic, 'claude-3-5-haiku-20241022');

    // Save persistently first
    await saveSettings({
      ...base,
      saveKeyToSessionOnly: false,
      apiKeys: { ...base.apiKeys, gemini: 'secret-key' },
      selectedModels: { ...base.selectedModels, gemini: 'gemini-1.5-flash' },
    });
    assert.equal(localStore.studypilot_persistent_keys.gemini, 'secret-key');

    // Explicit gemini-1.5-flash choice is preserved on reload
    const loaded1 = await loadSettings();
    assert.equal(loaded1.selectedModels.gemini, 'gemini-1.5-flash');

    // Switch to session-only: persistent key MUST be removed
    await saveSettings({ ...loaded1, saveKeyToSessionOnly: true });
    assert.equal(localStore.studypilot_persistent_keys, undefined);
    assert.equal(localStore.studypilot_settings.apiKeys.gemini, '');
    assert.equal(sessionStore.studypilot_session_keys.gemini, 'secret-key');

    // Simulate browser restart (session cleared): key is gone, NOT resurrected from local
    delete sessionStore.studypilot_session_keys;
    const afterRestart = await loadSettings();
    assert.equal(afterRestart.apiKeys.gemini, '');
  } finally {
    (globalThis as any).chrome = prevChrome;
  }
});

test('Session cache - does not collide /activity/1 with /activity/10', async () => {
  const sessionStore: Record<string, any> = {};
  const prevChrome = (globalThis as any).chrome;
  (globalThis as any).chrome = {
    storage: {
      session: {
        get: async (keys: string[]) => Object.fromEntries(keys.map((k) => [k, sessionStore[k]])),
        set: async (obj: Record<string, any>) => Object.assign(sessionStore, obj),
        remove: async (keys: string[]) => keys.forEach((k) => delete sessionStore[k]),
      },
    },
  };

  try {
    assert.equal(normalizeCacheUrl('https://site.com/activity/1?a=1#x'), 'https://site.com/activity/1');
    await saveTabHomeworkCache(7, 'https://site.com/activity/1?x=1', []);
    assert.ok(await loadTabHomeworkCache(7, 'https://site.com/activity/1?x=2'));
    assert.equal(await loadTabHomeworkCache(7, 'https://site.com/activity/10'), null);
  } finally {
    (globalThis as any).chrome = prevChrome;
  }
});

test('Series - stopping during scan retry ends cleanly as Stopped, not as an error', async () => {
  const control: SeriesControl = { stopped: false };
  const deps: SeriesDeps = {
    loadSettings: async () => ({} as any),
    getProvider: () => ({} as any),
    scanFrames: async () => null,
    describeEmpty: async () => '',
    fill: async () => ({ success: true }),
    activityId: async () => 'a1',
    clickNext: async () => ({ clicked: false }),
    wait: async () => {
      control.stopped = true;
    },
  };
  const res = await runSeries(deps, 1, { max: 3, delaySeconds: 1 }, () => {}, control);
  assert.equal(res.ok, true);
  assert.equal(res.reason, 'Stopped.');
});

test('Macmillan adapter - does not match unrelated domains containing "macmillan"', () => {
  const adapter = new MacmillanPlatformAdapter();
  const d = {} as Document;
  assert.equal(adapter.isPlatformPage('https://www.macmillan.org.uk/cancer-info', d), false);
  assert.equal(adapter.isPlatformPage('https://macmillanpublishers.com/', d), false);
  assert.equal(adapter.isPlatformPage('https://mee.macmillaneducation.com/activity', d), true);
  assert.equal(adapter.isPlatformPage('https://www.macmillaneducationeverywhere.com/', d), true);
});
