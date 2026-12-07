import React, { useState, useEffect, useCallback } from 'react';
import {
  Menu,
  Bell,
  ChevronDown,
  LayoutGrid,
  Users,
  Shield,
  Folder,
  Mail,
  FileText,
  Activity,
  Settings,
  ArrowRight,
  LogOut,
  CheckCircle2,
  AlertTriangle,
  Clock,
  Search,
  ExternalLink,
  ShieldAlert,
  ShieldCheck,
  Check,
  Sliders,
  Filter,
  UserCheck,
  Lock,
  Database,
  Calendar,
  Plus,
  X,
  RefreshCw
} from 'lucide-react';
import { logoutUser, getRegisteredUsers } from '../services/authService';
import { getProjects, updateProjectStatus } from '../services/projectService';
import {
  getAdminStats,
  getAdminUsers,
  updateUserStatus,
  getRolesPermissions,
  updateUserRole,
  getAdminAdvisorInvitations,
  provisionAdmin,
  getAdminAuditEvents,
} from '../services/adminService';
import {
  getRegulatorySources,
  createRegulatorySource,
  approveRegulatorySource,
  rejectRegulatorySource,
  requestRegulatorySourceChanges,
  uploadRegulatorySourceDocument,
  openRegulatorySourceDocument,
} from '../services/regulatoryService';

export default function AdminDashboardView({
  isDarkMode = true,
  onSignOut,
  currentUser,
}) {
  const [isSidebarOpen, setIsSidebarOpen] = useState(true);
  const [activeTab, setActiveTab] = useState('Dashboard');
  const [isUserMenuOpen, setIsUserMenuOpen] = useState(false);
  const [isNotificationOpen, setIsNotificationOpen] = useState(false);
  const [toastMsg, setToastMsg] = useState(null);
  const [selectedUserForDetails, setSelectedUserForDetails] = useState(null);

  // Dynamic Admin Profile (DEF-03)
  const adminName = currentUser?.name || 'Administrator';
  const adminEmail = currentUser?.email || 'admin@finregtech.com';
  const adminInitials = adminName
    .split(' ')
    .filter(Boolean)
    .map((n) => n[0])
    .join('')
    .slice(0, 2)
    .toUpperCase() || 'AD';

  const showToast = (msg) => {
    setToastMsg(msg);
    setTimeout(() => setToastMsg(null), 3000);
  };

  // Admin users and projects state loaded exclusively from backend
  const [users, setUsers] = useState([]);
  const [projectsList, setProjectsList] = useState([]);

  // Advisor Invitations list loaded from live backend (DEF-34)
  const [advisorInvitationsList, setAdvisorInvitationsList] = useState([]);

  // DEF-35: Controlled Administrator Provisioning States
  const [isProvisionAdminModalOpen, setIsProvisionAdminModalOpen] = useState(false);
  const [provisionForm, setProvisionForm] = useState({ email: '', full_name: '', password: '' });
  const [isSubmittingProvision, setIsSubmittingProvision] = useState(false);

  // DEF-37: Admin Roles & Role Change States
  const [rolesList, setRolesList] = useState([]);
  const [changingRoleUser, setChangingRoleUser] = useState(null);
  const [selectedNewRole, setSelectedNewRole] = useState('BUILDER');
  const [isSubmittingRoleChange, setIsSubmittingRoleChange] = useState(false);

  // DEF-38: Project Lifecycle & Disabling States
  const [disablingProject, setDisablingProject] = useState(null);
  const [isDisablingProject, setIsDisablingProject] = useState(false);

  // DEF-31: System Audit Logs State
  const [auditLogsList, setAuditLogsList] = useState([]);

  // Platform activity and security alerts initialized to empty arrays
  const recentPlatformActivity = [];
  const recentAccessChanges = [];
  const securityAlerts = [];

  const [searchUserQuery, setSearchUserQuery] = useState('');
  const [selectedRoleFilter, setSelectedRoleFilter] = useState('All roles');
  const [selectedStatusFilter, setSelectedStatusFilter] = useState('All statuses');
  const [deactivatingUser, setDeactivatingUser] = useState(null);
  const [showStatusRecordedBanner, setShowStatusRecordedBanner] = useState(false);
  const [adminApiAuthError, setAdminApiAuthError] = useState(null);

  // Reload live users from PostgreSQL and company-provisioned directory
  const reloadUsers = async () => {
    try {
      const list = await getAdminUsers();
      if (Array.isArray(list)) {
        setUsers(
          list.map((u, idx) => {
            const rawRole = (u.platform_role || u.role || 'BUILDER').toUpperCase();
            const roleDisplay = rawRole.includes('ADMIN')
              ? 'Admin'
              : rawRole.includes('ADVISOR')
              ? 'Advisor'
              : 'Builder';
            const isActive = u.is_active !== false && u.status !== 'Inactive';
            return {
              id: u.id || (u.user_id ? `USR-${String(u.user_id).padStart(3, '0')}` : `USR-${String(idx + 1).padStart(3, '0')}`),
              user_id: u.user_id || u.id,
              name: u.full_name || u.name || 'User',
              email: u.email || '',
              role: roleDisplay,
              platform_role: rawRole,
              status: isActive ? 'Active' : 'Inactive',
              is_active: isActive,
              registered: (u.created_at || u.registered_at)
                ? new Date(u.created_at || u.registered_at).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })
                : 'Registration date unavailable',
              lastLogin: (u.last_login_at || u.last_login)
                ? new Date(u.last_login_at || u.last_login).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })
                : 'Last login unavailable',
            };
          })
        );
      }
    } catch (err) {
      console.warn('[AdminDashboardView] reloadUsers error:', err);
      setUsers([]);
      setAdminApiAuthError(err?.message || 'Live Admin API request failed.');
    }
  };

  // Reload live projects from PostgreSQL
  const reloadProjects = async () => {
    try {
      const data = await getProjects();
      if (Array.isArray(data)) {
        setProjectsList(
          data.map((p) => {
            const isDis = (p.status || p.rawStatus || '').toUpperCase() === 'DISABLED';
            return {
              id: p.id || p.project_id || p.project_code,
              name: p.name || p.project_name,
              owner: p.owner || p.owner_name || 'Project Owner',
              status: isDis ? 'Disabled' : (p.status || 'Active'),
              rawStatus: isDis ? 'DISABLED' : (p.rawStatus || 'ACTIVE'),
              statusColor: isDis
                ? 'bg-slate-900 text-slate-400 border-amber-900/60'
                : 'bg-[#281d11] text-amber-400 border-amber-800/50',
              dotColor: isDis ? 'bg-slate-500' : 'bg-amber-400',
              assignedAdvisors: p.assignedAdvisors || p.assigned_advisor || 'Assigned',
              creationDate: p.creationDate || (p.created_at ? new Date(p.created_at).toLocaleDateString('en-GB') : 'Recently'),
              lastActivity: p.lastActivity || (p.updated_at ? new Date(p.updated_at).toLocaleDateString('en-GB') : 'Recently'),
              readiness: p.readiness || 'Active Review',
              accessBoundary: p.accessBoundary || 'Platform isolation enforced.',
            };
          })
        );
      }
    } catch (err) {
      console.warn('[AdminDashboardView] reloadProjects error:', err);
      setProjectsList([]);
      setAdminApiAuthError((prev) => prev || `Failed to load projects: ${err?.message || 'Backend API error'}`);
    }
  };

  // DEF-36: Deactivate User Enforcement with self-deactivation protection
  const handleConfirmDeactivate = async (userId) => {
    const targetUser = deactivatingUser || users.find((u) => u.id === userId || u.user_id === userId);
    const rawId = targetUser?.user_id || targetUser?.id || userId;

    if (currentUser && (targetUser?.email === currentUser.email || rawId === currentUser.user_id || rawId === currentUser.id)) {
      showToast('Cannot deactivate your own administrator account');
      setDeactivatingUser(null);
      return;
    }

    try {
      await updateUserStatus(rawId, 'INACTIVE', targetUser?.email);
      setUsers((prev) =>
        prev.map((u) => (u.id === userId || u.user_id === rawId ? { ...u, status: 'Inactive', is_active: false } : u))
      );
      setShowStatusRecordedBanner(true);
      showToast(`Account deactivated for ${targetUser?.name || 'user'}`);
      setDeactivatingUser(null);
      await reloadUsers();
      await fetchAdminAuditLogsData();
    } catch (err) {
      showToast(`Failed to deactivate user: ${err.message || 'API error'}`);
    }
  };

  const handleToggleStatus = async (userId) => {
    const targetUser = users.find((u) => u.id === userId || u.user_id === userId);
    if (!targetUser) return;
    const rawId = targetUser.user_id || targetUser.id || userId;
    const nextActive = targetUser.status !== 'Active';
    const nextStatus = nextActive ? 'Active' : 'Inactive';

    if (!nextActive && currentUser && (targetUser?.email === currentUser.email || rawId === currentUser.user_id || rawId === currentUser.id)) {
      showToast('Cannot deactivate your own administrator account');
      return;
    }

    try {
      await updateUserStatus(rawId, nextActive ? 'ACTIVE' : 'INACTIVE', targetUser.email);
      setUsers((prev) =>
        prev.map((u) => {
          if (u.id === userId || u.user_id === rawId) {
            return { ...u, status: nextStatus, is_active: nextActive };
          }
          return u;
        })
      );
      setShowStatusRecordedBanner(true);
      showToast(`Account status updated to ${nextStatus} for ${targetUser.name}`);
      await reloadUsers();
      await fetchAdminAuditLogsData();
    } catch (err) {
      showToast(`Failed to update status: ${err.message || 'API error'}`);
    }
  };

  // DEF-35: Handle Provision Administrator Submit
  const handleProvisionAdminSubmit = async (e) => {
    if (e) e.preventDefault();
    if (!provisionForm.email || !provisionForm.password || isSubmittingProvision) return;

    setIsSubmittingProvision(true);
    try {
      await provisionAdmin(provisionForm);
      showToast(`Administrator account provisioned successfully for ${provisionForm.full_name || provisionForm.email}`);
      setIsProvisionAdminModalOpen(false);
      setProvisionForm({ email: '', full_name: '', password: '' });
      await reloadUsers();
      await fetchAdminAuditLogsData();
    } catch (err) {
      showToast(`Provisioning failed: ${err.message || 'API error'}`);
    } finally {
      setIsSubmittingProvision(false);
    }
  };

  // DEF-37: Handle User Role Update
  const handleConfirmRoleChange = async () => {
    if (!changingRoleUser || isSubmittingRoleChange) return;
    setIsSubmittingRoleChange(true);
    const uid = changingRoleUser.user_id || changingRoleUser.id;
    try {
      await updateUserRole(uid, selectedNewRole, changingRoleUser.email);
      showToast(`Role updated to ${selectedNewRole} for ${changingRoleUser.name}`);
      setChangingRoleUser(null);
      await reloadUsers();
      await fetchAdminAuditLogsData();
    } catch (err) {
      showToast(`Failed to update role: ${err.message || 'API error'}`);
    } finally {
      setIsSubmittingRoleChange(false);
    }
  };

  // DEF-38: Handle Project Disabling
  const handleConfirmDisableProject = async () => {
    if (!disablingProject || isDisablingProject) return;
    setIsDisablingProject(true);
    const pid = disablingProject.id || disablingProject.project_id;
    try {
      await updateProjectStatus(pid, 'DISABLED');
      showToast(`Project ${disablingProject.name || pid} has been disabled.`);
      setDisablingProject(null);
      await reloadProjects();
    } catch (err) {
      showToast(`Failed to disable project: ${err.message || 'API error'}`);
    } finally {
      setIsDisablingProject(false);
    }
  };

  // DEF-38: Handle Project Re-activation / Enabling
  const handleConfirmActivateProject = async (project) => {
    const pid = project.id || project.project_id;
    try {
      await updateProjectStatus(pid, 'ACTIVE');
      showToast(`Project ${project.name || pid} has been re-activated.`);
      await reloadProjects();
    } catch (err) {
      showToast(`Failed to activate project: ${err.message || 'API error'}`);
    }
  };

  const filteredUsers = users.filter((u) => {
    const matchesSearch =
      searchUserQuery.trim() === '' ||
      (u.name || '').toLowerCase().includes(searchUserQuery.toLowerCase()) ||
      (u.email || '').toLowerCase().includes(searchUserQuery.toLowerCase());

    const rUpper = (u.role || u.platform_role || '').toUpperCase();
    const matchesRole =
      selectedRoleFilter === 'All roles' ||
      (selectedRoleFilter === 'Builder' && rUpper.includes('BUILDER')) ||
      (selectedRoleFilter === 'Advisor' && rUpper.includes('ADVISOR')) ||
      (selectedRoleFilter === 'Admin' && rUpper.includes('ADMIN'));

    const matchesStatus =
      selectedStatusFilter === 'All statuses' ||
      (selectedStatusFilter === 'Active' && (u.status === 'Active' || u.is_active === true)) ||
      (selectedStatusFilter === 'Inactive' && (u.status === 'Inactive' || u.is_active === false));

    return matchesSearch && matchesRole && matchesStatus;
  });

  // Project Oversight states matching Images 2 & 3
  const [selectedProjectOverview, setSelectedProjectOverview] = useState(null);
  const [projectSearchQuery, setProjectSearchQuery] = useState('');
  const [projectStatusFilter, setProjectStatusFilter] = useState('All statuses');

  const filteredProjects = projectsList.filter((proj) => {
    const matchesSearch =
      projectSearchQuery.trim() === '' ||
      (proj.name || '').toLowerCase().includes(projectSearchQuery.toLowerCase()) ||
      (proj.id || '').toLowerCase().includes(projectSearchQuery.toLowerCase()) ||
      (proj.owner || '').toLowerCase().includes(projectSearchQuery.toLowerCase());

    const pStatusLower = (proj.status || '').toLowerCase();
    const filterLower = projectStatusFilter.toLowerCase();
    const matchesStatus =
      projectStatusFilter === 'All statuses' ||
      pStatusLower === filterLower ||
      (filterLower === 'disabled' && (pStatusLower === 'disabled' || (proj.rawStatus || '').toUpperCase() === 'DISABLED')) ||
      (filterLower === 'active' && pStatusLower !== 'disabled' && (proj.rawStatus || '').toUpperCase() !== 'DISABLED');

    return matchesSearch && matchesStatus;
  });

  // Advisor Invitations states matching media_1791998978622_11428009.png
  const [advisorInvitationStatusFilter, setAdvisorInvitationStatusFilter] = useState('All statuses');

  const filteredAdvisorInvitations = advisorInvitationsList.filter((inv) => {
    if (advisorInvitationStatusFilter === 'All statuses') return true;
    return inv.status.toLowerCase() === advisorInvitationStatusFilter.toLowerCase();
  });

  // Regulatory Data Management state (live backend /regulatory/sources)
  const [isAddSourceModalOpen, setIsAddSourceModalOpen] = useState(false);
  const [inspectingSource, setInspectingSource] = useState(null);
  const [newSourceForm, setNewSourceForm] = useState({
    title: '',
    authority: '',
    jurisdiction: '',
    publicationDate: '',
    version: '',
    topic: '',
    applicability: '',
    officialUrl: '',
    documentName: '',
  });
  const [newSourcePdfFile, setNewSourcePdfFile] = useState(null);
  const [isAddingSource, setIsAddingSource] = useState(false);
  const [regulatorySources, setRegulatorySources] = useState([]);
  const [regulatorySourcesLoading, setRegulatorySourcesLoading] = useState(true);
  const [regulatorySourcesError, setRegulatorySourcesError] = useState('');

  const mapRegulatorySourceItem = useCallback((s) => {
    const rawStatus = String(s.validation_status || s.status || 'PENDING').toUpperCase();
    let displayStatus = 'Pending Validation';
    let badge = 'bg-[#281d11] text-amber-400 border-amber-800/50';
    let dot = 'bg-amber-400';

    if (rawStatus === 'APPROVED' || rawStatus === 'VALIDATED') {
      displayStatus = 'Approved';
      badge = 'bg-emerald-950/60 text-emerald-400 border-emerald-800/80';
      dot = 'bg-emerald-400';
    } else if (rawStatus === 'REJECTED') {
      displayStatus = 'Rejected';
      badge = 'bg-rose-950/60 text-rose-400 border-rose-800/80';
      dot = 'bg-rose-400';
    } else if (rawStatus === 'CHANGES_REQUESTED' || rawStatus === 'REVIEW_DUE') {
      displayStatus = 'Changes Requested';
      badge = 'bg-blue-950/60 text-blue-400 border-blue-800/80';
      dot = 'bg-blue-400';
    }

    const updatedRaw = s.updated_at || s.validated_at || s.created_at;
    return {
      id: s.id,
      sourceCode: s.source_code || (s.id ? `SRC-${s.id}` : 'SRC'),
      title: s.source_title || s.title || 'Untitled Regulatory Source',
      applicability: s.applicability_notes || s.applicability_rationale || s.relevance || 'Human-reviewed applicability notes',
      authority: s.issuing_authority || s.authority || '—',
      jurisdiction: s.jurisdiction || 'Cross-Jurisdictional',
      publication: s.publication_date || '—',
      version: s.version_label || s.version || 'Version 1.0',
      topic: s.topic || 'General Compliance',
      officialUrl: s.source_url || s.official_url || '',
      documentName: s.document_name || '',
      hasStoredDocument: Boolean(s.has_stored_document),
      rawStatus,
      status: displayStatus,
      reviewer: s.validated_by_name || s.reviewer || (s.validated_by ? `Admin #${s.validated_by}` : 'Unassigned'),
      statusBadgeClass: badge,
      statusDotClass: dot,
      lastUpdated: updatedRaw
        ? new Date(updatedRaw).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })
        : '—',
    };
  }, []);

  const fetchAdminRegulatorySources = useCallback(async () => {
    setRegulatorySourcesLoading(true);
    setRegulatorySourcesError('');
    try {
      const data = await getRegulatorySources();
      const mapped = (Array.isArray(data) ? data : []).map(mapRegulatorySourceItem);
      setRegulatorySources(mapped);
    } catch (err) {
      setRegulatorySourcesError(err?.message || 'Unable to load regulatory sources from backend.');
    } finally {
      setRegulatorySourcesLoading(false);
    }
  }, [mapRegulatorySourceItem]);

  useEffect(() => {
    fetchAdminRegulatorySources();
  }, [fetchAdminRegulatorySources]);

  const handleUpdateSourceStatus = async (sourceId, newStatus) => {
    try {
      if (newStatus === 'Approved') {
        await approveRegulatorySource(sourceId);
      } else if (newStatus === 'Rejected') {
        await rejectRegulatorySource(sourceId);
      } else if (newStatus === 'Changes Requested') {
        await requestRegulatorySourceChanges(sourceId);
      } else {
        throw new Error(`Unsupported source transition: ${newStatus}`);
      }
      await fetchAdminRegulatorySources();
      fetchAdminAuditLogsData();
      showToast(`Source updated to ${newStatus}`);
    } catch (err) {
      showToast(err?.message || `Failed to update source to ${newStatus}`);
    }
  };

  // Platform Telemetry services initialized to empty array (ready for live backend infrastructure monitoring)
  const [platformServices, setPlatformServices] = useState([]);

  const handleAddSource = async (e) => {
    e?.preventDefault();
    if (!newSourceForm.title.trim()) {
      showToast('Please enter a source or document title');
      return;
    }

    // Format publication date as ISO YYYY-MM-DD expected by FastAPI RegulatorySourceCreate
    const rawDate = newSourceForm.publicationDate.trim();
    let isoDate = new Date().toISOString().slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(rawDate)) {
      isoDate = rawDate;
    } else {
      const dmy = rawDate.match(/^(\d{2})[-/](\d{2})[-/](\d{4})$/);
      if (dmy) {
        isoDate = `${dmy[3]}-${dmy[2]}-${dmy[1]}`;
      }
    }

    setIsAddingSource(true);
    try {
      const created = await createRegulatorySource({
        source_title: newSourceForm.title.trim(),
        issuing_authority: newSourceForm.authority.trim() || 'FCA',
        jurisdiction: newSourceForm.jurisdiction.trim() || 'United Kingdom',
        publication_date: isoDate,
        version_label: newSourceForm.version.trim() || 'Version 1.0',
        validation_status: 'PENDING',
        topic: newSourceForm.topic.trim() || 'General Compliance',
        relevance: 'High',
        applicability_rationale: newSourceForm.applicability.trim() || 'Human-reviewed applicability notes',
        source_url: newSourceForm.officialUrl.trim() || undefined,
        document_name: newSourceForm.documentName.trim() || newSourcePdfFile?.name || undefined,
        applicability_notes: newSourceForm.applicability.trim() || 'Human-reviewed applicability notes',
      });

      if (newSourcePdfFile && created?.id) {
        await uploadRegulatorySourceDocument(created.id, newSourcePdfFile);
      }

      await fetchAdminRegulatorySources();
      fetchAdminAuditLogsData();

      setIsAddSourceModalOpen(false);
      setNewSourcePdfFile(null);
      setNewSourceForm({
        title: '',
        authority: '',
        jurisdiction: '',
        publicationDate: '',
        version: '',
        topic: '',
        applicability: '',
        officialUrl: '',
        documentName: '',
      });
      showToast('Regulatory source saved as Pending Validation');
    } catch (err) {
      showToast(err?.message || 'Failed to add regulatory source');
    } finally {
      setIsAddingSource(false);
    }
  };

  // Audit Logs state (DEF-31)
  const [auditLogSearchQuery, setAuditLogSearchQuery] = useState('');
  const [auditLogDateFilter, setAuditLogDateFilter] = useState('');
  const [auditLogActionTypeFilter, setAuditLogActionTypeFilter] = useState('All action types');
  const [auditLogResultFilter, setAuditLogResultFilter] = useState('All results');

  const filteredAuditLogs = auditLogsList.filter((log) => {
    const q = auditLogSearchQuery.trim().toLowerCase();
    const matchesSearch =
      !q ||
      (log.user || '').toLowerCase().includes(q) ||
      (log.action || '').toLowerCase().includes(q) ||
      (log.affectedResource || '').toLowerCase().includes(q) ||
      (log.eventCategory || '').toLowerCase().includes(q) ||
      (log.relevantDetails || '').toLowerCase().includes(q);

    const matchesAction =
      auditLogActionTypeFilter === 'All action types' ||
      (() => {
        const actNorm = (log.action || '').toLowerCase().replace(/_/g, ' ');
        const catNorm = (log.eventCategory || '').toLowerCase().replace(/_/g, ' ');
        const fNorm = auditLogActionTypeFilter.toLowerCase().replace(/_/g, ' ');

        if (fNorm.includes('deactivate')) return actNorm.includes('deactivate');
        if (fNorm.includes('role')) return actNorm.includes('role') || catNorm.includes('access');
        if (fNorm.includes('login') || fNorm.includes('failure')) return actNorm.includes('login') || actNorm.includes('fail') || (log.result || '').toLowerCase() === 'blocked';
        if (fNorm.includes('invitation')) return actNorm.includes('invit');
        if (fNorm.includes('source')) return actNorm.includes('source') || catNorm.includes('regulatory');

        return actNorm.includes(fNorm) || fNorm.includes(actNorm);
      })();

    const matchesResult =
      auditLogResultFilter === 'All results' ||
      (() => {
        const resNorm = (log.result || '').toLowerCase();
        const fNorm = auditLogResultFilter.toLowerCase();
        if (fNorm === 'success') return resNorm === 'success';
        if (fNorm === 'blocked') return resNorm === 'blocked' || resNorm === 'failed';
        return resNorm === fNorm;
      })();

    const matchesDate =
      auditLogDateFilter.trim() === '' ||
      (log.timestamp || '').toLowerCase().includes(auditLogDateFilter.toLowerCase());

    return matchesSearch && matchesAction && matchesResult && matchesDate;
  });

  // Selected audit event for viewing details modal matching Image 1
  const [selectedAuditEvent, setSelectedAuditEvent] = useState(null);

  // Admin settings notification preference matching uploaded image
  const [adminNotificationPref, setAdminNotificationPref] = useState('Essential Admin alerts');

  const [adminStats, setAdminStats] = useState(null);

  // DEF-37: Fetch live roles & permissions
  const fetchRolesData = async () => {
    try {
      const data = await getRolesPermissions();
      const roles = Array.isArray(data) ? data : (data?.roles || []);
      setRolesList(
        roles.map((r, i) => ({
          id: r.id || r.role_id || `ROLE-${i + 1}`,
          name: r.name || r.role_name || r.role || 'Role',
          permittedActions: Array.isArray(r.permitted_actions || r.permittedActions)
            ? (r.permitted_actions || r.permittedActions)
            : (r.permitted_actions || r.permittedActions || 'Standard Operations'),
          accessBoundary: r.access_boundary || r.accessBoundary || 'Role-specific tenant boundary',
          status: r.status || 'Active definition',
        }))
      );
    } catch (err) {
      console.warn('[AdminDashboardView] fetchRolesData error:', err.message);
      setRolesList([]);
      setAdminApiAuthError((prev) => prev || `Failed to load platform roles: ${err?.message || 'Backend API error'}`);
    }
  };

  // DEF-34: Fetch live admin advisor invitations
  const fetchAdminInvitationsData = async () => {
    try {
      const data = await getAdminAdvisorInvitations(advisorInvitationStatusFilter);
      const list = Array.isArray(data) ? data : (data?.invitations || []);
      setAdvisorInvitationsList(
        list.map((inv, idx) => {
          const st = (inv.status || 'PENDING').toUpperCase();
          const isAccepted = st === 'ACCEPTED';
          const isPending = st === 'PENDING';
          return {
            id: inv.id || inv.invitation_id || `INV-${idx + 1}`,
            project: inv.project_code || inv.project_name || `Project #${inv.project_id || idx + 1}`,
            project_id: inv.project_id,
            invitingBuilder: inv.inviting_builder || inv.builder_email || inv.created_by_email || 'Project Builder',
            invitedAdvisor: inv.invited_advisor || inv.advisor_email || inv.advisor_name || 'Advisor',
            expertise: inv.access_level || inv.expertise || 'REGULATORY',
            invitationDate: inv.created_at ? new Date(inv.created_at).toLocaleDateString('en-GB') : 'Recent',
            status: isAccepted ? 'Accepted' : isPending ? 'Pending' : (inv.status || 'Pending'),
            statusBadgeClass: isAccepted
              ? 'bg-[#0e2316] text-emerald-400 border-emerald-800/50'
              : 'bg-amber-950/40 text-amber-300 border-amber-800/50',
            statusDotClass: isAccepted ? 'bg-emerald-400' : 'bg-amber-400',
            accessStatus: isAccepted ? 'Active' : isPending ? 'Pending' : 'Inactive',
          };
        })
      );
    } catch (err) {
      console.warn('[AdminDashboardView] fetchAdminInvitationsData error:', err.message);
      setAdvisorInvitationsList([]);
      setAdminApiAuthError((prev) => prev || `Failed to load advisor invitations: ${err?.message || 'Backend API error'}`);
    }
  };

  // DEF-31: Fetch live admin audit events
  const fetchAdminAuditLogsData = async () => {
    try {
      const data = await getAdminAuditEvents();
      const list = Array.isArray(data) ? data : (data?.events || []);
      setAuditLogsList(
        list.map((log, idx) => {
          const isBlocked =
            (log.result || log.status || '').toUpperCase() === 'FAILED' ||
            (log.result || log.status || '').toUpperCase() === 'BLOCKED';

          return {
            id: log.id || log.event_id || idx,
            timestamp: log.created_at
              ? new Date(log.created_at).toLocaleString('en-GB')
              : (log.timestamp || 'Recent'),
            user: log.actor_email || log.user_email || log.user || 'admin@finregtech.io',
            action: log.action || log.event_type || 'SYSTEM_EVENT',
            affectedResource: log.affectedResource || log.resource || log.affected_resource || log.project_name || 'Platform',
            eventCategory: log.eventCategory || log.event_type || log.category || 'Platform Governance',
            result: isBlocked ? 'Blocked' : 'Success',
            resultBadgeClass: isBlocked
              ? 'bg-rose-950/40 text-rose-300 border-rose-800/50'
              : 'bg-emerald-950/40 text-emerald-300 border-emerald-800/50',
            resultDotClass: isBlocked ? 'bg-rose-500' : 'bg-emerald-400',
            relevantDetails: log.relevantDetails || log.description || log.details || log.action || 'Audit event recorded in compliance log',
          };
        })
      );
    } catch (err) {
      console.warn('[AdminDashboardView] fetchAdminAuditLogsData error:', err.message);
      setAuditLogsList([]);
      setAdminApiAuthError((prev) => prev || `Failed to load audit events: ${err?.message || 'Backend API error'}`);
    }
  };

  // Re-fetch advisor invitations when filter changes
  useEffect(() => {
    fetchAdminInvitationsData();
  }, [advisorInvitationStatusFilter]);

  // Re-fetch audit logs when filter changes or when Audit Logs tab is activated
  useEffect(() => {
    if (activeTab === 'Audit Logs' || activeTab === 'Dashboard') {
      fetchAdminAuditLogsData();
    }
  }, [auditLogActionTypeFilter, activeTab]);

  // Live admin metrics and users fetch from PostgreSQL backend
  useEffect(() => {
    let isMounted = true;
    async function fetchAdminData() {
      try {
        const [statsData, usersData, projectsData] = await Promise.allSettled([
          getAdminStats(),
          getAdminUsers(),
          getProjects(),
        ]);

        if (!isMounted) return;

        if (statsData.status === 'fulfilled' && statsData.value) {
          setAdminStats(statsData.value);
        }

        if (usersData.status === 'fulfilled' && Array.isArray(usersData.value)) {
          setUsers(
            usersData.value.map((u, idx) => {
              const rawRole = (u.platform_role || u.role || 'BUILDER').toUpperCase();
              const roleDisplay = rawRole.includes('ADMIN')
                ? 'Admin'
                : rawRole.includes('ADVISOR')
                ? 'Advisor'
                : 'Builder';
              const isActive = u.is_active !== false && u.status !== 'Inactive';
              return {
                id: u.id || (u.user_id ? `USR-${String(u.user_id).padStart(3, '0')}` : `USR-${String(idx + 1).padStart(3, '0')}`),
                user_id: u.user_id || u.id,
                name: u.full_name || u.name || 'User',
                email: u.email || '',
                role: roleDisplay,
                platform_role: rawRole,
                status: isActive ? 'Active' : 'Inactive',
                is_active: isActive,
                registered: (u.created_at || u.registered_at)
                  ? new Date(u.created_at || u.registered_at).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })
                  : 'Registration date unavailable',
                lastLogin: (u.last_login_at || u.last_login)
                  ? new Date(u.last_login_at || u.last_login).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })
                  : 'Last login unavailable',
              };
            })
          );
        } else {
          await reloadUsers();
        }

        if (projectsData.status === 'fulfilled' && Array.isArray(projectsData.value) && projectsData.value.length > 0) {
          setProjectsList(
            projectsData.value.map((p) => {
              const isDis = (p.status || p.rawStatus || '').toUpperCase() === 'DISABLED';
              return {
                id: p.id || p.project_id || p.project_code,
                name: p.name || p.project_name,
                owner: p.owner || p.owner_name || 'Project Owner',
                status: isDis ? 'Disabled' : (p.status || 'Active'),
                rawStatus: isDis ? 'DISABLED' : (p.rawStatus || 'ACTIVE'),
                statusColor: isDis
                  ? 'bg-slate-900 text-slate-400 border-amber-900/60'
                  : 'bg-[#281d11] text-amber-400 border-amber-800/50',
                dotColor: isDis ? 'bg-slate-500' : 'bg-amber-400',
                assignedAdvisors: p.assignedAdvisors || p.assigned_advisor || 'Assigned',
                creationDate: p.creationDate || (p.created_at ? new Date(p.created_at).toLocaleDateString('en-GB') : 'Recently'),
                lastActivity: p.lastActivity || (p.updated_at ? new Date(p.updated_at).toLocaleDateString('en-GB') : 'Recently'),
                readiness: p.readiness || 'Active Review',
                accessBoundary: p.accessBoundary || 'Platform isolation enforced.',
              };
            })
          );
        } else {
          await reloadProjects();
        }

        await fetchRolesData();
        await fetchAdminInvitationsData();
        await fetchAdminAuditLogsData();
      } catch (err) {
        console.warn('[AdminDashboardView] Live admin data fetch error:', err.message);
      }
    }

    fetchAdminData();
    return () => {
      isMounted = false;
    };
  }, []);

  const activeProjCount = projectsList.filter(
    (p) => (p.status || '').toUpperCase() === 'ACTIVE' || (p.status || '').toUpperCase() === 'IN PROGRESS'
  ).length;
  const underReviewProjCount = projectsList.filter(
    (p) => (p.status || '').toUpperCase() === 'UNDER REVIEW'
  ).length;
  const draftProjCount = projectsList.filter(
    (p) => (p.status || '').toUpperCase() === 'DRAFT' || (p.status || '').toUpperCase() === 'COMPLETED'
  ).length;

  const totalUsersDisplay = String(Math.max(users.length, adminStats?.total_users || 0)).padStart(2, '0');
  const activeUsersDisplay = String(Math.max(users.filter((u) => u.status === 'Active').length, adminStats?.active_users || 0)).padStart(2, '0');
  const totalProjectsDisplay = String(
    Math.max(projectsList.length, activeProjCount + underReviewProjCount + draftProjCount, adminStats?.total_projects || 0)
  ).padStart(2, '0');

  // 6 Metric Cards computed dynamically from live platform data (ADMIN-COUNTS-01 reconciled)
  const metricCards = [
    {
      title: 'Total Users',
      val: totalUsersDisplay,
      subtitle: `${users.filter((u) => u.status === 'Active').length} active platform accounts`,
    },
    {
      title: 'Active Users',
      val: activeUsersDisplay,
      subtitle: `${Math.round((users.filter((u) => u.status === 'Active').length / (users.length || 1)) * 100)}% of platform accounts`,
    },
    {
      title: 'Total Projects',
      val: totalProjectsDisplay,
      subtitle: `${activeProjCount} active · ${underReviewProjCount} under review · ${draftProjCount} draft`,
    },
    {
      title: 'Active Advisor Invitations',
      val: String(advisorInvitationsList.length).padStart(2, '0'),
      subtitle: `${advisorInvitationsList.filter((i) => i.status === 'Accepted' || i.status === 'Active').length} accepted · ${advisorInvitationsList.filter((i) => i.status === 'Pending').length} pending`,
    },
    {
      title: 'Pending Source Validation',
      val: String(regulatorySources.filter((s) => s.status === 'Review Due').length).padStart(2, '0'),
      subtitle: 'Regulatory review required',
    },
    {
      title: 'Recent Security Events',
      val: String(securityAlerts.length).padStart(2, '0'),
      subtitle: securityAlerts.length > 0 ? `${securityAlerts.length} require attention` : 'Platform security normal',
    },
  ];

  // Middle Section 4 Cards data
  const recentUserRegistrations = users.slice(0, 3).map((u) => ({
    date: u.registered ? u.registered.slice(0, 6).toUpperCase() : 'TODAY',
    text: `${u.name} · ${u.role}`,
  }));

  const projectStatusOverview = [
    { count: String(activeProjCount).padStart(2, '0'), label: 'Active projects' },
    { count: String(underReviewProjCount).padStart(2, '0'), label: 'Under review' },
    { count: String(draftProjCount).padStart(2, '0'), label: 'Draft / Completed' },
  ];

  return (
    <div className="min-h-screen bg-[#0f1012] text-slate-100 flex flex-col font-sans select-none antialiased">
      {/* Toast Notification Alert */}
      {toastMsg && (
        <div className="fixed bottom-6 right-6 z-50 bg-[#1e2025] border border-amber-500/80 text-amber-300 px-4 py-3 rounded-md shadow-2xl flex items-center gap-3 text-xs sm:text-sm font-semibold animate-fadeIn">
          <CheckCircle2 className="w-4 h-4 text-amber-400 shrink-0" />
          <span>{toastMsg}</span>
        </div>
      )}

      {/* TOP NAVBAR matching images */}
      <header className="h-16 border-b border-slate-800 bg-[#121316] flex items-center justify-between px-4 sm:px-6 sticky top-0 z-40">
        {/* Left: Brand & Sidebar toggle */}
        <div className="flex items-center gap-3 sm:gap-4">
          <button
            type="button"
            onClick={() => setIsSidebarOpen(!isSidebarOpen)}
            className="p-1.5 rounded-md text-slate-400 hover:text-slate-200 hover:bg-slate-800 transition-colors cursor-pointer"
            title="Toggle Sidebar"
          >
            <Menu className="w-5 h-5" />
          </button>

          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-md bg-[#1a1712] border border-amber-500/50 flex items-center justify-center text-amber-400 font-bold font-serif text-sm shadow-sm">
              F
            </div>
            <div className="leading-tight text-left">
              <span className="font-extrabold text-white tracking-tight text-sm sm:text-base block">
                FinRegTech
              </span>
              <span className="text-[9px] font-mono tracking-[0.22em] text-amber-500 font-bold block uppercase -mt-0.5">
                SHIPYARD
              </span>
            </div>
          </div>
        </div>

        {/* Center: Admin Workspace Label & Current View */}
        <div className="hidden sm:flex flex-col items-center justify-center text-center">
          <span className="text-[10px] font-mono tracking-widest text-slate-500 uppercase font-bold">
            ADMIN WORKSPACE
          </span>
          <span className="text-xs sm:text-sm font-bold text-white -mt-0.5">
            {activeTab}
          </span>
        </div>

        {/* Right: Notifications & Admin Profile */}
        <div className="flex items-center gap-3">
          {/* Notification Bell */}
          <div className="relative">
            <button
              type="button"
              onClick={() => {
                setIsNotificationOpen(!isNotificationOpen);
                setIsUserMenuOpen(false);
              }}
              className="p-2 rounded-md text-slate-400 hover:text-slate-200 hover:bg-slate-800 transition-colors relative cursor-pointer"
              title="Notifications"
            >
              <Bell className="w-4 h-4" />
              {securityAlerts.length > 0 && (
                <span className="absolute top-1.5 right-1.5 w-2 h-2 rounded-full bg-amber-500 ring-2 ring-[#121316]" />
              )}
            </button>

            {/* Notification Dropdown */}
            {isNotificationOpen && (
              <div className="absolute right-0 mt-2 w-80 rounded-xl bg-[#16181d] border border-slate-800 shadow-2xl p-4 z-50 animate-fadeIn text-left">
                <div className="flex items-center justify-between pb-3 border-b border-slate-800 mb-3">
                  <span className="text-xs font-bold text-white uppercase tracking-wider font-mono">
                    Security Alerts
                  </span>
                  {securityAlerts.length > 0 && (
                    <span className="text-[10px] px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-400 font-mono font-bold">
                      {securityAlerts.length} New
                    </span>
                  )}
                </div>
                <div className="space-y-2.5 text-xs">
                  {securityAlerts.length === 0 ? (
                    <p className="text-center text-slate-500 py-3 font-medium">No active security alerts.</p>
                  ) : (
                    securityAlerts.map((alert, idx) => (
                      <div key={idx} className="p-2.5 rounded-md bg-slate-900/80 border border-slate-800">
                        <p className="font-bold text-amber-400">{alert.title || alert.tag}</p>
                        <p className="text-[11px] text-slate-400 mt-0.5">{alert.description || alert.text}</p>
                      </div>
                    ))
                  )}
                </div>
              </div>
            )}
          </div>

          {/* User Profile Badge */}
          <div className="relative">
            <button
              type="button"
              onClick={() => {
                setIsUserMenuOpen(!isUserMenuOpen);
                setIsNotificationOpen(false);
              }}
              className="flex items-center gap-2.5 p-1 rounded-md hover:bg-slate-800/80 transition-colors cursor-pointer"
            >
              <div className="w-8 h-8 rounded bg-[#1e222a] border border-slate-700/80 flex items-center justify-center text-xs font-bold text-slate-200">
                {adminInitials}
              </div>
              <span className="hidden md:inline text-xs sm:text-sm font-semibold text-slate-200">
                {adminName}
              </span>
            </button>

            {/* User Dropdown */}
            {isUserMenuOpen && (
              <div className="absolute right-0 mt-2 w-64 rounded-xl bg-[#16181d] border border-slate-800 shadow-2xl p-2 z-50 animate-fadeIn text-left">
                <div className="p-3 border-b border-slate-800">
                  <p className="text-sm font-bold text-white">{adminName}</p>
                  <p className="text-xs text-slate-400">{adminEmail}</p>
                  <div className="mt-2 flex items-center gap-1.5">
                    <span className="px-2 py-0.5 rounded text-[10px] font-mono font-bold bg-amber-500/20 text-amber-400 border border-amber-500/30">
                      Global Administrator
                    </span>
                  </div>
                </div>
                <div className="py-1">
                  <button
                    type="button"
                    onClick={() => {
                      setIsUserMenuOpen(false);
                      setActiveTab('Settings');
                    }}
                    className="w-full flex items-center gap-2.5 px-3 py-2 text-xs font-medium text-slate-300 hover:bg-slate-800 rounded-md cursor-pointer transition-colors"
                  >
                    <Settings className="w-3.5 h-3.5 text-slate-400" />
                    <span>Admin Settings</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      logoutUser();
                      if (onSignOut) onSignOut();
                    }}
                    className="w-full flex items-center gap-2.5 px-3 py-2 text-xs font-semibold text-rose-400 hover:bg-rose-950/30 rounded-md cursor-pointer transition-colors"
                  >
                    <LogOut className="w-3.5 h-3.5 text-rose-400" />
                    <span>Log out</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </header>

      {/* WORKSPACE BODY: SIDEBAR + CONTENT */}
      <div className="flex-1 flex w-full">
        {/* LEFT SIDEBAR NAVIGATION matching screenshots */}
        <aside
          className={`${
            isSidebarOpen ? 'w-64' : 'w-16'
          } transition-all duration-300 border-r border-slate-800 bg-[#121316] flex flex-col justify-between p-3 z-30 shrink-0`}
        >
          <div className="space-y-4">
            {isSidebarOpen && (
              <div className="px-3 pt-3 text-left">
                <span className="text-[10px] font-mono font-extrabold tracking-widest text-slate-500 uppercase">
                  ADMIN NAVIGATION
                </span>
              </div>
            )}

            <nav className="space-y-1 text-left">
              {[
                { name: 'Dashboard', icon: LayoutGrid },
                { name: 'User Management', icon: Users },
                { name: 'Roles & Permissions', icon: ShieldCheck },
                { name: 'Project Oversight', icon: Folder },
                { name: 'Advisor Invitations', icon: FileText },
                {
                  name: 'Regulatory Data Management',
                  displayName: 'Regulatory Data\nManagement',
                  icon: Shield,
                },
                { name: 'Audit Logs', icon: FileText },
                { name: 'Platform Health', icon: Bell },
                { name: 'Settings', icon: Settings },
              ].map((item) => {
                const Icon = item.icon;
                const isActive = activeTab === item.name;

                return (
                  <button
                    key={item.name}
                    type="button"
                    onClick={() => setActiveTab(item.name)}
                    className={`w-full flex items-center gap-3 px-3.5 py-2.5 rounded-md text-xs sm:text-sm font-semibold transition-all cursor-pointer ${
                      isActive
                        ? 'bg-[#2a1d12] text-amber-400 border border-amber-600/50 shadow-sm'
                        : 'text-slate-400 hover:bg-slate-800/60 hover:text-slate-200 border border-transparent'
                    }`}
                    title={item.name}
                  >
                    <Icon
                      className={`w-4 h-4 shrink-0 ${
                        isActive ? 'text-amber-400' : 'text-slate-400'
                      }`}
                    />
                    {isSidebarOpen && (
                      <span className="truncate whitespace-pre-line text-left leading-tight">
                        {item.displayName || item.name}
                      </span>
                    )}
                  </button>
                );
              })}
            </nav>
          </div>

          {/* Sidebar Footer */}
          {isSidebarOpen && (
            <div className="pt-4 border-t border-slate-800/80 px-2 space-y-3 text-left">
              <div className="flex items-center gap-2 text-xs text-slate-400">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                <span>All systems operational</span>
              </div>
              <div>
                <p className="text-xs font-semibold text-slate-400">
                  FinRegTech ShipYard
                </p>
                <p className="text-[11px] font-mono text-slate-500">
                  Prototype · September 2026
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  logoutUser();
                  if (onSignOut) onSignOut();
                }}
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-400 hover:text-amber-400 cursor-pointer transition-colors pt-1"
              >
                <span>←</span>
                <span>Logout</span>
              </button>
            </div>
          )}
        </aside>

        {/* MAIN CONTENT AREA */}
        <main className="flex-1 p-4 sm:p-6 lg:p-8 overflow-y-auto max-w-7xl mx-auto w-full">
          {/* AUTH-01: Admin API Authentication Failure Alert Banner */}
          {adminApiAuthError && (
            <div className="mb-6 p-4 rounded-xl border border-rose-800/80 bg-rose-950/40 text-rose-200 text-xs sm:text-sm flex items-start justify-between gap-3 animate-fadeIn">
              <div className="flex items-start gap-3">
                <AlertTriangle className="w-5 h-5 text-rose-400 shrink-0 mt-0.5" />
                <div>
                  <p className="font-bold text-rose-300">
                    Admin API Authentication Notice (HTTP 401 Unauthorized)
                  </p>
                  <p className="text-slate-300 text-xs mt-0.5 leading-relaxed">
                    {adminApiAuthError} — Backend endpoints (/api/v1/admin/*) require an authenticated Administrator database account and valid JWT token. Showing local prototype data until live backend authentication succeeds.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setAdminApiAuthError(null)}
                className="text-xs text-rose-400 hover:text-white cursor-pointer px-2 py-1 rounded border border-rose-800/60"
              >
                Dismiss
              </button>
            </div>
          )}

          {/* TAB 1: DASHBOARD VIEW matching uploaded Images 1, 2, 3 */}
          {activeTab === 'Dashboard' && (
            <div className="space-y-6 sm:space-y-8 animate-fadeIn text-left">
              {/* Header Titles matching Image 1 */}
              <div>
                <span className="text-[11px] font-mono font-bold tracking-widest text-slate-500 uppercase block mb-1">
                  GLOBAL ADMIN · PROTOTYPE DATA
                </span>
                <h1 className="text-3xl sm:text-4xl font-extrabold tracking-tight text-white">
                  Welcome, Administrator
                </h1>
                <p className="text-xs sm:text-sm text-slate-400 mt-2 font-normal leading-relaxed max-w-4xl">
                  Platform Overview for the single application-wide Admin role. Project ownership and confidential project content remain separately permissioned.
                </p>
              </div>

              {/* 6 Metric Stat Cards (2 rows of 3) matching Image 1 */}
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
                {metricCards.map((metric, idx) => (
                  <div
                    key={idx}
                    className="rounded-2xl border border-slate-800/90 bg-[#16181d] p-5 sm:p-6 shadow-lg flex flex-col justify-between"
                  >
                    <span className="text-xs text-slate-400 font-medium">
                      {metric.title}
                    </span>
                    <div className="my-2.5">
                      <span className="text-3xl sm:text-4xl font-extrabold tracking-tight text-white">
                        {metric.val}
                      </span>
                    </div>
                    <span className="text-xs text-slate-500 font-normal">
                      {metric.subtitle}
                    </span>
                  </div>
                ))}
              </div>

              {/* Middle Section (2x2 Grid) matching Image 2 */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                {/* 1. Recent Platform Activity */}
                <div className="rounded-2xl border border-slate-800/90 bg-[#16181d] p-6 shadow-lg">
                  <h2 className="text-base sm:text-lg font-bold tracking-tight text-white pb-4 border-b border-slate-800/80 mb-4">
                    Recent Platform Activity
                  </h2>
                  <div className="divide-y divide-slate-800/60">
                    {recentPlatformActivity.length === 0 ? (
                      <div className="py-4 text-center text-xs text-slate-500 font-medium">
                        No recent platform activity recorded.
                      </div>
                    ) : (
                      recentPlatformActivity.map((act, idx) => (
                        <div key={idx} className="flex items-center gap-4 py-3 first:pt-0 last:pb-0">
                          <span className="font-mono text-xs font-semibold text-amber-400 w-12 shrink-0">
                            {act.time}
                          </span>
                          <span className="text-xs sm:text-sm text-slate-200 font-medium">
                            {act.text}
                          </span>
                        </div>
                      ))
                    )}
                  </div>
                </div>

                {/* 2. Recent User Registrations */}
                <div className="rounded-2xl border border-slate-800/90 bg-[#16181d] p-6 shadow-lg">
                  <h2 className="text-base sm:text-lg font-bold tracking-tight text-white pb-4 border-b border-slate-800/80 mb-4">
                    Recent User Registrations
                  </h2>
                  <div className="divide-y divide-slate-800/60">
                    {recentUserRegistrations.length === 0 ? (
                      <div className="py-4 text-center text-xs text-slate-500 font-medium">
                        No user registrations recorded yet.
                      </div>
                    ) : (
                      recentUserRegistrations.map((reg, idx) => (
                        <div key={idx} className="flex items-center gap-4 py-3 first:pt-0 last:pb-0">
                          <span className="font-mono text-xs font-semibold text-amber-400 w-16 shrink-0 uppercase">
                            {reg.date}
                          </span>
                          <span className="text-xs sm:text-sm text-slate-200 font-medium">
                            {reg.text}
                          </span>
                        </div>
                      ))
                    )}
                  </div>
                </div>

                {/* 3. Project Status Overview */}
                <div className="rounded-2xl border border-slate-800/90 bg-[#16181d] p-6 shadow-lg">
                  <h2 className="text-base sm:text-lg font-bold tracking-tight text-white pb-4 border-b border-slate-800/80 mb-4">
                    Project Status Overview
                  </h2>
                  <div className="divide-y divide-slate-800/60">
                    {projectStatusOverview.map((item, idx) => (
                      <div key={idx} className="flex items-center gap-4 py-3 first:pt-0 last:pb-0">
                        <span className="font-mono text-xs font-bold text-amber-400 w-10 shrink-0">
                          {item.count}
                        </span>
                        <span className="text-xs sm:text-sm text-slate-200 font-medium">
                          {item.label}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>

                {/* 4. Recent Access Changes */}
                <div className="rounded-2xl border border-slate-800/90 bg-[#16181d] p-6 shadow-lg">
                  <h2 className="text-base sm:text-lg font-bold tracking-tight text-white pb-4 border-b border-slate-800/80 mb-4">
                    Recent Access Changes
                  </h2>
                  <div className="divide-y divide-slate-800/60">
                    {recentAccessChanges.length === 0 ? (
                      <div className="py-4 text-center text-xs text-slate-500">
                        No recent access changes recorded yet.
                      </div>
                    ) : (
                      recentAccessChanges.map((change, idx) => (
                        <div key={idx} className="flex items-center gap-4 py-3 first:pt-0 last:pb-0">
                          <span className="font-mono text-[10px] font-bold text-amber-400 tracking-wider uppercase w-14 shrink-0">
                            {change.tag}
                          </span>
                          <span className="text-xs sm:text-sm text-slate-200 font-medium">
                            {change.text}
                          </span>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </div>

              {/* Bottom Section (Security Alerts & Quick Actions) matching Image 3 */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                {/* Left Card: Security Alerts */}
                <div className="rounded-2xl border border-slate-800/90 bg-[#16181d] p-6 shadow-lg flex flex-col justify-between">
                  <div>
                    <span className="text-[10px] font-mono font-bold tracking-widest text-slate-500 uppercase block mb-1">
                      SECURITY ALERTS · REAL-TIME MONITORING
                    </span>
                    <h2 className="text-base sm:text-lg font-bold tracking-tight text-white mb-6">
                      {securityAlerts.length > 0 ? `${securityAlerts.length} alerts require attention` : 'All security systems operational'}
                    </h2>

                    <div className="divide-y divide-slate-800/60">
                      {securityAlerts.length === 0 ? (
                        <div className="py-4 text-center text-xs text-slate-500">
                          No active security alerts. Platform security status is normal.
                        </div>
                      ) : (
                        securityAlerts.map((alert, idx) => (
                          <div
                            key={idx}
                            className="flex items-center justify-between gap-4 py-4 first:pt-0 last:pb-0"
                          >
                            <div className="flex items-center gap-3 min-w-0">
                              <span className="font-mono text-[10px] font-bold text-amber-400 tracking-wider uppercase shrink-0">
                                {alert.tag}
                              </span>
                              <span className="text-xs sm:text-sm font-semibold text-white truncate">
                                {alert.description}
                              </span>
                            </div>
                            <button
                              type="button"
                              onClick={() => {
                                showToast(`Reviewing alert: ${alert.description}`);
                                setActiveTab('Audit Logs');
                              }}
                            className="px-3.5 py-1.5 rounded-md border border-slate-700 bg-slate-800/80 hover:bg-slate-700 text-slate-200 text-xs font-semibold cursor-pointer transition-colors shrink-0"
                          >
                            Review
                          </button>
                        </div>
                      ))
                    )}
                    </div>
                  </div>
                </div>

                {/* Right Card: Quick Actions */}
                <div className="rounded-2xl border border-slate-800/90 bg-[#16181d] p-6 shadow-lg">
                  <span className="text-[10px] font-mono font-bold tracking-widest text-slate-500 uppercase block mb-1">
                    QUICK ACTIONS
                  </span>
                  <h2 className="text-base sm:text-lg font-bold tracking-tight text-white mb-6">
                    Platform administration
                  </h2>

                  {/* 5 Quick Action Buttons with slight curvature (rounded-md) */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                    <button
                      type="button"
                      onClick={() => setActiveTab('User Management')}
                      className="px-4 py-3 rounded-md border border-slate-800 bg-[#111216] hover:bg-slate-800/60 hover:border-slate-700 text-left transition-colors flex items-center justify-between cursor-pointer group"
                    >
                      <span className="text-xs sm:text-sm font-semibold text-slate-200 group-hover:text-white">
                        View Users
                      </span>
                      <span className="text-slate-400 group-hover:text-amber-400 transition-colors">
                        →
                      </span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setActiveTab('Roles & Permissions')}
                      className="px-4 py-3 rounded-md border border-slate-800 bg-[#111216] hover:bg-slate-800/60 hover:border-slate-700 text-left transition-colors flex items-center justify-between cursor-pointer group"
                    >
                      <span className="text-xs sm:text-sm font-semibold text-slate-200 group-hover:text-white leading-tight">
                        Review Roles &amp;<br className="hidden sm:inline" /> Permissions
                      </span>
                      <span className="text-slate-400 group-hover:text-amber-400 transition-colors">
                        →
                      </span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setActiveTab('Project Oversight')}
                      className="px-4 py-3 rounded-md border border-slate-800 bg-[#111216] hover:bg-slate-800/60 hover:border-slate-700 text-left transition-colors flex items-center justify-between cursor-pointer group"
                    >
                      <span className="text-xs sm:text-sm font-semibold text-slate-200 group-hover:text-white">
                        Monitor Projects
                      </span>
                      <span className="text-slate-400 group-hover:text-amber-400 transition-colors">
                        →
                      </span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setActiveTab('Audit Logs')}
                      className="px-4 py-3 rounded-md border border-slate-800 bg-[#111216] hover:bg-slate-800/60 hover:border-slate-700 text-left transition-colors flex items-center justify-between cursor-pointer group"
                    >
                      <span className="text-xs sm:text-sm font-semibold text-slate-200 group-hover:text-white">
                        Review Audit Logs
                      </span>
                      <span className="text-slate-400 group-hover:text-amber-400 transition-colors">
                        →
                      </span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setActiveTab('Regulatory Data Management')}
                      className="px-4 py-3 rounded-md border border-slate-800 bg-[#111216] hover:bg-slate-800/60 hover:border-slate-700 text-left transition-colors flex items-center justify-between cursor-pointer group sm:col-span-1"
                    >
                      <span className="text-xs sm:text-sm font-semibold text-slate-200 group-hover:text-white">
                        Manage Regulatory<br className="hidden sm:inline" /> Sources
                      </span>
                      <span className="text-slate-400 group-hover:text-amber-400 transition-colors">
                        →
                      </span>
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* TAB 2: USER MANAGEMENT matching media_1791982823780_dc3deb23.png & media_1791982833596_f62fc301.png */}
          {activeTab === 'User Management' && (
            <div className="space-y-6 animate-fadeIn text-left">
              {/* Header Titles matching Image 1 */}
              <div>
                <span className="text-[11px] font-mono font-bold tracking-widest text-slate-500 uppercase block mb-1">
                  GLOBAL ADMIN
                </span>
                <h1 className="text-3xl sm:text-4xl font-extrabold tracking-tight text-white">
                  User Management
                </h1>
                <p className="text-xs sm:text-sm text-slate-400 mt-2 font-normal leading-relaxed max-w-4xl">
                  Search and manage authorized platform accounts. The first Admin is company-provisioned; there is no public Admin registration.
                </p>
              </div>

              {/* Role Quick Selector Filter Tabs for Role & Admin Management */}
              <div className="flex flex-wrap items-center gap-2">
                {[
                  { label: 'All Users', role: 'All roles', count: users.length },
                  { label: 'Administrators', role: 'Admin', count: users.filter((u) => (u.role || u.platform_role || '').toUpperCase().includes('ADMIN')).length },
                  { label: 'Compliance Advisors', role: 'Advisor', count: users.filter((u) => (u.role || u.platform_role || '').toUpperCase().includes('ADVISOR')).length },
                  { label: 'Builders', role: 'Builder', count: users.filter((u) => (u.role || u.platform_role || '').toUpperCase().includes('BUILDER')).length },
                ].map((tab) => {
                  const isSelected = selectedRoleFilter === tab.role;
                  return (
                    <button
                      key={tab.role}
                      type="button"
                      onClick={() => setSelectedRoleFilter(tab.role)}
                      className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold cursor-pointer transition-all flex items-center gap-2 ${
                        isSelected
                          ? 'bg-[#e6a13d] text-slate-950 shadow-md font-bold'
                          : 'bg-[#16181d] text-slate-400 hover:text-white border border-slate-800 hover:border-slate-700'
                      }`}
                    >
                      <span>{tab.label}</span>
                      <span
                        className={`text-[10px] px-1.5 py-0.5 rounded-full ${
                          isSelected ? 'bg-slate-950/20 text-slate-900 font-extrabold' : 'bg-slate-800 text-slate-400'
                        }`}
                      >
                        {tab.count}
                      </span>
                    </button>
                  );
                })}
              </div>

              {/* Search & Filter Bar matching Image 1 */}
              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
                <div className="relative flex-1">
                  <Search className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={searchUserQuery}
                    onChange={(e) => setSearchUserQuery(e.target.value)}
                    placeholder="Search users by name or email"
                    className="w-full pl-10 pr-4 py-2.5 rounded-md bg-[#121316] border border-slate-800 text-xs sm:text-sm text-slate-200 placeholder-slate-500 focus:outline-none focus:border-amber-500/80 transition-colors"
                  />
                </div>

                <div className="relative">
                  <select
                    value={selectedRoleFilter}
                    onChange={(e) => setSelectedRoleFilter(e.target.value)}
                    className="w-full sm:w-auto px-4 py-2.5 rounded-md bg-[#121316] border border-slate-800 text-xs sm:text-sm text-slate-200 focus:outline-none focus:border-amber-500/80 appearance-none pr-9 cursor-pointer transition-colors"
                  >
                    <option value="All roles">All roles</option>
                    <option value="Builder">Builder</option>
                    <option value="Advisor">Advisor</option>
                    <option value="Admin">Admin</option>
                  </select>
                  <ChevronDown className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                </div>

                <div className="relative">
                  <select
                    value={selectedStatusFilter}
                    onChange={(e) => setSelectedStatusFilter(e.target.value)}
                    className="w-full sm:w-auto px-4 py-2.5 rounded-md bg-[#121316] border border-slate-800 text-xs sm:text-sm text-slate-200 focus:outline-none focus:border-amber-500/80 appearance-none pr-9 cursor-pointer transition-colors"
                  >
                    <option value="All statuses">All statuses</option>
                    <option value="Active">Active</option>
                    <option value="Inactive">Inactive</option>
                  </select>
                  <ChevronDown className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                </div>

                {/* DEF-35: Provision Administrator Action Button */}
                <button
                  type="button"
                  onClick={() => setIsProvisionAdminModalOpen(true)}
                  className="px-4 py-2.5 rounded-md bg-[#e6a13d] hover:bg-[#d8932f] text-slate-950 font-bold text-xs sm:text-sm flex items-center justify-center gap-2 cursor-pointer transition-colors shadow-md whitespace-nowrap shrink-0"
                >
                  <Plus className="w-4 h-4" />
                  <span>Provision Administrator</span>
                </button>
              </div>

              {/* Status Banner matching Image 1 */}
              {showStatusRecordedBanner && (
                <div className="bg-[#0c2417] border border-emerald-800/60 rounded-xl p-3 sm:p-3.5 flex items-center gap-3 shadow-md">
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-emerald-950/80 text-emerald-400 border border-emerald-700/50 shrink-0">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
                    <span>Recorded</span>
                  </span>
                  <span className="text-xs sm:text-sm font-medium text-emerald-300/90">
                    Account status updated and recorded in the audit log.
                  </span>
                </div>
              )}

              {/* Users Table matching Images 1 & 2 */}
              <div className="rounded-2xl border border-slate-800/90 bg-[#131519] shadow-lg overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs sm:text-sm border-collapse min-w-[780px]">
                    <thead>
                      <tr className="border-b border-slate-800/80 text-[10px] font-mono font-bold uppercase tracking-wider text-slate-500">
                        <th className="py-3 px-4">USER</th>
                        <th className="py-3 px-4">EMAIL</th>
                        <th className="py-3 px-4">ASSIGNED ROLE</th>
                        <th className="py-3 px-4">ACCOUNT STATUS</th>
                        <th className="py-3 px-4">REGISTRATION DATE</th>
                        <th className="py-3 px-4">LAST LOGIN</th>
                        <th className="py-3 px-4 text-right">ACTIONS</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/60 font-medium">
                      {filteredUsers.length === 0 ? (
                        <tr>
                          <td colSpan={7} className="py-8 text-center text-slate-500 text-sm">
                            No registered platform users found. Registered user accounts will appear here.
                          </td>
                        </tr>
                      ) : (
                        filteredUsers.map((user) => (
                        <tr key={user.id} className="hover:bg-slate-800/20 transition-colors">
                          <td className="py-4 px-4 font-bold text-white text-sm">
                            {user.name}
                          </td>
                          <td className="py-4 px-4 text-slate-400 font-medium text-xs sm:text-sm">
                            {user.email}
                          </td>
                          <td className="py-4 px-4 text-slate-300 font-medium text-xs sm:text-sm">
                            {user.role}
                          </td>
                          <td className="py-4 px-4">
                            {user.status === 'Active' ? (
                              <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-[#12281b] border border-emerald-800/50 text-emerald-400">
                                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
                                <span>Active</span>
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-[#2a1414] border border-rose-800/50 text-rose-400">
                                <span className="w-1.5 h-1.5 rounded-full bg-rose-500" />
                                <span>Inactive</span>
                              </span>
                            )}
                          </td>
                          <td className="py-4 px-4 text-slate-400 font-mono text-xs">
                            {user.registered}
                          </td>
                          <td className="py-4 px-4 text-slate-300 text-xs sm:text-sm">
                            {user.lastLogin}
                          </td>
                          <td className="py-4 px-4 text-right">
                            <div className="flex items-center justify-end gap-3">
                              <button
                                type="button"
                                onClick={() => {
                                  setChangingRoleUser(user);
                                  setSelectedNewRole((user.role || 'BUILDER').toUpperCase());
                                }}
                                className="text-xs sm:text-sm font-semibold text-amber-400 hover:text-amber-300 transition-colors cursor-pointer"
                              >
                                Change Role
                              </button>
                              <button
                                type="button"
                                onClick={() => setSelectedUserForDetails(user)}
                                className="text-xs sm:text-sm font-semibold text-slate-300 hover:text-white transition-colors cursor-pointer"
                              >
                                View Details
                              </button>
                              {user.status === 'Active' ? (
                                <button
                                  type="button"
                                  onClick={() => setDeactivatingUser(user)}
                                  className="px-3.5 py-1.5 rounded-md border border-rose-800/80 bg-rose-950/30 hover:bg-rose-900/40 text-rose-300 text-xs font-semibold cursor-pointer transition-colors"
                                >
                                  Deactivate
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => {
                                    handleToggleStatus(user.id);
                                    showToast(`Account activated for ${user.name}`);
                                  }}
                                  className="px-3.5 py-1.5 rounded-md border border-slate-700 bg-slate-800/80 hover:bg-slate-700 text-slate-200 text-xs font-semibold cursor-pointer transition-colors"
                                >
                                  Activate
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))
                    )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* TAB 3: ROLES & PERMISSIONS matching media_1791983409533_20735f7a.png */}
          {activeTab === 'Roles & Permissions' && (
            <div className="space-y-6 animate-fadeIn text-left">
              {/* Header Titles matching Image 1 */}
              <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-4">
                <div>
                  <span className="text-[11px] font-mono font-bold tracking-widest text-slate-500 uppercase block mb-1">
                    LEAST-PRIVILEGE ACCESS
                  </span>
                  <h1 className="text-3xl sm:text-4xl font-extrabold tracking-tight text-white">
                    Roles &amp; Permissions
                  </h1>
                  <p className="text-xs sm:text-sm text-slate-400 mt-2 font-normal leading-relaxed max-w-4xl">
                    Platform roles are centrally assigned and administrative changes are audited.
                  </p>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    setSelectedRoleFilter('Admin');
                    setActiveTab('User Management');
                    setIsProvisionAdminModalOpen(true);
                  }}
                  className="px-4 py-2.5 rounded-md bg-[#e6a13d] hover:bg-[#d8932f] text-slate-950 font-bold text-xs sm:text-sm flex items-center justify-center gap-2 cursor-pointer transition-colors shadow-md whitespace-nowrap shrink-0 self-start sm:self-auto"
                >
                  <Plus className="w-4 h-4" />
                  <span>Provision Administrator</span>
                </button>
              </div>

              {/* Roles Table Card matching Image 1 */}
              <div className="rounded-2xl border border-slate-800/90 bg-[#131519] shadow-lg overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs sm:text-sm border-collapse min-w-[780px]">
                    <thead>
                      <tr className="border-b border-slate-800/80 text-[10px] font-mono font-bold uppercase tracking-wider text-slate-500">
                        <th className="py-3 px-4">ROLE</th>
                        <th className="py-3 px-4">PERMITTED ACTIONS</th>
                        <th className="py-3 px-4">ACCESS BOUNDARY</th>
                        <th className="py-3 px-4">STATUS</th>
                        <th className="py-3 px-4 text-right">ADMINISTRATION</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/60 font-medium">
                      {rolesList.length === 0 ? (
                        <tr>
                          <td colSpan={5} className="py-8 text-center text-slate-500 text-sm">
                            No role definitions configured yet. Configured platform roles and permission boundaries will appear here.
                          </td>
                        </tr>
                      ) : (
                        rolesList.map((role) => {
                          const isAdm = (role.name || '').toLowerCase().includes('admin');
                          const isAdv = (role.name || '').toLowerCase().includes('advisor');
                          const targetRoleFilter = isAdm ? 'Admin' : isAdv ? 'Advisor' : 'Builder';
                          const userCount = users.filter((u) => {
                            const r = (u.role || u.platform_role || '').toUpperCase();
                            if (isAdm) return r.includes('ADMIN');
                            if (isAdv) return r.includes('ADVISOR');
                            return r.includes('BUILDER');
                          }).length;

                          return (
                            <tr key={role.id || role.name} className="hover:bg-slate-800/20 transition-colors">
                              <td className="py-4 px-4 font-bold text-white text-sm">
                                <div>{role.name}</div>
                                <span className="text-[11px] text-slate-500 font-mono font-normal">
                                  {userCount} user{userCount !== 1 ? 's' : ''} assigned
                                </span>
                              </td>
                              <td className="py-4 px-4 text-slate-300 font-medium text-xs sm:text-sm">
                                {Array.isArray(role.permittedActions) ? (
                                  <div className="flex flex-wrap gap-1.5">
                                    {role.permittedActions.map((act, i) => (
                                      <span
                                        key={i}
                                        className="px-2 py-0.5 rounded bg-slate-800 text-amber-300 border border-slate-700 font-mono text-[11px]"
                                      >
                                        {act}
                                      </span>
                                    ))}
                                  </div>
                                ) : (
                                  <span>{role.permittedActions}</span>
                                )}
                              </td>
                              <td className="py-4 px-4 text-slate-300 font-medium text-xs sm:text-sm">
                                {role.accessBoundary}
                              </td>
                              <td className="py-4 px-4">
                                <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-[#12281b] border border-emerald-800/50 text-emerald-400">
                                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
                                  <span>{role.status || 'Active definition'}</span>
                                </span>
                              </td>
                              <td className="py-4 px-4 text-right">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setSelectedRoleFilter(targetRoleFilter);
                                    setActiveTab('User Management');
                                  }}
                                  className="px-3 py-1.5 rounded-lg border border-slate-700 bg-[#16181d] hover:bg-slate-800 hover:border-amber-500/50 text-amber-400 text-xs font-semibold cursor-pointer transition-colors whitespace-nowrap"
                                >
                                  Manage {isAdm ? 'Admins' : isAdv ? 'Advisors' : 'Builders'} ({userCount}) →
                                </button>
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>

                {/* Bottom Box: ADMIN ACCESS BOUNDARY matching Image 1 */}
                <div className="bg-[#241a10] border-t border-amber-800/50 p-4 sm:p-5 text-left">
                  <span className="text-[10px] font-mono font-bold tracking-widest text-[#d59336] uppercase block mb-1">
                    ADMIN ACCESS BOUNDARY
                  </span>
                  <p className="text-xs sm:text-sm text-[#dec29c] font-normal leading-relaxed">
                    Global administration does not automatically grant unrestricted access to confidential project documents, Builder decisions, or advisor submissions.
                  </p>
                </div>
              </div>
            </div>
          )}

          {/* TAB 4: PROJECT OVERSIGHT matching media_1791983426855_311d8b4d.png */}
          {activeTab === 'Project Oversight' && (
            <div className="space-y-6 animate-fadeIn text-left">
              {/* Header Titles matching Image 2 */}
              <div>
                <span className="text-[11px] font-mono font-bold tracking-widest text-slate-500 uppercase block mb-1">
                  PLATFORM METADATA
                </span>
                <h1 className="text-3xl sm:text-4xl font-extrabold tracking-tight text-white">
                  Project Oversight
                </h1>
                <p className="text-xs sm:text-sm text-slate-400 mt-2 font-normal leading-relaxed max-w-4xl">
                  Monitor project status and access metadata without changing Builder decisions or advisor advice.
                </p>
              </div>

              {/* Search & Filter Bar matching Image 2 */}
              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
                <div className="relative flex-1">
                  <Search className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={projectSearchQuery}
                    onChange={(e) => setProjectSearchQuery(e.target.value)}
                    placeholder="Search projects"
                    className="w-full pl-10 pr-4 py-2.5 rounded-md bg-[#121316] border border-slate-800 text-xs sm:text-sm text-slate-200 placeholder-slate-500 focus:outline-none focus:border-amber-500/80 transition-colors"
                  />
                </div>

                <div className="relative">
                  <select
                    value={projectStatusFilter}
                    onChange={(e) => setProjectStatusFilter(e.target.value)}
                    className="w-full sm:w-auto px-4 py-2.5 rounded-md bg-[#121316] border border-slate-800 text-xs sm:text-sm text-slate-200 focus:outline-none focus:border-amber-500/80 appearance-none pr-9 cursor-pointer transition-colors"
                  >
                    <option value="All statuses">All statuses</option>
                    <option value="Active">Active</option>
                    <option value="In Progress">In Progress</option>
                    <option value="Under Review">Under Review</option>
                    <option value="Draft">Draft</option>
                    <option value="Disabled">Disabled</option>
                  </select>
                  <ChevronDown className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                </div>
              </div>

              {/* Projects Table matching Image 2 */}
              <div className="rounded-2xl border border-slate-800/90 bg-[#131519] shadow-lg overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs sm:text-sm border-collapse min-w-[850px]">
                    <thead>
                      <tr className="border-b border-slate-800/80 text-[10px] font-mono font-bold uppercase tracking-wider text-slate-500">
                        <th className="py-3 px-4">PROJECT</th>
                        <th className="py-3 px-4">OWNER</th>
                        <th className="py-3 px-4">STATUS</th>
                        <th className="py-3 px-4">ASSIGNED ADVISORS</th>
                        <th className="py-3 px-4">CREATION DATE</th>
                        <th className="py-3 px-4">LAST ACTIVITY</th>
                        <th className="py-3 px-4">READINESS</th>
                        <th className="py-3 px-4 text-right"></th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/60 font-medium">
                      {filteredProjects.length === 0 ? (
                        <tr>
                          <td colSpan={7} className="py-8 text-center text-slate-500 text-sm">
                            No projects found. Projects created on the platform will appear here.
                          </td>
                        </tr>
                      ) : (
                        filteredProjects.map((proj) => (
                        <tr key={proj.id} className="hover:bg-slate-800/20 transition-colors">
                          <td className="py-4 px-4">
                            <div className="font-bold text-white text-sm">
                              {proj.name}
                            </div>
                            <div className="text-xs font-mono text-slate-500 mt-0.5">
                              {proj.id}
                            </div>
                          </td>
                          <td className="py-4 px-4 text-slate-300 font-medium text-xs sm:text-sm">
                            {proj.owner}
                          </td>
                          <td className="py-4 px-4">
                            <span className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-semibold border ${proj.statusColor}`}>
                              <span className={`w-1.5 h-1.5 rounded-full ${proj.dotColor}`} />
                              <span>{proj.status}</span>
                            </span>
                          </td>
                          <td className="py-4 px-4 text-slate-300 text-xs sm:text-sm">
                            {proj.assignedAdvisors}
                          </td>
                          <td className="py-4 px-4 text-slate-400 font-mono text-xs">
                            {proj.creationDate}
                          </td>
                          <td className="py-4 px-4 text-slate-400 font-mono text-xs">
                            {proj.lastActivity}
                          </td>
                          <td className="py-4 px-4 text-slate-300 text-xs sm:text-sm">
                            {proj.readiness}
                          </td>
                          <td className="py-4 px-4 text-right">
                            <div className="flex items-center justify-end gap-3">
                              <button
                                type="button"
                                onClick={() => setSelectedProjectOverview(proj)}
                                className="text-xs sm:text-sm font-semibold text-slate-300 hover:text-white transition-colors cursor-pointer"
                              >
                                View overview
                              </button>
                              {proj.rawStatus === 'DISABLED' || proj.status === 'Disabled' ? (
                                <button
                                  type="button"
                                  onClick={() => handleConfirmActivateProject(proj)}
                                  className="px-3 py-1 rounded-md border border-emerald-800/80 bg-emerald-950/40 hover:bg-emerald-900/50 text-emerald-300 text-xs font-semibold cursor-pointer transition-colors"
                                >
                                  Enable Project
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => setDisablingProject(proj)}
                                  className="px-3 py-1 rounded-md border border-rose-800/80 bg-rose-950/30 hover:bg-rose-900/40 text-rose-300 text-xs font-semibold cursor-pointer transition-colors"
                                >
                                  Disable Project
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))
                    )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* TAB 5: ADVISOR INVITATIONS matching media_1791998978622_11428009.png */}
          {activeTab === 'Advisor Invitations' && (
            <div className="space-y-6 animate-fadeIn text-left">
              <div>
                <span className="text-[11px] font-mono font-medium tracking-widest text-slate-500 uppercase block mb-1">
                  ADMIN MONITORING
                </span>
                <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-white">
                  Advisor Invitations
                </h1>
                <p className="text-xs sm:text-sm text-slate-400 mt-2 font-normal max-w-3xl leading-relaxed">
                  Builders remain responsible for invitations and the two-advisor limit. Admin monitoring cannot silently accept or bypass access controls.
                </p>
              </div>

              {/* Status Filter Dropdown matching screenshot */}
              <div>
                <div className="relative inline-block w-44 sm:w-48">
                  <select
                    value={advisorInvitationStatusFilter}
                    onChange={(e) => setAdvisorInvitationStatusFilter(e.target.value)}
                    className="w-full appearance-none bg-[#111317] border border-slate-700/80 rounded-md px-3.5 py-2 pr-9 text-xs sm:text-sm text-slate-200 focus:outline-none focus:border-amber-500/80 cursor-pointer shadow-sm"
                  >
                    <option value="All statuses">All statuses</option>
                    <option value="Accepted">Accepted</option>
                    <option value="Pending">Pending</option>
                    <option value="Revoked">Revoked</option>
                    <option value="Declined">Declined</option>
                  </select>
                  <ChevronDown className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                </div>
              </div>

              {/* Advisor Invitations Table matching screenshot */}
              <div className="rounded-xl border border-slate-800/80 bg-[#111317] overflow-hidden shadow-lg">
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-800/80 bg-transparent text-[10px] sm:text-[11px] font-mono font-medium tracking-wider text-slate-500 uppercase">
                        <th className="py-3.5 px-6 font-semibold">PROJECT</th>
                        <th className="py-3.5 px-6 font-semibold">INVITING BUILDER</th>
                        <th className="py-3.5 px-6 font-semibold">INVITED ADVISOR</th>
                        <th className="py-3.5 px-6 font-semibold">EXPERTISE</th>
                        <th className="py-3.5 px-6 font-semibold">INVITATION DATE</th>
                        <th className="py-3.5 px-6 font-semibold">STATUS</th>
                        <th className="py-3.5 px-6 font-semibold">ACCESS STATUS</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/60 text-xs sm:text-sm">
                      {filteredAdvisorInvitations.map((inv) => (
                        <tr key={inv.id} className="hover:bg-slate-800/20 transition-colors">
                          <td className="py-4 px-6 font-bold text-white whitespace-nowrap">
                            {inv.project}
                          </td>
                          <td className="py-4 px-6 text-slate-300 whitespace-nowrap">
                            {inv.invitingBuilder}
                          </td>
                          <td className="py-4 px-6 text-slate-300 whitespace-nowrap">
                            {inv.invitedAdvisor}
                          </td>
                          <td className="py-4 px-6 text-slate-400 whitespace-nowrap">
                            {inv.expertise}
                          </td>
                          <td className="py-4 px-6 text-slate-400 whitespace-nowrap">
                            {inv.invitationDate}
                          </td>
                          <td className="py-4 px-6 whitespace-nowrap">
                            <span className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-medium border ${inv.statusBadgeClass}`}>
                              <span className={`w-1.5 h-1.5 rounded-full ${inv.statusDotClass}`} />
                              {inv.status}
                            </span>
                          </td>
                          <td className={`py-4 px-6 whitespace-nowrap ${inv.accessStatus === 'Active' ? 'text-slate-300' : 'text-slate-400'}`}>
                            {inv.accessStatus}
                          </td>
                        </tr>
                      ))}
                      {filteredAdvisorInvitations.length === 0 && (
                        <tr>
                          <td colSpan="7" className="py-8 px-6 text-center text-slate-500 font-mono text-xs">
                            No advisor invitations match the selected status filter.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* TAB 6: REGULATORY DATA MANAGEMENT matching Images 1, 2, & 3 */}
          {activeTab === 'Regulatory Data Management' && (
            <div className="space-y-6 animate-fadeIn text-left">
              <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-4">
                <div>
                  <span className="text-[11px] font-mono font-medium tracking-widest text-slate-500 uppercase block mb-1">
                    SOURCE PROVENANCE
                  </span>
                  <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-white">
                    Regulatory Data Management
                  </h1>
                  <p className="text-xs sm:text-sm text-slate-400 mt-2 font-normal max-w-3xl leading-relaxed">
                    Manage source metadata and validation workflows without representing unverified information as officially validated.
                  </p>
                </div>
                <div className="flex items-center gap-2 self-start sm:self-auto shrink-0">
                  <button
                    type="button"
                    onClick={fetchAdminRegulatorySources}
                    disabled={regulatorySourcesLoading}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md border border-slate-700 bg-slate-900 hover:bg-slate-800 text-slate-200 font-semibold text-xs transition-colors cursor-pointer disabled:opacity-50"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${regulatorySourcesLoading ? 'animate-spin' : ''}`} />
                    <span>Refresh</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setIsAddSourceModalOpen(true)}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-[#f59e0b] hover:bg-amber-400 text-black font-semibold text-xs sm:text-sm transition-colors cursor-pointer shadow-sm"
                  >
                    <Plus className="w-4 h-4 stroke-[2.5]" />
                    <span>Add Source</span>
                  </button>
                </div>
              </div>

              {regulatorySourcesError && (
                <div className="rounded-xl border border-rose-500/40 bg-rose-950/30 px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs text-rose-300">
                  <span className="font-semibold">{regulatorySourcesError}</span>
                  <button
                    type="button"
                    onClick={fetchAdminRegulatorySources}
                    className="px-3 py-1 rounded bg-rose-600 hover:bg-rose-500 text-white font-bold cursor-pointer"
                  >
                    Retry
                  </button>
                </div>
              )}

              {/* Horizontally scrollable sources table matching Image 1 & 2 */}
              <div className="rounded-xl border border-slate-800/80 bg-[#111317] overflow-hidden shadow-lg">
                <div className="overflow-x-auto admin-table-scrollbar">
                  <table className="w-full text-left border-collapse min-w-[1300px]">
                    <thead>
                      <tr className="border-b border-slate-800/80 bg-transparent text-[10px] sm:text-[11px] font-mono font-medium tracking-wider text-slate-500 uppercase">
                        <th className="py-3.5 px-6 font-semibold min-w-[280px]">SOURCE / DOCUMENT</th>
                        <th className="py-3.5 px-6 font-semibold min-w-[110px]">AUTHORITY</th>
                        <th className="py-3.5 px-6 font-semibold min-w-[140px]">JURISDICTION</th>
                        <th className="py-3.5 px-6 font-semibold min-w-[120px]">PUBLICATION</th>
                        <th className="py-3.5 px-6 font-semibold min-w-[160px]">VERSION</th>
                        <th className="py-3.5 px-6 font-semibold min-w-[260px]">TOPIC</th>
                        <th className="py-3.5 px-6 font-semibold min-w-[160px]">VALIDATION</th>
                        <th className="py-3.5 px-6 font-semibold min-w-[120px]">LAST UPDATED</th>
                        <th className="py-3.5 px-6 font-semibold min-w-[110px]"></th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/60 text-xs sm:text-sm">
                      {regulatorySources.length === 0 ? (
                        <tr>
                          <td colSpan={9} className="py-8 text-center text-slate-500 text-sm">
                            No regulatory sources added yet. Use "Add Regulatory Source" to register supervisory rulebooks.
                          </td>
                        </tr>
                      ) : (
                        regulatorySources.map((src) => (
                        <tr key={src.id} className="hover:bg-slate-800/20 transition-colors">
                          <td className="py-4 px-6">
                            <p className="font-bold text-white whitespace-nowrap">{src.title}</p>
                            <p className="text-[11px] text-slate-400 font-mono mt-0.5 whitespace-nowrap">
                              {src.applicability}
                            </p>
                            {(src.documentName || src.hasStoredDocument) && (
                              <button
                                type="button"
                                onClick={async (e) => {
                                  e.stopPropagation();
                                  if (src.hasStoredDocument) {
                                    try {
                                      await openRegulatorySourceDocument(src.id, false, src.documentName || 'regulatory-source.pdf');
                                    } catch (err) {
                                      showToast(err?.message || 'Unable to open stored document');
                                    }
                                  } else if (src.officialUrl) {
                                    window.open(src.officialUrl, '_blank', 'noopener,noreferrer');
                                  } else {
                                    setInspectingSource(src);
                                  }
                                }}
                                className="text-[10px] text-amber-400 hover:text-amber-300 font-mono mt-0.5 flex items-center gap-1 cursor-pointer transition-colors"
                                title={src.hasStoredDocument ? 'Open stored PDF document' : 'Open official rulebook link'}
                              >
                                <span>📄</span>
                                <span className="underline underline-offset-2">{src.documentName || 'source-document.pdf'}</span>
                              </button>
                            )}
                          </td>
                          <td className="py-4 px-6 text-slate-300 whitespace-nowrap">
                            {src.authority}
                          </td>
                          <td className="py-4 px-6 text-slate-300 whitespace-nowrap">
                            {src.jurisdiction}
                          </td>
                          <td className="py-4 px-6 text-slate-300 whitespace-nowrap font-sans">
                            {src.publication}
                          </td>
                          <td className="py-4 px-6 text-slate-300 whitespace-nowrap">
                            {src.version}
                          </td>
                          <td className="py-4 px-6 text-slate-300 whitespace-nowrap">
                            {src.topic}
                          </td>
                          <td className="py-4 px-6 whitespace-nowrap">
                            <span className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-medium border ${src.statusBadgeClass}`}>
                              <span className={`w-1.5 h-1.5 rounded-full ${src.statusDotClass}`} />
                              {src.status}
                            </span>
                          </td>
                          <td className="py-4 px-6 text-slate-300 whitespace-nowrap font-sans">
                            {src.lastUpdated}
                          </td>
                          <td className="py-4 px-6 text-right whitespace-nowrap">
                            <div className="flex items-center justify-end gap-2">
                              <button
                                type="button"
                                onClick={() => setInspectingSource(src)}
                                className="text-slate-300 hover:text-white font-medium text-xs sm:text-sm transition-colors cursor-pointer px-2.5 py-1 rounded bg-slate-800/60 hover:bg-slate-700/80 border border-slate-700/60"
                              >
                                View Source
                              </button>
                              {src.status !== 'Approved' && (
                                <button
                                  type="button"
                                  onClick={() => handleUpdateSourceStatus(src.id, 'Approved')}
                                  title="Approve source for platform compliance rules"
                                  className="text-emerald-400 hover:text-emerald-300 font-semibold text-xs px-2 py-1 rounded bg-emerald-950/40 hover:bg-emerald-900/50 border border-emerald-800/60 cursor-pointer"
                                >
                                  Approve
                                </button>
                              )}
                              {src.status !== 'Changes Requested' && (
                                <button
                                  type="button"
                                  onClick={() => handleUpdateSourceStatus(src.id, 'Changes Requested')}
                                  title="Request changes on source"
                                  className="text-blue-400 hover:text-blue-300 font-semibold text-xs px-2 py-1 rounded bg-blue-950/40 hover:bg-blue-900/50 border border-blue-800/60 cursor-pointer"
                                >
                                  Request Changes
                                </button>
                              )}
                              {src.status !== 'Rejected' && (
                                <button
                                  type="button"
                                  onClick={() => handleUpdateSourceStatus(src.id, 'Rejected')}
                                  title="Reject source"
                                  className="text-rose-400 hover:text-rose-300 font-semibold text-xs px-2 py-1 rounded bg-rose-950/40 hover:bg-rose-900/50 border border-rose-800/60 cursor-pointer"
                                >
                                  Reject
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))
                    )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* TAB 7: AUDIT LOGS matching Image 4 (media_1791999494451_b654a5f6.png) */}
          {activeTab === 'Audit Logs' && (
            <div className="space-y-6 animate-fadeIn text-left">
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                <div>
                  <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-white">
                    Audit Logs
                  </h1>
                  <div className="flex flex-wrap items-center gap-2 mt-2">
                    <p className="text-xs sm:text-sm text-slate-400 font-normal leading-relaxed">
                      Authorized platform audit events cannot be edited or deleted through the Admin interface.
                    </p>
                    {adminApiAuthError && (
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-medium bg-amber-950/60 text-amber-300 border border-amber-800/60">
                        <span className="w-1.5 h-1.5 rounded-full bg-amber-400"></span>
                        Local Session Events (Backend stream requires admin authentication 401)
                      </span>
                    )}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    fetchAdminAuditLogsData();
                    showToast('Audit logs refreshed');
                  }}
                  className="self-start sm:self-auto px-3.5 py-2 rounded-lg border border-slate-700 bg-slate-800/80 hover:bg-slate-700 text-slate-200 text-xs font-semibold flex items-center gap-2 transition-colors cursor-pointer shadow-sm active:scale-95"
                >
                  <RefreshCw className="w-3.5 h-3.5 text-amber-400" />
                  <span>Refresh Logs</span>
                </button>
              </div>

              {/* Filter controls row matching Image 4 */}
              <div className="flex flex-wrap items-center gap-3">
                {/* Search Input */}
                <div className="relative flex-1 min-w-[220px] max-w-sm">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={auditLogSearchQuery}
                    onChange={(e) => setAuditLogSearchQuery(e.target.value)}
                    placeholder="Filter by user or action"
                    className="w-full bg-[#111317] border border-slate-700/80 rounded-md pl-9 pr-4 py-2 text-xs sm:text-sm text-slate-200 placeholder-slate-500 focus:outline-none focus:border-amber-500/80 shadow-sm"
                  />
                </div>

                {/* Date Input */}
                <div className="relative w-36 sm:w-44">
                  <input
                    type="text"
                    value={auditLogDateFilter}
                    onChange={(e) => setAuditLogDateFilter(e.target.value)}
                    placeholder="dd-mm-yyyy"
                    className="w-full bg-[#111317] border border-slate-700/80 rounded-md px-3.5 py-2 pr-9 text-xs sm:text-sm text-slate-200 placeholder-slate-500 focus:outline-none focus:border-amber-500/80 shadow-sm"
                  />
                  <Calendar className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                </div>

                {/* Action Type Dropdown */}
                <div className="relative w-44 sm:w-48">
                  <select
                    value={auditLogActionTypeFilter}
                    onChange={(e) => setAuditLogActionTypeFilter(e.target.value)}
                    className="w-full appearance-none bg-[#111317] border border-slate-700/80 rounded-md px-3.5 py-2 pr-9 text-xs sm:text-sm text-slate-200 focus:outline-none focus:border-amber-500/80 cursor-pointer shadow-sm"
                  >
                    <option value="All action types">All action types</option>
                    <option value="Account deactivated">Account deactivated</option>
                    <option value="Login failure">Login failure</option>
                    <option value="Role changed">Role changed</option>
                    <option value="Invitation created">Invitation created</option>
                    <option value="Source metadata updated">Source metadata updated</option>
                  </select>
                  <ChevronDown className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                </div>

                {/* Result Dropdown */}
                <div className="relative w-36 sm:w-40">
                  <select
                    value={auditLogResultFilter}
                    onChange={(e) => setAuditLogResultFilter(e.target.value)}
                    className="w-full appearance-none bg-[#111317] border border-slate-700/80 rounded-md px-3.5 py-2 pr-9 text-xs sm:text-sm text-slate-200 focus:outline-none focus:border-amber-500/80 cursor-pointer shadow-sm"
                  >
                    <option value="All results">All results</option>
                    <option value="Success">Success</option>
                    <option value="Blocked">Blocked</option>
                  </select>
                  <ChevronDown className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                </div>
              </div>

              {/* Audit Logs Table matching Image 4 */}
              <div className="rounded-xl border border-slate-800/80 bg-[#111317] overflow-hidden shadow-lg">
                <div className="overflow-x-auto admin-table-scrollbar">
                  <table className="w-full text-left border-collapse min-w-[1100px]">
                    <thead>
                      <tr className="border-b border-slate-800/80 bg-transparent text-[10px] sm:text-[11px] font-mono font-medium tracking-wider text-slate-500 uppercase">
                        <th className="py-3.5 px-6 font-semibold whitespace-nowrap min-w-[160px]">TIMESTAMP</th>
                        <th className="py-3.5 px-6 font-semibold whitespace-nowrap min-w-[140px]">USER</th>
                        <th className="py-3.5 px-6 font-semibold whitespace-nowrap min-w-[180px]">ACTION</th>
                        <th className="py-3.5 px-6 font-semibold whitespace-nowrap min-w-[180px]">AFFECTED RESOURCE</th>
                        <th className="py-3.5 px-6 font-semibold whitespace-nowrap min-w-[140px]">EVENT CATEGORY</th>
                        <th className="py-3.5 px-6 font-semibold whitespace-nowrap min-w-[120px]">RESULT</th>
                        <th className="py-3.5 px-6 font-semibold whitespace-nowrap min-w-[280px]">RELEVANT DETAILS</th>
                        <th className="py-3.5 px-6 font-semibold whitespace-nowrap min-w-[100px]"></th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/60 text-xs sm:text-sm">
                      {filteredAuditLogs.map((log) => (
                        <tr key={log.id} className="hover:bg-slate-800/20 transition-colors">
                          <td className="py-4 px-6 text-slate-400 whitespace-nowrap font-mono text-xs">
                            {log.timestamp}
                          </td>
                          <td className="py-4 px-6 font-bold text-white whitespace-nowrap">
                            {log.user}
                          </td>
                          <td className="py-4 px-6 text-slate-300 whitespace-nowrap">
                            {log.action}
                          </td>
                          <td className="py-4 px-6 text-slate-300 whitespace-nowrap">
                            {log.affectedResource}
                          </td>
                          <td className="py-4 px-6 text-slate-400 whitespace-nowrap">
                            {log.eventCategory}
                          </td>
                          <td className="py-4 px-6 whitespace-nowrap">
                            <span className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-medium border ${log.resultBadgeClass}`}>
                              <span className={`w-1.5 h-1.5 rounded-full ${log.resultDotClass}`} />
                              {log.result}
                            </span>
                          </td>
                          <td className="py-4 px-6 text-slate-300 whitespace-nowrap max-w-xs truncate">
                            {log.relevantDetails}
                          </td>
                          <td className="py-4 px-6 text-right whitespace-nowrap">
                            <button
                              type="button"
                              onClick={() => setSelectedAuditEvent(log)}
                              className="text-slate-300 hover:text-white font-medium text-xs sm:text-sm transition-colors cursor-pointer"
                            >
                              View Event
                            </button>
                          </td>
                        </tr>
                      ))}
                      {filteredAuditLogs.length === 0 && (
                        <tr>
                          <td colSpan="8" className="py-8 px-6 text-center text-slate-500 font-mono text-xs">
                            No audit log entries match the selected filters.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* TAB 8: PLATFORM HEALTH matching Images 2 & 3 (media_1792000007744_803651b7.png & media_1792000017200_afe0267c.png) */}
          {activeTab === 'Platform Health' && (
            <div className="space-y-6 animate-fadeIn text-left">
              {/* Header */}
              <div>
                <span className="text-[11px] font-mono font-medium tracking-widest text-slate-500 uppercase block mb-1">
                  INFRASTRUCTURE TELEMETRY
                </span>
                <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-white">
                  Platform Health &amp; Security
                </h1>
                <p className="text-xs sm:text-sm text-slate-400 mt-2 font-normal max-w-3xl leading-relaxed">
                  Live platform infrastructure monitoring, system health, and security telemetry.
                </p>
              </div>

              {/* 6 Metric Cards matching Image 2 */}
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
                {/* 1. Platform Services */}
                <div className="rounded-xl border border-slate-800/80 bg-[#16181d] p-5 shadow-lg">
                  <span className="text-xs font-medium text-slate-400 block">
                    Platform Services
                  </span>
                  <p className="text-2xl sm:text-3xl font-mono text-white mt-3 mb-1">
                    {platformServices.length > 0 ? 'Operational' : '--'}
                  </p>
                  <span className="text-xs text-slate-500 block">
                    {platformServices.length > 0 ? `${platformServices.length} active services` : 'Awaiting telemetry feed'}
                  </span>
                </div>

                {/* 2. Authentication Failures */}
                <div className="rounded-xl border border-slate-800/80 bg-[#16181d] p-5 shadow-lg">
                  <span className="text-xs font-medium text-slate-400 block">
                    Authentication Failures
                  </span>
                  <p className="text-2xl sm:text-3xl font-mono font-bold text-white mt-3 mb-1">
                    00
                  </p>
                  <span className="text-xs text-slate-500 block">
                    Last 24 hours
                  </span>
                </div>

                {/* 3. Suspicious Alerts */}
                <div className="rounded-xl border border-slate-800/80 bg-[#16181d] p-5 shadow-lg">
                  <span className="text-xs font-medium text-slate-400 block">
                    Suspicious Alerts
                  </span>
                  <p className="text-2xl sm:text-3xl font-mono font-bold text-white mt-3 mb-1">
                    00
                  </p>
                  <span className="text-xs text-slate-500 block">
                    No active alerts
                  </span>
                </div>

                {/* 4. Active Sessions */}
                <div className="rounded-xl border border-slate-800/80 bg-[#16181d] p-5 shadow-lg">
                  <span className="text-xs font-medium text-slate-400 block">
                    Active Sessions
                  </span>
                  <p className="text-2xl sm:text-3xl font-mono font-bold text-white mt-3 mb-1">
                    {users.filter((u) => u.status === 'Active').length > 0
                      ? String(users.filter((u) => u.status === 'Active').length).padStart(2, '0')
                      : '00'}
                  </p>
                  <span className="text-xs text-slate-500 block">
                    {users.filter((u) => u.status === 'Active').length > 0
                      ? `${users.filter((u) => u.status === 'Active').length} active administrator session`
                      : 'No active sessions'}
                  </span>
                </div>

                {/* 5. System Errors */}
                <div className="rounded-xl border border-slate-800/80 bg-[#16181d] p-5 shadow-lg">
                  <span className="text-xs font-medium text-slate-400 block">
                    System Errors
                  </span>
                  <p className="text-2xl sm:text-3xl font-mono font-bold text-white mt-3 mb-1">
                    00
                  </p>
                  <span className="text-xs text-slate-500 block">
                    No critical outages
                  </span>
                </div>

                {/* 6. Security Events */}
                <div className="rounded-xl border border-slate-800/80 bg-[#16181d] p-5 shadow-lg">
                  <span className="text-xs font-medium text-slate-400 block">
                    Security Events
                  </span>
                  <p className="text-2xl sm:text-3xl font-mono font-bold text-white mt-3 mb-1">
                    00
                  </p>
                  <span className="text-xs text-slate-500 block">
                    No recorded events
                  </span>
                </div>
              </div>

              {/* 4 Bottom Cards matching Images 2 & 3 */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 pt-2">
                {/* 1. Service Status */}
                <div className="rounded-2xl border border-slate-800/90 bg-[#16181d] p-6 shadow-lg">
                  <h2 className="text-base sm:text-lg font-bold tracking-tight text-white pb-4 border-b border-slate-800/80 mb-4">
                    Service Status
                  </h2>
                  <div className="divide-y divide-slate-800/60">
                    {platformServices.length === 0 ? (
                      <div className="py-6 text-center text-xs text-slate-500 font-medium">
                        No platform service telemetry connected yet. Service health metrics will appear here once infrastructure monitoring is connected.
                      </div>
                    ) : (
                      platformServices.map((svc, idx) => (
                        <div key={idx} className="flex items-center gap-6 py-3.5 first:pt-0 last:pb-0">
                          <span className="font-mono text-xs font-bold text-amber-400 w-16 uppercase tracking-wider shrink-0">
                            {svc.tag}
                          </span>
                          <span className="text-xs sm:text-sm text-slate-200 font-medium">
                            {svc.status}
                          </span>
                        </div>
                      ))
                    )}
                  </div>
                </div>

                {/* 2. Recent Authentication Failures */}
                <div className="rounded-2xl border border-slate-800/90 bg-[#16181d] p-6 shadow-lg">
                  <h2 className="text-base sm:text-lg font-bold tracking-tight text-white pb-4 border-b border-slate-800/80 mb-4">
                    Recent Authentication Failures
                  </h2>
                  <div className="divide-y divide-slate-800/60">
                    <div className="py-4 text-center text-xs text-slate-500 font-medium">
                      No authentication failures recorded.
                    </div>
                  </div>
                </div>

                {/* 3. Session & Access Events */}
                <div className="rounded-2xl border border-slate-800/90 bg-[#16181d] p-6 shadow-lg">
                  <h2 className="text-base sm:text-lg font-bold tracking-tight text-white pb-4 border-b border-slate-800/80 mb-4">
                    Session &amp; Access Events
                  </h2>
                  <div className="divide-y divide-slate-800/60">
                    <div className="py-4 text-center text-xs text-slate-500 font-medium">
                      No session access events recorded.
                    </div>
                  </div>
                </div>

                {/* 4. Security Event History */}
                <div className="rounded-2xl border border-slate-800/90 bg-[#16181d] p-6 shadow-lg">
                  <h2 className="text-base sm:text-lg font-bold tracking-tight text-white pb-4 border-b border-slate-800/80 mb-4">
                    Security Event History
                  </h2>
                  <div className="divide-y divide-slate-800/60">
                    <div className="py-4 text-center text-xs text-slate-500 font-medium">
                      No security events recorded.
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* TAB 9: SETTINGS matching uploaded image (media_1792000441142_4822c8ce.png) */}
          {activeTab === 'Settings' && (
            <div className="space-y-6 animate-fadeIn text-left">
              <div>
                <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-white">
                  Admin Settings
                </h1>
                <p className="text-xs sm:text-sm text-slate-400 mt-2 font-normal max-w-3xl leading-relaxed">
                  Account and security information for the global Admin session. Secrets are never displayed after entry.
                </p>
              </div>

              {/* Settings Card */}
              <div className="rounded-xl border border-slate-800/80 bg-[#111317] p-6 sm:p-7 shadow-lg space-y-6">
                {/* 4 Metadata Items in 2x2 grid */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-6 pb-2">
                  {/* 1. Admin Profile */}
                  <div>
                    <span className="text-[10px] font-mono font-medium tracking-widest text-slate-500 uppercase block mb-1">
                      ADMIN PROFILE
                    </span>
                    <p className="text-sm font-semibold text-white">
                      {adminName} · Global Administrator
                    </p>
                  </div>

                  {/* 2. Account Security */}
                  <div>
                    <span className="text-[10px] font-mono font-medium tracking-widest text-slate-500 uppercase block mb-1">
                      ACCOUNT SECURITY
                    </span>
                    <p className="text-sm text-slate-300">
                      Company-provisioned Admin role · Additional key verified by backend
                    </p>
                  </div>

                  {/* 3. Session Information */}
                  <div>
                    <span className="text-[10px] font-mono font-medium tracking-widest text-slate-500 uppercase block mb-1">
                      SESSION INFORMATION
                    </span>
                    <p className="text-sm text-slate-300">
                      Privileged session · Expires after inactivity
                    </p>
                  </div>

                  {/* 4. Admin Access Key */}
                  <div>
                    <span className="text-[10px] font-mono font-medium tracking-widest text-slate-500 uppercase block mb-1">
                      ADMIN ACCESS KEY
                    </span>
                    <p className="text-sm text-slate-300">
                      Not displayed or stored in this interface
                    </p>
                  </div>
                </div>

                {/* Notification preferences dropdown */}
                <div>
                  <label className="block text-xs sm:text-sm text-slate-300 font-medium mb-2">
                    Notification preferences
                  </label>
                  <div className="relative">
                    <select
                      value={adminNotificationPref}
                      onChange={(e) => {
                        setAdminNotificationPref(e.target.value);
                        showToast(`Notification preference set to: ${e.target.value}`);
                      }}
                      className="w-full appearance-none bg-[#111317] border border-slate-700/80 rounded-md px-4 py-2.5 pr-10 text-xs sm:text-sm text-slate-200 focus:outline-none focus:border-amber-500/80 cursor-pointer shadow-sm"
                    >
                      <option value="Essential Admin alerts">Essential Admin alerts</option>
                      <option value="All platform events">All platform events</option>
                      <option value="Security & authentication alerts only">Security &amp; authentication alerts only</option>
                      <option value="Mute non-critical notifications">Mute non-critical notifications</option>
                    </select>
                    <ChevronDown className="w-4 h-4 text-slate-400 absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  </div>
                </div>

                {/* Key Rotation / Revocation box */}
                <div className="rounded-md bg-[#251b0f] border border-amber-900/60 p-5 text-left">
                  <span className="text-[10px] font-mono font-bold tracking-widest text-amber-500/90 uppercase block mb-2">
                    KEY ROTATION / REVOCATION
                  </span>
                  <p className="text-xs sm:text-sm text-amber-200/90 leading-relaxed mb-4">
                    Conceptual workflow only: key rotation or revocation must be performed by authorized company-controlled administration and recorded in the audit log.
                  </p>
                  <button
                    type="button"
                    onClick={() => showToast('Key rotation request submitted for authorization.')}
                    className="px-4 py-2 rounded-md bg-[#16181f] border border-slate-700 hover:border-amber-500/80 text-white text-xs sm:text-sm font-semibold cursor-pointer transition-colors shadow-sm"
                  >
                    Request key rotation
                  </button>
                </div>
              </div>

              {/* Bottom-right Logout button */}
              <div className="flex justify-end pt-2">
                <button
                  type="button"
                  onClick={() => {
                    logoutUser();
                    if (onSignOut) onSignOut();
                  }}
                  className="px-5 py-2 rounded-md bg-[#231416] border border-rose-800/80 text-rose-300 hover:bg-rose-950/60 hover:text-rose-200 text-xs sm:text-sm font-semibold transition-colors cursor-pointer shadow-sm"
                >
                  Logout
                </button>
              </div>
            </div>
          )}
        </main>
      </div>

      {/* DEACTIVATE CONFIRMATION MODAL matching Image 3 (media_1791982900934_5d51a9c2.png) */}
      {deactivatingUser && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm animate-fadeIn">
          <div className="rounded-2xl border border-slate-700/80 bg-[#16181f] max-w-lg w-full p-6 sm:p-7 shadow-2xl animate-scaleIn text-left">
            {/* Header: Title & Close Button */}
            <div className="flex items-center justify-between pb-3 border-b border-slate-800/80">
              <h3 className="text-base sm:text-lg font-bold text-white tracking-tight">
                Confirm Administrative Change
              </h3>
              <button
                type="button"
                onClick={() => setDeactivatingUser(null)}
                className="text-xs font-semibold text-slate-400 hover:text-slate-200 cursor-pointer transition-colors"
              >
                Close
              </button>
            </div>

            {/* Body */}
            <div className="py-6">
              <p className="text-xs sm:text-sm text-slate-300 font-normal leading-relaxed">
                Confirm the account status change for {deactivatingUser.name}. This action will be recorded in the platform audit log.
              </p>
            </div>

            {/* Actions: Cancel & Confirm change */}
            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={() => setDeactivatingUser(null)}
                className="px-4 py-2 rounded-md border border-slate-700 bg-[#1e222a] hover:bg-slate-700 text-slate-200 text-xs sm:text-sm font-semibold cursor-pointer transition-colors"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => handleConfirmDeactivate(deactivatingUser.id)}
                className="px-4 py-2 rounded-md border border-rose-800/80 bg-[#351a1a] hover:bg-rose-900/60 text-rose-300 text-xs sm:text-sm font-semibold cursor-pointer transition-colors shadow-md"
              >
                Confirm change
              </button>
            </div>
          </div>
        </div>
      )}

      {/* PROJECT OVERVIEW MODAL matching Image 3 (media_1791983439586_56d2549b.png) */}
      {selectedProjectOverview && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm animate-fadeIn">
          <div className="rounded-2xl border border-slate-700/80 bg-[#16181f] max-w-lg w-full p-6 sm:p-7 shadow-2xl animate-scaleIn text-left">
            {/* Header: Title & Close Button */}
            <div className="flex items-center justify-between pb-3 border-b border-slate-800/80">
              <h3 className="text-base sm:text-lg font-bold text-white tracking-tight">
                Project Overview
              </h3>
              <button
                type="button"
                onClick={() => setSelectedProjectOverview(null)}
                className="text-xs font-semibold text-slate-400 hover:text-slate-200 cursor-pointer transition-colors"
              >
                Close
              </button>
            </div>

            {/* Content matching Image 3 */}
            <div className="py-6 space-y-5">
              <h2 className="text-xl sm:text-2xl font-extrabold text-white tracking-tight">
                {selectedProjectOverview.name}
              </h2>

              <div>
                <span className="text-[10px] font-mono font-bold tracking-widest text-slate-500 uppercase block mb-1">
                  OWNER
                </span>
                <p className="text-sm font-semibold text-white">
                  {selectedProjectOverview.owner}
                </p>
              </div>

              <div>
                <span className="text-[10px] font-mono font-bold tracking-widest text-slate-500 uppercase block mb-1">
                  PROJECT STATUS
                </span>
                <p className="text-sm font-semibold text-white">
                  {selectedProjectOverview.status}
                </p>
              </div>

              <div>
                <span className="text-[10px] font-mono font-bold tracking-widest text-slate-500 uppercase block mb-1">
                  ACCESS BOUNDARY
                </span>
                <p className="text-xs sm:text-sm text-slate-300 font-normal leading-relaxed">
                  {selectedProjectOverview.accessBoundary ||
                    'Metadata visibility only; restricted content requires explicit authorization.'}
                </p>
              </div>

              {/* Big Gold Close Button with slight curve (rounded-md) */}
              <button
                type="button"
                onClick={() => setSelectedProjectOverview(null)}
                className="w-full py-3 px-4 rounded-md bg-[#e59b38] hover:bg-[#d68a27] text-slate-950 font-bold text-xs sm:text-sm transition-all cursor-pointer shadow-md mt-6 active:scale-[0.99]"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ADD REGULATORY SOURCE MODAL matching Image 3 (media_1791999368286_8da461eb.png) */}
      {isAddSourceModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm animate-fadeIn">
          <div className="bg-[#16181d] border border-slate-700/80 rounded-xl w-full max-w-xl shadow-2xl p-6 relative animate-fadeIn text-left">
            {/* Header */}
            <div className="flex items-center justify-between pb-4 border-b border-slate-800 mb-5">
              <h3 className="text-base sm:text-lg font-bold text-white tracking-tight">
                Add Regulatory Source
              </h3>
              <button
                type="button"
                onClick={() => setIsAddSourceModalOpen(false)}
                className="text-xs text-slate-400 hover:text-white transition-colors cursor-pointer font-medium"
              >
                Close
              </button>
            </div>

            {/* Form */}
            <form onSubmit={handleAddSource} className="space-y-4">
              {/* Source or document title */}
              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1.5">
                  Source or document title
                </label>
                <input
                  type="text"
                  value={newSourceForm.title}
                  onChange={(e) =>
                    setNewSourceForm({ ...newSourceForm, title: e.target.value })
                  }
                  placeholder="Document title"
                  className="w-full bg-[#111216] border border-slate-700/80 rounded-md px-3.5 py-2.5 text-xs sm:text-sm text-slate-200 placeholder-slate-500 focus:outline-none focus:border-amber-500/80"
                  required
                />
              </div>

              {/* Issuing authority */}
              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1.5">
                  Issuing authority
                </label>
                <input
                  type="text"
                  value={newSourceForm.authority}
                  onChange={(e) =>
                    setNewSourceForm({ ...newSourceForm, authority: e.target.value })
                  }
                  placeholder="Authority"
                  className="w-full bg-[#111216] border border-slate-700/80 rounded-md px-3.5 py-2.5 text-xs sm:text-sm text-slate-200 placeholder-slate-500 focus:outline-none focus:border-amber-500/80"
                />
              </div>

              {/* Row: Jurisdiction & Publication date */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1.5">
                    Jurisdiction
                  </label>
                  <input
                    type="text"
                    value={newSourceForm.jurisdiction}
                    onChange={(e) =>
                      setNewSourceForm({ ...newSourceForm, jurisdiction: e.target.value })
                    }
                    placeholder="Jurisdiction"
                    className="w-full bg-[#111216] border border-slate-700/80 rounded-md px-3.5 py-2.5 text-xs sm:text-sm text-slate-200 placeholder-slate-500 focus:outline-none focus:border-amber-500/80"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1.5">
                    Publication date
                  </label>
                  <div className="relative">
                    <input
                      type="text"
                      value={newSourceForm.publicationDate}
                      onChange={(e) =>
                        setNewSourceForm({ ...newSourceForm, publicationDate: e.target.value })
                      }
                      placeholder="dd-mm-yyyy"
                      className="w-full bg-[#111216] border border-slate-700/80 rounded-md px-3.5 py-2.5 pr-9 text-xs sm:text-sm text-slate-200 placeholder-slate-500 focus:outline-none focus:border-amber-500/80"
                    />
                    <Calendar className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  </div>
                </div>
              </div>

              {/* Row: Version & Topic */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1.5">
                    Version
                  </label>
                  <input
                    type="text"
                    value={newSourceForm.version}
                    onChange={(e) =>
                      setNewSourceForm({ ...newSourceForm, version: e.target.value })
                    }
                    placeholder="Version"
                    className="w-full bg-[#111216] border border-slate-700/80 rounded-md px-3.5 py-2.5 text-xs sm:text-sm text-slate-200 placeholder-slate-500 focus:outline-none focus:border-amber-500/80"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1.5">
                    Topic
                  </label>
                  <input
                    type="text"
                    value={newSourceForm.topic}
                    onChange={(e) =>
                      setNewSourceForm({ ...newSourceForm, topic: e.target.value })
                    }
                    placeholder="Topic"
                    className="w-full bg-[#111216] border border-slate-700/80 rounded-md px-3.5 py-2.5 text-xs sm:text-sm text-slate-200 placeholder-slate-500 focus:outline-none focus:border-amber-500/80"
                  />
                </div>
              </div>

              {/* Applicability */}
              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1.5">
                  Applicability
                </label>
                <textarea
                  rows={3}
                  value={newSourceForm.applicability}
                  onChange={(e) =>
                    setNewSourceForm({ ...newSourceForm, applicability: e.target.value })
                  }
                  placeholder="Human-reviewed applicability notes"
                  className="w-full bg-[#111216] border border-slate-700/80 rounded-md p-3 text-xs sm:text-sm text-slate-200 placeholder-slate-500 focus:outline-none focus:border-amber-500/80 resize-none"
                />
              </div>

              {/* Row: Official Rulebook URL & Document / PDF Name */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1.5">
                    Official rulebook link / URL
                  </label>
                  <input
                    type="url"
                    value={newSourceForm.officialUrl}
                    onChange={(e) =>
                      setNewSourceForm({ ...newSourceForm, officialUrl: e.target.value })
                    }
                    placeholder="https://www.handbook.fca.org.uk/..."
                    className="w-full bg-[#111216] border border-slate-700/80 rounded-md px-3.5 py-2.5 text-xs sm:text-sm text-slate-200 placeholder-slate-500 focus:outline-none focus:border-amber-500/80"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1.5">
                    Source document / file name
                  </label>
                  <input
                    type="text"
                    value={newSourceForm.documentName}
                    onChange={(e) =>
                      setNewSourceForm({ ...newSourceForm, documentName: e.target.value })
                    }
                    placeholder="e.g. fca-sysc-6-handbook.pdf"
                    className="w-full bg-[#111216] border border-slate-700/80 rounded-md px-3.5 py-2.5 text-xs sm:text-sm text-slate-200 placeholder-slate-500 focus:outline-none focus:border-amber-500/80"
                  />
                </div>
              </div>

              {/* Optional PDF Attachment */}
              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1.5">
                  Upload Source PDF (Optional)
                </label>
                <input
                  type="file"
                  accept=".pdf,application/pdf"
                  onChange={(e) => {
                    const file = e.target.files?.[0] || null;
                    setNewSourcePdfFile(file);
                    if (file && !newSourceForm.documentName.trim()) {
                      setNewSourceForm((prev) => ({ ...prev, documentName: file.name }));
                    }
                  }}
                  className="w-full bg-[#111216] border border-slate-700/80 rounded-md px-3 py-2 text-xs text-slate-300 file:mr-3 file:py-1 file:px-2.5 file:rounded file:border-0 file:bg-amber-500/20 file:text-amber-300 file:text-xs file:font-semibold hover:file:bg-amber-500/30"
                />
              </div>

              {/* Modal Actions */}
              <div className="flex items-center justify-end gap-3 pt-3">
                <button
                  type="button"
                  onClick={() => setIsAddSourceModalOpen(false)}
                  className="px-4 py-2 rounded-md text-xs sm:text-sm font-medium text-slate-300 hover:text-white hover:bg-slate-800 transition-colors cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isAddingSource}
                  className="px-4 py-2 rounded-md text-xs sm:text-sm font-semibold text-black bg-[#f59e0b] hover:bg-amber-400 transition-colors cursor-pointer shadow-sm disabled:opacity-50"
                >
                  {isAddingSource ? 'Saving...' : 'Add as Pending Validation'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* AUDIT EVENT DETAILS MODAL matching Image 1 (media_1791999970886_8eac6b2b.png) */}
      {selectedAuditEvent && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm animate-fadeIn">
          <div className="bg-[#16181f] border border-slate-700/80 rounded-xl w-full max-w-lg shadow-2xl p-6 sm:p-7 relative animate-fadeIn text-left space-y-4">
            <div className="border-b border-slate-800/80 pb-3">
              <span className="text-[10px] font-mono font-bold tracking-widest text-slate-500 uppercase block mb-1">
                USER
              </span>
              <p className="text-sm font-semibold text-white">
                {selectedAuditEvent.user}
              </p>
            </div>

            <div className="border-b border-slate-800/80 pb-3">
              <span className="text-[10px] font-mono font-bold tracking-widest text-slate-500 uppercase block mb-1">
                ACTION
              </span>
              <p className="text-sm font-semibold text-white">
                {selectedAuditEvent.action}
              </p>
            </div>

            <div className="border-b border-slate-800/80 pb-3">
              <span className="text-[10px] font-mono font-bold tracking-widest text-slate-500 uppercase block mb-1">
                AFFECTED RESOURCE
              </span>
              <p className="text-sm font-semibold text-white">
                {selectedAuditEvent.affectedResource}
              </p>
            </div>

            <div className="border-b border-slate-800/80 pb-3">
              <span className="text-[10px] font-mono font-bold tracking-widest text-slate-500 uppercase block mb-1">
                CATEGORY
              </span>
              <p className="text-sm font-semibold text-white">
                {selectedAuditEvent.eventCategory}
              </p>
            </div>

            <div className="border-b border-slate-800/80 pb-3">
              <span className="text-[10px] font-mono font-bold tracking-widest text-slate-500 uppercase block mb-1">
                RESULT
              </span>
              <p className="text-sm font-semibold text-white">
                {selectedAuditEvent.result}
              </p>
            </div>

            <div className="border-b border-slate-800/80 pb-3">
              <span className="text-[10px] font-mono font-bold tracking-widest text-slate-500 uppercase block mb-1">
                DETAILS
              </span>
              <p className="text-sm font-semibold text-white">
                {selectedAuditEvent.relevantDetails}
              </p>
            </div>

            <p className="text-xs text-slate-400 pt-1 font-normal">
              This audit event is read-only.
            </p>

            {/* Big Yellow/Gold Close Button matching Image 1 */}
            <button
              type="button"
              onClick={() => setSelectedAuditEvent(null)}
              className="w-full py-3 px-4 rounded-md bg-[#e59b38] hover:bg-[#d68a27] text-slate-950 font-bold text-xs sm:text-sm transition-all cursor-pointer shadow-md mt-4 active:scale-[0.99]"
            >
              Close
            </button>
          </div>
        </div>
      )}

      {/* PROVISION ADMINISTRATOR MODAL (DEF-35) */}
      {isProvisionAdminModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-fadeIn text-left">
          <div className="bg-[#16181d] border border-slate-700/80 rounded-2xl w-full max-w-md shadow-2xl p-6 relative">
            <div className="flex items-center justify-between pb-3 border-b border-slate-800 mb-4">
              <h3 className="text-base font-bold text-white flex items-center gap-2">
                <ShieldCheck className="w-5 h-5 text-amber-400" />
                <span>Provision Administrator Account</span>
              </h3>
              <button
                type="button"
                onClick={() => setIsProvisionAdminModalOpen(false)}
                className="text-slate-400 hover:text-white text-lg font-bold"
              >
                &times;
              </button>
            </div>

            <form onSubmit={handleProvisionAdminSubmit} className="space-y-4 text-xs">
              <div>
                <label className="block text-slate-300 font-semibold mb-1">
                  Administrator Email:
                </label>
                <input
                  type="email"
                  required
                  value={provisionForm.email}
                  onChange={(e) => setProvisionForm({ ...provisionForm, email: e.target.value })}
                  placeholder="admin.lead@finreg.internal"
                  className="w-full bg-[#111216] border border-slate-700/80 rounded-lg px-3.5 py-2.5 text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-amber-500"
                />
              </div>

              <div>
                <label className="block text-slate-300 font-semibold mb-1">
                  Full Name:
                </label>
                <input
                  type="text"
                  required
                  value={provisionForm.full_name}
                  onChange={(e) => setProvisionForm({ ...provisionForm, full_name: e.target.value })}
                  placeholder="Senior Compliance Administrator"
                  className="w-full bg-[#111216] border border-slate-700/80 rounded-lg px-3.5 py-2.5 text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-amber-500"
                />
              </div>

              <div>
                <label className="block text-slate-300 font-semibold mb-1">
                  Temporary Password:
                </label>
                <input
                  type="password"
                  required
                  minLength={8}
                  value={provisionForm.password}
                  onChange={(e) => setProvisionForm({ ...provisionForm, password: e.target.value })}
                  placeholder="Minimum 8 characters"
                  className="w-full bg-[#111216] border border-slate-700/80 rounded-lg px-3.5 py-2.5 text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-amber-500"
                />
              </div>

              <div className="flex items-center justify-end gap-3 pt-3 border-t border-slate-800">
                <button
                  type="button"
                  onClick={() => setIsProvisionAdminModalOpen(false)}
                  className="px-4 py-2 rounded-lg border border-slate-800 text-slate-400 hover:text-white font-semibold cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSubmittingProvision}
                  className="px-5 py-2 rounded-lg bg-[#e6a13d] hover:bg-[#d8932f] disabled:opacity-50 text-slate-950 font-bold transition-colors cursor-pointer shadow-md"
                >
                  {isSubmittingProvision ? 'Provisioning...' : 'Provision Administrator'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* CHANGE ROLE MODAL (DEF-37) */}
      {changingRoleUser && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-fadeIn text-left">
          <div className="bg-[#16181d] border border-slate-700/80 rounded-2xl w-full max-w-sm shadow-2xl p-6 relative space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-slate-800">
              <h3 className="text-base font-bold text-white flex items-center gap-2">
                <Shield className="w-5 h-5 text-amber-400" />
                <span>Change User Role</span>
              </h3>
              <button
                type="button"
                onClick={() => setChangingRoleUser(null)}
                className="text-slate-400 hover:text-white text-lg font-bold"
              >
                &times;
              </button>
            </div>

            <div className="space-y-3 text-xs">
              <p className="text-slate-300">
                Update platform authorization boundary for <strong>{changingRoleUser.name}</strong> ({changingRoleUser.email}).
              </p>

              <div>
                <label className="block text-slate-400 font-semibold mb-1">
                  Assign Platform Role:
                </label>
                <select
                  value={selectedNewRole}
                  onChange={(e) => setSelectedNewRole(e.target.value)}
                  className="w-full bg-[#111216] border border-slate-700/80 rounded-lg px-3.5 py-2.5 text-xs text-white focus:outline-none focus:border-amber-500"
                >
                  <option value="BUILDER">Builder (Project Owner &amp; Workflow)</option>
                  <option value="ADVISOR">Advisor (SME Compliance Reviewer)</option>
                  <option value="ADMIN">Administrator (Global Platform Governance)</option>
                </select>
              </div>
            </div>

            <div className="flex items-center justify-end gap-3 pt-3 border-t border-slate-800">
              <button
                type="button"
                onClick={() => setChangingRoleUser(null)}
                className="px-4 py-2 rounded-lg border border-slate-800 text-slate-400 hover:text-white font-semibold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isSubmittingRoleChange}
                onClick={handleConfirmRoleChange}
                className="px-5 py-2 rounded-lg bg-[#e6a13d] hover:bg-[#d8932f] disabled:opacity-50 text-slate-950 font-bold transition-colors cursor-pointer shadow-md"
              >
                {isSubmittingRoleChange ? 'Updating...' : 'Update Role'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* DISABLE PROJECT CONFIRMATION MODAL (DEF-38) */}
      {disablingProject && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-fadeIn text-left">
          <div className="bg-[#16181d] border border-rose-900/80 rounded-2xl w-full max-w-md shadow-2xl p-6 relative space-y-4">
            <div className="flex items-center gap-3 text-rose-400 pb-2 border-b border-slate-800">
              <AlertTriangle className="w-6 h-6 shrink-0" />
              <h3 className="text-base font-bold text-white">Disable Project Confirmation</h3>
            </div>

            <p className="text-xs sm:text-sm text-slate-200 leading-relaxed">
              Are you sure you want to disable <strong>{disablingProject.name || disablingProject.id}</strong>? All further submissions and invitations will be locked.
            </p>

            <div className="p-3 rounded-lg bg-rose-950/30 border border-rose-900/50 text-xs text-rose-300">
              This action enforces project-level lockouts across all Builder workspaces and advisor queues.
            </div>

            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={() => setDisablingProject(null)}
                className="px-4 py-2 rounded-lg border border-slate-800 text-slate-400 hover:text-white font-semibold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isDisablingProject}
                onClick={handleConfirmDisableProject}
                className="px-5 py-2 rounded-lg bg-rose-600 hover:bg-rose-500 disabled:opacity-50 text-white font-bold transition-colors cursor-pointer shadow-md"
              >
                {isDisablingProject ? 'Disabling...' : 'Confirm Disable'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* SOURCE DETAILS INSPECTION MODAL */}
      {inspectingSource && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm animate-fadeIn">
          <div className="bg-[#16181f] border border-slate-700/80 rounded-xl w-full max-w-xl shadow-2xl p-6 sm:p-7 relative animate-fadeIn text-left space-y-4">
            <div className="flex items-center justify-between border-b border-slate-800/80 pb-3">
              <div>
                <span className="text-[10px] font-mono font-bold tracking-widest text-slate-500 uppercase block mb-1">
                  REGULATORY SOURCE DETAILS
                </span>
                <h3 className="text-base sm:text-lg font-bold text-white">
                  {inspectingSource.title}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setInspectingSource(null)}
                className="text-xs text-slate-400 hover:text-white transition-colors cursor-pointer"
              >
                Close
              </button>
            </div>

            <div className="grid grid-cols-2 gap-4 text-xs">
              <div>
                <span className="text-slate-500 block mb-0.5 font-medium">Issuing Authority</span>
                <span className="text-slate-200 font-semibold">{inspectingSource.authority}</span>
              </div>
              <div>
                <span className="text-slate-500 block mb-0.5 font-medium">Jurisdiction</span>
                <span className="text-slate-200 font-semibold">{inspectingSource.jurisdiction}</span>
              </div>
              <div>
                <span className="text-slate-500 block mb-0.5 font-medium">Publication Date</span>
                <span className="text-slate-200 font-semibold">{inspectingSource.publication}</span>
              </div>
              <div>
                <span className="text-slate-500 block mb-0.5 font-medium">Version</span>
                <span className="text-slate-200 font-semibold">{inspectingSource.version}</span>
              </div>
              <div>
                <span className="text-slate-500 block mb-0.5 font-medium">Topic</span>
                <span className="text-slate-200 font-semibold">{inspectingSource.topic}</span>
              </div>
              <div>
                <span className="text-slate-500 block mb-0.5 font-medium">Validation Status</span>
                <span className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-medium border ${inspectingSource.statusBadgeClass}`}>
                  <span className={`w-1.5 h-1.5 rounded-full ${inspectingSource.statusDotClass}`} />
                  {inspectingSource.status}
                </span>
              </div>
            </div>

            <div className="border-t border-slate-800/80 pt-3">
              <span className="text-slate-500 block text-xs mb-1 font-medium">Applicability Scope</span>
              <p className="text-xs text-slate-300 leading-relaxed bg-[#111216] p-3 rounded border border-slate-800">
                {inspectingSource.applicability}
              </p>
            </div>

            {inspectingSource.officialUrl && (
              <div className="border-t border-slate-800/80 pt-3 flex items-center justify-between">
                <div>
                  <span className="text-slate-500 block text-[11px] font-medium">Official Rulebook Link</span>
                  <span className="text-xs text-amber-400 font-mono truncate max-w-sm block">
                    {inspectingSource.officialUrl}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => window.open(inspectingSource.officialUrl, '_blank', 'noopener,noreferrer')}
                  className="px-3 py-1.5 rounded bg-amber-500 hover:bg-amber-400 text-black font-semibold text-xs transition-colors cursor-pointer"
                >
                  Open Link
                </button>
              </div>
            )}

            {(inspectingSource.documentName || inspectingSource.hasStoredDocument) && (
              <div className="border-t border-slate-800/80 pt-3 flex items-center justify-between">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="text-slate-500 block text-[11px] font-medium">Document Reference</span>
                    <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-800 text-slate-400 border border-slate-700">
                      {inspectingSource.hasStoredDocument ? 'Stored PDF Attachment' : 'Rulebook Attachment'}
                    </span>
                  </div>
                  <span className="text-xs text-slate-200 font-mono block mt-1">
                    📄 {inspectingSource.documentName || 'source-document.pdf'}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={async () => {
                    if (inspectingSource.hasStoredDocument) {
                      try {
                        await openRegulatorySourceDocument(
                          inspectingSource.id,
                          false,
                          inspectingSource.documentName || 'regulatory-source.pdf'
                        );
                      } catch (err) {
                        showToast(err?.message || 'Unable to open stored document');
                      }
                    } else if (inspectingSource.officialUrl) {
                      window.open(inspectingSource.officialUrl, '_blank', 'noopener,noreferrer');
                    } else {
                      showToast(`No stored PDF or external URL attached for ${inspectingSource.documentName || inspectingSource.title}`);
                    }
                  }}
                  className="px-3 py-1.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 font-semibold text-xs border border-slate-700 transition-colors cursor-pointer flex items-center gap-1.5"
                >
                  <ExternalLink className="w-3.5 h-3.5 text-amber-400" />
                  <span>Open Document</span>
                </button>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3 pt-4 border-t border-slate-800/80">
              <div className="flex flex-wrap items-center gap-2">
                {inspectingSource.status !== 'Approved' && (
                  <button
                    type="button"
                    onClick={() => {
                      handleUpdateSourceStatus(inspectingSource.id, 'Approved');
                      setInspectingSource(null);
                    }}
                    className="px-3 py-1.5 rounded bg-emerald-600 hover:bg-emerald-500 text-white font-semibold text-xs transition-colors cursor-pointer"
                  >
                    Approve Source
                  </button>
                )}
                {inspectingSource.status !== 'Changes Requested' && (
                  <button
                    type="button"
                    onClick={() => {
                      handleUpdateSourceStatus(inspectingSource.id, 'Changes Requested');
                      setInspectingSource(null);
                    }}
                    className="px-3 py-1.5 rounded bg-blue-600 hover:bg-blue-500 text-white font-semibold text-xs transition-colors cursor-pointer"
                  >
                    Request Changes
                  </button>
                )}
                {inspectingSource.status !== 'Rejected' && (
                  <button
                    type="button"
                    onClick={() => {
                      handleUpdateSourceStatus(inspectingSource.id, 'Rejected');
                      setInspectingSource(null);
                    }}
                    className="px-3 py-1.5 rounded bg-rose-600 hover:bg-rose-500 text-white font-semibold text-xs transition-colors cursor-pointer"
                  >
                    Reject Source
                  </button>
                )}
              </div>
              <button
                type="button"
                onClick={() => setInspectingSource(null)}
                className="px-4 py-2 rounded-md text-xs font-semibold text-white bg-slate-800 hover:bg-slate-700 transition-colors cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* USER DETAILS INSPECTION MODAL (ADMIN-02) */}
      {selectedUserForDetails && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm animate-fadeIn text-left">
          <div className="bg-[#16181f] border border-slate-700/80 rounded-2xl w-full max-w-lg shadow-2xl p-6 sm:p-7 relative space-y-5 animate-scaleIn">
            {/* Modal Header */}
            <div className="flex items-center justify-between border-b border-slate-800/80 pb-3">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-full bg-amber-500/20 text-amber-400 border border-amber-500/30 flex items-center justify-center font-bold text-sm">
                  {selectedUserForDetails.name
                    .split(' ')
                    .map((n) => n[0])
                    .join('')
                    .slice(0, 2)
                    .toUpperCase() || 'U'}
                </div>
                <div>
                  <h3 className="text-base sm:text-lg font-bold text-white">
                    {selectedUserForDetails.name}
                  </h3>
                  <p className="text-xs text-slate-400 font-mono">
                    {selectedUserForDetails.email}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedUserForDetails(null)}
                className="text-xs text-slate-400 hover:text-white transition-colors cursor-pointer font-medium"
              >
                Close
              </button>
            </div>

            {/* Profile Grid */}
            <div className="grid grid-cols-2 gap-4 text-xs">
              <div className="p-3 rounded-lg bg-[#111216] border border-slate-800">
                <span className="text-slate-500 block mb-1 font-medium">Assigned Role</span>
                <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-bold border border-amber-800/50 bg-[#281d11] text-amber-400">
                  {selectedUserForDetails.role}
                </span>
              </div>
              <div className="p-3 rounded-lg bg-[#111216] border border-slate-800">
                <span className="text-slate-500 block mb-1 font-medium">Account Status</span>
                <span
                  className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-bold border ${
                    selectedUserForDetails.status === 'Active'
                      ? 'border-emerald-800/80 bg-emerald-950/60 text-emerald-400'
                      : 'border-rose-800/80 bg-rose-950/60 text-rose-400'
                  }`}
                >
                  <span
                    className={`w-1.5 h-1.5 rounded-full ${
                      selectedUserForDetails.status === 'Active' ? 'bg-emerald-400' : 'bg-rose-400'
                    }`}
                  />
                  {selectedUserForDetails.status}
                </span>
              </div>
              <div className="p-3 rounded-lg bg-[#111216] border border-slate-800">
                <span className="text-slate-500 block mb-1 font-medium">Registered Date</span>
                <span className="text-slate-200 font-semibold">{selectedUserForDetails.registered || 'Registration date unavailable'}</span>
              </div>
              <div className="p-3 rounded-lg bg-[#111216] border border-slate-800">
                <span className="text-slate-500 block mb-1 font-medium">Last Login</span>
                <span className="text-slate-200 font-semibold">{selectedUserForDetails.lastLogin || 'Last login unavailable'}</span>
              </div>
            </div>

            {/* Permissions / Access Boundary */}
            <div className="p-3.5 rounded-lg bg-[#111216] border border-slate-800 text-xs space-y-1.5">
              <span className="text-slate-400 font-semibold block text-[11px] uppercase tracking-wider">
                Platform Access Boundary
              </span>
              <p className="text-slate-300 leading-relaxed">
                {selectedUserForDetails.role === 'Admin'
                  ? 'Full administrative governance, user provisioning, role adjustments, regulatory sources, and audit review.'
                  : selectedUserForDetails.role === 'Advisor'
                  ? 'Project-scoped advisory workspace, invitation responses, independent regulatory opinion, and evidence review.'
                  : 'Builder tenant workspace, compliance spec uploading, project management, and advisor invitations.'}
              </p>
            </div>

            {/* Modal Actions */}
            <div className="flex items-center justify-between pt-2 border-t border-slate-800">
              <button
                type="button"
                onClick={() => {
                  const targetUser = selectedUserForDetails;
                  setSelectedUserForDetails(null);
                  setChangingRoleUser(targetUser);
                  setSelectedNewRole((targetUser.role || 'BUILDER').toUpperCase());
                }}
                className="px-3.5 py-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 text-amber-300 hover:bg-amber-500/20 text-xs font-semibold cursor-pointer transition-colors"
              >
                Change Role
              </button>
              <button
                type="button"
                onClick={() => setSelectedUserForDetails(null)}
                className="px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold cursor-pointer transition-colors"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
