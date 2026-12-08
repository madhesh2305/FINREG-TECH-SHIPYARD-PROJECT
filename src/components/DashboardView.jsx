import React, { useState, useEffect, useRef } from 'react';
import {
  getProjects,
  getProjectDetails,
  createProject,
  updateProject,
  deleteProject,
  saveUserProject,
  normalizeProject,
  formatProjectDate,
  getProjectAttachments,
  uploadProjectAttachment,
  deleteProjectAttachment,
  getProjectWorkflow,
  getProjectWorkflowStep,
  getProjectAuditEvents,
  getProjectRequirements,
  getProjectReadiness,
  updateProjectStatus,
  downloadProjectAttachment,
  openProjectAttachment,
  deriveAttachmentVisibility,
  getAttachmentLifecycleInfo,
  isSyntheticAttachmentId,
} from '../services/projectService';
import { classifyApiError, formatApiErrorMessage } from '../services/api';
import { getCurrentUser, logoutUser } from '../services/authService';
import { getAdvisors, getEligibleAdvisors, selectProjectAdvisor, getProjectMembers, getProjectAdvice } from '../services/advisorService';
import { getUserNotifications, markNotificationRead, markAllNotificationsRead } from '../services/userService';
import AdvisorsExpertsView from './AdvisorsExpertsView';
import RegulatorySupportView from './RegulatorySupportView';
import ToolsView from './ToolsView';
import SettingsView from './SettingsView';
import AdvisorAdviceView from './AdvisorAdviceView';
import AdviceDecisionsView from './AdviceDecisionsView';
import AiRagFindingsView from './AiRagFindingsView';
import ReadinessView from './ReadinessView';
import AuditTrailView from './AuditTrailView';

import {
  Menu,
  Sun,
  Moon,
  Bell,
  ChevronDown,
  LayoutDashboard,
  Folder,
  FolderKanban,
  PlusCircle,
  Users,
  ShieldCheck,
  Wrench,
  Settings,
  ArrowRight,
  LogOut,
  Plus,
  BookOpen,
  FileText,
  FolderPlus,
  Clock,
  Sparkles,
  Search,
  List,
  LayoutGrid,
  ChevronRight,
  CheckCircle2,
  CheckSquare,
  Square,
  Edit3,
  ExternalLink,
  AlertTriangle,
  RefreshCw,
  UserCheck,
  Trash2,
  X,
} from 'lucide-react';

export function formatAttachmentUploadToast(uploaded, fallbackFilename = 'document.pdf') {
  const filename = uploaded?.original_filename || fallbackFilename || 'document.pdf';
  const statusText = uploaded?.lifecycle?.label || 'Not yet indexed';
  return `Document "${filename}" uploaded (${statusText}).`;
}

export function toRequirementDisplayText(value, fallback = '') {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed || fallback;
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  if (value && typeof value === 'object') {
    const candidate =
      value.source_title ||
      value.title ||
      value.requirement_title ||
      value.name ||
      value.label ||
      value.issuing_authority ||
      value.authority ||
      value.source_code ||
      value.code ||
      '';
    if (typeof candidate === 'string' && candidate.trim()) {
      return candidate.trim();
    }
  }
  return fallback;
}

export function normalizeMappedRequirement(req = {}, idx = 0, projectJurisdiction = '') {
  const rawSource = req?.source;
  const sourceObjTitle =
    rawSource && typeof rawSource === 'object'
      ? toRequirementDisplayText(rawSource, '')
      : '';
  const sourceLabel =
    sourceObjTitle ||
    toRequirementDisplayText(req?.source_title, '') ||
    (typeof rawSource === 'string' ? toRequirementDisplayText(rawSource, '') : '') ||
    toRequirementDisplayText(req?.authority, '') ||
    toRequirementDisplayText(req?.source_code, '') ||
    'Curated Regulatory Source';

  const jurisdictionFromSource =
    rawSource && typeof rawSource === 'object'
      ? toRequirementDisplayText(rawSource.jurisdiction, '')
      : '';

  return {
    key: req?.id || req?.requirement_id || req?.requirement_code || req?.code || idx,
    reqCode: toRequirementDisplayText(req?.requirement_code ?? req?.code, `REQ-${idx + 1}`),
    reqTitle: toRequirementDisplayText(
      req?.requirement_title ?? req?.title ?? req?.requirement,
      'Regulatory Requirement'
    ),
    reqSource: sourceLabel,
    reqJurisdiction:
      toRequirementDisplayText(req?.jurisdiction, '') ||
      jurisdictionFromSource ||
      toRequirementDisplayText(projectJurisdiction, '—'),
    reqAppStatus: toRequirementDisplayText(req?.applicability_status, 'UNDER_REVIEW'),
    reqStatus: toRequirementDisplayText(req?.requirement_status ?? req?.status, 'OPEN'),
    reqNotes: toRequirementDisplayText(
      req?.applicability_notes ?? req?.applicability ?? req?.requirement_text ?? req?.description ?? req?.rationale,
      ''
    ),
  };
}

export function ProjectDocumentsSection({
  uploadDocCategory,
  onChangeUploadCategory,
  isUploadingDoc,
  fileInputRef,
  onUploadFile,
  attachmentLoadError,
  projectAttachments,
  downloadingDocId,
  deletingDocId,
  onOpenAttachment,
  onDownloadAttachment,
  onRemoveAttachment,
}) {
  return (
    <div className="rounded-2xl border border-slate-800 bg-[#161619] p-6 sm:p-8 space-y-6 shadow-lg animate-fadeIn text-left pt-4">
      <div className="flex items-center justify-between mb-6 flex-wrap gap-4">
        <div>
          <h2 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-100">
            Project Documents &amp; Evidence
          </h2>
          <p className="text-xs text-slate-400 mt-1">
            Authoritative PDF attachments, advisory references, and regulatory evidence files.
          </p>
        </div>
        <div className="flex items-center gap-2.5 flex-wrap">
          <select
            aria-label="Document visibility category"
            value={uploadDocCategory}
            onChange={(e) => onChangeUploadCategory?.(e.target.value)}
            disabled={isUploadingDoc}
            className="px-3 py-2.5 rounded-xl border border-slate-700 bg-[#121214] text-slate-200 text-xs font-semibold focus:outline-none focus:border-amber-500 cursor-pointer"
          >
            <option value="ADVISORY_REFERENCE">Project Shared (PROJECT_SHARED)</option>
            <option value="USER_PRIVATE">Private to Uploader (USER_PRIVATE)</option>
          </select>
          <input
            type="file"
            accept=".pdf"
            ref={fileInputRef}
            onChange={onUploadFile}
            className="hidden"
          />
          <button
            type="button"
            onClick={() => fileInputRef?.current?.click()}
            disabled={isUploadingDoc}
            className="px-4 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs sm:text-sm font-bold flex items-center gap-2 transition-all shadow-md active:scale-95 disabled:opacity-50 cursor-pointer"
          >
            <PlusCircle className="w-4 h-4" />
            <span>{isUploadingDoc ? 'Uploading PDF...' : 'Upload PDF Document'}</span>
          </button>
        </div>
      </div>

      {attachmentLoadError && (
        <div
          role="alert"
          className="rounded-xl border border-rose-800/80 bg-rose-950/30 p-4 text-xs text-rose-200 flex items-start gap-2.5"
        >
          <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
          <div>
            <p className="font-bold text-rose-300">{attachmentLoadError.title}</p>
            <p className="mt-0.5 text-rose-200/90">{attachmentLoadError.message}</p>
          </div>
        </div>
      )}

      <div className="divide-y divide-slate-800/80">
        {projectAttachments.length > 0 ? (
          projectAttachments.map((doc, idx) => {
            const attId = doc.attachment_id || doc.id;
            const visibility = doc.visibility || deriveAttachmentVisibility(doc);
            const lifecycle = doc.lifecycle || getAttachmentLifecycleInfo(doc);
            const isSynthetic = isSyntheticAttachmentId(attId);
            const lifecycleBadgeClass =
              lifecycle.tone === 'emerald'
                ? 'border-emerald-800/80 bg-emerald-950/50 text-emerald-300'
                : lifecycle.tone === 'amber'
                ? 'border-amber-800/80 bg-amber-950/50 text-amber-300'
                : lifecycle.tone === 'rose'
                ? 'border-rose-800/80 bg-rose-950/50 text-rose-300'
                : 'border-slate-700 bg-slate-800/70 text-slate-300';
            const visibilityBadgeClass =
              visibility === 'USER_PRIVATE'
                ? 'border-purple-800/70 bg-purple-950/40 text-purple-300'
                : 'border-sky-800/70 bg-sky-950/40 text-sky-300';

            return (
              <div key={attId || idx} className="py-4 sm:py-5 flex items-center justify-between gap-4 flex-wrap">
                <div className="flex items-center gap-4 sm:gap-6 min-w-0">
                  <span className="text-amber-400 font-mono font-extrabold text-[11px] sm:text-xs uppercase tracking-wider w-24 sm:w-32 shrink-0 truncate" title={doc.category || 'PDF DOC'}>
                    {doc.category || 'PDF DOC'}
                  </span>
                  <div className="min-w-0">
                    <span className="font-bold text-slate-100 text-sm sm:text-base block truncate">
                      {doc.original_filename || doc.filename || doc.name || 'Document'}
                    </span>
                    <div className="flex items-center gap-2 flex-wrap mt-1">
                      <span className="text-[11px] text-slate-500 font-mono">
                        {(doc.file_size || doc.size) ? `${((doc.file_size || doc.size) / 1024).toFixed(1)} KB · ` : ''}
                        {doc.created_at ? new Date(doc.created_at).toLocaleDateString('en-GB') : 'Persisted file'}
                      </span>
                      <span className={`text-[10px] font-mono px-2 py-0.5 rounded-full border font-semibold ${visibilityBadgeClass}`}>
                        {visibility}
                      </span>
                      <span className={`text-[10px] font-mono px-2 py-0.5 rounded-full border font-semibold ${lifecycleBadgeClass}`}>
                        {lifecycle.label}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-2.5 shrink-0">
                  <button
                    type="button"
                    disabled={isSynthetic || downloadingDocId === attId}
                    onClick={() => (onOpenAttachment ? onOpenAttachment(doc) : onDownloadAttachment?.(doc))}
                    className="text-slate-300 hover:text-amber-300 disabled:opacity-40 text-xs sm:text-sm font-semibold flex items-center gap-1.5 cursor-pointer transition-colors px-2.5 py-1.5 rounded-lg border border-slate-700/70 hover:bg-slate-800/60"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    <span>Open PDF</span>
                  </button>

                  <button
                    type="button"
                    disabled={isSynthetic || downloadingDocId === attId}
                    onClick={() => onDownloadAttachment?.(doc)}
                    className="text-slate-400 hover:text-amber-300 disabled:opacity-40 text-xs sm:text-sm font-semibold flex items-center gap-1.5 cursor-pointer transition-colors px-2 py-1.5 rounded-lg hover:bg-slate-800/50"
                  >
                    <span>{downloadingDocId === attId ? 'Downloading...' : 'Download'}</span>
                    <ArrowRight className="w-4 h-4" />
                  </button>

                  <button
                    type="button"
                    disabled={isSynthetic || deletingDocId === attId}
                    onClick={() => onRemoveAttachment?.(doc)}
                    title="Remove document from backend"
                    className="text-rose-400 hover:text-rose-300 hover:bg-rose-950/40 border border-rose-800/40 rounded-lg px-2.5 py-1.5 disabled:opacity-40 text-xs sm:text-sm font-semibold flex items-center gap-1.5 cursor-pointer transition-all active:scale-95"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>{deletingDocId === attId ? 'Removing...' : 'Remove'}</span>
                  </button>
                </div>
              </div>
            );
          })
        ) : (
          <div className="py-12 text-center text-slate-500 text-sm">
            <Folder className="w-10 h-10 text-slate-600 mx-auto mb-3" />
            <p className="font-semibold text-slate-300">No documents uploaded for this project yet</p>
            <p className="text-xs text-slate-500 mt-1 max-w-sm mx-auto">
              Upload compliance policies, regulatory reference sheets, or advisory matrices in PDF format above.
            </p>
          </div>
        )}
      </div>
    </div>
  );
}

export default function DashboardView({ isDarkMode, onToggleTheme, onSignOut, currentUser }) {
  const [isSidebarOpen, setIsSidebarOpen] = useState(true);
  const [activeTab, setActiveTab] = useState('Dashboard'); // 'Dashboard' | 'My Projects' | 'Create Project' | 'Project Details'
  const [isUserMenuOpen, setIsUserMenuOpen] = useState(false);
  const [isNotificationMenuOpen, setIsNotificationMenuOpen] = useState(false);

  // Authenticated user profile state (DEF-03)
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

  const userName = userProfile?.name || 'Project Builder';
  const userEmail = userProfile?.email || 'builder@example.com';
  const userRoleTitle = userProfile?.role || 'Builder';
  const userInitials = userName
    .split(' ')
    .filter(Boolean)
    .map((n) => n[0])
    .join('')
    .slice(0, 2)
    .toUpperCase() || 'PB';

  // Live User Notifications State (UAT-NOTIFICATION-01)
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
        tab:
          n.tab ||
          (String(n.type || '').toUpperCase().includes('ADVICE')
            ? 'Advisor Advice'
            : String(n.type || '').toUpperCase().includes('INVIT')
            ? 'Advisors / Experts'
            : null),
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
    setIsNotificationMenuOpen(false);
    if (item.tab) {
      setActiveTab(item.tab);
    }
  };

  const handleMarkAllRead = async () => {
    setNotificationsList((prev) => prev.map((n) => ({ ...n, read: true })));
    markAllNotificationsRead().catch(() => {});
  };

  // Selected Project State for Project Details View
  const [selectedProject, setSelectedProject] = useState(null);
  const [projectSubTab, setProjectSubTab] = useState('Overview');
  const [targetRequirementId, setTargetRequirementId] = useState(null);

  // Box Click & Active States for Cream Glow + Zoom-in
  const [isCreateProjectTouched, setIsCreateProjectTouched] = useState(false);
  const [isFormCardActive, setIsFormCardActive] = useState(false);
  const [activeMetricId, setActiveMetricId] = useState(null);
  const [isRecentProjectsActive, setIsRecentProjectsActive] = useState(false);
  const [isMyProjectsBoxActive, setIsMyProjectsBoxActive] = useState(false);
  const [isQuickActionsActive, setIsQuickActionsActive] = useState(false);
  const [activeQuickActionId, setActiveQuickActionId] = useState(null);
  const [isActivityFeedActive, setIsActivityFeedActive] = useState(false);
  const [isProjectDetailsCardActive, setIsProjectDetailsCardActive] = useState(false);
  const [isCompletionCardActive, setIsCompletionCardActive] = useState(false);
  const [isTeamCardActive, setIsTeamCardActive] = useState(false);

  // Edit Project Modal States (Matching uploaded screenshot media_1794502872352_c23d1671.png)
  const [isEditProjectModalOpen, setIsEditProjectModalOpen] = useState(false);
  const [editProjectName, setEditProjectName] = useState('');
  const [editProjectStatus, setEditProjectStatus] = useState('In Progress');
  const [editProjectOwner, setEditProjectOwner] = useState('');
  const [isSavingProjectEdit, setIsSavingProjectEdit] = useState(false);

  // Search & Filter States for My Projects View
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('All Statuses');
  const [typeFilter, setTypeFilter] = useState('All Types');
  const [viewMode, setViewMode] = useState('list'); // 'list' | 'grid'

  // Create Project Form States
  const [createProjectStep, setCreateProjectStep] = useState(1);
  const [newProjectName, setNewProjectName] = useState('');
  const [newProjectType, setNewProjectType] = useState('');
  const [newProjectDescription, setNewProjectDescription] = useState('');
  const [newProjectJurisdiction, setNewProjectJurisdiction] = useState('');
  const [newProjectDomain, setNewProjectDomain] = useState('');
  const [toastMessage, setToastMessage] = useState(null);

  // DEF-29: Dynamic Project Workflow State
  const [projectWorkflowData, setProjectWorkflowData] = useState(null);

  // DEF-30: Workflow Step Details Modal States
  const [projectWorkflowStepDetails, setProjectWorkflowStepDetails] = useState(null);
  const [isLoadingWorkflowStep, setIsLoadingWorkflowStep] = useState(false);
  const [isWorkflowStepModalOpen, setIsWorkflowStepModalOpen] = useState(false);

  // DEF-31: Project Audit Events State
  const [projectAuditEventsList, setProjectAuditEventsList] = useState([]);
  const [projectRequirementsList, setProjectRequirementsList] = useState([]);
  const [projectAdviceList, setProjectAdviceList] = useState([]);
  const [projectReadinessData, setProjectReadinessData] = useState(null);
  const [projectDetailsError, setProjectDetailsError] = useState(null);

  // Live Project Members State (DEF-32 / DEF-33)
  const [projectMembers, setProjectMembers] = useState([]);

  // DEF-33: Advisor Selection Step in Project Creation
  const [eligibleAdvisors, setEligibleAdvisors] = useState([]);
  const [selectedAdvisorForProject, setSelectedAdvisorForProject] = useState(null);
  const [isLoadingEligibleAdvisors, setIsLoadingEligibleAdvisors] = useState(false);
  const [strictJurisdictionFilter, setStrictJurisdictionFilter] = useState(false);
  const [isSubmittingCreateProject, setIsSubmittingCreateProject] = useState(false);

  // Projects list initialized to empty array (ready for live backend API data)
  const [allProjects, setAllProjects] = useState([]);
  const [projectsError, setProjectsError] = useState(null);

  const reloadProjects = async (checkMounted = () => true) => {
    try {
      const liveProjects = await getProjects();
      if (checkMounted()) {
        setAllProjects(Array.isArray(liveProjects) ? liveProjects : []);
        setProjectsError(null);
      }
    } catch (err) {
      console.warn('[DashboardView] API load warning:', err?.message);
      if (checkMounted()) {
        setProjectsError(formatApiErrorMessage(err, 'Unable to load projects from the backend.'));
        setAllProjects([]);
      }
    }
  };

  // Load user & live projects from backend API on mount
  useEffect(() => {
    let isMounted = true;
    reloadProjects(() => isMounted);
    return () => {
      isMounted = false;
    };
  }, [currentUser]);

  const loadProjectDetailsTelemetry = async (pid, checkMounted = () => true) => {
    if (!pid) {
      if (checkMounted()) {
        setProjectWorkflowData(null);
        setProjectAuditEventsList([]);
        setProjectMembers([]);
        setProjectRequirementsList([]);
        setProjectAdviceList([]);
        setProjectReadinessData(null);
        setProjectDetailsError(null);
      }
      return;
    }

    const results = await Promise.allSettled([
      getProjectWorkflow(pid),
      getProjectAuditEvents(pid),
      getProjectMembers(pid),
      getProjectRequirements(pid),
      getProjectAdvice(pid),
      getProjectReadiness(pid),
    ]);

    if (!checkMounted()) return;

    const [wfRes, evtsRes, membersRes, reqsRes, advRes, rdRes] = results;
    setProjectWorkflowData(wfRes.status === 'fulfilled' ? wfRes.value : null);
    setProjectAuditEventsList(evtsRes.status === 'fulfilled' && Array.isArray(evtsRes.value) ? evtsRes.value : []);
    setProjectMembers(membersRes.status === 'fulfilled' && Array.isArray(membersRes.value) ? membersRes.value : []);
    setProjectRequirementsList(reqsRes.status === 'fulfilled' && Array.isArray(reqsRes.value) ? reqsRes.value : []);
    setProjectAdviceList(advRes.status === 'fulfilled' && Array.isArray(advRes.value) ? advRes.value : []);
    setProjectReadinessData(rdRes.status === 'fulfilled' ? (rdRes.value || null) : null);

    const firstRejected = results.find((r) => r.status === 'rejected');
    setProjectDetailsError(
      firstRejected ? formatApiErrorMessage(firstRejected.reason, 'project details') : null
    );
  };

  // DEF-29 & DEF-31: Fetch live workflow structure and project audit trail
  useEffect(() => {
    let isMounted = true;
    const targetProj = selectedProject || allProjects[0];
    const pid = targetProj?.project_id || targetProj?.id;
    loadProjectDetailsTelemetry(pid, () => isMounted);
    return () => {
      isMounted = false;
    };
  }, [selectedProject, allProjects, projectSubTab]);

  // DEF-30: Fetch single workflow step details
  const handleOpenWorkflowStep = async (stepId) => {
    const targetProj = selectedProject || allProjects[0];
    const pid = targetProj?.id || targetProj?.project_id;
    if (!pid) return;

    setIsLoadingWorkflowStep(true);
    setIsWorkflowStepModalOpen(true);
    try {
      const details = await getProjectWorkflowStep(pid, stepId);
      setProjectWorkflowStepDetails(details);
    } catch (err) {
      console.warn('Failed to load workflow step details:', err);
      setToastMessage(`Failed to load step details: ${formatApiErrorMessage(err, 'Error')}`);
      setTimeout(() => setToastMessage(null), 3500);
    } finally {
      setIsLoadingWorkflowStep(false);
    }
  };

  // DEF-33: Next action from Step 1 to Step 2 in Create Project wizard
  const handleStep1Next = async () => {
    if (!newProjectName.trim()) {
      setToastMessage('Please enter a Project Name');
      setTimeout(() => setToastMessage(null), 2500);
      return;
    }
    if (!newProjectType) {
      setToastMessage('Please select a Project Type');
      setTimeout(() => setToastMessage(null), 2500);
      return;
    }
    setCreateProjectStep(2);
    setIsLoadingEligibleAdvisors(true);
    try {
      const list = await getEligibleAdvisors();
      setEligibleAdvisors(Array.isArray(list) ? list : []);
    } catch (err) {
      console.warn('Failed to load eligible advisors, trying fallback:', err);
      try {
        const advs = await getAdvisors();
        setEligibleAdvisors(Array.isArray(advs) ? advs : []);
      } catch (e) {
        setEligibleAdvisors([]);
      }
    } finally {
      setIsLoadingEligibleAdvisors(false);
    }
  };

  // Open Project Details Page (fetches live details from API)
  const handleOpenProject = async (project) => {
    setSelectedProject(normalizeProject(project));
    setProjectSubTab('Overview');
    setActiveTab('Project Details');
    try {
      const details = await getProjectDetails(project.id || project.project_id);
      if (details) setSelectedProject(normalizeProject(details));
    } catch (err) {
      console.warn('[DashboardView] getProjectDetails warning:', err);
      setToastMessage(`Unable to access project details: ${formatApiErrorMessage(err, 'Access restricted')}`);
      setTimeout(() => setToastMessage(null), 4000);
    }
  };

  // Handle Opening the Edit Project Modal (Matching media_1794502872352_c23d1671.png)
  const handleOpenEditProjectModal = (proj = currentProject) => {
    const target = proj || currentProject;
    if (!target) return;
    setEditProjectName(target.name || '');
    setEditProjectStatus(target.status || 'In Progress');
    setEditProjectOwner(target.owner || userProfile?.name || 'Project Owner');
    setIsEditProjectModalOpen(true);
  };

  // Permanently save project edits across live backend and localStorage
  const handleSaveProjectEdit = async (e) => {
    if (e) e.preventDefault();
    if (!editProjectName.trim()) {
      setToastMessage('Project name is required.');
      setTimeout(() => setToastMessage(null), 3000);
      return;
    }
    const target = currentProject;
    const pid = target?.id || target?.project_id;
    if (!pid) return;

    setIsSavingProjectEdit(true);
    const updatePayload = {
      name: editProjectName.trim(),
      project_name: editProjectName.trim(),
      status: editProjectStatus,
      owner: target.owner || editProjectOwner || 'Project Owner',
      owner_name: target.owner || editProjectOwner || 'Project Owner',
    };

    try {
      await updateProject(pid, updatePayload);

      const updatedProject = normalizeProject({
        ...target,
        ...updatePayload,
        lastUpdated: 'Just now',
        updated_at: new Date().toISOString(),
      });

      setSelectedProject(updatedProject);
      setAllProjects((prev) =>
        prev.map((p) => {
          if (String(p.id) === String(pid) || String(p.project_id) === String(pid)) {
            return { ...p, ...updatedProject };
          }
          return p;
        })
      );
      saveUserProject(updatedProject);

      setToastMessage(`Project "${updatedProject.name}" updated successfully!`);
      setTimeout(() => setToastMessage(null), 3500);
      setIsEditProjectModalOpen(false);
    } catch (err) {
      console.warn('[DashboardView] Failed to save project edit:', err);
      setToastMessage(`Failed to update project: ${formatApiErrorMessage(err, 'Server error')}`);
      setTimeout(() => setToastMessage(null), 4000);
    } finally {
      setIsSavingProjectEdit(false);
    }
  };

  // Permanently delete/remove a project from backend and local cache
  const handleDeleteProject = async (proj) => {
    const target = proj || currentProject;
    const pid = target?.id || target?.project_id;
    if (!pid) return;

    const confirmed = typeof window !== 'undefined'
      ? window.confirm(`Are you sure you want to remove project "${target.name || pid}"? This will permanently delete the project.`)
      : true;
    if (!confirmed) return;

    try {
      await deleteProject(pid);
      setToastMessage(`Project "${target.name || pid}" removed successfully.`);
      const remaining = allProjects.filter(
        (p) => String(p.id) !== String(pid) && String(p.project_id) !== String(pid)
      );
      setAllProjects(remaining);
      if (remaining.length > 0) {
        setSelectedProject(remaining[0]);
      } else {
        setSelectedProject(null);
        setActiveTab('My Projects');
      }
    } catch (err) {
      console.warn('[DashboardView] handleDeleteProject error:', err);
      setToastMessage(`Failed to remove project: ${formatApiErrorMessage(err, 'Server error')}`);
    } finally {
      setTimeout(() => setToastMessage(null), 3500);
    }
  };

  // Real Project Attachments (PDF uploads via backend /projects/{projectId}/attachments)
  const [projectAttachments, setProjectAttachments] = useState([]);
  const [attachmentLoadError, setAttachmentLoadError] = useState(null);
  const [uploadDocCategory, setUploadDocCategory] = useState('ADVISORY_REFERENCE');
  const [isUploadingDoc, setIsUploadingDoc] = useState(false);
  const [downloadingDocId, setDownloadingDocId] = useState(null);
  const [deletingDocId, setDeletingDocId] = useState(null);
  const fileInputRef = useRef(null);

  useEffect(() => {
    let isMounted = true;
    async function loadAttachments() {
      if (activeTab !== 'Project Details' || projectSubTab !== 'Documents') {
        if (isMounted) {
          setAttachmentLoadError(null);
        }
        return;
      }
      const targetProj = selectedProject || allProjects[0];
      const pid = targetProj?.project_id || targetProj?.id;
      if (!pid) {
        if (isMounted) {
          setAttachmentLoadError(null);
          setProjectAttachments([]);
        }
        return;
      }
      if (isMounted) setAttachmentLoadError(null);
      try {
        const list = await getProjectAttachments(pid);
        if (isMounted) setProjectAttachments(Array.isArray(list) ? list : []);
      } catch (err) {
        if (isMounted) {
          setAttachmentLoadError(classifyApiError(err, 'attachment list'));
          setProjectAttachments([]);
        }
      }
    }
    loadAttachments();
    return () => {
      isMounted = false;
    };
  }, [activeTab, selectedProject, allProjects, projectSubTab]);

  const handleDocUpload = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const targetProj = selectedProject || allProjects[0];
    const pid = targetProj?.project_id || targetProj?.id;
    if (!pid) {
      setToastMessage('Please select a project before uploading documents.');
      setTimeout(() => setToastMessage(null), 3000);
      return;
    }
    setIsUploadingDoc(true);
    try {
      const uploaded = await uploadProjectAttachment(pid, file, uploadDocCategory || 'ADVISORY_REFERENCE');
      setAttachmentLoadError(null);
      setToastMessage(formatAttachmentUploadToast(uploaded, file.name));
      const updated = await getProjectAttachments(pid);
      setProjectAttachments(Array.isArray(updated) ? updated : []);
    } catch (err) {
      const info = classifyApiError(err, 'document upload');
      setToastMessage(`Upload failed: ${info.message}`);
    } finally {
      setIsUploadingDoc(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
      setTimeout(() => setToastMessage(null), 4000);
    }
  };

  // Remove Document Attachment via DELETE /projects/{projectId}/attachments/{attachmentId}
  const handleRemoveAttachment = async (doc) => {
    const targetProj = selectedProject || allProjects[0];
    const pid = targetProj?.project_id || targetProj?.id;
    const attId = doc?.attachment_id || doc?.id;
    const filename = doc?.original_filename || doc?.filename || doc?.name || 'document';

    if (!pid || !attId) {
      setToastMessage('Unable to remove: project or document identifier missing.');
      setTimeout(() => setToastMessage(null), 3000);
      return;
    }
    if (isSyntheticAttachmentId(attId)) {
      setToastMessage('Cannot delete a synthetic or unpersisted attachment record.');
      setTimeout(() => setToastMessage(null), 3000);
      return;
    }

    setDeletingDocId(attId);
    try {
      await deleteProjectAttachment(pid, attId);
      setProjectAttachments((prev) =>
        prev.filter((d) => String(d.attachment_id || d.id) !== String(attId))
      );
      setToastMessage(`Document "${filename}" removed from backend successfully.`);
      const refreshed = await getProjectAttachments(pid);
      if (Array.isArray(refreshed)) {
        setProjectAttachments(refreshed);
      }
    } catch (err) {
      console.warn('[DashboardView] remove attachment error:', err);
      const info = classifyApiError(err, 'document removal');
      setToastMessage(`Failed to remove document: ${info.message}`);
    } finally {
      setDeletingDocId(null);
      setTimeout(() => setToastMessage(null), 4000);
    }
  };

  // FE-03: Authenticated PDF Attachment Open & Download with Bearer Token
  const handleOpenAttachment = async (doc) => {
    const targetProj = selectedProject || allProjects[0];
    const pid = targetProj?.project_id || targetProj?.id;
    const attId = doc?.attachment_id || doc?.id;
    if (!pid || !attId) {
      setToastMessage('Unable to open: project or attachment identifier missing.');
      setTimeout(() => setToastMessage(null), 3000);
      return;
    }
    if (isSyntheticAttachmentId(attId)) {
      setToastMessage('Cannot open an unpersisted or synthetic attachment record.');
      setTimeout(() => setToastMessage(null), 3000);
      return;
    }
    setDownloadingDocId(attId);
    try {
      const filename = doc.original_filename || doc.filename || doc.name || 'document.pdf';
      await openProjectAttachment(pid, attId, filename);
    } catch (err) {
      const info = classifyApiError(err, 'document open');
      setToastMessage(`Open PDF failed: ${info.message}`);
    } finally {
      setDownloadingDocId(null);
      setTimeout(() => setToastMessage(null), 3500);
    }
  };

  const handleDownloadAttachment = async (doc) => {
    const targetProj = selectedProject || allProjects[0];
    const pid = targetProj?.project_id || targetProj?.id;
    const attId = doc?.attachment_id || doc?.id;
    if (!pid || !attId) {
      setToastMessage('Unable to download: project or attachment identifier missing.');
      setTimeout(() => setToastMessage(null), 3000);
      return;
    }
    if (isSyntheticAttachmentId(attId)) {
      setToastMessage('Cannot download an unpersisted or synthetic attachment record.');
      setTimeout(() => setToastMessage(null), 3000);
      return;
    }
    setDownloadingDocId(attId);
    try {
      const filename = doc.original_filename || doc.filename || doc.name || 'document.pdf';
      await downloadProjectAttachment(pid, attId, filename);
      setToastMessage(`Downloaded "${filename}" successfully.`);
    } catch (err) {
      const info = classifyApiError(err, 'document download');
      setToastMessage(`Download failed: ${info.message}`);
    } finally {
      setDownloadingDocId(null);
      setTimeout(() => setToastMessage(null), 3500);
    }
  };

  // DEF-28 & DEF-33: Handle New Project Creation via POST /projects
  const handleCreateProjectSubmit = async (e) => {
    if (e) e.preventDefault();
    if (!newProjectName.trim() || !newProjectType || isSubmittingCreateProject) return;

    setIsSubmittingCreateProject(true);
    const creatorName = currentUser?.name || 'Project Owner';
    const creatorEmail = (currentUser?.email || '').toLowerCase();

    const payload = {
      name: newProjectName.trim(),
      project_name: newProjectName.trim(),
      type: newProjectType,
      ...(newProjectDomain.trim() ? { framework: newProjectDomain.trim(), domain: newProjectDomain.trim() } : {}),
      regulatory_scope: newProjectDomain.trim()
        ? `${newProjectType} - ${newProjectDomain.trim()}`
        : newProjectType,
      description: newProjectDescription.trim() || 'Newly created regulatory project.',
      jurisdiction: newProjectJurisdiction.trim() || 'United Kingdom - FCA',
      owner: creatorName,
      owner_name: creatorName,
      ownerEmail: creatorEmail,
      assigned_advisor: selectedAdvisorForProject
        ? selectedAdvisorForProject.full_name || selectedAdvisorForProject.name || 'Compliance Specialist'
        : null,
    };

    try {
      const createdProject = await createProject(payload);

      // DEF-33: Assign selected advisor if specified
      if (selectedAdvisorForProject && (createdProject?.id || createdProject?.project_id)) {
        const projId = createdProject.id || createdProject.project_id;
        try {
          const advId = selectedAdvisorForProject.id || selectedAdvisorForProject.advisor_id || selectedAdvisorForProject.user_id;
          const advEmail = selectedAdvisorForProject.email || selectedAdvisorForProject.contact_email;
          await selectProjectAdvisor(projId, {
            advisor_id: advId,
            user_id: advId,
            advisor_email: advEmail,
            email: advEmail,
            access_level: 'REGULATORY',
            inviting_user: userName,
            builder_name: userName,
            builder_email: userEmail,
            builder_organization: userProfile?.organization || 'FinRegTech ShipYard',
            builder_role: userRoleTitle,
            project_name: newProjectName,
          });
        } catch (advErr) {
          console.warn('[DashboardView] selectProjectAdvisor warning:', advErr.message);
        }
      }

      // DEF-28: Immediately re-fetch live projects from PostgreSQL / local vault
      const liveProjects = await getProjects();
      setAllProjects(Array.isArray(liveProjects) ? liveProjects : []);

      setToastMessage(`Project "${newProjectName}" created successfully! Persisted in database.`);

      // Reset Form and navigate to My Projects
      setCreateProjectStep(1);
      setNewProjectName('');
      setNewProjectType('');
      setNewProjectDescription('');
      setNewProjectJurisdiction('');
      setNewProjectDomain('');
      setSelectedAdvisorForProject(null);
      setActiveTab('My Projects');
    } catch (err) {
      // Catch error, display backend error message in toast, do NOT navigate away
      setToastMessage(`Project creation failed: ${formatApiErrorMessage(err, 'API error')}`);
    } finally {
      setIsSubmittingCreateProject(false);
      setTimeout(() => setToastMessage(null), 4000);
    }
  };


  // Filtered projects computation with safe string normalization
  const filteredProjects = allProjects.filter((project) => {
    const projName = String(project.name || project.project_name || '').toLowerCase();
    const projType = String(project.type || '').toLowerCase();
    const projId = String(project.id || project.project_id || '').toLowerCase();
    const projOwner = String(project.owner || project.owner_name || '').toLowerCase();
    const q = (searchQuery || '').toLowerCase();

    const matchesSearch =
      projName.includes(q) ||
      projType.includes(q) ||
      projId.includes(q) ||
      projOwner.includes(q);

    const matchesStatus =
      statusFilter === 'All Statuses' ||
      project.status === statusFilter ||
      (statusFilter === 'In Progress' && (project.status === 'ACTIVE' || project.status === 'Active'));

    const matchesType =
      typeFilter === 'All Types' || project.type === typeFilter;

    return matchesSearch && matchesStatus && matchesType;
  });

  // Quick Actions Data
  const quickActions = [
    {
      id: 'new-project',
      title: 'New Project',
      subtitle: 'Start from template',
      icon: FolderPlus,
    },
    {
      id: 'browse-advisors',
      title: 'Browse Advisors',
      subtitle: 'Find an expert',
      icon: Users,
    },
    {
      id: 'regulatory-library',
      title: 'Regulatory Library',
      subtitle: 'Rules & guidance',
      icon: BookOpen,
    },
    {
      id: 'generate-report',
      title: 'Generate Report',
      subtitle: 'Export compliance docs',
      icon: FileText,
    },
  ];

  // Activity Feed populated dynamically from live project audit events
  const activityFeed = (projectAuditEventsList || []).slice(0, 6).map((evt, idx) => {
    const actor = evt.actor_name || evt.actor_email || evt.user || 'System';
    const roleHint = evt.actor_role || evt.role || evt.event_type || 'EV';
    const actionLabel = (evt.action || evt.event_type || 'updated project')
      .toLowerCase()
      .replace(/_/g, ' ');
    const targetLabel =
      evt.relatedProject || evt.affectedResource || evt.project_code || selectedProject?.name || '';
    const timeLabel =
      evt.dateTime ||
      evt.timestamp ||
      (evt.created_at ? new Date(evt.created_at).toLocaleString('en-GB') : 'Recent');
    return {
      id: evt.id || evt.audit_event_id || idx,
      badge: String(roleHint).replace(/[^a-zA-Z0-9]/g, '').slice(0, 2).toUpperCase() || 'EV',
      user: actor,
      action: actionLabel,
      target: targetLabel,
      time: timeLabel,
    };
  });

  const openRequirementsCount = (projectRequirementsList || []).filter((r) => {
    const st = String(r.status || 'OPEN').toUpperCase();
    return st !== 'COMPLETED' && st !== 'CLOSED';
  }).length;
  const pendingReviewsCount = (projectAdviceList || []).filter((a) => {
    const st = String(a.advice_status || a.status || '').toUpperCase();
    return st === 'SUBMITTED' || st === 'PENDING REVIEW';
  }).length;
  const acceptedReviewsCount = (projectAdviceList || []).filter((a) => {
    const st = String(a.advice_status || a.status || '').toUpperCase();
    return st === 'REVIEWED' || st === 'ACCEPTED';
  }).length;
  const clarificationReviewsCount = (projectAdviceList || []).filter((a) => {
    const st = String(a.advice_status || a.status || '').toUpperCase();
    return st === 'DRAFT' || st === 'NEEDS CLARIFICATION';
  }).length;
  const readinessScore = Math.round(
    Number(projectReadinessData?.readiness_percentage ?? projectReadinessData?.readiness_score ?? 0)
  );

  // Metric Cards Config computed dynamically from live user projects & active project telemetry
  const activeCount = allProjects.filter((p) => {
    const s = String(p.status || p.rawStatus || '').toUpperCase();
    return s === 'ACTIVE' || s === 'IN PROGRESS';
  }).length;
  const metricsData = [
    { id: 'active', label: 'Active projects', val: String(activeCount).padStart(2, '0'), sub: `${allProjects.length} total projects` },
    { id: 'requirements', label: 'Open requirements', val: String(openRequirementsCount).padStart(2, '0'), sub: 'From project rulebooks' },
    { id: 'reviews', label: 'Advisor reviews', val: String(pendingReviewsCount).padStart(2, '0'), sub: 'Pending expert sign-off' },
    { id: 'readiness', label: 'Audit readiness', val: `${String(readinessScore).padStart(2, '0')}%`, sub: 'Active project readiness' },
  ];

  // Default active project fallback if null
  const currentProject = selectedProject || allProjects[0];

  return (
    <div className={`min-h-screen w-full flex flex-col font-sans transition-colors duration-300 ${
      isDarkMode ? 'bg-[#121214] text-slate-100' : 'bg-[#e2e8f0] text-slate-800'
    }`}>
      {/* Toast Notification Banner */}
      {toastMessage && (() => {
        const isErrorToast = /fail|unable|cannot|required|please\s|error/i.test(String(toastMessage));
        return (
          <div className={`fixed top-16 right-6 z-50 text-white px-4 py-3 rounded-xl shadow-2xl flex items-center gap-2.5 animate-fadeIn font-semibold text-xs sm:text-sm ${
            isErrorToast ? 'bg-rose-600' : 'bg-emerald-600'
          }`}>
            {isErrorToast ? (
              <AlertTriangle className="w-5 h-5 text-white shrink-0" />
            ) : (
              <CheckCircle2 className="w-5 h-5 text-white shrink-0" />
            )}
            <span>{toastMessage}</span>
          </div>
        );
      })()}

      {/* Top Header Navbar */}
      <header className={`w-full border-b px-4 sm:px-6 py-3 flex items-center justify-between sticky top-0 z-40 transition-colors duration-300 ${
        isDarkMode ? 'bg-[#1a1a1e] border-slate-800' : 'bg-white border-slate-200'
      }`}>
        {/* Left Section: Sidebar Toggle + FRT Logo + Title */}
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => setIsSidebarOpen(!isSidebarOpen)}
            className={`p-1.5 rounded-lg transition-colors cursor-pointer ${
              isDarkMode ? 'text-slate-300 hover:bg-slate-800' : 'text-slate-600 hover:bg-stone-100'
            }`}
          >
            <Menu className="w-5 h-5" />
          </button>

          {/* FRT Square Badge Logo */}
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-[#7c4a27] dark:bg-[#96562c] text-white font-black text-xs flex items-center justify-center tracking-tighter shadow-sm">
              FRT
            </div>
            <span className="font-extrabold tracking-wider text-sm sm:text-base select-none hidden sm:inline-block">
              FINREGTECH SHIPYARD
            </span>
          </div>
        </div>

        {/* Center Title Badge */}
        <div className="hidden md:flex items-center justify-center">
          <span className="font-extrabold tracking-wider text-sm sm:text-base select-none uppercase">
            BUILDER DASHBOARD
          </span>
        </div>

        {/* Right Controls: Notifications & User Profile */}
        <div className="flex items-center gap-3">

          {/* Notification Bell with Interactive Dropdown (DEF-05) */}
          <div className="relative">
            <button
              type="button"
              onClick={() => {
                const opening = !isNotificationMenuOpen;
                setIsNotificationMenuOpen(opening);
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

            {/* Notifications Dropdown Panel (DEF-05 / UAT-NOTIFICATION-01) */}
            {isNotificationMenuOpen && (
              <div className="absolute right-0 mt-3 w-80 sm:w-[350px] rounded-2xl bg-[#16181d] border border-slate-700/80 shadow-2xl overflow-hidden z-50 text-left animate-fadeIn">
                {/* Panel Header */}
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

                {/* Notifications List */}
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
              onClick={() => setIsUserMenuOpen(!isUserMenuOpen)}
              className={`flex items-center gap-2.5 p-1.5 rounded-xl border transition-all cursor-pointer ${
                isDarkMode
                  ? 'border-slate-800 hover:border-slate-700 bg-slate-900/60'
                  : 'border-stone-200 hover:border-stone-300 bg-stone-50'
              }`}
            >
              <div className="w-8 h-8 rounded-lg bg-[#7c4a27]/15 dark:bg-amber-500/20 text-[#7c4a27] dark:text-amber-300 font-bold text-xs flex items-center justify-center border border-[#7c4a27]/20">
                {userInitials}
              </div>
              <span className="text-sm font-semibold hidden md:inline-block">{userName}</span>
              <ChevronDown className="w-4 h-4 text-slate-400" />
            </button>

            {/* User Menu Overlay showing Name, Logged-in Email, and Log out option */}
            {isUserMenuOpen && (
              <div className={`absolute right-0 mt-2 w-60 rounded-xl shadow-2xl border overflow-hidden z-50 animate-fadeIn ${
                isDarkMode ? 'bg-[#1a1a1e] border-slate-800 text-slate-200' : 'bg-white border-stone-200 text-slate-800'
              }`}>
                {/* User Info Header: Name & Logged-in Email */}
                <div className="p-4 border-b border-slate-200 dark:border-slate-800 text-left">
                  <p className="font-bold text-sm text-slate-900 dark:text-slate-100">{userName}</p>
                  <p className="text-slate-400 text-xs mt-0.5 font-normal">{userEmail}</p>
                  <div className="mt-2">
                    <span className="inline-block px-2.5 py-0.5 border border-slate-200 dark:border-slate-700 bg-stone-50 dark:bg-slate-800 text-slate-600 dark:text-slate-300 text-[11px] font-mono rounded">
                      {userRoleTitle}
                    </span>
                  </div>
                </div>

                {/* Log out Option */}
                <div className="py-1 text-left">
                  <button
                    type="button"
                    onClick={async () => {
                      await logoutUser();
                      if (onSignOut) onSignOut();
                    }}
                    className="w-full flex items-center gap-2 px-4 py-2.5 text-xs sm:text-sm font-semibold text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-950/30 transition-colors cursor-pointer"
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
        {/* Left Sidebar Navigation */}
        <aside
          className={`${
            isSidebarOpen ? 'w-64' : 'w-16'
          } transition-all duration-300 border-r flex flex-col justify-between p-3 z-30 shrink-0 ${
            isDarkMode ? 'bg-[#161619] border-slate-800' : 'bg-white border-slate-200'
          }`}
        >
          {/* Navigation Links List */}
          <nav className="space-y-1">
            {[
              { name: 'Dashboard', icon: LayoutDashboard },
              { name: 'My Projects', icon: FolderKanban, badge: allProjects.length },
              { name: 'Create Project', icon: PlusCircle },
              { name: 'Regulatory Requirements', icon: ShieldCheck },
              { name: 'Advisors / Experts', icon: Users },
              { name: 'Advisor Advice', icon: FileText },
              { name: 'Advice & Decisions', icon: FileText },
              { name: 'AI / RAG Findings', icon: Search },
              { name: 'Readiness', icon: LayoutGrid },
              { name: 'Audit Trail', icon: List },
              { name: 'Tools', icon: Wrench },
              { name: 'Settings', icon: Settings },
            ].map((item) => {
              const Icon = item.icon;
              const isActive =
                activeTab === item.name ||
                (item.name === 'My Projects' && activeTab === 'Project Details') ||
                (item.name === 'Regulatory Requirements' && activeTab === 'Regulatory Support');

              return (
                <button
                  key={item.name}
                  type="button"
                  onClick={() => {
                    setActiveTab(item.name);
                    if (item.name === 'Regulatory Requirements') {
                      setTargetRequirementId(null);
                    }
                  }}
                  className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-md text-xs sm:text-sm font-semibold transition-all cursor-pointer ${
                    isActive
                      ? isDarkMode
                        ? 'bg-[#96562c]/20 text-amber-400 border border-[#96562c]/30'
                        : 'bg-amber-50 text-[#7c4a27] border border-amber-200/80 shadow-xs'
                      : isDarkMode
                      ? 'text-slate-400 hover:bg-slate-800 hover:text-slate-200'
                      : 'text-slate-600 hover:bg-stone-100 hover:text-slate-900'
                  }`}
                >
                  <Icon className={`w-4 h-4 shrink-0 ${
                    isActive ? (isDarkMode ? 'text-amber-400' : 'text-[#7c4a27]') : 'text-slate-400'
                  }`} />
                  {isSidebarOpen && (
                    <span className="flex-1 text-left truncate">{item.name}</span>
                  )}
                  {isSidebarOpen && item.badge && (
                    <span className={`text-[11px] px-2 py-0.5 rounded-md font-bold ${
                      isActive
                        ? 'bg-[#7c4a27] text-white'
                        : isDarkMode
                        ? 'bg-slate-800 text-slate-400'
                        : 'bg-stone-100 text-stone-600'
                    }`}>
                      {item.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>
        </aside>

        {/* Dashboard Content Container */}
        <main className="flex-1 p-4 sm:p-6 lg:p-8 max-w-7xl mx-auto space-y-6 overflow-x-hidden">
          {/* TAB 1: DASHBOARD HOME VIEW */}
          {activeTab === 'Dashboard' && (
            <div className="space-y-6 animate-fadeIn">
              {/* Welcome Header Banner */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                  <span className="text-[11px] font-mono font-extrabold tracking-widest text-slate-400 dark:text-slate-500 uppercase block mb-1">
                    {new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' }).toUpperCase()}
                  </span>
                  <h1 className={`text-2xl sm:text-3xl font-bold tracking-tight ${
                    isDarkMode ? 'text-slate-100' : 'text-slate-900'
                  }`}>
                    Welcome back, {currentUser?.name ? currentUser.name.split(' ')[0] : 'Builder'}
                  </h1>
                  <p className={`text-xs sm:text-sm mt-1 font-medium ${
                    isDarkMode ? 'text-slate-300' : 'text-slate-500'
                  }`}>
                    Your regulatory delivery workspace is up to date.
                  </p>
                </div>

                {/* + Create New Project Button */}
                <button
                  type="button"
                  onClick={() => {
                    setIsCreateProjectTouched(!isCreateProjectTouched);
                    setActiveTab('Create Project');
                  }}
                  title="Touch to toggle grey border, cream color lighting glow & zoom-in"
                  className={`px-5 py-3 rounded-xl font-bold text-sm flex items-center justify-center gap-2 transition-all duration-300 cursor-pointer border-2 ${
                    isCreateProjectTouched
                      ? isDarkMode
                        ? 'bg-[#96562c] text-white border-slate-300 scale-[1.04] shadow-[0_0_35px_rgba(251,191,36,0.35),0_12px_36px_rgba(150,86,44,0.4)] ring-4 ring-amber-500/30'
                        : 'bg-[#7c4a27] text-white border-slate-500 scale-[1.04] shadow-[0_0_40px_rgba(254,243,199,0.95),0_14px_40px_rgba(124,74,39,0.3)] ring-4 ring-amber-100/90'
                      : isDarkMode
                      ? 'bg-[#96562c] hover:bg-[#7c4a27] border-slate-700 hover:border-slate-300 text-white hover:scale-[1.04] hover:shadow-[0_0_35px_rgba(251,191,36,0.25)]'
                      : 'bg-[#7c4a27] hover:bg-[#633a1e] border-stone-300 hover:border-slate-500 text-white hover:scale-[1.04] hover:shadow-[0_0_40px_rgba(254,243,199,0.95)]'
                  }`}
                >
                  <Plus className="w-4 h-4 stroke-[3]" />
                  <span>Create New Project</span>
                </button>
              </div>

              {projectsError && (
                <div className="p-4 rounded-xl border border-rose-500/40 bg-rose-950/30 text-rose-200 text-xs sm:text-sm flex items-center justify-between gap-3">
                  <div className="flex items-start gap-2.5">
                    <AlertTriangle className="w-5 h-5 text-rose-400 shrink-0 mt-0.5" />
                    <div>
                      <p className="font-bold text-rose-300">Unable to load projects</p>
                      <p className="text-slate-300 text-xs mt-0.5">{projectsError}</p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => reloadProjects()}
                    className="px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer shrink-0 transition-colors"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    Retry
                  </button>
                </div>
              )}

              {/* 4 METRIC STAT CARDS GRID */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                {metricsData.map((m) => {
                  const isActive = activeMetricId === m.id;
                  return (
                    <div
                      key={m.id}
                      onClick={() => setActiveMetricId(isActive ? null : m.id)}
                      title="Click box to toggle brown border, cream edge lighting glow & zoom-in"
                      className={`p-5 rounded-2xl border transition-all duration-300 cursor-pointer ${
                        isActive
                          ? isDarkMode
                            ? 'bg-[#1e1e24] border-[#96562c] scale-[1.03] shadow-[0_0_35px_rgba(251,191,36,0.25),0_12px_36px_rgba(150,86,44,0.35)] ring-2 ring-[#96562c]/40'
                            : 'bg-[#fdfdf9] border-[#7c4a27] scale-[1.03] shadow-[0_0_40px_rgba(254,243,199,0.95),0_14px_40px_rgba(124,74,39,0.22)] ring-4 ring-amber-100/90'
                          : isDarkMode
                          ? 'bg-[#1a1a1e] border-slate-800 shadow-sm hover:border-[#96562c] hover:scale-[1.02] hover:shadow-[0_0_30px_rgba(251,191,36,0.2),0_10px_28px_rgba(150,86,44,0.28)]'
                          : 'bg-white border-stone-200/90 shadow-xs hover:border-[#7c4a27] hover:scale-[1.02] hover:shadow-[0_0_35px_rgba(254,243,199,0.85),0_12px_32px_rgba(124,74,39,0.18)] hover:bg-[#fdfdfc]'
                      }`}
                    >
                      <p className={`text-xs font-bold tracking-wider uppercase ${
                        isDarkMode ? 'text-amber-300/90' : 'text-slate-500'
                      }`}>{m.label}</p>
                      <p className={`text-3xl sm:text-4xl font-black mt-2 tracking-tight ${
                        isDarkMode ? 'text-slate-100' : 'text-slate-900'
                      }`}>{m.val}</p>
                      <p className={`text-xs mt-1 font-semibold ${
                        isDarkMode ? 'text-slate-300' : 'text-slate-500'
                      }`}>{m.sub}</p>
                    </div>
                  );
                })}
              </div>

              {/* ADVISOR ADVICE & LIVE WORKFLOW OVERVIEW SECTION MATCHING media_1791775936383_c278f0e5.png */}
              <div className="space-y-4">
                {/* TOP CARD: ADVISOR ADVICE */}
                <div className="rounded-2xl border border-slate-200 dark:border-slate-800/90 bg-white dark:bg-[#161619] p-6 shadow-sm">
                  <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-6">
                    {/* Left: Eyebrow + Title */}
                    <div className="min-w-[260px]">
                      <div className="text-[11px] font-mono tracking-widest text-slate-400 uppercase font-semibold mb-1">
                        ADVISOR ADVICE
                      </div>
                      <h2 className="text-lg sm:text-xl font-bold text-slate-900 dark:text-white">
                        {currentProject?.name ? `Expert reviews for ${currentProject.name}` : 'Advisor reviews overview'}
                      </h2>
                    </div>

                    {/* Center: 3 Metrics with vertical divider lines */}
                    <div className="grid grid-cols-3 gap-6 sm:gap-8 flex-1 max-w-xl">
                      <div className="lg:border-l lg:border-slate-800/80 lg:pl-6">
                        <div className="text-[10px] font-mono tracking-wider text-slate-400 uppercase font-semibold mb-1">
                          PENDING REVIEWS
                        </div>
                        <div className="text-xl sm:text-2xl font-bold text-[#e6a13d] dark:text-[#f59e0b]">
                          {pendingReviewsCount}
                        </div>
                      </div>

                      <div className="border-l border-slate-200 dark:border-slate-800/80 pl-6">
                        <div className="text-[10px] font-mono tracking-wider text-slate-400 uppercase font-semibold mb-1">
                          ACCEPTED
                        </div>
                        <div className="text-xl sm:text-2xl font-bold text-[#e6a13d] dark:text-[#f59e0b]">
                          {acceptedReviewsCount}
                        </div>
                      </div>

                      <div className="border-l border-slate-200 dark:border-slate-800/80 pl-6">
                        <div className="text-[10px] font-mono tracking-wider text-slate-400 uppercase font-semibold mb-1">
                          NEEDS CLARIFICATION
                        </div>
                        <div className="text-xl sm:text-2xl font-bold text-[#e6a13d] dark:text-[#f59e0b]">
                          {clarificationReviewsCount}
                        </div>
                      </div>
                    </div>

                    {/* Right: Action Button */}
                    <div className="shrink-0">
                      <button
                        type="button"
                        onClick={() => setActiveTab('Advisor Advice')}
                        className="px-4 py-2.5 rounded-md border border-slate-700/80 bg-[#1e2025] hover:bg-slate-800 text-slate-200 hover:text-white text-xs sm:text-sm font-semibold transition-colors cursor-pointer inline-flex items-center gap-1.5 shadow-sm"
                      >
                        <span>View advisor advice</span>
                        <span>→</span>
                      </button>
                    </div>
                  </div>
                </div>

                {/* BOTTOM 2 CARDS: AI / RAG FINDINGS and READINESS SUMMARY */}
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                  {/* Card 1: AI / RAG Findings */}
                  <div className="rounded-2xl border border-slate-200 dark:border-slate-800/90 bg-white dark:bg-[#161619] p-6 shadow-sm flex flex-col justify-between">
                    <div>
                      <div className="text-[11px] font-mono tracking-widest text-slate-400 uppercase font-semibold mb-1.5">
                        AI / RAG FINDINGS
                      </div>
                      <h3 className="text-lg sm:text-xl font-bold text-slate-900 dark:text-white mb-2">
                        {currentProject ? 'No open evidence conflicts' : 'No findings requiring human review'}
                      </h3>
                      <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400 font-normal leading-relaxed mb-6">
                        {currentProject ? `AI retrieval-augmented findings for ${currentProject.name} will appear once documents are linked.` : 'Connect project requirements to generate RAG findings.'}
                      </p>
                    </div>
                    <div>
                      <button
                        type="button"
                        onClick={() => setActiveTab('AI / RAG Findings')}
                        className="px-4 py-2.5 rounded-md border border-slate-700/80 bg-[#1e2025] hover:bg-slate-800 text-slate-200 hover:text-white text-xs sm:text-sm font-semibold transition-colors cursor-pointer inline-flex items-center gap-1.5 shadow-sm"
                      >
                        <span>Review AI findings</span>
                        <span>→</span>
                      </button>
                    </div>
                  </div>

                  {/* Card 2: Readiness Summary */}
                  <div className="rounded-2xl border border-slate-200 dark:border-slate-800/90 bg-white dark:bg-[#161619] p-6 shadow-sm flex flex-col justify-between">
                    <div>
                      <div className="text-[11px] font-mono tracking-widest text-slate-400 uppercase font-semibold mb-1.5">
                        READINESS SUMMARY
                      </div>
                      <h3 className="text-lg sm:text-xl font-bold text-slate-900 dark:text-white mb-2">
                        {currentProject ? `${currentProject.progress || 0}% progressing` : '0% progressing'}
                      </h3>
                      <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400 font-normal leading-relaxed mb-6">
                        {currentProject ? 'Readiness updates as shared advice statuses change.' : 'No readiness items recorded. Connect requirements to begin tracking.'}
                      </p>
                    </div>
                    <div>
                      <button
                        type="button"
                        onClick={() => setActiveTab('Readiness')}
                        className="px-4 py-2.5 rounded-md border border-slate-700/80 bg-[#1e2025] hover:bg-slate-800 text-slate-200 hover:text-white text-xs sm:text-sm font-semibold transition-colors cursor-pointer inline-flex items-center gap-1.5 shadow-sm"
                      >
                        <span>Open readiness</span>
                        <span>→</span>
                      </button>
                    </div>
                  </div>
                </div>
              </div>

              {/* RECENT PROJECTS CONTAINER BOX */}
              <div
                onClick={() => setIsRecentProjectsActive(!isRecentProjectsActive)}
                title="Click to toggle cream edge lighting glow & zoom-in"
                className={`rounded-2xl border transition-all duration-300 overflow-hidden cursor-pointer ${
                  isRecentProjectsActive
                    ? isDarkMode
                      ? 'bg-[#1e1e24] border-[#96562c] scale-[1.015] shadow-[0_0_35px_rgba(251,191,36,0.25),0_12px_36px_rgba(150,86,44,0.35)] ring-2 ring-[#96562c]/40'
                      : 'bg-[#fdfdf9] border-[#7c4a27] scale-[1.015] shadow-[0_0_40px_rgba(254,243,199,0.95),0_14px_40px_rgba(124,74,39,0.22)] ring-4 ring-amber-100/90'
                    : isDarkMode
                    ? 'bg-[#1a1a1e] border-slate-800 shadow-sm hover:border-[#96562c] hover:scale-[1.01] hover:shadow-[0_0_30px_rgba(251,191,36,0.2),0_10px_28px_rgba(150,86,44,0.28)]'
                    : 'bg-white border-stone-200/90 shadow-xs hover:border-[#7c4a27] hover:scale-[1.01] hover:shadow-[0_0_35px_rgba(254,243,199,0.85),0_12px_32px_rgba(124,74,39,0.18)] hover:bg-[#fdfdfc]'
                }`}
              >
                <div className="p-5 border-b flex items-center justify-between border-slate-200 dark:border-slate-800">
                  <div>
                    <h2 className={`text-base sm:text-lg font-bold tracking-tight ${
                      isDarkMode ? 'text-slate-100' : 'text-slate-900'
                    }`}>
                      My Projects
                    </h2>
                    <p className="text-xs text-slate-400 font-normal mt-0.5">
                      Recently updated regulatory initiatives
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setActiveTab('My Projects');
                    }}
                    className="px-4 py-2 rounded-xl border border-slate-700 bg-slate-800/80 hover:bg-slate-700 text-slate-200 text-xs font-bold transition-colors cursor-pointer"
                  >
                    View all projects
                  </button>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs sm:text-sm border-collapse">
                    <thead>
                      <tr className={`border-b text-[11px] font-extrabold uppercase tracking-wider ${
                        isDarkMode
                          ? 'border-slate-800 bg-slate-900/80 text-slate-400'
                          : 'border-stone-100 bg-stone-50/80 text-stone-500'
                      }`}>
                        <th className="py-3.5 px-5">PROJECT</th>
                        <th className="py-3.5 px-5">TYPE</th>
                        <th className="py-3.5 px-5">STATUS</th>
                        <th className="py-3.5 px-5">OWNER</th>
                        <th className="py-3.5 px-5">LAST UPDATED</th>
                        <th className="py-3.5 px-5 text-right"></th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800/60 font-medium">
                      {allProjects.length === 0 ? (
                        <tr>
                          <td colSpan={6} className="py-12 px-5 text-center">
                            <Folder className="w-10 h-10 text-slate-500 mx-auto mb-2.5 stroke-[1.5]" />
                            <p className="text-sm font-bold text-slate-200">No projects created yet</p>
                            <p className="text-xs text-slate-400 mt-1 max-w-sm mx-auto">
                              Launch your first regulatory compliance project by clicking "Create Project" in Quick Actions below.
                            </p>
                          </td>
                        </tr>
                      ) : (
                        allProjects.slice(0, 4).map((project) => (
                          <tr
                            key={project.id}
                            className={`transition-colors ${
                              isDarkMode ? 'hover:bg-slate-800/40' : 'hover:bg-stone-50/90'
                            }`}
                          >
                            <td className="py-4 px-5">
                              <div className={`font-bold text-sm ${isDarkMode ? 'text-slate-100' : 'text-slate-900'}`}>
                                {project.name}
                              </div>
                              <div className="text-[11px] font-mono text-slate-500 mt-0.5">
                                {project.id}
                              </div>
                            </td>
                            <td className={`py-4 px-5 font-medium text-xs sm:text-sm ${
                              isDarkMode ? 'text-slate-300' : 'text-slate-600'
                            }`}>
                              {project.type}
                            </td>
                            <td className="py-4 px-5">
                              <span className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold border ${project.statusColor}`}>
                                <span className={`w-1.5 h-1.5 rounded-full ${project.dotColor}`} />
                                {project.status}
                              </span>
                            </td>
                            <td className={`py-4 px-5 font-medium text-xs sm:text-sm ${
                              isDarkMode ? 'text-slate-300' : 'text-slate-600'
                            }`}>
                              {project.owner || currentUser?.name || 'Project Owner'}
                            </td>
                            <td className={`py-4 px-5 font-medium text-xs sm:text-sm ${
                              isDarkMode ? 'text-slate-300' : 'text-slate-600'
                            }`}>
                              {formatProjectDate(project.lastUpdated || project.updated_at, 'Recently')}
                            </td>
                          <td className="py-4 px-5 text-right">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleOpenProject(project);
                              }}
                              className={`text-xs font-bold hover:underline inline-flex items-center gap-1 cursor-pointer ${
                                isDarkMode ? 'text-slate-300 hover:text-white' : 'text-[#7c4a27]'
                              }`}
                            >
                              <span>Open</span>
                              <ArrowRight className="w-3.5 h-3.5" />
                            </button>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                  </table>
                </div>
              </div>

              {/* QUICK ACTIONS & ACTIVITY FEED ROW */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 pt-2">
                <div
                  onClick={() => setIsQuickActionsActive(!isQuickActionsActive)}
                  title="Click box to toggle brown border, cream edge lighting glow & zoom-in"
                  className={`rounded-2xl border transition-all duration-300 overflow-hidden cursor-pointer ${
                    isQuickActionsActive
                      ? isDarkMode
                        ? 'bg-[#1e1e24] border-[#96562c] scale-[1.015] shadow-[0_0_35px_rgba(251,191,36,0.25),0_12px_36px_rgba(150,86,44,0.35)] ring-2 ring-[#96562c]/40'
                        : 'bg-[#fdfdf9] border-[#7c4a27] scale-[1.015] shadow-[0_0_40px_rgba(254,243,199,0.95),0_14px_40px_rgba(124,74,39,0.22)] ring-4 ring-amber-100/90'
                      : isDarkMode
                      ? 'bg-[#1a1a1e] border-slate-800 shadow-sm hover:border-[#96562c] hover:scale-[1.01]'
                      : 'bg-white border-stone-200/90 shadow-xs hover:border-[#7c4a27] hover:scale-[1.01] hover:bg-[#fdfdfc]'
                  }`}
                >
                  <div className="p-5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
                    <h2 className={`text-base sm:text-lg font-bold tracking-tight ${
                      isDarkMode ? 'text-slate-100' : 'text-slate-900'
                    }`}>
                      Quick Actions
                    </h2>
                    {isQuickActionsActive && <Sparkles className="w-4 h-4 text-[#7c4a27] dark:text-amber-400" />}
                  </div>

                  <div className="p-5 grid grid-cols-1 sm:grid-cols-2 gap-4">
                    {quickActions.map((action) => {
                      const IconComponent = action.icon;
                      const isActionActive = activeQuickActionId === action.id;

                      return (
                        <button
                          key={action.id}
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            if (action.id === 'new-project') {
                              setActiveTab('Create Project');
                            } else if (action.id === 'browse-advisors') {
                              setActiveTab('Advisors / Experts');
                            } else {
                              setActiveQuickActionId(isActionActive ? null : action.id);
                            }
                          }}
                          className={`p-4 rounded-xl border text-left transition-all duration-300 cursor-pointer group ${
                            isActionActive
                              ? isDarkMode
                                ? 'bg-slate-800/90 border-[#96562c] scale-[1.03] shadow-[0_0_25px_rgba(251,191,36,0.3)]'
                                : 'bg-[#fdfdf9] border-[#7c4a27] scale-[1.03] shadow-[0_0_30px_rgba(254,243,199,0.95),0_10px_28px_rgba(124,74,39,0.2)] ring-4 ring-amber-100/90'
                              : isDarkMode
                              ? 'bg-slate-900/60 border-slate-800 hover:border-[#96562c] hover:scale-[1.02] hover:bg-slate-800/60'
                              : 'bg-stone-50/70 border-stone-200/80 hover:border-[#7c4a27] hover:scale-[1.02] hover:bg-stone-100/80 shadow-xs'
                          }`}
                        >
                          <div className="flex items-center justify-between mb-2">
                            <div className={`w-9 h-9 rounded-lg flex items-center justify-center transition-colors ${
                              isActionActive || isDarkMode
                                ? 'bg-[#96562c] text-white'
                                : 'bg-amber-100/60 text-[#7c4a27] group-hover:bg-[#7c4a27] group-hover:text-white'
                            }`}>
                              <IconComponent className="w-5 h-5 stroke-[2.2]" />
                            </div>
                            <ArrowRight className="w-4 h-4 text-slate-300 dark:text-slate-600 group-hover:text-[#7c4a27] dark:group-hover:text-amber-400 transition-colors" />
                          </div>
                          <p className={`font-bold text-sm tracking-tight ${
                            isDarkMode ? 'text-slate-100' : 'text-slate-900'
                          }`}>
                            {action.title}
                          </p>
                          <p className={`text-xs mt-0.5 font-semibold ${
                            isDarkMode ? 'text-slate-300' : 'text-slate-500'
                          }`}>
                            {action.subtitle}
                          </p>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div
                  onClick={() => setIsActivityFeedActive(!isActivityFeedActive)}
                  title="Click box to toggle brown border, cream edge lighting glow & zoom-in"
                  className={`rounded-2xl border transition-all duration-300 overflow-hidden cursor-pointer ${
                    isActivityFeedActive
                      ? isDarkMode
                        ? 'bg-[#1e1e24] border-[#96562c] scale-[1.015] shadow-[0_0_35px_rgba(251,191,36,0.25),0_12px_36px_rgba(150,86,44,0.35)] ring-2 ring-[#96562c]/40'
                        : 'bg-[#fdfdf9] border-[#7c4a27] scale-[1.015] shadow-[0_0_40px_rgba(254,243,199,0.95),0_14px_40px_rgba(124,74,39,0.22)] ring-4 ring-amber-100/90'
                      : isDarkMode
                      ? 'bg-[#1a1a1e] border-slate-800 shadow-sm hover:border-[#96562c] hover:scale-[1.01]'
                      : 'bg-white border-stone-200/90 shadow-xs hover:border-[#7c4a27] hover:scale-[1.01] hover:bg-[#fdfdfc]'
                  }`}
                >
                  <div className="p-5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
                    <h2 className={`text-base sm:text-lg font-bold tracking-tight ${
                      isDarkMode ? 'text-slate-100' : 'text-slate-900'
                    }`}>
                      Activity Feed
                    </h2>
                    {isActivityFeedActive && <Sparkles className="w-4 h-4 text-[#7c4a27] dark:text-amber-400" />}
                  </div>

                  <div className="divide-y divide-slate-100 dark:divide-slate-800/70">
                    {activityFeed.length === 0 ? (
                      <div className="p-8 text-center text-xs text-slate-500 dark:text-slate-400">
                        No recent activity recorded yet. Live audit stream events will appear here once projects or requirements are updated.
                      </div>
                    ) : (
                      activityFeed.map((item) => (
                        <div
                          key={item.id}
                          className={`p-4 flex items-start gap-3.5 transition-all duration-300 ${
                            isDarkMode ? 'hover:bg-slate-800/40' : 'hover:bg-stone-50/80'
                          }`}
                        >
                          <div className={`w-9 h-9 rounded-lg font-bold text-xs flex items-center justify-center shrink-0 border mt-0.5 ${
                            isDarkMode
                              ? 'bg-slate-800 border-slate-700 text-amber-400'
                              : 'bg-stone-100 border-stone-200 text-[#7c4a27]'
                          }`}>
                            {item.badge}
                          </div>

                          <div className="flex-1 text-xs sm:text-sm">
                            <p className={isDarkMode ? 'text-slate-100 font-medium' : 'text-slate-800'}>
                              <span className="font-bold">{item.user}</span>{' '}
                              <span className="text-slate-600 dark:text-slate-300">{item.action}</span>{' '}
                              <span className="font-bold text-[#7c4a27] dark:text-amber-400">{item.target}</span>
                            </p>

                            <p className={`text-xs mt-1 font-semibold flex items-center gap-1 ${
                              isDarkMode ? 'text-slate-400' : 'text-slate-500'
                            }`}>
                              <Clock className="w-3 h-3 text-slate-400" />
                              <span>{item.time}</span>
                            </p>
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* TAB 2: MY PROJECTS VIEW */}
          {activeTab === 'My Projects' && (
            <div className="space-y-6 animate-fadeIn">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                  <h1 className={`text-2xl sm:text-3xl font-bold tracking-tight ${
                    isDarkMode ? 'text-slate-100' : 'text-slate-900'
                  }`}>
                    My Projects
                  </h1>
                  <p className={`text-xs sm:text-sm mt-1 font-medium ${
                    isDarkMode ? 'text-slate-300' : 'text-slate-500'
                  }`}>
                    {allProjects.length} projects <span className="mx-1">·</span> {filteredProjects.length} shown
                  </p>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    setIsCreateProjectTouched(!isCreateProjectTouched);
                    setActiveTab('Create Project');
                  }}
                  title="Touch to toggle grey border, cream color lighting glow & zoom-in"
                  className={`px-5 py-3 rounded-xl font-bold text-sm flex items-center justify-center gap-2 transition-all duration-300 cursor-pointer border-2 ${
                    isCreateProjectTouched
                      ? isDarkMode
                        ? 'bg-[#96562c] text-white border-slate-300 scale-[1.04] shadow-[0_0_35px_rgba(251,191,36,0.35),0_12px_36px_rgba(150,86,44,0.4)] ring-4 ring-amber-500/30'
                        : 'bg-[#7c4a27] text-white border-slate-500 scale-[1.04] shadow-[0_0_40px_rgba(254,243,199,0.95),0_14px_40px_rgba(124,74,39,0.3)] ring-4 ring-amber-100/90'
                      : isDarkMode
                      ? 'bg-[#96562c] hover:bg-[#7c4a27] border-slate-700 hover:border-slate-300 text-white hover:scale-[1.04] hover:shadow-[0_0_35px_rgba(251,191,36,0.25)]'
                      : 'bg-[#7c4a27] hover:bg-[#633a1e] border-stone-300 hover:border-slate-500 text-white hover:scale-[1.04] hover:shadow-[0_0_40px_rgba(254,243,199,0.95)]'
                  }`}
                >
                  <Plus className="w-4 h-4 stroke-[3]" />
                  <span>Create New Project</span>
                </button>
              </div>

              {projectsError && (
                <div className="p-4 rounded-xl border border-rose-500/40 bg-rose-950/30 text-rose-200 text-xs sm:text-sm flex items-center justify-between gap-3">
                  <div className="flex items-start gap-2.5">
                    <AlertTriangle className="w-5 h-5 text-rose-400 shrink-0 mt-0.5" />
                    <div>
                      <p className="font-bold text-rose-300">Unable to load projects</p>
                      <p className="text-slate-300 text-xs mt-0.5">{projectsError}</p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => reloadProjects()}
                    className="px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer shrink-0 transition-colors"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    Retry
                  </button>
                </div>
              )}

              <div className="flex flex-col md:flex-row items-stretch md:items-center justify-between gap-3.5">
                <div className="relative flex-1 max-w-md">
                  <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-slate-400">
                    <Search className="w-4 h-4" />
                  </div>
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search projects..."
                    className={`w-full pl-10 pr-4 py-2.5 text-sm rounded-xl border focus:outline-none transition-all ${
                      isDarkMode
                        ? 'bg-[#1a1a1e] border-slate-800 text-slate-100 placeholder-slate-500 hover:border-[#96562c] focus:border-[#96562c] focus:ring-4 focus:ring-[#96562c]/20'
                        : 'bg-white border-stone-200 text-slate-900 placeholder-slate-400 hover:border-[#7c4a27] focus:border-[#7c4a27] focus:ring-4 focus:ring-[#7c4a27]/15'
                    }`}
                  />
                </div>

                <div className="flex flex-wrap items-center gap-2.5">
                  <select
                    value={statusFilter}
                    onChange={(e) => setStatusFilter(e.target.value)}
                    className={`px-3 py-2.5 rounded-xl border text-xs sm:text-sm font-semibold focus:outline-none cursor-pointer transition-all ${
                      isDarkMode
                        ? 'bg-[#1a1a1e] border-slate-800 text-slate-200 hover:border-[#96562c]'
                        : 'bg-white border-stone-200 text-slate-700 hover:border-[#7c4a27]'
                    }`}
                  >
                    <option value="All Statuses">All Statuses</option>
                    <option value="In Progress">In Progress</option>
                    <option value="Under Review">Under Review</option>
                    <option value="Draft">Draft</option>
                    <option value="Completed">Completed</option>
                  </select>

                  <select
                    value={typeFilter}
                    onChange={(e) => setTypeFilter(e.target.value)}
                    className={`px-3 py-2.5 rounded-xl border text-xs sm:text-sm font-semibold focus:outline-none cursor-pointer transition-all ${
                      isDarkMode
                        ? 'bg-[#1a1a1e] border-slate-800 text-slate-200 hover:border-[#96562c]'
                        : 'bg-white border-stone-200 text-slate-700 hover:border-[#7c4a27]'
                    }`}
                  >
                    <option value="All Types">All Types</option>
                    <option value="AML/CTF">AML/CTF</option>
                    <option value="KYC/CDD">KYC/CDD</option>
                    <option value="Regulatory Reporting">Regulatory Reporting</option>
                    <option value="Data Governance">Data Governance</option>
                  </select>

                  <div className={`flex items-center p-1 rounded-xl border ${
                    isDarkMode ? 'bg-[#1a1a1e] border-slate-800' : 'bg-white border-stone-200'
                  }`}>
                    <button
                      type="button"
                      onClick={() => setViewMode('list')}
                      title="List View"
                      className={`p-1.5 rounded-lg transition-all cursor-pointer ${
                        viewMode === 'list'
                          ? isDarkMode
                            ? 'bg-[#96562c] text-white'
                            : 'bg-[#7c4a27] text-white'
                          : 'text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'
                      }`}
                    >
                      <List className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setViewMode('grid')}
                      title="Grid View"
                      className={`p-1.5 rounded-lg transition-all cursor-pointer ${
                        viewMode === 'grid'
                          ? isDarkMode
                            ? 'bg-[#96562c] text-white'
                            : 'bg-[#7c4a27] text-white'
                          : 'text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'
                      }`}
                    >
                      <LayoutGrid className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              </div>

              <div
                onClick={() => setIsMyProjectsBoxActive(!isMyProjectsBoxActive)}
                title="Click box to toggle brown border, cream edge lighting glow & zoom-in"
                className={`rounded-2xl border transition-all duration-300 overflow-hidden cursor-pointer ${
                  isMyProjectsBoxActive
                    ? isDarkMode
                      ? 'bg-[#1e1e24] border-[#96562c] scale-[1.015] shadow-[0_0_35px_rgba(251,191,36,0.25),0_12px_36px_rgba(150,86,44,0.35)] ring-2 ring-[#96562c]/40'
                      : 'bg-[#fdfdf9] border-[#7c4a27] scale-[1.015] shadow-[0_0_40px_rgba(254,243,199,0.95),0_14px_40px_rgba(124,74,39,0.22)] ring-4 ring-amber-100/90'
                    : isDarkMode
                    ? 'bg-[#1a1a1e] border-slate-800 shadow-sm hover:border-[#96562c] hover:scale-[1.01]'
                    : 'bg-white border-stone-200/90 shadow-xs hover:border-[#7c4a27] hover:scale-[1.01] hover:bg-[#fdfdfc]'
                }`}
              >
                {viewMode === 'list' ? (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs sm:text-sm border-collapse">
                      <thead>
                        <tr className={`border-b text-[11px] font-extrabold uppercase tracking-wider ${
                          isDarkMode
                            ? 'border-slate-800 bg-slate-900/80 text-slate-200'
                            : 'border-stone-100 bg-stone-50/80 text-stone-500'
                        }`}>
                          <th className="py-3.5 px-5">ID</th>
                          <th className="py-3.5 px-5">PROJECT NAME</th>
                          <th className="py-3.5 px-5">TYPE</th>
                          <th className="py-3.5 px-5">STATUS</th>
                          <th className="py-3.5 px-5">LAST UPDATED</th>
                          <th className="py-3.5 px-5">OWNER</th>
                          <th className="py-3.5 px-5 text-right">ACTION</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800/60 font-medium">
                        {filteredProjects.length === 0 ? (
                          <tr>
                            <td colSpan={7} className="py-12 px-5 text-center">
                              <FolderKanban className="w-10 h-10 text-slate-500 mx-auto mb-3 stroke-[1.5]" />
                              <p className="text-sm font-bold text-slate-200">No projects found</p>
                              <p className="text-xs text-slate-400 mt-1 max-w-sm mx-auto">
                                {searchQuery || statusFilter !== 'All Statuses' || typeFilter !== 'All Types'
                                  ? 'No projects match your current filter criteria.'
                                  : 'No projects created yet. Launch your first compliance project to get started.'}
                              </p>
                              {(!searchQuery && statusFilter === 'All Statuses' && typeFilter === 'All Types') && (
                                <button
                                  type="button"
                                  onClick={() => setActiveTab('Create Project')}
                                  className="mt-4 px-4 py-2 rounded-xl bg-[#7c4a27] hover:bg-[#96562c] text-white text-xs font-bold transition-colors cursor-pointer"
                                >
                                  Create Project
                                </button>
                              )}
                            </td>
                          </tr>
                        ) : (
                          filteredProjects.map((project) => (
                            <tr
                              key={project.id}
                              className={`transition-colors ${
                                isDarkMode ? 'hover:bg-slate-800/40' : 'hover:bg-stone-50/90'
                              }`}
                            >
                              <td className="py-4 px-5 font-mono text-xs font-semibold text-slate-500 dark:text-slate-300">
                                {project.id}
                              </td>
                              <td className="py-4 px-5 font-bold text-slate-900 dark:text-slate-100">
                                {project.name}
                              </td>
                              <td className="py-4 px-5 text-slate-600 dark:text-slate-300">
                                {project.type}
                              </td>
                              <td className="py-4 px-5">
                                <span className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-md text-xs font-bold border ${project.statusColor || 'bg-amber-950/40 text-amber-400 border-amber-800/50'}`}>
                                  <span className={`w-1.5 h-1.5 rounded-full ${project.dotColor || 'bg-amber-400'}`} />
                                  {project.status || 'In Progress'}
                                </span>
                              </td>
                              <td className="py-4 px-5 text-slate-600 dark:text-slate-300">
                                {formatProjectDate(project.lastUpdated || project.updated_at, 'Recently')}
                              </td>
                              <td className="py-4 px-5 font-medium text-slate-700 dark:text-slate-200">
                                {project.owner || 'Project Owner'}
                              </td>
                              <td className="py-4 px-5 text-right whitespace-nowrap">
                                <div className="flex items-center justify-end gap-3">
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      handleOpenProject(project);
                                    }}
                                    className="text-xs font-bold text-[#7c4a27] dark:text-amber-400 hover:underline inline-flex items-center gap-1 cursor-pointer"
                                  >
                                    <span>Open</span>
                                    <ArrowRight className="w-3.5 h-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      handleDeleteProject(project);
                                    }}
                                    title="Delete project"
                                    className="text-slate-400 hover:text-rose-400 p-1 rounded transition-colors cursor-pointer"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                ) : filteredProjects.length === 0 ? (
                  <div className="py-16 px-5 text-center">
                    <FolderKanban className="w-10 h-10 text-slate-500 mx-auto mb-3 stroke-[1.5]" />
                    <p className="text-sm font-bold text-slate-200">No projects found</p>
                    <p className="text-xs text-slate-400 mt-1 max-w-sm mx-auto">
                      {searchQuery || statusFilter !== 'All Statuses' || typeFilter !== 'All Types'
                        ? 'No projects match your current filter criteria.'
                        : 'No projects created yet. Launch your first compliance project to get started.'}
                    </p>
                    {(!searchQuery && statusFilter === 'All Statuses' && typeFilter === 'All Types') && (
                      <button
                        type="button"
                        onClick={() => setActiveTab('Create Project')}
                        className="mt-4 px-4 py-2 rounded-xl bg-[#7c4a27] hover:bg-[#96562c] text-white text-xs font-bold transition-colors cursor-pointer"
                      >
                        Create Project
                      </button>
                    )}
                  </div>
                ) : (
                  <div className="p-5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                    {filteredProjects.map((project) => (
                      <div
                        key={project.id}
                        className={`p-5 rounded-xl border text-left transition-all duration-300 cursor-pointer ${
                          isDarkMode
                            ? 'bg-slate-900/60 border-slate-800 hover:border-[#96562c]'
                            : 'bg-stone-50/70 border-stone-200/80 hover:border-[#7c4a27]'
                        }`}
                      >
                        <div className="flex items-center justify-between mb-3">
                          <span className="font-mono text-xs font-bold text-slate-500 dark:text-slate-300">{project.id}</span>
                          <span className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded text-[11px] font-bold border ${project.statusColor || 'bg-amber-950/40 text-amber-400 border-amber-800/50'}`}>
                            <span className={`w-1.5 h-1.5 rounded-full ${project.dotColor || 'bg-amber-400'}`} />
                            {project.status || 'In Progress'}
                          </span>
                        </div>
                        <h3 className="font-bold text-base text-slate-900 dark:text-slate-100 mb-1">{project.name}</h3>
                        <p className="text-xs text-slate-500 dark:text-slate-300 mb-4">{project.type}</p>
                        <div className="flex items-center justify-between pt-3 border-t border-slate-200 dark:border-slate-800 text-xs">
                          <span className="text-slate-500 dark:text-slate-300 font-medium">{project.owner || 'Project Owner'}</span>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleOpenProject(project);
                            }}
                            className="font-bold text-[#7c4a27] dark:text-amber-400 hover:underline flex items-center gap-1"
                          >
                            <span>Open</span>
                            <ArrowRight className="w-3 h-3" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* TAB 3: CREATE PROJECT VIEW (Matching uploaded image media_1791737402091_0e2c6bea.png) */}
          {activeTab === 'Create Project' && (
            <div className="space-y-6 animate-fadeIn max-w-5xl text-left">
              {/* Header Title & Subtitle */}
              <div className="space-y-1.5">
                <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-slate-100">
                  Create Project
                </h1>
                <p className="text-xs sm:text-sm text-slate-400 font-normal">
                  Add the essentials now. Optional profile information and documents can be completed later.
                </p>
              </div>

              {/* 2-Step Wizard Navigation Bar (DEF-33) */}
              <div className="rounded-xl border border-slate-800 bg-[#161619] grid grid-cols-1 sm:grid-cols-2 divide-y sm:divide-y-0 sm:divide-x divide-slate-800 overflow-hidden shadow-sm">
                {/* Step 1: Project Details */}
                <button
                  type="button"
                  onClick={() => setCreateProjectStep(1)}
                  className={`p-3.5 sm:px-6 flex items-center justify-center sm:justify-start gap-3 transition-colors cursor-pointer ${
                    createProjectStep === 1 ? 'bg-amber-500/5' : 'hover:bg-slate-800/30'
                  }`}
                >
                  <div className={`w-6 h-6 rounded-full border flex items-center justify-center text-xs font-bold shrink-0 ${
                    createProjectStep === 1
                      ? 'border-amber-500/90 text-amber-400 bg-amber-500/10'
                      : 'border-slate-700 text-slate-400'
                  }`}>
                    1
                  </div>
                  <span className={`text-xs sm:text-sm font-bold ${
                    createProjectStep === 1 ? 'text-slate-100' : 'text-slate-400'
                  }`}>
                    1. Project Details
                  </span>
                </button>

                {/* Step 2: Select Advisor */}
                <button
                  type="button"
                  onClick={handleStep1Next}
                  className={`p-3.5 sm:px-6 flex items-center justify-center sm:justify-start gap-3 transition-colors cursor-pointer ${
                    createProjectStep === 2 ? 'bg-amber-500/5' : 'hover:bg-slate-800/30'
                  }`}
                >
                  <div className={`w-6 h-6 rounded-full border flex items-center justify-center text-xs font-bold shrink-0 ${
                    createProjectStep === 2
                      ? 'border-amber-500/90 text-amber-400 bg-amber-500/10'
                      : 'border-slate-700 text-slate-400'
                  }`}>
                    2
                  </div>
                  <span className={`text-xs sm:text-sm font-semibold ${
                    createProjectStep === 2 ? 'text-slate-100' : 'text-slate-400'
                  }`}>
                    2. Select Advisor
                  </span>
                </button>
              </div>

              {/* STEP 1: PROJECT INFORMATION FORM (Direct match with media_1791737402091_0e2c6bea.png) */}
              {createProjectStep === 1 && (
                <div className="rounded-2xl border border-slate-800/90 bg-[#161619] p-6 sm:p-8 space-y-6 text-left shadow-xl animate-fadeIn">
                  <h2 className="text-lg sm:text-xl font-bold text-slate-100">
                    Project Information
                  </h2>

                  <form onSubmit={(e) => { e.preventDefault(); handleStep1Next(); }} className="space-y-6">
                    {/* Row 1: Project Name & Project Type */}
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                      <div className="space-y-2">
                        <label className="block text-xs font-semibold text-slate-200">
                          Project Name <span className="text-amber-400">*</span>
                        </label>
                        <input
                          type="text"
                          required
                          value={newProjectName}
                          onChange={(e) => setNewProjectName(e.target.value)}
                          placeholder="e.g. ABC Shield"
                          className="w-full px-4 py-3 text-sm rounded-xl border border-slate-800 bg-[#121214] text-slate-100 placeholder-slate-500 focus:outline-none focus:border-[#96562c] focus:ring-2 focus:ring-[#96562c]/20 transition-all"
                        />
                      </div>

                      <div className="space-y-2">
                        <label className="block text-xs font-semibold text-slate-200">
                          Project Type <span className="text-amber-400">*</span>
                        </label>
                        <select
                          required
                          value={newProjectType}
                          onChange={(e) => setNewProjectType(e.target.value)}
                          className="w-full px-4 py-3 text-sm rounded-xl border border-slate-800 bg-[#121214] text-slate-200 focus:outline-none focus:border-[#96562c] cursor-pointer transition-all"
                        >
                          <option value="">Select project type</option>
                          <option value="AML/CTF">AML/CTF (Anti-Money Laundering)</option>
                          <option value="KYC/CDD">KYC/CDD (Know Your Customer)</option>
                          <option value="Regulatory Reporting">Regulatory Reporting</option>
                          <option value="Data Governance">Data Governance</option>
                          <option value="Consumer Duty / Conduct">Consumer Duty / Conduct</option>
                        </select>
                      </div>
                    </div>

                    {/* Row 2: Jurisdiction */}
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                      <div className="space-y-2">
                        <label className="block text-xs font-semibold text-slate-200">
                          Jurisdiction <span className="text-amber-400">*</span>
                        </label>
                        <select
                          required
                          value={newProjectJurisdiction}
                          onChange={(e) => setNewProjectJurisdiction(e.target.value)}
                          className="w-full px-4 py-3 text-sm rounded-xl border border-slate-800 bg-[#121214] text-slate-200 focus:outline-none focus:border-[#96562c] cursor-pointer transition-all"
                        >
                          <option value="">Select jurisdiction</option>
                          <option value="United Kingdom">United Kingdom</option>
                          <option value="European Union">European Union</option>
                          <option value="United States">United States</option>
                          <option value="Global / International">Global / International</option>
                        </select>
                      </div>

                      <div className="space-y-2">
                        <label className="block text-xs font-semibold text-slate-200">
                          Regulatory Framework / Scope (Optional)
                        </label>
                        <input
                          type="text"
                          value={newProjectDomain}
                          onChange={(e) => setNewProjectDomain(e.target.value)}
                          placeholder="e.g. FCA SYSC 6.3, UK MLR 2017"
                          className="w-full px-4 py-3 text-sm rounded-xl border border-slate-800 bg-[#121214] text-slate-100 placeholder-slate-500 focus:outline-none focus:border-[#96562c] transition-all"
                        />
                      </div>
                    </div>

                    {/* Row 3: Description */}
                    <div className="space-y-2">
                      <label className="block text-xs font-semibold text-slate-200">
                        Description <span className="text-amber-400">*</span>
                      </label>
                      <textarea
                        rows={4}
                        required
                        value={newProjectDescription}
                        onChange={(e) => setNewProjectDescription(e.target.value)}
                        placeholder="Briefly describe the project objective"
                        className="w-full px-4 py-3 text-sm rounded-xl border border-slate-800 bg-[#121214] text-slate-100 placeholder-slate-500 focus:outline-none focus:border-[#96562c] focus:ring-2 focus:ring-[#96562c]/20 transition-all leading-relaxed"
                      />
                    </div>

                    {/* Actions */}
                    <div className="flex items-center justify-between pt-4 border-t border-slate-800/80">
                      <button
                        type="button"
                        onClick={() => setActiveTab('Dashboard')}
                        className="px-5 py-2.5 rounded-xl border border-slate-800 hover:border-slate-700 bg-slate-900/60 text-slate-400 hover:text-slate-200 font-medium text-xs sm:text-sm cursor-pointer transition-colors"
                      >
                        Cancel
                      </button>

                      <div className="flex items-center gap-3">
                        <button
                          type="button"
                          onClick={handleStep1Next}
                          className="px-6 py-2.5 rounded-xl bg-[#e6a13d] hover:bg-[#d8932f] text-slate-950 font-bold text-xs sm:text-sm shadow-md flex items-center gap-2 cursor-pointer transition-colors"
                        >
                          <span>Next: Select Advisor</span>
                          <ArrowRight className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  </form>
                </div>
              )}

              {/* STEP 2: SELECT COMPLIANCE ADVISOR (DEF-33) */}
              {createProjectStep === 2 && (
                <div className="rounded-2xl border border-slate-800/90 bg-[#161619] p-6 sm:p-8 space-y-6 text-left shadow-xl animate-fadeIn">
                  <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
                    <div>
                      <h2 className="text-lg sm:text-xl font-bold text-slate-100">
                        Select Compliance Advisor
                      </h2>
                      <p className="text-xs text-slate-400 mt-1">
                        Choose an eligible expert to advise on regulatory requirements for <strong>{newProjectName || 'your project'}</strong> ({newProjectJurisdiction || 'Jurisdiction not set'}), or skip to assign later.
                      </p>
                    </div>
                    <div className="flex items-center gap-3">
                      <label className="inline-flex items-center gap-2 text-xs text-slate-300 cursor-pointer select-none bg-[#121214] border border-slate-800 px-3 py-1.5 rounded-lg">
                        <input
                          type="checkbox"
                          checked={strictJurisdictionFilter}
                          onChange={(e) => setStrictJurisdictionFilter(e.target.checked)}
                          className="w-3.5 h-3.5 accent-amber-500 cursor-pointer"
                        />
                        <span>Strict jurisdiction match</span>
                      </label>
                      {selectedAdvisorForProject && (
                        <span className="px-2.5 py-1 rounded bg-amber-500/10 border border-amber-500/30 text-amber-400 text-xs font-semibold">
                          1 Selected
                        </span>
                      )}
                    </div>
                  </div>

                  {(() => {
                    const checkJurMatch = (adv) => {
                      if (typeof adv.matches_project_jurisdiction === 'boolean') {
                        return adv.matches_project_jurisdiction;
                      }
                      const projJur = (newProjectJurisdiction || '').toLowerCase();
                      const advJur = (adv.jurisdiction || '').toLowerCase();
                      if (!projJur || !advJur || advJur.includes('cross') || advJur.includes('general') || advJur.includes('global')) {
                        return true;
                      }
                      const projIsEU = projJur.includes('eu') || projJur.includes('european');
                      const projIsUK = projJur.includes('uk') || projJur.includes('united kingdom') || projJur.includes('fca');
                      const advIsEU = advJur.includes('eu') || advJur.includes('european') || advJur.includes('eba');
                      const advIsUK = advJur.includes('uk') || advJur.includes('united kingdom') || advJur.includes('fca') || advJur.includes('pra');
                      if (projIsEU && advIsEU) return true;
                      if (projIsUK && advIsUK) return true;
                      return advJur.includes(projJur) || projJur.includes(advJur);
                    };

                    const displayedAdvisors = strictJurisdictionFilter
                      ? eligibleAdvisors.filter((adv) => checkJurMatch(adv))
                      : eligibleAdvisors;

                    if (isLoadingEligibleAdvisors) {
                      return (
                        <div className="py-12 text-center text-slate-400 text-sm">
                          <RefreshCw className="w-6 h-6 animate-spin mx-auto mb-2 text-amber-400" />
                          Loading eligible advisors...
                        </div>
                      );
                    }
                    if (displayedAdvisors.length === 0) {
                      return (
                        <div className="p-6 rounded-xl border border-slate-800 bg-[#121214] text-center text-slate-400 text-sm space-y-2">
                          <p className="font-medium text-slate-300">No eligible advisors match this jurisdiction filter.</p>
                          <p className="text-xs text-slate-500">Uncheck strict jurisdiction matching or proceed to create your project and invite advisors later.</p>
                        </div>
                      );
                    }
                    return (
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        {displayedAdvisors.map((adv) => {
                          const advId = adv.id || adv.advisor_id || adv.user_id;
                          const isSelected = selectedAdvisorForProject && (
                            selectedAdvisorForProject.id === advId ||
                            selectedAdvisorForProject.advisor_id === advId ||
                            selectedAdvisorForProject.user_id === advId
                          );
                          const advName = adv.full_name || adv.name || adv.advisor_name || 'Compliance Specialist';
                          const advRole = adv.specialization || adv.role || 'Regulatory Advisor';
                          const advJurisdiction = adv.jurisdiction || 'Cross-Jurisdictional / General';
                          const matchesJur = checkJurMatch(adv);
                          const advEmail = adv.email || adv.contact_email || '';

                          return (
                            <div
                              key={advId}
                              onClick={() => {
                                if (isSelected) {
                                  setSelectedAdvisorForProject(null);
                                } else {
                                  setSelectedAdvisorForProject(adv);
                                }
                              }}
                              className={`p-4 rounded-xl border transition-all cursor-pointer text-left space-y-2 ${
                                isSelected
                                  ? 'bg-amber-500/10 border-amber-500 ring-2 ring-amber-500/30'
                                  : 'bg-[#121214] border-slate-800 hover:border-slate-700'
                              }`}
                            >
                              <div className="flex items-center justify-between">
                                <div className="flex items-center gap-3">
                                  <div className="w-8 h-8 rounded-lg bg-[#96562c] text-white font-bold text-xs flex items-center justify-center">
                                    {advName.split(' ').map((n) => n[0]).join('').slice(0, 2).toUpperCase()}
                                  </div>
                                  <div>
                                    <h4 className="text-sm font-bold text-slate-100">{advName}</h4>
                                    <span className="text-[11px] text-amber-400 font-medium">{advRole}</span>
                                  </div>
                                </div>
                                <input
                                  type="radio"
                                  name="selectedAdvisor"
                                  checked={!!isSelected}
                                  onChange={() => {}}
                                  className="w-4 h-4 text-amber-500 accent-amber-500 cursor-pointer"
                                />
                              </div>
                              <div className="text-xs text-slate-400 space-y-1 pt-1 border-t border-slate-800/60">
                                <div className="flex items-center justify-between gap-2 flex-wrap">
                                  <span>
                                    Jurisdiction: <span className="text-slate-300 font-medium">{advJurisdiction}</span>
                                  </span>
                                  {matchesJur ? (
                                    <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-950/60 text-emerald-300 border border-emerald-800/60">
                                      Jurisdiction Match
                                    </span>
                                  ) : (
                                    <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-amber-950/60 text-amber-300 border border-amber-800/60">
                                      Cross-Jurisdiction
                                    </span>
                                  )}
                                </div>
                                {adv.eligibility_note && (
                                  <div className="text-[11px] text-slate-400">{adv.eligibility_note}</div>
                                )}
                                {advEmail && <div className="text-slate-500 font-mono text-[11px]">{advEmail}</div>}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    );
                  })()}

                  {/* Skip Option */}
                  <div
                    onClick={() => setSelectedAdvisorForProject(null)}
                    className={`p-3.5 rounded-xl border transition-colors cursor-pointer flex items-center justify-between ${
                      !selectedAdvisorForProject
                        ? 'bg-slate-800/40 border-slate-600'
                        : 'bg-[#121214] border-slate-800 hover:border-slate-700'
                    }`}
                  >
                    <div className="flex items-center gap-3">
                      <div className="w-4 h-4 rounded-full border border-slate-600 flex items-center justify-center">
                        {!selectedAdvisorForProject && <div className="w-2 h-2 rounded-full bg-amber-400" />}
                      </div>
                      <div>
                        <span className="text-xs sm:text-sm font-semibold text-slate-200">
                          Skip advisor selection for now
                        </span>
                        <p className="text-[11px] text-slate-400">
                          Create the project immediately and invite compliance advisors later.
                        </p>
                      </div>
                    </div>
                    <span className="text-[11px] text-slate-500 font-mono">Optional</span>
                  </div>

                  {/* Actions */}
                  <div className="flex items-center justify-between pt-4 border-t border-slate-800/80">
                    <button
                      type="button"
                      onClick={() => setCreateProjectStep(1)}
                      className="px-5 py-2.5 rounded-xl border border-slate-800 hover:border-slate-700 bg-slate-900/60 text-slate-400 hover:text-slate-200 font-medium text-xs sm:text-sm cursor-pointer transition-colors"
                    >
                      ← Back to Details
                    </button>

                    <button
                      type="button"
                      disabled={isSubmittingCreateProject}
                      onClick={handleCreateProjectSubmit}
                      className="px-7 py-3 rounded-xl bg-[#e6a13d] hover:bg-[#d8932f] disabled:opacity-50 text-slate-950 font-bold text-xs sm:text-sm shadow-md flex items-center gap-2 cursor-pointer transition-colors"
                    >
                      <Plus className="w-4 h-4 stroke-[3]" />
                      <span>
                        {isSubmittingCreateProject
                          ? 'Creating Project...'
                          : selectedAdvisorForProject
                          ? 'Create & Assign Advisor'
                          : 'Create Project'}
                      </span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* TAB 4: PROJECT DETAILS / OVERVIEW VIEW (Exact match with uploaded screenshot in Grey & Brown Theme!) */}
          {activeTab === 'Project Details' && !currentProject && (
            <div className="rounded-2xl border border-slate-800 bg-[#161619] p-8 text-center text-slate-400">
              <p className="font-semibold text-slate-200">No project selected.</p>
              <button
                type="button"
                onClick={() => setActiveTab('My Projects')}
                className="mt-3 px-4 py-2 rounded-xl bg-amber-500 text-slate-950 font-bold text-xs cursor-pointer"
              >
                Back to My Projects
              </button>
            </div>
          )}
          {activeTab === 'Project Details' && currentProject && (
            <div className="space-y-6 animate-fadeIn text-left">
              {/* Breadcrumb Navigation */}
              <div className="flex items-center gap-2 text-xs font-semibold text-slate-500 dark:text-slate-400">
                <button
                  type="button"
                  onClick={() => setActiveTab('My Projects')}
                  className="hover:text-[#7c4a27] dark:hover:text-amber-400 cursor-pointer transition-colors"
                >
                  My Projects
                </button>
                <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
                <span className="text-slate-800 dark:text-slate-200 font-bold">{currentProject.name}</span>
              </div>

              {projectDetailsError && (
                <div className="p-4 rounded-xl border border-rose-500/40 bg-rose-950/30 text-rose-200 text-xs sm:text-sm flex items-center justify-between gap-3">
                  <div className="flex items-start gap-2.5">
                    <AlertTriangle className="w-5 h-5 text-rose-400 shrink-0 mt-0.5" />
                    <div>
                      <p className="font-bold text-rose-300">Project Telemetry Unavailable</p>
                      <p className="text-slate-300 text-xs mt-0.5">{projectDetailsError}</p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => loadProjectDetailsTelemetry(currentProject?.project_id || currentProject?.id)}
                    className="px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer shrink-0 transition-colors"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    Retry
                  </button>
                </div>
              )}

              {/* Project Header Overview Card */}
              <div
                onClick={() => setIsProjectDetailsCardActive(!isProjectDetailsCardActive)}
                title="Click box to toggle brown border, cream edge lighting glow & zoom-in"
                className={`rounded-2xl border p-6 sm:p-8 transition-all duration-300 cursor-pointer ${
                  isProjectDetailsCardActive
                    ? isDarkMode
                      ? 'bg-[#1e1e24] border-[#96562c] scale-[1.01] shadow-[0_0_35px_rgba(251,191,36,0.25),0_12px_36px_rgba(150,86,44,0.35)] ring-2 ring-[#96562c]/40'
                      : 'bg-[#fdfdf9] border-[#7c4a27] scale-[1.01] shadow-[0_0_40px_rgba(254,243,199,0.95),0_14px_40px_rgba(124,74,39,0.22)] ring-4 ring-amber-100/90'
                    : isDarkMode
                    ? 'bg-[#1a1a1e] border-slate-800 shadow-sm hover:border-[#96562c] hover:scale-[1.005]'
                    : 'bg-white border-stone-200/90 shadow-xs hover:border-[#7c4a27] hover:scale-[1.005] hover:bg-[#fdfdfc]'
                }`}
              >
                <div className="flex flex-col md:flex-row md:items-start justify-between gap-4">
                  <div>
                    {/* DEF-38: Disabled Project Banner */}
                    {(currentProject?.status || '').toUpperCase() === 'DISABLED' && (
                      <div className="mb-4 p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/30 flex items-center gap-3 text-amber-300 text-xs sm:text-sm font-medium">
                        <AlertTriangle className="w-5 h-5 text-amber-400 shrink-0" />
                        <span>This project has been disabled by an administrator. Editing and uploads are restricted.</span>
                      </div>
                    )}

                    {/* ID & Status Badges */}
                    <div className="flex items-center gap-2.5 mb-2.5">
                      <span className="font-mono text-xs font-bold text-slate-400 bg-stone-100 dark:bg-slate-800 px-2.5 py-1 rounded">
                        {currentProject.id}
                      </span>
                      <span className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-md text-xs font-bold border ${currentProject.statusColor}`}>
                        <span className={`w-1.5 h-1.5 rounded-full ${currentProject.dotColor}`} />
                        {currentProject.status}
                      </span>
                    </div>

                    {/* Title & Description */}
                    <h1 className={`text-2xl sm:text-3xl font-bold tracking-tight ${
                      isDarkMode ? 'text-slate-100' : 'text-slate-900'
                    }`}>
                      {currentProject.name}
                    </h1>
                    <p className={`text-xs sm:text-sm mt-1.5 font-normal max-w-2xl ${
                      isDarkMode ? 'text-slate-400' : 'text-slate-600'
                    }`}>
                      {currentProject.description || 'End-to-end compliance workflow for retail operations.'}
                    </p>

                    {/* Metadata line */}
                    <p className="text-xs text-slate-400 mt-3 font-medium">
                      Type: <span className="font-bold text-slate-700 dark:text-slate-300">{currentProject.type}</span> · Owner: <span className="font-bold text-slate-700 dark:text-slate-300">{currentProject.owner}</span> · Updated: <span className="font-bold text-slate-700 dark:text-slate-300">{formatProjectDate(currentProject.lastUpdated || currentProject.updated_at, 'Recently')}</span>
                    </p>
                  </div>

                  {/* Top Right Action Buttons: Edit, Delete & Open Workflow */}
                  <div className="flex items-center gap-2.5 shrink-0 pt-2 md:pt-0">
                    <button
                      type="button"
                      disabled={(currentProject?.status || '').toUpperCase() === 'DISABLED'}
                      onClick={(e) => {
                        e.stopPropagation();
                        handleOpenEditProjectModal(currentProject);
                      }}
                      className={`px-4 py-2.5 rounded-xl font-bold text-xs sm:text-sm border transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                        isDarkMode
                          ? 'bg-slate-800 border-slate-700 hover:border-slate-500 text-slate-200'
                          : 'bg-stone-50 border-stone-200 hover:border-stone-400 text-slate-700'
                      }`}
                    >
                      Edit
                    </button>

                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleDeleteProject(currentProject);
                      }}
                      title="Remove this project"
                      className={`px-3.5 py-2.5 rounded-xl font-bold text-xs sm:text-sm border transition-all cursor-pointer flex items-center gap-1.5 ${
                        isDarkMode
                          ? 'bg-rose-950/20 border-rose-900/40 text-rose-400 hover:bg-rose-950/40 hover:border-rose-700'
                          : 'bg-rose-50 border-rose-200 text-rose-600 hover:bg-rose-100 hover:border-rose-300'
                      }`}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Remove</span>
                    </button>

                    <button
                      type="button"
                      disabled={(currentProject?.status || '').toUpperCase() === 'DISABLED'}
                      onClick={(e) => {
                        e.stopPropagation();
                        setProjectSubTab('Workflow');
                      }}
                      className="px-5 py-2.5 rounded-xl bg-[#7c4a27] hover:bg-[#633a1e] dark:bg-[#96562c] dark:hover:bg-[#7c4a27] text-white font-bold text-xs sm:text-sm shadow-md shadow-amber-950/20 flex items-center justify-center gap-2 transition-all cursor-pointer border-2 border-stone-300 hover:border-slate-500 hover:scale-[1.03] disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:scale-100"
                    >
                      <span>Open Workflow</span>
                      <ArrowRight className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              </div>

              {/* Sub-Navigation Tabs Bar */}
              <div className={`flex items-center gap-6 border-b text-xs sm:text-sm font-bold ${
                isDarkMode ? 'border-slate-800' : 'border-slate-200'
              }`}>
                {['Overview', 'Workflow', 'Documents', 'Audit Trail'].map((tab) => (
                  <button
                    key={tab}
                    type="button"
                    onClick={() => setProjectSubTab(tab)}
                    className={`py-3 transition-colors cursor-pointer border-b-2 -mb-px ${
                      projectSubTab === tab
                        ? 'border-[#7c4a27] text-[#7c4a27] dark:border-amber-400 dark:text-amber-400'
                        : 'border-transparent text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'
                    }`}
                  >
                    {tab}
                  </button>
                ))}
              </div>

              {/* Sub-Tab 1: OVERVIEW TAB CONTENT */}
              {projectSubTab === 'Overview' && (
                <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 pt-2">
                  {/* LEFT COLUMN: PROJECT DETAILS CARD (2 cols) */}
                  <div
                    onClick={() => setIsProjectDetailsCardActive(!isProjectDetailsCardActive)}
                    title="Click box to toggle brown border, cream edge lighting glow & zoom-in"
                    className={`lg:col-span-2 rounded-2xl border p-6 transition-all duration-300 cursor-pointer ${
                      isProjectDetailsCardActive
                        ? isDarkMode
                          ? 'bg-[#1e1e24] border-[#96562c] scale-[1.01] shadow-[0_0_35px_rgba(251,191,36,0.25),0_12px_36px_rgba(150,86,44,0.35)] ring-2 ring-[#96562c]/40'
                          : 'bg-[#fdfdf9] border-[#7c4a27] scale-[1.01] shadow-[0_0_40px_rgba(254,243,199,0.95),0_14px_40px_rgba(124,74,39,0.22)] ring-4 ring-amber-100/90'
                        : isDarkMode
                        ? 'bg-[#1a1a1e] border-slate-800 shadow-sm hover:border-[#96562c] hover:scale-[1.005]'
                        : 'bg-white border-stone-200/90 shadow-xs hover:border-[#7c4a27] hover:scale-[1.005] hover:bg-[#fdfdfc]'
                    }`}
                  >
                    <h2 className={`text-xs font-bold tracking-wider uppercase border-b border-slate-100 dark:border-slate-800 pb-3 mb-4 ${
                      isDarkMode ? 'text-amber-300/90' : 'text-slate-500'
                    }`}>
                      PROJECT DETAILS
                    </h2>

                    <div className="divide-y divide-slate-100 dark:divide-slate-800/60 text-xs sm:text-sm">
                      <div className="py-3 flex items-center justify-between">
                        <span className="text-slate-500 dark:text-slate-300 font-medium">Project ID</span>
                        <span className="font-mono font-bold text-slate-800 dark:text-slate-100">{currentProject.id}</span>
                      </div>
                      <div className="py-3 flex items-center justify-between">
                        <span className="text-slate-500 dark:text-slate-300 font-medium">Project Name</span>
                        <span className="font-bold text-slate-900 dark:text-slate-100">{currentProject.name}</span>
                      </div>
                      <div className="py-3 flex items-center justify-between">
                        <span className="text-slate-500 dark:text-slate-300 font-medium">Type</span>
                        <span className="font-semibold text-slate-700 dark:text-slate-200">{currentProject.type}</span>
                      </div>
                      <div className="py-3 flex items-center justify-between">
                        <span className="text-slate-500 dark:text-slate-300 font-medium">Status</span>
                        <span className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded text-xs font-bold border ${currentProject.statusColor}`}>
                          <span className={`w-1.5 h-1.5 rounded-full ${currentProject.dotColor || 'bg-blue-600'}`} />
                          {currentProject.status}
                        </span>
                      </div>
                      <div className="py-3 flex items-center justify-between">
                        <span className="text-slate-500 dark:text-slate-300 font-medium">Owner</span>
                        <span className="font-semibold text-slate-800 dark:text-slate-100">{currentProject.owner}</span>
                      </div>
                      <div className="py-3 flex items-center justify-between">
                        <span className="text-slate-500 dark:text-slate-300 font-medium">Last Updated</span>
                        <span className="font-medium text-slate-700 dark:text-slate-200">
                          {formatProjectDate(currentProject.lastUpdated || currentProject.updated_at, 'Recently')}
                        </span>
                      </div>
                      <div className="py-3 flex items-center justify-between">
                        <span className="text-slate-500 dark:text-slate-300 font-medium">Created</span>
                        <span className="font-medium text-slate-700 dark:text-slate-200">
                          {formatProjectDate(currentProject.created || currentProject.creationDate || currentProject.created_at, '15 Oct 2026')}
                        </span>
                      </div>
                      <div className="py-3 flex items-center justify-between">
                        <span className="text-slate-500 dark:text-slate-300 font-medium">Jurisdiction</span>
                        <span className="font-semibold text-[#7c4a27] dark:text-amber-400">{currentProject.jurisdiction || 'United Kingdom - FCA'}</span>
                      </div>
                    </div>
                  </div>

                  {/* RIGHT COLUMN: STACKED COMPLETION & TEAM CARDS (1 col) */}
                  <div className="space-y-6">
                    {/* COMPLETION CARD */}
                    <div
                      onClick={() => setIsCompletionCardActive(!isCompletionCardActive)}
                      title="Click box to toggle brown border, cream edge lighting glow & zoom-in"
                      className={`rounded-2xl border p-5 transition-all duration-300 cursor-pointer ${
                        isCompletionCardActive
                          ? isDarkMode
                            ? 'bg-[#1e1e24] border-[#96562c] scale-[1.015] shadow-[0_0_35px_rgba(251,191,36,0.25),0_12px_36px_rgba(150,86,44,0.35)] ring-2 ring-[#96562c]/40'
                            : 'bg-[#fdfdf9] border-[#7c4a27] scale-[1.015] shadow-[0_0_40px_rgba(254,243,199,0.95),0_14px_40px_rgba(124,74,39,0.22)] ring-4 ring-amber-100/90'
                          : isDarkMode
                          ? 'bg-[#1a1a1e] border-slate-800 shadow-sm hover:border-[#96562c] hover:scale-[1.01]'
                          : 'bg-white border-stone-200/90 shadow-xs hover:border-[#7c4a27] hover:scale-[1.01] hover:bg-[#fdfdfc]'
                      }`}
                    >
                      <h2 className={`text-xs font-bold tracking-wider uppercase border-b border-slate-100 dark:border-slate-800 pb-3 mb-4 ${
                        isDarkMode ? 'text-amber-300/90' : 'text-slate-500'
                      }`}>
                        COMPLETION
                      </h2>

                      {(() => {
                        // DEF-29: Dynamic progress calculation based on live project workflow steps
                        const wfSteps = Array.isArray(projectWorkflowData?.steps) ? projectWorkflowData.steps : [];
                        const isCompleted = (currentProject?.status || '').toUpperCase() === 'COMPLETED';

                        const reqStep = wfSteps.find((s) => s.step_id === 'step_1' || s.step_number === 1 || s.name?.toLowerCase().includes('scope') || s.name?.toLowerCase().includes('requirement'));
                        const wfStep = wfSteps.find((s) => s.step_id === 'step_2' || s.step_number === 2 || s.name?.toLowerCase().includes('control') || s.name?.toLowerCase().includes('workflow'));
                        const advStep = wfSteps.find((s) => s.step_id === 'step_3' || s.step_number === 3 || s.name?.toLowerCase().includes('advisor'));
                        const signStep = wfSteps.find((s) => s.step_id === 'step_4' || s.step_number === 4 || s.name?.toLowerCase().includes('approval') || s.name?.toLowerCase().includes('sign'));

                        const isStepDone = (step) => isCompleted || step?.status === 'COMPLETED' || step?.completed === true;

                        const checklistItems = [
                          { label: 'Requirements defined', done: isStepDone(reqStep) },
                          { label: 'Workflow configured', done: isStepDone(wfStep) },
                          { label: 'Advisor review', done: isStepDone(advStep) },
                          { label: 'Compliance sign-off', done: isStepDone(signStep) },
                          { label: 'Final submission', done: isCompleted },
                        ];

                        const doneCount = checklistItems.filter((item) => item.done).length;
                        const progressPct = projectWorkflowData?.overall_progress_pct != null
                          ? projectWorkflowData.overall_progress_pct
                          : currentProject?.progress != null
                          ? currentProject.progress
                          : Math.round((doneCount / checklistItems.length) * 100);

                        return (
                          <>
                            {/* Progress bar */}
                            <div className="space-y-2 mb-5">
                              <div className="flex items-center justify-between text-xs font-bold">
                                <span className="text-slate-600 dark:text-slate-300">Overall progress</span>
                                <span className="text-[#7c4a27] dark:text-amber-400 text-sm">{progressPct}%</span>
                              </div>
                              <div className="w-full h-2 bg-stone-100 dark:bg-slate-800 rounded-full overflow-hidden">
                                <div
                                  className="h-full bg-[#7c4a27] dark:bg-amber-500 rounded-full transition-all duration-500"
                                  style={{ width: `${progressPct}%` }}
                                />
                              </div>
                            </div>

                            {/* Checklist */}
                            <div className="space-y-2.5 text-xs sm:text-sm font-medium">
                              {checklistItems.map((item, idx) => (
                                <div
                                  key={idx}
                                  className={`flex items-center gap-2 ${
                                    item.done
                                      ? 'text-emerald-600 dark:text-emerald-400 line-through'
                                      : 'text-slate-500 dark:text-slate-300'
                                  }`}
                                >
                                  {item.done ? (
                                    <CheckSquare className="w-4 h-4 shrink-0 text-emerald-600 stroke-[2.5]" />
                                  ) : (
                                    <Square className="w-4 h-4 shrink-0 stroke-[2]" />
                                  )}
                                  <span>{item.label}</span>
                                </div>
                              ))}
                            </div>
                          </>
                        );
                      })()}
                    </div>

                    {/* TEAM CARD */}
                    <div
                      onClick={() => setIsTeamCardActive(!isTeamCardActive)}
                      title="Click box to toggle brown border, cream edge lighting glow & zoom-in"
                      className={`rounded-2xl border p-5 transition-all duration-300 cursor-pointer ${
                        isTeamCardActive
                          ? isDarkMode
                            ? 'bg-[#1e1e24] border-[#96562c] scale-[1.015] shadow-[0_0_35px_rgba(251,191,36,0.25),0_12px_36px_rgba(150,86,44,0.35)] ring-2 ring-[#96562c]/40'
                            : 'bg-[#fdfdf9] border-[#7c4a27] scale-[1.015] shadow-[0_0_40px_rgba(254,243,199,0.95),0_14px_40px_rgba(124,74,39,0.22)] ring-4 ring-amber-100/90'
                          : isDarkMode
                          ? 'bg-[#1a1a1e] border-slate-800 shadow-sm hover:border-[#96562c] hover:scale-[1.01]'
                          : 'bg-white border-stone-200/90 shadow-xs hover:border-[#7c4a27] hover:scale-[1.01] hover:bg-[#fdfdfc]'
                      }`}
                    >
                      <h2 className={`text-xs font-bold tracking-wider uppercase border-b border-slate-100 dark:border-slate-800 pb-3 mb-4 ${
                        isDarkMode ? 'text-amber-300/90' : 'text-slate-500'
                      }`}>
                        TEAM
                      </h2>

                      <div className="space-y-3 divide-y divide-slate-100 dark:divide-slate-800/60">
                        {/* Dynamic Project Owner */}
                        <div className="pt-2 flex items-center justify-between">
                          <div className="flex items-center gap-2.5">
                            <div className="w-7 h-7 rounded-lg bg-[#7c4a27] text-white font-bold text-xs flex items-center justify-center">
                              {(selectedProject?.owner || currentUser?.name || 'Owner')
                                .split(' ')
                                .filter(Boolean)
                                .map((n) => n[0])
                                .join('')
                                .slice(0, 2)
                                .toUpperCase()}
                            </div>
                            <span className="font-bold text-xs sm:text-sm text-slate-900 dark:text-slate-100">
                              {selectedProject?.owner || currentUser?.name || 'Project Owner'}
                            </span>
                          </div>
                          <span className="text-[11px] font-mono font-semibold px-2 py-0.5 rounded bg-amber-50 text-[#7c4a27] border border-amber-200/60 dark:bg-amber-950/40 dark:text-amber-300">
                            Owner
                          </span>
                        </div>

                        {/* Dynamic Assigned Advisors (DEF-32 / DEF-33) */}
                        {projectMembers.length === 0 ? (
                          <div className="pt-3 text-xs text-slate-400 dark:text-slate-400 italic">
                            No advisors assigned yet. Invite advisors from the Advisors &amp; Experts tab.
                          </div>
                        ) : (
                          projectMembers.map((adv, idx) => {
                            const advName = adv.full_name || adv.name || adv.advisor_name || `Advisor ${idx + 1}`;
                            const advInitials = advName
                              .split(' ')
                              .filter(Boolean)
                              .map((n) => n[0])
                              .join('')
                              .slice(0, 2)
                              .toUpperCase();
                            const colorBg = idx % 2 === 0 ? 'bg-[#96562c]' : 'bg-slate-700';
                            const advRole = adv.access_level || adv.role || 'Compliance SME';

                            return (
                              <div key={adv.id || adv.user_id || idx} className="pt-3 flex items-center justify-between">
                                <div className="flex items-center gap-2.5">
                                  <div className={`w-7 h-7 rounded-lg ${colorBg} text-white font-bold text-xs flex items-center justify-center`}>
                                    {advInitials}
                                  </div>
                                  <span className="font-bold text-xs sm:text-sm text-slate-900 dark:text-slate-100">
                                    {advName}
                                  </span>
                                </div>
                                <span className="text-[11px] font-mono text-slate-500 dark:text-slate-300 font-medium">
                                  {advRole}
                                </span>
                              </div>
                            );
                          })
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Mapped Project Regulatory Requirements */}
                  <div className={`mt-6 rounded-2xl border p-5 sm:p-6 ${
                    isDarkMode
                      ? 'bg-[#1a1a1e] border-slate-800 shadow-sm'
                      : 'bg-white border-stone-200/90 shadow-xs'
                  }`}>
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-100 dark:border-slate-800 pb-3 mb-4">
                      <div>
                        <h2 className={`text-xs font-bold tracking-wider uppercase ${
                          isDarkMode ? 'text-amber-300/90' : 'text-slate-500'
                        }`}>
                          MAPPED REGULATORY REQUIREMENTS ({projectRequirementsList.length})
                        </h2>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                          Project-scoped regulatory obligations derived from project jurisdiction, sector, and scope.
                        </p>
                      </div>
                    </div>

                    {projectRequirementsList.length === 0 ? (
                      <div className="py-4 text-xs text-slate-500 dark:text-slate-400 italic">
                        No project-mapped requirements returned yet for this project.
                      </div>
                    ) : (
                      <div className="space-y-3">
                        {projectRequirementsList.map((req, idx) => {
                          const {
                            key: reqKey,
                            reqCode,
                            reqTitle,
                            reqSource,
                            reqJurisdiction,
                            reqAppStatus,
                            reqStatus,
                            reqNotes,
                          } = normalizeMappedRequirement(req, idx, selectedProject?.jurisdiction);
                          return (
                            <div
                              key={reqKey}
                              className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#141418] space-y-2"
                            >
                              <div className="flex flex-wrap items-start justify-between gap-2">
                                <div className="space-y-0.5">
                                  <div className="flex flex-wrap items-center gap-2">
                                    <span className="text-[11px] font-mono font-bold text-[#96562c] dark:text-amber-400">
                                      {reqCode}
                                    </span>
                                    <span className="text-xs sm:text-sm font-bold text-slate-900 dark:text-slate-100">
                                      {reqTitle}
                                    </span>
                                  </div>
                                  <div className="text-[11px] text-slate-500 dark:text-slate-400">
                                    Source: <span className="font-medium text-slate-700 dark:text-slate-300">{reqSource}</span>
                                    {' · '}
                                    Jurisdiction: <span className="font-medium text-slate-700 dark:text-slate-300">{reqJurisdiction}</span>
                                  </div>
                                </div>
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase border ${
                                    reqAppStatus === 'APPLICABLE'
                                      ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/30'
                                      : reqAppStatus === 'NOT_APPLICABLE'
                                      ? 'bg-slate-500/10 text-slate-500 dark:text-slate-400 border-slate-500/30'
                                      : 'bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/30'
                                  }`}>
                                    {reqAppStatus}
                                  </span>
                                  <span className="px-2 py-0.5 rounded text-[10px] font-semibold uppercase border border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300">
                                    {reqStatus}
                                  </span>
                                </div>
                              </div>
                              {reqNotes && (
                                <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                                  {reqNotes}
                                </p>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* Sub-Tab 2: WORKFLOW TAB CONTENT (Matching media_1791212953490.png) */}
              {projectSubTab === 'Workflow' && (
                <div className="rounded-2xl border border-slate-800 bg-[#161619] p-6 sm:p-8 space-y-6 shadow-lg animate-fadeIn text-left pt-4">
                  <div className="flex items-center justify-between mb-4">
                    <div>
                      <h2 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-100">
                        Workflow Steps
                      </h2>
                      <p className="text-xs text-slate-400 mt-1">
                        4-step lifecycle tracking governance, advisory validation, and sign-offs.
                      </p>
                    </div>
                    {projectWorkflowData?.overall_progress_pct != null && (
                      <span className="px-3 py-1 rounded-lg bg-amber-500/10 border border-amber-500/30 text-amber-400 text-xs font-bold">
                        {projectWorkflowData.overall_progress_pct}% Completed
                      </span>
                    )}
                  </div>

                  <div className="divide-y divide-slate-800/80">
                    {(Array.isArray(projectWorkflowData?.steps) && projectWorkflowData.steps.length > 0
                      ? projectWorkflowData.steps
                      : [
                          { step_id: 'step_1', step_number: 1, name: 'Scope & risk assessment', status: 'NOT_STARTED' },
                          { step_id: 'step_2', step_number: 2, name: 'Control design', status: 'NOT_STARTED' },
                          { step_id: 'step_3', step_number: 3, name: 'Advisor validation', status: 'NOT_STARTED' },
                          { step_id: 'step_4', step_number: 4, name: 'Approval & implementation', status: 'NOT_STARTED' },
                        ]
                    ).map((step, idx) => {
                      const stepNum = String(step.step_number || idx + 1).padStart(2, '0');
                      const stepStatus = (step.status || (step.completed ? 'COMPLETED' : 'NOT_STARTED')).toUpperCase();
                      const statusColor =
                        stepStatus === 'COMPLETED'
                          ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/30'
                          : stepStatus === 'IN_PROGRESS'
                          ? 'bg-amber-500/10 text-amber-400 border-amber-500/30'
                          : 'bg-slate-800/60 text-slate-400 border-slate-700/60';

                      return (
                        <div key={step.step_id || idx} className="py-4 sm:py-5 flex items-center justify-between gap-4">
                          <div className="flex items-center gap-4 sm:gap-6">
                            <span className="text-amber-400 font-mono font-bold text-sm sm:text-base w-8 shrink-0">
                              {stepNum}
                            </span>
                            <div>
                              <span className="font-bold text-slate-100 text-sm sm:text-base block">
                                {step.name}
                              </span>
                              {step.description && (
                                <span className="text-xs text-slate-400 block mt-0.5 line-clamp-1">
                                  {step.description}
                                </span>
                              )}
                            </div>
                          </div>

                          <div className="flex items-center gap-3 shrink-0">
                            <span className={`px-2.5 py-0.5 rounded text-[11px] font-semibold border ${statusColor}`}>
                              {stepStatus.replace('_', ' ')}
                            </span>
                            <button
                              type="button"
                              onClick={() => handleOpenWorkflowStep(step.step_id || `step_${idx + 1}`)}
                              className="text-slate-400 hover:text-amber-300 text-xs sm:text-sm font-semibold flex items-center gap-1.5 cursor-pointer transition-colors"
                            >
                              <span>View</span>
                              <ArrowRight className="w-4 h-4" />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Sub-Tab 3: DOCUMENTS TAB CONTENT */}
              {projectSubTab === 'Documents' && (
                <ProjectDocumentsSection
                  uploadDocCategory={uploadDocCategory}
                  onChangeUploadCategory={setUploadDocCategory}
                  isUploadingDoc={isUploadingDoc}
                  fileInputRef={fileInputRef}
                  onUploadFile={handleDocUpload}
                  attachmentLoadError={attachmentLoadError}
                  projectAttachments={projectAttachments}
                  downloadingDocId={downloadingDocId}
                  deletingDocId={deletingDocId}
                  onOpenAttachment={handleOpenAttachment}
                  onDownloadAttachment={handleDownloadAttachment}
                  onRemoveAttachment={handleRemoveAttachment}
                />
              )}

              {/* Sub-Tab 4: AUDIT TRAIL TAB CONTENT (DEF-31) */}
              {projectSubTab === 'Audit Trail' && (
                <div className="rounded-2xl border border-slate-800 bg-[#161619] p-6 sm:p-8 space-y-6 shadow-lg animate-fadeIn text-left pt-4">
                  <div className="flex items-center justify-between mb-2">
                    <div>
                      <h2 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-100">
                        Audit Trail
                      </h2>
                      <p className="text-xs text-slate-400 mt-1">
                        Cryptographic ledger of project actions, advisor interactions, and status transitions.
                      </p>
                    </div>
                  </div>

                  <div className="divide-y divide-slate-800/80">
                    {projectAuditEventsList.length > 0 ? (
                      projectAuditEventsList.map((evt, idx) => (
                        <div key={evt.id || idx} className="py-4 sm:py-5 flex items-center justify-between gap-4">
                          <div className="flex items-center gap-4 sm:gap-6">
                            <span className="text-amber-400 font-mono font-extrabold text-[11px] sm:text-xs uppercase tracking-wider w-24 sm:w-28 shrink-0">
                              {evt.created_at ? new Date(evt.created_at).toLocaleDateString('en-GB') : (evt.date || 'EVENT')}
                            </span>
                            <div>
                              <span className="font-bold text-slate-100 text-sm sm:text-base block">
                                {evt.action || evt.event_type || evt.text || 'Audit Record'}
                              </span>
                              <span className="text-xs text-slate-400 block mt-0.5">
                                {evt.event_description ||
                                  evt.relevantDetails ||
                                  evt.description ||
                                  evt.details ||
                                  `Logged by ${evt.actor_email || evt.actor || 'System'}`}
                              </span>
                            </div>
                          </div>
                          <span className="text-xs font-mono text-slate-500 shrink-0">
                            {evt.actor_name || evt.actor_email || evt.user || evt.actor || 'System'}
                          </span>
                        </div>
                      ))
                    ) : (
                      <div className="py-12 text-center text-slate-500 text-sm">
                        No audit trail events recorded for this project yet. Actions and validations will be recorded here automatically.
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* TAB: ADVISORS / EXPERTS VIEW (DEF-32) */}
          {activeTab === 'Advisors / Experts' && (
            <AdvisorsExpertsView
              isDarkMode={isDarkMode}
              availableProjects={allProjects}
              activeProject={currentProject}
              currentUser={userProfile || currentUser}
            />
          )}

          {/* TAB: ADVISOR ADVICE VIEW (Matching uploaded image media_1791737929366_a3b12230.png) */}
          {activeTab === 'Advisor Advice' && (
            <AdvisorAdviceView
              isDarkMode={isDarkMode}
              activeProject={currentProject}
              onNavigateToDecisions={() => setActiveTab('Advice & Decisions')}
              onAdviceAction={fetchUserNotifications}
            />
          )}

          {/* TAB: REGULATORY REQUIREMENTS / REGULATORY SUPPORT VIEW */}
          {(activeTab === 'Regulatory Requirements' || activeTab === 'Regulatory Support') && (
            <RegulatorySupportView
              isDarkMode={isDarkMode}
              initialRequirementId={targetRequirementId}
              onNavigateTab={(tab) => setActiveTab(tab)}
            />
          )}

          {/* TAB: ADVICE & DECISIONS VIEW (Matching media_1791738876275_cf9f871c.png) */}
          {activeTab === 'Advice & Decisions' && (
            <AdviceDecisionsView isDarkMode={isDarkMode} activeProject={currentProject} />
          )}

          {/* TAB: AI / RAG FINDINGS VIEW (Matching Padma AI/RAG handover spec) */}
          {activeTab === 'AI / RAG Findings' && (
            <AiRagFindingsView
              isDarkMode={isDarkMode}
              activeProject={currentProject}
              onNavigateTab={(tab) => setActiveTab(tab)}
            />
          )}

          {/* TAB: READINESS VIEW (Matching uploaded images media_1791739750674_a1d6ca4d.png and media_1791739798112_b0256e69.png) */}
          {activeTab === 'Readiness' && (
            <ReadinessView
              isDarkMode={isDarkMode}
              activeProject={selectedProject || (allProjects && allProjects[0]) || null}
              onOpenRelatedItem={(item) => {
                const reqId = (item && item.reqId) || (item && item.code && item.code.startsWith('REQ-') ? item.code : 'REQ-142');
                setTargetRequirementId(reqId);
                setActiveTab('Regulatory Requirements');
              }}
            />
          )}

          {/* TAB: AUDIT TRAIL VIEW (DEF-31) */}
          {activeTab === 'Audit Trail' && (
            <AuditTrailView isDarkMode={isDarkMode} activeProject={currentProject} />
          )}

          {/* TAB: TOOLS VIEW */}
          {activeTab === 'Tools' && (
            <ToolsView 
              isDarkMode={isDarkMode} 
              activeProject={currentProject} 
              projects={allProjects} 
              currentUser={userProfile} 
              onSelectProject={(proj) => setSelectedProject(proj)} 
            />
          )}

          {/* TAB: SETTINGS VIEW */}
          {activeTab === 'Settings' && (
            <SettingsView isDarkMode={isDarkMode} onSignOut={onSignOut} currentUser={userProfile} />
          )}

          {/* OTHER TABS PLACEHOLDER */}
          {activeTab !== 'Dashboard' && activeTab !== 'My Projects' && activeTab !== 'Create Project' && activeTab !== 'Project Details' && activeTab !== 'Advisors / Experts' && activeTab !== 'Advisor Advice' && activeTab !== 'Advice & Decisions' && activeTab !== 'AI / RAG Findings' && activeTab !== 'Readiness' && activeTab !== 'Audit Trail' && activeTab !== 'Regulatory Requirements' && activeTab !== 'Regulatory Support' && activeTab !== 'Tools' && activeTab !== 'Settings' && (
            <div className={`p-8 rounded-2xl border text-center animate-fadeIn ${
              isDarkMode ? 'bg-[#1a1a1e] border-slate-800' : 'bg-white border-stone-200'
            }`}>
              <h2 className="text-xl font-bold mb-2">{activeTab} Workspace</h2>
              <p className="text-slate-400 text-sm mb-6">This module is part of the FinRegTech Shipyard build.</p>
              <button
                type="button"
                onClick={() => setActiveTab('Dashboard')}
                className="px-4 py-2 bg-[#7c4a27] text-white font-semibold rounded-xl text-xs cursor-pointer"
              >
                ← Return to Dashboard
              </button>
            </div>
          )}

          {/* WORKFLOW STEP DETAILS MODAL (DEF-30) */}
          {isWorkflowStepModalOpen && (
            <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-fadeIn text-left">
              <div className="bg-[#16181d] border border-slate-700/80 rounded-2xl w-full max-w-lg shadow-2xl p-6 relative space-y-4">
                <button
                  type="button"
                  onClick={() => setIsWorkflowStepModalOpen(false)}
                  className="absolute top-4 right-4 text-slate-400 hover:text-white p-1 rounded-lg hover:bg-slate-800 transition-colors"
                >
                  <X className="w-5 h-5" />
                </button>

                {isLoadingWorkflowStep ? (
                  <div className="py-12 text-center text-slate-400 text-sm">
                    <RefreshCw className="w-6 h-6 animate-spin mx-auto mb-2 text-amber-400" />
                    Loading step details...
                  </div>
                ) : projectWorkflowStepDetails ? (
                  <>
                    <div className="flex items-center gap-3 pb-3 border-b border-slate-800">
                      <span className="font-mono text-xs px-2.5 py-1 rounded bg-amber-500/10 text-amber-400 border border-amber-500/20 font-bold">
                        STEP {String(projectWorkflowStepDetails.step_number || projectWorkflowStepDetails.step_id || '01').toUpperCase()}
                      </span>
                      <h3 className="text-lg font-bold text-white">
                        {projectWorkflowStepDetails.name || projectWorkflowStepDetails.title || 'Workflow Step'}
                      </h3>
                    </div>

                    <div className="space-y-3 text-xs sm:text-sm">
                      <div>
                        <span className="text-xs text-slate-400 uppercase tracking-wider font-semibold block mb-1">Status</span>
                        <span className="inline-block px-2.5 py-1 rounded text-xs font-bold bg-amber-500/10 text-amber-400 border border-amber-500/30">
                          {projectWorkflowStepDetails.status || 'IN_PROGRESS'}
                        </span>
                      </div>

                      <div>
                        <span className="text-xs text-slate-400 uppercase tracking-wider font-semibold block mb-1">Description</span>
                        <p className="text-slate-200 leading-relaxed bg-[#111216] p-3 rounded-xl border border-slate-800">
                          {projectWorkflowStepDetails.description || 'Step scope, compliance controls, and required artifacts for this regulatory phase.'}
                        </p>
                      </div>

                      {Array.isArray(projectWorkflowStepDetails.checklist) && projectWorkflowStepDetails.checklist.length > 0 && (
                        <div>
                          <span className="text-xs text-slate-400 uppercase tracking-wider font-semibold block mb-1.5">Action Items</span>
                          <div className="space-y-1.5">
                            {projectWorkflowStepDetails.checklist.map((item, cIdx) => (
                              <div key={cIdx} className="flex items-center gap-2 text-slate-300 text-xs">
                                <CheckCircle2 className={`w-3.5 h-3.5 ${item.done ? 'text-emerald-400' : 'text-slate-600'}`} />
                                <span>{item.text || item.label || item}</span>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>

                    <div className="flex items-center justify-end pt-3 border-t border-slate-800">
                      <button
                        type="button"
                        onClick={() => setIsWorkflowStepModalOpen(false)}
                        className="px-5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-bold text-xs sm:text-sm transition-colors cursor-pointer"
                      >
                        Close
                      </button>
                    </div>
                  </>
                ) : (
                  <div className="py-8 text-center text-slate-400 text-sm">
                    No step details found.
                  </div>
                )}
              </div>
            </div>
          )}

          {/* EDIT PROJECT MODAL (Exact match with uploaded screenshot media_1794502872352_c23d1671.png) */}
          {isEditProjectModalOpen && (
            <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-xs animate-fadeIn text-left">
              <div
                className="w-full max-w-lg rounded-2xl border border-[#2c3440] bg-[#1a1f26] p-6 sm:p-7 shadow-2xl relative text-slate-100 animate-scaleUp"
                onClick={(e) => e.stopPropagation()}
              >
                {/* Header: Title & Close Button */}
                <div className="flex items-center justify-between mb-6">
                  <h2 className="text-xl font-bold text-white tracking-tight">
                    Edit Project
                  </h2>
                  <button
                    type="button"
                    onClick={() => setIsEditProjectModalOpen(false)}
                    className="text-xs sm:text-sm font-semibold text-slate-400 hover:text-white transition-colors cursor-pointer"
                  >
                    Close
                  </button>
                </div>

                {/* Form Fields */}
                <form onSubmit={handleSaveProjectEdit} className="space-y-5">
                  {/* Field 1: Project name */}
                  <div>
                    <label className="block text-xs sm:text-sm font-medium text-slate-300 mb-1.5">
                      Project name
                    </label>
                    <input
                      type="text"
                      required
                      value={editProjectName}
                      onChange={(e) => setEditProjectName(e.target.value)}
                      placeholder="Enter project name"
                      className="w-full bg-[#12161c] border border-[#2c3440] rounded-xl px-4 py-3 text-xs sm:text-sm text-slate-100 placeholder-slate-500 focus:outline-none focus:border-amber-500/80 focus:ring-1 focus:ring-amber-500/40 transition-all"
                    />
                  </div>

                  {/* Field 2: Status */}
                  <div>
                    <label className="block text-xs sm:text-sm font-medium text-slate-300 mb-1.5">
                      Status
                    </label>
                    <div className="relative">
                      <select
                        value={editProjectStatus}
                        onChange={(e) => setEditProjectStatus(e.target.value)}
                        className="w-full bg-[#12161c] border border-[#2c3440] rounded-xl px-4 py-3 text-xs sm:text-sm text-slate-100 focus:outline-none focus:border-amber-500/80 focus:ring-1 focus:ring-amber-500/40 cursor-pointer appearance-none transition-all pr-10"
                      >
                        <option value="In Progress">In Progress</option>
                        <option value="Active">Active</option>
                        <option value="Under Review">Under Review</option>
                        <option value="Completed">Completed</option>
                        <option value="Pending Review">Pending Review</option>
                      </select>
                      <div className="absolute inset-y-0 right-0 pr-3.5 flex items-center pointer-events-none text-slate-400">
                        <ChevronDown className="w-4 h-4" />
                      </div>
                    </div>
                  </div>

                  {/* Field 3: Owner (Disabled) */}
                  <div>
                    <label className="block text-xs sm:text-sm font-medium text-slate-300 mb-1.5">
                      Owner
                    </label>
                    <input
                      type="text"
                      disabled
                      readOnly
                      value={editProjectOwner}
                      className="w-full bg-[#12161c]/60 border border-[#2c3440] rounded-xl px-4 py-3 text-xs sm:text-sm text-slate-400 cursor-not-allowed select-none focus:outline-none transition-all"
                    />
                  </div>

                  {/* Footer Buttons: Cancel & Save changes */}
                  <div className="flex items-center justify-end gap-3 pt-4">
                    <button
                      type="button"
                      onClick={() => setIsEditProjectModalOpen(false)}
                      className="px-5 py-2.5 rounded-xl border border-[#2c3440] bg-[#1e232b] hover:bg-[#252b35] text-slate-200 text-xs sm:text-sm font-semibold cursor-pointer transition-colors"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={isSavingProjectEdit}
                      className="px-5 py-2.5 rounded-xl bg-[#e59b3c] hover:bg-[#d68a2b] disabled:opacity-50 text-slate-950 text-xs sm:text-sm font-bold cursor-pointer transition-colors shadow-md"
                    >
                      {isSavingProjectEdit ? 'Saving...' : 'Save changes'}
                    </button>
                  </div>
                </form>
              </div>
            </div>
          )}
        </main>
      </div>
    </div>
  );
}
