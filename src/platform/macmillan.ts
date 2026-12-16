import { PlatformAdapter, PlatformId } from '../types/platform';
import { Question } from '../types/question';
import { extractQuestionsFromGenericDOM, revealTranscriptIfNeeded } from '../extractor/dom-scanner';
import { fillFormField } from '../filler/form-filler';

/**
 * Macmillan Education Everywhere / Language Hub Adapter
 * 
 * NOTE ON MACMILLAN REAL-PAGE TESTING:
 * Macmillan uses dynamic client-side rendering (SPA / Angular / React / Vue)
 * and sometimes embedded iframes for interactive courseware activities.
 * 
 * Known domain patterns:
 * - *.macmillaneducationeverywhere.com
 * - *.languagehub.macmillaneducation.com
 * - *.macmillanenglish.com
 * 
 * Marked integration points below show where exact proprietary selectors
 * can be plugged in once inspected on a live student session.
 */
export class MacmillanPlatformAdapter implements PlatformAdapter {
  readonly id: PlatformId = 'macmillan';
  readonly name = 'Macmillan Education / Language Hub';

  isPlatformPage(url: string, _doc: Document): boolean {
    try {
      const parsedUrl = new URL(url);
      const host = parsedUrl.hostname.toLowerCase();
      return (
        host === 'macmillaneducationeverywhere.com' ||
        host.endsWith('.macmillaneducationeverywhere.com') ||
        host === 'macmillaneducation.com' ||
        host.endsWith('.macmillaneducation.com') ||
        host === 'macmillanenglish.com' ||
        host.endsWith('.macmillanenglish.com') ||
        host === 'macmillan.localhost' ||
        host.endsWith('.macmillan.localhost')
      );
    } catch {
      return false;
    }
  }

  detectExercise(doc: Document): boolean {
    /* -------------------------------------------------------------
     * [INTEGRATION POINT 1: Real-page Macmillan Exercise Selectors]
     * Macmillan Language Hub typically loads activities into content panes
     * like .activity-container, .exercise-view, .activity-body, or an iframe.
     * ------------------------------------------------------------- */
    const macmillanSpecificSelectors = [
      '[data-activity-id]',
      '.activity-container',
      '.exercise-container',
      '.activity-player',
      '.activity-content',
      '.question-container',
      'iframe[src*="activity"]',
      'iframe[src*="exercise"]',
    ];

    for (const selector of macmillanSpecificSelectors) {
      if (doc.querySelector(selector)) {
        return true;
      }
    }

    // Fallback: Check if page has interactive form elements inside main content
    const inputs = doc.querySelectorAll('input:not([type="hidden"]), select, textarea');
    return inputs.length > 0;
  }

  async extractQuestions(doc: Document): Promise<Question[]> {
    /* -------------------------------------------------------------
     * [INTEGRATION POINT 2: Macmillan Nested Activity Frames / Shadow DOM]
     * If Macmillan embeds the activity within a same-origin iframe:
     * ------------------------------------------------------------- */
    const allIframes = Array.from(doc.querySelectorAll('iframe')) as HTMLIFrameElement[];
    let bestIframeQuestions: Question[] = [];
    let bestIframeHasRcf = false;
    for (const iframe of allIframes) {
      try {
        if (iframe.contentDocument && iframe.contentDocument.body) {
          const iframeDoc = iframe.contentDocument;
          const hasRcf = !!iframeDoc.querySelector('[data-rcfinteraction], .dev-rcf-content');
          const preloadedTranscript = await revealTranscriptIfNeeded(iframeDoc);
          const iframeQuestions = extractQuestionsFromGenericDOM(iframeDoc, { preloadedTranscript });
          if (iframeQuestions.length > 0) {
            const isBetter =
              (hasRcf && !bestIframeHasRcf) ||
              (hasRcf === bestIframeHasRcf && iframeQuestions.length > bestIframeQuestions.length);
            if (isBetter) {
              bestIframeQuestions = iframeQuestions;
              bestIframeHasRcf = hasRcf;
            }
          }
        }
      } catch (err) {
        console.warn('[StudyPilot] Could not read iframe contentDocument:', err);
      }
    }
    if (bestIframeQuestions.length > 0) {
      return bestIframeQuestions.map((q) => ({
        ...q,
        metadata: {
          ...q.metadata,
          platformSpecificId: `macmillan_${q.id}`,
          isInsideIframe: true,
        },
      }));
    }

    /* -------------------------------------------------------------
     * [INTEGRATION POINT 3: Macmillan Proprietary Question Layout]
     * Language Hub frequently uses custom clickable word chips or
     * text inputs with class names such as .gap-fill, .blank-input.
     * Here we delegate to the robust DOM extractor and annotate with
     * Macmillan platform metadata.
     * ------------------------------------------------------------- */
    const preloadedTranscript = await revealTranscriptIfNeeded(doc);
    const questions = extractQuestionsFromGenericDOM(doc, { preloadedTranscript });

    return questions.map((q) => ({
      ...q,
      metadata: {
        ...q.metadata,
        platformSpecificId: `macmillan_${q.id}`,
      },
    }));
  }

  async fillAnswer(doc: Document, question: Question, answer: string): Promise<{ success: boolean; error?: string }> {
    console.log('[StudyPilot] MacmillanAdapter fillAnswer for Q#' + question.index, question, answer);
    let result = await fillFormField(doc, question, answer);
    
    // If not found in top document, search inside child iframes
    if (!result.success) {
      const allIframes = Array.from(doc.querySelectorAll('iframe')) as HTMLIFrameElement[];
      for (const iframe of allIframes) {
        try {
          if (iframe.contentDocument && iframe.contentDocument.body) {
            result = await fillFormField(iframe.contentDocument, question, answer);
            if (result.success) {
              console.log('[StudyPilot] Filled successfully inside iframe:', iframe);
              break;
            }
          }
        } catch {}
      }
    }

    console.log('[StudyPilot] MacmillanAdapter fillAnswer result:', result);
    return result;
  }
}
