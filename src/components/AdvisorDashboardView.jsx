import React, { useState, useEffect } from 'react';
import {
  Menu,
  Bell,
  ChevronDown,
  LayoutGrid,
  Folder,
  Shield,
  FileText,
  Settings,
  ArrowRight,
  LogOut,
  Sparkles,
  CheckCircle2,
  Clock,
  Check,
  Search,
  ExternalLink,
  Sliders,
  Filter,
  Mail,
  RefreshCw,
  AlertTriangle,
  MessageSquare,
} from 'lucide-react';
import { logoutUser, getCurrentUser } from '../services/authService';
import { formatApiErrorMessage } from '../services/api';
import {
  submitProjectAdvice,
  getProjectAdvice,
  getAdvisorInboxInvitations,
  acceptAdvisorInvitation,
  getAdviceClarifications,
  replyToAdviceClarification,
} from '../services/advisorService';
import {
  getUserNotifications,
  markNotificationRead,
  markAllNotificationsRead,
} from '../services/userService';
import {
  getProjects,
  getProjectAttachments,
  openProjectAttachment,
  downloadProjectAttachment,
} from '../services/projectService';
import { getAdvisorProjectRequirements } from '../services/regulatoryService';
import { ADVISOR_PROFILES } from './AdvisorExpertiseView';

const ADVISOR_REVIEWS_STORAGE_KEY = 'finreg_advisor_reviews';

const INITIAL_REVIEWS = [];

export default function AdvisorDashboardView({
  isDarkMode = true,
  onSignOut,
  activeExpertise = null,
  onChangeExpertise,
  currentUser,
}) {
  const [isSidebarOpen, setIsSidebarOpen] = useState(true);
  const [activeTab, setActiveTab] = useState('Dashboard'); // 'Dashboard' | 'My Projects' | 'Requirements' | 'My Advice & Reviews' | 'Settings'
  const [isUserMenuOpen, setIsUserMenuOpen] = useState(false);
  const [isNotificationOpen, setIsNotificationOpen] = useState(false);
  const [toastMsg, setToastMsg] = useState(null);
  const [notificationPref, setNotificationPref] = useState('Project and clarification alerts');
  const [selectedProject, setSelectedProject] = useState(null); // 'PRJ-001' or null
  const [searchQuery, setSearchQuery] = useState('');

  // DEF-34: Advisor Inbox Invitations State
  const [inboxInvitations, setInboxInvitations] = useState([]);
  const [isLoadingInvitations, setIsLoadingInvitations] = useState(false);
  const [acceptingInviteId, setAcceptingInviteId] = useState(null);
  const [advisorLoadError, setAdvisorLoadError] = useState(null);

  // Dynamic User Profile state (DEF-03)
  const [userProfile, setUserProfile] = useState(currentUser || null);

  useEffect(() => {
    if (currentUser) {
      setUserProfile(currentUser);
    } else {
      async function loadUser() {
        const u = await getCurrentUser();
        if (u) setUserProfile(u);
      }
      loadUser();
    }
  }, [currentUser]);

  // DEF-34: Fetch Advisor Inbox Invitations
  const fetchInboxInvitations = async () => {
    setIsLoadingInvitations(true);
    try {
      const email = userProfile?.email || currentUser?.email || '';
      const list = await getAdvisorInboxInvitations(email);
      setInboxInvitations(Array.isArray(list) ? list : []);
      setAdvisorLoadError(null);
    } catch (err) {
      console.warn('[AdvisorDashboardView] Failed to load advisor invitations:', err);
      setAdvisorLoadError(formatApiErrorMessage(err, 'Unable to load advisor invitations.'));
    } finally {
      setIsLoadingInvitations(false);
    }
  };

  useEffect(() => {
    fetchInboxInvitations();
  }, [currentUser, userProfile, activeTab]);

  // Real-time synchronization when advisor window gains focus (ADV-INV-01)
  useEffect(() => {
    const handleFocus = () => {
      fetchInboxInvitations();
      fetchAssignedProjects();
    };
    window.addEventListener('focus', handleFocus);
    return () => window.removeEventListener('focus', handleFocus);
  }, []);

  const handleAcceptInvitation = async (invitation) => {
    const invId = invitation.id || invitation.invitation_id;
    const projId = invitation.project_id || invitation.projectId;
    if (!invId || acceptingInviteId) return;

    setAcceptingInviteId(invId);
    try {
      await acceptAdvisorInvitation(projId, invId);
      showToast(`Invitation for project "${invitation.project_name || invitation.projectName || projId}" accepted!`);
      await fetchAssignedProjects();
      await fetchInboxInvitations();
      if (projId) {
        setSelectedProject(projId);
      }
    } catch (err) {
      console.error('Failed to accept invitation:', err);
      showToast(`Failed to accept invitation: ${formatApiErrorMessage(err, 'API error')}`);
    } finally {
      setAcceptingInviteId(null);
    }
  };

  const userName = userProfile?.name || 'Advisor Expert';
  const userFirstName = userName.split(' ')[0] || 'Advisor';
  const userEmail = userProfile?.email || 'advisor@example.com';
  const userInitials = userName
    .split(' ')
    .filter(Boolean)
    .map((n) => n[0])
    .join('')
    .slice(0, 2)
    .toUpperCase() || 'AD';

  const [selectedRequirement, setSelectedRequirement] = useState(null);

  // Active Expertise Profile (default to Legal Partner if not provided)
  const currentExpertise =
    activeExpertise ||
    ADVISOR_PROFILES[0]; // Legal Partner

  // ADV-REQ-STATE-01: Form state scoped per project + requirement ID so text never bleeds across requirements
  const [adviceDraftsByKey, setAdviceDraftsByKey] = useState({});
  const [adviceSubmitError, setAdviceSubmitError] = useState(null);
  const [isSubmittingAdvice, setIsSubmittingAdvice] = useState(false);

  // Permitted Project Resources loaded from backend attachments (RESOURCE-01)
  const [projectAttachments, setProjectAttachments] = useState([]);
  const [resourcesError, setResourcesError] = useState(null);
  const [openingResourceId, setOpeningResourceId] = useState(null);

  const showToast = (msg) => {
    setToastMsg(msg);
    setTimeout(() => setToastMsg(null), 3500);
  };

  // Seeded advisor projects initialized to empty array
  const SEEDED_ADVISOR_PROJECTS = [];

  // Live Assigned Projects from PostgreSQL backend (DEF-34 & FE-05 & ADV-INVITE-06)
  const [assignedProjectsFullList, setAssignedProjectsFullList] = useState([]);
  const [isLoadingProjects, setIsLoadingProjects] = useState(false);

  const fetchAssignedProjects = async () => {
    setIsLoadingProjects(true);
    try {
      const [liveProjects, liveInvitations] = await Promise.all([
        getProjects(),
        getAdvisorInboxInvitations(),
      ]);
      setAdvisorLoadError(null);

      const acceptedKeys = new Set();
      const pendingKeys = new Set();
      const addKey = (set, ...vals) => {
        vals.forEach((v) => {
          if (v !== undefined && v !== null && String(v).trim() !== '') {
            set.add(String(v).trim().toUpperCase());
          }
        });
      };

      if (Array.isArray(liveInvitations)) {
        for (const inv of liveInvitations) {
          const st = (inv.status || inv.invitation_status || '').toUpperCase();
          if (st === 'ACCEPTED') {
            addKey(acceptedKeys, inv.project_id, inv.projectId, inv.project_code);
          } else if (st === 'PENDING' || st === 'INVITED') {
            addKey(pendingKeys, inv.project_id, inv.projectId, inv.project_code);
          }
        }
      }

      const seenKeys = new Set();
      const mapped = [];
      if (Array.isArray(liveProjects)) {
        for (const p of liveProjects) {
          const pNum = p.project_id ?? null;
          const canonicalCode =
            p.project_code ||
            p.code ||
            (p.id && String(p.id).startsWith('PRJ-') ? String(p.id) : null) ||
            (pNum ? `PRJ-${pNum}` : String(p.id || ''));

          const keysToCheck = [pNum, canonicalCode, p.id]
            .filter((v) => v !== undefined && v !== null && String(v).trim() !== '')
            .map((v) => String(v).trim().toUpperCase());

          if (keysToCheck.some((k) => seenKeys.has(k))) continue;
          keysToCheck.forEach((k) => seenKeys.add(k));

          const hasMembershipActive = (p.membership_status || '').toUpperCase() === 'ACTIVE';
          const hasAcceptedInvite =
            keysToCheck.some((k) => acceptedKeys.has(k)) ||
            (p.invitation_status || '').toUpperCase() === 'ACCEPTED';
          const hasPendingInvite =
            !hasMembershipActive &&
            !hasAcceptedInvite &&
            keysToCheck.some((k) => pendingKeys.has(k));
          const hasAcceptedAccess = hasMembershipActive || (!hasPendingInvite && hasAcceptedInvite);

          const displayStatus = hasAcceptedAccess
            ? (p.status || 'Active')
            : hasPendingInvite
            ? 'Pending Invitation'
            : 'Awaiting Acceptance';

          const statusColor = hasAcceptedAccess
            ? 'bg-emerald-950/40 text-emerald-400 border-emerald-800/50'
            : 'bg-amber-950/40 text-amber-400 border-amber-800/50';
          const dotColor = hasAcceptedAccess ? 'bg-emerald-400' : 'bg-amber-400';

          mapped.push({
            id: canonicalCode,
            project_code: canonicalCode,
            project_id: pNum || canonicalCode,
            name: p.name || p.project_name || `Project ${canonicalCode}`,
            company: p.organization || p.company || p.builder_organization || 'FinRegTech ShipYard',
            jurisdiction: p.profile?.jurisdiction || p.project_jurisdiction || p.jurisdiction || 'Cross-Jurisdictional',
            domain: p.domain || p.type || currentExpertise?.cleanDomain || 'Regulatory Advisory',
            nextAction: hasAcceptedAccess
              ? 'Review project requirements & provide compliance guidance'
              : 'Accept project invitation in Invitations tab before submitting advice',
            type: p.type || p.project_type || 'AML / CTF',
            status: displayStatus,
            hasAcceptedAccess,
            hasPendingInvite,
            statusColor,
            dotColor,
            owner: p.owner || p.owner_name || p.creator_name || 'Project Owner',
            lastUpdated: p.updated_at
              ? new Date(p.updated_at).toLocaleDateString('en-GB')
              : p.created_at
              ? new Date(p.created_at).toLocaleDateString('en-GB')
              : 'Recently updated',
          });
        }
      }

      // Include projects from live accepted invitations not returned by /projects (deduplicated across both project_id and project_code)
      if (Array.isArray(liveInvitations)) {
        for (const inv of liveInvitations) {
          const invStatus = (inv.status || inv.invitation_status || '').toUpperCase();
          const pNum = inv.project_id || inv.projectId;
          const pCode = inv.project_code || (pNum ? `PRJ-${pNum}` : '');
          const keys = [pNum, pCode]
            .filter((v) => v !== undefined && v !== null && String(v).trim() !== '')
            .map((v) => String(v).trim().toUpperCase());

          if (invStatus === 'ACCEPTED' && keys.length > 0 && !keys.some((k) => seenKeys.has(k))) {
            keys.forEach((k) => seenKeys.add(k));
            mapped.push({
              id: pCode || String(pNum),
              project_code: pCode || String(pNum),
              project_id: pNum || pCode,
              name: inv.project_name || inv.projectName || `Project ${pCode || pNum}`,
              company: inv.builder_organization || 'FinRegTech ShipYard',
              jurisdiction: inv.project_jurisdiction || 'Cross-Jurisdictional',
              domain: currentExpertise?.cleanDomain || 'Regulatory Advisory',
              nextAction: 'Review project requirements & provide compliance guidance',
              type: 'AML / CTF',
              status: 'Active',
              hasAcceptedAccess: true,
              hasPendingInvite: false,
              statusColor: 'bg-emerald-950/40 text-emerald-400 border-emerald-800/50',
              dotColor: 'bg-emerald-400',
              owner: inv.builder_name || inv.inviting_builder || 'Project Owner',
              lastUpdated: 'Recently accepted',
            });
          }
        }
      }

      setAssignedProjectsFullList(mapped);
    } catch (err) {
      console.warn('[AdvisorDashboardView] Failed to load assigned projects:', err);
      setAdvisorLoadError(formatApiErrorMessage(err, 'Unable to load assigned projects or invitations.'));
      setAssignedProjectsFullList([]);
    } finally {
      setIsLoadingProjects(false);
    }
  };

  useEffect(() => {
    fetchAssignedProjects();
  }, [currentUser]);

  // Authoritative active project based on selected project or first assigned
  const activeProject =
    assignedProjectsFullList.find((p) => String(p.id) === String(selectedProject)) ||
    assignedProjectsFullList.find((p) => p.hasAcceptedAccess) ||
    assignedProjectsFullList[0] ||
    null;

  // Key form state by activeProject + selectedRequirement (ADV-REQ-STATE-01)
  const activeDraftKey = `${activeProject?.id || activeProject?.project_id || 'none'}::${
    selectedRequirement?.id || selectedRequirement?.code || 'general'
  }`;
  const currentDraft = adviceDraftsByKey[activeDraftKey] || {
    comments: '',
    recommendation: '',
    referenceAttachment: '',
  };
  const advisorComments = currentDraft.comments;
  const recommendation = currentDraft.recommendation;
  const referenceAttachment = currentDraft.referenceAttachment;

  const updateCurrentDraft = (field, value) => {
    setAdviceDraftsByKey((prev) => ({
      ...prev,
      [activeDraftKey]: {
        ...(prev[activeDraftKey] || { comments: '', recommendation: '', referenceAttachment: '' }),
        [field]: value,
      },
    }));
  };

  // Clear previous requirement's submit error when switching project or requirement
  useEffect(() => {
    setAdviceSubmitError(null);
  }, [activeDraftKey]);

  // Load real project attachments for Permitted Project Resources (RESOURCE-01)
  useEffect(() => {
    let isMounted = true;
    const pid = activeProject?.id || activeProject?.project_id;
    if (!pid) {
      setProjectAttachments([]);
      setResourcesError(null);
      return () => {
        isMounted = false;
      };
    }
    setResourcesError(null);
    getProjectAttachments(pid)
      .then((list) => {
        if (isMounted) {
          setProjectAttachments(Array.isArray(list) ? list : []);
          setResourcesError(null);
        }
      })
      .catch((err) => {
        if (isMounted) {
          setProjectAttachments([]);
          setResourcesError(formatApiErrorMessage(err, 'permitted project resources'));
        }
      });
    return () => {
      isMounted = false;
    };
  }, [activeProject]);

  const handleOpenResource = async (doc) => {
    const pid = activeProject?.id || activeProject?.project_id;
    const attId = doc?.attachment_id || doc?.id;
    if (!pid || !attId) {
      showToast('Resource unavailable: Document identifier is missing.');
      return;
    }
    setOpeningResourceId(attId);
    try {
      await openProjectAttachment(pid, attId);
    } catch (err) {
      try {
        await downloadProjectAttachment(pid, attId, doc?.original_filename || doc?.filename || 'document.pdf');
        showToast('Resource downloaded successfully.');
      } catch (dlErr) {
        showToast(`Failed to open resource: ${formatApiErrorMessage(dlErr || err, 'Server error')}`);
      }
    } finally {
      setOpeningResourceId(null);
    }
  };

  // Real Reviews List loaded live from PostgreSQL backend
  const [reviewsList, setReviewsList] = useState([]);
  const [clarificationRequests, setClarificationRequests] = useState([]);
  const [replyDrafts, setReplyDrafts] = useState({});
  const [replyingClarificationId, setReplyingClarificationId] = useState(null);

  const loadProjectAdviceList = async (pid) => {
    if (!pid) {
      setReviewsList([]);
      setClarificationRequests([]);
      return;
    }
    try {
      const live = await getProjectAdvice(pid);
      if (Array.isArray(live)) {
        const mapped = live.map((item) => ({
          id: `ADV-${item.advice_id}`,
          advice_id: item.advice_id,
          requirement_id: item.requirement_id ?? null,
          requirement_code: item.requirement_code ?? null,
          project: activeProject?.name || `Project ${item.project_id}`,
          projectId: item.project_id,
          projectCode: activeProject?.project_code || activeProject?.id || `PRJ-${item.project_id}`,
          requirement: item.title,
          reqCode: item.requirement_code || `ADV-${item.advice_id}`,
          source: item.source_links?.[0]?.source_title || 'Regulatory Standard',
          authority: 'Compliance Authority',
          adviceSubmitted: item.advice_text,
          recommendation: item.recommendation,
          comments: item.advice_text,
          referenceAttachment: item.assumptions || '',
          attachment: item.assumptions || '',
          date: item.submitted_at
            ? new Date(item.submitted_at).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })
            : 'Recently',
          dateSubmitted: item.submitted_at
            ? new Date(item.submitted_at).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })
            : 'Recently',
          status: item.display_status || (item.advice_status === 'REVIEWED' ? 'Accepted' : 'Pending Review'),
          statusColor: item.advice_status === 'REVIEWED'
            ? 'bg-emerald-950/60 text-emerald-400 border-emerald-800/80'
            : 'bg-blue-950/60 text-blue-400 border-blue-800/80',
          dotColor: item.advice_status === 'REVIEWED' ? 'bg-emerald-400' : 'bg-blue-400',
          advisor: item.advisor_name || userName,
          advisorName: item.advisor_name || userName,
          expertise: currentExpertise.name,
        }));
        setReviewsList(mapped);

        // Fetch clarification threads for persisted advice items (UAT-CLARIFICATION-01)
        const adviceWithIds = live.filter((item) => item.advice_id && String(item.advice_id).length <= 11);
        if (adviceWithIds.length > 0) {
          const threads = await Promise.all(
            adviceWithIds.map(async (item) => {
              try {
                const list = await getAdviceClarifications(pid, item.advice_id);
                return (Array.isArray(list) ? list : []).map((c) => ({
                  ...c,
                  advice_id: item.advice_id,
                  project_id: pid,
                  project_name: activeProject?.name || `Project ${pid}`,
                  advice_title: item.title,
                }));
              } catch (_) {
                return [];
              }
            })
          );
          setClarificationRequests(threads.flat());
        } else {
          setClarificationRequests([]);
        }
      } else {
        setReviewsList([]);
        setClarificationRequests([]);
      }
    } catch (err) {
      console.warn('[AdvisorDashboardView] Failed to load advice:', err?.message);
      setAdvisorLoadError(formatApiErrorMessage(err, 'Unable to load submitted project advice.'));
      setReviewsList([]);
      setClarificationRequests([]);
    }
  };

  const handleReplyClarification = async (clarif) => {
    const key = clarif.clarification_id || clarif.id;
    const replyText = (replyDrafts[key] || '').trim();
    if (replyText.length < 3) {
      showToast('Please enter a clarification response (min 3 chars).');
      return;
    }
    setReplyingClarificationId(key);
    try {
      await replyToAdviceClarification(clarif.project_id, clarif.advice_id, key, { reply: replyText });
      showToast('Clarification reply persisted to backend!');
      setReplyDrafts((prev) => ({ ...prev, [key]: '' }));
      await loadProjectAdviceList(clarif.project_id);
      await fetchUserNotifications();
    } catch (err) {
      showToast(`Reply failed: ${formatApiErrorMessage(err, 'Server error')}`);
    } finally {
      setReplyingClarificationId(null);
    }
  };

  useEffect(() => {
    const pid = activeProject?.id || activeProject?.project_id;
    if (pid) {
      loadProjectAdviceList(pid);
    } else {
      setReviewsList([]);
    }
  }, [activeProject]);

  // Handle Advice Submission with live API persistence and fallback audit logging (ADVICE-02)
  const handleSubmitAdvice = async () => {
    const text = advisorComments.trim();
    const rec = recommendation.trim();
    if (text.length < 5 || rec.length < 5) {
      showToast('Please provide both comments (min 5 chars) and recommendation (min 5 chars).');
      return;
    }

    const targetProjObj = activeProject || assignedProjectsFullList.find((p) => p.hasAcceptedAccess) || assignedProjectsFullList[0];
    const targetProjId = targetProjObj?.id || targetProjObj?.project_id;
    if (!targetProjId) {
      showToast('No active project selected. Please select an assigned project before submitting advice.');
      return;
    }

    if (targetProjObj && !targetProjObj.hasAcceptedAccess) {
      const msg = 'Invitation acceptance required: You cannot submit regulatory advice until you accept the project invitation.';
      setAdviceSubmitError(msg);
      showToast(msg);
      return;
    }

    const reqNumericId =
      typeof selectedRequirement?.requirement_id === 'number'
        ? selectedRequirement.requirement_id
        : Number.isInteger(Number(selectedRequirement?.requirement_id)) && Number(selectedRequirement?.requirement_id) > 0
        ? Number(selectedRequirement.requirement_id)
        : undefined;
    const reqCode = selectedRequirement?.requirement_code || selectedRequirement?.code || undefined;
    const reqTitle = selectedRequirement?.title || selectedRequirement?.requirement || 'Advisory Compliance Review';
    const title = reqTitle.length >= 3 ? reqTitle : `Review: ${reqTitle}`;

    const apiPayload = {
      title,
      ...(reqNumericId !== undefined ? { requirement_id: reqNumericId } : {}),
      ...(reqCode ? { requirement_code: reqCode } : {}),
      advice_text: text,
      recommendation: rec,
      assumptions: referenceAttachment.trim() || 'No explicit operational assumptions noted.',
      advice_status: 'SUBMITTED',
      advisor_name: userName || 'Advisor',
      advisor_email: userEmail || '',
      advisor_organization: currentExpertise?.name || 'Regulatory Advisory',
      source_links: selectedRequirement?.source_id ? [
        {
          source_id: selectedRequirement.source_id,
          reference_note: referenceAttachment.trim() || (typeof selectedRequirement.source === 'string' ? selectedRequirement.source : (selectedRequirement.source?.source_title || selectedRequirement.source_title || 'Regulatory Citation')),
        }
      ] : [],
    };

    setIsSubmittingAdvice(true);
    setAdviceSubmitError(null);

    try {
      await submitProjectAdvice(targetProjId, apiPayload);
      showToast(`Advice submitted successfully for "${title}"!`);
      await loadProjectAdviceList(targetProjId);
      await loadScopedRequirements();

      // Clear only the current requirement's draft upon verified backend persistence
      setAdviceDraftsByKey((prev) => ({
        ...prev,
        [activeDraftKey]: { comments: '', recommendation: '', referenceAttachment: '' },
      }));
      setAdviceSubmitError(null);
      setActiveTab('Dashboard');
    } catch (err) {
      // ADV-API-01: Cease local success simulation; surface actual server error without falsifying submitted metrics
      console.warn('[AdvisorDashboardView] Live POST /advice failed:', err?.message);
      const errMsg = formatApiErrorMessage(err, 'Server error');
      setAdviceSubmitError(`Advice submission failed (POST /projects/${targetProjId}/advice): ${errMsg}`);
      showToast(`Submission failed: ${errMsg}`);
    } finally {
      setIsSubmittingAdvice(false);
    }
  };

  // Live Notifications State (UAT-NOTIFICATION-01)
  const [notificationsList, setNotificationsList] = useState([]);
  const [notificationsError, setNotificationsError] = useState(null);

  const fetchUserNotifications = async () => {
    try {
      setNotificationsError(null);
      const live = await getUserNotifications();
      const normalized = (Array.isArray(live) ? live : []).map((n, i) => ({
        id: n.notification_id || n.id || `notif-${i}`,
        notification_id: n.notification_id || n.id,
        text: n.message || n.title || n.text || 'Platform notification',
        read: Boolean(n.is_read ?? n.read),
        createdAt: n.created_at || null,
        tab: n.tab || (String(n.type || '').toUpperCase().includes('INVIT') ? 'Invitations' : String(n.type || '').toUpperCase().includes('CLARIF') ? 'My Advice & Reviews' : null),
      }));
      setNotificationsList(normalized);
    } catch (err) {
      setNotificationsError(formatApiErrorMessage(err, 'Unable to load notifications.'));
    }
  };

  useEffect(() => {
    fetchUserNotifications();
  }, [currentUser]);

  const unreadCount = notificationsList.filter((n) => !n.read).length;

  const handleNotificationClick = async (item) => {
    setNotificationsList((prev) =>
      prev.map((n) => (n.id === item.id ? { ...n, read: true } : n))
    );
    if (item.notification_id) {
      markNotificationRead(item.notification_id).catch(() => {});
    }
    setIsNotificationOpen(false);
    if (item.tab) {
      setActiveTab(item.tab);
    }
  };

  const handleMarkAllRead = async () => {
    setNotificationsList((prev) => prev.map((n) => ({ ...n, read: true })));
    markAllNotificationsRead().catch(() => {});
  };

  // Scoped Requirements List loaded strictly per accepted project (GET /advisors/me/requirements)
  const [requirementsList, setRequirementsList] = useState([]);
  const [requirementsError, setRequirementsError] = useState(null);

  const loadScopedRequirements = async () => {
    const pid = activeProject?.project_id || activeProject?.project_code || activeProject?.id;
    if (!pid || !activeProject?.hasAcceptedAccess) {
      setRequirementsList([]);
      setRequirementsError(null);
      return;
    }
    try {
      setRequirementsError(null);
      const live = await getAdvisorProjectRequirements(pid);
      const mapped = (Array.isArray(live) ? live : []).map((r, i) => ({
        id: r.requirement_code || String(r.requirement_id || `REQ-${i + 1}`),
        requirement_id: r.requirement_id,
        requirement_code: r.requirement_code || `REQ-${i + 1}`,
        code: r.requirement_code || `REQ-${i + 1}`,
        title: r.requirement_title || r.title || 'Regulatory requirement',
        requirement: r.requirement_title || r.title || 'Regulatory requirement',
        projectName: r.project_name || activeProject?.name || 'Assigned Compliance Project',
        projectCode: r.project_code || activeProject?.project_code || activeProject?.id || '',
        description: r.requirement_text || r.applicability_notes || 'Project-mapped regulatory obligation.',
        source: r.source_title
          ? `${r.source_title}${r.section_reference ? ` (${r.section_reference})` : ''}`
          : (r.section_reference || r.source_code || 'Assigned Regulatory Source'),
        source_id: r.source_id,
        jurisdiction: r.jurisdiction || activeProject?.jurisdiction || '',
        applicability_status: r.applicability_status || 'UNDER_REVIEW',
        requirement_status: r.requirement_status || 'OPEN',
        status: r.requirement_status || 'OPEN',
      }));
      setRequirementsList(mapped);
    } catch (err) {
      setRequirementsList([]);
      setRequirementsError(formatApiErrorMessage(err, 'Unable to load project regulatory requirements.'));
    }
  };

  useEffect(() => {
    loadScopedRequirements();
  }, [activeProject]);

  // 4 Metric Stat Cards computed from live assigned projects & requirements
  const submittedCount = reviewsList.filter((r) => r.status === 'Submitted' || r.status === 'Accepted' || r.status === 'Pending Review').length;
  const assignedCount = assignedProjectsFullList.filter((p) => p.hasAcceptedAccess).length;
  const pendingCount = requirementsList.filter((r) => {
    const reqSt = String(r.requirement_status || r.status || 'OPEN').toUpperCase();
    if (reqSt === 'COMPLETED') return false;
    const hasSubmittedAdvice = reviewsList.some(
      (rev) =>
        (rev.requirement_id && r.requirement_id && Number(rev.requirement_id) === Number(r.requirement_id)) ||
        (rev.requirement_code && r.requirement_code && String(rev.requirement_code) === String(r.requirement_code))
    );
    return !hasSubmittedAdvice;
  }).length;
  const metricsData = [
    {
      label: 'Assigned Projects',
      val: String(assignedCount).padStart(2, '0'),
      sub: assignedCount > 0 ? 'Explicitly granted access' : 'No projects assigned yet',
    },
    {
      label: 'Pending Advice',
      val: String(pendingCount).padStart(2, '0'),
      sub: pendingCount > 0 ? 'Requirements awaiting advice' : 'All requirements reviewed',
    },
    {
      label: 'Submitted Advice',
      val: String(submittedCount).padStart(2, '0'),
      sub: 'Current expertise profile',
    },
    {
      label: 'Pending Invitations',
      val: String(
        inboxInvitations.filter(
          (i) => (i.invitation_status || i.status || 'PENDING').toUpperCase() === 'PENDING'
        ).length
      ).padStart(2, '0'),
      sub: 'Actionable builder requests',
    },
  ];



  return (
    <div className="min-h-screen w-full flex flex-col font-sans bg-[#0f1013] text-slate-100">
      {/* Toast Notification Banner */}
      {toastMsg && (
        <div className="fixed top-16 right-6 z-50 bg-[#1e1c18] text-white px-4 py-3 rounded-md shadow-2xl flex items-center gap-2.5 animate-fadeIn font-semibold text-xs sm:text-sm border border-amber-500/50">
          <Check className="w-5 h-5 text-amber-400 shrink-0" />
          <span>{toastMsg}</span>
        </div>
      )}

      {/* Top Header Navbar */}
      <header className="w-full border-b border-slate-800 bg-[#16181d] px-4 sm:px-6 py-3 flex items-center justify-between sticky top-0 z-40">
        {/* Left Section: Sidebar Toggle + FRT Logo */}
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => setIsSidebarOpen(!isSidebarOpen)}
            className="p-1.5 rounded-md text-slate-300 hover:bg-slate-800 transition-colors cursor-pointer"
            title="Toggle Sidebar"
          >
            <Menu className="w-5 h-5" />
          </button>

          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-md bg-[#7c4a27] text-white font-black text-xs flex items-center justify-center tracking-tighter shadow-sm border border-amber-400/30">
              F
            </div>
            <div className="flex flex-col text-left">
              <span className="font-extrabold tracking-wider text-xs sm:text-sm text-slate-100 leading-none">
                FinRegTech
              </span>
              <span className="text-[10px] font-mono tracking-widest text-amber-400 uppercase mt-0.5">
                SHIPYARD
              </span>
            </div>
          </div>
        </div>

        {/* Center Title Badge */}
        {/* Center Search Bar matching media_1791957465637_d7afbed5.png */}
        <div className="hidden md:flex items-center relative w-64 lg:w-80">
          <Search className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search accessible proj"
            className="w-full bg-[#101216] border border-slate-800 rounded-md pl-9 pr-4 py-1.5 text-xs text-slate-300 placeholder-slate-500 focus:outline-none focus:border-amber-500/60"
          />
        </div>

        {/* Right Controls: Expertise Badge, Change Expertise, Notifications & User Profile */}
        <div className="flex items-center gap-3">
          {/* Active Expertise Pill Badge */}
          <div className="hidden sm:inline-flex items-center gap-2 px-3 py-1 rounded-full text-xs font-semibold bg-[#241c12] border border-amber-600/40 text-amber-400">
            <span className="w-1.5 h-1.5 rounded-full bg-amber-400" />
            <span>{currentExpertise.name}</span>
          </div>

          {/* Change Expertise Button */}
          {onChangeExpertise && (
            <button
              type="button"
              onClick={onChangeExpertise}
              className="px-3 py-1.5 rounded-md border border-slate-700 bg-slate-800/80 hover:bg-slate-700 text-slate-200 text-xs font-semibold transition-colors cursor-pointer"
            >
              Change Expertise
            </button>
          )}

          {/* Notification Bell with interactive dropdown (DEF-05 / UAT-NOTIFICATION-01) */}
          <div className="relative">
            <button
              type="button"
              onClick={() => {
                const opening = !isNotificationOpen;
                setIsNotificationOpen(opening);
                setIsUserMenuOpen(false);
                if (opening) fetchUserNotifications();
              }}
              title="Notifications"
              className="p-2 text-slate-400 hover:text-white transition-colors cursor-pointer relative"
            >
              <Bell className="w-5 h-5 text-slate-300" />
              {unreadCount > 0 && (
                <span className="absolute -top-0.5 -right-0.5 min-w-[18px] h-[18px] px-1 rounded-full bg-amber-400 text-slate-950 font-extrabold text-[10px] flex items-center justify-center border-2 border-[#16181d]">
                  {unreadCount}
                </span>
              )}
            </button>

            {isNotificationOpen && (
              <div className="absolute right-0 mt-3 w-80 sm:w-[350px] rounded-2xl bg-[#16181d] border border-slate-700/80 shadow-2xl overflow-hidden z-50 text-left animate-fadeIn">
                <div className="px-6 pt-5 pb-3 flex items-center justify-between border-b border-slate-800">
                  <h3 className="text-base sm:text-lg font-bold text-white">Notifications</h3>
                  {unreadCount > 0 && (
                    <button
                      type="button"
                      onClick={handleMarkAllRead}
                      className="text-xs text-amber-400 hover:text-amber-300 font-semibold cursor-pointer"
                    >
                      Mark all as read
                    </button>
                  )}
                </div>
                <div className="divide-y divide-slate-800/80 max-h-80 overflow-y-auto">
                  {notificationsError ? (
                    <div className="px-6 py-5 text-xs text-rose-300 flex items-center justify-between gap-2">
                      <span>Unable to load notifications: {notificationsError}</span>
                      <button type="button" onClick={fetchUserNotifications} className="text-amber-400 underline cursor-pointer shrink-0">
                        Retry
                      </button>
                    </div>
                  ) : notificationsList.length === 0 ? (
                    <div className="px-6 py-6 text-center text-xs text-slate-400">
                      No notifications yet.
                    </div>
                  ) : (
                    notificationsList.map((item) => (
                      <div
                        key={item.id}
                        onClick={() => handleNotificationClick(item)}
                        className={`px-6 py-4 flex items-center justify-between gap-3 text-sm transition-colors cursor-pointer ${
                          item.read
                            ? 'text-slate-400 hover:bg-white/[0.04]'
                            : 'text-slate-100 font-semibold bg-amber-500/[0.04] hover:bg-amber-500/[0.08]'
                        }`}
                      >
                        <div className="flex items-center gap-3">
                          <span
                            className={`w-2 h-2 rounded-full shrink-0 ${
                              item.read ? 'bg-slate-600' : 'bg-amber-400'
                            }`}
                          />
                          <div>
                            <span className="block">{item.text}</span>
                            {item.createdAt && (
                              <span className="text-[10px] font-mono text-slate-500">
                                {new Date(item.createdAt).toLocaleString('en-GB')}
                              </span>
                            )}
                          </div>
                        </div>
                        {!item.read && (
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 font-mono shrink-0">
                            New
                          </span>
                        )}
                      </div>
                    ))
                  )}
                </div>
              </div>
            )}
          </div>

          {/* User Profile Dropdown (DEF-03) */}
          <div className="relative">
            <button
              type="button"
              onClick={() => {
                setIsUserMenuOpen(!isUserMenuOpen);
                setIsNotificationOpen(false);
              }}
              className="flex items-center gap-2.5 p-1.5 rounded-md border border-slate-800 bg-slate-900/60 hover:border-slate-700 transition-all cursor-pointer"
            >
              <div className="w-8 h-8 rounded-md bg-[#7c4a27] text-white font-bold text-xs flex items-center justify-center border border-amber-300/40">
                {userInitials}
              </div>
              <span className="text-sm font-semibold hidden md:inline-block text-slate-100">
                {userName}
              </span>
              <ChevronDown className="w-4 h-4 text-slate-400" />
            </button>

            {isUserMenuOpen && (
              <div className="absolute right-0 mt-2 w-64 rounded-xl shadow-2xl border border-slate-800 bg-[#1a1c22] text-slate-200 overflow-hidden z-50 animate-fadeIn text-left">
                <div className="p-4 border-b border-slate-800">
                  <p className="font-bold text-sm text-slate-100">{userName}</p>
                  <p className="text-slate-400 text-xs mt-0.5">{userEmail}</p>
                  <div className="mt-2.5 flex items-center gap-2">
                    <span className="inline-block px-2.5 py-0.5 border border-amber-600/40 bg-amber-500/10 text-amber-400 text-[11px] font-mono rounded">
                      {currentExpertise.name}
                    </span>
                  </div>
                </div>

                <div className="py-1">
                  {onChangeExpertise && (
                    <button
                      type="button"
                      onClick={() => {
                        setIsUserMenuOpen(false);
                        onChangeExpertise();
                      }}
                      className="w-full flex items-center gap-2 px-4 py-2 text-xs text-slate-300 hover:bg-slate-800 cursor-pointer"
                    >
                      <Sliders className="w-3.5 h-3.5 text-amber-400" />
                      <span>Configure Expertise Profile</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={async () => {
                      await logoutUser();
                      if (onSignOut) onSignOut();
                    }}
                    className="w-full flex items-center gap-2 px-4 py-2.5 text-xs sm:text-sm font-semibold text-rose-400 hover:bg-rose-950/30 transition-colors cursor-pointer"
                  >
                    <LogOut className="w-4 h-4 shrink-0" />
                    <span>Log out</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </header>

      {/* Main Workspace Body */}
      <div className="flex-1 flex w-full">
        {/* Left Sidebar Navigation matching media_1791949893756_6c538f7d.png */}
        <aside
          className={`${
            isSidebarOpen ? 'w-64' : 'w-16'
          } transition-all duration-300 border-r border-slate-800 bg-[#121316] flex flex-col justify-between p-3 z-30 shrink-0`}
        >
          <div className="space-y-4">
            {isSidebarOpen && (
              <div className="px-3 pt-3 text-left">
                <span className="text-[10px] font-mono font-extrabold tracking-widest text-slate-500 uppercase">
                  ADVISOR NAVIGATION
                </span>
              </div>
            )}

            <nav className="space-y-1 text-left">
              {[
                { name: 'Dashboard', icon: LayoutGrid },
                {
                  name: 'Invitations',
                  icon: Mail,
                  badge: inboxInvitations.filter(
                    (i) => (i.invitation_status || i.status || 'PENDING').toUpperCase() === 'PENDING'
                  ).length,
                },
                { name: 'My Projects', icon: Folder },
                { name: 'Requirements', icon: Shield },
                { name: 'My Advice & Reviews', icon: FileText },
                { name: 'Settings', icon: Settings },
              ].map((item) => {
                const Icon = item.icon;
                const isActive = activeTab === item.name;

                return (
                  <button
                    key={item.name}
                    type="button"
                    onClick={() => setActiveTab(item.name)}
                    className={`w-full flex items-center justify-between px-3.5 py-2.5 rounded-md text-xs sm:text-sm font-semibold transition-all cursor-pointer ${
                      isActive
                        ? 'bg-[#2a1d12] text-amber-400 border border-amber-600/50 shadow-sm'
                        : 'text-slate-400 hover:bg-slate-800/60 hover:text-slate-200 border border-transparent'
                    }`}
                  >
                    <div className="flex items-center gap-3 truncate">
                      <Icon
                        className={`w-4 h-4 shrink-0 ${
                          isActive ? 'text-amber-400' : 'text-slate-400'
                        }`}
                      />
                      {isSidebarOpen && (
                        <span className="truncate">{item.name}</span>
                      )}
                    </div>
                    {isSidebarOpen && item.badge > 0 && (
                      <span className="px-1.5 py-0.5 rounded-full bg-amber-500/20 text-amber-300 border border-amber-500/40 text-[10px] font-mono">
                        {item.badge}
                      </span>
                    )}
                  </button>
                );
              })}
            </nav>
          </div>

          {/* Bottom Sidebar Status matching media_1791954134407_7946b208.png */}
          {isSidebarOpen && (
            <div className="pt-4 border-t border-slate-800/80 text-left px-3 space-y-1.5">
              <div className="flex items-center gap-2">
                <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
                <span className="text-xs text-slate-300 font-medium">
                  All systems operational
                </span>
              </div>
              <div className="text-[10px] text-slate-500 font-mono leading-tight">
                <p>FinRegTech ShipYard</p>
                <p className="text-slate-600">Prototype · September 2026</p>
              </div>
              <div className="pt-2">
                <button
                  type="button"
                  onClick={async () => {
                    await logoutUser();
                    if (onSignOut) onSignOut();
                  }}
                  className="inline-flex items-center gap-1.5 text-xs text-slate-400 hover:text-rose-400 transition-colors cursor-pointer"
                >
                  <span>←</span>
                  <span>Logout</span>
                </button>
              </div>
            </div>
          )}
        </aside>

        {/* Advisor Main Workspace Content Container */}
        <main className="flex-1 p-4 sm:p-6 lg:p-8 max-w-7xl mx-auto space-y-6 overflow-x-hidden text-left">
          {advisorLoadError && (
            <div className="p-4 rounded-xl border border-rose-500/40 bg-rose-950/30 text-rose-200 text-xs sm:text-sm flex items-start justify-between gap-3 animate-fadeIn">
              <div className="flex items-start gap-2.5">
                <AlertTriangle className="w-5 h-5 text-rose-400 shrink-0 mt-0.5" />
                <div>
                  <p className="font-bold text-rose-300">Advisor Workspace Data Error</p>
                  <p className="text-slate-300 text-xs mt-1 leading-relaxed">{advisorLoadError}</p>
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    fetchInboxInvitations();
                    fetchAssignedProjects();
                  }}
                  className="px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer transition-colors"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  Retry
                </button>
                <button
                  type="button"
                  onClick={() => setAdvisorLoadError(null)}
                  className="text-xs text-rose-400 hover:text-white cursor-pointer px-2 py-1 rounded border border-rose-800/60"
                >
                  Dismiss
                </button>
              </div>
            </div>
          )}

          {/* TAB 1: UNIFIED ADVISOR DASHBOARD matching media_1791949893756_6c538f7d.png */}
          {activeTab === 'Dashboard' && (
            <div className="space-y-6 animate-fadeIn">
              {/* Header Titles matching screenshot */}
              <div>
                <span className="text-[11px] font-mono font-bold tracking-widest text-slate-400 uppercase block mb-1">
                  UNIFIED ADVISOR DASHBOARD
                </span>
                <h1 className="text-3xl sm:text-4xl font-extrabold tracking-tight text-white">
                  Welcome back, {userFirstName}
                </h1>
                <p className="text-xs sm:text-sm text-slate-400 mt-1 font-normal">
                  {currentExpertise.name} · {currentExpertise.subtitle}
                </p>
              </div>

              {/* 4 Metric Stat Cards matching media_1791949893756_6c538f7d.png */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                {metricsData.map((m) => (
                  <div
                    key={m.label}
                    className="p-5 rounded-2xl border border-slate-800/90 bg-[#16181d] shadow-md hover:border-slate-700 transition-all text-left"
                  >
                    <p className="text-xs font-semibold text-slate-400">
                      {m.label}
                    </p>
                    <p className="text-3xl sm:text-4xl font-black mt-2 tracking-tight text-white">
                      {m.val}
                    </p>
                    <p className="text-xs mt-1.5 font-normal text-slate-500">
                      {m.sub}
                    </p>
                  </div>
                ))}
              </div>

              {/* My Assigned Projects Section matching media_1791949893756_6c538f7d.png */}
              <div className="rounded-2xl border border-slate-800/90 bg-[#16181d] p-6 shadow-lg text-left">
                {/* Header row with Title and 'View all projects' button */}
                <div className="flex items-center justify-between pb-4 border-b border-slate-800/80 mb-4">
                  <div>
                    <h2 className="text-lg sm:text-xl font-bold tracking-tight text-white">
                      My Assigned Projects
                    </h2>
                    <p className="text-xs text-slate-400 mt-0.5 font-normal">
                      {currentExpertise.workspaceText ||
                        `Projects permitted for the active ${currentExpertise.name} workspace.`}
                    </p>
                  </div>

                  <button
                    type="button"
                    onClick={() => setActiveTab('My Projects')}
                    className="px-3.5 py-1.5 rounded-md border border-slate-700 bg-slate-800/80 hover:bg-slate-700 text-slate-200 text-xs font-semibold cursor-pointer transition-colors"
                  >
                    View all projects
                  </button>
                </div>

                {/* Table or Empty State (DEF-01) */}
                {assignedProjectsFullList.length === 0 ? (
                  <div className="py-12 px-6 text-center border border-dashed border-slate-800 rounded-xl bg-slate-900/30">
                    <Folder className="w-10 h-10 text-slate-600 mx-auto mb-3 stroke-[1.5]" />
                    <h3 className="text-base font-bold text-slate-200">No Projects Assigned Yet</h3>
                    <p className="text-xs text-slate-400 mt-1 max-w-md mx-auto">
                      You are not currently assigned to any regulatory compliance projects. When a Project Owner invites you to review their project, it will appear here.
                    </p>
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs sm:text-sm border-collapse min-w-[700px]">
                      <thead>
                        <tr className="text-[10px] font-mono font-bold uppercase tracking-wider text-slate-500 pb-3">
                          <th className="py-2.5 px-3">PROJECT NAME</th>
                          <th className="py-2.5 px-3">COMPANY</th>
                          <th className="py-2.5 px-3">PROJECT STATUS</th>
                          <th className="py-2.5 px-3">RELEVANT EXPERTISE / DOMAIN</th>
                          <th className="py-2.5 px-3">NEXT ACTION</th>
                          <th className="py-2.5 px-3 text-right"></th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/60 font-medium">
                        {assignedProjectsFullList.map((proj) => (
                          <tr key={proj.id} className="hover:bg-slate-800/20 transition-colors">
                            {/* Project Name */}
                            <td className="py-4 px-3">
                              <div className="font-bold text-white text-sm">
                                {proj.name}
                              </div>
                              <div className="text-[11px] font-mono text-slate-500 mt-0.5">
                                {proj.id}
                              </div>
                            </td>

                            {/* Company */}
                            <td className="py-4 px-3 text-slate-300 font-medium text-xs sm:text-sm">
                              {proj.company}
                            </td>

                            {/* Project Status */}
                            <td className="py-4 px-3">
                              <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-bold border ${proj.statusColor}`}>
                                <span className={`w-1.5 h-1.5 rounded-full ${proj.dotColor}`} />
                                <span>{proj.status}</span>
                              </span>
                            </td>

                            {/* Relevant Expertise / Domain */}
                            <td className="py-4 px-3 text-slate-300 font-medium text-xs sm:text-sm">
                              {proj.domain}
                            </td>

                            {/* Next Action */}
                            <td className="py-4 px-3 text-slate-300 font-medium text-xs sm:text-sm">
                              {proj.nextAction}
                            </td>

                            {/* Action link */}
                            <td className="py-4 px-3 text-right">
                              <button
                                type="button"
                                onClick={() => {
                                  setSelectedProject(proj.id);
                                  setActiveTab('My Projects');
                                }}
                                className="text-xs sm:text-sm font-semibold text-slate-300 hover:text-white inline-flex items-center gap-1 cursor-pointer transition-colors"
                              >
                                <span>Open Project</span>
                                <span>→</span>
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {/* Bottom Two Cards: Recent Activity & Pending Work matching screenshot */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                {/* LEFT CARD: Recent Activity */}
                <div className="rounded-2xl border border-slate-800/90 bg-[#16181d] p-6 shadow-lg flex flex-col justify-between text-left">
                  <div>
                    <div className="flex items-center justify-between pb-4 border-b border-slate-800/80 mb-4">
                      <h2 className="text-base sm:text-lg font-bold tracking-tight text-white">
                        Recent Activity
                      </h2>
                      <button
                        type="button"
                        onClick={() => setActiveTab('My Advice & Reviews')}
                        className="px-3 py-1.5 rounded-md border border-slate-700 bg-slate-800/80 hover:bg-slate-700 text-slate-200 text-xs font-semibold cursor-pointer transition-colors"
                      >
                        View advice history
                      </button>
                    </div>

                    <div className="space-y-3.5 text-xs sm:text-sm">
                      {reviewsList.length === 0 ? (
                        <div className="py-8 text-center text-xs text-slate-500 font-medium">
                          No recent activity recorded. New project invitations and updates will appear here.
                        </div>
                      ) : (
                        reviewsList.slice(0, 3).map((act, idx) => (
                          <div key={idx} className="flex items-start gap-3 text-slate-300">
                            <span className="w-1.5 h-1.5 rounded-full bg-amber-400 mt-1.5 shrink-0" />
                            <div>
                              <p className="font-semibold text-white">
                                {act.adviceSubmitted ? act.adviceSubmitted.slice(0, 45) + '...' : `Advice submitted for ${act.requirement}`}
                              </p>
                              <p className="text-xs text-slate-500 mt-0.5">
                                {act.project} · {act.date}
                              </p>
                            </div>
                          </div>
                        ))
                      )}
                    </div>
                  </div>
                </div>

                {/* RIGHT CARD: Pending Work */}
                <div className="rounded-2xl border border-slate-800/90 bg-[#16181d] p-6 shadow-lg flex flex-col justify-between text-left">
                  <div>
                    <div className="flex items-center justify-between pb-4 border-b border-slate-800/80 mb-4">
                      <h2 className="text-base sm:text-lg font-bold tracking-tight text-white">
                        Pending Work
                      </h2>
                      <button
                        type="button"
                        onClick={() => setActiveTab('Requirements')}
                        className="px-3 py-1.5 rounded-md border border-slate-700 bg-slate-800/80 hover:bg-slate-700 text-slate-200 text-xs font-semibold cursor-pointer transition-colors"
                      >
                        Open requirements
                      </button>
                    </div>

                    <div className="space-y-3.5 text-xs sm:text-sm">
                      {(() => {
                        const acceptedActionProjects = assignedProjectsFullList.filter((p) => p.hasAcceptedAccess);
                        if (acceptedActionProjects.length === 0) {
                          return (
                            <div className="py-8 text-center text-xs text-slate-500 font-medium">
                              No pending advisor reviews or actions at this time.
                            </div>
                          );
                        }
                        return acceptedActionProjects.slice(0, 2).map((proj, idx) => (
                          <div key={proj.project_code || proj.id || idx} className="flex items-center justify-between gap-3 p-3 rounded-xl bg-slate-900/60 border border-slate-800">
                            <div>
                              <div className="flex items-center gap-2">
                                <span className="text-[10px] font-mono font-bold text-amber-400 uppercase">
                                  {proj.status || 'Active'}
                                </span>
                                <span className="text-xs text-slate-500">· {proj.name}</span>
                              </div>
                              <p className="font-bold text-white text-xs sm:text-sm mt-0.5">
                                Review requirements for {proj.name}
                              </p>
                            </div>
                            <button
                              type="button"
                              onClick={() => {
                                setSelectedProject(proj);
                                setActiveTab('Requirements');
                              }}
                              className="px-3 py-1 rounded-md bg-amber-500/20 text-amber-300 border border-amber-500/40 hover:bg-amber-500/30 text-xs font-bold cursor-pointer transition-colors"
                            >
                              Review
                            </button>
                          </div>
                        ));
                      })()}
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* TAB: INVITATIONS VIEW (DEF-34) */}
          {activeTab === 'Invitations' && (
            <div className="space-y-6 animate-fadeIn">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-800 pb-4">
                <div>
                  <span className="text-[11px] font-mono font-bold tracking-widest text-amber-500 uppercase block mb-1">
                    ADVISOR INBOX
                  </span>
                  <h1 className="text-3xl font-extrabold tracking-tight text-white">
                    Project Invitations
                  </h1>
                  <p className="text-xs sm:text-sm text-slate-400 mt-1">
                    Builder requests inviting you to review regulatory frameworks and provide compliance opinions.
                  </p>
                </div>

                <button
                  type="button"
                  onClick={fetchInboxInvitations}
                  disabled={isLoadingInvitations}
                  className="px-3.5 py-2 rounded-xl border border-slate-800 bg-[#16181d] hover:bg-slate-800 text-slate-200 text-xs font-semibold flex items-center gap-2 cursor-pointer transition-colors self-start sm:self-auto"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${isLoadingInvitations ? 'animate-spin' : ''}`} />
                  <span>Refresh</span>
                </button>
              </div>

              {inboxInvitations.length === 0 ? (
                <div className="text-center py-16 bg-[#16181d] rounded-2xl border border-slate-800/80 p-8 space-y-3">
                  <Mail className="w-12 h-12 text-slate-600 mx-auto" />
                  <h3 className="text-base font-bold text-white">No Invitations Yet</h3>
                  <p className="text-xs text-slate-400 max-w-md mx-auto">
                    When project builders invite you to contribute compliance advice or validate controls, your invitations will appear here.
                  </p>
                </div>
              ) : (
                <div className="rounded-2xl border border-slate-800/90 bg-[#16181d] overflow-hidden shadow-xl">
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs text-slate-300">
                      <thead className="bg-[#121316] text-[11px] font-mono uppercase text-slate-400 border-b border-slate-800">
                        <tr>
                          <th className="px-5 py-3.5 font-bold">Project Name</th>
                          <th className="px-5 py-3.5 font-bold">Builder Credentials</th>
                          <th className="px-5 py-3.5 font-bold">Access Level</th>
                          <th className="px-5 py-3.5 font-bold">Date Received</th>
                          <th className="px-5 py-3.5 font-bold">Status</th>
                          <th className="px-5 py-3.5 font-bold text-right">Action</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/60">
                        {inboxInvitations.map((inv, idx) => {
                          const invId = inv.id || inv.invitation_id || idx;
                          const isPending = (inv.invitation_status || inv.status || 'PENDING').toUpperCase() === 'PENDING';
                          const isAccepting = acceptingInviteId === (inv.id || inv.invitation_id);
                          const bName = inv.builder_name || inv.inviting_user || inv.inviting_builder || 'Jun Developer';
                          const bEmail = inv.builder_email || inv.created_by_email || 'builder@gmail.com';
                          const bOrg = inv.builder_organization || 'FinRegTech ShipYard';
                          const bRole = inv.builder_role || 'Builder / Project Owner';

                          return (
                            <tr key={invId} className="hover:bg-slate-800/30 transition-colors">
                              <td className="px-5 py-4 font-semibold text-white">
                                <div className="flex items-center gap-2">
                                  <Folder className="w-4 h-4 text-amber-400 shrink-0" />
                                  <span>{inv.project_name || inv.projectName || `Project #${inv.project_id || inv.projectId}`}</span>
                                </div>
                                {inv.invitation_notes && (
                                  <p className="text-[11px] text-slate-400 font-normal mt-1 italic">
                                    "{inv.invitation_notes}"
                                  </p>
                                )}
                              </td>
                              <td className="px-5 py-4">
                                <div className="space-y-1 text-left">
                                  <div className="flex items-center gap-2">
                                    <div className="w-6 h-6 rounded-md bg-amber-500/20 text-amber-300 border border-amber-500/30 font-bold text-[10px] flex items-center justify-center shrink-0">
                                      {bName
                                        .split(' ')
                                        .filter(Boolean)
                                        .map((n) => n[0])
                                        .join('')
                                        .slice(0, 2)
                                        .toUpperCase()}
                                    </div>
                                    <span className="font-bold text-white text-xs">{bName}</span>
                                  </div>
                                  <div className="flex items-center gap-1.5 text-[11px] text-amber-400/90 font-mono">
                                    <Mail className="w-3 h-3 text-slate-400 shrink-0" />
                                    <span>{bEmail}</span>
                                  </div>
                                  <div className="text-[10px] text-slate-400 flex items-center gap-1">
                                    <span className="text-slate-300 font-medium">{bOrg}</span>
                                    <span>·</span>
                                    <span className="text-slate-400">{bRole}</span>
                                  </div>
                                </div>
                              </td>
                              <td className="px-5 py-4">
                                <span className="px-2 py-0.5 rounded bg-slate-800 border border-slate-700 text-amber-400 font-mono text-[10px] uppercase font-bold">
                                  {inv.access_level || 'REGULATORY'}
                                </span>
                              </td>
                              <td className="px-5 py-4 text-slate-400 font-mono text-[11px]">
                                {inv.created_at ? new Date(inv.created_at).toLocaleDateString() : 'Recent'}
                              </td>
                              <td className="px-5 py-4">
                                <span
                                  className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-bold border ${
                                    !isPending
                                      ? 'border-emerald-800/80 bg-emerald-950/60 text-emerald-400'
                                      : 'border-amber-800/80 bg-amber-950/60 text-amber-300'
                                  }`}
                                >
                                  <span className={`w-1.5 h-1.5 rounded-full ${!isPending ? 'bg-emerald-400' : 'bg-amber-400 animate-pulse'}`} />
                                  <span>{!isPending ? 'Accepted' : 'Pending'}</span>
                                </span>
                              </td>
                              <td className="px-5 py-4 text-right">
                                {isPending ? (
                                  <button
                                    type="button"
                                    onClick={() => handleAcceptInvitation(inv)}
                                    disabled={isAccepting}
                                    className="px-4 py-2 rounded-xl bg-[#e6a13d] hover:bg-[#d8932f] disabled:opacity-50 text-slate-950 font-bold text-xs cursor-pointer transition-colors shadow-md"
                                  >
                                    {isAccepting ? 'Accepting...' : 'Accept Invitation'}
                                  </button>
                                ) : (
                                  <span className="inline-flex items-center gap-1 text-emerald-400 font-semibold text-xs">
                                    <Check className="w-4 h-4" />
                                    <span>Accepted</span>
                                  </span>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* TAB 2: MY PROJECTS VIEW matching media_1791957465637_d7afbed5.png & media_1791957478401_7ffb2d4c.png */}
          {activeTab === 'My Projects' && (
            selectedProject ? (
              /* PROJECT OVERVIEW VIEW matching Images 1 & 2 (DEF-08, DEF-10) */
              <div className="space-y-6 animate-fadeIn w-full">
                {/* Top Back Navigation */}
                <div>
                  <button
                    type="button"
                    onClick={() => setSelectedProject(null)}
                    className="inline-flex items-center gap-1.5 text-xs sm:text-sm font-medium text-slate-400 hover:text-slate-200 transition-colors cursor-pointer mb-2.5"
                  >
                    <span>←</span>
                    <span>Back to my projects</span>
                  </button>

                  <span className="text-xs font-mono text-slate-500 uppercase tracking-widest block mb-1">
                    {activeProject?.id
                      ? String(activeProject.id).startsWith('PRJ-')
                        ? activeProject.id
                        : `PRJ-${activeProject.id}`
                      : ''}
                  </span>

                  <div className="flex items-center justify-between gap-4">
                    <h1 className="text-3xl sm:text-4xl font-extrabold tracking-tight text-white">
                      {activeProject?.name || 'Assigned Project'}
                    </h1>
                    <span className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold border ${activeProject?.statusColor || 'bg-amber-950/40 text-amber-400 border-amber-800/50'}`}>
                      <span className={`w-1.5 h-1.5 rounded-full ${activeProject?.dotColor || 'bg-amber-400'}`} />
                      <span>{activeProject?.status || 'In Progress'}</span>
                    </span>
                  </div>

                  <p className="text-xs sm:text-sm text-slate-400 mt-1 font-normal max-w-3xl">
                    Permitted project overview for {currentExpertise?.name || 'Advisor'}. Restricted documents and unrelated requirements are not shown.
                  </p>
                </div>

                {/* Metadata Columns Grid */}
                <div className="grid grid-cols-2 md:grid-cols-5 gap-6 py-6 border-y border-slate-800/80 my-4">
                  <div>
                    <span className="text-[10px] font-mono font-bold tracking-widest text-slate-500 uppercase block mb-1.5">
                      COMPANY
                    </span>
                    <p className="text-sm font-semibold text-white">
                      {activeProject?.company || 'FinRegTech ShipYard'}
                    </p>
                  </div>
                  <div>
                    <span className="text-[10px] font-mono font-bold tracking-widest text-slate-500 uppercase block mb-1.5">
                      JURISDICTION
                    </span>
                    <p className="text-sm font-semibold text-amber-300">
                      {activeProject?.jurisdiction || 'Cross-Jurisdictional'}
                    </p>
                  </div>
                  <div>
                    <span className="text-[10px] font-mono font-bold tracking-widest text-slate-500 uppercase block mb-1.5">
                      RELEVANT DOMAIN
                    </span>
                    <p className="text-sm font-semibold text-white">
                      {activeProject?.type || currentExpertise.cleanDomain || 'Financial Crime Compliance'}
                    </p>
                  </div>
                  <div>
                    <span className="text-[10px] font-mono font-bold tracking-widest text-slate-500 uppercase block mb-1.5">
                      PERMISSION
                    </span>
                    <p className="text-sm font-semibold text-white">
                      {activeProject?.hasAcceptedAccess
                        ? 'Requirements, shared resources, and advice submission'
                        : 'Pending invitation acceptance'}
                    </p>
                  </div>
                  <div>
                    <span className="text-[10px] font-mono font-bold tracking-widest text-slate-500 uppercase block mb-1.5">
                      LAST UPDATED
                    </span>
                    <p className="text-sm font-semibold text-white">
                      {activeProject?.lastUpdated || 'Recently'}
                    </p>
                  </div>
                </div>

                {/* Two Cards Side-by-Side: Expertise-relevant requirements & Next action */}
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                  {/* Left Card: Expertise-relevant requirements */}
                  <div className="rounded-2xl border border-slate-800/90 bg-[#131519] p-6 shadow-lg flex flex-col justify-between text-left">
                    <div>
                      <h2 className="text-base sm:text-lg font-bold tracking-tight text-white mb-4">
                        Expertise-relevant requirements
                      </h2>
                      {requirementsList.length === 0 ? (
                        <div className="py-6 text-center text-xs text-slate-500 font-medium">
                          No requirements assigned for review yet. Assigned compliance topics will appear here.
                        </div>
                      ) : (
                        requirementsList.map((req, idx) => (
                          <div key={req.requirement_id || req.id || idx} className="p-4 rounded-xl bg-[#0c0e12] border border-slate-800/80 flex items-center justify-between gap-4 mb-2 last:mb-0">
                            <div className="flex items-center gap-3 min-w-0">
                              <span className="text-xs font-mono font-bold text-[#c58d31] uppercase shrink-0">
                                {req.requirement_code || req.code || req.id}
                              </span>
                              <span className="font-semibold text-white text-xs sm:text-sm truncate">
                                {req.title || req.requirement}
                              </span>
                            </div>
                            <div className="flex items-center gap-1.5 shrink-0">
                              <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-mono font-semibold bg-slate-800/80 border border-slate-700 text-slate-300">
                                {req.applicability_status || 'UNDER_REVIEW'}
                              </span>
                              <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-[#281d11] border border-amber-700/50 text-amber-400">
                                <span className="w-1.5 h-1.5 rounded-full bg-amber-400" />
                                <span>{req.requirement_status || req.status || 'OPEN'}</span>
                              </span>
                            </div>
                          </div>
                        ))
                      )}
                    </div>
                  </div>

                  {/* Right Card: Next action with Open Requirements button */}
                  <div className="rounded-2xl border border-slate-800/90 bg-[#131519] p-6 shadow-lg flex flex-col justify-between text-left">
                    <div>
                      <h2 className="text-base sm:text-lg font-bold tracking-tight text-white mb-2">
                        Next action
                      </h2>
                      <p className="text-xs sm:text-sm text-slate-400 font-normal leading-relaxed mb-6">
                        {activeProject?.hasAcceptedAccess
                          ? `${currentExpertise.subtitle} Open the shared Requirements page to submit advice against an exact assigned item.`
                          : 'This project invitation has not been accepted yet. Accept the invitation in Invitations before opening requirements or submitting regulatory advice.'}
                      </p>
                    </div>
                    <div className="pt-2">
                      {activeProject?.hasAcceptedAccess ? (
                        <button
                          type="button"
                          onClick={() => {
                            setActiveTab('Requirements');
                          }}
                          className="px-5 py-2.5 rounded-md bg-[#e3a63a] hover:bg-[#d6982e] active:scale-[0.99] text-slate-950 font-bold text-xs sm:text-sm transition-all cursor-pointer shadow-md inline-flex items-center gap-1.5"
                        >
                          <span>Open Requirements</span>
                          <span>→</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setActiveTab('Invitations')}
                          className="px-5 py-2.5 rounded-md border border-amber-600/60 bg-amber-950/40 hover:bg-amber-900/50 text-amber-300 font-bold text-xs sm:text-sm transition-all cursor-pointer inline-flex items-center gap-1.5"
                        >
                          <span>Review in Invitations</span>
                          <span>→</span>
                        </button>
                      )}
                    </div>
                  </div>
                </div>

                {/* Bottom Card: Permitted Project Resources wired to real backend attachments (RESOURCE-01) */}
                <div className="rounded-2xl border border-slate-800/90 bg-[#131519] p-6 shadow-lg text-left">
                  <span className="text-[10px] font-mono font-bold tracking-widest text-slate-500 uppercase block mb-1">
                    PERMITTED PROJECT RESOURCES
                  </span>
                  <h2 className="text-base sm:text-lg font-bold tracking-tight text-white mb-4">
                    Documents and supporting references
                  </h2>
                  {!activeProject?.hasAcceptedAccess ? (
                    <div className="p-4 rounded-xl bg-[#0c0e12] border border-slate-800/80 text-xs text-slate-400">
                      Permitted documents will become accessible after accepting the project invitation.
                    </div>
                  ) : resourcesError ? (
                    <div className="p-4 rounded-xl bg-rose-950/30 border border-rose-500/40 text-xs text-rose-300">
                      {resourcesError}
                    </div>
                  ) : projectAttachments.length === 0 ? (
                    <div className="p-4 rounded-xl bg-[#0c0e12] border border-slate-800/80 text-xs text-slate-400">
                      No supporting PDF documents have been uploaded for this project yet.
                    </div>
                  ) : (
                    <div className="space-y-3">
                      {projectAttachments.map((doc, idx) => {
                        const attId = doc.attachment_id || doc.id;
                        const filename = doc.original_filename || doc.filename || doc.name || 'Supporting Document.pdf';
                        return (
                          <div key={attId || idx} className="p-4 rounded-xl bg-[#0c0e12] border border-slate-800/80 flex items-center justify-between gap-4">
                            <div className="flex items-center gap-3.5 min-w-0">
                              <div className="w-10 h-10 rounded-lg border border-amber-500/40 bg-amber-500/10 text-amber-400 flex items-center justify-center shrink-0">
                                <FileText className="w-5 h-5" />
                              </div>
                              <div className="min-w-0">
                                <p className="font-bold text-white text-xs sm:text-sm truncate">
                                  {filename}
                                </p>
                                <p className="text-xs text-slate-400 mt-0.5">
                                  {activeProject?.name || 'Project'} · Permitted advisory reference document
                                </p>
                                <p className="text-[11px] text-slate-500 mt-0.5 font-mono">
                                  {(doc.file_size || doc.size) ? `${((doc.file_size || doc.size) / 1024).toFixed(1)} KB` : 'PDF Document'}
                                </p>
                              </div>
                            </div>
                            <button
                              type="button"
                              disabled={openingResourceId === attId}
                              onClick={() => handleOpenResource(doc)}
                              className="text-xs sm:text-sm font-semibold text-amber-400 hover:text-amber-300 disabled:opacity-50 cursor-pointer transition-colors shrink-0 inline-flex items-center gap-1.5"
                            >
                              <ExternalLink className="w-3.5 h-3.5" />
                              <span>{openingResourceId === attId ? 'Opening...' : 'View Resource'}</span>
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            ) : (
              /* MY PROJECTS PORTFOLIO LIST */
              <div className="space-y-6 animate-fadeIn">
                <div>
                  <span className="text-[11px] font-mono font-extrabold tracking-widest text-slate-500 uppercase block mb-1">
                    ADVISORY PORTFOLIO
                  </span>
                  <h1 className="text-3xl sm:text-4xl font-extrabold tracking-tight text-white">
                    My Projects
                  </h1>
                  <p className="text-xs sm:text-sm text-slate-400 mt-1 font-normal">
                    Projects permitted for your active {currentExpertise.name} advisory workspace.
                  </p>
                </div>

                <div className="rounded-2xl border border-slate-800 bg-[#16181d] shadow-lg overflow-hidden">
                  {assignedProjectsFullList.length === 0 ? (
                    <div className="py-16 px-6 text-center">
                      <Folder className="w-12 h-12 text-slate-600 mx-auto mb-3 stroke-[1.5]" />
                      <h3 className="text-lg font-bold text-slate-200">No Assigned Projects</h3>
                      <p className="text-xs sm:text-sm text-slate-400 mt-1 max-w-md mx-auto">
                        There are no active projects associated with your advisor identity. Project invitations received from builders will be displayed here.
                      </p>
                    </div>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-xs sm:text-sm border-collapse min-w-[820px]">
                        <thead>
                          <tr className="border-b border-slate-800 bg-slate-900/60 text-[11px] font-extrabold uppercase tracking-wider text-slate-400">
                            <th className="py-4 px-6">PROJECT</th>
                            <th className="py-4 px-6">COMPANY</th>
                            <th className="py-4 px-6">JURISDICTION</th>
                            <th className="py-4 px-6">STATUS</th>
                            <th className="py-4 px-6">OWNER</th>
                            <th className="py-4 px-6">LAST UPDATED</th>
                            <th className="py-4 px-6 text-right"></th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-800/60 font-medium">
                          {assignedProjectsFullList.map((proj) => (
                            <tr key={proj.project_code || proj.id} className="hover:bg-slate-800/30 transition-colors">
                              <td className="py-4 px-6">
                                <div className="font-bold text-slate-100 text-sm sm:text-base">
                                  {proj.name}
                                </div>
                                <div className="text-xs font-mono text-slate-500 mt-0.5">
                                  {proj.project_code || proj.id}
                                </div>
                              </td>
                              <td className="py-4 px-6 text-slate-300 font-medium text-xs sm:text-sm">
                                {proj.company}
                              </td>
                              <td className="py-4 px-6 text-amber-300/90 font-medium text-xs sm:text-sm">
                                {proj.jurisdiction || 'Cross-Jurisdictional'}
                              </td>
                              <td className="py-4 px-6">
                                <span className={`inline-flex items-center gap-2 px-3 py-1 rounded-full text-xs font-bold border ${proj.statusColor}`}>
                                  <span className={`w-1.5 h-1.5 rounded-full ${proj.dotColor}`} />
                                  {proj.status}
                                </span>
                              </td>
                              <td className="py-4 px-6 text-slate-300 text-xs sm:text-sm">
                                {proj.owner}
                              </td>
                              <td className="py-4 px-6 text-slate-400 font-mono text-xs sm:text-sm">
                                {proj.lastUpdated}
                              </td>
                              <td className="py-4 px-6 text-right">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setSelectedProject(proj.id);
                                  }}
                                  className="text-xs sm:text-sm font-semibold text-slate-300 hover:text-white inline-flex items-center gap-1 cursor-pointer transition-colors"
                                >
                                  <span>Open Project</span>
                                  <span>→</span>
                                </button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </div>
            )
          )}

          {/* TAB 3: REGULATORY REQUIREMENTS VIEW matching media_1791957523546_e3a2b054.png */}
          {activeTab === 'Requirements' && (
            <div className="space-y-6 animate-fadeIn w-full text-left">
              <div>
                <span className="text-[11px] font-mono font-bold tracking-widest text-slate-500 uppercase block mb-1">
                  {currentExpertise.name.toUpperCase()} · ASSIGNED CONTENT
                </span>
                <h1 className="text-3xl sm:text-4xl font-extrabold tracking-tight text-white">
                  Requirements
                </h1>
                <p className="text-xs sm:text-sm text-slate-400 mt-1 font-normal">
                  Requirements and topics filtered by selected expertise and assigned project access.
                </p>
              </div>

              {/* Requirements Table Card matching Image 3 (DEF-01) */}
              <div className="rounded-2xl border border-slate-800/90 bg-[#131519] shadow-lg p-6 overflow-hidden">
                {requirementsError && (
                  <div className="mb-4 p-3.5 rounded-xl border border-rose-500/40 bg-rose-950/30 text-xs text-rose-300 font-medium flex items-center justify-between gap-3">
                    <span>{requirementsError}</span>
                    <button
                      type="button"
                      onClick={loadScopedRequirements}
                      className="px-2.5 py-1 rounded bg-rose-600 hover:bg-rose-500 text-white font-bold cursor-pointer shrink-0"
                    >
                      Retry
                    </button>
                  </div>
                )}
                {requirementsList.length === 0 ? (
                  <div className="py-14 px-6 text-center">
                    <Shield className="w-12 h-12 text-slate-600 mx-auto mb-3 stroke-[1.5]" />
                    <h3 className="text-lg font-bold text-slate-200">No Requirements to Review</h3>
                    <p className="text-xs sm:text-sm text-slate-400 mt-1 max-w-md mx-auto">
                      You have not been assigned to any accepted project requirements yet. Once a project invitation is accepted, its mapped regulatory requirements will appear here.
                    </p>
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs sm:text-sm border-collapse min-w-[920px]">
                      <thead>
                        <tr className="text-[10px] font-mono font-bold uppercase tracking-wider text-slate-500 pb-4">
                          <th className="py-3 px-4">RELEVANT REQUIREMENT OR TOPIC</th>
                          <th className="py-3 px-4">ASSIGNED PROJECT</th>
                          <th className="py-3 px-4">SUPPORTING SOURCE / JURISDICTION</th>
                          <th className="py-3 px-4">APPLICABILITY</th>
                          <th className="py-3 px-4">STATUS</th>
                          <th className="py-3 px-4 text-right"></th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/60 font-medium">
                        {requirementsList.map((req, idx) => (
                          <tr key={req.requirement_id || req.id || idx} className="hover:bg-slate-800/20 transition-colors">
                            <td className="py-4 px-4">
                              <div className="font-bold text-white text-sm">
                                {req.title || req.requirement}
                              </div>
                              <div className="text-xs font-mono text-slate-500 mt-0.5">
                                {req.requirement_code || req.code || req.id}
                              </div>
                              {req.description && (
                                <p className="text-xs text-slate-400 font-normal mt-1 max-w-[280px] line-clamp-2">
                                  {req.description}
                                </p>
                              )}
                            </td>
                            <td className="py-4 px-4 text-slate-300 font-medium text-xs sm:text-sm">
                              <div>{activeProject?.name || req.projectName || 'Assigned Project'}</div>
                              {req.projectCode && (
                                <div className="text-[11px] font-mono text-slate-500 mt-0.5">{req.projectCode}</div>
                              )}
                            </td>
                            <td className="py-4 px-4 text-slate-300 font-medium text-xs sm:text-sm">
                              <div>{typeof req.source === 'string' ? req.source : (req.source?.source_title || req.source_title || req.source?.title || 'Assigned Regulatory Source')}</div>
                              {req.jurisdiction && (
                                <div className="text-[11px] text-amber-400/90 mt-0.5">{req.jurisdiction}</div>
                              )}
                            </td>
                            <td className="py-4 px-4">
                              <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-mono font-semibold bg-slate-800/80 border border-slate-700 text-slate-200">
                                {req.applicability_status || 'UNDER_REVIEW'}
                              </span>
                            </td>
                            <td className="py-4 px-4">
                              <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-mono font-semibold bg-[#281d11] border border-amber-700/50 text-amber-300">
                                <span className="w-1.5 h-1.5 rounded-full bg-amber-400" />
                                <span>{req.requirement_status || req.status || 'OPEN'}</span>
                              </span>
                            </td>
                            <td className="py-4 px-4 text-right">
                              <button
                                type="button"
                                disabled={!activeProject?.hasAcceptedAccess}
                                onClick={() => {
                                  if (!activeProject?.hasAcceptedAccess) {
                                    showToast('Accept the project invitation first before reviewing requirements.');
                                    return;
                                  }
                                  setSelectedRequirement(req);
                                  if (activeProject?.id) {
                                    setSelectedProject(activeProject.id);
                                  }
                                  setActiveTab('My Advice & Reviews');
                                }}
                                className="px-4 py-1.5 rounded-md border border-slate-700/80 bg-[#1e222a] hover:bg-slate-700 disabled:opacity-40 disabled:cursor-not-allowed text-slate-200 text-xs font-semibold cursor-pointer transition-colors"
                              >
                                {activeProject?.hasAcceptedAccess ? 'Review' : 'Acceptance Required'}
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* TAB 4: MY ADVICE & REVIEWS matching media_1791952670487_5285f173.png & media_1791952687524_9321f5a4.png */}
          {activeTab === 'My Advice & Reviews' && (
            <div className="space-y-6 animate-fadeIn w-full">
              {/* Top Navigation & Headings */}
              <div>
                <button
                  type="button"
                  onClick={() => setActiveTab('Dashboard')}
                  className="inline-flex items-center gap-1.5 text-xs sm:text-sm font-medium text-slate-400 hover:text-slate-200 transition-colors cursor-pointer mb-2.5"
                >
                  <span>←</span>
                  <span>Back to dashboard</span>
                </button>

                <span className="text-[11px] font-mono font-bold tracking-widest text-slate-400 uppercase block mb-1">
                  {selectedRequirement ? `${selectedRequirement.id || selectedRequirement.code || 'REQ'} · ${selectedRequirement.source || 'REGULATORY STANDARD'}` : 'ADVISORY REVIEW'}
                </span>
                <h1 className="text-3xl sm:text-4xl font-extrabold tracking-tight text-white">
                  My Advice &amp; Reviews
                </h1>
                <p className="text-xs sm:text-sm text-slate-400 mt-1 font-normal">
                  Submit independent advisory interpretation and review notes for {activeProject?.name || assignedProjectsFullList[0]?.name || 'assigned project'}.
                </p>
              </div>

              {/* Main Card Container */}
              <div className="rounded-2xl border border-slate-800/90 bg-[#131519] shadow-lg p-6 sm:p-8 space-y-6">
                {/* 3-Column Metadata Row */}
                <div className="grid grid-cols-1 md:grid-cols-3 gap-6 border-b border-slate-800/80 pb-6">
                  <div>
                    <span className="text-[10px] font-mono font-bold tracking-widest text-slate-400 uppercase block mb-1.5">
                      REQUIREMENT
                    </span>
                    <span className="font-bold text-white text-sm sm:text-base block">
                      {selectedRequirement?.title || selectedRequirement?.requirement || 'General Advisory Review'}
                    </span>
                  </div>
                  <div>
                    <span className="text-[10px] font-mono font-bold tracking-widest text-slate-400 uppercase block mb-1.5">
                      REGULATORY SOURCE
                    </span>
                    <span className="font-bold text-white text-sm sm:text-base block">
                      {selectedRequirement?.source || 'Regulatory Standard'}
                    </span>
                  </div>
                  <div>
                    <span className="text-[10px] font-mono font-bold tracking-widest text-slate-400 uppercase block mb-1.5">
                      ADVISOR ROLE
                    </span>
                    <span className="font-bold text-[#e59b3c] text-sm sm:text-base block">
                      {currentExpertise.name}
                    </span>
                  </div>
                </div>

                {/* ADV-API-01: Server Error Alert Banner when live /projects/{id}/advice fails */}
                {adviceSubmitError && (
                  <div className="p-4 rounded-xl border border-rose-500/50 bg-rose-950/40 text-rose-200 text-xs sm:text-sm flex items-start justify-between gap-3 animate-fadeIn">
                    <div className="flex items-start gap-3">
                      <AlertTriangle className="w-5 h-5 text-rose-400 shrink-0 mt-0.5" />
                      <div>
                        <p className="font-bold text-rose-300">
                          Advice Submission Failed (Backend Route Error)
                        </p>
                        <p className="text-slate-300 text-xs mt-1 leading-relaxed">
                          {adviceSubmitError}
                        </p>
                        <p className="text-slate-400 text-[11px] mt-1.5 font-mono">
                          Form inputs are preserved. Advice is not marked as submitted until backend endpoint succeeds.
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setAdviceSubmitError(null)}
                      className="text-xs text-rose-400 hover:text-white cursor-pointer px-2 py-1 rounded border border-rose-800/60"
                    >
                      Dismiss
                    </button>
                  </div>
                )}

                {/* Form Fields matching screenshots (state isolated per project + requirement) */}
                <div className="space-y-6 pt-1">
                  {/* Field 1: Advisor Comments & Rationale */}
                  <div>
                    <label className="block text-xs sm:text-sm font-semibold text-slate-200 mb-2">
                      Advisor Comments &amp; Rationale
                    </label>
                    <textarea
                      rows={4}
                      value={advisorComments}
                      onChange={(e) => updateCurrentDraft('comments', e.target.value)}
                      placeholder="Enter your independent advisory comments, control evaluation, and compliance rationale..."
                      className="w-full bg-[#0c0e12] border border-slate-800 rounded-md p-4 text-xs sm:text-sm text-slate-200 placeholder-slate-500 focus:outline-none focus:border-amber-500/60 transition-colors resize-y leading-relaxed"
                    />
                  </div>

                  {/* Field 2: Recommendation */}
                  <div>
                    <label className="block text-xs sm:text-sm font-semibold text-slate-200 mb-2">
                      Recommendation
                    </label>
                    <textarea
                      rows={4}
                      value={recommendation}
                      onChange={(e) => updateCurrentDraft('recommendation', e.target.value)}
                      placeholder="Specify concrete remediation recommendations or sign-off conditions..."
                      className="w-full bg-[#0c0e12] border border-slate-800 rounded-md p-4 text-xs sm:text-sm text-slate-200 placeholder-slate-500 focus:outline-none focus:border-amber-500/60 transition-colors resize-y leading-relaxed"
                    />
                  </div>

                  {/* Field 3: Reference / Attachment */}
                  <div>
                    <label className="block text-xs sm:text-sm font-semibold text-slate-200 mb-2">
                      Reference / Attachment
                    </label>
                    <input
                      type="text"
                      value={referenceAttachment}
                      onChange={(e) => updateCurrentDraft('referenceAttachment', e.target.value)}
                      placeholder="Optional reference note / attachment name (e.g. EDD-Guidance-Notes.pdf)"
                      className="w-full bg-[#0c0e12] border border-slate-800 rounded-md px-4 py-3 text-xs sm:text-sm text-slate-200 placeholder-slate-500 focus:outline-none focus:border-amber-500/60 transition-colors"
                    />
                  </div>

                  {/* Action Buttons matching media_1791952687524_9321f5a4.png */}
                  {(!activeProject?.id && !activeProject?.project_id) ? (
                    <p className="text-xs text-amber-400 font-semibold text-right pt-2">
                      Please select an active assigned project from the header before submitting advice.
                    </p>
                  ) : !activeProject?.hasAcceptedAccess ? (
                    <p className="text-xs text-amber-400 font-semibold text-right pt-2">
                      Invitation acceptance required before submitting regulatory advice for this project.
                    </p>
                  ) : null}
                  <div className="flex items-center justify-end gap-3 pt-4">
                    <button
                      type="button"
                      onClick={() => setActiveTab('Dashboard')}
                      className="px-5 py-2.5 rounded-md border border-slate-700/80 bg-[#1b2637] hover:bg-[#233147] text-slate-200 text-xs sm:text-sm font-semibold cursor-pointer transition-colors"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={(!activeProject?.id && !activeProject?.project_id) || !activeProject?.hasAcceptedAccess || isSubmittingAdvice}
                      onClick={handleSubmitAdvice}
                      className="px-6 py-2.5 rounded-md bg-[#e59b3c] hover:bg-[#d68a2b] disabled:opacity-50 disabled:cursor-not-allowed active:scale-[0.99] text-slate-950 text-xs sm:text-sm font-bold cursor-pointer transition-colors shadow-md flex items-center gap-2"
                    >
                      {isSubmittingAdvice && <RefreshCw className="w-3.5 h-3.5 animate-spin" />}
                      <span>{isSubmittingAdvice ? 'Submitting...' : 'Submit Advice'}</span>
                    </button>
                  </div>
                </div>

                {/* Authoritative Advice Lifecycle & Audit Log Section (DEF-11, DEF-12) */}
                <div className="pt-6 border-t border-slate-800">
                  <div className="flex items-center justify-between mb-4">
                    <div>
                      <h3 className="text-base sm:text-lg font-bold text-white">
                        Authoritative Advice Submissions &amp; Lifecycle Status
                      </h3>
                      <p className="text-xs text-slate-400 mt-0.5">
                        Traceable audit records persisted for project review sign-off.
                      </p>
                    </div>
                    <span className="text-xs font-mono px-2.5 py-1 rounded bg-slate-800 text-slate-300 border border-slate-700">
                      {reviewsList.length} records
                    </span>
                  </div>

                  <div className="overflow-x-auto rounded-xl border border-slate-800 bg-[#0c0e12]">
                    <table className="w-full text-left text-xs sm:text-sm border-collapse min-w-[700px]">
                      <thead>
                        <tr className="border-b border-slate-800 bg-slate-900/60 text-[10px] font-mono font-bold uppercase tracking-wider text-slate-500">
                          <th className="py-3 px-4">RECORD ID</th>
                          <th className="py-3 px-4">PROJECT</th>
                          <th className="py-3 px-4">REQUIREMENT</th>
                          <th className="py-3 px-4">ADVICE SUBMISSION</th>
                          <th className="py-3 px-4">DATE</th>
                          <th className="py-3 px-4">LIFECYCLE STATUS</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/60 font-medium">
                        {reviewsList.length === 0 ? (
                          <tr>
                            <td colSpan={6} className="py-8 px-4 text-center text-slate-500 text-xs sm:text-sm font-medium">
                              No authoritative advice submissions recorded yet. Advice submitted for assigned projects will appear here.
                            </td>
                          </tr>
                        ) : (
                          reviewsList.map((rev) => (
                          <tr key={rev.id} className="hover:bg-slate-800/20 transition-colors">
                            <td className="py-3.5 px-4 font-mono font-bold text-amber-400">
                              {rev.id}
                            </td>
                            <td className="py-3.5 px-4 text-white font-semibold">
                              {rev.project}
                            </td>
                            <td className="py-3.5 px-4 text-slate-300">
                              {rev.requirement}
                            </td>
                            <td className="py-3.5 px-4 text-slate-300 max-w-xs truncate" title={rev.adviceSubmitted}>
                              {rev.adviceSubmitted}
                            </td>
                            <td className="py-3.5 px-4 font-mono text-slate-400">
                              {rev.date}
                            </td>
                            <td className="py-3.5 px-4">
                              <span className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-bold border ${rev.statusColor}`}>
                                <span className={`w-1.5 h-1.5 rounded-full ${rev.dotColor}`} />
                                <span>{rev.status}</span>
                              </span>
                            </td>
                          </tr>
                        )))}
                      </tbody>
                    </table>
                  </div>
                </div>

                {/* UAT-CLARIFICATION-01: Clarification Requests from Project Builders */}
                <div className="pt-6 border-t border-slate-800 space-y-4">
                  <div className="flex items-center justify-between">
                    <div>
                      <h3 className="text-base sm:text-lg font-bold text-white flex items-center gap-2">
                        <MessageSquare className="w-4 h-4 text-amber-400" />
                        <span>Clarification Requests</span>
                      </h3>
                      <p className="text-xs text-slate-400 mt-0.5">
                        Builder clarification requests linked to your submitted regulatory advice.
                      </p>
                    </div>
                    <span className="text-xs font-mono px-2.5 py-1 rounded bg-slate-800 text-slate-300 border border-slate-700">
                      {clarificationRequests.length} requests
                    </span>
                  </div>

                  {clarificationRequests.length === 0 ? (
                    <div className="p-5 rounded-xl border border-slate-800 bg-[#0c0e12] text-xs text-slate-400">
                      No clarification requests pending for this project&apos;s submitted advice.
                    </div>
                  ) : (
                    <div className="space-y-3">
                      {clarificationRequests.map((c, idx) => {
                        const cid = c.clarification_id || c.id || idx;
                        const existingReply = c.reply || c.response;
                        return (
                          <div key={cid} className="p-4 rounded-xl border border-slate-800 bg-[#0c0e12] space-y-3">
                            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                              <div className="font-bold text-white">
                                {c.project_name} · <span className="text-amber-400">{c.advice_title || `ADV-${c.advice_id}`}</span>
                              </div>
                              <span className="text-[11px] font-mono text-slate-400">
                                Requested {c.created_at ? new Date(c.created_at).toLocaleString('en-GB') : 'Recently'}
                              </span>
                            </div>
                            <p className="text-xs text-slate-200 leading-relaxed">
                              {c.message || c.question || c.notes}
                            </p>
                            {existingReply ? (
                              <div className="p-3 rounded-lg bg-emerald-950/30 border border-emerald-800/50 text-xs text-emerald-200">
                                <span className="text-[10px] font-mono uppercase text-emerald-400 block mb-1">
                                  Your Response
                                </span>
                                {existingReply}
                              </div>
                            ) : (
                              <div className="flex flex-col sm:flex-row gap-2">
                                <input
                                  type="text"
                                  value={replyDrafts[cid] || ''}
                                  onChange={(e) => setReplyDrafts((prev) => ({ ...prev, [cid]: e.target.value }))}
                                  placeholder="Enter your clarification response..."
                                  className="flex-1 bg-[#131519] border border-slate-700 rounded-lg px-3 py-2 text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-amber-500"
                                />
                                <button
                                  type="button"
                                  disabled={replyingClarificationId === cid}
                                  onClick={() => handleReplyClarification(c)}
                                  className="px-4 py-2 rounded-lg bg-[#e59b3c] hover:bg-[#d68a2b] disabled:opacity-50 text-slate-950 text-xs font-bold cursor-pointer shrink-0"
                                >
                                  {replyingClarificationId === cid ? 'Sending...' : 'Send Reply'}
                                </button>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* TAB 5: SETTINGS matching media_1791954134407_7946b208.png */}
          {activeTab === 'Settings' && (
            <div className="space-y-6 animate-fadeIn w-full text-left">
              <div>
                <h1 className="text-3xl sm:text-4xl font-extrabold tracking-tight text-white">
                  Settings
                </h1>
                <p className="text-xs sm:text-sm text-slate-400 mt-1 font-normal max-w-3xl">
                  Profile, expertise, session, and notification information. Project access and privileged roles cannot be self-assigned.
                </p>
              </div>

              {/* Main Settings Card */}
              <div className="rounded-2xl border border-slate-800/90 bg-[#131519] shadow-lg p-6 sm:p-8 space-y-7">
                {/* 2x2 Metadata Grid matching screenshot */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-y-7 gap-x-12">
                  {/* Item 1: Profile Information */}
                  <div>
                    <span className="text-[10px] sm:text-[11px] font-mono font-bold tracking-widest text-slate-500 uppercase block mb-1.5">
                      PROFILE INFORMATION
                    </span>
                    <p className="font-semibold text-white text-xs sm:text-sm">
                      {userName} · {userEmail}
                    </p>
                  </div>

                  {/* Item 2: Active Expertise */}
                  <div>
                    <span className="text-[10px] sm:text-[11px] font-mono font-bold tracking-widest text-slate-500 uppercase block mb-1.5">
                      ACTIVE EXPERTISE
                    </span>
                    <p className="font-semibold text-white text-xs sm:text-sm">
                      {currentExpertise.name}
                    </p>
                  </div>

                  {/* Item 3: Authorized Expertise Profiles */}
                  <div>
                    <span className="text-[10px] sm:text-[11px] font-mono font-bold tracking-widest text-slate-500 uppercase block mb-1.5">
                      AUTHORIZED EXPERTISE PROFILES
                    </span>
                    <p className="font-semibold text-white text-xs sm:text-sm">
                      {currentExpertise.name}
                    </p>
                  </div>

                  {/* Item 4: Account and Session */}
                  <div>
                    <span className="text-[10px] sm:text-[11px] font-mono font-bold tracking-widest text-slate-500 uppercase block mb-1.5">
                      ACCOUNT AND SESSION
                    </span>
                    <p className="font-semibold text-white text-xs sm:text-sm">
                      Advisor account · Active session · Assigned projects only
                    </p>
                  </div>
                </div>

                {/* Notification Preferences */}
                <div className="pt-2">
                  <label className="block text-xs sm:text-sm font-semibold text-slate-200 mb-2">
                    Notification preferences
                  </label>
                  <div className="relative w-full">
                    <select
                      value={notificationPref}
                      onChange={(e) => setNotificationPref(e.target.value)}
                      className="w-full bg-[#0c0e12] border border-slate-800 rounded-md px-4 py-3 text-xs sm:text-sm text-slate-200 focus:outline-none focus:border-amber-500/60 appearance-none cursor-pointer pr-10"
                    >
                      <option value="Project and clarification alerts">
                        Project and clarification alerts
                      </option>
                      <option value="All notifications and regulatory updates">
                        All notifications and regulatory updates
                      </option>
                      <option value="Urgent escalation alerts only">
                        Urgent escalation alerts only
                      </option>
                      <option value="Muted / In-app only">
                        Muted / In-app only
                      </option>
                    </select>
                    <ChevronDown className="w-4 h-4 text-slate-400 absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  </div>
                </div>

                {/* ACCESS CONTROL Callout Banner */}
                <div className="bg-[#2e2414] border border-[#684d1e] rounded-md p-4 sm:p-5 text-left">
                  <span className="text-[10px] sm:text-[11px] font-mono font-bold tracking-widest text-[#9c752d] uppercase block mb-1.5">
                    ACCESS CONTROL
                  </span>
                  <p className="text-xs sm:text-sm text-[#d4b486] font-normal leading-relaxed">
                    Expertise profiles do not grant project membership, Admin permissions, or access to unrelated project information.
                  </p>
                </div>
              </div>

              {/* Logout Button matching bottom right */}
              <div className="flex justify-end pt-2">
                <button
                  type="button"
                  onClick={() => {
                    logoutUser();
                    if (onSignOut) onSignOut();
                  }}
                  className="px-6 py-2.5 rounded-md border border-[#632828] bg-[#301919] hover:bg-[#3d2020] active:scale-[0.99] text-[#d46255] text-xs sm:text-sm font-semibold cursor-pointer transition-colors shadow-sm"
                >
                  Logout
                </button>
              </div>
            </div>
          )}
        </main>
      </div>
    </div>
  );
}
