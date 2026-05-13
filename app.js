/* ═══════════════════════════════════════════════════════════
   Structured Data Extractor — app.js
   Uses Gemini API with automatic model fallback and
   exponential backoff retry for robust extraction.
   Model priority: gemini-2.0-flash → gemini-2.5-flash → gemini-2.5-pro
   Retry delays: 2s → 5s → 10s → 30s
═══════════════════════════════════════════════════════════ */

const SAMPLE_INVOICE = `INVOICE

Apple Inc.
One Apple Park Way
Cupertino, CA 95014
Tel: +1 (408) 996-1010

Invoice Number: APL-2024-008821
Invoice Date: March 15, 2024
Due Date: April 14, 2024
Payment Terms: Net 30

Bill To:
DataSync Solutions LLC
4200 Tech Blvd, Suite 310
Austin, TX 78759

Description                              Qty    Unit Price      Amount
─────────────────────────────────────────────────────────────────────
On-Device ML Model License (Annual)       1      $12,500.00   $12,500.00
LoRA Fine-Tuning Service (20K docs)       1       $4,800.00    $4,800.00
API Access — Premium Tier (12 months)     1       $2,400.00    $2,400.00
Technical Support & Integration           8         $350.00    $2,800.00
─────────────────────────────────────────────────────────────────────
Subtotal:                                                      $22,500.00
Tax (8.25%):                                                    $1,856.25
─────────────────────────────────────────────────────────────────────
TOTAL DUE:                                                     $24,356.25

Payment Instructions:
Please remit payment to Apple Inc. via bank transfer.
Account: 7823-9910-44215  |  Routing: 021000021
Reference: APL-2024-008821

For questions, contact: ar@apple.com`;

const SAMPLE_CONTRACT = `SERVICE AGREEMENT

This Service Agreement ("Agreement") is entered into as of January 10, 2024,
by and between:

Party A: Anthropic PBC, a Delaware corporation
("Service Provider"), located at 548 Market St, PMB 90375, San Francisco, CA 94104

Party B: FinEdge Analytics Ltd, a UK company
("Client"), located at 30 St Mary Axe, London, EC3A 8BF, United Kingdom

WHEREAS, Service Provider desires to provide and Client desires to receive
certain services as described herein;

1. SERVICES
   Service Provider shall deliver: (a) Custom LLM fine-tuning on proprietary
   datasets; (b) Structured data extraction API deployment; (c) Model evaluation
   and benchmarking reports.

2. COMPENSATION
   Client agrees to pay Service Provider a total contract value of $185,000 USD,
   payable in three installments:
   - $65,000 upon contract signing (January 10, 2024)
   - $60,000 upon delivery of trained model (April 1, 2024)
   - $60,000 upon deployment completion (June 30, 2024)

3. TERM
   This Agreement commences on January 10, 2024 and expires on December 31, 2024,
   unless earlier terminated per Section 9.

4. CONFIDENTIALITY
   Both parties agree to maintain confidentiality of all exchanged information
   for a period of five (5) years following the termination of this Agreement.

5. GOVERNING LAW
   This Agreement shall be governed by the laws of the State of California.

IN WITNESS WHEREOF, the parties have executed this Agreement as of the date first written above.

Anthropic PBC — Authorized Signatory: Dario Amodei, CEO
FinEdge Analytics Ltd — Authorized Signatory: Sarah Thornton, CTO`;

// ─── Model Fallback Config ───────────────────────────────
const MODEL_PRIORITY = [
  'gemini-2.0-flash',
  'gemini-2.5-flash',
  'gemini-2.5-pro',
];
const RETRY_DELAYS_MS = [2000, 5000, 10000, 30000]; // backoff steps
const RETRYABLE_STATUSES = new Set([429, 500, 502, 503, 504]);
const CAPACITY_ERRORS = ['MODEL_CAPACITY_EXHAUSTED', 'RESOURCE_EXHAUSTED', 'overloaded', 'capacity'];

// ─── State ───────────────────────────────────────────────
let apiKey = localStorage.getItem('gemini_api_key') || '';
let lastJSON = null;
let jsonVisible = false;
let activeModel = MODEL_PRIORITY[0];

// ─── DOM refs ────────────────────────────────────────────
const apiInput        = document.getElementById('api-key-input');
const btnSaveKey      = document.getElementById('btn-save-key');
const btnInvoice      = document.getElementById('btn-invoice');
const btnContract     = document.getElementById('btn-contract');
const docTextarea     = document.getElementById('doc-textarea');
const charCount       = document.getElementById('char-count');
const btnExtract      = document.getElementById('btn-extract');
const outputPanel     = document.getElementById('output-panel');
const errorToast      = document.getElementById('error-toast');
const errorMsg        = document.getElementById('error-msg');
const btnJsonToggle   = document.getElementById('btn-json-toggle');
const jsonBlock       = document.getElementById('json-block');

// ─── Init ─────────────────────────────────────────────────
if (apiKey) {
  apiInput.value = apiKey;
  apiInput.type = 'password';
}

updateCharCount();

// ─── Event Listeners ──────────────────────────────────────
btnSaveKey.addEventListener('click', () => {
  apiKey = apiInput.value.trim();
  localStorage.setItem('gemini_api_key', apiKey);
  apiInput.type = 'password';
  showSaved();
});

apiInput.addEventListener('keydown', e => {
  if (e.key === 'Enter') btnSaveKey.click();
});

btnInvoice.addEventListener('click', () => {
  docTextarea.value = SAMPLE_INVOICE;
  updateCharCount();
  docTextarea.focus();
  labelBadge('invoice');
});

btnContract.addEventListener('click', () => {
  docTextarea.value = SAMPLE_CONTRACT;
  updateCharCount();
  docTextarea.focus();
  labelBadge('contract');
});

docTextarea.addEventListener('input', updateCharCount);

btnExtract.addEventListener('click', runExtraction);

if (btnJsonToggle) {
  btnJsonToggle.addEventListener('click', () => {
    jsonVisible = !jsonVisible;
    jsonBlock.classList.toggle('visible', jsonVisible);
    btnJsonToggle.textContent = jsonVisible ? '{ } Hide raw JSON' : '{ } View raw JSON';
  });
}

// ─── Utils ────────────────────────────────────────────────
function updateCharCount() {
  const len = docTextarea.value.length;
  charCount.textContent = `${len.toLocaleString()} characters`;
}

function showSaved() {
  const orig = btnSaveKey.textContent;
  btnSaveKey.textContent = '✓ Saved';
  setTimeout(() => { btnSaveKey.textContent = orig; }, 1500);
}

function labelBadge(type) {
  btnInvoice.style.opacity = type === 'invoice' ? '1' : '0.55';
  btnContract.style.opacity = type === 'contract' ? '1' : '0.55';
}

function showError(msg) {
  errorMsg.textContent = msg;
  errorToast.classList.add('visible');
  setTimeout(() => errorToast.classList.remove('visible'), 6000);
}

function setLoading(loading, statusMsg = '') {
  btnExtract.disabled = loading;
  if (loading) {
    btnExtract.classList.add('loading');
    const label = statusMsg || 'Extracting fields…';
    btnExtract.innerHTML = `<div class="spinner"></div> ${label}`;
  } else {
    btnExtract.classList.remove('loading');
    btnExtract.innerHTML = '⚡ Extract Structured Fields';
  }
}

function updateLoadingPanel(msg, modelName) {
  outputPanel.innerHTML = `
    <div class="output-placeholder">
      <div class="spinner" style="width:40px;height:40px;border-width:3px;"></div>
      <p>${msg}</p>
      <div style="display:inline-flex;align-items:center;gap:6px;margin-top:6px;padding:4px 12px;background:rgba(129,140,248,0.12);border:1px solid rgba(129,140,248,0.3);border-radius:20px;font-size:11px;font-family:'Fira Code',monospace;color:var(--accent-indigo);">
        🤖 ${modelName}
      </div>
    </div>`;
}

// ─── Prompt ───────────────────────────────────────────────
function buildPrompt(text) {
  return `You are an expert document parser trained to extract structured information from unstructured text documents such as invoices, contracts, and financial documents.

Analyze the following document and extract the data into a strict JSON object. Return ONLY valid JSON with no markdown formatting, no code fences, and no additional text.

Use these exact field names:
- vendor_name: the company or person issuing the document
- client_name: the recipient or counterparty
- document_type: "invoice" | "contract" | "receipt" | "other"
- document_number: invoice/contract/reference number
- document_date: issuance or effective date (ISO 8601 if possible)
- due_date: payment or expiry due date
- total_amount: total monetary value (string with currency symbol)
- tax_amount: tax or VAT amount (string with currency symbol, or null)
- payment_terms: e.g. "Net 30", "Due on receipt"
- currency: currency code (USD, GBP, EUR, etc.)
- line_items: array of objects with fields { description, quantity, unit_price, amount } — empty array if none
- parties: array of objects with { role, name, address } for all named entities
- governing_law: jurisdiction/law if mentioned
- confidentiality_period: if mentioned
- key_dates: array of { label, date } for any other important dates

For any field that cannot be found, use null.

DOCUMENT:
"""
${text}
"""

Return only the JSON object.`;
}

// ─── Sleep helper ─────────────────────────────────────────
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// ─── Single model attempt ─────────────────────────────────
async function attemptExtraction(model, prompt) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: { temperature: 0.1, maxOutputTokens: 2048 }
    })
  });

  if (!response.ok) {
    const errBody = await response.json().catch(() => ({}));
    const msg = errBody?.error?.message || `HTTP ${response.status}`;
    const isCapacity = CAPACITY_ERRORS.some(k => msg.toLowerCase().includes(k.toLowerCase()));
    const isRetryable = RETRYABLE_STATUSES.has(response.status) || isCapacity;
    const error = new Error(msg);
    error.status = response.status;
    error.retryable = isRetryable;
    throw error;
  }

  const data = await response.json();
  const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
  const cleaned = rawText.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
  return JSON.parse(cleaned);
}

// ─── Main Extraction with Backoff + Fallback ───────────────
async function runExtraction() {
  const text = docTextarea.value.trim();
  if (!text) { showError('Please paste a document or load a sample.'); return; }
  if (!apiKey) { showError('Please enter and save your Gemini API key first.'); return; }

  setLoading(true, 'Starting extraction…');
  errorToast.classList.remove('visible');

  const prompt = buildPrompt(text);
  let lastError = null;

  for (let mi = 0; mi < MODEL_PRIORITY.length; mi++) {
    const model = MODEL_PRIORITY[mi];
    activeModel = model;

    for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt++) {
      // ── Status message ──
      const isRetry = attempt > 0;
      const isFallback = mi > 0;
      let statusLine = isRetry
        ? `Retry ${attempt}/${RETRY_DELAYS_MS.length} · ${model}…`
        : isFallback
          ? `Switching to ${model}…`
          : `Analyzing with ${model}…`;
      setLoading(true, statusLine);
      updateLoadingPanel(
        isRetry
          ? `Retrying (attempt ${attempt + 1}) after ${RETRY_DELAYS_MS[attempt - 1] / 1000}s…`
          : isFallback
            ? `Model capacity exhausted. Trying <strong>${model}</strong>…`
            : `Analyzing document…`,
        model
      );

      try {
        const parsed = await attemptExtraction(model, prompt);
        lastJSON = parsed;
        activeModel = model;
        renderOutput(parsed, model);
        setLoading(false);
        return; // ✅ success
      } catch (err) {
        lastError = err;
        const canRetry = err.retryable && attempt < RETRY_DELAYS_MS.length;

        if (canRetry) {
          const delay = RETRY_DELAYS_MS[attempt];
          setLoading(true, `Waiting ${delay / 1000}s before retry…`);
          updateLoadingPanel(
            `⏳ Waiting <strong>${delay / 1000}s</strong> before retry (attempt ${attempt + 1}/${RETRY_DELAYS_MS.length})…`,
            model
          );
          await sleep(delay);
          continue; // retry same model
        }

        // Non-retryable or exhausted retries → try next model
        break;
      }
    }
  }

  // All models exhausted
  outputPanel.innerHTML = buildEmptyState();
  showError(`Extraction failed after all retries: ${lastError?.message || 'Unknown error'}`);
  setLoading(false);
}

// ─── Render ───────────────────────────────────────────────
const FIELD_ICONS = {
  vendor_name: '🏢',
  client_name: '👥',
  document_type: '📄',
  document_number: '🔖',
  document_date: '📅',
  due_date: '⏰',
  total_amount: '💰',
  tax_amount: '🧾',
  payment_terms: '📋',
  currency: '💱',
  governing_law: '⚖️',
  confidentiality_period: '🔒',
};

const FIELD_LABELS = {
  vendor_name: 'Vendor / Issuer',
  client_name: 'Client / Recipient',
  document_type: 'Document Type',
  document_number: 'Document Number',
  document_date: 'Document Date',
  due_date: 'Due Date',
  total_amount: 'Total Amount',
  tax_amount: 'Tax Amount',
  payment_terms: 'Payment Terms',
  currency: 'Currency',
  governing_law: 'Governing Law',
  confidentiality_period: 'Confidentiality Period',
};

const AMOUNT_KEYS = ['total_amount', 'tax_amount'];

function renderOutput(data) {
  const mainFields = [
    'vendor_name','client_name','document_type','document_number',
    'document_date','due_date','total_amount','tax_amount',
    'payment_terms','currency','governing_law','confidentiality_period'
  ];

  let fieldsHTML = '<div class="fields-grid">';
  mainFields.forEach(key => {
    const val = data[key];
    const icon = FIELD_ICONS[key] || '•';
    const label = FIELD_LABELS[key] || key;
    const isNA = val == null || val === '';
    const isAmount = AMOUNT_KEYS.includes(key);
    fieldsHTML += `
      <div class="field-item">
        <div class="field-icon">${icon}</div>
        <div class="field-content">
          <div class="field-key">${label}</div>
          <div class="field-value ${isNA ? 'na' : isAmount ? 'highlight' : ''}">
            ${isNA ? 'Not found' : escapeHTML(String(val))}
          </div>
        </div>
      </div>`;
  });
  fieldsHTML += '</div>';

  // Key dates
  let datesHTML = '';
  if (Array.isArray(data.key_dates) && data.key_dates.length > 0) {
    datesHTML = `
      <div class="line-items-wrap">
        <div class="line-items-title"><span>📆</span> Key Dates</div>
        <table class="line-table">
          <thead><tr><th>Label</th><th>Date</th></tr></thead>
          <tbody>
            ${data.key_dates.map(d => `<tr><td>${escapeHTML(d.label||'')}</td><td>${escapeHTML(d.date||'')}</td></tr>`).join('')}
          </tbody>
        </table>
      </div>`;
  }

  // Parties
  let partiesHTML = '';
  if (Array.isArray(data.parties) && data.parties.length > 0) {
    partiesHTML = `
      <div class="line-items-wrap">
        <div class="line-items-title"><span>👥</span> Parties</div>
        <table class="line-table">
          <thead><tr><th>Role</th><th>Name</th><th>Address</th></tr></thead>
          <tbody>
            ${data.parties.map(p => `<tr><td>${escapeHTML(p.role||'')}</td><td>${escapeHTML(p.name||'')}</td><td>${escapeHTML(p.address||'')}</td></tr>`).join('')}
          </tbody>
        </table>
      </div>`;
  }

  // Line items
  let lineItemsHTML = '';
  if (Array.isArray(data.line_items) && data.line_items.length > 0) {
    lineItemsHTML = `
      <div class="line-items-wrap">
        <div class="line-items-title"><span>📦</span> Line Items</div>
        <table class="line-table">
          <thead><tr><th>Description</th><th>Qty</th><th>Unit Price</th><th>Amount</th></tr></thead>
          <tbody>
            ${data.line_items.map(item => `
              <tr>
                <td>${escapeHTML(item.description||'')}</td>
                <td>${escapeHTML(String(item.quantity||''))}</td>
                <td>${escapeHTML(String(item.unit_price||''))}</td>
                <td style="color:var(--accent-teal);font-family:'Fira Code',monospace;font-weight:600">${escapeHTML(String(item.amount||''))}</td>
              </tr>`).join('')}
          </tbody>
        </table>
      </div>`;
  }

  outputPanel.innerHTML = `
    ${fieldsHTML}
    ${datesHTML}
    ${partiesHTML}
    ${lineItemsHTML}
    <button class="json-toggle-btn" id="btn-json-toggle">{ } View raw JSON</button>
    <div class="json-block" id="json-block">${escapeHTML(JSON.stringify(lastJSON, null, 2))}</div>
  `;

  // Re-attach events after re-render
  jsonVisible = false;
  document.getElementById('btn-json-toggle').addEventListener('click', () => {
    jsonVisible = !jsonVisible;
    document.getElementById('json-block').classList.toggle('visible', jsonVisible);
    document.getElementById('btn-json-toggle').textContent = jsonVisible ? '{ } Hide raw JSON' : '{ } View raw JSON';
  });
}

function buildLoadingState() {
  return `
    <div class="output-placeholder">
      <div class="spinner" style="width:40px;height:40px;border-width:3px;"></div>
      <p>Analyzing document with Gemini…</p>
      <div style="display:inline-flex;align-items:center;gap:6px;margin-top:6px;padding:4px 12px;background:rgba(129,140,248,0.12);border:1px solid rgba(129,140,248,0.3);border-radius:20px;font-size:11px;font-family:'Fira Code',monospace;color:var(--accent-indigo);">🤖 ${MODEL_PRIORITY[0]}</div>
    </div>`;
}

function buildEmptyState() {
  return `
    <div class="output-placeholder">
      <div class="placeholder-icon">🔍</div>
      <p>Structured fields will appear here<br>after extraction.</p>
    </div>`;
}

function escapeHTML(str) {
  return str.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

// Populate initial empty state
outputPanel.innerHTML = buildEmptyState();
