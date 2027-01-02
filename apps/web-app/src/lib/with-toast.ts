/**
 * withToast — client-side helper that wraps a Server Action call and
 * shows success / error toast notifications based on the result.
 *
 * Usage:
 *   const result = await withToast(
 *     () => deleteTaskAction(taskId, reservationSince, projectId),
 *     showToast,
 *     { successMsg: dict.common.toast.deleted },
 *   );
 *
 * The action must return { error?: string; changed?: boolean } or void.
 * `changed` means that nothing was done because the data changed meanwhile: `changedMsg` is shown.
 * If `successMsg` is undefined, no toast is shown on success (silent).
 * A rejected action is reported with `errorMsg`; without it, the rejection goes on.
 */

import { unstable_rethrow } from 'next/navigation';

import type { ToastVariant } from './toast-context';


type ActionResult = { error?: string; changed?: boolean } | void | undefined;


interface WithToastOptions {
  successMsg?: string;
  errorMsg?: string;
  changedMsg?: string;
}


type ShowToast = (message: string, variant?: ToastVariant) => void;


export async function withToast<T extends ActionResult>(
  action: () => Promise<T>,
  showToast: ShowToast,
  options: WithToastOptions = {},
): Promise<T> {

  let result: T;

  try {
    result = await action();
  } catch (e) {

    if (options.errorMsg === undefined) throw e;

    unstable_rethrow(e);
    showToast(options.errorMsg, 'error');

    return { error: options.errorMsg } as T;
  }

  const error =
    result !== null &&
    result !== undefined &&
    typeof result === 'object' &&
    'error' in result
      ? (result as { error?: string }).error
      : undefined;

  if (error) {
    showToast(options.errorMsg ?? error, 'error');
  } else if (result?.changed && options.changedMsg) {
    showToast(options.changedMsg, 'info');
  } else if (options.successMsg) {
    showToast(options.successMsg, 'success');
  }

  return result;
}
