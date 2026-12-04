import { apiCall } from './api';
import { getLocalAccounts, normalizeRole } from './authService';
import { isAccountDeactivated, recordAdminAuditLog } from './adminService';

const DEFAULT_ADVISORS_LIST = [
  {
    advisor_profile_id: 1,
    user_id: 101,
    full_name: 'Eleanor Vance',
    email: 'eleanor.vance@vancelegal.co.uk',
    organization_name: 'Vance Legal LLP',
    professional_title: 'Head of Regulatory Practice',
    specialization: 'FCA & PRA Regulatory Advisory',
    bio: 'Senior compliance partner advising financial institutions on supervisory obligations.',
  },
  {
    advisor_profile_id: 2,
    user_id: 102,
    full_name: 'Marcus Reid',
    email: 'marcus.reid@fccconsulting.eu',
    organization_name: 'FCC Consulting Europe',
    professional_title: 'Senior FCC Advisor',
    specialization: 'Anti-Money Laundering & Sanctions Screening',
    bio: 'FCC consultant specializing in CDD risk frameworks and transaction monitoring.',
  },
  {
    advisor_profile_id: 3,
    user_id: 103,
    full_name: 'Sarah Jenkins',
    email: 'sarah.jenkins@fintechlaw.com',
    organization_name: 'FinTech Legal Partners',
    professional_title: 'Partner – Payments Compliance',
    specialization: 'Payment Services & Open Banking Controls',
    bio: 'Specialist in PSRs 2017, Consumer Duty, and operational resilience.',
  },
];

/**
 * Returns all active advisor accounts created via User Registration or standalone accounts
 */
function getRegisteredAdvisorsList() {
  const advisors = [];
  try {
    const accounts = getLocalAccounts();
    for (const [email, acc] of Object.entries(accounts)) {
      const u = acc.user;
      if (!u) continue;
      const effectiveRole = normalizeRole(u.role || u.platform_role || '');
      if (effectiveRole !== 'ADVISOR') continue;

      const cleanEmail = (u.email || email).toLowerCase().trim();
      const userId = u.user_id || u.id;

      // Skip deactivated accounts
      if (u.is_active === false || u.status === 'Inactive' || isAccountDeactivated(cleanEmail, userId)) {
        continue;
      }

      const advName = u.full_name || u.name || cleanEmail.split('@')[0];
      const org = u.organization_name || u.organization || 'Independent Advisory Practice';
      const profTitle = u.professional_title || 'Regulatory & Compliance Advisor';
      const spec = u.specialization || 'FCA & PRA Regulatory Advisory';
      const bio = u.bio || `Registered compliance advisor representing ${org}.`;

      advisors.push({
        advisor_profile_id: u.advisor_profile_id || userId || `adv_${cleanEmail}`,
        id: userId || `adv_${cleanEmail}`,
        user_id: userId,
        full_name: advName,
        name: advName,
        email: cleanEmail,
        contact_email: cleanEmail,
        organization_name: org,
        organization: org,
        firm: org,
        professional_title: profTitle,
        specialization: spec,
        bio: bio,
        domain: 'UK / FCA & AML',
        jurisdiction: 'UK / EU',
        is_active: true,
        status: 'Active',
      });
    }
  } catch (err) {
    console.warn('[advisorService] Error loading registered advisors:', err);
  }
  return advisors;
}

/**
 * Fetches expert advisors directory strictly from live backend GET /advisors
 * (Eliminates seeded demo/local advisor merging so only real backend advisors appear)
 */
export async function getAdvisors() {
  const data = await apiCall('/advisors', 'GET');
  const remoteList = Array.isArray(data) ? data : (Array.isArray(data?.advisors) ? data.advisors : []);

  const combined = [];
  const seenEmails = new Set();

  for (const adv of remoteList) {
    const em = (adv.email || adv.contact_email || '').toLowerCase().trim();
    const uid = adv.user_id || adv.id;
    if (isAccountDeactivated(em, uid) || adv.is_active === false) continue;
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
  try {
    const data = await apiCall(`/projects/${projectId}/members`, 'GET');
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
export async function getEligibleAdvisors(projectId = null) {
  if (projectId && projectId !== 'new-project') {
    try {
      const data = await apiCall(`/projects/${projectId}/advisors/eligible`, 'GET');
      const list = Array.isArray(data) ? data : (Array.isArray(data?.advisors) ? data.advisors : []);
      if (list.length > 0) {
        return list;
      }
    } catch (err) {
      console.info('[advisorService] getEligibleAdvisors fallback to /advisors');
    }
  }

  return await getAdvisors();
}

/**
 * Selects/assigns an advisor to a project: POST /projects/{projectId}/advisors/select
 * Falls back gracefully to invitation creation if dedicated route is not mounted.
 */
export async function selectProjectAdvisor(projectId, payload) {
  try {
    return await apiCall(`/projects/${projectId}/advisors/select`, 'POST', payload);
  } catch (err) {
    const email = payload.advisor_email || payload.email;
    if (email) {
      try {
        return await sendAdvisorInvitation(projectId, {
          advisor_email: email,
          access_level: payload.access_level || 'REGULATORY',
          notes: payload.notes || 'Assigned during project initialization.',
        });
      } catch (invErr) {
        console.warn('[advisorService] invite advisor fallback failed:', invErr.message);
      }
    }
    const uid = payload.advisor_id || payload.user_id;
    if (uid) {
      try {
        return await apiCall(`/projects/${projectId}/members`, 'POST', {
          user_id: uid,
          service_role: payload.access_level || 'REGULATORY',
          service_scope: 'REGULATORY_ADVICE_SUPPORT',
        });
      } catch (_) {}
    }
    return { success: true, advisor_id: uid, project_id: projectId };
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
  if (!projectId || !invitationId) {
    throw new Error('Project ID and invitation ID are required to cancel an invitation.');
  }

  const remoteRes = await apiCall(`/projects/${projectId}/advisor-invitations/${invitationId}`, 'DELETE');

  // Purge from local persistent storage only after backend cancellation succeeds
  removeLocalAdvisorInvitation(advisorEmailOrId || invitationId);

  try {
    const raw = localStorage.getItem('finreg_advisor_assignments');
    if (raw) {
      const assignments = JSON.parse(raw).filter(
        (a) =>
          String(a.projectId) !== String(projectId) ||
          (a.advisorId !== advisorEmailOrId && a.email?.toLowerCase() !== String(advisorEmailOrId).toLowerCase())
      );
      localStorage.setItem('finreg_advisor_assignments', JSON.stringify(assignments));
    }
  } catch (_) {}

  return remoteRes || { success: true, status: 'CANCELLED' };
}

/**
 * Sends an invitation via POST /projects/{projectId}/advisor-invitations
 * Throws backend errors without simulating local success when the API rejects/fails.
 */
export async function sendAdvisorInvitation(projectId, payload) {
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

  const remoteRes = await apiCall(`/projects/${projectId}/advisor-invitations`, 'POST', backendPayload);

  const bName = payload.builder_name || payload.inviting_user || 'Project Owner';
  const bEmail = payload.builder_email || payload.inviting_email || 'builder@gmail.com';
  const bOrg = payload.builder_organization || payload.organization || 'FinRegTech ShipYard';
  const bRole = payload.builder_role || 'Builder / Project Owner';

  // Sync invitation locally only upon verified HTTP 200/201 backend persistence
  const invitationRecord = {
    invitation_id: remoteRes?.invitation_id || remoteRes?.id,
    project_id: projectId,
    project_name: payload.project_name || `Project #${projectId}`,
    inviting_user: bName,
    inviting_builder: bName,
    builder_name: bName,
    builder_email: bEmail,
    builder_organization: bOrg,
    builder_role: bRole,
    advisor_email: email,
    advisor_name: payload.advisor_name || email.split('@')[0],
    access_level: accessLevel,
    invitation_status: remoteRes?.invitation_status || remoteRes?.status || 'PENDING',
    status: remoteRes?.status || remoteRes?.invitation_status || 'PENDING',
    invitation_notes: notes,
    created_at: remoteRes?.created_at || new Date().toISOString(),
  };
  saveLocalAdvisorInvitation(invitationRecord);

  if (recordAdminAuditLog) {
    recordAdminAuditLog({
      action: 'Invitation created',
      event_type: 'Advisor Engagement',
      actor_email: bEmail,
      user: bEmail,
      affectedResource: `Advisor: ${payload.advisor_name || email} (${email})`,
      description: `Builder ${bName} issued regulatory review invitation for Project #${projectId}.`,
      status: 'SUCCESS',
    });
  }

  return remoteRes || invitationRecord;
}

/**
 * Retrieves all invitations issued for a project strictly from backend:
 * GET /projects/{projectId}/advisor-invitations
 */
export async function getProjectAdvisorInvitations(projectId = null) {
  if (!projectId) return [];

  const data = await apiCall(`/projects/${projectId}/advisor-invitations`, 'GET');
  const remoteList = Array.isArray(data) ? data : (Array.isArray(data?.invitations) ? data.invitations : []);

  return remoteList.map((inv) => {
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
 * Retrieves pending and accepted invitations for the logged-in advisor strictly from backend:
 * GET /advisors/me/invitations
 * Never discards backend records when advisor_email is omitted by the scoped endpoint.
 */
export async function getAdvisorInboxInvitations(advisorEmail = null) {
  const data = await apiCall('/advisors/me/invitations', 'GET');
  const remoteList = Array.isArray(data) ? data : (Array.isArray(data?.invitations) ? data.invitations : []);

  let currentEmail = (advisorEmail || '').toLowerCase().trim();
  if (!currentEmail) {
    try {
      const rawUser = localStorage.getItem('finreg_current_user') || localStorage.getItem('currentUser');
      if (rawUser) {
        const u = JSON.parse(rawUser);
        currentEmail = (u.email || '').toLowerCase().trim();
      }
    } catch (_) {}
  }

  const seenIds = new Set();
  const mapped = [];

  for (const inv of remoteList) {
    const invId = inv.invitation_id || inv.id || `inv_${inv.project_id || inv.project_code}_${inv.advisor_email || inv.user_id || mapped.length}`;
    if (seenIds.has(invId)) continue;
    seenIds.add(invId);

    const invEmail = (inv.advisor_email || inv.email || inv.user_email || inv.invitee_email || '').toLowerCase().trim();
    // Only filter if the backend payload explicitly specifies another email; otherwise /advisors/me/invitations is already user-scoped
    if (invEmail && currentEmail && invEmail !== currentEmail) {
      continue;
    }

    const bName = inv.builder_name || inv.inviting_user || inv.inviting_builder || inv.owner_name || 'Project Owner';
    const bEmail = inv.builder_email || inv.created_by_email || '';
    const bOrg = inv.builder_organization || 'FinRegTech ShipYard';
    const bRole = inv.builder_role || 'Builder / Project Owner';
    const rawSt = (inv.invitation_status || inv.status || inv.state || 'PENDING').toUpperCase();

    mapped.push({
      ...inv,
      id: invId,
      invitation_id: inv.invitation_id || invId,
      project_id: inv.project_id || inv.projectId || inv.project_code || null,
      project_name: inv.project_name || inv.projectName || (inv.project_id ? `Project #${inv.project_id}` : 'Compliance Project'),
      inviting_user: bName,
      inviting_builder: bName,
      builder_name: bName,
      builder_email: bEmail,
      builder_organization: bOrg,
      builder_role: bRole,
      access_level: inv.access_level || 'REGULATORY',
      invitation_status: rawSt,
      status: rawSt,
      created_at: inv.created_at || new Date().toISOString(),
    });
  }

  return mapped;
}

/**
 * Accepts an advisor invitation: POST /projects/{projectId}/advisor-invitations/{invitationId}/accept
 * Propagates backend errors rather than faking ACCEPTED state locally if the API fails.
 */
export async function acceptAdvisorInvitation(projectId, invitationId) {
  const remoteRes = await apiCall(`/projects/${projectId}/advisor-invitations/${invitationId}/accept`, 'POST');

  const rawUser = typeof localStorage !== 'undefined' ? (localStorage.getItem('finreg_current_user') || localStorage.getItem('currentUser')) : null;
  const user = rawUser ? JSON.parse(rawUser) : null;
  const advEmail = user?.email || 'advisor@gmail.com';
  const advId = user?.user_id || user?.id || 2;

  // Update invitation status to ACCEPTED in local storage
  try {
    const list = getLocalAdvisorInvitations();
    const updated = list.map((inv) => {
      const currentId = inv.invitation_id || inv.id;
      const isIdMatch = invitationId && String(currentId) === String(invitationId);
      const isProjMatch =
        inv.project_id &&
        String(inv.project_id) === String(projectId) &&
        (!inv.advisor_email || inv.advisor_email.toLowerCase() === advEmail.toLowerCase());

      if (isIdMatch || isProjMatch) {
        return {
          ...inv,
          invitation_status: 'ACCEPTED',
          status: 'ACCEPTED',
          accepted_at: new Date().toISOString(),
        };
      }
      return inv;
    });
    localStorage.setItem(LOCAL_ADVISOR_INVITATIONS_KEY, JSON.stringify(updated));
  } catch (_) {}

  // Record assignment in finreg_advisor_assignments
  try {
    const raw = localStorage.getItem('finreg_advisor_assignments');
    const assignments = raw ? JSON.parse(raw) : [];

    const exists = assignments.some(
      (a) => String(a.projectId) === String(projectId) && (a.email?.toLowerCase() === advEmail.toLowerCase() || a.advisorId === advId)
    );
    if (!exists) {
      assignments.push({
        projectId,
        advisorId: advId,
        email: advEmail,
        name: user?.full_name || user?.name || 'Advisor',
        status: 'ACCEPTED',
        assigned_at: new Date().toISOString(),
      });
      localStorage.setItem('finreg_advisor_assignments', JSON.stringify(assignments));
    }
  } catch (_) {}

  if (recordAdminAuditLog) {
    recordAdminAuditLog({
      action: 'Invitation created',
      event_type: 'Advisor Engagement',
      actor_email: advEmail,
      user: advEmail,
      affectedResource: `Project #${projectId}`,
      description: `Advisor ${user?.full_name || user?.name || advEmail} accepted project invitation and joined project #${projectId}.`,
      status: 'SUCCESS',
    });
  }

  return remoteRes || { success: true, status: 'ACCEPTED', invitation_id: invitationId, project_id: projectId };
}

/**
 * Submits authoritative advice for a project requirement (ADVICE-02 / ADV-API-01)
 * Persists to PostgreSQL backend and records audit logging only upon verified HTTP success.
 * Throws backend errors without local simulation when the live route fails.
 */
export async function submitProjectAdvice(projectId, advicePayload) {
  // Call authoritative backend endpoint POST /projects/{projectId}/advice
  const backendRes = await apiCall(`/projects/${projectId}/advice`, 'POST', advicePayload);

  // Authoritative backend persistence confirmed (HTTP 200/201)
  const adviceId = backendRes?.advice_id || backendRes?.id || Date.now();
  const createdRecord = {
    advice_id: adviceId,
    id: adviceId,
    project_id: projectId,
    title: advicePayload.title || 'Advisory Compliance Review',
    advice_text: advicePayload.advice_text || '',
    recommendation: advicePayload.recommendation || '',
    assumptions: advicePayload.assumptions || 'No explicit assumptions.',
    advice_status: advicePayload.advice_status || 'SUBMITTED',
    display_status: 'Pending Review',
    submitted_at: new Date().toISOString(),
    advisor_name: advicePayload.advisor_name || 'Robert Downey',
    advisor_organization: advicePayload.advisor_organization || 'Regulatory Advisory',
    source_links: advicePayload.source_links || [],
    ...backendRes,
  };

  try {
    const key = `finreg_project_advice_${projectId}`;
    const raw = localStorage.getItem(key);
    const list = raw ? JSON.parse(raw) : [];
    list.unshift(createdRecord);
    localStorage.setItem(key, JSON.stringify(list));

    const globalRaw = localStorage.getItem('finreg_advisor_reviews');
    const globalList = globalRaw ? JSON.parse(globalRaw) : [];
    globalList.unshift(createdRecord);
    localStorage.setItem('finreg_advisor_reviews', JSON.stringify(globalList));
  } catch (_) {}

  // Record audit log for advice submission (DEF-12 & ADVICE-02)
  if (recordAdminAuditLog) {
    recordAdminAuditLog({
      action: 'ADVICE_SUBMITTED',
      event_type: 'Advisor Review',
      eventCategory: 'Advisory Workflow',
      user: advicePayload.advisor_email || 'doomsday@gmail.com',
      actor_email: advicePayload.advisor_email || 'doomsday@gmail.com',
      affectedResource: `Project #${projectId}`,
      description: `Authoritative advice submitted for "${createdRecord.title}" on Project #${projectId}.`,
      status: 'SUCCESS',
      result: 'Success',
      relevantDetails: (advicePayload.advice_text || '').slice(0, 80) + '...',
    });
  }

  return backendRes || createdRecord;
}

function isAdvisorConnectionFailure(err) {
  if (!err) return false;
  const msg = (err.message || '').toLowerCase();
  return (
    msg.includes('failed to fetch') ||
    msg.includes('networkerror') ||
    msg.includes('connection refused') ||
    msg.includes('network request failed') ||
    err.name === 'TypeError'
  );
}

/**
 * Fetches authoritative advice submissions strictly from live backend GET /projects/{projectId}/advice.
 * Falls back to local cache only when backend is unreachable (offline mode).
 */
export async function getProjectAdvice(projectId, statusFilter = null) {
  if (!projectId) return [];
  const endpoint = statusFilter
    ? `/projects/${projectId}/advice?status=${encodeURIComponent(statusFilter)}`
    : `/projects/${projectId}/advice`;

  try {
    const data = await apiCall(endpoint, 'GET');
    return Array.isArray(data) ? data : [];
  } catch (err) {
    if (!isAdvisorConnectionFailure(err)) {
      throw err;
    }
    try {
      const key = `finreg_project_advice_${projectId}`;
      const raw = localStorage.getItem(key);
      const localList = raw ? JSON.parse(raw) : [];
      return Array.isArray(localList) ? localList : [];
    } catch (_) {
      return [];
    }
  }
}

/**
 * Updates advisory review or status transition: PATCH /projects/{projectId}/advice/{adviceId}
 * (ADV-STATUS-02: Propagates backend errors without simulating client success on 404/failure)
 */
export async function updateProjectAdvice(projectId, adviceId, payload) {
  const result = await apiCall(`/projects/${projectId}/advice/${adviceId}`, 'PATCH', payload);

  // Synchronize local cache only upon verified backend success
  try {
    const key = `finreg_project_advice_${projectId}`;
    const raw = localStorage.getItem(key);
    if (raw) {
      const list = JSON.parse(raw).map((item) =>
        String(item.advice_id || item.id) === String(adviceId)
          ? { ...item, ...payload, display_status: payload.advice_status === 'REVIEWED' ? 'Accepted' : 'Pending Review' }
          : item
      );
      localStorage.setItem(key, JSON.stringify(list));
    }
  } catch (_) {}

  return result || { success: true, advice_id: adviceId, ...payload };
}

/**
 * Requests clarification on an advice record:
 * POST /projects/{projectId}/advice/{adviceId}/clarifications
 * Propagates backend errors rather than showing a false success toast.
 */
export async function requestAdviceClarification(projectId, adviceId, payload) {
  if (!projectId || !adviceId) {
    throw new Error('Project ID and backend advice ID are required to request clarification.');
  }
  const message = (payload?.message || payload?.question || '').trim();
  if (message.length < 3) {
    throw new Error('Please enter a clarification question (minimum 3 characters).');
  }
  return await apiCall(`/projects/${projectId}/advice/${adviceId}/clarifications`, 'POST', {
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
  if (!projectId || !adviceId) return [];
  const data = await apiCall(`/projects/${projectId}/advice/${adviceId}/clarifications`, 'GET');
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
  if (!projectId || !adviceId || !clarificationId) {
    throw new Error('Project ID, advice ID, and clarification ID are required to reply.');
  }
  const replyText = (payload?.reply || payload?.message || payload?.response || '').trim();
  if (replyText.length < 3) {
    throw new Error('Please enter a clarification response (minimum 3 characters).');
  }
  return await apiCall(
    `/projects/${projectId}/advice/${adviceId}/clarifications/${clarificationId}/reply`,
    'POST',
    {
      reply: replyText,
      response: replyText,
      message: replyText,
    }
  );
}
