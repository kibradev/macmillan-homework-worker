import { AnswerOption, FormFieldRef, Question } from '../types/question';
import { classifyQuestionType } from './question-classifier';

export function getUniqueCssSelector(el: Element): string {
  // 1. Prioritize Macmillan data-rcfid (most stable and unique attribute in Macmillan RCF)
  const rcfid = el.getAttribute('data-rcfid');
  if (rcfid) {
    const base = `[data-rcfid="${CSS.escape(rcfid)}"]`;
    // data-rcfid is only unique within its parent widget (every radio group has its own item_1), so scope repeats.
    const root = el.ownerDocument;
    if (root && root.querySelectorAll(base).length > 1) {
      for (let anc = el.parentElement; anc; anc = anc.parentElement) {
        const ancId = anc.getAttribute('data-rcfid');
        const ancSel = anc.id ? `#${CSS.escape(anc.id)}` : ancId ? `[data-rcfid="${CSS.escape(ancId)}"]` : null;
        if (ancSel && root.querySelectorAll(`${ancSel} ${base}`).length === 1) {
          return `${ancSel} ${base}`;
        }
      }
    }
    return base;
  }

  // 2. Element ID (if valid and not containing unescaped raw spaces)
  if (el.id) {
    return `#${CSS.escape(el.id)}`;
  }

  // 3. Unique name attribute for inputs (disambiguate radio/checkbox groups that share a name)
  const name = el.getAttribute('name');
  if (name && (el.tagName === 'INPUT' || el.tagName === 'SELECT' || el.tagName === 'TEXTAREA')) {
    const byName = `${el.tagName.toLowerCase()}[name="${CSS.escape(name)}"]`;
    const root = el.ownerDocument;
    if (!root || root.querySelectorAll(byName).length === 1) {
      return byName;
    }
    const val = el.getAttribute('value');
    if (val !== null) {
      const byNameVal = `${byName}[value="${CSS.escape(val)}"]`;
      if (root.querySelectorAll(byNameVal).length === 1) {
        return byNameVal;
      }
    }
  }

  const parts: string[] = [];
  let curr: Element | null = el;

  while (curr && curr.nodeType === 1) {
    let selector = curr.nodeName.toLowerCase();
    const currRcfid = curr.getAttribute('data-rcfid');
    if (currRcfid) {
      selector = `[data-rcfid="${CSS.escape(currRcfid)}"]`;
      parts.unshift(selector);
      break;
    } else if (curr.id) {
      selector = `#${CSS.escape(curr.id)}`;
      parts.unshift(selector);
      break;
    } else {
      let sibling = curr;
      let nth = 1;
      while (sibling.previousElementSibling) {
        sibling = sibling.previousElementSibling;
        if (sibling.nodeName.toLowerCase() === selector) nth++;
      }
      selector += `:nth-of-type(${nth})`;
    }
    parts.unshift(selector);
    curr = curr.parentElement;
    if (curr && curr.tagName === 'BODY') break;
  }

  return parts.join(' > ');
}

/** Audio player controls (plyr seek/volume range inputs) look like form fields but are never answers. */
export function isMediaControl(el: Element): boolean {
  return el.matches('input[type="range"]') || !!el.closest('.plyr, .audioInterface, .activityAudioPlayerContainer');
}

/**
 * Text of a passage with one line per paragraph / list item / line break. textContent alone glues them together
 * ("twice a week.At least she's") whenever the markup has no whitespace between blocks. The element is modified.
 */
export function textByLines(root: Element): string {
  const doc = root.ownerDocument;
  root.querySelectorAll('p, li, div, br, h1, h2, h3, h4, h5, h6, tr').forEach((block) => block.after(doc.createTextNode('\n')));
  return (root.textContent || '')
    .split('\n')
    .map((line) => cleanText(line).replace(/\s+([.,!?;:])/g, '$1'))
    .filter(Boolean)
    .join('\n');
}

export function cleanText(text: string | null | undefined): string {
  if (!text) return '';
  return text
    .replace(/Ok\s*Cancel/gi, ' ')
    .replace(/OkCancel/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function findLabelForElement(inputEl: HTMLElement): string {
  const ownerDoc = inputEl.ownerDocument || document;

  // 1. Check aria-label
  const ariaLabel = inputEl.getAttribute('aria-label');
  if (ariaLabel) return cleanText(ariaLabel);

  // 2. Check aria-labelledby
  const ariaLabelledby = inputEl.getAttribute('aria-labelledby');
  if (ariaLabelledby) {
    const lbl = ownerDoc.getElementById(ariaLabelledby);
    if (lbl) return cleanText(lbl.textContent);
  }

  // 3. Check <label for="id">
  if (inputEl.id) {
    const label = ownerDoc.querySelector(`label[for="${CSS.escape(inputEl.id)}"]`);
    if (label) return cleanText(label.textContent);
  }

  // 4. Check wrapping <label>
  const parentLabel = inputEl.closest('label');
  if (parentLabel) {
    // Clone and remove the input itself to avoid repeating input text
    const clone = parentLabel.cloneNode(true) as HTMLElement;
    const innerInputs = clone.querySelectorAll('input, select, textarea');
    innerInputs.forEach((i) => i.remove());
    return cleanText(clone.textContent);
  }

  // 5. Check placeholder
  const placeholder = inputEl.getAttribute('placeholder');
  if (placeholder) return cleanText(placeholder);

  // 6. Check closest preceding sibling or parent text
  const prev = inputEl.previousElementSibling;
  if (prev && ['SPAN', 'P', 'LABEL', 'DIV'].includes(prev.tagName)) {
    const txt = cleanText(prev.textContent);
    if (txt.length > 0 && txt.length < 100) return txt;
  }

  return '';
}

export function queryAllDeep(root: Document | Element | ShadowRoot, selector: string): HTMLElement[] {
  const results: HTMLElement[] = [];

  try {
    const matched = Array.from(root.querySelectorAll(selector)) as HTMLElement[];
    results.push(...matched);
  } catch {}

  // Pierce shadow roots and same-origin iframes recursively
  const allElements = Array.from(root.querySelectorAll('*'));
  for (const el of allElements) {
    if (el.shadowRoot) {
      results.push(...queryAllDeep(el.shadowRoot, selector));
    }
    if ((el.tagName || '').toUpperCase() === 'IFRAME') {
      try {
        const frame = el as HTMLIFrameElement;
        if (frame.contentDocument && frame.contentDocument.body) {
          results.push(...queryAllDeep(frame.contentDocument, selector));
        }
      } catch {
        // Cross-origin iframe
      }
    }
  }

  // Deduplicate
  return Array.from(new Set(results));
}

export function findListeningData(doc: Document | Element): { isListening: boolean; audioUrl?: string; transcript?: string } {
  // 1. Search for audio elements or sources across all common players & Macmillan RCF audio player tags
  const audioEl = doc.querySelector(
    'audio, [data-audiosrc], [data-audio-src], [data-audio], [class*="audio-player"], [class*="audioPlayer"], .audioInterface, .player, [data-player-type*="audio"], [id*="audio"]'
  ) as HTMLElement | null;

  let audioUrl: string | undefined;
  if (audioEl) {
    audioUrl = (audioEl as HTMLAudioElement).src ||
               audioEl.getAttribute('data-audiosrc') ||
               audioEl.getAttribute('data-audio-src') ||
               audioEl.getAttribute('data-audio') ||
               audioEl.getAttribute('data-src') ||
               audioEl.querySelector('source')?.getAttribute('src') ||
               undefined;
  }

  // 2. Search for transcripts / tapescripts (Macmillan often keeps tapescript in hidden tabs, modals, accordions, or data attributes)
  const transcriptSelectors = [
    '.scriptScroller',
    '.script',
    '.audioScript',
    '.tapescript',
    '.transcript',
    '[class*="scriptScroller"]',
    '[class*="tapescript"]',
    '[class*="transcript"]',
    '[data-transcript]',
    '.audio-script',
    '[class*="audioScript"]',
    '.script-content',
    '#tapescriptModal',
    '.tapescript-content',
    '.transcript-content',
    '.audio-transcript',
    '[id*="tapescript"]',
    '[id*="transcript"]',
  ];
  let transcript: string | undefined;
  for (const sel of transcriptSelectors) {
    // Class patterns like [class*="audioScript"] also match the captions toggle *button*; its label is not a transcript.
    const el = Array.from(doc.querySelectorAll(sel)).find((candidate) => {
      if (candidate.closest('button, [role="button"]')) return false;
      const text = candidate.textContent?.trim() || '';
      return text.length > 15 && !/^(show|hide)\s*captions/i.test(text);
    }) as HTMLElement | undefined;
    if (el) {
      const lines = Array.from(el.querySelectorAll('p')).map((p) => cleanText(p.textContent)).filter(Boolean);
      transcript = lines.length > 1 ? lines.join('\n') : cleanText(el.textContent);
      break;
    }
  }

  const isListening = Boolean(
    audioUrl ||
    transcript ||
    doc.querySelector(
      '[class*="listening"], [data-activity-type*="listening"], [class*="audioInterface"], .audioControls, .track-info, [data-type*="audio"]'
    )
  );
  return { isListening, audioUrl, transcript };
}

/**
 * The reading passage of a comprehension activity. Macmillan often hides it in a sliding panel ("Read" button) or a
 * separate text block, so it is not part of any question. Text blocks that hold the gaps themselves are skipped:
 * gap-fill questions already carry their own passage.
 */
export function findReadingText(doc: Document | Element): string | undefined {
  const blocks = Array.from(doc.querySelectorAll('.slidingContent, .mm_blockText, .readingText, .reading-text, .passage'));
  const parts: string[] = [];

  for (const block of blocks) {
    if (block.closest('.wordBox')) continue;
    if (blocks.some((other) => other !== block && other.contains(block))) continue; // the outer block already covers it
    if (block.querySelector('[data-rcfinteraction]:not([data-ignorenextanswer="y"])')) continue; // a gap-fill passage

    const clone = block.cloneNode(true) as HTMLElement;
    clone
      .querySelectorAll('.feedback, .dev-feedback, .slidingHeader, .slidingButton, .slidingButtonClose, button, svg, script, style, audio, img')
      .forEach((n) => n.remove());

    const paragraphs = Array.from(clone.querySelectorAll('p')).map((p) => cleanText(p.textContent)).filter(Boolean);
    const text = paragraphs.length > 1 ? paragraphs.join('\n') : cleanText(clone.textContent);
    if (text.length >= 200) parts.push(text);
  }

  return parts.length > 0 ? parts.join('\n\n').slice(0, 8000) : undefined;
}

export function findGlossaryData(doc: Document | Element): string | undefined {
  const glossarySelectors = [
    '.collapsibleContainer',
    '.glossary',
    '[class*="glossary"]',
    '[data-glossary]',
    '.vocabulary-box',
    '.word-list',
    '.help-box',
    '.reference-panel',
  ];

  for (const sel of glossarySelectors) {
    const el = doc.querySelector(sel) as HTMLElement | null;
    if (el && el.textContent) {
      const txt = cleanText(el.textContent);
      if (txt.toLowerCase().includes('glossary') || txt.length > 30) {
        return txt;
      }
    }
  }
  return undefined;
}

/**
 * Item-based activities wrap every question in `.itemBasedItem` with its own instruction line and, often, an audio clip.
 * The instruction makes short questions answerable; the audio cannot be heard, so the AI is told to rely on the text.
 */
function itemContext(el: Element): string | undefined {
  const item = el.closest('.itemBasedItem');
  if (!item) return undefined;
  const parts: string[] = [];
  const rubric = cleanText(item.querySelector('.itemRubric')?.textContent);
  if (rubric) parts.push(`[Instructions]: ${rubric}`);
  if (item.querySelector('[data-rcfinteraction="inlineAudioElement"]')) {
    parts.push('[Note: this item has audio that cannot be heard and no transcript is available. Answer from the visible text, grammar and meaning.]');
  }
  return parts.join('\n\n') || undefined;
}

/** Stack of the last exception swallowed by extractQuestionsFromGenericDOM (reported by the page inspector). */
let lastScannerError: string | undefined;

export function getLastScannerError(): string | undefined {
  return lastScannerError;
}

export interface ExtractOptions {
  /** Transcript captured before closing a temporary captions/tapescript modal. */
  preloadedTranscript?: string;
}

const CAPTIONS_TOGGLE_SELECTOR =
  '.audioScriptButton, [data-plyr="rcf-captions"], button[aria-label*="transcript" i], button[aria-label*="tapescript" i], button[aria-label*="captions" i]';

/**
 * Some Macmillan listening activities only populate the transcript DOM after the learner clicks
 * "Show captions" / `.audioScriptButton`. When a listening page has no transcript yet, click the toggle
 * once, wait briefly for the script to appear, capture it, and toggle it back closed so the page stays tidy.
 */
export async function revealTranscriptIfNeeded(doc: Document, timeoutMs = 600): Promise<string | undefined> {
  const initial = findListeningData(doc);
  if (initial.transcript || !initial.isListening) return initial.transcript;

  const toggle = doc.querySelector(CAPTIONS_TOGGLE_SELECTOR) as HTMLElement | null;
  if (!toggle || (toggle as HTMLButtonElement).disabled) return undefined;

  toggle.click();
  let captured: string | undefined;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() <= deadline) {
    captured = findListeningData(doc).transcript;
    if (captured) break;
    await new Promise((r) => setTimeout(r, 80));
  }

  // Restore the page back to its original state if we opened a captions drawer/modal
  if (captured) {
    const closeBtn = doc.querySelector('.closeScriptButton, .scriptCloseButton') as HTMLElement | null;
    if (closeBtn) closeBtn.click();
    else toggle.click();
  }
  return captured;
}

export function extractQuestionsFromGenericDOM(doc: Document, options: ExtractOptions = {}): Question[] {
  const questions: Question[] = [];
  const rawListening = findListeningData(doc);
  const listeningData =
    options.preloadedTranscript && !rawListening.transcript
      ? { ...rawListening, isListening: true, transcript: options.preloadedTranscript }
      : rawListening;
  lastScannerError = undefined;

  const claimedElements = new Set<Element>();
  const claim = (...els: Array<Element | null | undefined>) => {
    for (const el of els) {
      if (el) claimedElements.add(el);
    }
  };
  const isClaimed = (el: Element): boolean => {
    if (claimedElements.has(el)) return true;
    for (let p = el.parentElement; p; p = p.parentElement) {
      if (claimedElements.has(p)) return true;
    }
    return false;
  };

  const extractWordBankOptions = (wordBox: Element | null): AnswerOption[] => {
    if (!wordBox) return [];
    const options: AnswerOption[] = [];
    const primary = Array.from(wordBox.querySelectorAll('.dragItem, .draggable, [data-rcfid*="drag"]')) as HTMLElement[];
    const rawItems =
      primary.length > 0
        ? primary
        : (Array.from(wordBox.querySelectorAll('span, li, div')).filter(
            (el) => el.children.length === 0 && !el.closest('button, .itemNavigation, .feedback, .dev-feedback')
          ) as HTMLElement[]);

    rawItems.forEach((w, wIdx) => {
      if (w.closest('button, .itemNavigation, .feedback, .dev-feedback') || w.classList.contains('count') || w.classList.contains('mark')) {
        return;
      }
      const clone = w.cloneNode(true) as HTMLElement;
      clone.querySelectorAll('.count, .mark, .feedback, .dev-feedback, button').forEach((n) => n.remove());
      const txt = cleanText(clone.getAttribute('data-originalvalue') || clone.textContent);
      if (txt.length >= 1 && !options.some((o) => o.label.toLowerCase() === txt.toLowerCase())) {
        options.push({
          id: `wb_${wIdx}`,
          label: txt,
          value: txt,
          elementSelector: getUniqueCssSelector(w),
        });
      }
    });
    return options;
  };

  try {

  // Look for potential question container elements (including Macmillan specific classes and courseware components)
  const containerSelectors = [
    '.exercise-item',
    '.question-card',
    '.question-item',
    '.question-wrapper',
    '.question',
    '.quiz-item',
    '.task-item',
    '.activity-item',
    '.activity-content',
    '.activity-body',
    '[class*="activity-item"]',
    '[class*="question-item"]',
    '[class*="exercise-item"]',
    '[class*="gap-fill"]',
    '[class*="gapfill"]',
    '[class*="task-"]',
    '[data-question-id]',
    '[data-question]',
    '[data-activity-id]',
    'mee-activity',
    'mhe-activity',
    'mhe-question',
    'fieldset',
    '.form-group',
    'li.exercise',
    '.rubric-item',
    '.rubric',
  ];

  // 1. FIRST-CLASS MACMILLAN DROPDOWN GAP-FILL (.dropDown, [data-rcfid*="dropDown_"])
  // Plain HTML <select> elements without a Macmillan .dropDown wrapper are left to the generic container/fallback
  // scanners so a stray UI <select> or a mixed form (like mock/homework-mock.html) never hides other question types.
  const dropDownWrappers = Array.from(
    doc.querySelectorAll('.dropDown:not(.example), [data-rcfid*="dropDown_"]:not(.example)')
  ).filter((el, idx, arr) => !el.closest('.example') && arr.indexOf(el) === idx) as HTMLElement[];

  const macmillanSelects = dropDownWrappers
    .map((w) => (w.querySelector('select') as HTMLSelectElement | null) || (w.nextElementSibling as HTMLSelectElement | null))
    .filter((el): el is HTMLSelectElement => !!el && el.tagName === 'SELECT' && !isMediaControl(el) && !el.closest('.example'));

  if (macmillanSelects.length > 0) {
    let dropIndex = 1;
    for (const selectEl of macmillanSelects) {
      claim(selectEl, selectEl.closest('.dropDown, [data-rcfid*="dropDown_"]'));
      const parentSentence = (selectEl.closest('p, li, .sentence, .item, tr, div') as HTMLElement | null) || selectEl.parentElement || selectEl;
      const clone = parentSentence.cloneNode(true) as HTMLElement;

      // Several gaps in one sentence/paragraph: number them so each question says which blank it is about
      const gapWidgets = clone.querySelectorAll('.dropDown');
      const isMultiGap = gapWidgets.length > 1;
      const currentGapNo = (selectEl.closest('.dropDown')?.getAttribute('data-rcfid') || '').replace('dropDown_', '');
      if (isMultiGap) {
        gapWidgets.forEach((widget) => {
          const gapNo = (widget.getAttribute('data-rcfid') || '').replace('dropDown_', '');
          widget.replaceWith(clone.ownerDocument.createTextNode(` [BLANK ${gapNo}] `));
        });
      }

      clone.querySelectorAll('.ui-selectmenu-button, .ui-selectmenu-menu, .dropDown, select, button, .textControls, [style*="display: none"]').forEach((n) => {
        const placeholder = clone.ownerDocument.createTextNode(' [_____] ');
        n.replaceWith(placeholder);
      });

      let promptText = cleanText(clone.textContent) || `Dropdown Gap #${dropIndex}`;
      promptText = promptText.replace(/(\[\s*_____\s*\]\s*)+/g, '[_____] ').replace(/\s+([.,!?;:])/g, '$1');
      if (isMultiGap && currentGapNo) promptText += ` (Answer ONLY for [BLANK ${currentGapNo}])`;

      // Dialogue items keep the other speaker's line in a sibling <p> of the same <li>; pass it as context.
      // Feedback blocks are skipped on purpose: they explain (and often reveal) the answer.
      let itemContext: string | undefined;
      const item = selectEl.closest('li') as HTMLElement | null;
      if (item && item !== parentSentence && item.contains(parentSentence)) {
        const itemClone = item.cloneNode(true) as HTMLElement;
        itemClone.querySelectorAll('.feedback, .dev-feedback, .ui-selectmenu-menu, .ui-selectmenu-button, select, button').forEach((n) => n.remove());
        itemClone.querySelectorAll('.dropDown').forEach((n) => n.replaceWith(clone.ownerDocument.createTextNode(' [_____] ')));
        const ctx = cleanText(itemClone.textContent).replace(/(\[\s*_____\s*\]\s*)+/g, '[_____] ');
        if (ctx && ctx !== promptText) itemContext = ctx;
      }

      // Gaps inside a longer text (an email, an article): give the AI the whole passage, not just the one sentence
      let passageContext: string | undefined;
      if (!itemContext) {
        const passage = selectEl.closest('.mm_blockText') as HTMLElement | null;
        if (passage && passage !== parentSentence) {
          const passageClone = passage.cloneNode(true) as HTMLElement;
          passageClone.querySelectorAll('.feedback, .dev-feedback, button').forEach((n) => n.remove());
          passageClone.querySelectorAll('.dropDown').forEach((n) => n.replaceWith(clone.ownerDocument.createTextNode(' [_____] ')));
          const text = textByLines(passageClone).replace(/(\[_____\][ \t]*)+/g, '[_____] ');
          if (text.length > promptText.length + 20) passageContext = `[Full text]: ${text.slice(0, 3000)}`;
        }
      }

      const validOptions = Array.from(selectEl.options).filter((o) => o.text && o.text.trim().length > 0 && !o.text.includes('---'));
      const options: AnswerOption[] = validOptions.map((opt, optIdx) => ({
        id: `opt_${dropIndex}_${optIdx}`,
        label: cleanText(opt.text),
        value: opt.value || cleanText(opt.text),
      }));

      const fieldRef: FormFieldRef = {
        id: `field_dropdown_${dropIndex}`,
        selector: getUniqueCssSelector(selectEl),
        fieldType: 'select',
        name: selectEl.id || selectEl.getAttribute('data-rcfid') || `dropDown_${dropIndex}`,
        currentValue: selectEl.value || undefined,
        label: `Dropdown #${dropIndex}`,
      };

      questions.push({
        id: `q_${dropIndex}`,
        index: dropIndex,
        type: 'dropdown',
        promptText,
        contextText: itemContext ?? passageContext,
        options,
        fields: [fieldRef],
        metadata: {
          containerSelector: getUniqueCssSelector(parentSentence),
        },
      });
      dropIndex++;
    }
  }

  // 2. FIRST-CLASS MACMILLAN ERROR CORRECTION (.locating, .locatingItem)
  // Macmillan locating exercises mark each incorrect word container as .locating (e.g. data-rcfid="locating_2")
  // containing child .locatingItem ("You do")
  const locatingContainers = Array.from(
    doc.querySelectorAll('.locating:not(.example), [data-rcfid*="locating_"]:not(.example)')
  ).filter((el, idx, arr) => {
    return !el.closest('.example') && arr.indexOf(el) === idx;
  }) as HTMLElement[];

  if (locatingContainers.length > 0) {
    let locIndex = 1;
    for (const locEl of locatingContainers) {
      claim(locEl);
      locEl.querySelectorAll('input, select, textarea').forEach((n) => claim(n));
      const clickTarget = (locEl.querySelector('.locatingItem') as HTMLElement | null) || locEl;
      const incorrectWordText = cleanText(clickTarget.textContent || locEl.textContent) || `Word #${locIndex}`;
      const parentSentence = (locEl.closest('p, li, .sentence, .item, tr, div') as HTMLElement | null) || locEl.parentElement || locEl;
      const clone = parentSentence.cloneNode(true) as HTMLElement;
      clone.querySelectorAll('.locating_popup, .textControls, button, a.okButton, a.cancelButton, [style*="display: none"], .markable, .locating_answer').forEach((n) => n.remove());
      const promptText = cleanText(clone.textContent) || `Sentence #${locIndex}`;

      // Variant B: the learner picks the replacement from a popup list (.locatingSpanPopup) instead of typing it
      const popupChoices = Array.from(locEl.querySelectorAll('.locating_popup .locatingSpanPopup:not(.clear)')) as HTMLElement[];
      if (popupChoices.length > 0) {
        const currentId = locEl.getAttribute('data-rcfid');
        const sentenceClone = parentSentence.cloneNode(true) as HTMLElement;
        sentenceClone.querySelectorAll('.locating').forEach((node) => {
          const word = cleanText(node.querySelector('.locatingItem')?.textContent);
          const marked = node.getAttribute('data-rcfid') === currentId;
          node.replaceWith(sentenceClone.ownerDocument.createTextNode(marked ? ` [${word}] ` : ` ${word} `));
        });
        const sentence = cleanText(sentenceClone.textContent).replace(/\s+([.,!?;:])/g, '$1');

        questions.push({
          id: `q_${locIndex}`,
          index: locIndex,
          type: 'dropdown',
          promptText: `The phrase in square brackets is a mistake. Choose the option that corrects it: "${sentence}"`,
          options: popupChoices
            .map((choice, cIdx) => ({
              id: `opt_${locIndex}_${cIdx}`,
              label: cleanText(choice.textContent),
              value: choice.getAttribute('data-rcfid') || cleanText(choice.textContent),
            }))
            .filter((o) => o.label),
          fields: [
            {
              id: `field_locating_${locIndex}`,
              selector: getUniqueCssSelector(clickTarget),
              fieldType: 'input',
              name: currentId || `locating_${locIndex}`,
              label: incorrectWordText,
              currentValue: incorrectWordText,
            },
          ],
          metadata: { containerSelector: getUniqueCssSelector(locEl) },
        });
        locIndex++;
        continue;
      }

      const fieldRef: FormFieldRef = {
        id: `field_locating_${locIndex}`,
        selector: getUniqueCssSelector(clickTarget),
        fieldType: 'input',
        name: locEl.getAttribute('data-rcfid') || `locating_${locIndex}`,
        label: incorrectWordText,
        currentValue: incorrectWordText,
      };

      questions.push({
        id: `q_${locIndex}`,
        index: locIndex,
        type: 'fill_in_the_blank',
        promptText: `Find and correct the error in: "${promptText}". Incorrect word: "${incorrectWordText}"`,
        fields: [fieldRef],
        metadata: {
          containerSelector: getUniqueCssSelector(locEl),
        },
      });
      locIndex++;
    }
  }

  // 2. FIRST-CLASS MACMILLAN CUSTOM RADIO / CHECKBOX ITEM SELECT (.radioItemSelect, .checkboxItemSelect)
  const radioSelectGroups = queryAllDeep(
    doc,
    '.radioItemSelect, [class*="radioItemSelect"], [class*="radioGroup"], .radioSelect, .checkboxItemSelect, [class*="checkboxItemSelect"]'
  ).filter((g) => !g.closest('.example') && !isClaimed(g));
  if (radioSelectGroups.length > 0) {
    let rIndex = 1;
    for (const group of radioSelectGroups) {
      claim(group);
      const choiceItems = Array.from(
        group.querySelectorAll('.selectable, .radio, .dev-list-item, [data-rcfid*="item"]')
      ) as HTMLElement[];

      if (choiceItems.length > 0) {
        // Find parent sentence or preceding prompt
        const parentSentence = (group.closest('p, li, .sentence, .item, tr, div') as HTMLElement | null) || group.parentElement || group;
        const isCheckboxGroup = group.matches('.checkboxItemSelect, [class*="checkboxItemSelect"]') || group.getAttribute('data-rcfinteraction') === 'checkboxItemSelect';
        const clone = parentSentence.cloneNode(true) as HTMLElement;
        clone.querySelectorAll('.radioItemSelect, [class*="radioItemSelect"], .checkboxItemSelect, [class*="checkboxItemSelect"], button, [style*="display: none"]').forEach((n) => n.remove());
        let promptText = cleanText(clone.textContent);
        if (!promptText) {
          // Macmillan keeps the question in a sibling <div class="prompt"> inside the same list item
          const item = group.closest('li, .item, .sentence, .itemBasedItem') as HTMLElement | null;
          if (item) {
            const itemClone = item.cloneNode(true) as HTMLElement;
            itemClone.querySelectorAll('.radioItemSelect, [class*="radioItemSelect"], .checkboxItemSelect, [class*="checkboxItemSelect"], .feedback, .dev-feedback, button').forEach((n) => n.remove());
            promptText = cleanText(itemClone.textContent);
          }
        }
        // The activity instructions (e.g. "Choose the 3 correct statements") often are the only prompt for a tick-box group
        const rubricText = cleanText(doc.querySelector('.rubric, .rubricBody')?.textContent);
        if (!promptText && isCheckboxGroup) promptText = rubricText;
        promptText = promptText || `Question #${rIndex}`;

        const options: AnswerOption[] = [];
        const fields: FormFieldRef[] = [];

        choiceItems.forEach((item, cIdx) => {
          const itemText = cleanText(item.textContent);
          if (itemText) {
            options.push({
              id: `opt_${rIndex}_${cIdx}`,
              label: itemText,
              value: item.getAttribute('data-rcfid') || itemText,
              elementSelector: getUniqueCssSelector(item),
            });
            fields.push({
              id: `field_${rIndex}_${cIdx}`,
              selector: getUniqueCssSelector(item),
              fieldType: isCheckboxGroup ? 'checkbox' : 'radio',
              name: group.id || `radio_${rIndex}`,
              currentValue: item.classList.contains('selected') || item.getAttribute('aria-checked') === 'true' ? itemText : undefined,
              label: itemText,
            });
          }
        });

        if (options.length > 0) {
          questions.push({
            id: `q_${rIndex}`,
            index: rIndex,
            type: isCheckboxGroup ? 'multiple_select' : 'multiple_choice',
            promptText,
            contextText:
              [isCheckboxGroup && rubricText && rubricText !== promptText ? `[Instructions]: ${rubricText}` : '', itemContext(group) ?? '']
                .filter(Boolean)
                .join('\n\n') || undefined,
            options,
            fields,
            metadata: {
              containerSelector: getUniqueCssSelector(group),
              selectCount: isCheckboxGroup ? parseInt(group.getAttribute('data-rcfrestrict') || '', 10) || undefined : undefined,
            },
          });
          rIndex++;
        }
      }
    }
  }

  // 2b. FIRST-CLASS MACMILLAN ORDERING: words to put in the correct order (a jQuery UI sortable list).
  // The markup also carries the authored order (data-origindex / data-showanswer / data-rank). That is the answer key,
  // so it is deliberately never read: the AI solves the sentence like any other question.
  const orderingContainers = Array.from(doc.querySelectorAll('[data-rcfinteraction="ordering"]')).filter(
    (c) => !c.closest('.example') && !isClaimed(c)
  ) as HTMLElement[];
  let orderIndex = 1;
  for (const container of orderingContainers) {
    const list = container.querySelector('ul') as HTMLElement | null;
    if (!list) continue;
    claim(container);
    const entries = Array.from(list.children).filter((node) => node.matches('li')) as HTMLElement[];
    const wordOf = (li: HTMLElement) => cleanText(li.getAttribute('data-ordervalue') || li.textContent);
    const isFixed = (li: HTMLElement) => li.classList.contains('fixed') || li.getAttribute('data-fixed') === 'y';
    const movable = entries.filter((li) => !isFixed(li));
    if (movable.length < 2) continue;

    const fixedNotes = entries
      .map((li, position) => ({ li, position }))
      .filter(({ li }) => isFixed(li))
      .map(({ li, position }) =>
        position === 0
          ? `"${wordOf(li)}" is the first word`
          : position === entries.length - 1
            ? `"${wordOf(li)}" ends the sentence`
            : `"${wordOf(li)}" stays in place at position ${position + 1}`
      );

    const promptText =
      `Put these words in the correct order to form a sentence or question (use every word exactly once): ${movable.map(wordOf).join(' / ')}.` +
      (fixedNotes.length ? ` Fixed items, not part of your answer: ${fixedNotes.join('; ')}.` : '') +
      ' Answer with the words in the right order, separated by " || ".';

    questions.push({
      id: `q_${orderIndex}`,
      index: orderIndex,
      type: 'ordering',
      promptText,
      options: movable.map((li, i) => ({
        id: `opt_${orderIndex}_${i}`,
        label: wordOf(li),
        value: li.getAttribute('data-rcfid') || wordOf(li),
        elementSelector: getUniqueCssSelector(li),
      })),
      fields: [
        {
          id: `field_ordering_${orderIndex}`,
          selector: getUniqueCssSelector(container),
          fieldType: 'input',
          name: container.getAttribute('data-rcfid') || `ordering_${orderIndex}`,
          label: 'Ordering',
        },
      ],
      metadata: { containerSelector: getUniqueCssSelector(container) },
    });
    orderIndex++;
  }

  // 2c. FIRST-CLASS MACMILLAN TYPED GAPS (markedTextInput, typein, typeinGroup, hybridTextInput):
  // the learner types the missing word(s). data-longestitem is an answer hint and is deliberately not read.
  const TYPED_GAP_SELECTOR =
    '[data-rcfinteraction="markedTextInput"], [data-rcfinteraction="typein"], [data-rcfinteraction="hybridTextInput"], span.typein:not(.locating_popup)';
  const rawTypeinContainers: HTMLElement[] = [];
  const seenTypeinInputs = new Set<HTMLElement>();

  const registerTypeinContainer = (container: HTMLElement, input: HTMLInputElement | HTMLTextAreaElement) => {
    if (
      seenTypeinInputs.has(input) ||
      isClaimed(input) ||
      isClaimed(container) ||
      isMediaControl(input) ||
      input.disabled ||
      input.readOnly ||
      container.classList.contains('example') ||
      container.closest('.example, .locating, .locating_popup')
    ) {
      return;
    }
    seenTypeinInputs.add(input);
    rawTypeinContainers.push(container);
  };

  for (const container of Array.from(doc.querySelectorAll(TYPED_GAP_SELECTOR)) as HTMLElement[]) {
    if (container.closest('.example, .locating, .locating_popup')) continue;
    const input = container.querySelector(
      'input:not([type="hidden"]):not([type="submit"]):not([type="button"]):not([type="reset"]):not([type="radio"]):not([type="checkbox"]), textarea'
    ) as HTMLInputElement | HTMLTextAreaElement | null;
    if (input) registerTypeinContainer(container, input);
  }
  for (const group of Array.from(doc.querySelectorAll('[data-rcfinteraction="typeinGroup"]')) as HTMLElement[]) {
    if (group.closest('.example, .locating, .locating_popup')) continue;
    const inputs = Array.from(
      group.querySelectorAll(
        'input:not([type="hidden"]):not([type="submit"]):not([type="button"]):not([type="reset"]):not([type="radio"]):not([type="checkbox"]), textarea'
      )
    ) as Array<HTMLInputElement | HTMLTextAreaElement>;
    for (const input of inputs) {
      const holder = (input.closest('.typein, [data-rcfid]') as HTMLElement | null) || input;
      registerTypeinContainer(holder, input);
    }
  }

  // Reference word box for typed gap-fills ("Complete the sentences with the words in the box")
  const hasWordBoxConsumer = !!doc.querySelector('[data-rcfinteraction="complexDroppable"], [data-rcfinteraction="itemSentenceBuilder"]');
  const typedGapGlobalNumber = new Map<HTMLElement, number>();
  rawTypeinContainers.forEach((c, idx) => typedGapGlobalNumber.set(c, idx + 1));

  const formatTypedGapToken = (gapNode: Element, blankLabel: string): string => {
    const prefix = cleanText(gapNode.querySelector('.prefix')?.textContent);
    const suffix = cleanText(gapNode.querySelector('.suffix')?.textContent);
    return ` ${prefix}${blankLabel}${suffix} `;
  };

  let typeIndex = 1;
  for (const container of rawTypeinContainers) {
    const input = (container.matches('input, textarea')
      ? container
      : container.querySelector(
          'input:not([type="hidden"]):not([type="submit"]):not([type="button"]):not([type="reset"]):not([type="radio"]):not([type="checkbox"]), textarea'
        )) as HTMLInputElement | HTMLTextAreaElement | null;
    if (!input) continue;

    claim(container, input);

    const prefixText = cleanText(container.querySelector('.prefix')?.textContent);
    const suffixText = cleanText(container.querySelector('.suffix')?.textContent);

    const sentenceEl = (container.closest('p, li, .sentence, .item, tr') as HTMLElement | null) || container.parentElement || container;
    const passageEl = container.closest('.mm_blockText, .mm_interactive') as HTMLElement | null;
    const gapsInSentenceOrig = rawTypeinContainers.filter((c) => sentenceEl.contains(c));
    const gapsInPassageOrig = passageEl ? rawTypeinContainers.filter((c) => passageEl.contains(c)) : [];
    const hasPassageMulti = !!passageEl && passageEl !== sentenceEl && gapsInPassageOrig.length > 1;
    const isMultiGap = gapsInSentenceOrig.length > 1 || hasPassageMulti;

    // Tag each gap in the original DOM temporarily with a blank number so clones stay 1:1 aligned
    const sentenceClone = sentenceEl.cloneNode(true) as HTMLElement;
    const replaceGapsInClone = (origRoot: Element, cloneRoot: Element, origGaps: HTMLElement[], useNumbering: boolean) => {
      const origAll = Array.from(origRoot.querySelectorAll('*'));
      const cloneAll = Array.from(cloneRoot.querySelectorAll('*'));
      // Replace from deepest/last to first so indices stay valid
      for (let i = origAll.length - 1; i >= 0; i--) {
        const origNode = origAll[i];
        const gapPos = origGaps.indexOf(origNode as HTMLElement);
        if (gapPos === -1) continue;
        const cloneNode = cloneAll[i];
        if (!cloneNode || !cloneNode.parentNode) continue;
        const blankNo = hasPassageMulti ? (typedGapGlobalNumber.get(origNode as HTMLElement) ?? gapPos + 1) : gapPos + 1;
        const label = useNumbering ? `[BLANK ${blankNo}]` : '[_____]';
        cloneNode.replaceWith(cloneRoot.ownerDocument.createTextNode(formatTypedGapToken(cloneNode, label)));
      }
    };

    replaceGapsInClone(sentenceEl, sentenceClone, gapsInSentenceOrig, isMultiGap);
    sentenceClone.querySelectorAll('button, .feedback, .dev-feedback').forEach((n) => n.remove());
    const sentence = cleanText(sentenceClone.textContent).replace(/\s+([.,!?;:])/g, '$1');

    const myBlankNo = hasPassageMulti
      ? (typedGapGlobalNumber.get(container) ?? typeIndex)
      : gapsInSentenceOrig.indexOf(container) + 1;

    const hintParts: string[] = [];
    if (isMultiGap) hintParts.push(`Answer ONLY for [BLANK ${myBlankNo}]`);
    if (prefixText) hintParts.push(`Given prefix "${prefixText}" is already filled in — type ONLY the remaining missing letters after "${prefixText}"`);
    if (suffixText) hintParts.push(`Given suffix "${suffixText}" is already filled in — type ONLY the missing letters before "${suffixText}"`);

    const contextPieces: string[] = [];
    const ibCtx = itemContext(container);
    if (ibCtx) contextPieces.push(ibCtx);

    // Dialogue sibling line inside the same <li>
    const liEl = container.closest('li') as HTMLElement | null;
    if (liEl && liEl !== sentenceEl && liEl.contains(sentenceEl)) {
      const liClone = liEl.cloneNode(true) as HTMLElement;
      const liGaps = rawTypeinContainers.filter((c) => liEl.contains(c));
      replaceGapsInClone(liEl, liClone, liGaps, isMultiGap);
      liClone.querySelectorAll('button, .feedback, .dev-feedback').forEach((n) => n.remove());
      const liText = textByLines(liClone);
      if (liText && liText.replace(/\n/g, ' ') !== sentence) {
        contextPieces.push(liText);
      }
    } else if (passageEl && passageEl !== sentenceEl) {
      const passageClone = passageEl.cloneNode(true) as HTMLElement;
      replaceGapsInClone(passageEl, passageClone, gapsInPassageOrig, isMultiGap);
      passageClone.querySelectorAll('.wordBox, button, .feedback, .dev-feedback').forEach((n) => n.remove());
      const passageText = textByLines(passageClone);
      if (passageText && passageText.length > sentence.length + 20 && passageText.replace(/\n/g, ' ') !== sentence) {
        contextPieces.push(`[Full text]: ${passageText.slice(0, 3000)}`);
      }
    }

    // Reference word box for typed exercises (when not owned by drag-drop or sentence builder)
    if (!hasWordBoxConsumer) {
      const nearbyWordBox =
        (container.closest('.itemBasedItem, .mm_interactive, .block')?.querySelector('.wordBox') as HTMLElement | null) ||
        (doc.querySelector('.wordBox') as HTMLElement | null);
      const wbOpts = extractWordBankOptions(nearbyWordBox);
      if (wbOpts.length > 0) {
        contextPieces.push(`[Word bank]: ${wbOpts.map((o) => o.label).join(' / ')}`);
      }
    }

    const fieldType: FormFieldRef['fieldType'] = input.tagName === 'TEXTAREA' ? 'textarea' : 'input';
    questions.push({
      id: `q_${typeIndex}`,
      index: typeIndex,
      type: 'fill_in_the_blank',
      promptText:
        `Complete the sentence by typing the missing word(s): "${sentence}"` +
        (hintParts.length > 0 ? ` (${hintParts.join('; ')})` : ''),
      contextText: contextPieces.join('\n\n') || undefined,
      fields: [
        {
          id: `field_typein_${typeIndex}`,
          selector: getUniqueCssSelector(input),
          fieldType,
          name: input.getAttribute('name') || container.getAttribute('data-rcfid') || `typein_${typeIndex}`,
          currentValue: input.value || undefined,
          label: 'Typed answer',
        },
      ],
      metadata: { containerSelector: getUniqueCssSelector(container) },
    });
    typeIndex++;
  }

  // 2d. FIRST-CLASS MACMILLAN SENTENCE BUILDER (item-based): put words from a bank into a sentence.
  // The authored order (data-origindex) is the answer key and is never read.
  const builderContainers = Array.from(doc.querySelectorAll('[data-rcfinteraction="itemSentenceBuilder"]')).filter(
    (c) => !c.closest('.example') && !isClaimed(c)
  ) as HTMLElement[];
  let builderIndex = 1;
  for (const container of builderContainers) {
    const bankItems = Array.from(container.querySelectorAll('.wordBox li.dragItem, .wordBox li')) as HTMLElement[];
    if (bankItems.length < 2) continue;
    claim(container);
    const wordOf = (li: HTMLElement) => cleanText(li.getAttribute('data-originalvalue') || li.textContent);

    questions.push({
      id: `q_${builderIndex}`,
      index: builderIndex,
      type: 'sentence_builder',
      promptText:
        `Build a correct sentence or question from these words: ${bankItems.map(wordOf).join(' / ')}. ` +
        'Answer with the words you use, in order, separated by " || " (punctuation marks count as words).',
      contextText: itemContext(container),
      options: bankItems.map((li, i) => ({
        id: `opt_${builderIndex}_${i}`,
        label: wordOf(li),
        value: li.getAttribute('data-rcfid') || wordOf(li),
        elementSelector: getUniqueCssSelector(li),
      })),
      fields: [
        {
          id: `field_builder_${builderIndex}`,
          selector: getUniqueCssSelector(container),
          fieldType: 'input',
          name: container.getAttribute('data-rcfid') || `builder_${builderIndex}`,
          label: 'Sentence builder',
        },
      ],
      metadata: { containerSelector: getUniqueCssSelector(container) },
    });
    builderIndex++;
  }

  // 2e. FIRST-CLASS MACMILLAN DRAG & DROP / CLICK-AND-STICK (.clickAndStickable, .dragTarget)
  const fallbackWordBoxEl = doc.querySelector('.wordBox') as HTMLElement | null;

  // Find primary droppable gap spans (ignore duplicate dragTarget wrappers and examples)
  const GAP = '[data-rcfinteraction="complexDroppable"]';
  // The id of a gap is complexDroppable_3 on some activities and cd_3 on others: only its number matters
  const gapNumber = (node: Element) => (node.getAttribute('data-rcfid') || '').match(/(\d+)$/)?.[1] ?? '';
  const droppableGaps = Array.from(doc.querySelectorAll(GAP)).filter(
    (el) => !el.classList.contains('wordBox') && !el.closest('.example') && !isClaimed(el)
  ) as HTMLElement[];

  if (droppableGaps.length > 0) {
    let dIndex = 1;
    for (const gapEl of droppableGaps) {
      claim(gapEl);
      const wordBoxEl =
        (gapEl.closest('.itemBasedItem, .mm_interactive, .block')?.querySelector('.wordBox') as HTMLElement | null) ||
        fallbackWordBoxEl;
      const wordBankOptions = extractWordBankOptions(wordBoxEl);
      const parentSentence = (gapEl.closest('p, li, .sentence, .item, tr, div') as HTMLElement | null) || gapEl.parentElement || gapEl;
      const clone = parentSentence.cloneNode(true) as HTMLElement;
      // When one sentence holds several gaps, number them so each question is distinguishable
      const gapsInSentence = clone.querySelectorAll(GAP);
      // A passage that is sent as context numbers every gap, so the prompt must use the same numbers
      const passageEl = gapEl.closest('.mm_blockText, .mm_interactive') as HTMLElement | null;
      const hasPassage = !!passageEl && passageEl !== parentSentence;
      const isMultiGap = gapsInSentence.length > 1 || hasPassage;
      const currentGapNo = gapNumber(gapEl);
      if (isMultiGap) {
        gapsInSentence.forEach((g) => {
          g.replaceWith(clone.ownerDocument.createTextNode(` [BLANK ${gapNumber(g)}] `));
        });
      }
      clone.querySelectorAll('.dragTarget, .clickAndStickable, .complexDroppable, .wordBox, button, [style*="display: none"]').forEach((n) => {
        const placeholder = clone.ownerDocument.createTextNode(' [_____] ');
        n.replaceWith(placeholder);
      });
      let promptText = cleanText(clone.textContent) || `Gap #${dIndex}`;
      promptText = promptText.replace(/(\[\s*_____\s*\]\s*)+/g, '[_____] ').replace(/\s+([.,!?;:])/g, '$1');
      const sentenceText = promptText;
      if (isMultiGap && currentGapNo) {
        promptText += ` (Answer ONLY for [BLANK ${currentGapNo}])`;
      }

      // Whole passage (e.g. the full dialogue) as context, with every gap numbered
      let passageContext: string | undefined;
      const passage = gapEl.closest('.mm_blockText, .mm_interactive') as HTMLElement | null;
      if (passage && passage !== parentSentence) {
        const passageClone = passage.cloneNode(true) as HTMLElement;
        passageClone.querySelectorAll('.wordBox, button').forEach((n) => n.remove());
        passageClone.querySelectorAll(GAP).forEach((g) => {
          g.replaceWith(clone.ownerDocument.createTextNode(` [BLANK ${gapNumber(g)}] `));
        });
        passageContext = textByLines(passageClone) || undefined;
        // One paragraph holding every gap: the passage *is* the prompt, so sending it twice per question only wastes tokens
        if (passageContext?.replace(/\n/g, ' ') === sentenceText) passageContext = undefined;
      }
      const singleUse = !!wordBoxEl?.querySelector('[data-restrictcount="1"]');
      const contextText = [passageContext, singleUse ? '[Note: each word in the word bank can be used only once.]' : '']
        .filter(Boolean)
        .join('\n\n') || undefined;

      const fieldRef: FormFieldRef = {
        id: `field_drag_${dIndex}`,
        selector: getUniqueCssSelector(gapEl),
        fieldType: 'input',
        name: gapEl.id || `gap_${dIndex}`,
        label: `Gap ${dIndex}`,
      };

      questions.push({
        id: `q_${dIndex}`,
        index: dIndex,
        type: 'dropdown',
        promptText,
        contextText,
        options: wordBankOptions.length > 0 ? wordBankOptions : undefined,
        fields: [fieldRef],
        metadata: {
          containerSelector: getUniqueCssSelector(gapEl),
        },
      });
      dIndex++;
    }
  }

  const rawMatchedContainers = queryAllDeep(doc, containerSelectors.join(','));
  // Drop outer wrapper containers that contain a more specific matched container to prevent duplicate questions
  const matchedContainers = rawMatchedContainers.filter(
    (c) => !rawMatchedContainers.some((other) => other !== c && c.contains(other))
  );

  if (matchedContainers.length > 0) {
    let index = 1;
    for (const container of matchedContainers) {
      if (container.closest('.example')) continue;
      // Check if container has multiple unclaimed inputs (e.g. blog post gap-fill with 8 blanks)
      const innerInputs = (Array.from(
        container.querySelectorAll('input:not([type="hidden"]):not([type="submit"]):not([type="button"]):not([type="reset"]), select, textarea')
      ) as HTMLElement[]).filter((i) => !isMediaControl(i) && !isClaimed(i) && !i.closest('.example'));

      if (innerInputs.length === 0) continue;

      const isRadioGroup = innerInputs.every((i) => i.tagName === 'INPUT' && (i as HTMLInputElement).type === 'radio');
      const isCheckboxGroup = innerInputs.every((i) => i.tagName === 'INPUT' && (i as HTMLInputElement).type === 'checkbox');

      if (innerInputs.length > 1 && !isRadioGroup && !isCheckboxGroup) {
        const containerCloneForCtx = container.cloneNode(true) as HTMLElement;
        containerCloneForCtx
          .querySelectorAll('button, a.okButton, a.cancelButton, .locating_popup, .textControls, .feedback, .dev-feedback, [style*="display: none"]')
          .forEach((n) => n.remove());

        for (const inputEl of innerInputs) {
          claim(inputEl);
          const parentSentence = (inputEl.closest('p, li, .sentence, .item, tr, div') as HTMLElement | null) || container;
          const inputsInSentence = innerInputs.filter((i) => parentSentence.contains(i));
          const isMultiInSentence = inputsInSentence.length > 1;
          const mySentenceIdx = inputsInSentence.indexOf(inputEl) + 1;

          const clone = parentSentence.cloneNode(true) as HTMLElement;
          if (isMultiInSentence) {
            const origAll = Array.from(parentSentence.querySelectorAll('*'));
            const cloneAll = Array.from(clone.querySelectorAll('*'));
            for (let i = origAll.length - 1; i >= 0; i--) {
              const pos = inputsInSentence.indexOf(origAll[i] as HTMLElement);
              if (pos !== -1 && cloneAll[i]?.parentNode) {
                cloneAll[i].replaceWith(clone.ownerDocument.createTextNode(` [BLANK ${pos + 1}] `));
              }
            }
          }

          // Replace remaining inputs, selects, dropdown wrappers with blank placeholder [_____] in the prompt
          clone.querySelectorAll('.ui-selectmenu-button, .ui-selectmenu-menu, .dropDown, select, input, textarea, .markable').forEach((n) => {
            const placeholder = clone.ownerDocument.createTextNode(' [_____] ');
            n.replaceWith(placeholder);
          });
          clone.querySelectorAll(
            'button, a.okButton, a.cancelButton, .locating_popup, .textControls, .options, [style*="display: none"]'
          ).forEach((n) => n.remove());

          let promptText = cleanText(clone.textContent) || `Sentence #${index}`;
          promptText = promptText.replace(/(\[\s*_____\s*\]\s*)+/g, '[_____] ').replace(/\s+([.,!?;:])/g, '$1');
          if (isMultiInSentence) {
            promptText += ` (Answer ONLY for [BLANK ${mySentenceIdx}])`;
          }

          let options: AnswerOption[] | undefined = undefined;
          let fieldType: FormFieldRef['fieldType'] = 'input';
          let qType: Question['type'] = 'fill_in_the_blank';

          const tag = (inputEl.tagName || '').toUpperCase();
          if (tag === 'SELECT') {
            fieldType = 'select';
            qType = 'dropdown';
            const selectEl = inputEl as HTMLSelectElement;
            const validOptions = Array.from(selectEl.options).filter(
              (o) => o.text && o.text.trim().length > 0 && !(o.value === '' && /^-*\s*select/i.test(o.text.trim())) && !o.text.includes('---')
            );
            if (validOptions.length > 0) {
              options = validOptions.map((opt, optIdx) => ({
                id: `opt_${index}_${optIdx}`,
                label: cleanText(opt.text),
                value: opt.value || cleanText(opt.text),
              }));
            }
          } else if (tag === 'TEXTAREA') {
            fieldType = 'textarea';
          }

          const fieldRef: FormFieldRef = {
            id: `field_${index}`,
            selector: getUniqueCssSelector(inputEl),
            fieldType,
            name: inputEl.getAttribute('name') || undefined,
            placeholder: inputEl.getAttribute('placeholder') || undefined,
            currentValue: (inputEl as HTMLInputElement).value || undefined,
            label: findLabelForElement(inputEl),
          };

          questions.push({
            id: `q_${index}`,
            index,
            type: qType,
            promptText,
            options,
            fields: [fieldRef],
            metadata: {
              containerSelector: getUniqueCssSelector(parentSentence),
            },
          });
          index++;
        }
      } else {
        innerInputs.forEach((i) => claim(i));
        const q = parseContainerIntoQuestion(container, index, doc, innerInputs);
        if (q && (q.fields.length > 0 || (q.options && q.options.length > 0))) {
          questions.push(q);
          index++;
        }
      }
    }
  }

  // Fallback: If no recognized containers were found, scan all interactive form elements directly
  if (questions.length === 0) {
    const interactiveElements = queryAllDeep(
      doc,
      'input:not([type="hidden"]):not([type="submit"]):not([type="button"]):not([type="reset"]), select, textarea, [contenteditable="true"], [role="textbox"], [role="radio"], [role="checkbox"], [class*="blank-input"], [class*="gap-input"]'
    ).filter((el) => !isMediaControl(el) && !isClaimed(el) && !el.closest('.example'));

    // Group radio buttons and checkboxes by name
    const radioGroups = new Map<string, HTMLElement[]>();
    const checkboxGroups = new Map<string, HTMLElement[]>();
    const standaloneFields: HTMLElement[] = [];

    for (const el of interactiveElements) {
      if ((el.tagName === 'INPUT' && (el as HTMLInputElement).type === 'radio') || el.getAttribute('role') === 'radio') {
        const name = (el as HTMLInputElement).name || el.getAttribute('data-group') || 'unnamed_radio';
        if (!radioGroups.has(name)) radioGroups.set(name, []);
        radioGroups.get(name)!.push(el);
      } else if ((el.tagName === 'INPUT' && (el as HTMLInputElement).type === 'checkbox') || el.getAttribute('role') === 'checkbox') {
        const name = (el as HTMLInputElement).name || el.getAttribute('data-group') || 'unnamed_checkbox';
        if (!checkboxGroups.has(name)) checkboxGroups.set(name, []);
        checkboxGroups.get(name)!.push(el);
      } else {
        standaloneFields.push(el);
      }
    }

    let index = 1;

    // Process radio groups (Multiple Choice / True-False)
    for (const [name, radios] of radioGroups.entries()) {
      const firstRadio = radios[0];
      const parentBlock = (firstRadio.closest('form, fieldset, div, section') as HTMLElement | null) || doc.body;
      const promptText = findPromptForElements(radios, parentBlock);

      const options: AnswerOption[] = radios.map((r, i) => {
        const optLabel = findLabelForElement(r) || (r as HTMLInputElement).value || `Option ${i + 1}`;
        return {
          id: `opt_${index}_${i}`,
          label: optLabel,
          value: (r as HTMLInputElement).value || optLabel,
          elementSelector: getUniqueCssSelector(r),
        };
      });

      const fields: FormFieldRef[] = radios.map((r, i) => ({
        id: `field_${index}_${i}`,
        selector: getUniqueCssSelector(r),
        fieldType: 'radio',
        name,
        currentValue: (r as HTMLInputElement).checked ? (r as HTMLInputElement).value : undefined,
        label: options[i]?.label,
      }));

      const type = classifyQuestionType(fields, options, promptText);

      questions.push({
        id: `q_${index}`,
        index,
        type,
        promptText: promptText || `Question ${index}`,
        options,
        fields,
      });
      index++;
    }

    // Process checkbox groups (Multiple Select)
    for (const [name, checkboxes] of checkboxGroups.entries()) {
      const firstBox = checkboxes[0];
      const parentBlock = (firstBox.closest('form, fieldset, div, section') as HTMLElement | null) || doc.body;
      const promptText = findPromptForElements(checkboxes, parentBlock);

      const options: AnswerOption[] = checkboxes.map((cb, i) => {
        const optLabel = findLabelForElement(cb) || (cb as HTMLInputElement).value || `Option ${i + 1}`;
        return {
          id: `opt_${index}_${i}`,
          label: optLabel,
          value: (cb as HTMLInputElement).value || optLabel,
          elementSelector: getUniqueCssSelector(cb),
        };
      });

      const fields: FormFieldRef[] = checkboxes.map((cb, i) => ({
        id: `field_${index}_${i}`,
        selector: getUniqueCssSelector(cb),
        fieldType: 'checkbox',
        name,
        currentValue: (cb as HTMLInputElement).checked ? (cb as HTMLInputElement).value : undefined,
        label: options[i]?.label,
      }));

      questions.push({
        id: `q_${index}`,
        index,
        type: 'multiple_select',
        promptText: promptText || `Question ${index}`,
        options,
        fields,
      });
      index++;
    }

    // Process standalone inputs / selects / textareas
    for (const el of standaloneFields) {
      const tag = (el.tagName || '').toUpperCase();
      const fieldType =
        tag === 'SELECT'
          ? 'select'
          : tag === 'TEXTAREA'
          ? 'textarea'
          : 'input';

      const label = findLabelForElement(el);
      const parentBlock = (el.closest('p, li, div, section') as HTMLElement | null) || doc.body;
      const prompt = findPromptForElements([el], parentBlock) || label || `Question ${index}`;

      let options: AnswerOption[] | undefined;
      if (tag === 'SELECT') {
        const selectEl = el as HTMLSelectElement;
        options = Array.from(selectEl.options)
          .filter((opt) => opt.text && opt.text.trim().length > 0 && !(opt.value === '' && /^-*\s*select/i.test(opt.text.trim())) && !opt.text.includes('---'))
          .map((opt, i) => ({
            id: `opt_${index}_${i}`,
            label: cleanText(opt.text),
            value: opt.value || cleanText(opt.text),
          }));
      }

      const fieldRef: FormFieldRef = {
        id: `field_${index}`,
        selector: getUniqueCssSelector(el),
        fieldType,
        name: el.getAttribute('name') || undefined,
        placeholder: el.getAttribute('placeholder') || undefined,
        currentValue: (el as HTMLInputElement).value || undefined,
        label,
      };

      const type = classifyQuestionType([fieldRef], options, prompt);

      questions.push({
        id: `q_${index}`,
        index,
        type,
        promptText: prompt,
        options,
        fields: [fieldRef],
      });
      index++;
    }
  }

  } catch (err) {
    // Keep whatever was extracted before the failure instead of reporting an empty page
    lastScannerError = (err as Error).stack || String(err);
    console.warn('[StudyPilot] Scanner block failed, returning partial results:', err);
  }

  // Blocks run one kind after the other, but learners (and the panel) expect the page's own order
  const elementOf = (q: Question) => {
    const sel = q.fields[0]?.selector;
    if (!sel) return null;
    try {
      const direct = doc.querySelector(sel);
      if (direct) return direct;
    } catch {
      return null;
    }
    return queryAllDeep(doc, sel)[0] ?? null;
  };
  const located = questions.map((q) => ({ q, el: elementOf(q) }));
  if (located.length > 1 && located.every((entry) => entry.el)) {
    located.sort((a, b) => (a.el === b.el ? 0 : a.el!.compareDocumentPosition(b.el!) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
    questions.splice(0, questions.length, ...located.map((entry) => entry.q));
  }

  // Each block numbers its questions from 1, so a page that mixes kinds of question would repeat ids (q_1 twice)
  // and the AI's answers could not be told apart. Keep ids unique; `index` stays the per-kind number the filler relies on.
  const seenIds = new Set<string>();
  for (const q of questions) {
    let id = q.id;
    for (let n = 2; seenIds.has(id); n++) id = `${q.id}_${n}`;
    q.id = id;
    seenIds.add(id);
  }

  const glossaryText = findGlossaryData(doc);
  const readingText = findReadingText(doc);
  const rubricText = cleanText(doc.querySelector('.rubric, .rubricBody')?.textContent);

  // Annotate all questions with listening context and glossary definitions if present
  for (const q of questions) {
    const contextParts: string[] = [];
    if (q.contextText) contextParts.push(q.contextText);

    if (listeningData.isListening || listeningData.transcript || listeningData.audioUrl) {
      q.metadata = {
        ...q.metadata,
        isListening: listeningData.isListening,
        audioUrl: listeningData.audioUrl,
        audioTranscript: listeningData.transcript,
      };
      if (listeningData.transcript) {
        contextParts.push(`[Audio Transcript / Tapescript]:\n${listeningData.transcript}`);
      } else if (listeningData.isListening) {
        contextParts.push(`[Note: Listening exercise. Audio: ${listeningData.audioUrl || 'in player'}]`);
      }
    }

    // The activity's task description ("Choose...", "What is the writer's answer to each question?") makes short
    // questions answerable. Identical for every question, so the prompt builder sends it once.
    if (rubricText && !contextParts.some((part) => part.includes(rubricText))) {
      contextParts.unshift(`[Instructions]: ${rubricText}`);
    }

    if (readingText && !contextParts.some((part) => part.includes(readingText.slice(0, 80)))) {
      contextParts.push(`[Reading text]:\n${readingText}`);
    }

    if (glossaryText) {
      contextParts.push(`[Glossary / Vocabulary Notes]:\n${glossaryText}`);
    }

    if (contextParts.length > 0) {
      q.contextText = contextParts.join('\n\n');
    }
  }

  return questions;
}

function parseContainerIntoQuestion(
  container: HTMLElement,
  index: number,
  _doc: Document,
  preFilteredInputs?: HTMLElement[]
): Question | null {
  const inputs =
    preFilteredInputs ??
    (Array.from(
      container.querySelectorAll('input:not([type="hidden"]):not([type="submit"]):not([type="button"]):not([type="reset"]), select, textarea')
    ) as HTMLElement[]).filter((i) => !isMediaControl(i));

  const fields: FormFieldRef[] = [];
  const options: AnswerOption[] = [];

  // Check if inputs are radio or checkbox groups
  const isRadioGroup = inputs.length > 0 && inputs.every((i) => i.tagName === 'INPUT' && (i as HTMLInputElement).type === 'radio');
  const isCheckboxGroup = inputs.length > 0 && inputs.every((i) => i.tagName === 'INPUT' && (i as HTMLInputElement).type === 'checkbox');

  // Build prompt: combine title/heading and sentence text, keeping [_____] placeholders where inline inputs live
  const titleEl = container.querySelector('.question-title, .prompt, .question-text, .exercise-prompt, legend, h3, h4, .title');
  const sentenceEl = container.querySelector('.blank-sentence, p');
  const formatPromptNode = (node: Element, keepBlanks: boolean): string => {
    const clone = node.cloneNode(true) as HTMLElement;
    clone.querySelectorAll('button, a.okButton, a.cancelButton, .locating_popup, .textControls, .options, .radio-group, [style*="display: none"]').forEach((n) => n.remove());
    if (keepBlanks) {
      clone.querySelectorAll('input, select, textarea').forEach((n) => {
        n.replaceWith(clone.ownerDocument.createTextNode(' [_____] '));
      });
    } else {
      clone.querySelectorAll('input, select, textarea').forEach((n) => n.remove());
    }
    return cleanText(clone.textContent).replace(/(\[\s*_____\s*\]\s*)+/g, '[_____] ').replace(/\s+([.,!?;:])/g, '$1');
  };

  const keepInlineBlanks = !isRadioGroup && !isCheckboxGroup;
  const promptParts: string[] = [];
  if (titleEl) {
    const t = formatPromptNode(titleEl, keepInlineBlanks);
    if (t) promptParts.push(t);
  }
  if (sentenceEl && sentenceEl !== titleEl && (!titleEl || !titleEl.contains(sentenceEl))) {
    const s = formatPromptNode(sentenceEl, keepInlineBlanks);
    if (s && !promptParts.includes(s)) promptParts.push(s);
  }
  const promptText = promptParts.length > 0 ? promptParts.join(' — ') : formatPromptNode(container, keepInlineBlanks);

  if (isRadioGroup || isCheckboxGroup) {
    inputs.forEach((r, i) => {
      const choiceInput = r as HTMLInputElement;
      const optLabel = findLabelForElement(r) || choiceInput.value || `Choice ${i + 1}`;
      options.push({
        id: `opt_${index}_${i}`,
        label: optLabel,
        value: choiceInput.value || optLabel,
        elementSelector: getUniqueCssSelector(r),
      });
      fields.push({
        id: `field_${index}_${i}`,
        selector: getUniqueCssSelector(r),
        fieldType: isCheckboxGroup ? 'checkbox' : 'radio',
        name: choiceInput.name,
        currentValue: choiceInput.checked ? choiceInput.value : undefined,
        label: optLabel,
      });
    });
  } else {
    inputs.forEach((inputEl, i) => {
      const tag = (inputEl.tagName || '').toUpperCase();
      const fieldType =
        tag === 'SELECT'
          ? 'select'
          : tag === 'TEXTAREA'
          ? 'textarea'
          : 'input';

      if (tag === 'SELECT') {
        const selectEl = inputEl as HTMLSelectElement;
        Array.from(selectEl.options).forEach((opt, optIdx) => {
          if (opt.text && opt.text.trim() && !(opt.value === '' && /^-*\s*select/i.test(opt.text.trim())) && !opt.text.includes('---')) {
            options.push({
              id: `opt_${index}_${optIdx}`,
              label: cleanText(opt.text),
              value: opt.value || cleanText(opt.text),
            });
          }
        });
      }

      fields.push({
        id: `field_${index}_${i}`,
        selector: getUniqueCssSelector(inputEl),
        fieldType,
        name: inputEl.getAttribute('name') || undefined,
        placeholder: inputEl.getAttribute('placeholder') || undefined,
        currentValue: (inputEl as HTMLInputElement).value || undefined,
        label: findLabelForElement(inputEl),
      });
    });
  }

  const type = classifyQuestionType(fields, options.length > 0 ? options : undefined, promptText);

  return {
    id: `q_${index}`,
    index,
    type,
    promptText: promptText || `Exercise Question ${index}`,
    options: options.length > 0 ? options : undefined,
    fields,
    metadata: {
      containerSelector: getUniqueCssSelector(container),
    },
  };
}

function findPromptForElements(elements: HTMLElement[], parentBlock: HTMLElement): string {
  // Try finding header, legend, or preceding paragraph in parent block
  const heading = parentBlock.querySelector('legend, h1, h2, h3, h4, h5, p.prompt, .question-text');
  if (heading) {
    const clone = heading.cloneNode(true) as HTMLElement;
    clone.querySelectorAll('.locating_popup, .textControls, button, a.okButton, a.cancelButton, input').forEach((n) => n.remove());
    return cleanText(clone.textContent);
  }

  // Look for preceding sibling text node or element before the first element
  const first = elements[0];
  let prev = first.previousElementSibling;
  while (prev) {
    if (['P', 'SPAN', 'DIV', 'LABEL'].includes(prev.tagName)) {
      const clone = prev.cloneNode(true) as HTMLElement;
      clone.querySelectorAll('.locating_popup, .textControls, button, a.okButton, a.cancelButton, input').forEach((n) => n.remove());
      const txt = cleanText(clone.textContent);
      if (txt.length > 3) return txt;
    }
    prev = prev.previousElementSibling;
  }

  const clone = parentBlock.cloneNode(true) as HTMLElement;
  clone.querySelectorAll('.locating_popup, .textControls, button, a.okButton, a.cancelButton, input').forEach((n) => n.remove());
  return cleanText(clone.textContent?.slice(0, 150));
}
