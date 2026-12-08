/**
 * Browser-side memory of the CRM "chat pass" for this tab.
 * Only set when Dental Guru is opened from the mentorship dashboard, so the
 * public site (Squarespace embed, normal login) never sends one.
 */
const KEY = 'dg_crm_context';

export function setCrmContext(token: string | null) {
  try {
    if (token) sessionStorage.setItem(KEY, token);
    else sessionStorage.removeItem(KEY);
  } catch {
    // storage blocked: Eden just won't have the student's info
  }
}

export function getCrmContext(): string | null {
  try {
    return sessionStorage.getItem(KEY);
  } catch {
    return null;
  }
}

/** Message the dashboard page that holds this window, asking it to open one of its pages. */
export const CRM_OPEN_PAGE = 'dg-open-dashboard-page';

/**
 * In a chat opened from the dashboard, links like "/student/essay-review" are
 * dashboard pages: ask the dashboard to open them instead of opening them here.
 * Returns false when this is not a dashboard chat (normal link behaviour).
 */
export function openDashboardPage(href: string | undefined): boolean {
  if (!href || !href.startsWith('/') || href.startsWith('//')) return false;
  if (typeof window === 'undefined' || window.parent === window || !getCrmContext()) return false;
  window.parent.postMessage({ type: CRM_OPEN_PAGE, path: href }, '*');
  return true;
}
