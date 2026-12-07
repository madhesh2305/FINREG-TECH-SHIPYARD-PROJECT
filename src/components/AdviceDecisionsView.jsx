import React, { useState, useEffect, useCallback } from 'react';
import { ArrowLeft, Check, ChevronDown, Calendar, AlertTriangle } from 'lucide-react';
import { recordDecision, getProjectDecisions } from '../services/decisionService';
import { getProjectAdvice } from '../services/advisorService';
import { formatApiErrorMessage, resolveProjectIdentifier } from '../services/api';

export default function AdviceDecisionsView({ isDarkMode, activeProject }) {
  const [selectedRecord, setSelectedRecord] = useState(null);
  const [toastMsg, setToastMsg] = useState(null);
  const [decisionsError, setDecisionsError] = useState(null);

  const targetProjectId = resolveProjectIdentifier(activeProject);

  // Decision Records initialized to empty array (ready for live backend records)
  const [records, setRecords] = useState([]);
  const [acceptedAdvicePendingDecision, setAcceptedAdvicePendingDecision] = useState([]);

  // Live decisions and accepted advice fetch from backend PostgreSQL database (UAT-DECISION-01)
  const fetchDecisions = useCallback(async (isMountedCheck = () => true) => {
    setDecisionsError(null);
    if (!targetProjectId) {
      if (isMountedCheck()) {
        setRecords([]);
        setAcceptedAdvicePendingDecision([]);
      }
      return;
    }
    try {
      const [decResult, advResult] = await Promise.allSettled([
        getProjectDecisions(targetProjectId),
        getProjectAdvice(targetProjectId),
      ]);

      if (!isMountedCheck()) return;

      if (decResult.status === 'rejected') {
        setRecords([]);
        setAcceptedAdvicePendingDecision([]);
        setDecisionsError(formatApiErrorMessage(decResult.reason, 'project decisions'));
        return;
      }

      const liveDecisions = decResult.value;
      const liveAdvice = advResult.status === 'fulfilled' ? advResult.value : [];
      if (advResult.status === 'rejected') {
        setDecisionsError(formatApiErrorMessage(advResult.reason, 'accepted project advice'));
      }

      const mappedDecisions = Array.isArray(liveDecisions)
        ? liveDecisions.map((d) => {
            const isClosed = d.decision_type === 'ACCEPT' || d.decision_type === 'REJECT';
            return {
              id: `DEC-${d.decision_id}`,
              decision_id: d.decision_id,
              advice_id: d.advice_id || null,
              requirement: d.decision_rationale
                ? d.decision_rationale.slice(0, 40) + '...'
                : 'Compliance Decision',
              citation: 'Binding Governance Decision',
              advisor: d.decider_name || 'Project Owner',
              adviceStatus: 'ACCEPTED',
              adviceStatusType: 'emerald',
              decisionStatus: isClosed ? 'Closed' : 'Open',
              decisionStatusType: isClosed ? 'closed' : 'open',
              decisionRationale: d.decision_rationale,
              followUpAction: d.follow_up_action || '',
              actionOwner: d.decider_name || 'Project Owner',
              dueDate: d.created_at ? new Date(d.created_at).toLocaleDateString('en-GB') : '',
              lastUpdated: d.created_at ? new Date(d.created_at).toLocaleDateString('en-GB') : 'Recently',
            };
          })
        : [];

      setRecords(mappedDecisions);

      // Identify accepted advice records that do not yet have a corresponding governance decision
      const decidedAdviceIds = new Set(mappedDecisions.map((d) => String(d.advice_id || '')));
      const acceptedAdvice = (Array.isArray(liveAdvice) ? liveAdvice : []).filter((a) => {
        const st = (a.advice_status || a.display_status || '').toUpperCase();
        const isAcc = st === 'REVIEWED' || st === 'ACCEPTED';
        return isAcc && !decidedAdviceIds.has(String(a.advice_id || a.id));
      });
      setAcceptedAdvicePendingDecision(acceptedAdvice);
    } catch (err) {
      console.warn('[AdviceDecisionsView] Failed to fetch live decisions:', err.message);
      if (isMountedCheck()) {
        setRecords([]);
        setDecisionsError(formatApiErrorMessage(err, 'project decisions'));
      }
    }
  }, [targetProjectId]);

  useEffect(() => {
    let isMounted = true;
    fetchDecisions(() => isMounted);
    return () => {
      isMounted = false;
    };
  }, [fetchDecisions]);

  // Form states for the detail view
  const [formData, setFormData] = useState({
    builderDecision: 'Open',
    decisionRationale: '',
    followUpAction: '',
    actionOwner: '',
    dueDate: '',
  });

  const handleOpenDetail = (record) => {
    setSelectedRecord(record);
    setFormData({
      builderDecision: record.decisionStatus || 'Open',
      decisionRationale: record.decisionRationale || '',
      followUpAction: record.followUpAction || '',
      actionOwner: record.actionOwner || '',
      dueDate: record.dueDate || '',
    });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleRecordDecision = async (e) => {
    if (e) e.preventDefault();
    if (!selectedRecord) return;

    if (!formData.decisionRationale.trim() || formData.decisionRationale.trim().length < 5) {
      setToastMsg('Decision rationale must be at least 5 characters long.');
      setTimeout(() => setToastMsg(null), 3000);
      return;
    }

    let decisionType = 'ACCEPT';
    const statusLower = formData.builderDecision.toLowerCase();
    if (statusLower.includes('review')) decisionType = 'REVIEW_REQUIRED';
    else if (statusLower.includes('defer') || statusLower.includes('follow')) decisionType = 'FOLLOW_UP_REQUIRED';
    else if (statusLower.includes('reject')) decisionType = 'REJECT';
    else decisionType = 'ACCEPT';

    try {
      await recordDecision(targetProjectId, {
        ...(selectedRecord.advice_id ? { advice_id: selectedRecord.advice_id } : {}),
        decision_type: decisionType,
        decision_rationale: formData.decisionRationale.trim(),
        follow_up_action: formData.followUpAction.trim() || null,
      });

      // Refresh data from live backend to ensure PostgreSQL persistence
      const liveDecisions = await getProjectDecisions(targetProjectId);
      if (Array.isArray(liveDecisions)) {
        const mapped = liveDecisions.map((d) => {
          const isClosed = d.decision_type === 'ACCEPT' || d.decision_type === 'REJECT';
          return {
            id: `DEC-${d.decision_id}`,
            decision_id: d.decision_id,
            advice_id: d.advice_id || null,
            requirement: d.decision_rationale
              ? d.decision_rationale.slice(0, 40) + '...'
              : 'Compliance Decision',
            citation: 'Binding Governance Decision',
            advisor: d.decider_name || 'Project Owner',
            adviceStatus: 'ACCEPTED',
            adviceStatusType: 'emerald',
            decisionStatus: isClosed ? 'Closed' : 'Open',
            decisionStatusType: isClosed ? 'closed' : 'open',
            decisionRationale: d.decision_rationale,
            followUpAction: d.follow_up_action || '',
            actionOwner: d.decider_name || 'Project Owner',
            dueDate: d.created_at ? new Date(d.created_at).toLocaleDateString('en-GB') : '',
            lastUpdated: d.created_at ? new Date(d.created_at).toLocaleDateString('en-GB') : 'Recently',
          };
        });
        setRecords(mapped);
      }

      if (selectedRecord.advice_id) {
        setAcceptedAdvicePendingDecision((prev) =>
          prev.filter((a) => String(a.advice_id || a.id) !== String(selectedRecord.advice_id))
        );
      }

      setToastMsg(`Decision ratified and persisted in PostgreSQL database!`);
      setTimeout(() => setToastMsg(null), 3000);
      setSelectedRecord(null);
    } catch (err) {
      setToastMsg(`Failed to record decision: ${formatApiErrorMessage(err, 'recording decision')}`);
      setTimeout(() => setToastMsg(null), 4000);
    }
  };

  // IF DETAIL VIEW IS SELECTED, RENDER FULL VIEW MATCHING media_1791739235781_5c0cd34f.png & media_1791739252730_5be21ee1.png
  if (selectedRecord) {
    return (
      <div className="space-y-6 animate-fadeIn text-left relative max-w-5xl">
        {/* Toast Notification Banner */}
        {toastMsg && (
          <div className="fixed top-16 right-6 z-50 bg-[#7c4a27] dark:bg-[#96562c] text-white px-4 py-3 rounded-xl shadow-2xl flex items-center gap-2.5 animate-fadeIn font-semibold text-xs sm:text-sm border-2 border-amber-300">
            <Check className="w-5 h-5 text-amber-300 shrink-0" />
            <span>{toastMsg}</span>
          </div>
        )}

        {/* Back navigation button matching media_1791739235781_5c0cd34f.png */}
        <div className="pt-1">
          <button
            type="button"
            onClick={() => setSelectedRecord(null)}
            className="inline-flex items-center gap-2 text-xs sm:text-sm font-semibold text-slate-400 hover:text-slate-100 transition-colors cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>Back to decisions</span>
          </button>
        </div>

        {/* Top Header metadata matching Image 1 */}
        <div className="space-y-1.5">
          <div className="text-xs sm:text-sm font-mono text-slate-400 tracking-wide font-normal">
            {selectedRecord.id} · {selectedRecord.requirement}
          </div>
          <h1 className="text-3xl sm:text-4xl font-extrabold tracking-tight text-white">
            Advice & Decision Details
          </h1>
          <p className="text-xs sm:text-sm text-slate-400 font-normal">
            Advice acceptance and the project decision are recorded separately.
          </p>
        </div>

        {/* Main Card Container matching media_1791739235781_5c0cd34f.png & media_1791739252730_5be21ee1.png */}
        <div className="rounded-2xl border border-slate-800/90 bg-[#141417] p-6 sm:p-8 space-y-6 shadow-xl">
          {/* Metadata Row matching Image 1 */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-6 pb-6 border-b border-slate-800/80">
            {/* ADVISOR STATUS */}
            <div>
              <div className="text-[11px] font-mono tracking-wider text-slate-400 uppercase font-semibold mb-2.5">
                ADVISOR STATUS
              </div>
              <div>
                {selectedRecord.adviceStatusType === 'emerald' ? (
                  <span className="inline-flex items-center gap-1.5 px-3.5 py-1 rounded-full text-xs font-mono uppercase tracking-wider border border-emerald-800/80 bg-emerald-950/40 text-emerald-300 font-medium">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 shrink-0" />
                    <span>{selectedRecord.adviceStatus.toUpperCase()}</span>
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1.5 px-3.5 py-1 rounded-full text-xs font-mono uppercase tracking-wider border border-amber-800/80 bg-amber-950/40 text-amber-300 font-medium">
                    <span className="w-1.5 h-1.5 rounded-full bg-amber-400 shrink-0" />
                    <span>{selectedRecord.adviceStatus.toUpperCase()}</span>
                  </span>
                )}
              </div>
            </div>

            {/* SOURCE */}
            <div>
              <div className="text-[11px] font-mono tracking-wider text-slate-400 uppercase font-semibold mb-2.5">
                SOURCE
              </div>
              <div className="text-sm sm:text-base font-semibold text-slate-100">
                {selectedRecord.citation}
              </div>
            </div>

            {/* ADVISOR */}
            <div>
              <div className="text-[11px] font-mono tracking-wider text-slate-400 uppercase font-semibold mb-2.5">
                ADVISOR
              </div>
              <div className="text-sm sm:text-base font-semibold text-slate-100">
                {selectedRecord.advisor}
              </div>
            </div>
          </div>

          {/* FORM FIELDS MATCHING IMAGE 1 & IMAGE 2 */}
          <form onSubmit={handleRecordDecision} className="space-y-6">
            {/* Field 1: Builder decision */}
            <div>
              <label className="block text-sm font-semibold text-slate-200 mb-2">
                Builder decision
              </label>
              <div className="relative">
                <select
                  value={formData.builderDecision}
                  onChange={(e) =>
                    setFormData({ ...formData, builderDecision: e.target.value })
                  }
                  className="w-full bg-[#101013] border border-slate-700/80 hover:border-slate-600 rounded-xl px-4 py-3.5 text-sm text-slate-100 focus:outline-none focus:border-amber-500 appearance-none cursor-pointer pr-10 transition-colors"
                >
                  <option value="Open">Open</option>
                  <option value="Closed">Closed</option>
                  <option value="Under Review">Under Review</option>
                  <option value="Deferred">Deferred</option>
                </select>
                <ChevronDown className="w-4 h-4 text-slate-400 absolute right-4 top-1/2 -translate-y-1/2 pointer-events-none" />
              </div>
            </div>

            {/* Field 2: Decision rationale * */}
            <div>
              <label className="block text-sm font-semibold text-slate-200 mb-2">
                Decision rationale *
              </label>
              <textarea
                rows={5}
                value={formData.decisionRationale}
                onChange={(e) =>
                  setFormData({ ...formData, decisionRationale: e.target.value })
                }
                placeholder="Explain the project decision and evidence considered"
                className="w-full bg-[#101013] border border-slate-700/80 hover:border-slate-600 rounded-xl p-4 text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-amber-500 min-h-[130px] resize-y transition-colors leading-relaxed"
              />
            </div>

            {/* Field 3: Follow-up action */}
            <div>
              <label className="block text-sm font-semibold text-slate-200 mb-2">
                Follow-up action
              </label>
              <input
                type="text"
                value={formData.followUpAction}
                onChange={(e) =>
                  setFormData({ ...formData, followUpAction: e.target.value })
                }
                placeholder="Required action, if any"
                className="w-full bg-[#101013] border border-slate-700/80 hover:border-slate-600 rounded-xl px-4 py-3.5 text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-amber-500 transition-colors"
              />
            </div>

            {/* Field 4 & 5: Action owner and Due date (2 Columns) */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 sm:gap-6">
              {/* Action owner */}
              <div>
                <label className="block text-sm font-semibold text-slate-200 mb-2">
                  Action owner
                </label>
                <input
                  type="text"
                  value={formData.actionOwner}
                  onChange={(e) =>
                    setFormData({ ...formData, actionOwner: e.target.value })
                  }
                  placeholder="e.g. Project Owner"
                  className="w-full bg-[#101013] border border-slate-700/80 hover:border-slate-600 rounded-xl px-4 py-3.5 text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-amber-500 transition-colors"
                />
              </div>

              {/* Due date */}
              <div>
                <label className="block text-sm font-semibold text-slate-200 mb-2">
                  Due date
                </label>
                <div className="relative">
                  <input
                    type="text"
                    value={formData.dueDate}
                    onChange={(e) =>
                      setFormData({ ...formData, dueDate: e.target.value })
                    }
                    placeholder="dd-mm-yyyy"
                    className="w-full bg-[#101013] border border-slate-700/80 hover:border-slate-600 rounded-xl px-4 py-3.5 text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-amber-500 pr-11 transition-colors"
                  />
                  <Calendar className="w-4 h-4 text-slate-400 absolute right-4 top-1/2 -translate-y-1/2 pointer-events-none" />
                </div>
              </div>
            </div>

            {/* Action Buttons matching Image 2 */}
            <div className="flex items-center justify-end gap-3 pt-4">
              <button
                type="button"
                onClick={() => setSelectedRecord(null)}
                className="px-6 py-2.5 rounded-md border border-slate-700/80 bg-[#1e2025] hover:bg-slate-800 text-slate-100 font-semibold text-sm transition-colors cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-6 py-2.5 rounded-md bg-[#e6a13d] hover:bg-[#d8932f] text-slate-950 font-bold text-sm shadow-md transition-colors cursor-pointer"
              >
                Record decision
              </button>
            </div>
          </form>
        </div>
      </div>
    );
  }

  // MAIN ADVICE & DECISIONS TABLE VIEW MATCHING media_1791738876275_cf9f871c.png
  return (
    <div className="space-y-6 animate-fadeIn text-left relative">
      {/* Toast Notification Banner */}
      {toastMsg && (
        <div className="fixed top-16 right-6 z-50 bg-[#7c4a27] dark:bg-[#96562c] text-white px-4 py-3 rounded-xl shadow-2xl flex items-center gap-2.5 animate-fadeIn font-semibold text-xs sm:text-sm border-2 border-amber-300">
          <Check className="w-5 h-5 text-amber-300 shrink-0" />
          <span>{toastMsg}</span>
        </div>
      )}

      <div>
        <div className="text-[11px] font-mono tracking-widest text-slate-500 uppercase font-semibold mb-1">
          BUILDER DECISION WORKSPACE
        </div>
        <h1 className="text-3xl sm:text-4xl font-extrabold tracking-tight text-slate-900 dark:text-white">
          Advice & Decisions
        </h1>
        <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400 mt-1.5 font-normal max-w-3xl">
          Compare advisor inputs, record a reasoned decision, and assign follow-up actions. Advice acceptance and governance decisions are tracked separately.
        </p>
      </div>

      {decisionsError && (
        <div className="p-4 rounded-xl border border-rose-500/40 bg-rose-950/30 text-rose-200 text-xs sm:text-sm flex flex-wrap items-center justify-between gap-3 animate-fadeIn">
          <div className="flex items-center gap-2.5">
            <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
            <span>{decisionsError}</span>
          </div>
          <button
            type="button"
            onClick={() => fetchDecisions()}
            className="px-3 py-1 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold cursor-pointer shrink-0"
          >
            Retry
          </button>
        </div>
      )}

      {/* UAT-DECISION-01: Accepted advice items awaiting a separate governance decision */}
      {acceptedAdvicePendingDecision.length > 0 && (
        <div className="rounded-2xl border border-amber-500/40 bg-amber-950/20 p-5 space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-bold text-amber-300">
                Accepted Advice Awaiting Formal Decision ({acceptedAdvicePendingDecision.length})
              </h2>
              <p className="text-xs text-slate-400 mt-0.5">
                Accepting advisor input does not automatically record a governance decision. Select an item below to record your project decision and follow-up action.
              </p>
            </div>
          </div>
          <div className="space-y-2">
            {acceptedAdvicePendingDecision.map((adv, idx) => (
              <div
                key={adv.advice_id || adv.id || idx}
                className="p-3.5 rounded-xl bg-[#111215] border border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              >
                <div className="space-y-0.5">
                  <div className="text-xs sm:text-sm font-bold text-slate-100">
                    {adv.title || 'Accepted Regulatory Advice'}
                  </div>
                  <div className="text-[11px] text-slate-400">
                    Advisor: {adv.advisor_name || 'Advisor'} · Advice Status: <span className="text-emerald-400 font-semibold">Accepted</span> · Decision Status: <span className="text-amber-300 font-semibold">Pending Decision</span>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    handleOpenDetail({
                      id: `ADV-${adv.advice_id || adv.id}`,
                      advice_id: adv.advice_id || adv.id,
                      requirement: adv.title || 'Compliance Decision',
                      citation: adv.source_links?.[0]?.source_title || 'Regulatory Standard',
                      advisor: adv.advisor_name || 'Advisor',
                      adviceStatus: 'ACCEPTED',
                      adviceStatusType: 'emerald',
                      decisionStatus: 'Open',
                      decisionRationale: adv.recommendation || '',
                      followUpAction: '',
                      actionOwner: activeProject?.owner || 'Project Owner',
                      dueDate: '',
                    })
                  }
                  className="px-4 py-2 rounded-lg bg-[#e59b3c] hover:bg-[#d68a2b] text-slate-950 font-bold text-xs cursor-pointer shrink-0"
                >
                  Record Decision →
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* MAIN TABLE CONTAINER MATCHING media_1791738876275_cf9f871c.png */}
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800/90 bg-white dark:bg-[#161619] shadow-xl overflow-hidden">
        <div className="overflow-x-auto custom-scrollbar">
          <table className="w-full text-left text-xs sm:text-sm border-collapse min-w-[950px]">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800/80 bg-stone-50/50 dark:bg-[#111215]/50 text-[11px] font-mono font-medium tracking-wider text-slate-400 dark:text-slate-400/80 uppercase">
                <th className="py-4 px-6 min-w-[280px]">REQUIREMENT</th>
                <th className="py-4 px-6 min-w-[150px]">ADVISOR</th>
                <th className="py-4 px-6 min-w-[170px]">ADVICE STATUS</th>
                <th className="py-4 px-6 min-w-[180px]">POSSIBLE DIFFERENCE</th>
                <th className="py-4 px-6 min-w-[140px]">DECISION STATUS</th>
                <th className="py-4 px-6 text-right min-w-[130px]"></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/60 font-medium">
              {records.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-12 text-center text-slate-500 text-sm">
                    No advice decisions recorded yet. Decisions recorded on advisor inputs will appear here.
                  </td>
                </tr>
              ) : (
                records.map((item) => (
                <tr
                  key={item.id}
                  onClick={() => handleOpenDetail(item)}
                  className="transition-colors cursor-pointer hover:bg-stone-50 dark:hover:bg-white/[0.02]"
                >
                  {/* REQUIREMENT Column */}
                  <td className="py-5 px-6">
                    <div className="font-semibold text-slate-900 dark:text-slate-100 text-sm leading-snug">
                      {item.requirement}
                    </div>
                    <div className="text-xs text-slate-400 dark:text-slate-400 mt-0.5 font-normal">
                      {item.citation}
                    </div>
                  </td>

                  {/* ADVISOR Column */}
                  <td className="py-5 px-6 text-slate-700 dark:text-slate-200 text-sm">
                    {item.advisor}
                  </td>

                  {/* ADVICE STATUS Column */}
                  <td className="py-5 px-6">
                    {item.adviceStatusType === 'emerald' ? (
                      <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-medium border border-emerald-800/80 bg-emerald-950/40 text-emerald-300">
                        <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 shrink-0" />
                        <span>{item.adviceStatus}</span>
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-medium border border-amber-800/80 bg-amber-950/40 text-amber-300">
                        <span className="w-1.5 h-1.5 rounded-full bg-amber-400 shrink-0" />
                        <span>{item.adviceStatus}</span>
                      </span>
                    )}
                  </td>

                  {/* POSSIBLE DIFFERENCE Column */}
                  <td className="py-5 px-6">
                    {item.hasDifferenceBadge ? (
                      <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-medium border border-amber-800/80 bg-amber-950/40 text-amber-300">
                        <span className="w-1.5 h-1.5 rounded-full bg-amber-400 shrink-0" />
                        <span>{item.possibleDifference}</span>
                      </span>
                    ) : (
                      <span className="text-slate-400 text-sm font-normal">
                        {item.possibleDifference}
                      </span>
                    )}
                  </td>

                  {/* DECISION STATUS Column */}
                  <td className="py-5 px-6">
                    {item.decisionStatusType === 'open' ? (
                      <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-medium border border-slate-700/90 bg-slate-800/50 text-slate-300">
                        <span className="w-1.5 h-1.5 rounded-full bg-slate-400 shrink-0" />
                        <span>{item.decisionStatus}</span>
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-medium border border-slate-800 bg-slate-900/60 text-slate-400">
                        <span className="w-1.5 h-1.5 rounded-full bg-slate-500 shrink-0" />
                        <span>{item.decisionStatus}</span>
                      </span>
                    )}
                  </td>

                  {/* ACTION Column */}
                  <td className="py-5 px-6 text-right">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleOpenDetail(item);
                      }}
                      className="inline-flex items-center gap-1 text-sm font-medium text-slate-300 hover:text-white transition-colors cursor-pointer group"
                    >
                      <span>Open detail</span>
                      <span className="transition-transform group-hover:translate-x-0.5">→</span>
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
