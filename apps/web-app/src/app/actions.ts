'use server';

import { redirect } from 'next/navigation';
import { revalidatePath, revalidateTag } from 'next/cache';
import { cookies } from 'next/headers';
import {
  login, logout, register, updateTaskStatus, deleteTask,
  createTask, createPhase, createDecision, createMemoryEntry, createProject, deleteProject,
  archiveProjectForMe, unarchiveProjectForMe,
  listProjectRepositories, createProjectRepository, deleteProjectRepository,
  updateProject, uploadProjectThumbnail,
  createTaskLink, deleteTaskLink, refreshTaskLinks, validateSession,
  type RepositoryProvider, type TaskLinkRefresh,
} from '@/lib/api';
import { setToken, clearToken, getToken } from '@/lib/auth';
import { LOCALE_COOKIE, SUPPORTED_LOCALES, getDict, type Locale } from '@/lib/i18n';
import { taskLinkErrorMessage, taskLinkRefreshErrorMessage } from '@/lib/task-links';


function safePostLoginRedirect(inviteToken: string | null | undefined): string {

  if (inviteToken && /^[A-Za-z0-9_-]+$/.test(inviteToken)) {
    return `/invite/${inviteToken}`;
  }
  return '/dashboard';
}


export async function loginAction(
  _prev: { error?: string },
  formData: FormData,
): Promise<{ error?: string }> {

  const username = formData.get('username') as string;
  const password = formData.get('password') as string;
  const inviteToken = (formData.get('inviteToken') as string | null) ?? null;

  try {
    const { token } = await login(username, password);
    await setToken(token);
  } catch {
    return { error: 'Username o password non corretti.' };
  }

  redirect(safePostLoginRedirect(inviteToken));
}


export async function registerAction(
  _prev: { error?: string },
  formData: FormData,
): Promise<{ error?: string }> {

  const username = formData.get('username') as string;
  const displayName = formData.get('displayName') as string;
  const email = formData.get('email') as string;
  const password = formData.get('password') as string;
  const confirmPassword = formData.get('confirmPassword') as string;
  const seedDemoProject = formData.get('seedDemoProject') === 'on';
  const inviteToken = (formData.get('inviteToken') as string | null) ?? null;

  const cookieStore = await cookies();
  const demoLocale: 'it' | 'en' = cookieStore.get(LOCALE_COOKIE)?.value === 'en' ? 'en' : 'it';

  if (password !== confirmPassword) {
    return { error: 'Le password non coincidono.' };
  }

  try {
    const { token } = await register({ username, displayName, email, password, seedDemoProject, demoLocale });
    await setToken(token);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Registrazione fallita.';
    return { error: msg };
  }

  redirect(safePostLoginRedirect(inviteToken));
}


export async function logoutAction(): Promise<void> {

  const token = await getToken();

  if (token) {
    await logout(token).catch(() => null);
  }

  await clearToken();
  redirect('/login');
}


export async function updateTaskStatusAction(
  taskId: string,
  status: string,
  projectId: string,
): Promise<void> {

  const token = await getToken();

  if (!token) {
    redirect('/login');
  }

  await updateTaskStatus(token, taskId, status);
  revalidatePath(`/projects/${projectId}`);
}


export async function deleteTaskAction(
  taskId: string,
  projectId: string,
): Promise<{ error?: string }> {

  const token = await getToken();

  if (!token) {
    return { error: 'Not authenticated' };
  }

  try {
    await deleteTask(token, taskId);
  } catch (e) {
    return { error: (e as Error).message };
  }

  revalidatePath(`/projects/${projectId}`);
  return {};
}


export async function createTaskAction(
  projectId: string,
  data: { title: string; phaseId: string; priority?: string; description?: string },
): Promise<{ error?: string }> {

  const token = await getToken();

  if (!token) {
    return { error: 'Not authenticated' };
  }

  try {
    await createTask(token, { projectId, ...data });
  } catch (e) {
    return { error: (e as Error).message };
  }

  revalidatePath(`/projects/${projectId}`);
  return {};
}


export async function createPhaseAction(
  projectId: string,
  data: { title: string; description?: string; decisionId?: string },
): Promise<{ error?: string }> {

  const token = await getToken();

  if (!token) {
    return { error: 'Not authenticated' };
  }

  try {
    await createPhase(token, { projectId, ...data });
  } catch (e) {
    return { error: (e as Error).message };
  }

  revalidatePath(`/projects/${projectId}`);
  return {};
}


export async function createDecisionAction(
  projectId: string,
  data: { title: string; summary: string; rationale?: string; outcome?: string; status?: string; impactLevel?: string },
): Promise<{ error?: string }> {

  const token = await getToken();

  if (!token) {
    return { error: 'Not authenticated' };
  }

  try {
    await createDecision(token, { projectId, ...data });
  } catch (e) {
    return { error: (e as Error).message };
  }

  revalidatePath(`/projects/${projectId}`);
  return {};
}


export async function createMemoryEntryAction(
  projectId: string,
  data: { title: string; type: string; body?: string },
): Promise<{ error?: string }> {

  const token = await getToken();

  if (!token) {
    return { error: 'Not authenticated' };
  }

  try {
    await createMemoryEntry(token, { projectId, ...data });
  } catch (e) {
    return { error: (e as Error).message };
  }

  revalidatePath(`/projects/${projectId}`);
  return {};
}


export async function createProjectAction(
  data: { name: string; slug: string; description?: string; ownerTeamId: string },
): Promise<{ error?: string; id?: string }> {

  const token = await getToken();

  if (!token) {
    return { error: 'Not authenticated' };
  }

  let project;

  try {
    project = await createProject(token, { ...data, status: 'draft' });
  } catch (e) {
    return { error: (e as Error).message };
  }

  revalidatePath('/projects');
  revalidatePath('/dashboard');
  return { id: project.id };
}


export async function updateProjectAction(
  projectId: string,
  data: { name?: string; slug?: string; description?: string; homeUrl?: string; status?: string },
): Promise<{ error?: string }> {

  const token = await getToken();

  if (!token) {
    return { error: 'Not authenticated' };
  }

  try {
    await updateProject(token, projectId, data);
  } catch (e) {
    return { error: (e as Error).message };
  }

  revalidatePath('/dashboard');
  revalidatePath(`/projects/${projectId}`);
  return {};
}


export async function uploadProjectThumbnailAction(
  projectId: string,
  formData: FormData,
): Promise<{ error?: string; thumbnailUrl?: string }> {

  const token = await getToken();

  if (!token) {
    return { error: 'Not authenticated' };
  }

  const file = formData.get('file');

  if (!file || !(file instanceof File) || file.size === 0) {
    return { error: 'Missing file' };
  }

  try {
    const result = await uploadProjectThumbnail(token, projectId, file);
    revalidatePath('/dashboard');
    revalidatePath(`/projects/${projectId}`);
    return { thumbnailUrl: result.thumbnailUrl };
  } catch (e) {
    return { error: (e as Error).message };
  }
}


export async function setLocaleAction(locale: Locale): Promise<void> {

  if (!SUPPORTED_LOCALES.includes(locale)) return;

  const cookieStore = await cookies();
  cookieStore.set(LOCALE_COOKIE, locale, { path: '/', maxAge: 60 * 60 * 24 * 365 });
  revalidateTag('locale');
}


export async function deleteProjectAction(projectId: string): Promise<{ error?: string }> {

  const token = await getToken();

  if (!token) {
    return { error: 'Not authenticated' };
  }

  try {
    await deleteProject(token, projectId);
  } catch (e) {
    return { error: (e as Error).message };
  }

  revalidatePath('/dashboard');
  revalidatePath('/projects');
  redirect('/dashboard');
}


export async function archiveProjectAction(projectId: string): Promise<{ error?: string }> {

  const token = await getToken();

  if (!token) return { error: 'Not authenticated' };

  try {
    await archiveProjectForMe(token, projectId);
  } catch (e) {
    return { error: (e as Error).message };
  }

  revalidatePath('/dashboard');
  revalidatePath('/projects');
  revalidatePath('/settings');
  return {};
}


export async function unarchiveProjectAction(projectId: string): Promise<{ error?: string }> {

  const token = await getToken();

  if (!token) return { error: 'Not authenticated' };

  try {
    await unarchiveProjectForMe(token, projectId);
  } catch (e) {
    return { error: (e as Error).message };
  }

  revalidatePath('/dashboard');
  revalidatePath('/projects');
  revalidatePath('/settings');
  return {};
}


export async function deleteArchivedProjectAction(projectId: string): Promise<{ error?: string }> {

  const token = await getToken();

  if (!token) return { error: 'Not authenticated' };

  try {
    await deleteProject(token, projectId);
  } catch (e) {
    return { error: (e as Error).message };
  }

  revalidatePath('/dashboard');
  revalidatePath('/projects');
  revalidatePath('/settings');
  return {};
}


export async function listProjectRepositoriesAction(projectId: string) {

  const token = await getToken();

  if (!token) {
    return { error: 'Not authenticated', data: [] };
  }

  try {
    const data = await listProjectRepositories(token, projectId);
    return { data };
  } catch (e) {
    return { error: (e as Error).message, data: [] };
  }
}


export async function addProjectRepositoryAction(
  projectId: string,
  data: { provider: RepositoryProvider; repoUrl: string; name?: string; defaultBranch?: string },
): Promise<{ error?: string; id?: string }> {

  const token = await getToken();

  if (!token) {
    return { error: 'Not authenticated' };
  }

  try {
    const repo = await createProjectRepository(token, projectId, data);
    revalidatePath(`/projects/${projectId}`);
    return { id: repo.id };
  } catch (e) {
    return { error: (e as Error).message };
  }
}


export async function removeProjectRepositoryAction(
  projectId: string,
  repoId: string,
): Promise<{ error?: string }> {

  const token = await getToken();

  if (!token) {
    return { error: 'Not authenticated' };
  }

  try {
    await deleteProjectRepository(token, projectId, repoId);
    revalidatePath(`/projects/${projectId}`);
    return {};
  } catch (e) {
    return { error: (e as Error).message };
  }
}


export async function createTaskLinkAction(
  projectId: string,
  taskId: string,
  data: { repositoryId: string; kind: 'issue' | 'pull_request'; number: number },
): Promise<{ error?: string }> {

  const dict = await getDict();
  const token = await getToken();

  if (!token) return { error: taskLinkErrorMessage(dict, 401) };

  const res = await createTaskLink(token, projectId, taskId, data);

  // 404 and 409: somebody else changed the links, so the shown list is old.
  if (res.ok || res.status === 404 || res.status === 409) revalidatePath(`/projects/${projectId}`);

  return res.ok ? {} : { error: taskLinkErrorMessage(dict, res.status) };
}


export async function deleteTaskLinkAction(
  projectId: string,
  taskId: string,
  linkId: string,
): Promise<{ error?: string }> {

  const dict = await getDict();
  const token = await getToken();

  if (!token) return { error: taskLinkErrorMessage(dict, 401) };

  const res = await deleteTaskLink(token, projectId, taskId, linkId);

  // 404 and 409: somebody else changed the links, so the shown list is old.
  if (res.ok || res.status === 404 || res.status === 409) revalidatePath(`/projects/${projectId}`);

  return res.ok ? {} : { error: taskLinkErrorMessage(dict, res.status) };
}


/** True when the session cookie still belongs to the user the page was rendered for. Authorizes nothing. */
export async function isCurrentUserAction(viewerId: string): Promise<boolean> {

  const token = await getToken();

  return token !== null && (await validateSession(token))?.userId === viewerId;
}


export async function refreshTaskLinksAction(
  viewerId: string,
  projectId: string,
  taskId: string,
): Promise<{ data: TaskLinkRefresh } | { error: string } | { accountChanged: true }> {

  const token = await getToken();

  if (!token || !(await isCurrentUserAction(viewerId))) return { accountChanged: true };

  const res = await refreshTaskLinks(token, projectId, taskId);

  return res.ok ? { data: res.data } : { error: taskLinkRefreshErrorMessage(await getDict(), res.status) };
}
