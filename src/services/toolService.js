import { apiCall } from './api.js';
import { recordAdminAuditLog } from './adminService.js';

export const PROJECT_TOOLS_STORAGE_KEY = 'finreg_project_tools';

/**
 * Curated Baseline Catalogue of Trusted Compliance & FinRegTech Tools
 * (Conforms to FinRegTech ShipYard Trusted Tools Module Specification - 11 Nov 2026)
 */
export const DEFAULT_CURATED_TOOLS = [
  {
    id: 'tool-complyadvantage',
    name: 'ComplyAdvantage',
    provider: 'ComplyAdvantage Ltd',
    category: 'KYC & Screening',
    short_description: 'Real-time AML data, PEPs, sanctions, and adverse media screening engine.',
    full_description: 'Cloud-native financial crime risk engine providing automated real-time screening against global sanction lists, Politically Exposed Persons (PEPs), and continuously updated adverse media sources.',
    use_cases: [
      'Automated PEP and sanctions screening',
      'Continuous adverse media monitoring',
      'Customer Due Diligence (CDD) evidence capture',
    ],
    jurisdictions: ['UK FCA', 'EU AMLD', 'Global'],
    official_url: 'https://complyadvantage.com',
    source_reference: 'Official Provider Product Documentation & Developer Portal',
    last_checked_date: '10 November 2026',
    review_status: 'Reviewed for listing', // 'Reviewed for listing' | 'Pending review' | 'Needs update' | 'Archived'
    limitations_notes: 'Applicability must be verified for the specific entity tier. Does not replace statutory Money Laundering Reporting Officer (MLRO) signoff or internal suspicious activity reporting obligations.',
    connection_type: 'directory_only',
    version_license_notes: 'Enterprise SaaS API / Periodic List Refresh',
  },
  {
    id: 'tool-fenergo',
    name: 'Fenergo Client Lifecycle Management',
    provider: 'Fenergo Group',
    category: 'Client Lifecycle & CDD',
    short_description: 'Institutional onboarding, KYC document verification, and lifecycle orchestration.',
    full_description: 'Enterprise client lifecycle management platform engineered for institutional digital client onboarding, counterparty due diligence, and regulatory compliance workflows across multiple jurisdictions.',
    use_cases: [
      'Institutional client onboarding & risk categorization',
      'Ultimate Beneficial Owner (UBO) identification',
      'Periodic KYC remediation & refresh workflows',
    ],
    jurisdictions: ['UK FCA', 'PRA', 'EU AMLD'],
    official_url: 'https://fenergo.com',
    source_reference: 'Provider Architecture Guide & RegTech Whitepaper',
    last_checked_date: '08 November 2026',
    review_status: 'Reviewed for listing',
    limitations_notes: 'Requires custom corporate policy mapping. Suitability for retail-only fintechs must be evaluated against operational configuration requirements.',
    connection_type: 'directory_only',
    version_license_notes: 'Enterprise Multi-Tenant SaaS',
  },
  {
    id: 'tool-chainalysis',
    name: 'Chainalysis KYT (Know Your Transaction)',
    provider: 'Chainalysis Inc',
    category: 'Crypto & Blockchain Compliance',
    short_description: 'Real-time blockchain transaction monitoring and risk scoring for digital assets.',
    full_description: 'High-volume cryptocurrency compliance solution that identifies high-risk transaction patterns, darknet activity, and sanctioned wallet addresses across major blockchains.',
    use_cases: [
      'Real-time on-chain transaction surveillance',
      'Sanctioned crypto address detection',
      'Travel Rule compliance evidence and tracking',
    ],
    jurisdictions: ['UK FCA', 'EU AMLD', 'Global'],
    official_url: 'https://chainalysis.com',
    source_reference: 'Chainalysis Compliance Documentation & API Specs',
    last_checked_date: '09 November 2026',
    review_status: 'Reviewed for listing',
    limitations_notes: 'Specialized for cryptoasset transactions. Must be supplemented with traditional fiat monitoring solutions for hybrid payment rails.',
    connection_type: 'directory_only',
    version_license_notes: 'Cloud API Service Tier 1',
  },
  {
    id: 'tool-napier',
    name: 'Napier AI AML & Monitoring',
    provider: 'Napier Technologies',
    category: 'Transaction Monitoring',
    short_description: 'AI-enhanced anti-money laundering and transaction monitoring engine with rule builder.',
    full_description: 'Modern financial crime compliance platform combining rule-based heuristics with machine learning algorithms to detect complex structuring, smurfing, and unusual account behavior.',
    use_cases: [
      'High-throughput transaction monitoring',
      'False positive reduction engine',
      'Custom compliance rule authoring',
    ],
    jurisdictions: ['UK FCA', 'PRA', 'Global'],
    official_url: 'https://napier.ai',
    source_reference: 'Napier AI Platform Release Notes & Review Pack',
    last_checked_date: '05 November 2026',
    review_status: 'Reviewed for listing',
    limitations_notes: 'Machine learning models require baseline behavioral data for anomaly calibration. Thresholds must be audited periodically.',
    connection_type: 'directory_only',
    version_license_notes: 'Annual SaaS Subscription',
  },
  {
    id: 'tool-trulioo',
    name: 'Trulioo Global Identity Verification',
    provider: 'Trulioo Information Services Inc',
    category: 'KYC & Screening',
    short_description: 'Global identity verification covering individuals and business entities across 195+ countries.',
    full_description: 'Electronic identity verification (eIDV) gateway providing document verification, biometric facial matching, and official government registry cross-checks.',
    use_cases: [
      'Biometric ID document verification',
      'Global eIDV registry cross-matching',
      'Business entity verification (KYB)',
    ],
    jurisdictions: ['UK FCA', 'EU AMLD', 'Global'],
    official_url: 'https://trulioo.com',
    source_reference: 'Trulioo Developer Center & Identity Verification Guide',
    last_checked_date: '02 November 2026',
    review_status: 'Reviewed for listing',
    limitations_notes: 'Document coverage varies by sovereign territory. Electronic cross-checks depend on registry availability.',
    connection_type: 'directory_only',
    version_license_notes: 'Per-Verification API Gateway',
  },
  {
    id: 'tool-elliptic',
    name: 'Elliptic Navigator',
    provider: 'Elliptic Enterprises Ltd',
    category: 'Crypto & Blockchain Compliance',
    short_description: 'Cryptocurrency AML risk management and transaction screening for virtual assets.',
    full_description: 'Real-time risk detection for digital asset deposits and withdrawals, pinpointing exposure to sanctioned counterparties, ransomware, and illicit entities.',
    use_cases: [
      'Virtual asset wallet screening',
      'Counterparty risk scoring',
      'Audit trail export for regulatory inspections',
    ],
    jurisdictions: ['UK FCA', 'EU AMLD'],
    official_url: 'https://elliptic.co',
    source_reference: 'Elliptic Risk Management Suite Documentation',
    last_checked_date: '28 October 2026',
    review_status: 'Pending review',
    limitations_notes: 'Catalogue record is currently pending re-verification for updated 2026 Travel Rule protocol specifications.',
    connection_type: 'directory_only',
    version_license_notes: 'API & Web Portal Access',
  },
  {
    id: 'tool-wolterskluwer',
    name: 'Wolters Kluwer OneSumX',
    provider: 'Wolters Kluwer N.V.',
    category: 'Regulatory Reporting & Risk',
    short_description: 'Regulatory reporting, capital adequacy calculations, and stress testing.',
    full_description: 'Enterprise regulatory reporting framework supporting automated returns for the PRA, FCA Gabriel/RegData systems, and European Banking Authority (EBA) taxonomy.',
    use_cases: [
      'Automated FCA/PRA RegData return generation',
      'Capital adequacy and liquidity reporting',
      'Regulatory taxonomy validation',
    ],
    jurisdictions: ['UK FCA', 'PRA', 'EU AMLD'],
    official_url: 'https://wolterskluwer.com',
    source_reference: 'Wolters Kluwer Regulatory Solutions Datasheet',
    last_checked_date: '15 September 2026',
    review_status: 'Needs update',
    limitations_notes: 'Taxonomy updates for upcoming PRA rules must be verified with vendor support prior to implementation.',
    connection_type: 'directory_only',
    version_license_notes: 'Enterprise Hosted Cloud',
  },
  {
    id: 'tool-hummingbird',
    name: 'Hummingbird Compliance Workflow',
    provider: 'Hummingbird RegTech Inc',
    category: 'Transaction Monitoring',
    short_description: 'Case management and investigation platform for SAR filings and compliance teams.',
    full_description: 'Modern investigation and Suspicious Activity Report (SAR) orchestration software designed to simplify collaborative case management and regulatory reporting.',
    use_cases: [
      'SAR / STR filing automation',
      'Financial crime investigation case management',
      'Evidence and audit collation',
    ],
    jurisdictions: ['UK FCA', 'Global'],
    official_url: 'https://hummingbird.co',
    source_reference: 'Hummingbird Product Documentation & Review Pack',
    last_checked_date: '01 November 2026',
    review_status: 'Reviewed for listing',
    limitations_notes: 'Operates as an investigation case management overlay. Does not produce raw transaction detection signals directly.',
    connection_type: 'directory_only',
    version_license_notes: 'Cloud Team Subscription',
  },
];

/**
 * Normalizes tool object to ensure all required fields are present
 */
function normalizeToolRecord(tool) {
  return {
    id: tool.id || tool.tool_id || `tool-${Date.now()}`,
    name: tool.name || 'Unnamed Tool',
    provider: tool.provider || tool.developerProvider || 'Verified Provider',
    category: tool.category || 'Compliance',
    short_description: tool.short_description || tool.description || 'Curated compliance software tool.',
    full_description: tool.full_description || tool.fullDescription || tool.description || '',
    use_cases: Array.isArray(tool.use_cases)
      ? tool.use_cases
      : tool.useCase
      ? [tool.useCase]
      : ['Regulatory compliance verification and audit evidence'],
    jurisdictions: Array.isArray(tool.jurisdictions)
      ? tool.jurisdictions
      : tool.jurisdiction
      ? [tool.jurisdiction]
      : ['UK FCA', 'Global'],
    official_url: tool.official_url || tool.url || '#',
    source_reference: tool.source_reference || tool.source || 'Provider Documentation',
    last_checked_date: tool.last_checked_date || tool.lastChecked || 'November 2026',
    review_status: tool.review_status || tool.status || 'Reviewed for listing',
    limitations_notes: tool.limitations_notes || tool.limitations || 'Applicability must be verified for the specific project scope.',
    connection_type: tool.connection_type || 'directory_only',
    version_license_notes: tool.version_license_notes || 'SaaS / Directory Listing',
  };
}

/**
 * Fetches the catalogue of trusted tools strictly from GET /tools
 * (BASE_URL already includes /api/v1 — avoids duplicated /api/v1/api/v1 prefix)
 */
export async function getTools(filters = {}) {
  const data = await apiCall('/tools', 'GET');
  const rawList = Array.isArray(data) ? data : (Array.isArray(data?.tools) ? data.tools : []);
  const catalogue = rawList.map(normalizeToolRecord);

  // Client-side filtering if filters are provided
  return catalogue.filter((tool) => {
    if (filters.search) {
      const q = filters.search.toLowerCase();
      const matchName = tool.name.toLowerCase().includes(q);
      const matchDesc = tool.short_description.toLowerCase().includes(q) || tool.full_description.toLowerCase().includes(q);
      const matchProvider = tool.provider.toLowerCase().includes(q);
      const matchUseCase = (tool.use_cases || []).some((u) => u.toLowerCase().includes(q));
      if (!matchName && !matchDesc && !matchProvider && !matchUseCase) return false;
    }
    if (filters.category && filters.category !== 'All categories') {
      if (tool.category !== filters.category) return false;
    }
    if (filters.jurisdiction && filters.jurisdiction !== 'All jurisdictions') {
      const matchJur = (tool.jurisdictions || []).some(
        (j) => j.toLowerCase() === filters.jurisdiction.toLowerCase()
      );
      if (!matchJur) return false;
    }
    if (filters.review_status && filters.review_status !== 'All statuses') {
      if (tool.review_status !== filters.review_status) return false;
    }
    return true;
  });
}

/**
 * Fetches a single tool record by its tool_id via GET /tools/{toolId}
 */
export async function getToolById(toolId) {
  const data = await apiCall(`/tools/${toolId}`, 'GET');
  return data ? normalizeToolRecord(data) : null;
}

/**
 * Fetches tools associated with a specific project strictly from GET /projects/{projectId}/tools
 */
export async function getProjectTools(projectId) {
  if (!projectId) return [];

  const data = await apiCall(`/projects/${projectId}/tools`, 'GET');
  const associations = Array.isArray(data) ? data : (Array.isArray(data?.tools) ? data.tools : []);

  const allTools = DEFAULT_CURATED_TOOLS.map(normalizeToolRecord);
  return associations.map((assoc) => {
    const tid = assoc.tool_id || assoc.id;
    const matchedTool = allTools.find((t) => t.id === tid) || {};
    return normalizeToolRecord({
      ...matchedTool,
      ...assoc,
      id: tid,
      association_id: assoc.association_id || assoc.id,
      project_id: assoc.project_id || projectId,
      tool_id: tid,
      added_by: assoc.added_by || 'Current Builder',
      added_at: assoc.added_at || assoc.created_at || new Date().toISOString(),
      notes: assoc.notes || '',
      isUsed: true,
    });
  });
}

/**
 * Associates a catalogue tool with a project via POST /projects/{projectId}/tools
 * Throws API errors cleanly rather than faking local success.
 */
export async function addProjectTool(projectId, toolId, userEmail = '', notes = '') {
  if (!projectId || !toolId) {
    throw new Error('Project ID and Tool ID are required.');
  }

  const result = await apiCall(`/projects/${projectId}/tools`, 'POST', {
    tool_id: toolId,
    notes: notes || undefined,
  });

  if (recordAdminAuditLog) {
    recordAdminAuditLog({
      action: 'PROJECT_TOOL_ADDED',
      event_type: 'Project Tool Association',
      actor_email: userEmail,
      affectedResource: `Project ${projectId} / Tool ${toolId}`,
      details: `Tool "${toolId}" recorded for project "${projectId}" under My Used Tools.`,
      status: 'SUCCESS',
    });
  }

  return result;
}

/**
 * Removes a tool association from a project via DELETE /projects/{projectId}/tools/{toolId}
 */
export async function removeProjectTool(projectId, toolId, userEmail = '') {
  if (!projectId || !toolId) {
    throw new Error('Project ID and Tool ID are required.');
  }

  const result = await apiCall(`/projects/${projectId}/tools/${toolId}`, 'DELETE');

  if (recordAdminAuditLog) {
    recordAdminAuditLog({
      action: 'PROJECT_TOOL_REMOVED',
      event_type: 'Project Tool Association',
      actor_email: userEmail,
      affectedResource: `Project ${projectId} / Tool ${toolId}`,
      details: `Tool "${toolId}" removed from project "${projectId}" tool roster.`,
      status: 'SUCCESS',
    });
  }

  return result || { success: true, project_id: projectId, tool_id: toolId };
}

/**
 * Legacy compatibility export for toggleToolUsage
 */
export async function toggleToolUsage(toolId, isUsed = true, projectId = 'default', userEmail = 'builder@example.com') {
  if (isUsed) {
    return addProjectTool(projectId, toolId, userEmail);
  } else {
    return removeProjectTool(projectId, toolId, userEmail);
  }
}
