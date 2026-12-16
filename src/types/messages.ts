import { Question } from './question';
import { PlatformDetectionResult } from './platform';

export type ActionType =
  | 'DETECT_PLATFORM'
  | 'SCAN_QUESTIONS'
  | 'FILL_APPROVED_ANSWER'
  | 'HIGHLIGHT_FIELD'
  | 'PING_CONTENT_SCRIPT'
  | 'SYNC_RCF_SELECT'
  | 'INSPECT_PAGE'
  | 'SNAPSHOT_PAGE'
  | 'CLICK_NEXT'
  | 'GET_ACTIVITY_ID'
  | 'TRIGGER_QUICK_SOLVE'
  | 'START_PICK_NEXT_BUTTON'
  | 'SAVE_NEXT_SELECTOR';

export interface BaseMessage {
  action: ActionType;
}

export interface DetectPlatformMessage extends BaseMessage {
  action: 'DETECT_PLATFORM';
}

export interface ScanQuestionsMessage extends BaseMessage {
  action: 'SCAN_QUESTIONS';
}

export interface FillApprovedAnswerMessage extends BaseMessage {
  action: 'FILL_APPROVED_ANSWER';
  question: Question;
  answer: string;
}

export interface HighlightFieldMessage extends BaseMessage {
  action: 'HIGHLIGHT_FIELD';
  selector: string;
}

export interface PingMessage extends BaseMessage {
  action: 'PING_CONTENT_SCRIPT';
}

export interface InspectPageMessage extends BaseMessage {
  action: 'INSPECT_PAGE';
}

export interface SnapshotPageMessage extends BaseMessage {
  action: 'SNAPSHOT_PAGE';
}

export interface ClickNextMessage extends BaseMessage {
  action: 'CLICK_NEXT';
  /** Optional CSS selector of the Next button (a setting), used instead of the built-in search. */
  selector?: string;
}

export interface GetActivityIdMessage extends BaseMessage {
  action: 'GET_ACTIVITY_ID';
}

export interface TriggerQuickSolveMessage extends BaseMessage {
  action: 'TRIGGER_QUICK_SOLVE';
}

export interface StartPickNextButtonMessage extends BaseMessage {
  action: 'START_PICK_NEXT_BUTTON';
}

export interface SaveNextSelectorMessage extends BaseMessage {
  action: 'SAVE_NEXT_SELECTOR';
  selector: string;
}

export type ExtensionRequestMessage =
  | DetectPlatformMessage
  | ScanQuestionsMessage
  | FillApprovedAnswerMessage
  | HighlightFieldMessage
  | PingMessage
  | InspectPageMessage
  | SnapshotPageMessage
  | ClickNextMessage
  | GetActivityIdMessage
  | TriggerQuickSolveMessage
  | StartPickNextButtonMessage;

export interface DetectPlatformResponse {
  success: boolean;
  data?: PlatformDetectionResult;
  error?: string;
}

export interface ScanQuestionsResponse {
  success: boolean;
  questions?: Question[];
  platform?: PlatformDetectionResult;
  error?: string;
}

export interface FillApprovedAnswerResponse {
  success: boolean;
  filled: boolean;
  error?: string;
}

/** Content script -> background: run Macmillan's customRcfSelectMenu.refresh() in the page's MAIN world. */
export interface SyncRcfSelectMessage extends BaseMessage {
  action: 'SYNC_RCF_SELECT';
  selectId: string;
  /** Option index to select through the widget so Macmillan's change handlers fire. */
  index?: number;
}
