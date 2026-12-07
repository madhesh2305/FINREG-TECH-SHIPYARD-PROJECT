import React, { useState, useEffect, useCallback } from 'react';
import { ArrowLeft, Check, CheckCircle2, AlertTriangle, RefreshCw, MessageSquare } from 'lucide-react';
import {
  getAuthoritativeProjectAdvices,
  parseNumericAdviceId,
  updateProjectAdvice,
  requestAdviceClarification,
  getAdviceClarifications,
} from '../services/advisorService';
import { formatApiErrorMessage } from '../services/api';
import { resolveProjectId } from '../services/projectService';

function mapAdviceRecord(r, activeProject) {
  const numericId = parseNumericAdviceId(r?.advice_id ?? r?.id);
  const isAccepted =
    String(r?.advice_status || '').toUpperCase() === 'REVIEWED' ||
    String(r?.advice_status || '').toUpperCase() === 'ACCEPTED' ||
    String(r?.display_status || '').toLowerCase() === 'accepted';
  return {
    id: `ADV-${numericId || r.advice_id}`,
    advice_id: numericId,
    advisor: r.advisor_name || 'Advisor',
    expertise: r.advisor_organization || 'Regulatory Advisory',
    requirement: r.title || 'Requirement Review',
    project: activeProject?.name || `Project ${r.project_id}`,
    source: r.source_links?.[0]?.source_title || 'Regulatory Standard',
    authority: 'Supervisory Authority',
    adviceSummary: (r.advice_text || r.recommendation || '').slice(0, 42) + ((r.advice_text || r.recommendation || '').length > 42 ? '...' : ''),
    recommendation: r.recommendation || '',
    comments: r.advice_text || '',
    attachment: r.assumptions || 'Advisory-Notes.pdf',
    dateSubmitted: r.submitted_at
      ? new Date(r.submitted_at).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })
      : 'Recently',
    status: r.display_status || (isAccepted ? 'Accepted' : 'Pending Review'),
    rawStatus: r.advice_status || (isAccepted ? 'REVIEWED' : 'SUBMITTED'),
    statusBadge: isAccepted
      ? 'border-emerald-800/80 bg-emerald-950/60 text-emerald-400'
      : 'border-amber-800/80 bg-amber-950/60 text-amber-400',
    dotColor: isAccepted ? 'bg-emerald-500' : 'bg-amber-500',
  };
}

export default function AdvisorAdviceView({ isDarkMode, activeProject, onNavigateToDecisions, onAdviceAction }) {
  const [selectedAdvice, setSelectedAdvice] = useState(null);
  const [toastMsg, setToastMsg] = useState(null);
  const [statusError, setStatusError] = useState(null);
  const [isUpdatingStatus, setIsUpdatingStatus] = useState(false);
  const [adviceList, setAdviceList] = useState([]);

  // UAT-CLARIFICATION-01: Real clarification request form & thread state
  const [isClarificationOpen, setIsClarificationOpen] = useState(false);
  const [clarificationMessage, setClarificationMessage] = useState('');
  const [isSubmittingClarification, setIsSubmittingClarification] = useState(false);
  const [clarificationError, setClarificationError] = useState(null);
  const [clarificationsThread, setClarificationsThread] = useState([]);

  const activePid = resolveProjectId(activeProject);

  const loadAdvice = useCallback(async () => {
    if (!activePid) {
      setAdviceList([]);
      return [];
    }
    try {
      const data = await getAuthoritativeProjectAdvices(activePid);
      const validRows = Array.isArray(data)
        ? data.filter((r) => parseNumericAdviceId(r?.advice_id ?? r?.id) !== null)
        : [];
      const mapped = validRows.map((r) => mapAdviceRecord(r, activeProject));
      setAdviceList(mapped);
      setStatusError(null);
      return mapped;
    } catch (err) {
      console.warn('[AdvisorAdviceView] Failed to fetch live advice:', err.message);
      setStatusError(formatApiErrorMessage(err, 'Failed to load advice records from backend.'));
      setAdviceList([]);
      return [];
    }
  }, [activePid, activeProject]);

  useEffect(() => {
    loadAdvice();
  }, [loadAdvice]);

  const handleUpdateStatus = async (id, newStatus) => {
    const targetItem = adviceList.find((a) => a.id === id);
    if (!activePid) {
      setStatusError('No active project selected. Select a project before updating advice.');
      return;
    }
    const backendStatus = newStatus === 'Accepted' ? 'REVIEWED' : 'SUBMITTED';

    // ADV-STATUS-02: Prevent accepting records lacking a backend database ID
    if (!targetItem?.advice_id || String(targetItem.advice_id).length > 11) {
      setStatusError('Cannot accept: Advice record lacks a valid backend database ID.');
      setToastMsg('Status update blocked: Unverified backend ID');
      setTimeout(() => setToastMsg(null), 3500);
      return;
    }

    setIsUpdatingStatus(true);
    setStatusError(null);

    try {
      const updatedRecord = await updateProjectAdvice(activePid, targetItem.advice_id, {
        advice_status: backendStatus,
      });

      // Refresh authoritative advice records from backend after persistence
      const refreshedList = await loadAdvice();
      const refreshedTarget =
        refreshedList.find((item) => item.advice_id === targetItem.advice_id) ||
        mapAdviceRecord(updatedRecord, activeProject);

      if (selectedAdvice && (selectedAdvice.id === id || selectedAdvice.advice_id === targetItem.advice_id)) {
        setSelectedAdvice(refreshedTarget);
      }

      setToastMsg(`Advice status updated to "${refreshedTarget.status}" for ${id}`);
      setTimeout(() => setToastMsg(null), 3000);
      if (onAdviceAction) onAdviceAction();
    } catch (err) {
      console.warn('[AdvisorAdviceView] Backend status update failed:', err.message);
      const errMsg = formatApiErrorMessage(err, 'Server error');
      setStatusError(`Status update failed (PATCH /projects/${activePid}/advice/${targetItem.advice_id}): ${errMsg}`);
      setToastMsg(`Update failed: ${errMsg}`);
      setTimeout(() => setToastMsg(null), 4000);
    } finally {
      setIsUpdatingStatus(false);
    }
  };

  useEffect(() => {
    let isMounted = true;
    const aid = selectedAdvice?.advice_id;
    setIsClarificationOpen(false);
    setClarificationMessage('');
    setClarificationError(null);
    if (!activePid || !aid) {
      setClarificationsThread([]);
      return () => {
        isMounted = false;
      };
    }
    getAdviceClarifications(activePid, aid)
      .then((list) => {
        if (isMounted) setClarificationsThread(Array.isArray(list) ? list : []);
      })
      .catch(() => {
        if (isMounted) setClarificationsThread([]);
      });
    return () => {
      isMounted = false;
    };
  }, [selectedAdvice?.advice_id, activePid]);

  const handleSubmitClarification = async (e) => {
    if (e) e.preventDefault();
    const aid = selectedAdvice?.advice_id;
    if (!activePid || !aid) {
      setClarificationError('Project ID and backend advice ID are required to request clarification.');
      return;
    }
    setIsSubmittingClarification(true);
    setClarificationError(null);
    try {
      await requestAdviceClarification(activePid, aid, { message: clarificationMessage });
      const updatedThread = await getAdviceClarifications(activePid, aid).catch(() => []);
      setClarificationsThread(Array.isArray(updatedThread) ? updatedThread : []);
      setClarificationMessage('');
      setIsClarificationOpen(false);
      setToastMsg(`Clarification request persisted and sent to ${selectedAdvice.advisor}.`);
      setTimeout(() => setToastMsg(null), 3500);
      if (onAdviceAction) onAdviceAction();
    } catch (err) {
      setClarificationError(`Failed to submit clarification request: ${formatApiErrorMessage(err, 'Server error')}`);
    } finally {
      setIsSubmittingClarification(false);
    }
  };

  // IF AN ADVICE IS SELECTED, RENDER FULL ADVICE DETAILS VIEW MATCHING media_1791738592058_78459760.png & media_1791738603315_95574266.png
  if (selectedAdvice) {
    return (
      <div className="space-y-6 animate-fadeIn text-left relative">
        {/* Toast Notification Banner */}
        {toastMsg && (
          <div className="fixed top-16 right-6 z-50 bg-[#7c4a27] dark:bg-[#96562c] text-white px-4 py-3 rounded-xl shadow-2xl flex items-center gap-2.5 animate-fadeIn font-semibold text-xs sm:text-sm border-2 border-amber-300">
            <Check className="w-5 h-5 text-amber-300 shrink-0" />
            <span>{toastMsg}</span>
          </div>
        )}

        {/* Back navigation button matching image */}
        <div className="pt-1">
          <button
            type="button"
            onClick={() => setSelectedAdvice(null)}
            className="inline-flex items-center gap-2 text-xs sm:text-sm font-semibold text-slate-400 hover:text-slate-100 transition-colors cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>Back to advisor advice</span>
          </button>
        </div>

        {/* Header Section matching Image 1 */}
        <div className="pt-2">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div className="text-xs font-mono font-semibold tracking-wider text-slate-400 uppercase">
              {selectedAdvice.id} · {selectedAdvice.requirement}
            </div>
            <div>
              <span className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold border ${selectedAdvice.statusBadge}`}>
                <span className={`w-1.5 h-1.5 rounded-full ${selectedAdvice.dotColor}`} />
                {selectedAdvice.status}
              </span>
            </div>
          </div>

          <h1 className="text-2xl sm:text-3xl lg:text-4xl font-extrabold text-slate-100 tracking-tight mt-2">
            Advisor Advice Details
          </h1>
          <p className="text-xs sm:text-sm text-slate-400 font-normal mt-1.5">
            Submitted by {selectedAdvice.advisor} for {selectedAdvice.project || 'Project'}.
          </p>
        </div>

        {/* Main 2-Column Card Container matching Images 1 & 2 */}
        <div className="rounded-2xl border border-slate-800/90 bg-[#161619] p-6 sm:p-8 space-y-8 text-left shadow-xl">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-8 lg:gap-14">
            {/* Left Column */}
            <div className="space-y-6">
              {/* ADVISOR NAME */}
              <div className="border-b border-slate-800/80 pb-5">
                <div className="text-[10px] font-extrabold tracking-wider text-slate-500 uppercase">
                  ADVISOR NAME
                </div>
                <div className="text-sm font-bold text-slate-100 mt-1">
                  {selectedAdvice.advisor}
                </div>
              </div>

              {/* ADVISOR EXPERTISE */}
              <div className="border-b border-slate-800/80 pb-5">
                <div className="text-[10px] font-extrabold tracking-wider text-slate-500 uppercase">
                  ADVISOR EXPERTISE
                </div>
                <div className="text-sm font-semibold text-slate-200 mt-1">
                  {selectedAdvice.expertise}
                </div>
              </div>

              {/* REQUIREMENT */}
              <div className="border-b border-slate-800/80 pb-5">
                <div className="text-[10px] font-extrabold tracking-wider text-slate-500 uppercase">
                  REQUIREMENT
                </div>
                <div className="text-sm font-semibold text-slate-200 mt-1">
                  {selectedAdvice.requirement}
                </div>
              </div>

              {/* REGULATORY SOURCE */}
              <div className="border-b border-slate-800/80 pb-5">
                <div className="text-[10px] font-extrabold tracking-wider text-slate-500 uppercase">
                  REGULATORY SOURCE
                </div>
                <div className="text-sm font-semibold text-slate-200 mt-1">
                  {selectedAdvice.source}
                </div>
              </div>

              {/* AUTHORITY */}
              <div>
                <div className="text-[10px] font-extrabold tracking-wider text-slate-500 uppercase">
                  AUTHORITY
                </div>
                <div className="text-sm font-semibold text-slate-200 mt-1">
                  {selectedAdvice.authority}
                </div>
              </div>
            </div>

            {/* Right Column */}
            <div className="space-y-6">
              {/* ADVISOR RECOMMENDATION */}
              <div className="border-b border-slate-800/80 pb-5">
                <div className="text-[10px] font-extrabold tracking-wider text-slate-500 uppercase">
                  ADVISOR RECOMMENDATION
                </div>
                <div className="text-sm font-medium text-slate-200 mt-1 leading-relaxed">
                  {selectedAdvice.recommendation}
                </div>
              </div>

              {/* ADVISOR COMMENTS */}
              <div className="border-b border-slate-800/80 pb-5">
                <div className="text-[10px] font-extrabold tracking-wider text-slate-500 uppercase">
                  ADVISOR COMMENTS
                </div>
                <div className="text-sm font-normal text-slate-300 mt-1 leading-relaxed">
                  {selectedAdvice.comments}
                </div>
              </div>

              {/* REFERENCE / ATTACHMENT */}
              <div className="border-b border-slate-800/80 pb-5">
                <div className="text-[10px] font-extrabold tracking-wider text-slate-500 uppercase">
                  REFERENCE / ATTACHMENT
                </div>
                <div className="text-sm font-semibold text-slate-200 mt-1">
                  {selectedAdvice.attachment}
                </div>
              </div>

              {/* SUBMITTED DATE */}
              <div className="border-b border-slate-800/80 pb-5">
                <div className="text-[10px] font-extrabold tracking-wider text-slate-500 uppercase">
                  SUBMITTED DATE
                </div>
                <div className="text-sm font-semibold text-slate-200 mt-1">
                  {selectedAdvice.dateSubmitted}
                </div>
              </div>

              {/* REVIEW STATUS */}
              <div>
                <div className="text-[10px] font-extrabold tracking-wider text-slate-500 uppercase">
                  REVIEW STATUS
                </div>
                <div className="mt-1.5">
                  <span className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-bold border ${selectedAdvice.statusBadge} uppercase tracking-wider`}>
                    <span className={`w-1.5 h-1.5 rounded-full ${selectedAdvice.dotColor}`} />
                    {selectedAdvice.status}
                  </span>
                </div>
              </div>
            </div>
          </div>

          {/* HISTORY & ACTIONS ROW matching Image 2 */}
          <div className="pt-6 border-t border-slate-800/80 space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-center gap-4">
                <span className="text-[11px] font-bold text-amber-500 uppercase tracking-wider">
                  HISTORY
                </span>
                <span className="text-xs sm:text-sm font-bold text-slate-200">
                  Submitted by {selectedAdvice.advisor} · {selectedAdvice.dateSubmitted}
                </span>
              </div>
              <div>
                <span className={`inline-flex items-center gap-1.5 px-3 py-0.5 rounded-full text-[11px] font-bold border ${selectedAdvice.statusBadge}`}>
                  <span className={`w-1.5 h-1.5 rounded-full ${selectedAdvice.dotColor}`} />
                  {selectedAdvice.status}
                </span>
              </div>
            </div>

            {/* ADV-STATUS-02: Backend Route Failure Banner */}
            {statusError && (
              <div className="p-4 rounded-xl border border-rose-500/50 bg-rose-950/40 text-rose-200 text-xs sm:text-sm flex items-start justify-between gap-3 animate-fadeIn">
                <div className="flex items-start gap-3">
                  <AlertTriangle className="w-5 h-5 text-rose-400 shrink-0 mt-0.5" />
                  <div>
                    <p className="font-bold text-rose-300">
                      Advice Acceptance Failed (Backend Route Mismatch / ID Error)
                    </p>
                    <p className="text-slate-300 text-xs mt-1 leading-relaxed">
                      {statusError}
                    </p>
                    <p className="text-slate-400 text-[11px] mt-1.5 font-mono">
                      Advice acceptance is rejected by the server or the record lacks a backend database ID.
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setStatusError(null)}
                  className="text-xs text-rose-400 hover:text-white cursor-pointer px-2 py-1 rounded border border-rose-800/60"
                >
                  Dismiss
                </button>
              </div>
            )}

            {/* UAT-DECISION-01: Clear next step distinguishing advice acceptance from governance decisions */}
            {(selectedAdvice.status === 'Accepted' || selectedAdvice.rawStatus === 'REVIEWED') && (
              <div className="p-4 rounded-xl border border-emerald-800/60 bg-emerald-950/30 text-xs sm:text-sm flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <p className="font-bold text-emerald-300">
                    Advice Accepted — Governance Decision Pending
                  </p>
                  <p className="text-slate-300 text-xs mt-0.5">
                    Accepting advice records advisor alignment only. Record your formal project governance decision and follow-up actions in Advice &amp; Decisions.
                  </p>
                </div>
                {onNavigateToDecisions && (
                  <button
                    type="button"
                    onClick={() => onNavigateToDecisions(selectedAdvice)}
                    className="px-4 py-2 rounded-lg bg-emerald-600/20 hover:bg-emerald-600/30 border border-emerald-500/40 text-emerald-300 font-bold text-xs cursor-pointer shrink-0 transition-colors"
                  >
                    Go to Advice &amp; Decisions →
                  </button>
                )}
              </div>
            )}

            {/* UAT-CLARIFICATION-01: Persisted Clarification Thread */}
            {clarificationsThread.length > 0 && (
              <div className="space-y-3 pt-2 border-t border-slate-800/80">
                <div className="text-[11px] font-mono tracking-wider text-slate-400 uppercase font-semibold flex items-center gap-1.5">
                  <MessageSquare className="w-3.5 h-3.5 text-amber-400" />
                  <span>Clarification Requests &amp; Advisor Responses ({clarificationsThread.length})</span>
                </div>
                <div className="space-y-2.5">
                  {clarificationsThread.map((c, i) => (
                    <div key={c.clarification_id || c.id || i} className="p-3.5 rounded-xl bg-[#0c0e12] border border-slate-800 text-xs space-y-2">
                      <div className="flex items-center justify-between text-[11px] text-slate-400 font-mono">
                        <span>Requested {c.created_at ? new Date(c.created_at).toLocaleString('en-GB') : 'Recently'}</span>
                        <span className="px-2 py-0.5 rounded bg-slate-800 text-amber-300 uppercase">
                          {c.status || (c.reply || c.response ? 'REPLIED' : 'OPEN')}
                        </span>
                      </div>
                      <p className="text-slate-200 font-medium">{c.message || c.question || c.notes}</p>
                      {(c.reply || c.response) && (
                        <div className="pl-3 border-l-2 border-emerald-500/60 text-emerald-200 space-y-0.5 pt-1">
                          <span className="text-[10px] font-mono uppercase text-emerald-400 block">
                            Advisor Reply {c.replied_at ? `· ${new Date(c.replied_at).toLocaleString('en-GB')}` : ''}
                          </span>
                          <p>{c.reply || c.response}</p>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* UAT-CLARIFICATION-01: Request Clarification Inline Form */}
            {isClarificationOpen && (
              <form onSubmit={handleSubmitClarification} className="p-4 rounded-xl bg-[#0c0e12] border border-amber-500/40 space-y-3 animate-fadeIn">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-bold text-amber-300">
                    Request Clarification from {selectedAdvice.advisor}
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      setIsClarificationOpen(false);
                      setClarificationError(null);
                    }}
                    className="text-xs text-slate-400 hover:text-white cursor-pointer"
                  >
                    Close
                  </button>
                </div>
                {clarificationError && (
                  <div className="p-3 rounded-lg bg-rose-950/60 border border-rose-700/60 text-rose-200 text-xs">
                    {clarificationError}
                  </div>
                )}
                <textarea
                  rows={3}
                  value={clarificationMessage}
                  onChange={(e) => setClarificationMessage(e.target.value)}
                  placeholder="Specify what requires clarification or additional evidence from the Advisor..."
                  className="w-full bg-[#141417] border border-slate-700 rounded-lg p-3 text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-amber-500"
                />
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setIsClarificationOpen(false)}
                    className="px-4 py-2 rounded-lg border border-slate-700 text-slate-300 text-xs font-semibold cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={isSubmittingClarification || clarificationMessage.trim().length < 3}
                    className="px-4 py-2 rounded-lg bg-amber-500 hover:bg-amber-600 disabled:opacity-50 text-slate-950 text-xs font-bold cursor-pointer"
                  >
                    {isSubmittingClarification ? 'Sending...' : 'Send Clarification Request'}
                  </button>
                </div>
              </form>
            )}

            {/* Action Buttons */}
            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={() => {
                  setClarificationError(null);
                  setIsClarificationOpen((prev) => !prev);
                }}
                className="px-6 py-2.5 rounded-xl border border-slate-700 hover:border-slate-600 bg-slate-900/60 hover:bg-slate-800 text-slate-200 font-bold text-xs sm:text-sm transition-colors cursor-pointer"
              >
                Request clarification
              </button>

              {selectedAdvice.status === 'Accepted' || selectedAdvice.rawStatus === 'REVIEWED' ? (
                <span className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl border border-emerald-800/80 bg-emerald-950/60 text-emerald-300 font-bold text-xs sm:text-sm">
                  <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                  <span>Accepted (Persisted)</span>
                </span>
              ) : (
                <button
                  type="button"
                  disabled={isUpdatingStatus || !selectedAdvice.advice_id || String(selectedAdvice.advice_id).length > 11}
                  onClick={() => handleUpdateStatus(selectedAdvice.id, 'Accepted')}
                  className="px-6 py-2.5 rounded-xl bg-[#e6a13d] hover:bg-[#d8932f] disabled:opacity-50 disabled:cursor-not-allowed text-slate-950 font-bold text-xs sm:text-sm shadow-md transition-colors cursor-pointer flex items-center gap-2"
                >
                  {isUpdatingStatus && <RefreshCw className="w-3.5 h-3.5 animate-spin" />}
                  <span>
                    {isUpdatingStatus ? 'Accepting...' : 'Accept advice'}
                  </span>
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    );
  }

  // MAIN ADVISOR ADVICE TABLE VIEW (Matching media_1791737929366_a3b12230.png)
  return (
    <div className="space-y-6 animate-fadeIn text-left relative">
      {/* Toast Notification Banner */}
      {toastMsg && (
        <div className="fixed top-16 right-6 z-50 bg-[#7c4a27] dark:bg-[#96562c] text-white px-4 py-3 rounded-xl shadow-2xl flex items-center gap-2.5 animate-fadeIn font-semibold text-xs sm:text-sm border-2 border-amber-300">
          <Check className="w-5 h-5 text-amber-300 shrink-0" />
          <span>{toastMsg}</span>
        </div>
      )}

      {/* Header Banner matching uploaded image media_1791737929366_a3b12230.png */}
      <div>
        <h1 className="text-3xl sm:text-4xl font-extrabold tracking-tight text-slate-900 dark:text-slate-100 mt-1">
          Advisor Advice
        </h1>
        <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400 mt-1.5 font-normal max-w-3xl">
          One shared record of submitted advice and the latest Builder response.
        </p>
      </div>

      {statusError && (
        <div className="p-4 rounded-xl border border-rose-500/50 bg-rose-950/40 text-rose-200 text-xs sm:text-sm flex items-start justify-between gap-3 animate-fadeIn">
          <div className="flex items-start gap-3">
            <AlertTriangle className="w-5 h-5 text-rose-400 shrink-0 mt-0.5" />
            <div>
              <p className="font-bold text-rose-300">Unable to load or update backend advice</p>
              <p className="text-slate-300 text-xs mt-1 leading-relaxed">{statusError}</p>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={loadAdvice}
              className="text-xs font-semibold text-white bg-rose-700/80 hover:bg-rose-600 cursor-pointer px-2.5 py-1 rounded transition-colors"
            >
              Retry
            </button>
            <button
              type="button"
              onClick={() => setStatusError(null)}
              className="text-xs text-rose-400 hover:text-white cursor-pointer px-2 py-1 rounded border border-rose-800/60"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {/* Main Card Container */}
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800/90 bg-white dark:bg-[#161619] shadow-lg overflow-hidden">
        {/* Card Header matching image */}
        <div className="p-6 pb-4 sm:p-7 sm:pb-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 dark:border-slate-800/80">
          <div>
            <h2 className="text-lg sm:text-xl font-bold text-slate-900 dark:text-slate-100">
              Advisor Advice
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Advice and regulatory reviews submitted for this project only.
            </p>
          </div>

          <div className="flex items-center gap-3">
            <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold border border-amber-800/80 bg-amber-950/60 text-amber-400">
              <span className="w-1.5 h-1.5 rounded-full bg-amber-500" />
              <span>{adviceList.length} reviews</span>
            </span>
          </div>
        </div>

        {/* Table Container with Horizontal Scroll */}
        <div className="overflow-x-auto custom-scrollbar">
          <table className="w-full text-left text-xs sm:text-sm border-collapse min-w-[1100px]">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800/80 bg-stone-50/50 dark:bg-[#111215]/50 text-[11px] font-bold tracking-wider text-slate-400 dark:text-slate-500 uppercase">
                <th className="py-4 px-6 min-w-[180px]">ADVISOR</th>
                <th className="py-4 px-6 min-w-[180px]">EXPERTISE</th>
                <th className="py-4 px-6 min-w-[240px]">REQUIREMENT / TOPIC</th>
                <th className="py-4 px-6 min-w-[280px]">ADVICE SUMMARY</th>
                <th className="py-4 px-6 min-w-[130px]">DATE SUBMITTED</th>
                <th className="py-4 px-6 min-w-[150px]">STATUS</th>
                <th className="py-4 px-6 text-right min-w-[100px]"></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/60 font-medium">
              {adviceList.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-12 text-center text-slate-500 text-sm">
                    No advisor advice submitted for this project yet. Advice submitted by invited advisors will appear here.
                  </td>
                </tr>
              ) : (
                adviceList.map((item) => (
                <tr
                  key={item.id}
                  onClick={() => setSelectedAdvice(item)}
                  className="transition-colors cursor-pointer hover:bg-stone-50 dark:hover:bg-slate-800/40"
                >
                  {/* ADVISOR Column */}
                  <td className="py-4 sm:py-5 px-6 font-bold text-slate-900 dark:text-slate-100 text-sm">
                    {item.advisor}
                  </td>

                  {/* EXPERTISE Column */}
                  <td className="py-4 sm:py-5 px-6 text-slate-600 dark:text-slate-400 text-xs sm:text-sm">
                    {item.expertise}
                  </td>

                  {/* REQUIREMENT / TOPIC Column */}
                  <td className="py-4 sm:py-5 px-6 text-slate-800 dark:text-slate-300 text-xs sm:text-sm">
                    {item.requirement}
                  </td>

                  {/* ADVICE SUMMARY Column */}
                  <td className="py-4 sm:py-5 px-6 text-slate-600 dark:text-slate-400 text-xs sm:text-sm max-w-[300px] truncate" title={item.adviceSummary}>
                    {item.adviceSummary}
                  </td>

                  {/* DATE SUBMITTED Column */}
                  <td className="py-4 sm:py-5 px-6 text-slate-500 dark:text-slate-400 text-xs sm:text-sm">
                    {item.dateSubmitted}
                  </td>

                  {/* STATUS Column */}
                  <td className="py-4 sm:py-5 px-6">
                    <span className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold border ${item.statusBadge}`}>
                      <span className={`w-1.5 h-1.5 rounded-full ${item.dotColor}`} />
                      {item.status}
                    </span>
                  </td>

                  {/* Action Column matching Image 1: View advice */}
                  <td className="py-4 sm:py-5 px-6 whitespace-nowrap text-right">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelectedAdvice(item);
                      }}
                      className="text-slate-400 hover:text-slate-200 font-medium text-xs sm:text-sm cursor-pointer transition-colors"
                    >
                      View advice
                    </button>
                  </td>
                </tr>
              ))
            )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
