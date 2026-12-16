import { Question } from '../types/question';
import { AnswerSuggestion } from '../types/answer';
import { MULTI_ANSWER_SEPARATOR } from '../types/question';

export const AI_SYSTEM_PROMPT = `You are StudyPilot, an expert educational homework assistant.
Your goal is to solve academic exercises accurately and explain the reasoning step-by-step.

RULES:
1. Always analyze the question prompt, context, question type, and available options carefully.
2. For multiple choice or dropdown questions, the suggestion must exactly match one of the available options or option values.
3. For fill-in-the-blank questions (sentences containing [_____] or [BLANK N]):
   - Return ONLY the missing word or short phrase that goes into the requested blank.
   - NEVER return the full sentence.
   - If a base word/verb hint appears in parentheses right after the blank (e.g. "she [_____] (catch) the train"), return the correctly conjugated/inflected form (e.g. "caught").
   - If a given prefix or suffix is attached to the blank (e.g. "c[_____]" or a note says "Given prefix"), return ONLY the remaining missing letters — NEVER repeat the given prefix or suffix.
   - If the prompt asks for a specific [BLANK N], answer ONLY for that blank.
4. For sentence error correction questions ("Find and correct the error in... Incorrect word: ..."):
   - Return ONLY the single corrected word or short phrase that should replace the incorrect word.
   - NEVER return the full sentence.
   - Example: For sentence "I am not liking social networking sites." (incorrect word: "am not liking") -> "don't like".
   - Example: For sentence "I can see you check your phone again." (incorrect word: "check") -> "checking".
5. For listening and reading comprehension exercises:
   - When an audio transcript or tapescript is provided in the question context, read it thoroughly to find the exact spoken facts and answers.
   - For reading comprehension, a [Reading text] is provided in the context: answer strictly from what that text says,
     not from general knowledge or by guessing what a writer might think.
   - If no transcript is provided, use all available contextual cues, grammar, and vocabulary clues in the prompt and surrounding sentence to deduce the most accurate answer.
6. For true/false questions, output "True" or "False".
7. For multiple_select questions (several options can be ticked):
   - suggestedAnswer must list the exact text of EVERY correct option, separated by " || " (space, two pipes, space).
   - If selectCount is given, return exactly that many options.
   - Example: "Mark is happy. || Lucy is surprised. || Maria hopes he succeeds."
8. For ordering questions (put words in the correct order):
   - suggestedAnswer lists EVERY movable word exactly once, exactly as given (repeated words repeated), in the correct order,
     separated by " || " (space, two pipes, space). Fixed items named in the prompt are not part of the answer.
   - Example: "Would || you || mind || giving || me || a || hand"
9. For sentence_builder questions (build a sentence from a word bank):
   - suggestedAnswer lists the words to use, exactly as given, in the correct order, separated by " || ".
     Punctuation marks are words too. Use as many words as make a correct sentence; each word at most once.
   - Example: "we're || thinking || about || buying || a || new || car || ."
10. Return your response as a valid JSON object strictly matching this schema:
{
  "suggestions": [
    {
      "questionId": "string (matching the input question id)",
      "suggestedAnswer": "string (ONLY the missing word/phrase or chosen option to fill, NOT the full sentence)",
      "confidence": number (float between 0.0 and 1.0),
      "explanation": "string (concise 1-2 sentence explanation of why this answer is correct)"
    }
  ]
}
11. Do NOT include markdown code blocks around the JSON if the API supports raw JSON, or ensure the JSON is directly parseable.`;

export function buildQuestionsPrompt(questions: Question[]): string {
  // A reading text, transcript or full email is identical for every question of an activity. Send it once
  // instead of repeating it per question: far fewer tokens and a clearer prompt.
  const idsByContext = new Map<string, string[]>();
  for (const q of questions) {
    if (!q.contextText) continue;
    idsByContext.set(q.contextText, [...(idsByContext.get(q.contextText) ?? []), q.id]);
  }
  const shared = Array.from(idsByContext.entries()).filter(([, ids]) => ids.length > 1);
  const sharedTexts = new Set(shared.map(([text]) => text));

  const formattedQuestions = questions.map((q) => {
    return {
      questionId: q.id,
      index: q.index,
      type: q.type,
      promptText: q.promptText,
      context: q.contextText && !sharedTexts.has(q.contextText) ? q.contextText : null,
      options: q.options?.map((o) => ({ label: o.label, value: o.value })) || null,
      fieldsCount: q.fields.length,
      selectCount: q.metadata?.selectCount ?? null,
    };
  });

  const sharedBlock = shared
    .map(([text, ids]) => `[Shared context for questions ${ids.join(', ')}]\n${text}\n`)
    .join('\n');

  return `Please solve the following homework questions:\n\n${sharedBlock ? `${sharedBlock}\n` : ''}${JSON.stringify(formattedQuestions, null, 2)}`;
}

export function parseAndValidateAIResponse(
  rawText: string,
  expectedQuestions: Question[]
): AnswerSuggestion[] {
  let cleaned = rawText.trim();

  // Strip markdown code block fences if present
  if (cleaned.startsWith('```')) {
    cleaned = cleaned.replace(/^```[a-z]*\s*/i, '').replace(/\s*```$/i, '').trim();
  }

  let parsed: any;
  try {
    parsed = JSON.parse(cleaned);
  } catch (err) {
    // Attempt fallback: regex match for JSON object
    const match = cleaned.match(/\{[\s\S]*\}/);
    if (match) {
      try {
        parsed = JSON.parse(match[0]);
      } catch (fallbackErr) {
        throw new Error(`Failed to parse AI response as JSON: ${(fallbackErr as Error).message}`);
      }
    } else {
      throw new Error(`Failed to parse AI response as JSON: ${(err as Error).message}`);
    }
  }

  const rawList = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed?.suggestions)
    ? parsed.suggestions
    : parsed?.answers;

  if (!Array.isArray(rawList)) {
    throw new Error('AI response did not contain an array of suggestions.');
  }

  const validSuggestions: AnswerSuggestion[] = [];
  const seenQuestionIds = new Set<string>();
  const questionMap = new Map(expectedQuestions.map((q) => [q.id, q]));

  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue;
    const qId = String(item.questionId || item.id || '');
    if (!questionMap.has(qId) || seenQuestionIds.has(qId)) {
      continue;
    }

    const question = questionMap.get(qId)!;
    const rawAnswer = item.suggestedAnswer ?? item.answer ?? '';
    // Models sometimes return a JSON array for multiple_select instead of a delimited string
    const answerStr = (Array.isArray(rawAnswer) ? rawAnswer.map(String).join(MULTI_ANSWER_SEPARATOR) : String(rawAnswer)).trim();
    const confidenceNum =
      typeof item.confidence === 'number' && Number.isFinite(item.confidence)
        ? Math.max(0, Math.min(1, item.confidence))
        : 0.85;
    const explanationStr = String(item.explanation ?? 'No explanation provided.').trim();

    seenQuestionIds.add(qId);
    validSuggestions.push({
      questionId: qId,
      suggestedAnswer: answerStr,
      confidence: confidenceNum,
      explanation: explanationStr,
      fieldTargetSelector: question.fields[0]?.selector,
    });
  }

  // Ensure every question has at least a fallback suggestion if missing
  for (const q of expectedQuestions) {
    const existing = validSuggestions.find((s) => s.questionId === q.id);
    if (!existing) {
      validSuggestions.push({
        questionId: q.id,
        suggestedAnswer: '',
        confidence: 0,
        explanation: 'AI did not return a suggestion for this question.',
        fieldTargetSelector: q.fields[0]?.selector,
      });
    }
  }

  return validSuggestions;
}
