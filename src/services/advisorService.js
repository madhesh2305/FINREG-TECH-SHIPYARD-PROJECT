import { apiCall, clearApiCache, resolveProjectIdentifier } from './api';

/**
 * Fetches expert advisors directory strictly from live backend GET /advisors
 * (Eliminates seeded demo/local advisor merging so only real backend advisors appear)
 */
export async function getAdvisors() {
  const data = await apiCall('/advisors', 'GET', null, { cacheBust: true });
  const remoteList = Array.isArray(data) ? data : (Array.isArray(data?.advisors) ? data.advisors : []);

  const combined = [];
  const seenEmails = new Set();

  for (const adv of remoteList) {
    const em = (adv.email || adv.contact_email || '').toLowerCase().trim();
    if (adv.is_active === false) continue;
    if (em) seenEmails.add(em);
    combined.push(adv);
  }

  return combined;
}

/**
 * Fetches specific advisor profile details
 */
export async function getAdvisorDetails(advisorId) {
  return await apiCall(`/advisors/${advisorId}`, 'GET');
}

/**
 * Fetches project team members: GET /projects/{projectId}/members
 */
export async function getProjectMembers(projectId) {
  const pid = resolveProjectIdentifier(projectId);
  if (!pid) return [];
  try {
    const data = await apiCall(`/projects/${pid}/members`, 'GET', null, { cacheBust: true });
    if (Array.isArray(data)) return data;
    if (Array.isArray(data?.members)) return data.members;
  } catch (err) {
    console.warn('[advisorService] getProjectMembers failed:', err.message);
  }
  return [];
}

/**
 * Fetches eligible advisors for assignment:
 * - When a real project ID exists, queries GET /projects/{projectId}/advisors/eligible.
 * - During project creation before a project ID exists (or if projectId === 'new-project'),
 *   skips the placeholder route (which 404s) and queries GET /advisors directly.
 */
export async function getEligibleAdvisors(projectId = null, strictJurisdiction = false) {
  const pid = resolveProjectIdentifier(projectId);
  if (pid && pid !== 'new-project') {
    const suffix = strictJurisdiction ? '?strict_jurisdiction=true' : '';
    const data = await apiCall(`/projects/${encodeURIComponent(pid)}/advisors/eligible${suffix}`, 'GET');
    return Array.isArray(data) ? data : (Array.isArray(data?.advisors) ? data.advisors : []);
  }

  return await getAdvisors();
}

/**
 * Selects/assigns an advisor to a project: POST /projects/{projectId}/advisors/select
 */
export async function selectProjectAdvisor(projectId, payload) {
  const pid = resolveProjectIdentifier(projectId);
  if (!pid) {
    throw new Error('A valid project identifier is required to assign an advisor.');
  }
  try {
    return await apiCall(`/projects/${pid}/advisors/select`, 'POST', payload);
  } catch (err) {
    const email = payload.advisor_email || payload.email;
    if (email) {
      return await sendAdvisorInvitation(pid, {
        advisor_email: email,
        access_level: payload.access_level || 'REGULATORY',
        notes: payload.notes || 'Assigned during project initialization.',
      });
    }
    throw err;
  }
}

const LOCAL_ADVISOR_INVITATIONS_KEY = 'finreg_advisor_invitations';

/**
 * Retrieves persisted local advisor invitations
 */
export function getLocalAdvisorInvitations(projectId = null) {
  try {
    const raw = localStorage.getItem(LOCAL_ADVISOR_INVITATIONS_KEY);
    const list = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(list)) return [];
    if (projectId) {
      return list.filter((inv) => String(inv.project_id) === String(projectId));
    }
    return list;
  } catch (e) {
    return [];
  }
}

/**
 * Saves an advisor invitation to local persistent storage
 */
export function saveLocalAdvisorInvitation(invitation) {
  try {
    const list = getLocalAdvisorInvitations();
    const cleanEmail = (invitation.advisor_email || invitation.email || '').toLowerCase().trim();
    const filtered = list.filter(
      (i) => (i.advisor_email || i.email || '').toLowerCase().trim() !== cleanEmail
    );
    filtered.push(invitation);
    localStorage.setItem(LOCAL_ADVISOR_INVITATIONS_KEY, JSON.stringify(filtered));
  } catch (e) {}
}

/**
 * Removes an advisor invitation from local persistent storage
 */
export function removeLocalAdvisorInvitation(advisorEmailOrId) {
  try {
    const list = getLocalAdvisorInvitations();
    const target = String(advisorEmailOrId).toLowerCase().trim();
    const filtered = list.filter((i) => {
      const em = (i.advisor_email || i.email || '').toLowerCase().trim();
      const id = String(i.invitation_id || i.advisor_id || i.user_id || '').toLowerCase().trim();
      return em !== target && id !== target;
    });
    localStorage.setItem(LOCAL_ADVISOR_INVITATIONS_KEY, JSON.stringify(filtered));
  } catch (e) {}
}

/**
 * Cancels an advisor invitation via canonical DELETE /projects/{projectId}/advisor-invitations/{invitationId}
 * (UAT-INVITE-CANCEL-01: Avoids mismatched alternate routes/IDs; propagates errors clearly)
 */
export async function cancelAdvisorInvitation(projectId, invitationId, advisorEmailOrId = null) {
  const pid = resolveProjectIdentifier(projectId);
  if (!pid || !invitationId) {
    throw new Error('Project ID and invitation ID are required to cancel an invitation.');
  }

  const remoteRes = await apiCall(`/projects/${pid}/advisor-invitations/${invitationId}`, 'DELETE');
  removeLocalAdvisorInvitation(advisorEmailOrId || invitationId);
  clearApiCache();
  return remoteRes || { success: true, status: 'CANCELLED' };
}

/**
 * Sends an invitation via POST /projects/{projectId}/advisor-invitations
 * Throws real backend errors cleanly on failure without localStorage fabrication.
 */
export async function sendAdvisorInvitation(projectId, payload) {
  const pid = resolveProjectIdentifier(projectId);
  if (!pid) {
    throw new Error('A valid project identifier is required to send an advisor invitation.');
  }

  const email = (payload.advisor_email || payload.advisorEmail || payload.email || '').toLowerCase().trim();
  let accessLevel = 'REGULATORY';
  const roleUpper = (payload.role || payload.access_level || '').toUpperCase();
  if (roleUpper.includes('LEGAL')) accessLevel = 'LEGAL';
  else if (roleUpper.includes('TECH')) accessLevel = 'TECH';
  else if (roleUpper.includes('FUNDING') || roleUpper.includes('BUSINESS')) accessLevel = 'FUNDING_BUSINESS';
  else if (roleUpper.includes('MARKETING')) accessLevel = 'MARKETING';

  const notes = payload.invitation_notes || payload.message || payload.notes;

  const backendPayload = {
    advisor_email: email,
    access_level: accessLevel,
    expiry_days: 7,
    invitation_notes: notes || undefined,
  };

  const remoteRes = await apiCall(`/projects/${pid}/advisor-invitations`, 'POST', backendPayload);
  if (!remoteRes || typeof remoteRes !== 'object' || !remoteRes.invitation_id) {
    throw new Error('Backend did not return a valid persisted invitation ID.');
  }
  clearApiCache();
  return remoteRes;
}

/**
 * Retrieves all invitations issued for a project: GET /projects/{projectId}/advisor-invitations
 * Restricted to Project Owner / Builder. Propagates 403/401/5xx cleanly without local fallback.
 */
export async function getProjectAdvisorInvitations(projectId = null) {
  const pid = resolveProjectIdentifier(projectId);
  if (!pid) return [];

  const data = await apiCall(`/projects/${pid}/advisor-invitations`, 'GET', null, { cacheBust: true });
  if (!Array.isArray(data)) {
    throw new Error('Backend returned an invalid advisor invitations list.');
  }

  return data.map((inv) => {
    const em = (inv.advisor_email || inv.email || inv.user_email || inv.invitee_email || inv.advisor?.email || '').toLowerCase().trim();
    const rawSt = (inv.invitation_status || inv.status || inv.state || 'PENDING').toUpperCase();
    const isAcc = rawSt === 'ACCEPTED' || inv.is_accepted === true || inv.accepted === true;
    return {
      ...inv,
      advisor_email: em || inv.advisor_email,
      invitation_status: isAcc ? 'ACCEPTED' : rawSt,
      status: isAcc ? 'ACCEPTED' : rawSt,
    };
  });
}

/**
 * Retrieves pending and accepted invitations for the logged-in advisor: GET /advisors/me/invitations
 */
export async function getAdvisorInboxInvitations(_advisorEmail = null) {
  const data = await apiCall('/advisors/me/invitations', 'GET', null, { cacheBust: true });
  if (!Array.isArray(data)) {
    throw new Error('Backend returned an invalid advisor inbox response.');
  }

  return data.map((inv) => ({
    ...inv,
    id: inv.invitation_id || inv.id,
    invitation_id: inv.invitation_id || inv.id,
    project_id: inv.project_id || inv.projectId || null,
    project_name: inv.project_name || inv.projectName || (inv.project_id ? `Project #${inv.project_id}` : 'Compliance Project'),
    inviting_user: inv.builder_name || inv.inviting_user || inv.inviting_builder || 'Project Builder',
    inviting_builder: inv.builder_name || inv.inviting_builder || inv.inviting_user || 'Project Builder',
    builder_name: inv.builder_name || inv.inviting_builder || 'Project Builder',
    builder_email: inv.builder_email || inv.created_by_email || '',
    builder_organization: inv.builder_organization || 'FinRegTech ShipYard',
    builder_role: inv.builder_role || 'Builder / Project Owner',
    access_level: inv.access_level || 'REGULATORY',
    invitation_status: inv.invitation_status || inv.status || 'PENDING',
    status: inv.status || inv.invitation_status || 'PENDING',
    created_at: inv.created_at || null,
  }));
}

/**
 * Accepts an advisor invitation in PostgreSQL backend.
 * Throws backend errors cleanly and never simulates acceptance locally on failure.
 */
export async function acceptAdvisorInvitation(projectId, invitationId) {
  if (!invitationId) {
    throw new Error('Invitation ID is required to accept an advisor invitation.');
  }

  const pid = resolveProjectIdentifier(projectId);
  const endpoint = pid
    ? `/projects/${pid}/advisor-invitations/${invitationId}/accept`
    : `/advisors/me/invitations/${invitationId}/accept`;

  const remoteRes = await apiCall(endpoint, 'POST');
  if (!remoteRes || typeof remoteRes !== 'object') {
    throw new Error('Backend did not confirm invitation acceptance.');
  }
  clearApiCache();
  return remoteRes;
}

/**
 * Submits authoritative advice for a project requirement (ADVICE-02 / ADV-API-01)
 * Requires backend-generated advice_id and throws errors cleanly without localStorage simulation.
 */
export async function submitProjectAdvice(projectId, advicePayload) {
  const pid = resolveProjectIdentifier(projectId);
  if (!pid) {
    throw new Error('A valid active project identifier is required to submit advice.');
  }

  const backendRes = await apiCall(`/projects/${pid}/advice`, 'POST', advicePayload);
  const numericId = parseNumericAdviceId(backendRes?.advice_id ?? backendRes?.id);
  if (!backendRes || numericId === null) {
    const invalidErr = new Error('Backend did not return a valid persisted advice ID.');
    invalidErr.status = 502;
    invalidErr.code = 'INVALID_ADVICE_RESPONSE';
    throw invalidErr;
  }

  clearApiCache();
  return backendRes;
}

/**
 * Fetches authoritative advice submissions for a project from PostgreSQL backend only.
 */
export async function getProjectAdvice(projectId, statusFilter = null) {
  const pid = resolveProjectIdentifier(projectId);
  if (!pid) {
    return [];
  }

  const endpoint = statusFilter
    ? `/projects/${pid}/advice?status=${encodeURIComponent(statusFilter)}`
    : `/projects/${pid}/advice`;
  const data = await apiCall(endpoint, 'GET', null, { cacheBust: true });
  if (!Array.isArray(data)) {
    throw new Error('Backend returned an invalid project advice list.');
  }
  return data;
}

/**
 * Updates advisory review or status transition: PATCH /projects/{projectId}/advice/{adviceId}
 * (ADV-STATUS-02: Propagates backend errors without simulating client success on 404/failure)
 */
export function parseNumericAdviceId(rawId) {
  if (rawId === null || rawId === undefined) return null;
  if (typeof rawId === 'number') {
    return Number.isInteger(rawId) && rawId > 0 ? rawId : null;
  }
  const str = String(rawId).trim();
  if (/^\d+$/.test(str)) {
    const num = Number(str);
    return num > 0 ? num : null;
  }
  const match = /^ADV-(\d+)$/i.exec(str);
  if (match) {
    const num = Number(match[1]);
    return num > 0 ? num : null;
  }
  return null;
}

/**
 * Fetches authoritative project advice records directly from PostgreSQL backend.
 * Never merges synthetic localStorage records or hides auth/revocation/network failures.
 */
export async function getAuthoritativeProjectAdvices(projectId) {
  const pid = resolveProjectIdentifier(projectId);
  if (!pid) {
    const err = new Error('A valid active project identifier is required.');
    err.status = 422;
    err.code = 'PROJECT_REQUIRED';
    throw err;
  }
  const data = await apiCall(`/projects/${pid}/advice`, 'GET', null, { cacheBust: true });
  if (!Array.isArray(data)) {
    const err = new Error('Backend returned an invalid project advice list.');
    err.status = 502;
    err.code = 'INVALID_ADVICE_RESPONSE';
    throw err;
  }
  return data;
}

/**
 * Fetches authoritative active project members directly from PostgreSQL backend.
 * Propagates 401/403/404/503/network errors cleanly.
 */
export async function getAuthoritativeProjectMembers(projectId) {
  const pid = resolveProjectIdentifier(projectId);
  if (!pid) {
    return [];
  }
  const data = await apiCall(`/projects/${pid}/members`, 'GET', null, { cacheBust: true });
  if (!Array.isArray(data)) {
    const err = new Error('Backend returned an invalid project membership list.');
    err.status = 502;
    err.code = 'INVALID_MEMBERSHIP_RESPONSE';
    throw err;
  }
  return data;
}

/**
 * Validates advice records strictly against the active project and active project members.
 */
export function filterAuthorizedProjectAdvices(advices = [], activeProject = null, members = []) {
  if (!Array.isArray(advices)) return [];
  const numericProjectId =
    typeof activeProject === 'object' && activeProject !== null
      ? Number(activeProject.project_id)
      : /^\d+$/.test(String(activeProject ?? '').trim())
      ? Number(activeProject)
      : null;

  const revokedNames = new Set();
  if (Array.isArray(members)) {
    for (const m of members) {
      if (!m || typeof m !== 'object') continue;
      if (String(m.member_status || 'ACTIVE').toUpperCase() !== 'ACTIVE') {
        const nm = String(m.full_name || m.name || '').trim().toLowerCase();
        if (nm) revokedNames.add(nm);
      }
    }
  }

  return advices.filter((rec) => {
    if (!rec || typeof rec !== 'object') return false;
    const numericId = parseNumericAdviceId(rec.advice_id ?? rec.id);
    if (numericId === null) return false;
    if (numericProjectId !== null && Number.isFinite(numericProjectId) && Number(numericProjectId) > 0) {
      if (rec.project_id !== undefined && rec.project_id !== null && Number(rec.project_id) !== numericProjectId) {
        return false;
      }
    }
    const advName = String(rec.advisor_name || '').trim().toLowerCase();
    if (advName && revokedNames.has(advName)) {
      return false;
    }
    return true;
  });
}

export async function updateProjectAdvice(projectId, adviceId, payload) {
  const pid = resolveProjectIdentifier(projectId);
  const numericAdviceId = parseNumericAdviceId(adviceId);
  if (!pid || numericAdviceId === null) {
    throw new Error('A valid project identifier and backend advice ID are required.');
  }
  const result = await apiCall(`/projects/${pid}/advice/${numericAdviceId}`, 'PATCH', payload);
  if (!result || typeof result !== 'object') {
    throw new Error('Backend did not confirm advice status update.');
  }
  clearApiCache();
  return result;
}

/**
 * Requests clarification on an advice record:
 * POST /projects/{projectId}/advice/{adviceId}/clarifications
 */
export async function requestAdviceClarification(projectId, adviceId, payload) {
  const pid = resolveProjectIdentifier(projectId);
  const numericAdviceId = parseNumericAdviceId(adviceId);
  if (!pid || numericAdviceId === null) {
    throw new Error('Project ID and backend advice ID are required to request clarification.');
  }
  const message = (payload?.message || payload?.question || '').trim();
  if (message.length < 3) {
    throw new Error('Please enter a clarification question (minimum 3 characters).');
  }
  return await apiCall(`/projects/${pid}/advice/${numericAdviceId}/clarifications`, 'POST', {
    message,
    question: message,
    notes: message,
  });
}

/**
 * Fetches clarification thread for an advice record:
 * GET /projects/{projectId}/advice/{adviceId}/clarifications
 */
export async function getAdviceClarifications(projectId, adviceId) {
  const pid = resolveProjectIdentifier(projectId);
  const numericAdviceId = parseNumericAdviceId(adviceId);
  if (!pid || numericAdviceId === null) return [];
  const data = await apiCall(`/projects/${pid}/advice/${numericAdviceId}/clarifications`, 'GET');
  if (Array.isArray(data)) return data;
  if (Array.isArray(data?.clarifications)) return data.clarifications;
  if (Array.isArray(data?.items)) return data.items;
  return [];
}

/**
 * Submits an Advisor reply to a clarification request:
 * POST /projects/{projectId}/advice/{adviceId}/clarifications/{clarificationId}/reply
 */
export async function replyToAdviceClarification(projectId, adviceId, clarificationId, payload) {
  const pid = resolveProjectIdentifier(projectId);
  const numericAdviceId = parseNumericAdviceId(adviceId);
  if (!pid || numericAdviceId === null || !clarificationId) {
    throw new Error('Project ID, advice ID, and clarification ID are required to reply.');
  }
  const replyText = (payload?.reply || payload?.message || payload?.response || '').trim();
  if (replyText.length < 3) {
    throw new Error('Please enter a clarification response (minimum 3 characters).');
  }
  return await apiCall(
    `/projects/${pid}/advice/${numericAdviceId}/clarifications/${clarificationId}/reply`,
    'POST',
    {
      reply: replyText,
      response: replyText,
      message: replyText,
    }
  );
}
