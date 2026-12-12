// Pure helper for the garmin-sync function: start the GitHub workflow right after a sync request is accepted.
// No Deno APIs here (fetch is a parameter), so node can test this file (node --test tests/).
// The 10-minute schedule in garmin-sync.yml stays the fallback: a failed dispatch never fails the sync request.
// Never logs, returns or echoes the token or GitHub's response body: only fixed messages and the HTTP status code.

export const DISPATCH_TIMEOUT_MS = 5000;
const WORKFLOW = 'garmin-sync.yml';
const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/; // owner/repo
const DOTS = /(^|\/)\.+(\/|$)/; // "." or ".." as a name

export const dispatchUrl = repo => `https://api.github.com/repos/${repo}/actions/workflows/${WORKFLOW}/dispatches`;

// Only a request that garmin_sync_claim accepted (not a throttled one) starts a run.
export const shouldDispatch = claim => claim?.claimed === true;

// POSTs workflow_dispatch on main. Resolves true on 204, false on anything else (never throws).
export async function dispatchSync({ fetch, token, repo, timeoutMs = DISPATCH_TIMEOUT_MS }) {
  if (typeof token !== 'string' || !token || typeof repo !== 'string' || !REPO.test(repo) || DOTS.test(repo)) {
    console.error('garmin-sync: dispatch skipped, GH_DISPATCH_TOKEN or GH_REPO is not set');
    return false;
  }
  try {
    const r = await fetch(dispatchUrl(repo), {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'coach-garmin-sync',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ ref: 'main' }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    try { await r.body?.cancel(); } catch { /* the body is never read */ }
    if (r.status === 204) return true;
    console.error(`garmin-sync: dispatch failed, HTTP ${Number(r.status) || 0}`);
    return false;
  } catch {
    console.error('garmin-sync: dispatch failed, network error or timeout');
    return false;
  }
}
