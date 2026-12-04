import React, { useState, useEffect } from 'react';
import {
  Search,
  Sparkles,
  ArrowRight,
  ExternalLink,
  ShieldAlert,
  CheckCircle2,
  AlertTriangle,
  FileText,
  Copy,
  Check,
  RefreshCw,
  Sliders,
  Scale,
  GitCompare,
  Layers,
  HelpCircle,
  FileQuestion,
  BookOpen,
  ChevronDown,
  ChevronUp,
  Info,
} from 'lucide-react';
import {
  checkRAGHealth,
  submitRegulatoryQuery,
  compareAdvisorPositions,
  getHumanReviews,
  resolveHumanReview,
} from '../services/ragService';
import { getProjectAdvice } from '../services/advisorService';

export default function AiRagFindingsView({
  isDarkMode = true,
  activeProject,
  onNavigateTab,
}) {
  // Tab state: 'query' (Regulatory Query Workspace) | 'compare' (Advisor Advice Comparison)
  const [activeTabMode, setActiveTabMode] = useState('query');

  // Backend Health state
  const [healthStatus, setHealthStatus] = useState({ isOnline: true, status: 'CHECKING' });

  // Query Workspace States
  const [queryInput, setQueryInput] = useState(
    'What are the customer due diligence (CDD) verification timelines under MLR 2017?'
  );
  const [useTenantScope, setUseTenantScope] = useState(false); // false = Public Corpus (null project_id), true = Tenant Project
  const [isQuerying, setIsQuerying] = useState(false);
  const [queryResult, setQueryResult] = useState(null);
  const [queryError, setQueryError] = useState(null);
  const [evidenceActiveSubTab, setEvidenceActiveSubTab] = useState('evidence'); // 'evidence' | 'citations' | 'provenance' | 'conflicts' | 'gaps'

  // Advisor Comparison States
  const [isComparing, setIsComparing] = useState(false);
  const [compareResult, setCompareResult] = useState(null);
  const [compareTopic, setCompareTopic] = useState('Timing of Customer Due Diligence Verification');
  const [projectAdviceOptions, setProjectAdviceOptions] = useState([]);
  const [compareAdvice1Id, setCompareAdvice1Id] = useState('');
  const [compareAdvice2Id, setCompareAdvice2Id] = useState('');
  const [copiedId, setCopiedId] = useState(null);
  const [expandedChunkId, setExpandedChunkId] = useState(null);

  // DEF-27: Human Review Queue States
  const [humanReviews, setHumanReviews] = useState([]);
  const [humanReviewsError, setHumanReviewsError] = useState(null);
  const [isLoadingReviews, setIsLoadingReviews] = useState(false);
  const [selectedReviewForModal, setSelectedReviewForModal] = useState(null);
  const [resolveDecision, setResolveDecision] = useState('RESOLVED');
  const [resolveNotes, setResolveNotes] = useState('');
  const [isSubmittingResolve, setIsSubmittingResolve] = useState(false);
  const [toastMessage, setToastMessage] = useState(null);

  const getReviewId = (rev) => rev?.conflict_gap_id || rev?.review_id || rev?.id;
  const getReviewStatus = (rev) =>
    rev?.review_status || rev?.source_status || rev?.status || 'PENDING_VERIFICATION';
  const getReviewTitle = (rev) =>
    rev?.query || rev?.title || rev?.question || rev?.query_text || rev?.summary || 'Unverified Query Evidence';
  const getReviewReason = (rev) => rev?.reason || rev?.description || '';

  const targetProjectId = activeProject?.project_id || activeProject?.id || null;
  const targetProjectBadge = activeProject?.project_code || activeProject?.id || (targetProjectId ? `PRJ-${targetProjectId}` : 'Public Scope');
  const targetProjectName = activeProject?.name || activeProject?.project_name || 'Global Regulatory Workspace';
  const targetJurisdiction = activeProject?.jurisdiction || 'United Kingdom - FCA';
  const targetRegulatoryArea = activeProject?.type || 'AML / CTF & MLR 2017';

  // 1. Initial health check, HRQ, and project advice load on mount
  useEffect(() => {
    let isMounted = true;
    async function init() {
      try {
        const health = await checkRAGHealth();
        if (isMounted) setHealthStatus(health);
      } catch (e) {}

      if (!targetProjectId) {
        if (isMounted) {
          setHumanReviews([]);
          setHumanReviewsError(null);
          setProjectAdviceOptions([]);
          setCompareAdvice1Id('');
          setCompareAdvice2Id('');
        }
        return;
      }

      // Fetch pending human reviews (DEF-27)
      try {
        const reviews = await getHumanReviews(targetProjectId);
        if (isMounted) {
          setHumanReviews(Array.isArray(reviews) ? reviews : []);
          setHumanReviewsError(null);
        }
      } catch (e) {
        if (isMounted) {
          setHumanReviews([]);
          setHumanReviewsError(e?.message || 'Unable to load Human Review Queue.');
        }
      }

      // Load project advice items for comparison selector
      try {
        const adviceList = await getProjectAdvice(targetProjectId);
        if (isMounted && Array.isArray(adviceList)) {
          setProjectAdviceOptions(adviceList);
          const firstId = adviceList[0]?.advice_id ?? adviceList[0]?.id ?? '';
          const secondId = adviceList[1]?.advice_id ?? adviceList[1]?.id ?? '';
          setCompareAdvice1Id(firstId ? String(firstId) : '');
          setCompareAdvice2Id(secondId ? String(secondId) : '');
        }
      } catch (e) {
        if (isMounted) setProjectAdviceOptions([]);
      }
    }

    init();
    return () => {
      isMounted = false;
    };
  }, [activeProject, targetProjectId]);

  const refreshHumanReviews = async () => {
    if (!targetProjectId) {
      setHumanReviews([]);
      setHumanReviewsError(null);
      return;
    }
    setIsLoadingReviews(true);
    setHumanReviewsError(null);
    try {
      const reviews = await getHumanReviews(targetProjectId);
      setHumanReviews(Array.isArray(reviews) ? reviews : []);
    } catch (e) {
      console.warn('Failed to refresh human reviews', e);
      setHumanReviewsError(e?.message || 'Failed to load Human Review Queue.');
    } finally {
      setIsLoadingReviews(false);
    }
  };

  const handleOpenResolveModal = (review) => {
    setSelectedReviewForModal(review);
    setResolveDecision('RESOLVED');
    setResolveNotes('');
  };

  const handleResolveSubmit = async (e) => {
    if (e) e.preventDefault();
    if (!selectedReviewForModal || isSubmittingResolve) return;
    setIsSubmittingResolve(true);
    try {
      const reviewId = getReviewId(selectedReviewForModal);
      const pid = targetProjectId || selectedReviewForModal.project_id;
      await resolveHumanReview(pid, reviewId, resolveDecision, resolveNotes);
      setToastMessage({ type: 'success', text: `Review ${reviewId} updated (${resolveDecision}).` });
      setSelectedReviewForModal(null);
      await refreshHumanReviews();
    } catch (err) {
      setToastMessage({ type: 'error', text: err.message || 'Failed to resolve review' });
    } finally {
      setIsSubmittingResolve(false);
      setTimeout(() => setToastMessage(null), 4000);
    }
  };

  // Copy helper
  const handleCopy = (text, id) => {
    if (!text) return;
    navigator.clipboard.writeText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 2500);
  };

  // Submit Query Handler
  const handleQuerySubmit = async (e) => {
    if (e) e.preventDefault();
    if (!queryInput.trim() || isQuerying) return;

    setIsQuerying(true);
    setQueryError(null);
    try {
      const scopedProjectId = useTenantScope && targetProjectId ? targetProjectId : null;
      const res = await submitRegulatoryQuery({
        project_id: scopedProjectId,
        query: queryInput.trim(),
        scope: scopedProjectId ? 'tenant_only' : 'public',
      });
      setQueryResult(res);
      const isGroundedStatus =
        res?.status === 'GROUNDED' ||
        res?.status === 'SUCCESS' ||
        (res?.status === 'CONFLICT_DETECTED' && res?.grounded);
      if (targetProjectId && (res?.metadata?.requires_human_review || !isGroundedStatus)) {
        await refreshHumanReviews();
      }
    } catch (err) {
      setQueryError(err.message || 'Regulatory query failed. Please verify connection.');
    } finally {
      setIsQuerying(false);
    }
  };

  // Run Advisor Comparison Handler
  const handleCompareSubmit = async () => {
    if (isComparing) return;
    if (!compareAdvice1Id || !compareAdvice2Id || String(compareAdvice1Id) === String(compareAdvice2Id)) {
      setToastMessage({
        type: 'error',
        text: 'Select two distinct advisor advice submissions from this project to compare.',
      });
      setTimeout(() => setToastMessage(null), 4000);
      return;
    }

    setIsComparing(true);
    setCompareResult(null);
    try {
      const adv1 = projectAdviceOptions.find(
        (a) => String(a.advice_id ?? a.id) === String(compareAdvice1Id)
      );
      const adv2 = projectAdviceOptions.find(
        (a) => String(a.advice_id ?? a.id) === String(compareAdvice2Id)
      );
      const cmp = await compareAdvisorPositions({
        project_id: targetProjectId,
        topic: compareTopic,
        advisor_1_id: String(compareAdvice1Id),
        advisor_2_id: String(compareAdvice2Id),
        advisor_1_name: adv1?.advisor_name || '',
        advice_1_text: adv1?.advice_text || '',
        advisor_2_name: adv2?.advisor_name || '',
        advice_2_text: adv2?.advice_text || '',
      });
      setCompareResult(cmp);
    } catch (err) {
      console.warn('[AiRagFindingsView] Comparison error:', err);
      setToastMessage({ type: 'error', text: `Comparison failed: ${err.message || 'RAG service unavailable'}` });
      setTimeout(() => setToastMessage(null), 4000);
    } finally {
      setIsComparing(false);
    }
  };

  const renderHumanReviewList = (compact = false) => {
    if (!targetProjectId) {
      return (
        <div className="text-center py-8 text-slate-500 text-xs sm:text-sm bg-[#121214] rounded-xl border border-slate-800/60 p-6">
          <ShieldAlert className="w-8 h-8 text-amber-500/60 mx-auto mb-2" />
          <p className="font-semibold text-slate-300">No Active Project Selected</p>
          <p className="text-slate-500 text-xs mt-1">
            Select or create a project to inspect project-scoped Human Review Queue tasks.
          </p>
        </div>
      );
    }

    if (humanReviewsError) {
      return (
        <div className="p-4 rounded-xl border border-rose-800/80 bg-rose-950/30 text-rose-200 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
            <div>
              <p className="font-bold text-rose-300">Unable to load Human Review Queue</p>
              <p className="opacity-90 mt-0.5">{humanReviewsError}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={refreshHumanReviews}
            className="px-3 py-1.5 rounded-lg border border-rose-700/60 bg-rose-950/60 hover:bg-rose-900/60 text-rose-200 text-xs font-semibold shrink-0 cursor-pointer"
          >
            Retry
          </button>
        </div>
      );
    }

    if (humanReviews.length === 0) {
      return compact ? (
        <div className="text-center py-8 text-slate-500 text-xs sm:text-sm bg-[#121214] rounded-xl border border-slate-800/60 p-6">
          <CheckCircle2 className="w-8 h-8 text-emerald-500/60 mx-auto mb-2" />
          <p className="font-semibold text-slate-300">Human Verification Queue Clear</p>
          <p className="text-slate-500 text-xs mt-1">
            No unapproved regulatory queries or candidate evidence awaiting review for this project.
          </p>
        </div>
      ) : (
        <div className="text-center py-12 text-slate-500 bg-[#121214] rounded-xl border border-slate-800/60 p-8 space-y-2">
          <CheckCircle2 className="w-10 h-10 text-emerald-500/70 mx-auto" />
          <p className="font-bold text-slate-200 text-sm">All Verification Items Resolved</p>
          <p className="text-slate-400 text-xs">
            There are no pending human review queries or unapproved evidence items awaiting action.
          </p>
        </div>
      );
    }

    return (
      <div className="space-y-3">
        {humanReviews.map((rev, idx) => {
          const revId = getReviewId(rev) || `REV-${idx + 1}`;
          const revStatus = getReviewStatus(rev);
          const revTitle = getReviewTitle(rev);
          const revReason = getReviewReason(rev);
          return (
            <div
              key={revId || idx}
              className={`${
                compact ? 'p-4' : 'p-4 sm:p-5'
              } rounded-xl border border-slate-800 bg-[#121214] flex flex-col md:flex-row md:items-center justify-between gap-4 hover:border-slate-700 transition-colors`}
            >
              <div className="space-y-1.5 text-left flex-1 min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-amber-500/10 text-amber-300 border border-amber-500/20 font-bold uppercase">
                    {revStatus}
                  </span>
                  <span className="text-xs font-mono text-slate-400 font-bold">{revId}</span>
                  {(rev.project_id || targetProjectId) && (
                    <span className="text-[10px] font-mono text-slate-400 bg-slate-800 px-1.5 py-0.5 rounded border border-slate-700">
                      {rev.project_id || targetProjectId}
                    </span>
                  )}
                  {rev.occurrence_count > 1 && (
                    <span className="text-[10px] font-mono text-slate-400 bg-slate-800 px-1.5 py-0.5 rounded">
                      x{rev.occurrence_count}
                    </span>
                  )}
                  {rev.created_at && (
                    <span className="text-[11px] text-slate-500 font-mono">
                      {new Date(rev.created_at).toLocaleString()}
                    </span>
                  )}
                </div>

                <p className="text-sm font-semibold text-slate-100 leading-snug">{revTitle}</p>

                {revReason && (
                  <p className="text-xs text-slate-400">
                    <strong className="text-slate-300">
                      {compact ? 'Routing Reason:' : 'Routing Trigger:'}
                    </strong>{' '}
                    {revReason}
                  </p>
                )}
              </div>

              <button
                type="button"
                onClick={() => handleOpenResolveModal(rev)}
                className={`${
                  compact
                    ? 'px-4 py-2 rounded-lg bg-amber-500 hover:bg-amber-400 shadow-sm'
                    : 'px-4 py-2.5 rounded-xl bg-[#e6a13d] hover:bg-[#d8932f] shadow-md'
                } text-slate-950 font-bold text-xs shrink-0 cursor-pointer transition-colors self-start md:self-auto`}
              >
                Review &amp; Resolve
              </button>
            </div>
          );
        })}
      </div>
    );
  };

  return (
    <div className="space-y-6 animate-fadeIn text-left relative max-w-7xl mx-auto pb-12">
      {/* 1. TOP HEADER & CONTEXT BAR (Section 3: Page Context) */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-slate-800/80 pb-5">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <span className="text-[11px] font-mono tracking-widest text-amber-500 font-bold uppercase">
              AI / RAG REGULATORY FINDINGS &amp; CONFLICT DETECTION
            </span>
            <span className="text-slate-600">·</span>
            <span
              className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[10px] font-mono font-bold border ${
                healthStatus.isOnline
                  ? 'border-emerald-800/60 bg-emerald-950/40 text-emerald-400'
                  : 'border-rose-800/60 bg-rose-950/40 text-rose-300'
              }`}
            >
              <span
                className={`w-1.5 h-1.5 rounded-full ${
                  healthStatus.isOnline ? 'bg-emerald-400 animate-pulse' : 'bg-rose-400'
                }`}
              />
              <span>{healthStatus.isOnline ? 'RAG Engine Active' : 'Service Unavailable (Port 8001 / 503)'}</span>
            </span>
          </div>

          <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-white flex items-center gap-2.5">
            <span>AI / RAG Findings</span>
          </h1>

          <p className="text-xs sm:text-sm text-slate-400 mt-1 font-normal max-w-3xl">
            Traceable regulatory evidence retrieval, similarity scoring, provenance lineage, and independent advisor position comparisons.
          </p>
        </div>

        {/* Project Context Badge Card */}
        <div className="bg-[#161619] border border-slate-800 rounded-xl px-4 py-2.5 shrink-0 flex flex-col justify-center">
          <div className="text-[10px] font-mono uppercase tracking-wider text-slate-400 font-bold">
            ACTIVE PROJECT CONTEXT
          </div>
          <div className="text-sm font-bold text-white flex items-center gap-2 mt-0.5">
            <span>{targetProjectName}</span>
            <span className="text-xs font-mono px-1.5 py-0.5 rounded bg-slate-800 text-amber-400 border border-slate-700">
              {targetProjectBadge}
            </span>
          </div>
          <div className="text-[11px] text-slate-400 mt-0.5 font-medium">
            {targetJurisdiction} · {targetRegulatoryArea}
          </div>
        </div>
      </div>

      {/* RAG Service Unavailable Diagnostic Banner */}
      {!healthStatus.isOnline && (
        <div className="p-4 rounded-xl border border-rose-800/80 bg-rose-950/30 text-rose-200 text-xs sm:text-sm flex items-start gap-3 animate-fadeIn">
          <AlertTriangle className="w-5 h-5 text-rose-400 shrink-0 mt-0.5" />
          <div className="space-y-1">
            <p className="font-bold text-rose-300">
              AI / RAG Microservice Unavailable (Port 8001 / HTTP 503)
            </p>
            <p className="text-slate-300 text-xs leading-relaxed">
              The AI microservice at port 8001 is currently offline or unreachable via Gateway. Retrieval queries and live comparisons will fall back to local cached evidence until the service is restored.
            </p>
          </div>
        </div>
      )}

      {/* 2. MODE NAVIGATION TABS */}
      <div className="flex items-center justify-between border-b border-slate-800">
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => setActiveTabMode('query')}
            className={`px-5 py-3 text-xs sm:text-sm font-bold flex items-center gap-2 border-b-2 transition-colors cursor-pointer ${
              activeTabMode === 'query'
                ? 'border-amber-500 text-amber-400 bg-amber-500/5'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            <Search className="w-4 h-4" />
            <span>Regulatory Query Workspace</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setActiveTabMode('compare');
            }}
            className={`px-5 py-3 text-xs sm:text-sm font-bold flex items-center gap-2 border-b-2 transition-colors cursor-pointer ${
              activeTabMode === 'compare'
                ? 'border-amber-500 text-amber-400 bg-amber-500/5'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            <GitCompare className="w-4 h-4" />
            <span>Advisor Advice Comparison</span>
            <span className="text-[10px] px-2 py-0.5 rounded-full bg-amber-500/10 text-amber-300 border border-amber-500/20 font-mono">
              Compare
            </span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTabMode('review')}
            className={`px-5 py-3 text-xs sm:text-sm font-bold flex items-center gap-2 border-b-2 transition-colors cursor-pointer ${
              activeTabMode === 'review'
                ? 'border-amber-500 text-amber-400 bg-amber-500/5'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            <ShieldAlert className="w-4 h-4" />
            <span>Human Review Queue</span>
            {humanReviews.length > 0 && (
              <span className="text-[10px] px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-300 border border-amber-500/30 font-mono">
                {humanReviews.length}
              </span>
            )}
          </button>
        </div>
      </div>

      {/* ========================================================================= */}
      {/* VIEW 1: REGULATORY QUERY WORKSPACE (POST /api/v1/query)                    */}
      {/* ========================================================================= */}
      {activeTabMode === 'query' && (
        <div className="space-y-6">
          {/* QUERY INPUT PANEL */}
          <div className="rounded-2xl border border-slate-800/90 bg-[#161619] p-6 sm:p-7 shadow-xl space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h2 className="text-base sm:text-lg font-bold text-white flex items-center gap-2">
                  <Sparkles className="w-4 h-4 text-amber-400" />
                  <span>Submit Regulatory Query</span>
                </h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  Query supervisory rulebooks, statutory obligations, and tenant policy documents.
                </p>
              </div>

              {/* Tenant Scope vs Public Corpus Toggle */}
              <div className="flex items-center gap-2 bg-[#121214] border border-slate-800 rounded-lg p-1 text-xs font-semibold">
                <button
                  type="button"
                  onClick={() => setUseTenantScope(false)}
                  className={`px-3 py-1.5 rounded-md transition-colors cursor-pointer ${
                    !useTenantScope
                      ? 'bg-amber-500/20 text-amber-300 font-bold border border-amber-500/30'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                  title="Query the general public regulatory corpus (FCA, MLR, JMLSG)"
                >
                  Public Regulatory Corpus
                </button>
                <button
                  type="button"
                  disabled={!targetProjectId}
                  onClick={() => targetProjectId && setUseTenantScope(true)}
                  className={`px-3 py-1.5 rounded-md transition-colors ${
                    !targetProjectId
                      ? 'opacity-40 cursor-not-allowed text-slate-500'
                      : useTenantScope
                      ? 'bg-amber-500/20 text-amber-300 font-bold border border-amber-500/30 cursor-pointer'
                      : 'text-slate-400 hover:text-slate-200 cursor-pointer'
                  }`}
                  title={
                    targetProjectId
                      ? `Scope strictly to active tenant project ${targetProjectBadge}`
                      : 'Select a project to query private tenant documents'
                  }
                >
                  Tenant Project ({targetProjectId ? targetProjectBadge : 'None selected'})
                </button>
              </div>
            </div>

            <form onSubmit={handleQuerySubmit} className="space-y-3">
              <div className="relative">
                <textarea
                  rows={3}
                  value={queryInput}
                  onChange={(e) => setQueryInput(e.target.value)}
                  placeholder="Ask an exact compliance, KYC, AML, or supervisory obligation question..."
                  className="w-full bg-[#121214] border border-slate-800 rounded-xl p-4 text-sm text-slate-100 placeholder-slate-500 focus:outline-none focus:border-amber-500/60 focus:ring-2 focus:ring-amber-500/10 transition-all resize-y leading-relaxed"
                />
              </div>

              {/* Quick Prompts */}
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="text-slate-500 font-mono text-[11px] font-bold">SUGGESTED:</span>
                {[
                  'CDD verification timelines under MLR 2017',
                  'Enhanced Due Diligence for PEPs under Regulation 33',
                  'FCA SYSC 6.1 financial crime systems & controls',
                ].map((sample) => (
                  <button
                    key={sample}
                    type="button"
                    onClick={() => {
                      setQueryInput(sample);
                    }}
                    className="px-2.5 py-1 rounded-md border border-slate-800 bg-[#121214] hover:bg-slate-800 text-slate-300 hover:text-white transition-colors cursor-pointer text-[11px]"
                  >
                    "{sample}"
                  </button>
                ))}
              </div>

              {/* Submit Action */}
              <div className="flex items-center justify-between pt-2">
                <div className="text-[11px] text-slate-500 font-mono">
                  {useTenantScope && targetProjectId ? (
                    <span>Scoping query to tenant ID: <strong className="text-amber-400">{targetProjectBadge}</strong></span>
                  ) : (
                    <span>Scoping query to: <strong className="text-emerald-400">Public Regulatory Knowledge Base</strong></span>
                  )}
                </div>

                <button
                  type="submit"
                  disabled={isQuerying || !queryInput.trim()}
                  className="px-6 py-2.5 rounded-xl bg-[#e6a13d] hover:bg-[#d8932f] disabled:opacity-50 text-slate-950 font-bold text-xs sm:text-sm flex items-center gap-2 shadow-md cursor-pointer transition-colors"
                >
                  {isQuerying ? (
                    <>
                      <RefreshCw className="w-4 h-4 animate-spin" />
                      <span>Retrieving Evidence...</span>
                    </>
                  ) : (
                    <>
                      <span>Query Evidence Corpus</span>
                      <ArrowRight className="w-4 h-4" />
                    </>
                  )}
                </button>
              </div>
            </form>
          </div>

          {/* QUERY ERROR NOTIFICATION */}
          {queryError && (
            <div className="rounded-xl border border-rose-900/80 bg-rose-950/30 p-4 text-xs sm:text-sm text-rose-300 flex items-start gap-3">
              <ShieldAlert className="w-5 h-5 text-rose-400 shrink-0 mt-0.5" />
              <div>
                <p className="font-bold">Query Execution Warning</p>
                <p className="mt-0.5 opacity-90">{queryError}</p>
              </div>
            </div>
          )}

          {/* QUERY IN PROGRESS LOADING */}
          {isQuerying && (
            <div className="rounded-2xl border border-slate-800/90 bg-[#161619] p-10 text-center shadow-xl space-y-3 animate-fadeIn">
              <RefreshCw className="w-8 h-8 text-amber-400 animate-spin mx-auto" />
              <h3 className="text-base font-bold text-white">Performing Semantic Regulatory Retrieval...</h3>
              <p className="text-xs text-slate-400">
                Searching statutory corpora, policy attachments, and calculating grounded relevance scores.
              </p>
            </div>
          )}

          {/* QUERY READY PROMPT */}
          {!queryResult && !isQuerying && !queryError && (
            <div className="rounded-2xl border border-slate-800/90 bg-[#161619] p-8 text-center shadow-xl space-y-3 animate-fadeIn">
              <Sparkles className="w-8 h-8 text-amber-400 mx-auto opacity-80" />
              <h3 className="text-base font-bold text-white">Grounded Regulatory Analysis Ready</h3>
              <p className="text-xs sm:text-sm text-slate-400 max-w-lg mx-auto">
                Enter your compliance question above and click <strong>Analyze with Grounded RAG</strong> to retrieve relevant statutory provisions, verify candidate evidence, and inspect citations.
              </p>
            </div>
          )}

          {/* QUERY RESULTS WORKSPACE */}
          {queryResult && !isQuerying && (
            <div className="space-y-6">
              {/* RESULT STATUS & METRICS ROW */}
              <div className="rounded-2xl border border-slate-800/90 bg-[#161619] p-6 shadow-xl space-y-5">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-slate-800">
                  <div className="flex items-center gap-3 flex-wrap">
                    <span className="text-[11px] font-mono uppercase tracking-wider text-slate-400 font-bold">
                      RESULT STATUS:
                    </span>

                    {/* STATUS BADGE - Supports both AI/RAG statuses (GROUNDED) and Gateway mappings (SUCCESS, CONFLICT_DETECTED) */}
                    {(queryResult.status === 'GROUNDED' || queryResult.status === 'SUCCESS') && queryResult.grounded && (
                      <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold border border-emerald-800/80 bg-emerald-950/60 text-emerald-400">
                        <span className="w-2 h-2 rounded-full bg-emerald-400" />
                        <span>Evidence retrieved ({queryResult.status})</span>
                      </span>
                    )}

                    {queryResult.status === 'CONFLICT_DETECTED' && queryResult.grounded && (
                      <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold border border-amber-800/80 bg-amber-950/60 text-amber-300">
                        <AlertTriangle className="w-3.5 h-3.5 text-amber-400" />
                        <span>Grounded — Regulatory overlaps detected</span>
                      </span>
                    )}

                    {queryResult.status === 'INSUFFICIENT_EVIDENCE' && (
                      <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold border border-amber-800/80 bg-amber-950/60 text-amber-300">
                        <AlertTriangle className="w-3.5 h-3.5 text-amber-400" />
                        <span>Insufficient evidence</span>
                      </span>
                    )}

                    {queryResult.status === 'OUT_OF_SCOPE' && (
                      <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold border border-slate-700 bg-slate-800 text-slate-300">
                        <HelpCircle className="w-3.5 h-3.5 text-slate-400" />
                        <span>Outside current knowledge-base scope</span>
                      </span>
                    )}

                    {queryResult.status === 'UNAPPROVED_EVIDENCE' && (
                      <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold border border-amber-800 bg-amber-950 text-amber-400">
                        <AlertTriangle className="w-3.5 h-3.5 text-amber-400" />
                        <span>Evidence pending approval</span>
                      </span>
                    )}

                    {queryResult.status === 'CONFLICTING_EVIDENCE' && (
                      <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold border border-rose-800/80 bg-rose-950/60 text-rose-300">
                        <AlertTriangle className="w-3.5 h-3.5 text-rose-400" />
                        <span>Conflicting evidence — human review required</span>
                      </span>
                    )}

                    {queryResult.status === 'INSUFFICIENT_RETRIEVED_EVIDENCE' && (
                      <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold border border-amber-800/80 bg-amber-950/60 text-amber-300">
                        <AlertTriangle className="w-3.5 h-3.5 text-amber-400" />
                        <span>Insufficient retrieved evidence</span>
                      </span>
                    )}

                    {queryResult.status === 'GAP_DETECTED' && (
                      <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold border border-amber-800/80 bg-amber-950/60 text-amber-300">
                        <AlertTriangle className="w-3.5 h-3.5 text-amber-400" />
                        <span>Evidence gap detected</span>
                      </span>
                    )}

                    {queryResult.status &&
                      ![
                        'GROUNDED',
                        'SUCCESS',
                        'CONFLICT_DETECTED',
                        'INSUFFICIENT_EVIDENCE',
                        'OUT_OF_SCOPE',
                        'UNAPPROVED_EVIDENCE',
                        'CONFLICTING_EVIDENCE',
                        'INSUFFICIENT_RETRIEVED_EVIDENCE',
                        'GAP_DETECTED',
                      ].includes(queryResult.status) && (
                        <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold border border-slate-700 bg-slate-800 text-slate-200 font-mono">
                          <span>{queryResult.status}</span>
                        </span>
                      )}
                  </div>

                  {/* Request ID Traceability */}
                  {queryResult.request_id && (
                    <div className="flex items-center gap-2 text-xs font-mono text-slate-400">
                      <span>TRACE ID:</span>
                      <span className="px-2 py-0.5 rounded bg-[#121214] border border-slate-800 text-slate-200">
                        {queryResult.request_id}
                      </span>
                      <button
                        type="button"
                        onClick={() => handleCopy(queryResult.request_id, 'trace_id')}
                        className="text-slate-500 hover:text-slate-300 p-1 cursor-pointer"
                        title="Copy Request ID"
                      >
                        {copiedId === 'trace_id' ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                      </button>
                    </div>
                  )}
                </div>

                {/* Grounding & Low-Confidence / Routing Notice */}
                {(queryResult.metadata?.requires_human_review ||
                  !queryResult.grounded ||
                  [
                    'INSUFFICIENT_EVIDENCE',
                    'INSUFFICIENT_RETRIEVED_EVIDENCE',
                    'GAP_DETECTED',
                    'UNAPPROVED_EVIDENCE',
                    'CONFLICTING_EVIDENCE',
                    'OUT_OF_SCOPE',
                  ].includes(queryResult.status)) && (
                  <div className="p-3.5 rounded-xl border border-amber-800/60 bg-amber-950/30 text-amber-200 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3 animate-fadeIn">
                    <div className="flex items-center gap-2.5">
                      <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
                      <span>No grounded evidence found in active supervisory corpus. Routed to Human Review queue.</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setActiveTabMode('review')}
                      className="px-3 py-1.5 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 border border-amber-500/40 text-xs font-semibold shrink-0 cursor-pointer transition-colors"
                    >
                      Open Human Review Queue
                    </button>
                  </div>
                )}

                {/* 4 SUMMARY STATS (Section 3: Evidence summary) */}
                <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                  <div className="p-4 rounded-xl border border-slate-800 bg-[#121214]">
                    <div className="text-[10px] font-mono uppercase tracking-wider text-slate-400">
                      RETRIEVED CHUNKS
                    </div>
                    <div className="text-2xl font-extrabold text-white mt-1">
                      {String(queryResult.metadata?.retrieved_count || queryResult.retrieved_evidence?.length || 0).padStart(2, '0')}
                    </div>
                    <div className="text-[11px] text-slate-500 mt-0.5">Top-k semantic matches</div>
                  </div>

                  <div className="p-4 rounded-xl border border-slate-800 bg-[#121214]">
                    <div className="text-[10px] font-mono uppercase tracking-wider text-slate-400">
                      OFFICIAL CITATIONS
                    </div>
                    <div className="text-2xl font-extrabold text-white mt-1">
                      {String(queryResult.metadata?.citation_count || queryResult.citations?.length || 0).padStart(2, '0')}
                    </div>
                    <div className="text-[11px] text-slate-500 mt-0.5">Primary regulatory sources</div>
                  </div>

                  <div className="p-4 rounded-xl border border-slate-800 bg-[#121214]">
                    <div className="text-[10px] font-mono uppercase tracking-wider text-slate-400">
                      RELATIONSHIPS / OVERLAPS
                    </div>
                    <div className="text-2xl font-extrabold text-amber-400 mt-1">
                      {String(queryResult.metadata?.conflict_count || queryResult.conflicts?.length || 0).padStart(2, '0')}
                    </div>
                    <div className="text-[11px] text-slate-500 mt-0.5">Cross-rule analysis</div>
                  </div>

                  <div className="p-4 rounded-xl border border-slate-800 bg-[#121214]">
                    <div className="text-[10px] font-mono uppercase tracking-wider text-slate-400">
                      APPROVED EVIDENCE
                    </div>
                    <div className="text-2xl font-extrabold text-amber-400 mt-1">
                      {String(queryResult.metadata?.approved_evidence_count || 0).padStart(2, '0')}
                    </div>
                    <div className="text-[11px] text-amber-400/80 mt-0.5">
                      {Number(queryResult.metadata?.approved_evidence_count || 0) > 0
                        ? 'Approved evidence chunks'
                        : 'Pending SME validation'}
                    </div>
                  </div>
                </div>

                {/* DEF-27: PROMINENT AMBER WARNING CARD FOR UNAPPROVED / INSUFFICIENT EVIDENCE */}
                {(['INSUFFICIENT_EVIDENCE', 'INSUFFICIENT_RETRIEVED_EVIDENCE', 'CONFLICTING_EVIDENCE', 'GAP_DETECTED'].includes(queryResult.status) ||
                  queryResult.metadata?.requires_human_review) && (
                  <div className="rounded-xl border border-amber-500/80 bg-amber-950/40 p-5 text-amber-200 flex items-start gap-3 shadow-lg">
                    <AlertTriangle className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
                    <div className="space-y-1">
                      <p className="font-bold text-amber-300 text-sm">
                        Insufficient approved evidence — query automatically routed to human compliance verification
                      </p>
                      <p className="text-xs text-amber-200/90 leading-relaxed font-normal">
                        Per regulatory governance protocols, automated synthesis is restricted when source evidence has not received qualified human sign-off. This query has been entered into the Compliance Verification Queue.
                      </p>
                    </div>
                  </div>
                )}
              </div>

              {/* MAIN SYNTHESIZED ANSWER OR EVIDENCE GAP PANEL */}
              {queryResult.status !== 'INSUFFICIENT_EVIDENCE' && !queryResult.metadata?.requires_human_review && queryResult.answer ? (
                <div className="rounded-2xl border border-slate-800/90 bg-[#161619] p-6 sm:p-7 shadow-xl space-y-3">
                  <div className="text-[11px] font-mono uppercase tracking-wider text-amber-400 font-bold">
                    SYNTHESIZED REGULATORY ANSWER
                  </div>
                  <div className="text-sm sm:text-base text-slate-100 font-medium leading-relaxed bg-[#121214] p-5 rounded-xl border border-slate-800">
                    {queryResult.answer}
                  </div>
                </div>
              ) : queryResult.gap ? (
                <div className="rounded-2xl border border-amber-900/60 bg-amber-950/20 p-6 sm:p-7 shadow-xl space-y-4">
                  <div className="flex items-center gap-2 text-amber-400 text-xs font-mono font-bold tracking-wider uppercase">
                    <AlertTriangle className="w-4 h-4" />
                    <span>Evidence Gap Identified ({queryResult.gap.gap_type || 'GAP_DETECTED'})</span>
                  </div>

                  <div className="text-sm text-slate-200 leading-relaxed font-medium">
                    {queryResult.gap.user_safe_message || queryResult.gap.message}
                  </div>

                  {queryResult.gap.recommended_next_action && (
                    <div className="p-4 rounded-xl border border-amber-900/50 bg-[#121214] text-xs space-y-1">
                      <span className="text-[10px] font-mono font-bold text-amber-400 uppercase tracking-wider block">
                        RECOMMENDED NEXT ACTION:
                      </span>
                      <p className="text-slate-300 font-normal">
                        {queryResult.gap.recommended_next_action}
                      </p>
                    </div>
                  )}

                  {onNavigateTab && (
                    <div className="pt-2">
                      <button
                        type="button"
                        onClick={() => onNavigateTab('Project Details')}
                        className="px-4 py-2 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 text-xs font-bold border border-amber-500/40 cursor-pointer transition-colors"
                      >
                        Navigate to Project Documents &rarr;
                      </button>
                    </div>
                  )}
                </div>
              ) : null}

              {/* DETAILED EVIDENCE TABS (Section 3: Retrieved evidence, Citations, Provenance, Conflicts, Gaps) */}
              <div className="rounded-2xl border border-slate-800/90 bg-[#161619] shadow-xl overflow-hidden">
                {/* Tab Header */}
                <div className="flex flex-wrap border-b border-slate-800 bg-[#121214] px-4 pt-2">
                  {[
                    { id: 'evidence', label: 'Retrieved Evidence', count: queryResult.retrieved_evidence?.length },
                    { id: 'citations', label: 'Citations', count: queryResult.citations?.length },
                    { id: 'provenance', label: 'Provenance Table', count: queryResult.provenance?.length },
                    { id: 'conflicts', label: 'Conflicts & Overlaps', count: queryResult.conflicts?.length },
                    { id: 'gaps', label: 'Evidence Gaps', count: queryResult.gap ? 1 : 0 },
                  ].map((subTab) => (
                    <button
                      key={subTab.id}
                      type="button"
                      onClick={() => setEvidenceActiveSubTab(subTab.id)}
                      className={`px-4 py-3 text-xs sm:text-sm font-bold border-b-2 flex items-center gap-2 transition-colors cursor-pointer ${
                        evidenceActiveSubTab === subTab.id
                          ? 'border-amber-500 text-amber-400 bg-[#161619]'
                          : 'border-transparent text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      <span>{subTab.label}</span>
                      {subTab.count !== undefined && (
                        <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-slate-800 text-slate-300 border border-slate-700">
                          {subTab.count}
                        </span>
                      )}
                    </button>
                  ))}
                </div>

                <div className="p-6">
                  {/* TAB 1: RETRIEVED EVIDENCE CARDS (Section 7: Recommended evidence card) */}
                  {evidenceActiveSubTab === 'evidence' && (
                    <div className="space-y-4">
                      {(!queryResult.retrieved_evidence || queryResult.retrieved_evidence.length === 0) ? (
                        <div className="text-center py-8 text-slate-500 text-sm">
                          No evidence chunks retrieved for this query.
                        </div>
                      ) : (
                        queryResult.retrieved_evidence.map((chunk, idx) => (
                          <div
                            key={chunk.chunk_id || idx}
                            className="rounded-xl border border-slate-800 bg-[#121214] p-5 space-y-4 hover:border-slate-700 transition-colors"
                          >
                            {/* Header: Regulation Name & Article */}
                            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-800/80 pb-3">
                              <div>
                                <span className="text-sm sm:text-base font-extrabold text-white">
                                  {chunk.regulation} · {chunk.section_article}
                                </span>
                                <div className="text-xs text-slate-400 mt-0.5 font-medium">
                                  {chunk.title} {chunk.regulator && `(${chunk.regulator})`} · {chunk.jurisdiction || 'United Kingdom'}
                                </div>
                              </div>

                              {/* Approval Status Badge (Section 6: is_approved_for_rag rule) */}
                              <div>
                                {chunk.is_approved_for_rag ? (
                                  <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold border border-emerald-800/80 bg-emerald-950/60 text-emerald-400">
                                    <CheckCircle2 className="w-3.5 h-3.5" />
                                    <span>Approved for RAG</span>
                                  </span>
                                ) : (
                                  <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold border border-amber-800/80 bg-amber-950/40 text-amber-300">
                                    <AlertTriangle className="w-3.5 h-3.5 text-amber-400" />
                                    <span>Pending SME validation – not approved for RAG</span>
                                  </span>
                                )}
                              </div>
                            </div>

                            {/* Excerpt Text */}
                            <div className="p-4 rounded-lg bg-[#0c0e12] border border-slate-800/80 text-xs sm:text-sm text-slate-200 leading-relaxed font-mono">
                              "{chunk.text}"
                            </div>

                            {/* Metadata & Traceability Row */}
                            <div className="flex flex-wrap items-center justify-between gap-3 text-xs pt-1">
                              <div className="flex items-center gap-3 flex-wrap">
                                {/* Similarity Score Rule: Retrieval relevance signal, not legal confidence! */}
                                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-slate-900 border border-slate-800 font-mono text-slate-300">
                                  <span>Retrieval Similarity:</span>
                                  <strong className="text-amber-400">{chunk.similarity_score}</strong>
                                </span>

                                <span className="font-mono text-slate-400 text-[11px]">
                                  CHUNK: <strong>{chunk.chunk_id}</strong>
                                </span>

                                <span className="font-mono text-slate-400 text-[11px]">
                                  SOURCE: <strong>{chunk.source_id}</strong>
                                </span>

                                {chunk.corpus_source && (
                                  <span
                                    className={`inline-flex items-center px-2 py-0.5 rounded text-[10px] font-mono font-bold border ${
                                      chunk.corpus_source === 'TENANT_PRIVATE'
                                        ? 'border-amber-700/70 bg-amber-950/50 text-amber-300'
                                        : 'border-sky-800/70 bg-sky-950/50 text-sky-300'
                                    }`}
                                  >
                                    {chunk.corpus_source}
                                  </span>
                                )}

                                {(chunk.tenant_id || chunk.project_id) && (
                                  <span className="font-mono text-slate-400 text-[11px]">
                                    SCOPE: <strong>{chunk.project_id || chunk.tenant_id}</strong>
                                  </span>
                                )}
                              </div>

                              {/* Official Legal Source Link */}
                              {chunk.official_source && (
                                <a
                                  href={chunk.official_source}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex items-center gap-1.5 text-xs text-amber-400 hover:text-amber-300 font-semibold transition-colors"
                                >
                                  <span>Official Legal Source</span>
                                  <ExternalLink className="w-3.5 h-3.5" />
                                </a>
                              )}
                            </div>
                          </div>
                        ))
                      )}
                    </div>
                  )}

                  {/* TAB 2: CITATIONS */}
                  {evidenceActiveSubTab === 'citations' && (
                    <div className="space-y-3">
                      {(!queryResult.citations || queryResult.citations.length === 0) ? (
                        <div className="text-center py-8 text-slate-500 text-sm">
                          No citations generated.
                        </div>
                      ) : (
                        queryResult.citations.map((cit, idx) => (
                          <div
                            key={cit.citation_id || idx}
                            className="rounded-xl border border-slate-800 bg-[#121214] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
                          >
                            <div className="space-y-1">
                              <div className="text-sm font-bold text-white">
                                {cit.formatted_citation}
                              </div>
                              <div className="text-xs text-slate-400">
                                {cit.regulator} · {cit.jurisdiction} · {cit.version_date || 'Current'}
                              </div>
                            </div>

                            <div className="flex items-center gap-3 shrink-0">
                              <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-amber-950/40 border border-amber-800/60 text-amber-300">
                                {cit.is_approved_for_rag ? 'Approved' : 'Pending SME Review'}
                              </span>

                              {cit.official_source && (
                                <a
                                  href={cit.official_source}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-700 bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold transition-colors"
                                >
                                  <span>View Source</span>
                                  <ExternalLink className="w-3 h-3" />
                                </a>
                              )}
                            </div>
                          </div>
                        ))
                      )}
                    </div>
                  )}

                  {/* TAB 3: PROVENANCE TABLE */}
                  {evidenceActiveSubTab === 'provenance' && (
                    <div className="overflow-x-auto rounded-xl border border-slate-800 bg-[#121214]">
                      <table className="w-full text-left text-xs border-collapse min-w-[700px]">
                        <thead>
                          <tr className="border-b border-slate-800 bg-slate-900/60 text-[10px] font-mono font-bold uppercase tracking-wider text-slate-400">
                            <th className="py-3 px-4">RECORD ID</th>
                            <th className="py-3 px-4">CHUNK ID</th>
                            <th className="py-3 px-4">REGULATION / SECTION</th>
                            <th className="py-3 px-4">REGULATOR</th>
                            <th className="py-3 px-4">SIMILARITY</th>
                            <th className="py-3 px-4">GOVERNANCE</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-800/60 font-medium">
                          {(!queryResult.provenance || queryResult.provenance.length === 0) ? (
                            <tr>
                              <td colSpan={6} className="py-8 text-center text-slate-500">
                                No provenance lineage recorded.
                              </td>
                            </tr>
                          ) : (
                            queryResult.provenance.map((p, idx) => (
                              <tr key={idx} className="hover:bg-slate-800/30 transition-colors">
                                <td className="py-3 px-4 font-mono text-amber-400">{p.record_id || p.recordId || '—'}</td>
                                <td className="py-3 px-4 font-mono text-slate-300">{p.chunk_id || '—'}</td>
                                <td className="py-3 px-4 text-white font-semibold">
                                  {p.regulation || p.title || p.sourceId || p.source_id || 'Regulatory Corpus'} ({p.section_article || p.section || '—'})
                                </td>
                                <td className="py-3 px-4 text-slate-400">{p.regulator || '—'}</td>
                                <td className="py-3 px-4 font-mono text-amber-400 font-bold">{p.similarity_score ?? '—'}</td>
                                <td className="py-3 px-4">
                                  <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-amber-950/40 text-amber-300 border border-amber-800/50">
                                    {p.validation_status || p.validationStatus || 'VALIDATED'}
                                  </span>
                                </td>
                              </tr>
                            ))
                          )}
                        </tbody>
                      </table>
                    </div>
                  )}

                  {/* TAB 4: CONFLICTS & RELATIONSHIPS */}
                  {evidenceActiveSubTab === 'conflicts' && (
                    <div className="space-y-4">
                      {(!queryResult.conflicts || queryResult.conflicts.length === 0) ? (
                        <div className="text-center py-8 text-slate-500 text-sm">
                          No regulatory conflicts or overlaps identified for this query.
                        </div>
                      ) : (
                        queryResult.conflicts.map((conf, idx) => {
                          const confId = conf.conflict_id || conf.conflictId || `CONF-${idx + 1}`;
                          const confType = conf.conflict_type || conf.contradictionType || 'OVERLAP';
                          const source1 = conf.source_1 || conf.advisorA?.name || 'Source 1';
                          const source2 = conf.source_2 || conf.advisorB?.name || 'Source 2';
                          const comparisonText =
                            conf.requirement_comparison ||
                            conf.summary ||
                            conf.message ||
                            conf.advisorA?.recommendation ||
                            conf.relationship ||
                            'Regulatory rule comparison recorded.';
                          return (
                            <div
                              key={confId || idx}
                              className="rounded-xl border border-slate-800 bg-[#121214] p-5 space-y-3"
                            >
                              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-800/80 pb-3">
                                <div className="flex items-center gap-2">
                                  <span className="font-mono text-xs font-bold text-amber-400">{confId}</span>
                                  <span className="text-slate-500">·</span>
                                  <span className="text-sm font-bold text-white">{conf.topic || 'Regulatory Overlap'}</span>
                                </div>

                                <div>
                                  {confType === 'OVERLAP' || confType === 'REGULATORY_OVERLAP' ? (
                                    <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-bold border border-blue-800/80 bg-blue-950/40 text-blue-300">
                                      <span>Complementary Overlap ({confType})</span>
                                    </span>
                                  ) : (
                                    <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-bold border border-rose-800/80 bg-rose-950/40 text-rose-300">
                                      <span>{confType || 'Potential Contradiction'}</span>
                                    </span>
                                  )}
                                </div>
                              </div>

                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs font-mono">
                                <div className="p-3 rounded bg-slate-900 border border-slate-800">
                                  <span className="text-slate-400 font-bold block mb-1">SOURCE 1:</span>
                                  <span className="text-white font-semibold">{source1}</span>
                                </div>
                                <div className="p-3 rounded bg-slate-900 border border-slate-800">
                                  <span className="text-slate-400 font-bold block mb-1">SOURCE 2:</span>
                                  <span className="text-white font-semibold">{source2}</span>
                                </div>
                              </div>

                              <div className="text-xs text-slate-300 leading-relaxed pt-1">
                                {comparisonText}
                              </div>
                            </div>
                          );
                        })
                      )}
                    </div>
                  )}

                  {/* TAB 5: EVIDENCE GAPS */}
                  {evidenceActiveSubTab === 'gaps' && (
                    <div>
                      {queryResult.gap ? (
                        <div className="rounded-xl border border-amber-900/60 bg-[#121214] p-5 space-y-3">
                          <div className="flex items-center gap-2 text-amber-400 text-xs font-bold font-mono">
                            <AlertTriangle className="w-4 h-4" />
                            <span>GAP TYPE: {queryResult.gap.gap_type}</span>
                          </div>
                          <p className="text-sm text-slate-200">{queryResult.gap.message}</p>
                          <div className="text-xs text-slate-400 font-mono">
                            NATURE: {queryResult.gap.coverage_nature || 'PARTIAL'}
                          </div>
                          {queryResult.gap.recommended_next_action && (
                            <div className="p-3 rounded bg-amber-950/20 border border-amber-900/50 text-xs text-amber-200">
                              <strong>Recommended Action:</strong> {queryResult.gap.recommended_next_action}
                            </div>
                          )}
                        </div>
                      ) : (
                        <div className="text-center py-8 text-slate-500 text-sm">
                          No evidence gaps detected. All query concepts mapped to indexed regulatory chunks.
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* DEF-27: HUMAN REVIEW QUEUE SUB-PANEL */}
          <div className="rounded-2xl border border-slate-800/90 bg-[#161619] p-6 sm:p-7 shadow-xl space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-800 pb-4">
              <div>
                <h3 className="text-base font-bold text-white flex items-center gap-2">
                  <ShieldAlert className="w-5 h-5 text-amber-400" />
                  <span>Human Review Queue</span>
                  {humanReviews.length > 0 && (
                    <span className="text-xs font-mono px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-300 border border-amber-500/30">
                      {humanReviews.length} Pending
                    </span>
                  )}
                </h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  Unapproved evidence chunks and low-confidence queries automatically routed for human compliance verification.
                </p>
              </div>

              <button
                type="button"
                onClick={refreshHumanReviews}
                disabled={isLoadingReviews}
                className="px-3 py-1.5 rounded-lg border border-slate-800 bg-[#121214] hover:bg-slate-800 text-slate-300 hover:text-white text-xs font-medium flex items-center gap-2 cursor-pointer transition-colors"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isLoadingReviews ? 'animate-spin' : ''}`} />
                <span>Refresh Queue</span>
              </button>
            </div>

            {renderHumanReviewList(true)}
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* VIEW 2: ADVISOR ADVICE COMPARISON WORKSPACE (POST /api/v1/compare)         */}
      {/* ========================================================================= */}
      {activeTabMode === 'compare' && (
        <div className="space-y-6">
          {/* COMPARISON HEADER BAR */}
          <div className="rounded-2xl border border-slate-800/90 bg-[#161619] p-6 shadow-xl space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-800 pb-4">
              <div>
                <h2 className="text-lg font-bold text-white flex items-center gap-2">
                  <GitCompare className="w-5 h-5 text-amber-400" />
                  <span>Advisor Position Comparative Analysis</span>
                </h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  Automated conflict detection and statutory relationship mapping between independent advisory opinions.
                </p>
              </div>

              {compareResult?.comparison_id && (
                <div className="flex items-center gap-2 text-xs font-mono text-slate-400">
                  <span>COMPARISON ID:</span>
                  <span className="px-2 py-0.5 rounded bg-[#121214] border border-slate-800 text-amber-400 font-bold">
                    {compareResult.comparison_id}
                  </span>
                  <button
                    type="button"
                    onClick={() => handleCopy(compareResult.comparison_id, 'compare_id')}
                    className="text-slate-500 hover:text-slate-300 p-1 cursor-pointer"
                    title="Copy Comparison ID"
                  >
                    {copiedId === 'compare_id' ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                  </button>
                </div>
              )}
            </div>

            {/* Advice Pair & Topic Selector */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] font-mono uppercase tracking-wider text-slate-400 font-bold mb-1.5">
                  FIRST ADVICE RECORD
                </label>
                <select
                  value={compareAdvice1Id}
                  onChange={(e) => setCompareAdvice1Id(e.target.value)}
                  className="w-full bg-[#121214] border border-slate-800 rounded-xl px-4 py-2.5 text-xs sm:text-sm text-slate-100 focus:outline-none focus:border-amber-500/60"
                >
                  <option value="">Select first advice submission...</option>
                  {projectAdviceOptions.map((adv) => {
                    const id = String(adv.advice_id ?? adv.id);
                    return (
                      <option key={id} value={id}>
                        #{id} · {adv.advisor_name || 'Advisor'} — {adv.title || 'Advice'}
                      </option>
                    );
                  })}
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-mono uppercase tracking-wider text-slate-400 font-bold mb-1.5">
                  SECOND ADVICE RECORD
                </label>
                <select
                  value={compareAdvice2Id}
                  onChange={(e) => setCompareAdvice2Id(e.target.value)}
                  className="w-full bg-[#121214] border border-slate-800 rounded-xl px-4 py-2.5 text-xs sm:text-sm text-slate-100 focus:outline-none focus:border-amber-500/60"
                >
                  <option value="">Select second advice submission...</option>
                  {projectAdviceOptions.map((adv) => {
                    const id = String(adv.advice_id ?? adv.id);
                    return (
                      <option key={id} value={id}>
                        #{id} · {adv.advisor_name || 'Advisor'} — {adv.title || 'Advice'}
                      </option>
                    );
                  })}
                </select>
              </div>
            </div>

            {projectAdviceOptions.length < 2 && (
              <div className="p-3 rounded-xl border border-amber-800/50 bg-amber-950/20 text-xs text-amber-300">
                At least two submitted advice records on the active project are required for side-by-side comparison.
              </div>
            )}

            {/* Topic & Compare Trigger */}
            <div className="flex flex-col sm:flex-row items-center gap-3">
              <div className="flex-1 w-full">
                <label className="block text-[11px] font-mono uppercase tracking-wider text-slate-400 font-bold mb-1.5">
                  COMPARATIVE REGULATORY TOPIC
                </label>
                <input
                  type="text"
                  value={compareTopic}
                  onChange={(e) => setCompareTopic(e.target.value)}
                  className="w-full bg-[#121214] border border-slate-800 rounded-xl px-4 py-2.5 text-xs sm:text-sm text-slate-100 focus:outline-none focus:border-amber-500/60"
                />
              </div>

              <div className="shrink-0 pt-5">
                <button
                  type="button"
                  onClick={handleCompareSubmit}
                  disabled={isComparing || !compareAdvice1Id || !compareAdvice2Id || compareAdvice1Id === compareAdvice2Id}
                  className="px-6 py-2.5 rounded-xl bg-[#e6a13d] hover:bg-[#d8932f] disabled:opacity-50 text-slate-950 font-bold text-xs sm:text-sm flex items-center gap-2 shadow-md cursor-pointer transition-colors"
                >
                  {isComparing ? (
                    <>
                      <RefreshCw className="w-4 h-4 animate-spin" />
                      <span>Comparing Positions...</span>
                    </>
                  ) : (
                    <>
                      <span>{compareResult ? 'Re-Run Comparison' : 'Run Comparison'}</span>
                      <RefreshCw className="w-4 h-4" />
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>

          {/* COMPARISON LOADING */}
          {isComparing && (
            <div className="rounded-2xl border border-slate-800/90 bg-[#161619] p-10 text-center shadow-xl space-y-3 animate-fadeIn">
              <RefreshCw className="w-8 h-8 text-amber-400 animate-spin mx-auto" />
              <h3 className="text-base font-bold text-white">Comparing Advisor Positions...</h3>
              <p className="text-xs text-slate-400">
                Retrieving independent advisor opinions, detecting regulatory conflicts, and mapping statutory references.
              </p>
            </div>
          )}

          {/* COMPARISON PROMPT */}
          {!compareResult && !isComparing && (
            <div className="rounded-2xl border border-slate-800/90 bg-[#161619] p-8 text-center shadow-xl space-y-3 animate-fadeIn">
              <GitCompare className="w-8 h-8 text-amber-400 mx-auto opacity-80" />
              <h3 className="text-base font-bold text-white">Compare Advisor Recommendations</h3>
              <p className="text-xs sm:text-sm text-slate-400 max-w-lg mx-auto">
                Select a regulatory topic above and click <strong>Compare</strong> to perform side-by-side opinion analysis and conflict detection.
              </p>
            </div>
          )}

          {/* COMPARISON RESULTS WORKSPACE */}
          {compareResult && !isComparing && (
            <div className="space-y-6">
              {/* SIDE-BY-SIDE ADVISOR PANELS (Section 5) */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                {/* Advisor 1 Panel */}
                <div className="rounded-2xl border border-slate-800 bg-[#161619] p-6 space-y-4 shadow-xl">
                  <div className="flex items-center justify-between border-b border-slate-800 pb-3">
                    <div>
                      <span className="text-[10px] font-mono text-amber-400 uppercase tracking-wider font-bold">
                        ADVISOR 1 · {compareResult.advisor_1?.advice_id}
                      </span>
                      <h3 className="text-base font-bold text-white mt-0.5">
                        {compareResult.advisor_1?.advisor_name}
                      </h3>
                      <p className="text-xs text-slate-400">
                        {compareResult.advisor_1?.firm || compareResult.advisor_1?.organization || 'Independent Advisory'}
                        {compareResult.advisor_1?.domain ? ` (${compareResult.advisor_1.domain})` : ''}
                      </p>
                    </div>
                    {(compareResult.advisor_1?.source_ref || compareResult.advisor_1?.source_reference) && (
                      <span className="text-xs font-mono px-2 py-0.5 rounded bg-slate-800 text-slate-300 border border-slate-700">
                        {compareResult.advisor_1?.source_ref || compareResult.advisor_1?.source_reference}
                      </span>
                    )}
                  </div>

                  <div className="p-4 rounded-xl bg-[#121214] border border-slate-800 text-xs sm:text-sm text-slate-200 leading-relaxed font-normal">
                    "{compareResult.advisor_1?.advice_text}"
                  </div>
                </div>

                {/* Advisor 2 Panel */}
                <div className="rounded-2xl border border-slate-800 bg-[#161619] p-6 space-y-4 shadow-xl">
                  <div className="flex items-center justify-between border-b border-slate-800 pb-3">
                    <div>
                      <span className="text-[10px] font-mono text-amber-400 uppercase tracking-wider font-bold">
                        ADVISOR 2 · {compareResult.advisor_2?.advice_id}
                      </span>
                      <h3 className="text-base font-bold text-white mt-0.5">
                        {compareResult.advisor_2?.advisor_name}
                      </h3>
                      <p className="text-xs text-slate-400">
                        {compareResult.advisor_2?.firm || compareResult.advisor_2?.organization || 'Independent Advisory'}
                        {compareResult.advisor_2?.domain ? ` (${compareResult.advisor_2.domain})` : ''}
                      </p>
                    </div>
                    {(compareResult.advisor_2?.source_ref || compareResult.advisor_2?.source_reference) && (
                      <span className="text-xs font-mono px-2 py-0.5 rounded bg-slate-800 text-slate-300 border border-slate-700">
                        {compareResult.advisor_2?.source_ref || compareResult.advisor_2?.source_reference}
                      </span>
                    )}
                  </div>

                  <div className="p-4 rounded-xl bg-[#121214] border border-slate-800 text-xs sm:text-sm text-slate-200 leading-relaxed font-normal">
                    "{compareResult.advisor_2?.advice_text}"
                  </div>
                </div>
              </div>

              {/* DIFFERENCES & CONTRADICTIONS ANALYSIS (Section 5 & 6) */}
              <div className="rounded-2xl border border-slate-800/90 bg-[#161619] p-6 sm:p-7 shadow-xl space-y-4">
                <div className="flex items-center justify-between border-b border-slate-800 pb-3">
                  <h3 className="text-base font-bold text-white flex items-center gap-2">
                    <Scale className="w-4 h-4 text-amber-400" />
                    <span>Factual Difference Analysis</span>
                  </h3>

                  <div>
                    {compareResult.differences?.[0]?.is_contradiction ? (
                      <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold border border-rose-800/80 bg-rose-950/40 text-rose-300">
                        <AlertTriangle className="w-3.5 h-3.5 text-rose-400" />
                        <span>Potential contradiction identified</span>
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold border border-blue-800/80 bg-blue-950/40 text-blue-300">
                        <Info className="w-3.5 h-3.5 text-blue-400" />
                        <span>Substantive Difference (No Contradiction)</span>
                      </span>
                    )}
                  </div>
                </div>

                {compareResult.differences?.map((diff, idx) => (
                  <div key={idx} className="space-y-4">
                    <p className="text-xs sm:text-sm text-slate-200 leading-relaxed font-medium bg-[#121214] p-4 rounded-xl border border-slate-800">
                      {diff.summary}
                    </p>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs font-mono">
                      <div className="p-3.5 rounded-xl bg-slate-900 border border-slate-800">
                        <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block mb-1">
                          ADVISOR 1 POSITION:
                        </span>
                        <span className="text-slate-200 font-medium">{diff.advisor_1_position}</span>
                      </div>

                      <div className="p-3.5 rounded-xl bg-slate-900 border border-slate-800">
                        <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block mb-1">
                          ADVISOR 2 POSITION:
                        </span>
                        <span className="text-slate-200 font-medium">{diff.advisor_2_position}</span>
                      </div>
                    </div>
                  </div>
                ))}
              </div>

              {/* STATUTORY RELATIONSHIPS & SUPPORTING EVIDENCE */}
              <div className="rounded-2xl border border-slate-800/90 bg-[#161619] p-6 sm:p-7 shadow-xl space-y-4">
                <h3 className="text-base font-bold text-white flex items-center gap-2 border-b border-slate-800 pb-3">
                  <Layers className="w-4 h-4 text-amber-400" />
                  <span>Regulatory Relationship &amp; Supporting Corpus Chunks</span>
                </h3>

                {compareResult.relationships?.map((rel, idx) => (
                  <div key={idx} className="p-4 rounded-xl bg-[#121214] border border-slate-800 space-y-2 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="font-mono font-bold text-amber-400">{rel.conflict_id}</span>
                      <span className="px-2 py-0.5 rounded bg-blue-950/60 border border-blue-800/60 text-blue-300 font-mono font-bold">
                        {rel.conflict_type === 'OVERLAP' ? 'Complementary overlap' : rel.conflict_type}
                      </span>
                    </div>
                    <p className="text-slate-300 font-medium leading-relaxed">{rel.requirement_comparison}</p>
                  </div>
                ))}

                {/* Per-Advisor Supporting Evidence */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2">
                  {compareResult.supporting_evidence?.map((supp, idx) => (
                    <div key={idx} className="p-4 rounded-xl bg-[#121214] border border-slate-800 space-y-2 text-xs">
                      <div className="flex items-center justify-between">
                        <span className="font-mono font-bold text-white">ADVISOR {supp.advisor_id}</span>
                        <span className="px-2 py-0.5 rounded bg-emerald-950/40 border border-emerald-800/60 text-emerald-300 font-mono">
                          {supp.evidence_status}
                        </span>
                      </div>
                      <p className="text-slate-400">{supp.notes}</p>
                      <div className="text-[11px] font-mono text-slate-500">
                        CHUNKS: {supp.chunk_ids?.join(', ')}
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* STRICT RULE FROM PADMA: NO AUTOMATED DECISION (decision = null) */}
              <div className="rounded-2xl border border-slate-800 bg-[#141418] p-6 shadow-xl space-y-2">
                <div className="text-[11px] font-mono uppercase tracking-wider text-slate-400 font-bold">
                  AUTOMATED ADJUDICATION STATUS
                </div>

                <div className="flex items-center gap-3">
                  <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold border border-slate-700 bg-slate-800 text-slate-200">
                    <Scale className="w-3.5 h-3.5 text-slate-400" />
                    <span>No automated decision</span>
                  </span>

                  <span className="text-xs text-slate-400">
                    The system identifies factual differences and regulatory provenance. It does not select a "winner" or resolve legal interpretations.
                  </span>
                </div>

                {onNavigateTab && (
                  <div className="pt-3">
                    <button
                      type="button"
                      onClick={() => onNavigateTab('Advice & Decisions')}
                      className="px-4 py-2 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 text-xs font-bold border border-amber-500/40 cursor-pointer transition-colors"
                    >
                      Record Governance Decision in Advice &amp; Decisions &rarr;
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* ========================================================================= */}
      {/* VIEW 3: DEDICATED HUMAN REVIEW QUEUE (DEF-27)                              */}
      {/* ========================================================================= */}
      {activeTabMode === 'review' && (
        <div className="space-y-6">
          <div className="rounded-2xl border border-slate-800/90 bg-[#161619] p-6 sm:p-7 shadow-xl space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-800 pb-4">
              <div>
                <h2 className="text-base sm:text-lg font-bold text-white flex items-center gap-2">
                  <ShieldAlert className="w-5 h-5 text-amber-400" />
                  <span>Regulatory Compliance Human Verification Queue</span>
                  {humanReviews.length > 0 && (
                    <span className="text-xs font-mono px-2.5 py-0.5 rounded-full bg-amber-500/20 text-amber-300 border border-amber-500/30">
                      {humanReviews.length} Active
                    </span>
                  )}
                </h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  Mandatory human review checkpoint for unapproved regulatory evidence, tenant-scope gaps, and sensitive compliance opinions.
                </p>
              </div>

              <button
                type="button"
                onClick={refreshHumanReviews}
                disabled={isLoadingReviews}
                className="px-3.5 py-2 rounded-lg border border-slate-800 bg-[#121214] hover:bg-slate-800 text-slate-200 text-xs font-medium flex items-center gap-2 cursor-pointer transition-colors"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isLoadingReviews ? 'animate-spin' : ''}`} />
                <span>Refresh Queue</span>
              </button>
            </div>

            {renderHumanReviewList(false)}
          </div>
        </div>
      )}

      {/* RESOLUTION MODAL (DEF-27) */}
      {selectedReviewForModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-fadeIn">
          <div className="bg-[#161619] border border-slate-800 rounded-2xl w-full max-w-lg p-6 space-y-5 shadow-2xl text-left">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <h3 className="text-base font-bold text-white flex items-center gap-2">
                <ShieldAlert className="w-5 h-5 text-amber-400" />
                <span>Compliance Verification Resolution</span>
              </h3>
              <button
                type="button"
                onClick={() => setSelectedReviewForModal(null)}
                className="text-slate-400 hover:text-white p-1 text-lg font-bold"
              >
                &times;
              </button>
            </div>

            <div className="space-y-4 text-xs">
              <div>
                <span className="text-slate-400 font-mono text-[11px] uppercase font-bold">Query / Evidence Item:</span>
                <p className="text-xs sm:text-sm text-slate-200 bg-[#121214] p-3.5 rounded-xl border border-slate-800 mt-1.5 font-medium leading-relaxed">
                  {getReviewTitle(selectedReviewForModal)}
                </p>
              </div>

              <div>
                <label className="block text-slate-300 font-semibold mb-2">
                  Compliance Officer Determination:
                </label>
                <div className="grid grid-cols-2 gap-3">
                  <button
                    type="button"
                    onClick={() => setResolveDecision('RESOLVED')}
                    className={`py-2.5 px-3 rounded-xl font-bold text-xs border transition-colors cursor-pointer text-center ${
                      resolveDecision === 'RESOLVED'
                        ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/60 ring-1 ring-emerald-500/30'
                        : 'bg-[#121214] text-slate-400 border-slate-800 hover:border-slate-700'
                    }`}
                  >
                    &check; Mark Resolved
                  </button>
                  <button
                    type="button"
                    onClick={() => setResolveDecision('DISMISSED')}
                    className={`py-2.5 px-3 rounded-xl font-bold text-xs border transition-colors cursor-pointer text-center ${
                      resolveDecision === 'DISMISSED'
                        ? 'bg-rose-500/20 text-rose-300 border-rose-500/60 ring-1 ring-rose-500/30'
                        : 'bg-[#121214] text-slate-400 border-slate-800 hover:border-slate-700'
                    }`}
                  >
                    &times; Dismiss / Insufficient
                  </button>
                </div>
              </div>

              <div>
                <label className="block text-slate-300 font-semibold mb-1.5">
                  Resolution Notes &amp; Audit Justification:
                </label>
                <textarea
                  rows={3}
                  value={resolveNotes}
                  onChange={(e) => setResolveNotes(e.target.value)}
                  placeholder="Record formal statutory reference, supervisory policy rationale, or rejection justification..."
                  className="w-full bg-[#121214] border border-slate-800 rounded-xl p-3 text-xs text-slate-200 placeholder-slate-500 focus:outline-none focus:border-amber-500/60 leading-relaxed"
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-3 pt-3 border-t border-slate-800">
              <button
                type="button"
                onClick={() => setSelectedReviewForModal(null)}
                className="px-4 py-2 rounded-xl border border-slate-800 text-slate-400 hover:text-white text-xs font-semibold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isSubmittingResolve}
                onClick={handleResolveSubmit}
                className="px-5 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 text-xs font-bold transition-colors cursor-pointer shadow-md"
              >
                {isSubmittingResolve ? 'Recording Resolution...' : 'Confirm Resolution'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* TOAST NOTIFICATION */}
      {toastMessage && (
        <div className="fixed bottom-6 right-6 z-50 animate-slideUp">
          <div
            className={`px-4 py-3 rounded-xl border shadow-xl text-xs font-semibold flex items-center gap-2 ${
              toastMessage.type === 'error'
                ? 'bg-rose-950/90 border-rose-800 text-rose-200'
                : 'bg-emerald-950/90 border-emerald-800 text-emerald-200'
            }`}
          >
            {toastMessage.type === 'error' ? (
              <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
            ) : (
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
            )}
            <span>{toastMessage.text}</span>
          </div>
        </div>
      )}

      {/* 3. REVIEW FOOTER & DISCLAIMER (Section 3, 10, & 14) */}
      <div className="rounded-2xl border border-slate-800/80 bg-[#121214] p-5 sm:p-6 text-xs text-slate-400 space-y-2 mt-8">
        <div className="flex items-center gap-2 font-mono font-bold text-amber-400 uppercase tracking-wider">
          <Info className="w-4 h-4 shrink-0" />
          <span>Non-Negotiable Regulatory Governance Rules (Padma Spec)</span>
        </div>
        <p className="text-slate-300 leading-relaxed font-normal">
          <strong>Retrieved does not mean approved.</strong> GROUNDED status indicates text retrieval relevance, not compliance certification. OVERLAP reflects complementary co-application, not normative contradiction. AI comparative output is provided strictly for operational triage; final legal dispositions require human review by an authorised Compliance Officer.
        </p>
        <div className="text-[11px] font-mono text-slate-500 pt-1 border-t border-slate-800/60 flex flex-wrap justify-between gap-2">
          <span>RAG Service: {healthStatus.status} · API Base: {import.meta.env.VITE_RAG_API_URL || 'Configurable'}</span>
          <span>FinRegTech ShipYard AI/RAG Engine v1.0.4</span>
        </div>
      </div>
    </div>
  );
}
