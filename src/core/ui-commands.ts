import { Progress, Session, fillStep, runAutoPilot, scanStep, solveStep } from './autopilot';
import { SeriesControl, SeriesDeps, runSeries } from './series';
import { AIProviderId } from '../types/ai';

/** Messages the in-page panel sends to the background over a port. */
export type UiCommand =
  | { cmd: 'autopilot' }
  | { cmd: 'scan' }
  | { cmd: 'solve'; session: Session }
  | { cmd: 'fill'; session: Session }
  | { cmd: 'retry_failed'; session: Session; failedIds: string[] }
  | { cmd: 'save_key'; apiKey: string; providerId?: AIProviderId }
  | { cmd: 'series'; max: number; delaySeconds: number }
  | { cmd: 'stop' };

/** Messages the background sends back: any number of progress updates, then exactly one result. */
export type UiMessage =
  | { type: 'progress'; progress: Progress }
  | { type: 'result'; session: Session | null };

/** Runs one panel command and streams its progress. The session travels with the panel, so the worker stays stateless. */
export async function handleUiCommand(
  deps: SeriesDeps,
  tabId: number,
  command: UiCommand,
  send: (message: UiMessage) => void,
  control: SeriesControl = { stopped: false }
): Promise<void> {
  const report = (progress: Progress) => send({ type: 'progress', progress });

  try {
    switch (command.cmd) {
      case 'stop': {
        control.stopped = true;
        return;
      }
      case 'series': {
        const max = Math.min(100, Math.max(1, Math.floor(Number(command.max) || 1)));
        const delaySeconds = Math.min(120, Math.max(1, Number(command.delaySeconds) || 5));
        control.stopped = false;
        await runSeries(deps, tabId, { max, delaySeconds }, report, control);
        send({ type: 'result', session: null });
        return;
      }
      case 'autopilot': {
        send({ type: 'result', session: await runAutoPilot(deps, tabId, report) });
        return;
      }
      case 'scan': {
        send({ type: 'result', session: await scanStep(deps, tabId, report) });
        return;
      }
      case 'solve': {
        await solveStep(deps, command.session, report);
        send({ type: 'result', session: command.session });
        return;
      }
      case 'fill': {
        if (!command.session.questions.length) {
          report({ stage: 'error', text: 'Scan the questions first.' });
        } else {
          await fillStep(deps, tabId, command.session, report);
        }
        send({ type: 'result', session: command.session });
        return;
      }
      case 'retry_failed': {
        if (!command.session.questions.length || !command.failedIds.length) {
          report({ stage: 'error', text: 'No failed questions to retry.' });
        } else {
          await fillStep(deps, tabId, command.session, report, new Set(command.failedIds));
        }
        send({ type: 'result', session: command.session });
        return;
      }
      case 'save_key': {
        const trimmed = (command.apiKey || '').trim();
        if (!trimmed) {
          report({ stage: 'error', text: 'Please paste a valid API key.', needsApiKey: true });
          send({ type: 'result', session: null });
          return;
        }
        const settings = await deps.loadSettings();
        const providerId = command.providerId || settings.selectedProvider;
        const updated = {
          ...settings,
          selectedProvider: providerId,
          apiKeys: { ...settings.apiKeys, [providerId]: trimmed },
        };
        if (deps.saveSettings) {
          await deps.saveSettings(updated);
        }
        // Immediately run autopilot so the user gets answers in one click after pasting their key
        send({ type: 'result', session: await runAutoPilot(deps, tabId, report) });
        return;
      }
    }
  } catch (err) {
    report({ stage: 'error', text: `Unexpected error: ${(err as Error).message}` });
    send({ type: 'result', session: 'session' in command ? command.session : null });
  }
}

