import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  Anchor, Mail, FileText, FileEdit, Send, Users, Settings, LogOut,
  Search, Plus, Trash2, CheckCircle2, AlertCircle, RefreshCw,
  Ship, Building2, MapPin, Fuel, DollarSign, ArrowLeft, ExternalLink, Check,
  Clock, TrendingDown, Award, Filter, Database, X
} from 'lucide-react';

const API_BASE = '/api';

function formatLocalDateTime(ts) {
  if (!ts) return '—';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return String(ts);
  return d.toLocaleString(undefined, {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  });
}

function getLocalDateYYYYMMDD() {
  return new Date().toLocaleDateString('en-CA');
}

function formatClockNow() {
  return new Date().toLocaleString(undefined, {
    weekday: 'short',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: true,
  });
}

function getEmailForwardMeta(email) {
  if (!email) return { isForwarded: false, byEmployee: false, forwardedBy: '' };
  const hasFwSubj = /^(?:fw|fwd)\s*:/i.test((email.subject || '').trim());
  const isForwarded = Boolean(email.is_forwarded || hasFwSubj);
  const byEmployee = Boolean(email.forwarded_by_employee);
  const forwardedBy = email.forwarded_by || email.sender_name || email.sender_email || '';
  return { isForwarded, byEmployee, forwardedBy };
}

const DEFAULT_GRADE_SPECS = {
  VLSFO: 'ISO 8217 RMG 380 0.50% S',
  HSFO: 'ISO 8217 RMG 380 3.50% S',
  MGO: 'ISO 8217 DMA 0.10% S',
  LSMGO: 'ISO 8217 DMA 0.10% S',
  ULSFO: 'ISO 8217 RMG 0.10% S',
  LNG: 'ISO 16903 LNG Marine Fuel',
  B24: 'B24 Biofuel Blend (24% FAME)',
  B30: 'B30 Biofuel Blend (30% FAME)',
};

const EMAIL_CATEGORY_META = {
  NEW_ENQUIRY: { label: 'New Enquiry', cls: 'bg-blue-50 text-blue-800 border-blue-200' },
  AVAILABILITY_ENQUIRY: { label: 'Availability', cls: 'bg-sky-50 text-sky-800 border-sky-200' },
  QUOTATION_NEGOTIATION: { label: 'Negotiation', cls: 'bg-amber-50 text-amber-900 border-amber-300' },
  ORDER_CONFIRMATION: { label: 'Order Confirmation', cls: 'bg-emerald-50 text-emerald-800 border-emerald-300' },
  DELIVERY_SCHEDULE: { label: 'Delivery Schedule', cls: 'bg-cyan-50 text-cyan-800 border-cyan-200' },
  CANCELLATION_REQUEST: { label: 'Cancellation', cls: 'bg-red-50 text-red-800 border-red-300' },
  QUANTITY_AMENDMENT: { label: 'Qty Amendment', cls: 'bg-amber-100 text-amber-900 border-amber-300' },
  ETA_AMENDMENT: { label: 'ETA Change', cls: 'bg-amber-50 text-amber-800 border-amber-200' },
  CREDIT_TERMS_ENQUIRY: { label: 'Credit Terms', cls: 'bg-violet-50 text-violet-800 border-violet-200' },
  QUALITY_COMPLAINT: { label: 'Quality Complaint', cls: 'bg-rose-100 text-rose-900 border-rose-300' },
  INVOICE_BDN_ENQUIRY: { label: 'Invoice / BDN', cls: 'bg-slate-100 text-slate-800 border-slate-300' },
  CONTRACT_ENQUIRY: { label: 'Long-Term Contract', cls: 'bg-indigo-50 text-indigo-800 border-indigo-200' },
  ALTERNATIVE_FUEL_ENQUIRY: { label: 'LNG / Biofuel', cls: 'bg-teal-50 text-teal-800 border-teal-200' },
};

function formatQtyRange(minQty, maxQty, uom = 'MT') {
  const unit = uom || 'MT';
  const a = minQty ?? '';
  const b = maxQty ?? '';
  if (a !== '' && b !== '' && Number(a) === Number(b)) {
    return `${a} ${unit}`;
  }
  if (a !== '' && b !== '') {
    return `${a}–${b} ${unit}`;
  }
  const single = a !== '' ? a : b;
  return single !== '' ? `${single} ${unit}` : unit;
}

function formatEnquiryGradesSummary(enq) {
  if (Array.isArray(enq?.product_lines) && enq.product_lines.length > 0) {
    return enq.product_lines
      .map((pl) => `${pl.product}: ${formatQtyRange(pl.min_qty, pl.max_qty, pl.uom || enq.uom || 'MT')}`)
      .join(' • ');
  }
  return `${enq?.fuel_grade || ''} (${formatQtyRange(enq?.min_qty, enq?.max_qty, enq?.uom || 'MT')})`;
}

function renderEnquiryGradesPills(enq) {
  const lines =
    Array.isArray(enq?.product_lines) && enq.product_lines.length > 0
      ? enq.product_lines
      : (enq?.fuel_grade || 'VLSFO')
          .split(',')
          .map((g) => g.trim())
          .filter(Boolean)
          .map((g) => ({
            product: g,
            min_qty: enq?.min_qty,
            max_qty: enq?.max_qty,
            uom: enq?.uom || 'MT',
          }));
  return (
    <div className="space-y-1">
      {lines.map((pl, idx) => (
        <div key={idx} className="flex items-center gap-1.5 whitespace-nowrap">
          <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-800 border border-slate-200 text-[10px] font-bold">
            {pl.product}
          </span>
          <span className="text-xs font-medium text-slate-700">
            {formatQtyRange(pl.min_qty, pl.max_qty, pl.uom || enq?.uom || 'MT')}
          </span>
        </div>
      ))}
    </div>
  );
}

function extractEnquiryFromEmail(email, portsList = [], customersList = []) {
  const text = `${email.subject || ''}\n${email.body || ''}`;
  const imoMatch = text.match(/\bIMO[:\s#]*([0-9]{7})\b/i);
  const vesselLabelMatch = text.match(/\bVessel(?:\s*Name)?\s*[:\-]\s*([A-Za-z0-9\s.'-]+?)(?=\s*(?:\(|\bIMO\b|\bPort\b|\bETA\b|\r?\n|$))/i);
  const vesselMvMatch = text.match(/\b(?:MV|M\/V)\.?\s+([A-Za-z0-9\s.'-]+?)(?=\s*(?:\(|\bIMO\b|\bPort\b|\bETA\b|\r?\n|$))/i);
  const vesselMatch = vesselLabelMatch || vesselMvMatch;
  const matchedPorts = portsList
    .map((p) => {
      const escaped = p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const m = new RegExp(`\\b${escaped}\\b`, 'i').exec(text);
      return m ? { port: p, idx: m.index } : null;
    })
    .filter(Boolean)
    .sort((a, b) => a.idx - b.idx)
    .map((item) => item.port);
  const portMatch = Array.from(new Set(matchedPorts)).join(', ');
  const qtySourceText = (() => {
    const revSec = text.match(/Revised\s+requirement\s*[:\-]?([\s\S]+?)(?:\bPort\b|\bETA\b|\bPlease\b|$)/i);
    return revSec ? revSec[1] : text;
  })();
  const qtyRange = qtySourceText.match(/(\d[\d,]{1,6})\s*(?:-|to|–)\s*(\d[\d,]{1,6})\s*MT/i);
  const singleQty = qtySourceText.match(/(\d[\d,]{1,6})\s*MT/i);
  const parseNum = (s) => (s ? Number(String(s).replace(/,/g, '')) : '');
  const fallbackMin = qtyRange ? parseNum(qtyRange[1]) : singleQty ? parseNum(singleQty[1]) : '';
  const fallbackMax = qtyRange ? parseNum(qtyRange[2]) : singleQty ? parseNum(singleQty[1]) : '';

  const gradeTokens = [...qtySourceText.matchAll(/\b(VLSFO|HSFO|MGO|LSMGO|ULSFO|LNG|B24|B30)\b/gi)];
  const gradeLineMap = new Map();
  gradeTokens.forEach((tok, idx) => {
    const grade = tok[1].toUpperCase();
    const tokStart = tok.index ?? 0;
    const tokEnd = tokStart + tok[0].length;
    const nlNext = qtySourceText.indexOf('\n', tokEnd);
    const nextTokStart = idx + 1 < gradeTokens.length ? (gradeTokens[idx + 1].index ?? qtySourceText.length) : qtySourceText.length;
    const afterEnd = Math.min(nlNext === -1 ? qtySourceText.length : nlNext, nextTokStart);
    const afterSlice = qtySourceText.slice(tokEnd, afterEnd);

    const nlPrev = qtySourceText.lastIndexOf('\n', tokStart);
    const prevTokEnd = idx > 0 ? ((gradeTokens[idx - 1].index ?? 0) + gradeTokens[idx - 1][0].length) : 0;
    const beforeSlice = qtySourceText.slice(Math.max(nlPrev === -1 ? 0 : nlPrev + 1, prevTokEnd), tokStart);

    const matchQty = (frag) => {
      const r = frag.match(/(\d[\d,]{1,6})\s*(?:-|to|–)\s*(\d[\d,]{1,6})\s*MT/i);
      if (r) return { min: parseNum(r[1]), max: parseNum(r[2]) };
      const s = frag.match(/(\d[\d,]{1,6})\s*MT/i);
      if (s) return { min: parseNum(s[1]), max: parseNum(s[1]) };
      return null;
    };
    let foundQty = matchQty(afterSlice) || matchQty(beforeSlice);
    if (!foundQty && nlNext !== -1 && nlNext < nextTokStart) {
      // Handle table/column emails like "VLSFO\n\n150 MT\n\nHSFO\n\n100 MT"
      const betweenGrades = qtySourceText.slice(nlNext, nextTokStart);
      const nextLineQty = betweenGrades.match(/^\s*(?:(\d[\d,]{1,6})\s*(?:-|to|–)\s*(\d[\d,]{1,6})|(\d[\d,]{1,6}))\s*MT\b/i);
      if (nextLineQty) {
        foundQty = nextLineQty[1]
          ? { min: parseNum(nextLineQty[1]), max: parseNum(nextLineQty[2]) }
          : { min: parseNum(nextLineQty[3]), max: parseNum(nextLineQty[3]) };
      }
    }
    const existing = gradeLineMap.get(grade);
    if (!existing) {
      gradeLineMap.set(grade, foundQty);
    } else if (!existing.min && foundQty) {
      gradeLineMap.set(grade, foundQty);
    }
  });

  const uniqueGrades = Array.from(gradeLineMap.keys());
  const anyLineHadQty = Array.from(gradeLineMap.values()).some(Boolean);
  const product_lines = uniqueGrades.map((grade) => {
    const q = gradeLineMap.get(grade);
    const minQ = q ? q.min : (!anyLineHadQty || uniqueGrades.length === 1 ? fallbackMin : '');
    const maxQ = q ? q.max : (!anyLineHadQty || uniqueGrades.length === 1 ? fallbackMax : '');
    return {
      product: grade,
      spec: DEFAULT_GRADE_SPECS[grade] || 'ISO 8217:2017',
      min_qty: minQ,
      max_qty: maxQ,
      uom: 'MT',
      remarks: '',
    };
  });

  const fwMeta = getEmailForwardMeta(email);
  const effectiveSenderEmail = fwMeta.isForwarded
    ? (email.original_sender_email || (fwMeta.byEmployee ? '' : email.sender_email || ''))
    : (email.sender_email || '');
  const effectiveSenderName = fwMeta.isForwarded
    ? (email.original_sender_name || (fwMeta.byEmployee ? '' : email.sender_name || ''))
    : (email.sender_name || '');

  const matchedCustomer = customersList.find(
    (c) =>
      text.toLowerCase().includes(c.name.toLowerCase()) ||
      (effectiveSenderEmail && effectiveSenderEmail.toLowerCase() === (c.email || '').toLowerCase())
  );

  const deliveryType = /\bex[\-\s]?pipe\b/i.test(text)
    ? 'Ex-Pipe'
    : /\btruck\b/i.test(text)
    ? 'Truck'
    : 'Barge';
  const etaIso = email.extracted?.eta || '';
  const priority = email.priority || email.extracted?.priority || (/\b(?:urgent|urgently|asap|immediate|emergency|critical)\b/i.test(text) ? 'Urgent' : 'Normal');
  const enquiryType = email.extracted?.enquiry_type || EMAIL_CATEGORY_META[email.email_category]?.label || 'New Bunker Enquiry';

  return {
    customer_name: matchedCustomer ? matchedCustomer.name : effectiveSenderName || '',
    contact_name: matchedCustomer ? matchedCustomer.contact : effectiveSenderName || '',
    contact_email: effectiveSenderEmail || (matchedCustomer ? matchedCustomer.email : '') || '',
    vessel_name: email.extracted?.vessel_name || (vesselMatch ? vesselMatch[1].trim() : ''),
    imo: email.extracted?.imo_number || (imoMatch ? imoMatch[1] : ''),
    port: email.extracted?.port || portMatch,
    delivery_type: deliveryType,
    eta_from: etaIso ? `${etaIso}T08:00` : '',
    fuel_grade: uniqueGrades.join(', '),
    product_lines,
    min_qty: product_lines[0]?.min_qty ?? fallbackMin,
    max_qty: product_lines[0]?.max_qty ?? fallbackMax,
    currency: 'USD',
    payment_term: matchedCustomer ? matchedCustomer.term : '30 Days',
    priority,
    enquiry_type: enquiryType,
    source_email_id: email.id,
  };
}

function createDefaultEnquiryForm() {
  return {
    customer_name: '',
    contact_name: '',
    contact_email: '',
    inquiry_date: getLocalDateYYYYMMDD(),
    vessel_name: '',
    imo: '',
    port: '',
    delivery_location: '',
    delivery_type: 'Barge',
    eta_from: '',
    eta_to: '',
    etd: '',
    currency: 'USD',
    payment_term: '30 Days',
    remarks: '',
    revision_note: '',
    priority: 'Normal',
    enquiry_type: 'New Bunker Enquiry',
    source_email_id: null,
  };
}

function createDefaultProductRows() {
  return [{ id: Date.now(), product: 'VLSFO', spec: 'ISO 8217 RMG 380 0.50% S', min_qty: '', max_qty: '', uom: 'MT', remarks: '' }];
}

function LiveClock() {
  const [clock, setClock] = useState(() => formatClockNow());
  useEffect(() => {
    const t = setInterval(() => setClock(formatClockNow()), 1000);
    return () => clearInterval(t);
  }, []);
  return <>{clock}</>;
}

export default function MaritimeDesk() {
  const [userEmail, setUserEmail] = useState(() => localStorage.getItem('md_user') || '');
  const [loginEmail, setLoginEmail] = useState('');
  const [loginPass, setLoginPass] = useState('');
  const [loginError, setLoginError] = useState('');
  const [loggingIn, setLoggingIn] = useState(false);
  const [userCheck, setUserCheck] = useState(null);
  const [passCheck, setPassCheck] = useState(null);
  const toastTimerRef = useRef(null);
  const initialHashSyncedRef = useRef(false);

  const [tab, setTab] = useState('dashboard');
  const [backendStatus, setBackendStatus] = useState({ connected: false, db_connected: false, database: 'postgresql', smtp_imap_configured: false, gmail_user: '' });
  const [mailboxInfo, setMailboxInfo] = useState({ account_email: '', mailbox_email: '', imap_host: '', smtp_host: '', smtp_port: 465, configured: false });
  const [mailboxForm, setMailboxForm] = useState({ mailbox_email: '', mailbox_app_password: '', imap_host: 'imap.gmail.com', smtp_host: 'smtp.gmail.com', smtp_port: '465' });
  const [savingMailbox, setSavingMailbox] = useState(false);
  const [deskAccounts, setDeskAccounts] = useState([]);
  const [accountForm, setAccountForm] = useState({
    email: '',
    full_name: '',
    role: 'Desk Trader',
    password: '',
    provider: 'auto',
    mailbox_app_password: '',
  });
  const [savingAccount, setSavingAccount] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [toast, setToast] = useState(null);

  const [emails, setEmails] = useState([]);
  const [emailArchive, setEmailArchive] = useState([]);
  const [emailViewerModal, setEmailViewerModal] = useState(null);
  const [enquiries, setEnquiries] = useState([]);
  const [drafts, setDrafts] = useState([]);
  const [suppliers, setSuppliers] = useState([]);
  const [rfqs, setRfqs] = useState([]);
  const [quotes, setQuotes] = useState([]);
  const [vessels, setVessels] = useState([]);
  const [customers, setCustomers] = useState([]);
  const [ports, setPorts] = useState([]);
  const [auditLogs, setAuditLogs] = useState([]);
  const [showSupersededQuotes, setShowSupersededQuotes] = useState(false);
  const [retryingRfqId, setRetryingRfqId] = useState(null);
  const [filterRules, setFilterRules] = useState({ include_keywords: '', exclude_keywords: '', exclude_senders: '' });

  const [selectedEmail, setSelectedEmail] = useState(null);
  const [selectedEnquiry, setSelectedEnquiry] = useState(null);
  const [selectedRfqId, setSelectedRfqId] = useState(null);
  const [emailSearch, setEmailSearch] = useState('');
  const [enquirySearch, setEnquirySearch] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(null);

  // Enquiry Form State
  const [form, setForm] = useState(() => createDefaultEnquiryForm());
  const [productRows, setProductRows] = useState(() => createDefaultProductRows());
  const [createEnquiryAttempted, setCreateEnquiryAttempted] = useState(false);
  const [editingDraftId, setEditingDraftId] = useState(null);
  const [editingEnquiryId, setEditingEnquiryId] = useState(null);
  const [customFuelGrades, setCustomFuelGrades] = useState(() => {
    try {
      const saved = JSON.parse(localStorage.getItem('maritime_custom_fuel_grades') || '[]');
      return Array.isArray(saved) ? saved.filter(Boolean) : [];
    } catch {
      return [];
    }
  });
  const [supNewFuelInput, setSupNewFuelInput] = useState('');

  // Supplier & Customer Form State
  const [supForm, setSupForm] = useState({
    name: '',
    contact_person: '',
    email: '',
    fuel_grades: 'VLSFO, HSFO, MGO',
    ports: 'Singapore, Fujairah, Rotterdam',
    phone: '',
    default_margin: '',
  });
  const [editingSupplierId, setEditingSupplierId] = useState(null);
  const [supFormError, setSupFormError] = useState('');
  const [supMargins, setSupMargins] = useState({});
  const [custForm, setCustForm] = useState({
    name: '',
    contact_name: '',
    email: '',
    payment_term: '30 Days',
  });

  // RFQ Dispatch State
  const [rfqSupplierEmails, setRfqSupplierEmails] = useState([]);
  const [rfqTargetPort, setRfqTargetPort] = useState('');
  const [rfqSelectedGrades, setRfqSelectedGrades] = useState([]);
  const [rfqRouteAllSuppliersAllPorts, setRfqRouteAllSuppliersAllPorts] = useState(false);
  const [rfqPreviewExpanded, setRfqPreviewExpanded] = useState(false);
  const [rfqPreviewPort, setRfqPreviewPort] = useState('');
  const [rfqSupplierSearch, setRfqSupplierSearch] = useState('');
  const [showAllRfqSuppliers, setShowAllRfqSuppliers] = useState(false);
  const [sendingRfq, setSendingRfq] = useState(false);
  const [compareScope, setCompareScope] = useState('reference');
  const [margins, setMargins] = useState({});
  const [quoteEdits, setQuoteEdits] = useState({});
  const [offers, setOffers] = useState([]);
  const [supplierConfirmations, setSupplierConfirmations] = useState([]);
  const [marketPrices, setMarketPrices] = useState([]);
  const [marketEditVal, setMarketEditVal] = useState('');
  const [syncingMarketPrices, setSyncingMarketPrices] = useState(false);
  const [offerModal, setOfferModal] = useState(null);
  const [sendingOffer, setSendingOffer] = useState(false);
  const [supplierConfirmModal, setSupplierConfirmModal] = useState(null);
  const [sendingSupplierConfirm, setSendingSupplierConfirm] = useState(false);

  // Intake & Inbox Review State
  const [showIntakeModal, setShowIntakeModal] = useState(false);
  const [intakeForm, setIntakeForm] = useState({ sender_name: '', sender_email: '', subject: '', body: '' });
  const [intakePdfFile, setIntakePdfFile] = useState(null);
  const [showSourceEmailInForm, setShowSourceEmailInForm] = useState(false);
  const [inboxMainTab, setInboxMainTab] = useState('inquiries');
  const [quotesSubTab, setQuotesSubTab] = useState('needs_review');
  const [reviewQuoteModal, setReviewQuoteModal] = useState(null);
  const [savingReview, setSavingReview] = useState(false);
  const [readItems, setReadItems] = useState({});
  const [inboxCategoryFilter, setInboxCategoryFilter] = useState('ALL');
  const [emailReplyModal, setEmailReplyModal] = useState(null);
  const [sendingEmailReply, setSendingEmailReply] = useState(false);

  const notify = (msg, type = 'success') => {
    setToast({ msg, type });
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(null), 4000);
  };

  const TO_USD_RATES = { USD: 1, EUR: 1.08, SGD: 0.74, INR: 0.012, AED: 0.272, GBP: 1.27 };
  const convertCurrency = (amount, fromCurrency, toCurrency) => {
    const from = (fromCurrency || 'USD').toUpperCase();
    const to = (toCurrency || 'USD').toUpperCase();
    const value = Number(amount || 0);
    if (value <= 0 || !TO_USD_RATES[from] || !TO_USD_RATES[to]) return value;
    return value * TO_USD_RATES[from] / TO_USD_RATES[to];
  };
  const quoteToUsd = (q) => {
    return convertCurrency(q?.quoted_price_mt, q?.currency, 'USD');
  };
  const getQuoteEnquiryCurrency = (q) => {
    const linkedRfq = rfqs.find((r) => r.id === q?.rfq_id);
    const linkedEnquiry = enquiries.find((e) => e.id === linkedRfq?.enquiry_id);
    return (linkedEnquiry?.currency || q?.currency || 'USD').toUpperCase();
  };

  const authFetch = async (url, options = {}) => {
    const token = localStorage.getItem('md_token');
    const headers = { ...(options.headers || {}) };
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await fetch(url, { ...options, headers });
    if (res.status === 401) {
      localStorage.removeItem('md_user');
      localStorage.removeItem('md_token');
      setUserEmail('');
    }
    return res;
  };

  const checkDeskUser = async (rawEmail) => {
    const email = (rawEmail || '').trim();
    if (!email || !email.includes('@')) {
      setUserCheck(null);
      return null;
    }
    if (userCheck && userCheck.email.toLowerCase() === email.toLowerCase()) {
      return userCheck;
    }
    try {
      const res = await fetch(`${API_BASE}/auth/check`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
      });
      if (!res.ok) return null;
      const data = await res.json();
      const result = {
        valid: Boolean(data.valid_user),
        inactive: Boolean(data.inactive),
        message: data.valid_user
          ? 'Valid user'
          : data.inactive
          ? 'Account is deactivated'
          : 'Not a valid user',
        email,
      };
      setUserCheck(result);
      if (!result.valid) setPassCheck(null);
      return result;
    } catch {
      return null;
    }
  };

  const checkDeskPassword = async (rawEmail, rawPassword) => {
    const email = (rawEmail || '').trim();
    if (!email || !rawPassword) {
      setPassCheck(null);
      return null;
    }
    if (
      passCheck &&
      passCheck.email.toLowerCase() === email.toLowerCase() &&
      passCheck.password === rawPassword
    ) {
      return passCheck;
    }
    try {
      const res = await fetch(`${API_BASE}/auth/verify-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password: rawPassword }),
      });
      if (res.ok) {
        setUserCheck({ valid: true, inactive: false, message: 'Valid user', email });
        const okRes = { valid: true, message: 'Valid password', email, password: rawPassword };
        setPassCheck(okRes);
        return okRes;
      }
      const err = await res.json().catch(() => ({}));
      const detail = (err.detail || '').toLowerCase();
      if (detail.includes('deactivated')) {
        setUserCheck({ valid: false, inactive: true, message: 'Account is deactivated', email });
        setPassCheck(null);
        return null;
      }
      if (detail.includes('invalid user')) {
        setUserCheck({ valid: false, inactive: false, message: 'Not a valid user', email });
        setPassCheck(null);
        return null;
      }
      const badRes = { valid: false, message: 'Invalid password', email, password: rawPassword };
      setPassCheck(badRes);
      return badRes;
    } catch {
      return null;
    }
  };

  const loadState = async () => {
    try {
      const token = localStorage.getItem('md_token');
      const healthRes = await fetch(`${API_BASE}/health`);
      if (healthRes.ok) {
        const h = await healthRes.json();
        setBackendStatus({ connected: true, ...h });
      }
      if (!token) {
        if (localStorage.getItem('md_user')) {
          localStorage.removeItem('md_user');
          setUserEmail('');
        }
        return;
      }
      const stateRes = await authFetch(`${API_BASE}/state`);
      if (stateRes.ok) {
        const data = await stateRes.json();
        setEmails(data.emails || []);
        setEmailArchive(data.email_archive || []);
        setEnquiries(data.enquiries || []);
        setDrafts(data.drafts || []);
        setSuppliers(data.suppliers || []);
        setRfqs(data.rfqs || []);
        setQuotes(data.quotes || []);
        setOffers(data.offers || []);
        setSupplierConfirmations(data.supplier_confirmations || []);
        setMarketPrices(data.market_prices || []);
        setVessels(data.vessels || []);
        setCustomers(data.customers || []);
        setPorts(data.ports || []);
        setAuditLogs(data.audit_logs || []);
        setDeskAccounts(data.desk_accounts || []);
        if (data.mailbox) {
          setMailboxInfo(data.mailbox);
          if (data.mailbox.account_email) {
            localStorage.setItem('md_user', data.mailbox.account_email);
            setUserEmail(data.mailbox.account_email);
          }
          setMailboxForm((prev) =>
            prev.mailbox_email && prev.mailbox_email === data.mailbox.mailbox_email
              ? prev
              : {
                  mailbox_email: data.mailbox.mailbox_email || '',
                  mailbox_app_password: '',
                  imap_host: data.mailbox.imap_host || 'imap.gmail.com',
                  smtp_host: data.mailbox.smtp_host || 'smtp.gmail.com',
                  smtp_port: String(data.mailbox.smtp_port || 465),
                }
          );
        }
        if (data.filter_rules) {
          setFilterRules((prev) =>
            prev.include_keywords === '' && prev.exclude_keywords === '' ? data.filter_rules : prev
          );
        }
        setSelectedEnquiry((prev) => {
          if (!prev) return null;
          return (data.enquiries || []).find((e) => e.id === prev.id) || prev;
        });
        setSelectedRfqId((prev) => {
          const list = data.rfqs || [];
          if (prev && list.some((r) => r.id === prev)) return prev;
          return list.length > 0 ? list[0].id : null;
        });
      }
    } catch {
      setBackendStatus((prev) => ({ ...prev, connected: false }));
    }
  };

  const handleSyncMailbox = async () => {
    setSyncing(true);
    try {
      const res = await authFetch(`${API_BASE}/sync`, { method: 'POST' });
      const data = await res.json();
      await loadState();
      if (data.synced) {
        notify(`Live Gmail synced (${data.checked} unread messages checked)`);
      } else {
        notify(data.reason || 'Configure GMAIL_APP_PASSWORD in backend/.env', 'error');
      }
    } catch {
      notify('FastAPI backend offline — start uvicorn main:app --port 8000', 'error');
    } finally {
      setSyncing(false);
    }
  };

  const handleRetryRfqSend = async (rfqId) => {
    setRetryingRfqId(rfqId);
    try {
      const res = await authFetch(`${API_BASE}/rfqs/${encodeURIComponent(rfqId)}/retry-send`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const data = await res.json().catch(() => ({}));
      await loadState();
      if (data.smtp_sent) {
        notify(`RFQ ${rfqId} resent via Gmail SMTP (${(data.recipients || []).join(', ')})`);
      } else {
        notify(data.smtp_error || `Dispatch status: ${data.dispatch_status || 'FAILED'}`, 'error');
      }
    } catch {
      notify('Backend unreachable — check FastAPI server', 'error');
    } finally {
      setRetryingRfqId(null);
    }
  };

  const handleDownloadBackup = async () => {
    try {
      const res = await authFetch(`${API_BASE}/backup`);
      if (!res.ok) {
        notify('Failed to export database backup', 'error');
        return;
      }
      const data = await res.json();
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `maritime-desk-backup-${getLocalDateYYYYMMDD()}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      await loadState();
      notify('PostgreSQL JSON backup downloaded');
    } catch {
      notify('Failed to download backup', 'error');
    }
  };

  useEffect(() => {
    if (userEmail) return;
    const trimmed = loginEmail.trim();
    if (!trimmed || !trimmed.includes('@') || !trimmed.includes('.')) {
      setUserCheck(null);
      setPassCheck(null);
      return;
    }
    const timer = setTimeout(() => {
      checkDeskUser(trimmed);
    }, 350);
    return () => clearTimeout(timer);
  }, [loginEmail, userEmail]);

  useEffect(() => {
    if (userEmail) return;
    const trimmed = loginEmail.trim();
    if (!trimmed || !loginPass || !userCheck?.valid) {
      if (!loginPass) setPassCheck(null);
      return;
    }
    const timer = setTimeout(() => {
      checkDeskPassword(trimmed, loginPass);
    }, 350);
    return () => clearTimeout(timer);
  }, [loginEmail, loginPass, userCheck?.valid, userEmail]);

  const getReadStorageKey = (emailAddr) =>
    `md_read_items_${String(emailAddr || '').trim().toLowerCase()}`;

  const updateReadItems = (updater) => {
    setReadItems((prev) => {
      const next = typeof updater === 'function' ? updater(prev) : updater;
      if (userEmail) {
        try {
          localStorage.setItem(getReadStorageKey(userEmail), JSON.stringify(next));
        } catch {
          // Ignore quota errors
        }
      }
      return next;
    });
  };

  const markKeysRead = (keys) => {
    if (!Array.isArray(keys) || keys.length === 0) return;
    updateReadItems((prev) => {
      let changed = false;
      const next = { ...prev };
      keys.forEach((k) => {
        if (k && !next[k]) {
          next[k] = true;
          changed = true;
        }
      });
      return changed ? next : prev;
    });
  };

  const toggleKeyRead = (key) => {
    if (!key) return;
    updateReadItems((prev) => {
      const next = { ...prev };
      if (next[key]) delete next[key];
      else next[key] = true;
      return next;
    });
  };

  useEffect(() => {
    if (!userEmail) {
      setReadItems({});
      return;
    }
    try {
      const raw = localStorage.getItem(getReadStorageKey(userEmail));
      setReadItems(raw ? JSON.parse(raw) || {} : {});
    } catch {
      setReadItems({});
    }
    loadState();
    authFetch(`${API_BASE}/market-prices/sync-live`, { method: 'POST' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data?.prices?.length) setMarketPrices(data.prices);
      })
      .catch(() => {});
    const interval = setInterval(loadState, 5000);
    return () => clearInterval(interval);
  }, [userEmail]);

  const navigateTab = (nextTab) => {
    setTab(nextTab);
    if (nextTab !== 'enquiry-detail') {
      window.history.replaceState(null, '', `#${nextTab}`);
    }
  };

  const openEnquiryDetails = (enq) => {
    if (!enq) return;
    setSelectedEnquiry(enq);
    setTab('enquiry-detail');
    window.history.pushState({ tab: 'enquiry-detail', enquiryId: enq.id }, '', `#enquiry/${encodeURIComponent(enq.id)}`);
  };

  useEffect(() => {
    const syncFromHash = () => {
      const h = window.location.hash || '';
      if (h.startsWith('#enquiry/')) {
        const id = decodeURIComponent(h.slice('#enquiry/'.length));
        const found = enquiries.find((e) => e.id === id);
        if (found) {
          setSelectedEnquiry(found);
          setTab('enquiry-detail');
          return true;
        }
        return false;
      } else if (h.startsWith('#') && h.length > 1) {
        const target = h.slice(1);
        if (['dashboard', 'emails', 'enquiries', 'drafts', 'rfqs', 'customers', 'suppliers', 'settings', 'new-enquiry'].includes(target)) {
          setTab(target);
          return true;
        }
      }
      return false;
    };
    window.addEventListener('hashchange', syncFromHash);
    window.addEventListener('popstate', syncFromHash);
    if (!initialHashSyncedRef.current) {
      const h = window.location.hash || '';
      if (h.startsWith('#enquiry/')) {
        if (enquiries.length > 0) {
          syncFromHash();
          initialHashSyncedRef.current = true;
        }
      } else {
        syncFromHash();
        initialHashSyncedRef.current = true;
      }
    }
    return () => {
      window.removeEventListener('hashchange', syncFromHash);
      window.removeEventListener('popstate', syncFromHash);
    };
  }, [enquiries]);

  const handleLogin = async (e) => {
    e.preventDefault();
    if (loggingIn) return;
    const email = loginEmail.trim();
    if (!email || !loginPass) {
      if (!email) {
        setUserCheck({ valid: false, inactive: false, message: 'Enter your desk email address.', email: '' });
      }
      if (!loginPass) {
        setPassCheck({ valid: false, message: 'Enter your desk password.', email, password: '' });
      }
      const msg = 'Enter your desk email and password.';
      setLoginError(msg);
      notify(msg, 'error');
      return;
    }
    setLoggingIn(true);
    setLoginError('');
    try {
      const res = await fetch(`${API_BASE}/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password: loginPass }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        const detail = err.detail || 'Invalid desk credentials.';
        const detailL = detail.toLowerCase();
        if (detailL.includes('deactivated')) {
          setUserCheck({ valid: false, inactive: true, message: 'Account is deactivated. Login rejected.', email });
          setPassCheck(null);
        } else if (detailL.includes('valid user')) {
          setUserCheck({ valid: true, inactive: false, message: 'Valid user', email });
          setPassCheck({ valid: false, message: 'Invalid password', email, password: loginPass });
        } else if (detailL.includes('invalid user')) {
          setUserCheck({ valid: false, inactive: false, message: 'Not a valid user', email });
          setPassCheck(null);
        }
        setLoginError(detail);
        return;
      }
      const data = await res.json();
      setLoginError('');
      setUserCheck(null);
      setPassCheck(null);
      setLoginEmail('');
      setLoginPass('');
      localStorage.setItem('md_user', data.email);
      if (data.token) localStorage.setItem('md_token', data.token);
      if (data.mailbox) {
        setMailboxInfo(data.mailbox);
        setMailboxForm({
          mailbox_email: data.mailbox.mailbox_email || data.email,
          mailbox_app_password: '',
          imap_host: data.mailbox.imap_host || 'imap.gmail.com',
          smtp_host: data.mailbox.smtp_host || 'smtp.gmail.com',
          smtp_port: String(data.mailbox.smtp_port || 465),
        });
      }
      setUserEmail(data.email);
      setTab('dashboard');
      notify(`Valid user & valid password — Signed in as ${data.email}`);
    } catch {
      const msg = 'Backend unreachable — start FastAPI server on port 8000.';
      setLoginError(msg);
      notify(msg, 'error');
    } finally {
      setLoggingIn(false);
    }
  };

  const handleSaveMailboxConfig = async (e) => {
    e.preventDefault();
    if (savingMailbox) return;
    setSavingMailbox(true);
    try {
      const res = await authFetch(`${API_BASE}/auth/mailbox`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mailbox_email: mailboxForm.mailbox_email.trim(),
          mailbox_app_password: mailboxForm.mailbox_app_password,
          imap_host: mailboxForm.imap_host.trim(),
          smtp_host: mailboxForm.smtp_host.trim(),
          smtp_port: Number(mailboxForm.smtp_port || 465),
          test_connection: true,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        notify(data.detail || 'Failed to save mailbox settings', 'error');
        return;
      }
      if (data.mailbox) setMailboxInfo(data.mailbox);
      setMailboxForm((prev) => ({ ...prev, mailbox_app_password: '' }));
      await loadState();
      if (data.connection_ok) {
        notify(`Mailbox ${data.mailbox?.mailbox_email} connected & verified via IMAP!`);
      } else if (data.connection_error) {
        notify(`Saved, but IMAP test failed: ${data.connection_error}`, 'error');
      } else {
        notify(`Mailbox settings saved for ${data.mailbox?.mailbox_email}`);
      }
    } catch {
      notify('Backend unreachable — check FastAPI server', 'error');
    } finally {
      setSavingMailbox(false);
    }
  };

  const handleSaveDeskAccount = async (e) => {
    e.preventDefault();
    if (savingAccount || !accountForm.email.trim()) return;
    setSavingAccount(true);
    try {
      const presetHosts =
        accountForm.provider === 'outlook'
          ? { imap_host: 'outlook.office365.com', smtp_host: 'smtp.office365.com', smtp_port: 587 }
          : accountForm.provider === 'gmail'
          ? { imap_host: 'imap.gmail.com', smtp_host: 'smtp.gmail.com', smtp_port: 465 }
          : accountForm.provider === 'zoho'
          ? { imap_host: 'imap.zoho.com', smtp_host: 'smtp.zoho.com', smtp_port: 465 }
          : {};
      const res = await authFetch(`${API_BASE}/auth/accounts`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: accountForm.email.trim(),
          full_name: accountForm.full_name.trim(),
          role: accountForm.role.trim() || 'Desk Trader',
          password: accountForm.password,
          mailbox_email: accountForm.email.trim(),
          mailbox_app_password: accountForm.mailbox_app_password,
          ...presetHosts,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        notify(data.detail || 'Failed to save authorized desk account', 'error');
        return;
      }
      setAccountForm({ email: '', full_name: '', role: 'Desk Trader', password: '', provider: 'auto', mailbox_app_password: '' });
      await loadState();
      if (data.connection_ok) {
        notify(`Saved login & verified mail sync for ${data.email}`);
      } else if (data.connection_error) {
        notify(`Login saved for ${data.email}, but IMAP sync test failed: ${data.connection_error}`, 'error');
      } else {
        notify(`Authorized login saved for ${data.email}`);
      }
    } catch {
      notify('Backend unreachable — check FastAPI server', 'error');
    } finally {
      setSavingAccount(false);
    }
  };

  const handleRemoveDeskAccount = async (targetEmail) => {
    try {
      const res = await authFetch(`${API_BASE}/auth/accounts/${encodeURIComponent(targetEmail)}`, { method: 'DELETE' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        notify(data.detail || 'Failed to remove account', 'error');
        return;
      }
      await loadState();
      notify(`Removed ${targetEmail} from authorized desk logins`);
    } catch {
      notify('Backend unreachable — check FastAPI server', 'error');
    }
  };

  const handleLogout = () => {
    if (localStorage.getItem('md_token')) {
      authFetch(`${API_BASE}/auth/logout`, { method: 'POST' }).catch(() => {});
    }
    localStorage.removeItem('md_user');
    localStorage.removeItem('md_token');
    setUserEmail('');
    setDeskAccounts([]);
    setEmailArchive([]);
    setEmailViewerModal(null);
    setMailboxInfo({ account_email: '', mailbox_email: '', imap_host: '', smtp_host: '', smtp_port: 465, configured: false });
    setMailboxForm({ mailbox_email: '', mailbox_app_password: '', imap_host: 'imap.gmail.com', smtp_host: 'smtp.gmail.com', smtp_port: '465' });
    setBackendStatus((prev) => ({ ...prev, gmail_user: '', smtp_imap_configured: false }));
    setLoginEmail('');
    setLoginPass('');
    setLoginError('');
    setUserCheck(null);
    setPassCheck(null);
    setLoggingIn(false);
    setTab('dashboard');
    setSelectedEmail(null);
    setSelectedEnquiry(null);
    setSelectedRfqId(null);
    setEditingDraftId(null);
    setEditingEnquiryId(null);
    setAuditLogs([]);
    setCreateEnquiryAttempted(false);
    setForm(createDefaultEnquiryForm());
    setProductRows(createDefaultProductRows());
    setEmails([]);
    setEnquiries([]);
    setDrafts([]);
    setSuppliers([]);
    setRfqs([]);
    setSupplierConfirmations([]);
    setSupplierConfirmModal(null);
    setQuotes([]);
    setOffers([]);
    setMarketPrices([]);
    if (window.location.hash) {
      window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
    }
    notify('Signed out — enter your desk credentials to sign in.');
  };

  const startFreshEnquiry = () => {
    setSelectedEmail(null);
    setShowSourceEmailInForm(false);
    setEditingDraftId(null);
    setEditingEnquiryId(null);
    setCreateEnquiryAttempted(false);
    setForm(createDefaultEnquiryForm());
    setProductRows(createDefaultProductRows());
    navigateTab('new-enquiry');
  };

  const startEditingSelectedEnquiry = () => {
    if (!selectedEnquiry) return;
    const existingLines = Array.isArray(selectedEnquiry.product_lines) && selectedEnquiry.product_lines.length > 0
      ? selectedEnquiry.product_lines
      : [{
          product: (selectedEnquiry.fuel_grade || 'VLSFO').split(',')[0].trim(),
          spec: '',
          min_qty: selectedEnquiry.min_qty,
          max_qty: selectedEnquiry.max_qty,
          uom: selectedEnquiry.uom || 'MT',
          remarks: '',
        }];

    setForm({
      ...createDefaultEnquiryForm(),
      customer_name: selectedEnquiry.customer_name || '',
      contact_name: selectedEnquiry.contact_name || '',
      contact_email: selectedEnquiry.contact_email || '',
      vessel_name: selectedEnquiry.vessel_name || '',
      imo: selectedEnquiry.imo || '',
      port: selectedEnquiry.port || '',
      delivery_location: selectedEnquiry.delivery_location || '',
      delivery_type: selectedEnquiry.delivery_type || 'Barge',
      eta_from: selectedEnquiry.eta_from || '',
      eta_to: selectedEnquiry.eta_to || '',
      etd: selectedEnquiry.etd || '',
      currency: selectedEnquiry.currency || 'USD',
      payment_term: selectedEnquiry.payment_term || '30 Days',
      remarks: selectedEnquiry.remarks || '',
      revision_note: '',
      source_email_id: selectedEnquiry.source_email_id || null,
    });
    setProductRows(existingLines.map((line, idx) => ({
      id: Date.now() + idx,
      product: line.product || 'VLSFO',
      spec: line.spec || DEFAULT_GRADE_SPECS[line.product] || 'ISO 8217:2017',
      min_qty: line.min_qty ?? '',
      max_qty: line.max_qty ?? '',
      uom: line.uom || 'MT',
      remarks: line.remarks || '',
    })));
    setEditingDraftId(null);
    setEditingEnquiryId(selectedEnquiry.id);
    setCreateEnquiryAttempted(false);
    setSelectedEmail(null);
    navigateTab('new-enquiry');
  };

  const openEmailToReviseEnquiry = (emailObj, targetEnquiry) => {
    if (!emailObj || !targetEnquiry) return;
    if (emailObj.id) markKeysRead([`e:${emailObj.id}`]);
    const existingLines = Array.isArray(targetEnquiry.product_lines) && targetEnquiry.product_lines.length > 0
      ? targetEnquiry.product_lines
      : [{
          product: (targetEnquiry.fuel_grade || 'VLSFO').split(',')[0].trim(),
          spec: '',
          min_qty: targetEnquiry.min_qty,
          max_qty: targetEnquiry.max_qty,
          uom: targetEnquiry.uom || 'MT',
          remarks: '',
        }];
    setSelectedEnquiry(targetEnquiry);
    setSelectedEmail(emailObj);
    setShowSourceEmailInForm(true);
    setEditingDraftId(null);
    setEditingEnquiryId(targetEnquiry.id);
    setCreateEnquiryAttempted(false);
    setForm({
      ...createDefaultEnquiryForm(),
      customer_name: targetEnquiry.customer_name || '',
      contact_name: targetEnquiry.contact_name || '',
      contact_email: targetEnquiry.contact_email || '',
      vessel_name: targetEnquiry.vessel_name || '',
      imo: targetEnquiry.imo || '',
      port: targetEnquiry.port || '',
      delivery_location: targetEnquiry.delivery_location || '',
      delivery_type: targetEnquiry.delivery_type || 'Barge',
      eta_from: targetEnquiry.eta_from || '',
      eta_to: targetEnquiry.eta_to || '',
      etd: targetEnquiry.etd || '',
      currency: targetEnquiry.currency || 'USD',
      payment_term: targetEnquiry.payment_term || '30 Days',
      remarks: targetEnquiry.remarks || '',
      revision_note: `Customer email update: ${emailObj.subject || 'Updated requirement'}`,
      priority: targetEnquiry.priority || 'Normal',
      enquiry_type: targetEnquiry.enquiry_type || 'New Bunker Enquiry',
      source_email_id: emailObj.id,
    });
    setProductRows(existingLines.map((line, idx) => ({
      id: Date.now() + idx,
      product: line.product || 'VLSFO',
      spec: line.spec || DEFAULT_GRADE_SPECS[line.product] || 'ISO 8217:2017',
      min_qty: line.min_qty ?? '',
      max_qty: line.max_qty ?? '',
      uom: line.uom || 'MT',
      remarks: line.remarks || '',
    })));
    navigateTab('new-enquiry');
  };

  const openEmailForEnquiry = (emailObj) => {
    if (emailObj?.id) markKeysRead([`e:${emailObj.id}`]);
    setSelectedEmail(emailObj);
    setShowSourceEmailInForm(false);
    setEditingDraftId(null);
    setEditingEnquiryId(null);
    setCreateEnquiryAttempted(false);
    const extracted = extractEnquiryFromEmail(emailObj, ports, customers);
    setForm({
      ...createDefaultEnquiryForm(),
      customer_name: extracted.customer_name,
      contact_name: extracted.contact_name,
      contact_email: extracted.contact_email,
      vessel_name: extracted.vessel_name,
      imo: extracted.imo,
      port: extracted.port,
      delivery_type: extracted.delivery_type || 'Barge',
      eta_from: extracted.eta_from || '',
      currency: extracted.currency,
      payment_term: extracted.payment_term,
      priority: extracted.priority || 'Normal',
      enquiry_type: extracted.enquiry_type || 'New Bunker Enquiry',
      source_email_id: emailObj.id,
    });
    const extractedRows =
      Array.isArray(extracted.product_lines) && extracted.product_lines.length > 0
        ? extracted.product_lines.map((pl, idx) => ({
            id: Date.now() + idx,
            product: pl.product || 'VLSFO',
            spec: pl.spec || DEFAULT_GRADE_SPECS[pl.product] || 'ISO 8217:2017',
            min_qty: pl.min_qty ?? '',
            max_qty: pl.max_qty ?? '',
            uom: pl.uom || 'MT',
            remarks: pl.remarks || '',
          }))
        : [
            {
              id: Date.now(),
              product: extracted.fuel_grade || 'VLSFO',
              spec: DEFAULT_GRADE_SPECS[extracted.fuel_grade || 'VLSFO'] || 'ISO 8217:2017',
              min_qty: extracted.min_qty,
              max_qty: extracted.max_qty,
              uom: 'MT',
              remarks: '',
            },
          ];
    setProductRows(extractedRows);
    setTab('email-detail');
  };

  const getAllFuelGradeOptions = (extraValues = []) => {
    const base = Object.keys(DEFAULT_GRADE_SPECS);
    const seen = new Set(base.map((g) => g.toUpperCase()));
    const combined = [...base];
    const addToken = (tok) => {
      const cleaned = String(tok || '').trim();
      if (!cleaned) return;
      const up = cleaned.toUpperCase();
      if (!seen.has(up)) {
        seen.add(up);
        combined.push(cleaned);
      }
    };
    customFuelGrades.forEach(addToken);
    enquiries.forEach((e) => splitCsvTokens(e.fuel_grade).forEach(addToken));
    suppliers.forEach((s) => splitCsvTokens(s.fuel_grades).forEach(addToken));
    extraValues.forEach(addToken);
    return combined;
  };

  const registerCustomFuelGrade = (gradeName) => {
    const cleaned = String(gradeName || '').trim();
    if (!cleaned) return;
    const baseUpper = new Set(Object.keys(DEFAULT_GRADE_SPECS).map((g) => g.toUpperCase()));
    if (baseUpper.has(cleaned.toUpperCase())) return;
    setCustomFuelGrades((prev) => {
      if (prev.some((g) => g.toUpperCase() === cleaned.toUpperCase())) return prev;
      const next = [...prev, cleaned];
      try {
        localStorage.setItem('maritime_custom_fuel_grades', JSON.stringify(next));
      } catch {
        // Ignore storage quota errors
      }
      return next;
    });
  };

  const getCreateEnquiryErrors = () => ({
    customer_name: !form.customer_name.trim(),
    inquiry_date: !form.inquiry_date,
    port: !form.port.trim(),
    currency: !form.currency,
    productRows: productRows.map((row) => {
      const minQty = Number(row.min_qty);
      const maxQty = Number(row.max_qty);
      return {
        product: !(row.product || '').trim(),
        min_qty: !row.min_qty || !Number.isFinite(minQty) || minQty <= 0,
        max_qty: !row.max_qty || !Number.isFinite(maxQty) || maxQty <= 0 || maxQty < minQty,
      };
    }),
  });
  const createEnquiryErrors = getCreateEnquiryErrors();

  const handleCreateEnquiry = async () => {
    setCreateEnquiryAttempted(true);
    const errors = getCreateEnquiryErrors();
    const hasMissingRequiredFields =
      errors.customer_name ||
      errors.inquiry_date ||
      errors.port ||
      errors.currency ||
      errors.productRows.some((row) => row.product || row.min_qty || row.max_qty);

    if (hasMissingRequiredFields) {
      notify('Complete the mandatory fields highlighted in red before creating the enquiry.', 'error');
      window.requestAnimationFrame(() => {
        const firstInvalidField = document.querySelector('[aria-invalid="true"]');
        if (firstInvalidField) {
          firstInvalidField.scrollIntoView({ behavior: 'smooth', block: 'center' });
          firstInvalidField.focus({ preventScroll: true });
        }
      });
      return;
    }

    const primary = productRows[0];
    const minQ = Number(primary.min_qty);
    const maxQ = Number(primary.max_qty);
    const enqId = editingEnquiryId || `ENQ-2026-${Math.floor(1000 + Math.random() * 9000)}`;
    const editedEnquiry = editingEnquiryId && selectedEnquiry?.id === editingEnquiryId ? selectedEnquiry : null;
    const uniqueGrades = Array.from(new Set(productRows.map((r) => (r.product || '').trim()).filter(Boolean)));
    uniqueGrades.forEach((g) => registerCustomFuelGrade(g));
    const payload = {
      id: enqId,
      customer_name: form.customer_name.trim(),
      contact_name: form.contact_name,
      contact_email: form.contact_email,
      vessel_name: form.vessel_name,
      imo: form.imo,
      port: form.port.trim(),
      delivery_location: form.delivery_location,
      delivery_type: form.delivery_type,
      eta_from: form.eta_from,
      eta_to: form.eta_to,
      etd: form.etd,
      fuel_grade: uniqueGrades.join(', '),
      min_qty: minQ,
      max_qty: maxQ,
      uom: primary.uom || 'MT',
      currency: form.currency,
      payment_term: form.payment_term,
      remarks: form.remarks,
      revision_note: form.revision_note || '',
      priority: form.priority || 'Normal',
      enquiry_type: form.enquiry_type || 'New Bunker Enquiry',
      source_email_id: form.source_email_id,
      product_lines: productRows.map((r) => ({
        product: (r.product || '').trim(),
        spec: r.spec,
        min_qty: Number(r.min_qty),
        max_qty: Number(r.max_qty),
        uom: r.uom || 'MT',
        remarks: r.remarks || '',
      })),
    };

    try {
      const res = await authFetch(`${API_BASE}/enquiries`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        notify(err.detail || 'Failed to create enquiry', 'error');
        return;
      }
      const savedData = await res.json().catch(() => ({}));
      if (editingDraftId) {
        await authFetch(`${API_BASE}/drafts/${encodeURIComponent(editingDraftId)}`, { method: 'DELETE' }).catch(() => {});
        setEditingDraftId(null);
      }
      setEditingEnquiryId(null);
      setForm(createDefaultEnquiryForm());
      setProductRows(createDefaultProductRows());
      setCreateEnquiryAttempted(false);
      setSelectedEmail(null);
      await loadState();
      const nextRev = savedData.revision || (editedEnquiry ? Number(editedEnquiry.revision || 1) + 1 : 1);
      const nextRevisedFlag = Boolean(savedData.revised_rfq_required);
      openEnquiryDetails({
        ...(editedEnquiry || {}),
        ...payload,
        status: nextRevisedFlag ? 'Revised — Review RFQs' : editedEnquiry?.status || 'Enquiry',
        revision: nextRev,
        revision_note: savedData.revision_note ?? payload.revision_note ?? editedEnquiry?.revision_note ?? '',
        revised_rfq_required: nextRevisedFlag,
        created_at: editedEnquiry?.created_at || new Date().toISOString(),
      });
      if (nextRevisedFlag) {
        notify(
          `Enquiry ${enqId} updated (Rev ${nextRev}). ${savedData.existing_rfqs_count || 1} existing RFQ(s) may need revised RFQs sent to suppliers.`
        );
      } else {
        notify(
          editedEnquiry ? `Sales Enquiry ${enqId} updated (Rev ${nextRev})` : `Sales Enquiry ${enqId} created & stored in database`
        );
      }
    } catch {
      notify('Backend unreachable — check FastAPI server', 'error');
    }
  };

  const handleClearRevisedRfq = async (enquiryId) => {
    try {
      const res = await authFetch(`${API_BASE}/enquiries/${encodeURIComponent(enquiryId)}/clear-revised-rfq`, {
        method: 'POST',
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        notify(err.detail || 'Failed to update RFQ review flag', 'error');
        return;
      }
      await loadState();
      notify('Marked existing RFQs as sufficient — no revised RFQ needed.');
    } catch {
      notify('Backend unreachable — check FastAPI server', 'error');
    }
  };

  const openEmailReplyModal = (em, missingItems = []) => {
    if (!em) return;
    if (em.id) markKeysRead([`e:${em.id}`]);
    const cat = em.email_category || 'NEW_ENQUIRY';
    const ext = em.extracted || extractEnquiryFromEmail(em, ports, customers);
    const custLabel = em.sender_name || ext.customer || 'Procurement Team';
    const vesselLabel = ext.vessel_name || 'your vessel';
    const portLabel = ext.port || 'the delivery port';
    let title = 'Draft Reply Email';
    let bodyLines = [];
    if (missingItems.length > 0 && (cat === 'NEW_ENQUIRY' || cat === 'AVAILABILITY_ENQUIRY')) {
      title = `Send Clarification Request (Missing: ${missingItems.join(', ')})`;
      bodyLines = [
        `Dear ${custLabel},`,
        ``,
        `Thank you for your bunker enquiry regarding ${vesselLabel}.`,
        `Before we can source firm supplier quotations, could you kindly confirm the following missing details:`,
        ...missingItems.map((m) => `  • ${m}`),
        ``,
        `Once confirmed, we will revert promptly with our best offer.`,
      ];
    } else if (cat === 'AVAILABILITY_ENQUIRY') {
      title = 'Reply to Availability Enquiry';
      bodyLines = [
        `Dear ${custLabel},`,
        ``,
        `Thank you for your availability check for ${vesselLabel} at ${portLabel}.`,
        `We are checking physical supplier availability for your requested grade(s) and ETA, and will confirm shortly along with indicative pricing.`,
      ];
    } else if (cat === 'CREDIT_TERMS_ENQUIRY') {
      title = 'Reply to Credit Terms Enquiry';
      bodyLines = [
        `Dear ${custLabel},`,
        ``,
        `Thank you for reaching out regarding credit facilities for your fleet.`,
        `Our standard credit terms are up to 30 Days from BDN date (subject to KYC/financial review), settled in USD with zero additional credit charges.`,
        `Kindly share your company registration details and last audited financials so our credit team can initiate approval.`,
      ];
    } else if (cat === 'DELIVERY_SCHEDULE') {
      title = 'Reply with Delivery Schedule';
      bodyLines = [
        `Dear ${custLabel},`,
        ``,
        `Please find the bunker delivery schedule update for ${vesselLabel} at ${portLabel}:`,
        `  • Barge Name: TBA / Confirming with physical supplier`,
        `  • Expected Barge Arrival: On vessel ETA window`,
        `  • Supplier Contact: Maritime Desk Operations (${userEmail})`,
        `  • Estimated Delivery Window: ~4-6 hours alongside`,
      ];
    } else if (cat === 'QUALITY_COMPLAINT') {
      title = 'Acknowledge & Respond to Quality Complaint';
      bodyLines = [
        `Dear ${custLabel},`,
        ``,
        `We acknowledge your urgent quality concern regarding ${vesselLabel} at ${portLabel}${ext.bdn_ref ? ` (${ext.bdn_ref})` : ''}.`,
        `We have escalated this immediately to the physical supplier to retrieve the retained barge sample, Certificate of Quality (COQ), and independent laboratory testing plan.`,
        `We will revert with the COQ and proposed next steps urgently.`,
      ];
    } else if (cat === 'INVOICE_BDN_ENQUIRY') {
      title = 'Reply to Invoice & BDN Request';
      bodyLines = [
        `Dear ${custLabel},`,
        ``,
        `Thank you for your message regarding the final invoice and BDN for ${vesselLabel} at ${portLabel}.`,
        `Our accounts team is compiling the signed Bunker Delivery Note (BDN) and final commercial invoice and will send the documents shortly.`,
      ];
    } else if (cat === 'CANCELLATION_REQUEST') {
      title = 'Reply to Cancellation Request';
      bodyLines = [
        `Dear ${custLabel},`,
        ``,
        `We acknowledge your cancellation request for ${vesselLabel} at ${portLabel}.`,
        `We are reviewing the stem status with the physical supplier to confirm cancellation feasibility and any applicable barge/cancellation charges.`,
      ];
    } else {
      bodyLines = [
        `Dear ${custLabel},`,
        ``,
        `Thank you for your email regarding ${vesselLabel} at ${portLabel}.`,
        `Our bunker trading desk has reviewed your requirement and will revert with our detailed proposal shortly.`,
      ];
    }
    setEmailReplyModal({
      email: em,
      title,
      to_email: em.sender_email || ext.contact_email || '',
      subject: `Re: ${em.subject || 'Bunker Enquiry'}`,
      body: [...bodyLines, ``, `Best regards,`, `Maritime Desk Trading Team (${userEmail})`].join('\n'),
    });
  };

  const handleSendEmailReply = async (e) => {
    e.preventDefault();
    if (!emailReplyModal || sendingEmailReply) return;
    setSendingEmailReply(true);
    try {
      const res = await authFetch(`${API_BASE}/emails/${encodeURIComponent(emailReplyModal.email.id)}/reply`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          to_email: emailReplyModal.to_email,
          subject: emailReplyModal.subject,
          body: emailReplyModal.body,
          mark_processed: true,
        }),
      });
      if (res.ok) {
        const data = await res.json();
        setEmailReplyModal(null);
        await loadState();
        notify(data.smtp_sent ? `Reply sent via SMTP to ${data.to_email}` : `Reply recorded for ${data.to_email} (configure SMTP in Settings for live dispatch)`);
      } else {
        const err = await res.json().catch(() => ({}));
        notify(err.detail || 'Failed to send reply', 'error');
      }
    } finally {
      setSendingEmailReply(false);
    }
  };

  const handleResolveCancellation = async (enquiryId, action) => {
    try {
      const res = await authFetch(`${API_BASE}/enquiries/${encodeURIComponent(enquiryId)}/resolve-cancellation`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      });
      if (res.ok) {
        await loadState();
        notify(action === 'approve_cancel' ? `Order ${enquiryId} cancelled.` : `Order ${enquiryId} retained active.`);
      } else {
        const err = await res.json().catch(() => ({}));
        notify(err.detail || 'Failed to update cancellation status', 'error');
      }
    } catch {
      notify('Backend unreachable — check FastAPI server', 'error');
    }
  };

  const handleAddCustomer = async (e) => {
    e.preventDefault();
    if (!custForm.name.trim()) return;
    try {
      const res = await authFetch(`${API_BASE}/customers`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: custForm.name.trim(),
          contact_name: custForm.contact_name.trim(),
          email: custForm.email.trim(),
          payment_term: custForm.payment_term,
        }),
      });
      if (!res.ok) {
        notify('Failed to save customer', 'error');
        return;
      }
      const savedName = custForm.name.trim();
      setCustForm({ name: '', contact_name: '', email: '', payment_term: '30 Days' });
      await loadState();
      notify(`Customer ${savedName} saved`);
    } catch {
      notify('Backend unreachable — check FastAPI server', 'error');
    }
  };

  const handleDeleteCustomer = async (customerId) => {
    try {
      const res = await authFetch(`${API_BASE}/customers/${encodeURIComponent(customerId)}`, { method: 'DELETE' });
      if (res.ok) {
        await loadState();
        notify('Customer removed');
      } else {
        notify('Failed to remove customer', 'error');
      }
    } catch {
      notify('Backend unreachable — check FastAPI server', 'error');
    }
  };

  const handleSaveDraft = async () => {
    const draftId = editingDraftId || `DRF-${Date.now()}`;
    const draftObj = {
      id: draftId,
      form,
      productRows,
      updatedAt: new Date().toLocaleString(),
    };
    try {
      const res = await authFetch(`${API_BASE}/drafts`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(draftObj),
      });
      if (!res.ok) {
        notify('Failed to save draft', 'error');
        return;
      }
      setEditingDraftId(null);
      setForm(createDefaultEnquiryForm());
      setProductRows(createDefaultProductRows());
      await loadState();
      notify('Enquiry saved to PostgreSQL Drafts');
      navigateTab('drafts');
    } catch {
      notify('Backend unreachable — check FastAPI server', 'error');
    }
  };

  const handleDeleteDraft = async (draftId) => {
    try {
      const res = await authFetch(`${API_BASE}/drafts/${encodeURIComponent(draftId)}`, { method: 'DELETE' });
      if (res.ok) {
        await loadState();
        notify('Draft removed');
      } else {
        notify('Failed to delete draft', 'error');
      }
    } catch {
      notify('Backend unreachable — check FastAPI server', 'error');
    }
  };

  const handleDeleteSupplier = async (supplierId) => {
    try {
      const target = suppliers.find((s) => s.id === supplierId);
      const res = await authFetch(`${API_BASE}/suppliers/${encodeURIComponent(supplierId)}`, { method: 'DELETE' });
      if (res.ok) {
        const data = await res.json().catch(() => ({}));
        if (editingSupplierId === supplierId) {
          setEditingSupplierId(null);
          setSupFormError('');
        }
        setSupMargins((prev) => {
          const next = { ...prev };
          delete next[supplierId];
          return next;
        });
        if (target?.email) {
          setRfqSupplierEmails((prev) => prev.filter((em) => (em || '').toLowerCase() !== target.email.toLowerCase()));
        }
        await loadState();
        notify(
          data.historical_rfqs > 0
            ? `Supplier removed safely (${data.historical_rfqs} historical RFQ record(s) preserved)`
            : 'Supplier removed'
        );
      } else {
        const err = await res.json().catch(() => ({}));
        notify(err.detail || 'Failed to remove supplier', 'error');
      }
    } catch {
      notify('Backend unreachable — check FastAPI server', 'error');
    }
  };

  const handleDeleteEnquiry = async (enquiryId) => {
    const res = await authFetch(`${API_BASE}/enquiries/${encodeURIComponent(enquiryId)}`, { method: 'DELETE' });
    if (res.ok) {
      if (selectedEnquiry?.id === enquiryId) {
        setSelectedEnquiry(null);
        navigateTab('enquiries');
      }
      await loadState();
      notify(`Enquiry ${enquiryId} deleted`);
    } else {
      notify('Failed to delete enquiry', 'error');
    }
  };

  const handleDismissEmail = async (emailId) => {
    const res = await authFetch(`${API_BASE}/emails/${encodeURIComponent(emailId)}`, { method: 'DELETE' });
    if (res.ok) {
      await loadState();
      notify('Email ignored & removed from queue');
    }
  };

  const handleCleanupEmails = async () => {
    const res = await authFetch(`${API_BASE}/emails/cleanup`, { method: 'POST' });
    if (res.ok) {
      const data = await res.json();
      await loadState();
      notify(`Filtered ${data.checked} emails — ${data.ignored_count} unrelated removed`);
    }
  };

  const handleSaveFilterRules = async (e) => {
    e.preventDefault();
    const res = await authFetch(`${API_BASE}/filter-rules`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(filterRules),
    });
    if (res.ok) {
      const updated = await res.json();
      setFilterRules(updated);
      notify('Email keyword filter rules saved');
    }
  };

  const isValidEmailAddress = (addr) =>
    /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(String(addr || '').trim());

  const splitCsvTokens = (raw) =>
    String(raw || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

  const evaluateSupplierForEnquiry = (sup, enq, gradeLines = [], targetPort = '') => {
    const emailStr = String(sup?.email || '').trim();
    const validEmail = isValidEmailAddress(emailStr);
    const reqPortRaw = String(targetPort || enq?.port || '').trim();
    const reqPorts = splitCsvTokens(reqPortRaw);
    const reqGrades = Array.from(
      new Set(
        (gradeLines.length > 0 ? gradeLines.map((gl) => gl.product) : splitCsvTokens(enq?.fuel_grade))
          .map((g) => String(g || '').trim().toUpperCase())
          .filter(Boolean)
      )
    );
    const supPorts = splitCsvTokens(sup?.ports);
    const supPortsLower = supPorts.map((p) => p.toLowerCase());
    const supGrades = splitCsvTokens(sup?.fuel_grades).map((g) => g.toUpperCase());

    const matchedPorts = reqPorts.filter((p) => supPortsLower.includes(p.toLowerCase()));
    const portMatch = reqPorts.length === 0 || matchedPorts.length > 0;
    const portsLabel = matchedPorts.length > 0 ? matchedPorts.join(', ') : (reqPortRaw || 'port');
    const matchedGrades = reqGrades.filter((g) => supGrades.includes(g));
    const missingGrades = reqGrades.filter((g) => !supGrades.includes(g));

    let matchLevel = 'FULL';
    let reason = `Matches ${portsLabel} & all grades`;
    if (!validEmail) {
      matchLevel = 'MISMATCH';
      reason = 'Missing or invalid email — cannot dispatch RFQ';
    } else if (!portMatch) {
      matchLevel = 'MISMATCH';
      reason = `Wrong port (supports ${supPorts.join(', ') || 'none'}; enquiry needs ${reqPortRaw})`;
    } else if (reqGrades.length > 0 && matchedGrades.length === 0) {
      matchLevel = 'MISMATCH';
      reason = `Grade mismatch (supplies ${supGrades.join(', ') || 'none'}; needs ${reqGrades.join(', ')})`;
    } else if (missingGrades.length > 0) {
      matchLevel = 'PARTIAL';
      reason = `Partial grade match (${portsLabel}): supplies ${matchedGrades.join(', ')} • missing ${missingGrades.join(', ')}`;
    } else {
      reason = `Exact match: ${portsLabel} & ${matchedGrades.join(', ') || 'all grades'}`;
    }

    return {
      validEmail,
      portMatch,
      matchedPorts,
      matchedGrades,
      missingGrades,
      matchLevel,
      recommended: validEmail && (matchLevel === 'FULL' || matchLevel === 'PARTIAL'),
      reason,
      supPorts,
      supGrades,
    };
  };

  const resetSupplierForm = () => {
    setEditingSupplierId(null);
    setSupFormError('');
    setSupForm({
      name: '',
      contact_person: '',
      email: '',
      fuel_grades: 'VLSFO, HSFO, MGO',
      ports: 'Singapore, Fujairah, Rotterdam',
      phone: '',
      default_margin: '',
    });
  };

  const handleAddSupplier = async (e) => {
    e.preventDefault();
    setSupFormError('');
    const cleanName = (supForm.name || '').trim();
    const cleanEmail = (supForm.email || '').trim();
    if (!cleanName) {
      setSupFormError('Supplier name is required.');
      return;
    }
    if (!cleanEmail) {
      setSupFormError('Supplier email address is required before sending RFQs.');
      return;
    }
    if (!isValidEmailAddress(cleanEmail)) {
      setSupFormError('Enter a valid supplier email address (e.g. desk@supplier.com).');
      return;
    }

    const dupLocal = suppliers.find(
      (s) =>
        s.id !== editingSupplierId &&
        ((s.email || '').trim().toLowerCase() === cleanEmail.toLowerCase() ||
          (s.name || '').trim().toLowerCase() === cleanName.toLowerCase())
    );
    if (dupLocal) {
      const msg = `Duplicate supplier: "${dupLocal.name}" (${dupLocal.email}) already exists. Click Edit on that row instead.`;
      setSupFormError(msg);
      notify(msg, 'error');
      return;
    }

    const payload = {
      id: editingSupplierId || `SUP-${Math.floor(100 + Math.random() * 900)}`,
      ...supForm,
      name: cleanName,
      email: cleanEmail,
      fuel_grades: splitCsvTokens(supForm.fuel_grades).map((g) => g.toUpperCase()).join(', ') || 'VLSFO',
      ports: splitCsvTokens(supForm.ports).join(', '),
      default_margin: Number(supForm.default_margin || 0),
    };
    const res = await authFetch(`${API_BASE}/suppliers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (res.ok) {
      resetSupplierForm();
      await loadState();
      notify(`Supplier ${payload.name} saved`);
    } else {
      const err = await res.json().catch(() => ({}));
      const msg = err.detail || 'Failed to save supplier';
      setSupFormError(msg);
      notify(msg, 'error');
    }
  };

  const handleUpdateSupplierMargin = async (supplierId, value) => {
    const num = Number(value || 0);
    const res = await authFetch(`${API_BASE}/suppliers/${encodeURIComponent(supplierId)}/margin`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ default_margin: num }),
    });
    if (res.ok) {
      await loadState();
      notify(`Supplier default margin updated to USD ${num}/MT`);
    }
  };

  const getRfqGradeLines = (enqOrRfq) => {
    if (!enqOrRfq) return [];
    if (Array.isArray(enqOrRfq.lines) && enqOrRfq.lines.length > 0) {
      return enqOrRfq.lines.map((ln) => ({
        product: ln.fuel_grade || 'VLSFO',
        spec: '',
        min_qty: ln.min_qty,
        max_qty: ln.max_qty,
        uom: ln.uom || enqOrRfq.uom || 'MT',
      }));
    }
    if (Array.isArray(enqOrRfq.product_lines) && enqOrRfq.product_lines.length > 0) {
      return enqOrRfq.product_lines;
    }
    const linkedEnq = enqOrRfq.enquiry_id ? enquiries.find((e) => e.id === enqOrRfq.enquiry_id) : null;
    if (linkedEnq && Array.isArray(linkedEnq.product_lines) && linkedEnq.product_lines.length > 0) {
      const rfqGradeTokens = splitCsvTokens(enqOrRfq.fuel_grade).map((g) => g.toUpperCase());
      if (rfqGradeTokens.length > 0) {
        const filteredLinked = linkedEnq.product_lines.filter((pl) =>
          rfqGradeTokens.includes(String(pl.product || '').trim().toUpperCase())
        );
        if (filteredLinked.length > 0) return filteredLinked;
      } else {
        return linkedEnq.product_lines;
      }
    }
    return (enqOrRfq.fuel_grade || 'VLSFO')
      .split(',')
      .map((g) => g.trim())
      .filter(Boolean)
      .map((g) => ({
        product: g,
        spec: '',
        min_qty: enqOrRfq.min_qty,
        max_qty: enqOrRfq.max_qty,
        uom: enqOrRfq.uom || 'MT',
      }));
  };

  const getSelectedGradeLines = (enqOrRfq, selectedGrades = rfqSelectedGrades) => {
    const allLines = getRfqGradeLines(enqOrRfq);
    if (!Array.isArray(selectedGrades) || selectedGrades.length === 0) return allLines;
    const selectedUpper = new Set(
      selectedGrades.map((g) => String(g || '').trim().toUpperCase()).filter(Boolean)
    );
    const filtered = allLines.filter((gl) =>
      selectedUpper.has(String(gl.product || '').trim().toUpperCase())
    );
    return filtered.length > 0 ? filtered : allLines;
  };

  const buildRfqDraftContent = (enq, rfqId, targetPort = '', selectedGradesOverride = null) => {
    const gradeLines = getSelectedGradeLines(
      enq,
      selectedGradesOverride !== null ? selectedGradesOverride : rfqSelectedGrades
    );
    const revNum = Number(enq.revision || 1);
    const portLabel = (targetPort || splitCsvTokens(enq.port)[0] || enq.port || '').trim();
    const hasEarlierRfq = rfqs.some((r) => r.enquiry_id === enq.id && Number(r.enquiry_revision || 1) < revNum);
    const isRevisedRfq = revNum > 1 && (Boolean(enq.revised_rfq_required) || hasEarlierRfq);
    const subject = `RFQ [${rfqId}] - ${isRevisedRfq ? `[REVISED Rev ${revNum}] ` : ''}${enq.vessel_name || 'TBN'} (${enq.imo || 'IMO TBN'}) - ${portLabel} - ${gradeLines.map((g) => g.product).join(' / ')}`;
    const gradeBulletLines = gradeLines.map(
      (pl) => `  • ${pl.product}${pl.spec ? ` (${pl.spec})` : ''}: ${pl.min_qty} - ${pl.max_qty} ${pl.uom || 'MT'}`
    );
    const examplePrices =
      gradeLines.length > 1
        ? gradeLines.map((g, idx) => `${g.product}: USD ${565 + idx * 145}/MT`).join(', ')
        : `${gradeLines[0]?.product || enq.fuel_grade}: USD 565/MT`;
    const body = [
      `Dear Bunker Supply Team,`,
      ``,
      isRevisedRfq
        ? `Please submit your REVISED firm bunker quotation (Enquiry Rev ${revNum}) referencing ${rfqId}${enq.revision_note ? ` — Updated Requirement: ${enq.revision_note}` : ''}:`
        : `Please submit your best firm bunker quotation referencing ${rfqId}:`,
      `- RFQ Reference: ${rfqId}`,
      `- Enquiry Reference: ${enq.id}${revNum > 1 ? ` (Rev ${revNum})` : ''}`,
      `- Vessel: ${enq.vessel_name || 'TBN'} (IMO: ${enq.imo || 'TBN'})`,
      `- Delivery Port: ${portLabel}`,
      `- Fuel Grades & Quantities (${gradeLines.length}):`,
      ...gradeBulletLines,
      `- Currency: ${enq.currency}`,
      ``,
      `Please reply directly to THIS email in one reply covering all grades with Price/MT, Quote Validity, and Terms:`,
      `Example: "${rfqId} ${examplePrices} | Valid till: 24 hrs | Terms: 30 Days Credit, Barge"`,
      ``,
      `Best regards,`,
      `Maritime Desk Trading Team (${userEmail})`,
    ].join('\n');
    return { subject, body, gradeLines, isRevisedRfq, portLabel };
  };

  const handleSendRfq = async (targetPortsInput = '', selectedGradesInput = null, routeAllOverride = null) => {
    if (!selectedEnquiry || sendingRfq) return;
    const selectedSups = suppliers.filter((s) => rfqSupplierEmails.includes(s.email));
    if (selectedSups.length === 0) {
      notify('Select at least one supplier email address', 'error');
      return;
    }
    const invalidRecipient = selectedSups.find((s) => !isValidEmailAddress(s.email));
    if (invalidRecipient) {
      notify(`Cannot dispatch RFQ: supplier "${invalidRecipient.name}" has an invalid or missing email address.`, 'error');
      return;
    }
    const enqPorts = splitCsvTokens(selectedEnquiry.port);
    const portsToDispatch = Array.isArray(targetPortsInput)
      ? targetPortsInput.filter(Boolean)
      : targetPortsInput
      ? splitCsvTokens(targetPortsInput)
      : [(enqPorts.includes(rfqTargetPort) ? rfqTargetPort : enqPorts[0]) || selectedEnquiry.port || ''];
    const uniquePorts = Array.from(new Set(portsToDispatch.map((p) => p.trim()).filter(Boolean)));
    if (uniquePorts.length === 0) uniquePorts.push(selectedEnquiry.port || '');

    const activeGradesArg = selectedGradesInput !== null ? selectedGradesInput : rfqSelectedGrades;
    const selectedGradeLines = getSelectedGradeLines(selectedEnquiry, activeGradesArg);
    const effectiveFuelGradeCsv =
      selectedGradeLines.map((g) => g.product).filter(Boolean).join(', ') || selectedEnquiry.fuel_grade || 'VLSFO';
    const primaryGradeLine = selectedGradeLines[0] || {};
    const routeToAllSelected =
      routeAllOverride !== null ? Boolean(routeAllOverride) : rfqRouteAllSuppliersAllPorts;

    setSendingRfq(true);
    try {
      const sentPortLabels = [];
      const dupPortLabels = [];
      const skippedPortLabels = [];
      const failedMsgs = [];
      let lastRfqId = null;
      let anySmtpSent = false;
      let anySmtpError = '';
      let lastRecipients = [];

      for (let idx = 0; idx < uniquePorts.length; idx++) {
        const dispatchPort = uniquePorts[idx];
        let portSups = selectedSups;
        if (uniquePorts.length > 1 && !routeToAllSelected) {
          portSups = selectedSups.filter((sup) => {
            const sp = splitCsvTokens(sup.ports).map((p) => p.toLowerCase());
            return sp.length === 0 || sp.includes(dispatchPort.toLowerCase());
          });
          if (portSups.length === 0) {
            skippedPortLabels.push(dispatchPort);
            continue;
          }
        }
        const rfqId = `RFQ-2026-${Math.floor(1000 + Math.random() * 9000)}`;
        const { subject, body } = buildRfqDraftContent(selectedEnquiry, rfqId, dispatchPort, activeGradesArg);

        const res = await authFetch(`${API_BASE}/rfqs/send`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            rfq_id: rfqId,
            enquiry_id: selectedEnquiry.id,
            vessel_name: selectedEnquiry.vessel_name || 'TBN',
            imo: selectedEnquiry.imo || '',
            port: dispatchPort,
            fuel_grade: effectiveFuelGradeCsv,
            min_qty: primaryGradeLine.min_qty ?? selectedEnquiry.min_qty,
            max_qty: primaryGradeLine.max_qty ?? selectedEnquiry.max_qty,
            uom: primaryGradeLine.uom || selectedEnquiry.uom || 'MT',
            suppliers: portSups.map((s) => ({ name: s.name, email: s.email })),
            subject,
            body,
          }),
        });

        if (res.ok) {
          const data = await res.json();
          lastRfqId = data.rfq_id || rfqId;
          if (data.duplicate_prevented) {
            dupPortLabels.push(dispatchPort);
          } else {
            sentPortLabels.push(`${dispatchPort} (${lastRfqId})`);
            if (data.smtp_sent) anySmtpSent = true;
            if (data.smtp_error) anySmtpError = data.smtp_error;
            lastRecipients = data.recipients || [];
          }
        } else {
          const err = await res.json().catch(() => ({}));
          failedMsgs.push(`${dispatchPort}: ${err.detail || 'Failed'}`);
        }
      }

      await loadState();
      if (lastRfqId) {
        setSelectedRfqId(lastRfqId);
        navigateTab('rfqs');
      }

      if (failedMsgs.length > 0 && sentPortLabels.length === 0) {
        notify(failedMsgs.join(' • '), 'error');
      } else if (uniquePorts.length === 1) {
        const singlePort = uniquePorts[0];
        if (dupPortLabels.length > 0) {
          notify(`Already sent to selected supplier(s) for ${singlePort} under ${lastRfqId} — no duplicate mail sent.`);
        } else if (anySmtpSent) {
          notify(`Sent RFQ (${lastRfqId} • ${singlePort}) to: ${lastRecipients.join(', ')}`);
        } else if (anySmtpError) {
          notify(`RFQ ${lastRfqId} saved, but Gmail SMTP failed: ${anySmtpError}`, 'error');
        } else {
          notify(`RFQ ${lastRfqId} saved! Configure email credentials in Settings for SMTP dispatch.`, 'error');
        }
      } else {
        const parts = [];
        if (sentPortLabels.length > 0) parts.push(`Dispatched ${sentPortLabels.length} per-port RFQ(s): ${sentPortLabels.join(', ')}`);
        if (dupPortLabels.length > 0) parts.push(`Already sent: ${dupPortLabels.join(', ')}`);
        if (skippedPortLabels.length > 0) parts.push(`Skipped (no selected supplier): ${skippedPortLabels.join(', ')}`);
        notify(parts.join(' • ') || 'No RFQs sent', sentPortLabels.length > 0 ? 'success' : 'error');
      }
    } catch {
      notify('Backend unreachable — check FastAPI server', 'error');
    } finally {
      setSendingRfq(false);
    }
  };

  const handleSaveQuoteDetails = async (quoteObj) => {
    const edits = quoteEdits[quoteObj.id] || {};
    const payload = {
      quoted_price_mt:
        edits.quoted_price_mt !== undefined ? Number(edits.quoted_price_mt || 0) : quoteObj.quoted_price_mt,
      validity: edits.validity !== undefined ? edits.validity : quoteObj.validity || '',
      terms: edits.terms !== undefined ? edits.terms : quoteObj.terms || '',
      margin_per_mt: getQuoteMargin(quoteObj),
    };
    const res = await authFetch(`${API_BASE}/quotes/${encodeURIComponent(quoteObj.id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (res.ok) {
      setQuoteEdits((prev) => {
        const next = { ...prev };
        delete next[quoteObj.id];
        return next;
      });
      await loadState();
      notify(`Updated quote details for ${quoteObj.supplier_name}`);
    }
  };

  const handleDeleteQuote = async (quoteId) => {
    const res = await authFetch(`${API_BASE}/quotes/${encodeURIComponent(quoteId)}`, { method: 'DELETE' });
    if (res.ok) {
      await loadState();
      notify('Quote removed');
    }
  };

  const handleDeleteRfq = async (rfqId) => {
    const res = await authFetch(`${API_BASE}/rfqs/${encodeURIComponent(rfqId)}`, { method: 'DELETE' });
    if (res.ok) {
      if (selectedRfqId === rfqId) setSelectedRfqId(null);
      await loadState();
      notify(`RFQ ${rfqId} deleted`);
    }
  };

  const findSourceCustomerEmail = (enq) => {
    if (!enq) return null;
    if (enq.source_email_id) {
      const exact = emailArchive.find((em) => em.id === enq.source_email_id);
      if (exact) return exact;
    }
    const contactL = (enq.contact_email || '').trim().toLowerCase();
    const vesselL = (enq.vessel_name || '').trim().toLowerCase();
    const hasSpecificVessel = vesselL && vesselL !== 'tbn';
    const linkedUpdates = emailArchive.filter(
      (em) =>
        em.linked_enquiry_id &&
        em.linked_enquiry_id === enq.id &&
        em.id !== enq.source_email_id &&
        em.status !== 'CUSTOMER_CONFIRMATION'
    );
    linkedUpdates.forEach((em) => {
      rawItems.push({
        direction: 'RECEIVED',
        label: em.status === 'CUSTOMER_REVISION_REQUEST' ? 'Customer Revision Request' : 'Customer Update / Revision Email',
        from: `${em.sender_name || enq.customer_name || ''} <${em.sender_email || ''}>`,
        to: activeMailbox || userEmail,
        timestamp: em.received_at,
        subject: em.subject || `Update for ${enq.id}`,
        body: em.body || '',
      });
    });
    const enqIdU = (enq.id || '').toUpperCase();
    return (
      emailArchive.find((em) => {
        if (em.status === 'SUPPLIER_QUOTE' || em.status === 'CUSTOMER_CONFIRMATION') return false;
        const textU = `${em.subject || ''}\n${em.body || ''}`.toUpperCase();
        if (enqIdU && textU.includes(enqIdU)) return true;
        if (!contactL || (em.sender_email || '').trim().toLowerCase() !== contactL) return false;
        return hasSpecificVessel && `${em.subject || ''}\n${em.body || ''}`.toLowerCase().includes(vesselL);
      }) || null
    );
  };

  const openCustomerEmailModal = (enq) => {
    if (!enq) return;
    const rawItems = [];
    const srcEmail = findSourceCustomerEmail(enq);
    if (srcEmail) {
      rawItems.push({
        direction: 'RECEIVED',
        label: 'Original Customer Inquiry Email',
        from: `${srcEmail.sender_name || ''} <${srcEmail.sender_email || ''}>`,
        to: activeMailbox || userEmail,
        timestamp: srcEmail.received_at,
        subject: srcEmail.subject || `Enquiry ${enq.id}`,
        body: srcEmail.body || '',
      });
    }
    const sentOffers = offers.filter((o) => o.enquiry_id === enq.id);
    sentOffers.forEach((of) => {
      rawItems.push({
        direction: 'SENT',
        label: of.status === 'CONFIRMED' ? 'Offer Sent (Confirmed by Customer)' : 'Firm Offer Sent to Customer',
        from: activeMailbox || userEmail,
        to: of.customer_email || enq.contact_email,
        timestamp: of.sent_at,
        subject: of.subject || `Firm Bunker Offer [${enq.id}]`,
        body: of.body || '',
      });
      if (of.confirmation_reply) {
        const replySubj = (of.subject || '').match(/^\s*re\s*:/i)
          ? of.subject
          : `Re: ${of.subject || enq.id}`;
        rawItems.push({
          direction: 'RECEIVED',
          label: 'Customer Reply Email (Confirmed)',
          from: `${enq.customer_name} <${of.customer_email || enq.contact_email}>`,
          to: activeMailbox || userEmail,
          timestamp: of.confirmed_at || enq.confirmed_at,
          subject: replySubj,
          body: of.confirmation_reply,
        });
      }
    });
    const linkedUpdates = emailArchive.filter(
      (em) =>
        em.linked_enquiry_id &&
        em.linked_enquiry_id === enq.id &&
        em.id !== enq.source_email_id &&
        em.status !== 'CUSTOMER_CONFIRMATION'
    );
    linkedUpdates.forEach((em) => {
      rawItems.push({
        direction: 'RECEIVED',
        label: em.status === 'CUSTOMER_REVISION_REQUEST' ? 'Customer Revision Request' : 'Customer Update / Revision Email',
        from: `${em.sender_name || enq.customer_name || ''} <${em.sender_email || ''}>`,
        to: activeMailbox || userEmail,
        timestamp: em.received_at,
        subject: em.subject || `Update for ${enq.id}`,
        body: em.body || '',
      });
    });
    const enqIdU = (enq.id || '').toUpperCase();
    const vesselL = (enq.vessel_name || '').trim().toLowerCase();
    const archiveReplies = emailArchive.filter((em) => {
      if (em.status !== 'CUSTOMER_CONFIRMATION') return false;
      const combined = `${em.subject || ''}\n${em.body || ''}`;
      const combinedU = combined.toUpperCase();
      if (enqIdU && combinedU.includes(enqIdU)) return true;
      const otherEnqMatch = combinedU.match(/\bENQ-\d{4}-\d+\b/);
      if (otherEnqMatch) return false;
      const custL = (enq.offer_to_email || enq.contact_email || '').trim().toLowerCase();
      return (
        custL &&
        (em.sender_email || '').trim().toLowerCase() === custL &&
        vesselL &&
        vesselL !== 'tbn' &&
        combined.toLowerCase().includes(vesselL)
      );
    });
    archiveReplies.forEach((em) => {
      rawItems.push({
        direction: 'RECEIVED',
        label: 'Customer Reply Email (Confirmed)',
        from: `${em.sender_name || enq.customer_name || ''} <${em.sender_email || ''}>`,
        to: activeMailbox || userEmail,
        timestamp: em.received_at,
        subject: em.subject || `Re: ${enq.id}`,
        body: em.body || '',
      });
    });
    if (enq.confirmation_note && !rawItems.some((it) => it.label?.startsWith('Customer Reply Email'))) {
      rawItems.push({
        direction: 'RECEIVED',
        label: 'Customer Reply Email (Confirmed)',
        from: `${enq.customer_name} <${enq.offer_to_email || enq.contact_email}>`,
        to: activeMailbox || userEmail,
        timestamp: enq.confirmed_at,
        subject: `Confirmation for ${enq.id}`,
        body: enq.confirmation_note,
      });
    }
    const seenKeys = new Set();
    const items = rawItems.filter((it) => {
      const cleanSubjKey = (it.subject || '')
        .replace(/^(?:\s*(?:re|fw|fwd)\s*:\s*)+/i, '')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase();
      const cleanBodyKey = (it.body || '').replace(/\s+/g, ' ').trim().toLowerCase();
      const k = `${it.direction}|${cleanSubjKey}|${cleanBodyKey}`;
      if (seenKeys.has(k)) return false;
      seenKeys.add(k);
      return true;
    });
    setEmailViewerModal({
      title: `${enq.customer_name} — ${enq.id}`,
      subtitle: `${enq.contact_email || 'No email on file'} • ${enq.vessel_name || 'TBN'} (${enq.port})`,
      items,
    });
  };

  const openSupplierEmailModal = (supplierName, supplierEmail, rfqId, quoteObj = null) => {
    if (quoteObj?.id) markKeysRead([`q:${quoteObj.id}`]);
    const items = [];
    const linkedRfq = rfqs.find((r) => r.id === rfqId);
    if (linkedRfq) {
      const sentBody =
        linkedRfq.body ||
        `RFQ Ref: ${linkedRfq.id}\nVessel: ${linkedRfq.vessel_name} (IMO ${linkedRfq.imo || 'TBA'})\nPort: ${linkedRfq.port}\nFuel Grade: ${linkedRfq.fuel_grade}\nQuantity: ${linkedRfq.min_qty}-${linkedRfq.max_qty} ${linkedRfq.uom || 'MT'}`;
      items.push({
        direction: 'SENT',
        label: `RFQ Sent (${linkedRfq.id})`,
        from: activeMailbox || userEmail,
        to: `${supplierName || ''} <${supplierEmail || ''}>`,
        timestamp: linkedRfq.created_at,
        subject: linkedRfq.subject || `RFQ [${linkedRfq.id}] - ${linkedRfq.vessel_name} - ${linkedRfq.port}`,
        body: sentBody,
      });
    }
    if (quoteObj) {
      const srcReplyEmail = emailArchive.find(
        (em) =>
          em.status === 'SUPPLIER_QUOTE' &&
          (em.sender_email || '').toLowerCase() === (supplierEmail || '').toLowerCase() &&
          em.received_at === quoteObj.received_at
      );
      items.push({
        direction: 'RECEIVED',
        label: `Supplier Quote Reply (${normalizeQuoteGrade(quoteObj)}: ${quoteObj.currency} ${quoteObj.quoted_price_mt}/MT)`,
        from: `${supplierName || ''} <${supplierEmail || ''}>`,
        to: activeMailbox || userEmail,
        timestamp: quoteObj.received_at,
        subject: srcReplyEmail?.subject || (linkedRfq ? `Re: RFQ [${linkedRfq.id}]` : 'Supplier Quote Reply'),
        body: quoteObj.raw_reply || srcReplyEmail?.body || '',
      });
    }
    const supEmailL = (supplierEmail || '').trim().toLowerCase();
    const sentConfs = supplierConfirmations.filter(
      (c) =>
        (c.supplier_email || '').trim().toLowerCase() === supEmailL &&
        (!rfqId || !c.rfq_id || c.rfq_id === rfqId)
    );
    sentConfs.forEach((sc) => {
      items.push({
        direction: 'SENT',
        label: `Order Confirmation Sent (${sc.fuel_grades || 'Awarded'})`,
        from: activeMailbox || userEmail,
        to: `${sc.supplier_name} <${sc.supplier_email}>`,
        timestamp: sc.sent_at,
        subject: sc.subject,
        body: sc.body,
      });
    });
    setEmailViewerModal({
      title: `${supplierName || supplierEmail} — Emails`,
      subtitle: `${supplierEmail || ''}${rfqId ? ` • ${rfqId}` : ''}`,
      items,
    });
  };

  const openSupplierConfirmModal = (enq) => {
    if (!enq) return;
    const acceptedList = getAcceptedQuotesForEnquiry(enq.id);
    if (acceptedList.length === 0) {
      notify('Accept winning supplier quote(s) first before confirming supplier.', 'error');
      return;
    }
    const groupedMap = new Map();
    acceptedList.forEach((aq) => {
      const emL = (aq.supplier_email || '').trim().toLowerCase();
      if (!emL) return;
      if (!groupedMap.has(emL)) {
        groupedMap.set(emL, {
          supplier_name: aq.supplier_name || emL,
          supplier_email: (aq.supplier_email || '').trim(),
          rfq_id: aq.rfq_id || '',
          quotes: [],
        });
      }
      groupedMap.get(emL).quotes.push(aq);
    });
    const drafts = Array.from(groupedMap.values()).map((grp) => {
      const multiPortEnq = splitCsvTokens(enq.port).length > 1;
      const gradeNames = Array.from(new Set(grp.quotes.map((q) => normalizeQuoteGrade(q))));
      const portNames = Array.from(
        new Set(
          grp.quotes
            .map((q) => (rfqs.find((r) => r.id === q.rfq_id)?.port || enq.port || '').trim())
            .filter(Boolean)
        )
      );
      const portsDisplay = portNames.join(', ') || enq.port;
      const gradeLines = grp.quotes.map((q) => {
        const g = normalizeQuoteGrade(q);
        const qPort = (rfqs.find((r) => r.id === q.rfq_id)?.port || enq.port || '').trim();
        const qtyVal = q.offered_qty_mt || enq.min_qty || '';
        const qtyTxt = qtyVal ? `${qtyVal} ${enq.uom || 'MT'}` : `${enq.uom || 'MT'}`;
        const portTag = multiPortEnq && qPort ? `[${qPort}] ` : '';
        return `  • ${portTag}${g} (${qtyTxt}): ${q.currency || 'USD'} ${Number(q.quoted_price_mt || 0).toFixed(2)} / ${enq.uom || 'MT'}`;
      });
      const firstQ = grp.quotes[0];
      return {
        supplier_name: grp.supplier_name,
        supplier_email: grp.supplier_email,
        rfq_id: grp.rfq_id,
        fuel_grades: gradeNames.join(', '),
        subject: `Re: RFQ [${grp.rfq_id}] - Order Confirmation (${gradeNames.join(', ')}) - ${enq.vessel_name || 'TBN'} (${portsDisplay})`,
        body: [
          `Dear ${grp.supplier_name},`,
          ``,
          `Please treat this email as our firm order confirmation referencing ${grp.rfq_id} (${enq.id}):`,
          `- Vessel: ${enq.vessel_name || 'TBN'}${enq.imo ? ` (IMO: ${enq.imo})` : ''}`,
          `- Port: ${portsDisplay}`,
          `- Awarded Grade(s) & Agreed Cost (${gradeLines.length}):`,
          ...gradeLines,
          `- Validity / Terms: ${firstQ?.validity || 'As quoted'} | ${firstQ?.terms || 'As quoted'}`,
          ``,
          `Kindly acknowledge receipt and proceed with bunker delivery arrangements.`,
          ``,
          `Best regards,`,
          `Maritime Desk Trading Team (${userEmail})`,
        ].join('\n'),
      };
    });
    setSupplierConfirmModal({
      enquiry: enq,
      items: drafts,
    });
  };

  const handleSendSupplierConfirmations = async (e) => {
    e.preventDefault();
    if (!supplierConfirmModal || sendingSupplierConfirm) return;
    setSendingSupplierConfirm(true);
    try {
      const res = await authFetch(
        `${API_BASE}/enquiries/${encodeURIComponent(supplierConfirmModal.enquiry.id)}/confirm-suppliers`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            items: supplierConfirmModal.items.map((it) => ({
              supplier_email: it.supplier_email,
              subject: it.subject,
              body: it.body,
            })),
          }),
        }
      );
      if (res.ok) {
        const data = await res.json();
        setSupplierConfirmModal(null);
        await loadState();
        notify(
          data.smtp_sent
            ? `Sent ${data.emails_sent} supplier confirmation email${data.emails_sent > 1 ? 's' : ''} (${data.recipients.map((r) => r.supplier_name).join(', ')})`
            : `Recorded ${data.emails_sent} supplier confirmation email${data.emails_sent > 1 ? 's' : ''}`
        );
      } else {
        const err = await res.json().catch(() => ({}));
        notify(err.detail || 'Failed to send supplier confirmation', 'error');
      }
    } finally {
      setSendingSupplierConfirm(false);
    }
  };

  const getQuoteMargin = (q) => {
    if (margins[q.id] !== undefined && margins[q.id] !== '') return Number(margins[q.id]);
    if (q.status === 'ACCEPTED' && q.margin_per_mt != null) return Number(q.margin_per_mt);
    return 0;
  };

  const getMarketBenchmark = (portName, fuelGradeStr, pricesOverride = null) => {
    const list = pricesOverride || marketPrices;
    if (!portName || list.length === 0) return null;
    const primaryGrade = (fuelGradeStr || 'VLSFO').split(',')[0].trim().toUpperCase();
    const portTokens = splitCsvTokens(portName).map((p) => p.toLowerCase());
    for (const portL of portTokens) {
      const exact = list.find((m) => m.port.toLowerCase() === portL && m.fuel_grade.toUpperCase() === primaryGrade);
      if (exact) return exact;
    }
    const gradeAlias = primaryGrade === 'LSMGO' ? 'MGO' : primaryGrade === 'MGO' ? 'LSMGO' : '';
    if (gradeAlias) {
      for (const portL of portTokens) {
        const aliasMatch = list.find((m) => m.port.toLowerCase() === portL && m.fuel_grade.toUpperCase() === gradeAlias);
        if (aliasMatch) return aliasMatch;
      }
    }
    return null;
  };

  const handleSyncLiveMarketPrices = async ({ silent = false, targetPort = '', targetGrade = '' } = {}) => {
    if (syncingMarketPrices) return;
    setSyncingMarketPrices(true);
    try {
      const res = await authFetch(`${API_BASE}/market-prices/sync-live`, { method: 'POST' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (!silent) notify(data.detail || 'Could not fetch live market prices', 'error');
        return;
      }
      if (Array.isArray(data.prices)) {
        setMarketPrices(data.prices);
        const portToMatch = targetPort || offerModal?.enquiry?.port || '';
        const gradeToMatch = targetGrade || offerModal?.enquiry?.fuel_grade || '';
        if (portToMatch) {
          const freshMkt = getMarketBenchmark(portToMatch, gradeToMatch, data.prices);
          if (freshMkt) setMarketEditVal(String(freshMkt.market_price_mt));
        }
      } else {
        await loadState();
      }
      if (!silent) {
        notify(`Live market prices synced (${data.updated_count || 0} benchmarks • ${data.source || 'Live'})`);
      }
    } catch {
      if (!silent) notify('Network error while syncing live market prices', 'error');
    } finally {
      setSyncingMarketPrices(false);
    }
  };

  const handleSaveMarketPrice = async (portName, fuelGradeStr, newPrice, silent = false) => {
    const numPrice = Number(newPrice);
    if (!Number.isFinite(numPrice) || numPrice <= 0) {
      if (!silent) notify('Enter a valid positive Market Price / MT before saving.', 'error');
      return;
    }
    const primaryGrade = (fuelGradeStr || 'VLSFO').split(',')[0].trim().toUpperCase();
    const res = await authFetch(`${API_BASE}/market-prices`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        port: splitCsvTokens(portName)[0] || portName,
        fuel_grade: primaryGrade,
        market_price_mt: numPrice,
        currency: 'USD',
      }),
    });
    if (res.ok) {
      await loadState();
      if (!silent) notify(`Market benchmark updated for ${splitCsvTokens(portName)[0] || portName} ${primaryGrade}: USD ${numPrice}/MT`);
    }
  };

  const handleAcceptQuote = async (quoteObj) => {
    const margin = getQuoteMargin(quoteObj);
    const res = await authFetch(`${API_BASE}/quotes/accept`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ quote_id: quoteObj.id, margin_per_mt: margin }),
    });
    if (res.ok) {
      const data = await res.json();
      setMargins((prev) => {
        const next = { ...prev };
        delete next[quoteObj.id];
        return next;
      });
      await loadState();
      const linkedRfq = rfqs.find((r) => r.id === quoteObj.rfq_id);
      const linkedEnq = linkedRfq ? enquiries.find((e) => e.id === linkedRfq.enquiry_id) : null;
      const requestedPorts = linkedEnq ? splitCsvTokens(linkedEnq.port) : [];
      const requestedGrades = linkedEnq
        ? (linkedEnq.fuel_grade || '').split(',').map((g) => g.trim().toUpperCase()).filter(Boolean)
        : [];
      const acceptedPairSet = new Set(
        quotes
          .filter((q) => {
            const r = rfqs.find((item) => item.id === q.rfq_id);
            return linkedEnq && r?.enquiry_id === linkedEnq.id && q.status === 'ACCEPTED';
          })
          .map((q) => {
            const r = rfqs.find((item) => item.id === q.rfq_id);
            return `${(r?.port || linkedEnq?.port || '').trim().toLowerCase()}__${normalizeQuoteGrade(q)}`;
          })
      );
      const curPortL = (linkedRfq?.port || linkedEnq?.port || '').trim().toLowerCase();
      const curGradeU = (data.fuel_grade || normalizeQuoteGrade(quoteObj)).toUpperCase();
      acceptedPairSet.add(`${curPortL}__${curGradeU}`);
      const allPortsGradesAccepted =
        requestedPorts.length <= 1
          ? requestedGrades.length <= 1 || requestedGrades.every((g) => acceptedPairSet.has(`${curPortL}__${g}`))
          : requestedPorts.every((p) =>
              (requestedGrades.length > 0 ? requestedGrades : [curGradeU]).every((g) =>
                acceptedPairSet.has(`${p.trim().toLowerCase()}__${g}`)
              )
            );

      if (linkedEnq && allPortsGradesAccepted && !linkedEnq.offer_sent_at && !linkedEnq.confirmed_at) {
        notify(`Quote accepted for ${data.fuel_grade || normalizeQuoteGrade(quoteObj)} (${data.currency || linkedEnq.currency} ${data.cost_price_mt}/MT). Ready to send offer to customer.`);
        openCustomerOfferModal({
          ...linkedEnq,
          winning_supplier: data.winning_supplier,
          cost_price_mt: data.cost_price_mt,
          selling_price_mt: data.selling_price_mt,
        }, { ...quoteObj, status: 'ACCEPTED', margin_per_mt: data.margin_per_mt, selling_price_mt: data.selling_price_mt });
      } else {
        notify(`Accepted ${data.fuel_grade || normalizeQuoteGrade(quoteObj)} from ${data.winning_supplier} (${data.currency || linkedEnq?.currency || quoteObj.currency} ${data.cost_price_mt}/MT). Accept remaining grade(s) or send offer.`);
      }
    }
  };

  const buildOfferEmailBody = (enq, offerPrice, validityStr, termsStr, acceptedList = [], gradeSellingMap = {}) => {
    const cur = enq.currency || 'USD';
    const multiPortEnq = splitCsvTokens(enq.port).length > 1;
    const gradeLines = acceptedList.length > 1 || multiPortEnq
      ? acceptedList.map((aq) => {
          const g = normalizeQuoteGrade(aq);
          const qPort = (rfqs.find((r) => r.id === aq.rfq_id)?.port || enq.port || '').trim();
          const lineSpec = (enq.product_lines || []).find((pl) => (pl.product || '').toUpperCase() === g);
          const qtyText = lineSpec ? `${lineSpec.min_qty} - ${lineSpec.max_qty} ${lineSpec.uom || 'MT'}` : `${enq.min_qty} - ${enq.max_qty} ${enq.uom || 'MT'}`;
          const manualVal = gradeSellingMap[aq.id];
          const sp =
            manualVal !== undefined && manualVal !== ''
              ? Number(manualVal)
              : Number(aq.selling_price_mt ?? convertCurrency(aq.quoted_price_mt, aq.currency, cur));
          const portPrefix = multiPortEnq && qPort ? `[${qPort}] ` : '';
          return `  • ${portPrefix}${g} (${qtyText}): ${cur} ${sp.toFixed(2)} / ${enq.uom || 'MT'}`;
        })
      : [];
    return [
      `Dear ${enq.contact_name || enq.customer_name || 'Chartering / Bunker Team'},`,
      ``,
      `Thank you for your bunker enquiry (${enq.id}). We are pleased to submit our firm bunker offer as follows:`,
      ``,
      `- Vessel: ${enq.vessel_name || 'TBN'} ${enq.imo ? `(IMO: ${enq.imo})` : ''}`,
      `- Port / Location: ${enq.port}${enq.delivery_location ? ` (${enq.delivery_location})` : ''} • ${enq.delivery_type || 'Barge'}`,
      ...(gradeLines.length > 0
        ? [`- Firm Grade Breakdown & Offer Prices:`, ...gradeLines]
        : [
            `- Fuel Grade & Quantity: ${enq.fuel_grade} | ${enq.min_qty} - ${enq.max_qty} ${enq.uom || 'MT'}`,
            `- Firm Offer Price: ${cur} ${Number(offerPrice || 0).toFixed(2)} / ${enq.uom || 'MT'}`,
          ]),
      `- Quote Validity: ${validityStr || 'Valid for 24 hours'}`,
      `- Payment & Delivery Terms: ${termsStr || enq.payment_term || '30 Days'}`,
      ``,
      `Please confirm your acceptance so we can finalize the bunker delivery schedule.`,
      ``,
      `Best regards,`,
      `Maritime Desk Trading Team`,
      `${userEmail}`,
    ].join('\n');
  };

  const openCustomerOfferModal = (enq, acceptedQuoteOverride = null) => {
    if (!enq) return;
    const linkedRfqs = rfqs.filter((r) => r.enquiry_id === enq.id);
    const linkedRfqIds = new Set(linkedRfqs.map((r) => r.id));
    let acceptedQuotes = quotes.filter((q) => linkedRfqIds.has(q.rfq_id) && q.status === 'ACCEPTED');
    if (acceptedQuoteOverride) {
      const ovGrade = normalizeQuoteGrade(acceptedQuoteOverride);
      acceptedQuotes = [
        ...acceptedQuotes.filter((q) => normalizeQuoteGrade(q) !== ovGrade && q.id !== acceptedQuoteOverride.id),
        acceptedQuoteOverride,
      ];
    }
    const acceptedQuote = acceptedQuoteOverride || acceptedQuotes[0] || null;
    const cost = Number(enq.cost_price_mt || acceptedQuote?.quoted_price_mt || 0);
    const savedSingleOffer =
      acceptedQuotes.length <= 1 && enq.selling_price_mt != null && enq.offer_sent_at
        ? Number(enq.selling_price_mt)
        : acceptedQuote && acceptedQuote.selling_price_mt != null && Number(acceptedQuote.margin_per_mt || 0) !== 0
        ? Number(acceptedQuote.selling_price_mt)
        : '';
    const gradeSellingPrices = {};
    acceptedQuotes.forEach((aq) => {
      if (enq.offer_sent_at && aq.selling_price_mt != null) {
        gradeSellingPrices[aq.id] = String(Number(aq.selling_price_mt));
      } else if (aq.selling_price_mt != null && Number(aq.margin_per_mt || 0) !== 0) {
        gradeSellingPrices[aq.id] = String(Number(aq.selling_price_mt));
      } else {
        gradeSellingPrices[aq.id] = '';
      }
    });
    const offerPriceStr = savedSingleOffer !== '' ? String(savedSingleOffer) : '';
    const marginNum = offerPriceStr !== '' ? Number(offerPriceStr) - cost : 0;
    const validity = enq.offer_validity || acceptedQuote?.validity || 'Valid for 24 hours';
    const terms = enq.offer_terms || acceptedQuote?.terms || enq.payment_term || '30 Days';
    const srcCustomerEmail = findSourceCustomerEmail(enq);
    const cleanOrigSubj = (srcCustomerEmail?.subject || '')
      .replace(/^(?:\s*(?:re|fw|fwd)\s*:\s*)+/i, '')
      .trim();
    const subject = cleanOrigSubj
      ? cleanOrigSubj.toUpperCase().includes(enq.id.toUpperCase())
        ? `Re: ${cleanOrigSubj}`
        : `Re: ${cleanOrigSubj} [${enq.id}]`
      : `Firm Bunker Offer [${enq.id}] - ${enq.vessel_name || 'TBN'} @ ${enq.port} - ${enq.fuel_grade}`;
    const body = buildOfferEmailBody(enq, offerPriceStr || cost, validity, terms, acceptedQuotes, gradeSellingPrices);
    const mkt = getMarketBenchmark(enq.port, enq.fuel_grade);
    setMarketEditVal(mkt ? String(mkt.market_price_mt) : '');

    setOfferModal({
      enquiry: enq,
      acceptedQuoteId: acceptedQuote?.id || null,
      acceptedQuotes,
      gradeSellingPrices,
      customer_email: enq.offer_to_email || enq.contact_email || '',
      cost_price_mt: cost,
      margin_per_mt: String(marginNum.toFixed(2)),
      offer_price_mt: offerPriceStr,
      validity,
      terms,
      subject,
      body,
    });
  };

  const handleSaveSellingPriceOnly = async () => {
    if (!offerModal) return;
    const quoteId = offerModal.acceptedQuoteId;
    if (quoteId) {
      const sp = Number(offerModal.offer_price_mt || 0);
      const cost = Number(offerModal.cost_price_mt || 0);
      const res = await authFetch(`${API_BASE}/quotes/${encodeURIComponent(quoteId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          margin_per_mt: sp > 0 ? sp - cost : Number(offerModal.margin_per_mt || 0),
          validity: offerModal.validity,
          terms: offerModal.terms,
        }),
      });
      if (res.ok) {
        await loadState();
        notify(`Selling price (${offerModal.enquiry.currency} ${sp.toFixed(2)}/MT) saved.`);
        setOfferModal(null);
      }
    }
  };

  const handleSendOfferToCustomer = async (e) => {
    e.preventDefault();
    if (!offerModal || sendingOffer) return;
    const isMulti = (offerModal.acceptedQuotes || []).length > 1;
    let gradeOffersPayload = null;
    let primaryOfferPrice = Number(offerModal.offer_price_mt || 0);
    if (isMulti) {
      const missingGrade = offerModal.acceptedQuotes.find(
        (aq) => !(Number(offerModal.gradeSellingPrices?.[aq.id] || 0) > 0)
      );
      if (missingGrade) {
        notify(`Enter selling price / MT for ${normalizeQuoteGrade(missingGrade)}`, 'error');
        return;
      }
      gradeOffersPayload = offerModal.acceptedQuotes.map((aq) => ({
        quote_id: aq.id,
        fuel_grade: normalizeQuoteGrade(aq),
        offer_price_mt: Number(offerModal.gradeSellingPrices[aq.id]),
      }));
      primaryOfferPrice = gradeOffersPayload[0].offer_price_mt;
    } else if (!(primaryOfferPrice > 0)) {
      notify('Enter selling price / MT for the customer', 'error');
      return;
    }

    setSendingOffer(true);
    try {
      const res = await authFetch(`${API_BASE}/enquiries/${encodeURIComponent(offerModal.enquiry.id)}/send-offer`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customer_email: offerModal.customer_email,
          subject: offerModal.subject,
          body: offerModal.body,
          margin_per_mt: primaryOfferPrice - Number(offerModal.cost_price_mt || 0),
          offer_price_mt: primaryOfferPrice,
          validity: offerModal.validity,
          terms: offerModal.terms,
          grade_offers: gradeOffersPayload,
        }),
      });
      if (res.ok) {
        const data = await res.json();
        setOfferModal(null);
        await loadState();
        if (data.smtp_sent) {
          notify(`Official Offer (${offerModal.enquiry.currency} ${data.offer_price_mt}/MT) sent to ${data.customer_email} via Gmail SMTP!`);
        } else {
          notify(`Offer recorded (${offerModal.enquiry.currency} ${data.offer_price_mt}/MT) — configure GMAIL_APP_PASSWORD for SMTP dispatch.`);
        }
      } else {
        const err = await res.json().catch(() => ({}));
        notify(err.detail || 'Failed to send offer to customer', 'error');
      }
    } finally {
      setSendingOffer(false);
    }
  };

  const handleManualIntake = async (e) => {
    e.preventDefault();
    try {
      let attachmentPdfBase64;
      if (intakePdfFile) {
        const bytes = new Uint8Array(await intakePdfFile.arrayBuffer());
        let binary = '';
        const chunkSize = 0x8000;
        for (let offset = 0; offset < bytes.length; offset += chunkSize) {
          binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
        }
        attachmentPdfBase64 = window.btoa(binary);
      }
      const res = await authFetch(`${API_BASE}/emails/intake`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...intakeForm,
          attachment_pdf_name: intakePdfFile?.name || null,
          attachment_pdf_base64: attachmentPdfBase64 || null,
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        notify(err.detail || 'Failed to process incoming email', 'error');
        return;
      }
      const data = await res.json();
      setShowIntakeModal(false);
      setIntakeForm({ sender_name: '', sender_email: '', subject: '', body: '' });
      setIntakePdfFile(null);
      await loadState();
      if (data.route === 'supplier_quote') {
        notify('Supplier quote reply matched & added to RFQ');
      } else if (data.route === 'customer_confirmation') {
        notify('Customer reply recorded as Offer Confirmation!');
      } else if (data.route === 'matched_enquiry') {
        notify('Customer bunker enquiry captured in New Emails');
      } else if (data.route === 'duplicate') {
        notify('Duplicate email skipped — already in system');
      } else {
        notify('Email ignored by keyword filter rules (check Settings)', 'error');
      }
    } catch {
      notify('Backend unreachable — check FastAPI server', 'error');
    }
  };

  const matchedVessel = useMemo(
    () => vessels.find((v) => v.name.toLowerCase() === form.vessel_name.toLowerCase() || v.imo === form.imo),
    [vessels, form.vessel_name, form.imo]
  );

  const activeRfq = rfqs.find((r) => r.id === selectedRfqId) || rfqs[0];

  const normalizeQuoteGrade = (q) => (q?.fuel_grade || 'VLSFO').split(',')[0].trim().toUpperCase();

  const groupQuotesByGrade = (list) => {
    const groupsMap = new Map();
    list.forEach((q) => {
      const g = normalizeQuoteGrade(q);
      if (!groupsMap.has(g)) groupsMap.set(g, []);
      groupsMap.get(g).push(q);
    });
    return Array.from(groupsMap.entries()).map(([grade, gQuotes]) => {
      const validQuotes = gQuotes.filter((q) => Number(q.quoted_price_mt) > 0 && q.is_latest !== false && q.status !== 'Withdrawn');
      return {
        grade,
        quotes: gQuotes,
        validQuotes,
        lowestQuote: validQuotes[0] || null,
        highestQuote: validQuotes[validQuotes.length - 1] || null,
        acceptedQuote: gQuotes.find((q) => q.status === 'ACCEPTED') || null,
      };
    });
  };

  const getRequestedGradeCoverage = (targetEnqOrRfq, quotesList = []) => {
    const gradeLines = getRfqGradeLines(targetEnqOrRfq);
    const byGrade = new Map(groupQuotesByGrade(quotesList).map((grp) => [grp.grade, grp]));
    const requestedMap = new Map();
    gradeLines.forEach((ln) => {
      const g = (ln.product || '').trim().toUpperCase();
      if (g && !requestedMap.has(g)) requestedMap.set(g, ln);
    });
    const groupsByRequestedGrade = Array.from(requestedMap.entries()).map(([grade, line]) => {
      const existing = byGrade.get(grade);
      return existing
        ? { ...existing, line, isPending: existing.validQuotes.length === 0 }
        : {
            grade,
            line,
            quotes: [],
            validQuotes: [],
            lowestQuote: null,
            highestQuote: null,
            acceptedQuote: null,
            isPending: true,
          };
    });
    // Include any extra quoted grade not in requestedMap
    byGrade.forEach((grp, grade) => {
      if (!requestedMap.has(grade)) {
        groupsByRequestedGrade.push({ ...grp, line: null, isPending: grp.validQuotes.length === 0 });
      }
    });
    const quotedGrades = groupsByRequestedGrade.filter((g) => requestedMap.has(g.grade) && !g.isPending).map((g) => g.grade);
    const pendingGrades = groupsByRequestedGrade.filter((g) => requestedMap.has(g.grade) && g.isPending).map((g) => g.grade);
    return {
      requestedGrades: Array.from(requestedMap.keys()),
      groupsByRequestedGrade,
      quotedGrades,
      pendingGrades,
    };
  };

  const getSupplierPendingGradesForQuote = (q) => {
    if (!q?.rfq_id || !q?.supplier_email) return [];
    const rfqObj = rfqs.find((r) => r.id === q.rfq_id);
    if (!rfqObj) return [];
    const reqGrades = Array.isArray(rfqObj.requested_grades) && rfqObj.requested_grades.length > 0
      ? rfqObj.requested_grades
      : getRfqGradeLines(rfqObj).map((ln) => (ln.product || '').trim().toUpperCase()).filter(Boolean);
    if (reqGrades.length <= 1) return [];
    const supEmailL = q.supplier_email.trim().toLowerCase();
    const quotedBySup = new Set(
      quotes
        .filter(
          (item) =>
            item.rfq_id === q.rfq_id &&
            (item.supplier_email || '').trim().toLowerCase() === supEmailL &&
            item.is_latest !== false &&
            item.status !== 'Withdrawn' &&
            Number(item.quoted_price_mt || 0) > 0
        )
        .map((item) => normalizeQuoteGrade(item))
    );
    return reqGrades.filter((g) => !quotedBySup.has(g));
  };

  const getAcceptedQuotesForEnquiry = (enquiryId) => {
    const linkedRfqIds = new Set(rfqs.filter((r) => r.enquiry_id === enquiryId).map((r) => r.id));
    return quotes.filter((q) => linkedRfqIds.has(q.rfq_id) && q.status === 'ACCEPTED');
  };

  const getSortedQuotesForRfq = (rfqId, includeSuperseded = false) => {
    const list = quotes.filter((q) => q.rfq_id === rfqId && (includeSuperseded || q.is_latest !== false));
    return [...list].sort((a, b) => {
      const pa = quoteToUsd(a) > 0 ? quoteToUsd(a) : Number.MAX_SAFE_INTEGER;
      const pb = quoteToUsd(b) > 0 ? quoteToUsd(b) : Number.MAX_SAFE_INTEGER;
      return pa - pb;
    });
  };

  const getSortedQuotesForReference = (enquiryId, includeSuperseded = false) => {
    const refRfqIds = new Set(rfqs.filter((r) => r.enquiry_id === enquiryId).map((r) => r.id));
    const list = quotes.filter((q) => refRfqIds.has(q.rfq_id) && (includeSuperseded || q.is_latest !== false));
    return [...list].sort((a, b) => {
      const pa = quoteToUsd(a) > 0 ? quoteToUsd(a) : Number.MAX_SAFE_INTEGER;
      const pb = quoteToUsd(b) > 0 ? quoteToUsd(b) : Number.MAX_SAFE_INTEGER;
      return pa - pb;
    });
  };

  const scopeRfqs = useMemo(() => {
    if (!activeRfq) return [];
    if (compareScope === 'reference' && activeRfq.enquiry_id) {
      return rfqs.filter((r) => r.enquiry_id === activeRfq.enquiry_id);
    }
    return [activeRfq];
  }, [activeRfq, compareScope, rfqs]);

  const sortedActiveQuotes = useMemo(() => {
    if (!activeRfq) return [];
    if (compareScope === 'reference' && activeRfq.enquiry_id) {
      return getSortedQuotesForReference(activeRfq.enquiry_id, showSupersededQuotes);
    }
    return getSortedQuotesForRfq(activeRfq.id, showSupersededQuotes);
  }, [activeRfq, compareScope, quotes, rfqs, showSupersededQuotes]);

  const awaitingSuppliersForScope = useMemo(() => {
    const repliedEmails = new Set(sortedActiveQuotes.map((q) => (q.supplier_email || '').toLowerCase()));
    const pending = [];
    const seenPending = new Set();
    scopeRfqs.forEach((r) => {
      (r.suppliers || []).forEach((s) => {
        const em = (s.supplier_email || '').toLowerCase();
        if (em && !repliedEmails.has(em) && !seenPending.has(em)) {
          seenPending.add(em);
          pending.push({ rfq_id: r.id, supplier_name: s.supplier_name, supplier_email: s.supplier_email });
        }
      });
    });
    return pending;
  }, [scopeRfqs, sortedActiveQuotes]);

  // ================= LOGIN PAGE =================
  if (!userEmail) {
    return (
      <div className="min-h-screen bg-slate-900 flex items-center justify-center p-4">
        <div className="bg-white rounded-2xl shadow-2xl max-w-md w-full p-8 border border-slate-200">
          <div className="flex items-center gap-3 mb-6">
            <div className="w-11 h-11 rounded-xl bg-slate-900 text-white flex items-center justify-center">
              <Anchor className="w-6 h-6" />
            </div>
            <div>
              <h1 className="text-xl font-bold text-slate-900">Maritime Desk</h1>
              <p className="text-xs text-slate-500">Enterprise Bunker & RFQ Automation</p>
            </div>
          </div>

          {toast && (
            <div
              className={`mb-4 px-3.5 py-2.5 rounded-xl text-xs font-semibold flex items-center gap-2 border shadow-sm ${
                toast.type === 'error'
                  ? 'bg-red-50 border-red-200 text-red-800'
                  : 'bg-emerald-50 border-emerald-200 text-emerald-800'
              }`}
            >
              {toast.type === 'error' ? (
                <AlertCircle className="w-4 h-4 text-red-600 shrink-0" />
              ) : (
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
              )}
              <span className="flex-1">{toast.msg}</span>
              <button type="button" onClick={() => setToast(null)} className="text-slate-400 hover:text-slate-700">
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          <form onSubmit={handleLogin} noValidate autoComplete="off" className="space-y-4">
            <div>
              <label className="block text-xs font-semibold text-slate-700 uppercase mb-1">Authorized Desk Account</label>
              <input
                type="email"
                value={loginEmail}
                onChange={(e) => {
                  setLoginEmail(e.target.value);
                  setLoginError('');
                  setPassCheck(null);
                }}
                onBlur={(e) => checkDeskUser(e.target.value)}
                placeholder="Enter desk email"
                autoComplete="off"
                className={`w-full border rounded-lg px-3 py-2.5 text-sm bg-white focus:outline-none focus:ring-2 ${
                  userCheck
                    ? userCheck.valid
                      ? 'border-emerald-500 focus:ring-emerald-500'
                      : 'border-red-500 focus:ring-red-500'
                    : 'border-slate-300 focus:ring-blue-600'
                }`}
              />
              {userCheck && (
                <div
                  className={`mt-1.5 px-3 py-2 rounded-lg border shadow-xs text-xs font-semibold flex items-center gap-2 ${
                    userCheck.valid
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                      : 'bg-red-50 border-red-200 text-red-700'
                  }`}
                >
                  {userCheck.valid ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                  ) : (
                    <AlertCircle className="w-4 h-4 text-red-600 shrink-0" />
                  )}
                  <span>{userCheck.message}</span>
                </div>
              )}
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 uppercase mb-1">Desk Password</label>
              <input
                type="password"
                value={loginPass}
                onChange={(e) => {
                  setLoginPass(e.target.value);
                  setLoginError('');
                }}
                onBlur={(e) => checkDeskPassword(loginEmail, e.target.value)}
                placeholder="Enter desk password"
                autoComplete="new-password"
                className={`w-full border rounded-lg px-3 py-2.5 text-sm bg-white focus:outline-none focus:ring-2 ${
                  passCheck
                    ? passCheck.valid
                      ? 'border-emerald-500 focus:ring-emerald-500'
                      : 'border-red-500 focus:ring-red-500'
                    : 'border-slate-300 focus:ring-blue-600'
                }`}
              />
              {passCheck && (
                <div
                  className={`mt-1.5 px-3 py-2 rounded-lg border shadow-xs text-xs font-semibold flex items-center gap-2 ${
                    passCheck.valid
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                      : 'bg-red-50 border-red-200 text-red-700'
                  }`}
                >
                  {passCheck.valid ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                  ) : (
                    <AlertCircle className="w-4 h-4 text-red-600 shrink-0" />
                  )}
                  <span>{passCheck.message}</span>
                </div>
              )}
            </div>

            {loginError && !userCheck && !passCheck && (
              <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700 flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{loginError}</span>
              </div>
            )}

            <button
              type="submit"
              disabled={loggingIn}
              className="w-full bg-slate-900 hover:bg-slate-800 disabled:opacity-60 text-white font-semibold py-2.5 rounded-lg text-sm transition"
            >
              {loggingIn ? 'Signing In...' : 'Sign In to Maritime Desk'}
            </button>
          </form>
        </div>
      </div>
    );
  }

  // ================= MAIN PLATFORM =================
  const activeMailbox = mailboxInfo?.mailbox_email || userEmail || backendStatus.gmail_user || '';
  const isMailboxConfigured = Boolean(
    mailboxInfo?.mailbox_email ? mailboxInfo.configured : backendStatus.smtp_imap_configured
  );
  const activeRfqQuotes = activeRfq ? quotes.filter((q) => q.rfq_id === activeRfq.id) : [];

  const validActiveQuotes = sortedActiveQuotes.filter((q) => Number(q.quoted_price_mt) > 0);
  const lowestQuote = validActiveQuotes[0] || null;
  const highestQuote = validActiveQuotes[validActiveQuotes.length - 1] || null;

  const filteredEmails = emails.filter((em) => {
    const q = emailSearch.trim().toLowerCase();
    if (!q) return true;
    return (
      (em.sender_name || '').toLowerCase().includes(q) ||
      (em.sender_email || '').toLowerCase().includes(q) ||
      (em.subject || '').toLowerCase().includes(q) ||
      (em.body || '').toLowerCase().includes(q)
    );
  });

  const filteredEnquiries = enquiries.filter((enq) => {
    const q = enquirySearch.trim().toLowerCase();
    if (!q) return true;
    return (
      (enq.id || '').toLowerCase().includes(q) ||
      (enq.customer_name || '').toLowerCase().includes(q) ||
      (enq.vessel_name || '').toLowerCase().includes(q) ||
      (enq.port || '').toLowerCase().includes(q) ||
      (enq.fuel_grade || '').toLowerCase().includes(q) ||
      (enq.winning_supplier || '').toLowerCase().includes(q)
    );
  });

  const isOutOfScopeGradeQuote = (q, targetRfqOrEnq = null) => {
    if (!q) return false;
    if ((q.attachment_summary || '').toUpperCase().includes('GRADE MISMATCH')) return true;
    const rfqObj = targetRfqOrEnq || (q.rfq_id ? rfqs.find((r) => r.id === q.rfq_id) : null);
    const enqObj = rfqObj?.enquiry_id ? enquiries.find((e) => e.id === rfqObj.enquiry_id) : rfqObj;
    const scope = enqObj || rfqObj;
    if (!scope) return false;
    const expected = new Set(
      getRfqGradeLines(scope).map((gl) => String(gl.product || '').trim().toUpperCase()).filter(Boolean)
    );
    if (expected.size === 0) return false;
    return !expected.has(normalizeQuoteGrade(q));
  };

  const getQuoteReviewReasons = (q) => {
    const reasons = [];
    if (!(q.rfq_id || '').trim()) reasons.push('Missing Ref ID — Assign RFQ');
    else if (q.ambiguous_rfq) reasons.push('Ambiguous RFQ — Verify Link');
    if ((q.attachment_summary || '').toUpperCase().includes('PDF')) reasons.push('PDF Attachment — Manual Check');
    if (isOutOfScopeGradeQuote(q)) reasons.push('Unrequested Grade — Manual Check');
    if (q.status === 'Withdrawn') reasons.push('Supplier Withdrew Quote');
    if (Number(q.quoted_price_mt || 0) <= 0) reasons.push('Missing Price / MT');
    if (q.qty_shortfall) reasons.push(`Partial Qty (${q.offered_qty_mt} MT)`);
    if (!(q.validity || '').trim()) reasons.push('Missing Validity');
    if (!(q.terms || '').trim()) reasons.push('Missing Terms');
    return reasons;
  };

  const quoteNeedsReview = (q) => {
    if (q.status === 'ACCEPTED') return false;
    if (isOutOfScopeGradeQuote(q)) return true;
    return !q.reviewed && getQuoteReviewReasons(q).length > 0;
  };
  const needsReviewQuotes = quotes.filter(quoteNeedsReview);
  const unreadReviewQuotesCount = needsReviewQuotes.filter((q) => !readItems[`q:${q.id}`]).length;
  const unreadInquiriesCount = emails.filter((em) => !readItems[`e:${em.id}`]).length;
  const recordedQuotes = quotes.filter((q) => !quoteNeedsReview(q));

  const openQuoteReviewModal = (q) => {
    if (q?.id) markKeysRead([`q:${q.id}`]);
    setReviewQuoteModal({
      quote: q,
      rfq_id: q.rfq_id || '',
      fuel_grade: normalizeQuoteGrade(q),
      currency: (q.currency || 'USD').toUpperCase(),
      quoted_price_mt: q.quoted_price_mt != null && Number(q.quoted_price_mt) > 0 ? String(q.quoted_price_mt) : '',
      margin_per_mt: String(getQuoteMargin(q)),
      offered_qty_mt: q.offered_qty_mt != null ? String(q.offered_qty_mt) : '',
      validity: q.validity || '',
      terms: q.terms || '',
    });
  };

  const handleSaveReviewedQuote = async (e) => {
    e.preventDefault();
    if (!reviewQuoteModal || savingReview) return;
    const chosenRfqId = (reviewQuoteModal.rfq_id || '').trim();
    if (!chosenRfqId) {
      notify('Select an RFQ Reference to link this reply before saving', 'error');
      return;
    }
    setSavingReview(true);
    try {
      const q = reviewQuoteModal.quote;
      const savedMargin =
        reviewQuoteModal.margin_per_mt !== undefined && reviewQuoteModal.margin_per_mt !== ''
          ? Number(reviewQuoteModal.margin_per_mt)
          : getQuoteMargin(q);
      const res = await authFetch(`${API_BASE}/quotes/${encodeURIComponent(q.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          rfq_id: chosenRfqId,
          fuel_grade: reviewQuoteModal.fuel_grade || normalizeQuoteGrade(q),
          currency: reviewQuoteModal.currency || q.currency || 'USD',
          quoted_price_mt: Number(reviewQuoteModal.quoted_price_mt || 0),
          offered_qty_mt: reviewQuoteModal.offered_qty_mt !== '' ? Number(reviewQuoteModal.offered_qty_mt) : null,
          validity: reviewQuoteModal.validity,
          terms: reviewQuoteModal.terms,
          margin_per_mt: savedMargin,
          reviewed: true,
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        notify(err.detail || 'Failed to save reviewed quote', 'error');
        return;
      }
      setReviewQuoteModal(null);
      await loadState();
      notify(`Quote from ${q.supplier_name} reviewed & moved to Recorded`);
    } catch {
      notify('Backend unreachable — check FastAPI server', 'error');
    } finally {
      setSavingReview(false);
    }
  };

  const awaitingRfqsCount = rfqs.filter((r) => r.status === 'Awaiting Reply' || r.status === 'Partially Quoted').length;
  const newEnquiriesCount = enquiries.filter(
    (e) =>
      !e.confirmed_at &&
      e.status !== 'Confirmed' &&
      e.status !== 'Confirmed / Stem Fixed' &&
      !e.offer_sent_at &&
      e.status !== 'Offer Sent to Customer' &&
      Number(e.cost_price_mt || 0) <= 0 &&
      !rfqs.some((r) => r.enquiry_id === e.id)
  ).length;

  const getEnquiryStage = (enq) => {
    const linkedRfqs = rfqs.filter((r) => r.enquiry_id === enq.id);
    const linkedRfqIds = new Set(linkedRfqs.map((r) => r.id));
    const linkedQuotes = quotes.filter((q) => linkedRfqIds.has(q.rfq_id));
    if (enq.status === 'Cancelled') {
      return {
        label: 'Cancelled',
        kind: 'CANCELLED',
        cls: 'bg-slate-200 text-slate-700 border-slate-300',
      };
    }
    if (enq.cancellation_requested || enq.status === 'Cancellation Review') {
      return {
        label: 'Cancellation Review',
        kind: 'CANCELLATION_REVIEW',
        cls: 'bg-red-100 text-red-900 border-red-300',
      };
    }
    if (enq.confirmed_at || enq.status === 'Confirmed' || enq.status === 'Confirmed / Stem Fixed') {
      return {
        label: 'Confirmed',
        kind: 'CONFIRMED',
        cls: 'bg-emerald-100 text-emerald-800 border-emerald-300',
      };
    }
    if (enq.status === 'Offer Rejected') {
      return {
        label: 'Offer Rejected',
        kind: 'REJECTED',
        cls: 'bg-red-100 text-red-800 border-red-300',
      };
    }
    if (enq.status === 'Revision Requested') {
      return {
        label: 'Revision Requested',
        kind: 'REVISION',
        cls: 'bg-amber-100 text-amber-800 border-amber-300',
      };
    }
    if (enq.revised_rfq_required || enq.status === 'Revised — Review RFQs') {
      return {
        label: 'Revised — Review RFQs',
        kind: 'REVISED_RFQ',
        cls: 'bg-amber-100 text-amber-900 border-amber-300',
      };
    }
    if (enq.offer_sent_at || enq.status === 'Offer Sent to Customer') {
      return {
        label: 'Offer Sent to Customer',
        kind: 'OFFER',
        cls: 'bg-indigo-50 text-indigo-700 border-indigo-200',
      };
    }
    if (Number(enq.cost_price_mt) > 0) {
      return {
        label: 'Quote Accepted (Ready to Offer)',
        kind: 'QUOTE_READY',
        cls: 'bg-emerald-50 text-emerald-700 border-emerald-200',
      };
    }
    if (linkedQuotes.length > 0) {
      const cov = getRequestedGradeCoverage(enq, linkedQuotes.filter((q) => !isOutOfScopeGradeQuote(q, enq)));
      if (cov.requestedGrades.length > 1 && cov.quotedGrades.length > 0 && cov.pendingGrades.length > 0) {
        return {
          label: `Partial Quotes (${cov.quotedGrades.length}/${cov.requestedGrades.length} Grades)`,
          kind: 'QUOTES_IN',
          cls: 'bg-amber-50 text-amber-800 border-amber-300',
        };
      }
      return {
        label: `Supplier Quotes (${linkedQuotes.length})`,
        kind: 'QUOTES_IN',
        cls: 'bg-cyan-50 text-cyan-800 border-cyan-200',
      };
    }
    if (linkedRfqs.length > 0) {
      return {
        label: `RFQ Sent (${linkedRfqs.length})`,
        kind: 'RFQ',
        cls: 'bg-amber-50 text-amber-800 border-amber-200',
      };
    }
    return {
      label: 'Enquiry',
      kind: 'ENQUIRY',
      cls: 'bg-slate-100 text-slate-700 border-slate-200',
    };
  };

  const renderWorkflowStepper = (enq) => {
    if (!enq) return null;
    const linkedRfqs = rfqs.filter((r) => r.enquiry_id === enq.id);
    const linkedRfqIds = new Set(linkedRfqs.map((r) => r.id));
    const linkedQuotes = quotes.filter((q) => linkedRfqIds.has(q.rfq_id));
    const hasAccepted = Number(enq.cost_price_mt) > 0 || linkedQuotes.some((q) => q.status === 'ACCEPTED');
    const hasConfirmed = Boolean(enq.confirmed_at || enq.status === 'Confirmed' || enq.status === 'Confirmed / Stem Fixed');
    const hasOfferSent = Boolean(hasConfirmed || enq.offer_sent_at || enq.status === 'Offer Sent to Customer');

    const activeStep = hasOfferSent
      ? 5
      : hasAccepted
      ? 4
      : linkedQuotes.length > 0
      ? 3
      : linkedRfqs.length > 0
      ? 2
      : 1;

    const steps = [
      { num: 1, title: 'Enquiry Logged', sub: 'Customer request' },
      { num: 2, title: 'RFQ Sent', sub: `${linkedRfqs.length} dispatched` },
      { num: 3, title: 'Compare Quotes', sub: `${linkedQuotes.length} replies` },
      { num: 4, title: 'Set Selling Price', sub: 'Cost vs Market' },
      { num: 5, title: hasConfirmed ? 'Confirmed' : 'Send to Customer', sub: hasConfirmed ? 'Customer confirmed' : hasOfferSent ? 'Offer emailed' : 'Final offer' },
    ];

    return (
      <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm">
        <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-3">
          Trading Workflow Progress ({enq.id})
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
          {steps.map((st) => {
            const done = st.num < activeStep || (st.num === 5 && hasOfferSent);
            const current = st.num === activeStep && !(st.num === 5 && hasOfferSent);
            return (
              <div
                key={st.num}
                className={`p-2.5 rounded-xl border text-xs transition ${
                  done
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                    : current
                    ? 'bg-blue-50 border-blue-300 text-blue-900 ring-1 ring-blue-200'
                    : 'bg-slate-50 border-slate-200 text-slate-400'
                }`}
              >
                <div className="flex items-center gap-1.5 font-bold">
                  <span
                    className={`w-5 h-5 rounded-full text-[10px] flex items-center justify-center shrink-0 ${
                      done
                        ? 'bg-emerald-600 text-white'
                        : current
                        ? 'bg-blue-600 text-white'
                        : 'bg-slate-200 text-slate-600'
                    }`}
                  >
                    {done ? '✓' : st.num}
                  </span>
                  <span className="truncate">{st.title}</span>
                </div>
                <div className="text-[10px] mt-1 pl-6 opacity-80 truncate">{st.sub}</div>
              </div>
            );
          })}
        </div>
      </div>
    );
  };

  return (
    <div className="min-h-screen flex bg-gradient-to-br from-slate-50 via-slate-50 to-blue-50/30 text-slate-900">
      {/* Sidebar */}
      <aside className="w-64 bg-white border-r border-slate-200 text-slate-700 flex flex-col shrink-0">
        <div className="p-5 border-b border-slate-200 flex items-center gap-3">
          <div className="w-9 h-9 rounded-xl bg-slate-900 text-white flex items-center justify-center shrink-0">
            <Anchor className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <div className="font-bold text-slate-900 text-sm tracking-wide">MARITIME DESK</div>
            <div className="text-[11px] text-slate-500 truncate max-w-[165px]">{userEmail}</div>
          </div>
        </div>

        <nav className="flex-1 p-3 space-y-1 text-sm">
          {[
            { id: 'dashboard', label: 'Dashboard', icon: Anchor, count: null },
            { id: 'emails', label: 'Inbox', icon: Mail, count: unreadInquiriesCount + unreadReviewQuotesCount },
            { id: 'enquiries', label: 'All Enquiries', icon: FileText, count: newEnquiriesCount },
            { id: 'drafts', label: 'Draft Enquiries', icon: FileEdit, count: drafts.length },
            { id: 'rfqs', label: 'RFQ Management', icon: Send, count: awaitingRfqsCount },
            { id: 'customers', label: 'Customers', icon: Building2, count: null },
            { id: 'suppliers', label: 'Suppliers', icon: Users, count: null },
            { id: 'settings', label: 'Settings', icon: Settings, count: null },
          ].map((item) => {
            const Icon = item.icon;
            const active = tab === item.id || (item.id === 'enquiries' && tab === 'enquiry-detail');
            return (
              <button
                key={item.id}
                onClick={() => navigateTab(item.id)}
                className={`w-full flex items-center justify-between px-3.5 py-2.5 rounded-xl text-left transition ${
                  active
                    ? 'bg-slate-900 text-white font-semibold shadow-sm'
                    : 'hover:bg-slate-100 text-slate-600'
                }`}
              >
                <span className="flex items-center gap-3 truncate">
                  <Icon className="w-4 h-4 shrink-0" />
                  <span className="truncate">{item.label}</span>
                </span>
                {item.count !== null && item.count > 0 && (
                  <span
                    className={`text-[11px] font-bold px-2 py-0.5 rounded-full ${
                      active ? 'bg-slate-700 text-white' : 'bg-slate-100 text-slate-600'
                    }`}
                  >
                    {item.count}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-slate-200 space-y-2">
          <button
            onClick={handleSyncMailbox}
            disabled={syncing}
            className="w-full flex items-center justify-center gap-2 px-3 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold transition shadow-sm"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
            {syncing ? 'Syncing Mailbox...' : 'Sync Real Mailbox'}
          </button>
          <button
            onClick={startFreshEnquiry}
            className="w-full flex items-center justify-center gap-2 px-3 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold transition shadow-sm"
          >
            <Plus className="w-3.5 h-3.5" /> Create Sales Enquiry
          </button>
          <button
            onClick={handleLogout}
            className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-xl border border-slate-200 hover:bg-slate-100 text-xs font-medium text-slate-700 transition"
          >
            <LogOut className="w-3.5 h-3.5" /> Sign Out
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Top Header */}
        <header className="bg-white/95 backdrop-blur border-b border-slate-200 px-6 py-3 flex flex-wrap items-center justify-between gap-3 sticky top-0 z-20">
          <div className="flex items-center gap-3 flex-wrap">
            <span className="text-xs font-medium text-slate-500">Enterprise Bunker Trading &amp; RFQ Platform</span>
            <button
              type="button"
              onClick={() => navigateTab('settings')}
              title="Click to configure mailbox IMAP/SMTP settings"
              className={`text-xs px-2.5 py-1 rounded-full font-medium flex items-center gap-1.5 cursor-pointer transition ${
                backendStatus.connected
                  ? isMailboxConfigured
                    ? 'bg-emerald-50 text-emerald-700 border border-emerald-200 hover:bg-emerald-100'
                    : 'bg-amber-50 text-amber-700 border border-amber-200 hover:bg-amber-100'
                  : 'bg-red-50 text-red-700 border border-red-200'
              }`}
            >
              <span className={`w-2 h-2 rounded-full ${backendStatus.connected ? 'bg-emerald-500' : 'bg-red-500'}`} />
              {backendStatus.connected
                ? isMailboxConfigured
                  ? `Live Mail Sync: ${activeMailbox}`
                  : `Mailbox: ${activeMailbox} (Set App Password in Settings)`
                : 'Backend Offline'}
            </button>
            <span className="text-[11px] px-2.5 py-1 rounded-full font-semibold bg-blue-50 text-blue-700 border border-blue-200 flex items-center gap-1">
              <Database className="w-3 h-3" />
              {backendStatus.db_connected ? 'POSTGRESQL LIVE' : 'DB CONNECTING'}
            </span>
          </div>

          <div className="flex items-center gap-2.5 flex-wrap">
            <span className="text-xs px-2.5 py-1 rounded-lg font-medium bg-slate-100 text-slate-700 border border-slate-200 flex items-center gap-1.5">
              <Clock className="w-3.5 h-3.5 text-blue-600" />
              <LiveClock />
            </span>
            <button
              onClick={handleCleanupEmails}
              className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-medium flex items-center gap-1.5 text-slate-700"
              title="Re-filter emails using maritime keywords"
            >
              <Filter className="w-3.5 h-3.5 text-indigo-600" /> Clean Unrelated
            </button>
          </div>
        </header>

        {toast && (
          <div
            className={`mx-6 mt-4 px-4 py-3 rounded-xl text-sm flex items-center justify-between border shadow-sm ${
              toast.type === 'error'
                ? 'bg-red-50 border-red-200 text-red-800'
                : 'bg-emerald-50 border-emerald-200 text-emerald-800'
            }`}
          >
            <span>{toast.msg}</span>
          </div>
        )}

        <main className="p-6 flex-1 overflow-y-auto">
          {/* DASHBOARD */}
          {tab === 'dashboard' && (
            <div className="space-y-6 max-w-6xl">
              {/* Dashboard Header matching reference */}
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                  <h1 className="text-2xl font-bold text-slate-900 tracking-tight">Trading Desk Dashboard</h1>
                  <p className="text-xs text-slate-500 mt-1">
                    Connected Mailbox: <strong className="text-slate-700">{activeMailbox}</strong> •{' '}
                    {isMailboxConfigured ? (
                      'Ready for live mailbox sync or email intake'
                    ) : (
                      <button type="button" onClick={() => navigateTab('settings')} className="text-amber-700 font-semibold hover:underline">
                        Configure email password in Settings →
                      </button>
                    )}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2.5">
                  <button
                    onClick={handleSyncMailbox}
                    disabled={syncing}
                    className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold flex items-center gap-1.5 shadow-sm"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
                    {syncing ? 'Syncing...' : 'Sync Real Mailbox'}
                  </button>
                  <button
                    onClick={() => {
                      setIntakePdfFile(null);
                      setShowIntakeModal(true);
                    }}
                    className="px-4 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-xs font-semibold flex items-center gap-1.5 shadow-xs"
                  >
                    <Mail className="w-3.5 h-3.5 text-slate-600" /> Paste / Intake Email
                  </button>
                  <button
                    onClick={startFreshEnquiry}
                    className="px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold flex items-center gap-1.5 shadow-sm"
                  >
                    <Plus className="w-3.5 h-3.5" /> New Enquiry
                  </button>
                </div>
              </div>

              {/* 4 Left-Accented KPI Cards (2x2 Grid like reference) */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div
                  onClick={() => {
                    setInboxMainTab('inquiries');
                    navigateTab('emails');
                  }}
                  className="bg-white rounded-2xl border border-slate-200 border-l-4 border-l-blue-600 p-5 cursor-pointer hover:shadow-md transition flex items-center justify-between gap-3"
                >
                  <div>
                    <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">New Emails</div>
                    <div className="text-3xl font-bold text-slate-900 mt-1.5">{unreadInquiriesCount}</div>
                    <div className="text-xs text-slate-500 mt-1.5">
                      {unreadInquiriesCount === 0
                        ? emails.length > 0
                          ? `All ${emails.length} ${emails.length === 1 ? 'email' : 'emails'} opened/read`
                          : '0 New Emails Awaiting Intake'
                        : `${unreadInquiriesCount} Unread Enquiry ${unreadInquiriesCount === 1 ? 'Email' : 'Emails'} Awaiting Intake`}{' '}
                      &rsaquo;
                    </div>
                  </div>
                  <div className="w-11 h-11 rounded-xl bg-blue-50 flex items-center justify-center shrink-0">
                    <Mail className="w-5 h-5 text-blue-600" />
                  </div>
                </div>

                <div
                  onClick={() => navigateTab('enquiries')}
                  className="bg-white rounded-2xl border border-slate-200 border-l-4 border-l-emerald-600 p-5 cursor-pointer hover:shadow-md transition flex items-center justify-between gap-3"
                >
                  <div>
                    <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">New Enquiries</div>
                    <div className="text-3xl font-bold text-slate-900 mt-1.5">{newEnquiriesCount}</div>
                    <div className="text-xs text-slate-500 mt-1.5">
                      {newEnquiriesCount === 0
                        ? '0 New Enquiries Awaiting RFQ'
                        : `${newEnquiriesCount} New ${newEnquiriesCount === 1 ? 'Enquiry' : 'Enquiries'} Awaiting RFQ`}{' '}
                      &rsaquo;
                    </div>
                  </div>
                  <div className="w-11 h-11 rounded-xl bg-emerald-50 flex items-center justify-center shrink-0">
                    <FileText className="w-5 h-5 text-emerald-600" />
                  </div>
                </div>

                <div
                  onClick={() => navigateTab('drafts')}
                  className="bg-white rounded-2xl border border-slate-200 border-l-4 border-l-amber-500 p-5 cursor-pointer hover:shadow-md transition flex items-center justify-between gap-3"
                >
                  <div>
                    <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">Draft Enquiries</div>
                    <div className="text-3xl font-bold text-slate-900 mt-1.5">{drafts.length}</div>
                    <div className="text-xs text-slate-500 mt-1.5">
                      {drafts.length === 0
                        ? '0 Saved Incomplete Drafts'
                        : `${drafts.length} Incomplete ${drafts.length === 1 ? 'Draft' : 'Drafts'} Saved to Resume`}{' '}
                      &rsaquo;
                    </div>
                  </div>
                  <div className="w-11 h-11 rounded-xl bg-amber-50 flex items-center justify-center shrink-0">
                    <FileEdit className="w-5 h-5 text-amber-600" />
                  </div>
                </div>

                <div
                  onClick={() => navigateTab('rfqs')}
                  className="bg-white rounded-2xl border border-slate-200 border-l-4 border-l-indigo-600 p-5 cursor-pointer hover:shadow-md transition flex items-center justify-between gap-3"
                >
                  <div>
                    <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">RFQs Awaiting Reply</div>
                    <div className="text-3xl font-bold text-slate-900 mt-1.5">{awaitingRfqsCount}</div>
                    <div className="text-xs text-slate-500 mt-1.5">
                      {awaitingRfqsCount === 0
                        ? '0 RFQs Awaiting Supplier Reply'
                        : `${awaitingRfqsCount} ${awaitingRfqsCount === 1 ? 'RFQ' : 'RFQs'} Awaiting Supplier Reply`}{' '}
                      &rsaquo;
                    </div>
                  </div>
                  <div className="w-11 h-11 rounded-xl bg-indigo-50 flex items-center justify-center shrink-0">
                    <Send className="w-5 h-5 text-indigo-600" />
                  </div>
                </div>
              </div>

              {/* Recent Customer Bunker Enquiries (Inbox) */}
              <div className="bg-white rounded-2xl border border-slate-200/90 overflow-hidden shadow-sm">
                <div className="px-6 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="font-semibold text-slate-900">Recent Customer Bunker Enquiries</h2>
                    <p className="text-xs text-slate-500">Latest First. Click any email row to open &amp; extract into a Sales Enquiry.</p>
                  </div>
                  <div className="flex items-center gap-3">
                    <div className="relative">
                      <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        value={emailSearch}
                        onChange={(e) => setEmailSearch(e.target.value)}
                        placeholder="Filter emails..."
                        className="pl-8 pr-3 py-1.5 text-xs border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                      />
                    </div>
                    <button
                      onClick={() => {
                        setInboxMainTab('inquiries');
                        navigateTab('emails');
                      }}
                      className="text-xs font-semibold text-blue-600 hover:text-blue-700"
                    >
                      View All Inbox ({emails.length}) &rarr;
                    </button>
                  </div>
                </div>

                {filteredEmails.length === 0 ? (
                  <div className="p-8 text-center text-sm text-slate-500">
                    No relevant bunker enquiry emails in queue. Send an enquiry email to <strong>{activeMailbox}</strong> or click <strong>Paste / Intake Email</strong>.
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-sm">
                      <thead className="bg-slate-50/80 text-xs uppercase text-slate-500 border-b border-slate-200">
                        <tr>
                          <th className="px-6 py-3">Customer / Sender</th>
                          <th className="px-6 py-3">Subject</th>
                          <th className="px-6 py-3">Received (Local)</th>
                          <th className="px-6 py-3">Status</th>
                          <th className="px-6 py-3 text-right">Action</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {filteredEmails.slice(0, 6).map((em) => {
                          const fw = getEmailForwardMeta(em);
                          return (
                            <tr
                              key={em.id}
                              onClick={() => openEmailForEnquiry(em)}
                              className="hover:bg-blue-50/50 cursor-pointer"
                            >
                              <td className="px-6 py-3.5">
                                <div className="font-medium text-slate-900 flex items-center gap-1.5 flex-wrap">
                                  <span>{em.sender_name || em.sender_email}</span>
                                  {fw.isForwarded && (
                                    <span
                                      title={fw.byEmployee ? `Forwarded by Trader Desk employee: ${fw.forwardedBy}` : `Forwarded by ${fw.forwardedBy}`}
                                      className={`px-1.5 py-0.5 rounded text-[10px] font-bold border ${
                                        fw.byEmployee
                                          ? 'bg-amber-50 text-amber-800 border-amber-300'
                                          : 'bg-indigo-50 text-indigo-700 border-indigo-200'
                                      }`}
                                    >
                                      FW
                                    </span>
                                  )}
                                </div>
                                <div className="text-xs text-slate-500">
                                  {fw.isForwarded && fw.byEmployee
                                    ? `Forwarded by ${fw.forwardedBy} (Trader Desk)`
                                    : em.sender_email}
                                </div>
                              </td>
                              <td className="px-6 py-3.5 text-slate-800">{em.subject}</td>
                              <td className="px-6 py-3.5 text-xs text-slate-500">{formatLocalDateTime(em.received_at)}</td>
                              <td className="px-6 py-3.5">
                                <span className="px-2 py-0.5 rounded-full text-xs font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                                  {em.status}
                                </span>
                              </td>
                              <td className="px-6 py-3.5 text-right" onClick={(e) => e.stopPropagation()}>
                                <div className="inline-flex items-center gap-1.5">
                                  <button
                                    onClick={() => openEmailForEnquiry(em)}
                                    className="px-3 py-1 rounded-lg bg-blue-600 text-white text-xs font-medium hover:bg-blue-700"
                                  >
                                    Open
                                  </button>
                                  <button
                                    onClick={() => handleDismissEmail(em.id)}
                                    className="p-1.5 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50"
                                    title="Ignore / dismiss email"
                                  >
                                    <X className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {/* Sales Enquiries, RFQ/Quote Stages & Customer Offer Ledger */}
              <div className="bg-white rounded-2xl border border-slate-200/90 overflow-hidden shadow-sm">
                <div className="px-6 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="font-semibold text-slate-900">Enquiry → RFQ → Supplier Quote → Customer Offer Pipeline</h2>
                    <p className="text-xs text-slate-500">
                      Clear stage tracking (Enquiry, RFQ Sent, Supplier Quotes, Offer Sent). Click any row for full details or send Offer Price directly to the customer.
                    </p>
                  </div>
                  <button
                    onClick={() => navigateTab('enquiries')}
                    className="text-xs font-semibold text-blue-600 hover:text-blue-700"
                  >
                    View All Enquiries{newEnquiriesCount > 0 ? ` (${newEnquiriesCount} New)` : ''} &rarr;
                  </button>
                </div>

                {enquiries.length === 0 ? (
                  <div className="p-8 text-center text-sm text-slate-500">
                    No sales enquiries created yet. Open a relevant email above or click <strong>+ New Enquiry</strong>.
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-sm">
                      <thead className="bg-slate-50/80 text-xs uppercase text-slate-500 border-b border-slate-200">
                        <tr>
                          <th className="px-4 py-3 whitespace-nowrap">Enquiry ID</th>
                          <th className="px-4 py-3 whitespace-nowrap">Stage</th>
                          <th className="px-4 py-3 whitespace-nowrap">Customer / Vessel</th>
                          <th className="px-4 py-3 whitespace-nowrap">Port &amp; Grade</th>
                          <th className="px-4 py-3 whitespace-nowrap">Supplier Cost / MT</th>
                          <th className="px-4 py-3 whitespace-nowrap">Margin / MT</th>
                          <th className="px-4 py-3 whitespace-nowrap">Customer Offer / MT</th>
                          <th className="px-4 py-3 whitespace-nowrap">Created (Local)</th>
                          <th className="px-4 py-3 whitespace-nowrap text-right">Action</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {enquiries.map((enq) => {
                          const stage = getEnquiryStage(enq);
                          const acceptedList = getAcceptedQuotesForEnquiry(enq.id);
                          const allReplyGroups = groupQuotesByGrade(getSortedQuotesForReference(enq.id)).filter((g) => g.lowestQuote);
                          const marginMt =
                            enq.cost_price_mt != null && enq.selling_price_mt != null && (enq.offer_sent_at || Number(enq.selling_price_mt) !== Number(enq.cost_price_mt))
                              ? Number((Number(enq.selling_price_mt) - Number(enq.cost_price_mt)).toFixed(2))
                              : null;
                          return (
                            <tr
                              key={enq.id}
                              onClick={() => openEnquiryDetails(enq)}
                              className="hover:bg-blue-50/50 cursor-pointer transition align-top"
                            >
                              <td className="px-4 py-3.5 font-bold text-blue-600 whitespace-nowrap">
                                <span>{enq.id}</span>
                                {Number(enq.revision || 1) > 1 && (
                                  <span className="ml-1.5 px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 border border-indigo-200 text-[10px] font-bold">
                                    Rev {enq.revision}
                                  </span>
                                )}
                              </td>
                              <td className="px-4 py-3.5 whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                                <span className={`inline-block px-2.5 py-0.5 rounded-full text-[11px] font-semibold border whitespace-nowrap ${stage.cls}`}>
                                  {stage.label}
                                </span>
                                {(stage.kind === 'CONFIRMED' || enq.confirmation_note) && (
                                  <div className="mt-1">
                                    <button
                                      type="button"
                                      onClick={() => openCustomerEmailModal(enq)}
                                      className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 hover:text-emerald-900 hover:underline text-left whitespace-nowrap"
                                      title={enq.confirmation_note || 'View customer reply email'}
                                    >
                                      <Mail className="w-3 h-3 shrink-0" />
                                      <span>Customer Reply Email</span>
                                    </button>
                                  </div>
                                )}
                              </td>
                              <td className="px-4 py-3.5 whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                                <button
                                  type="button"
                                  onClick={() => openCustomerEmailModal(enq)}
                                  className="font-medium text-blue-700 hover:underline flex items-center gap-1 text-left"
                                  title="Tap to view customer inquiry & offer emails"
                                >
                                  <Mail className="w-3 h-3 shrink-0" />
                                  <span>{enq.customer_name}</span>
                                </button>
                                <div className="text-xs text-slate-500 mt-0.5">{enq.vessel_name || 'TBN'} {enq.imo ? `• IMO ${enq.imo}` : ''}</div>
                              </td>
                              <td className="px-4 py-3.5 space-y-1.5 whitespace-nowrap">
                                <div className="font-medium text-slate-800">{enq.port}</div>
                                {renderEnquiryGradesPills(enq)}
                              </td>
                              <td className="px-4 py-3.5 whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                                {acceptedList.length > 0 ? (
                                  <div className="space-y-1.5">
                                    {acceptedList.map((aq) => (
                                      <div key={aq.id} className="flex items-center gap-1.5 whitespace-nowrap">
                                        <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                                          {normalizeQuoteGrade(aq)}: {aq.currency} {aq.quoted_price_mt}/MT
                                        </span>
                                        {(aq.currency || 'USD').toUpperCase() !== (enq.currency || 'USD').toUpperCase() && (
                                          <span className="text-[10px] text-slate-500">
                                            ≈ {enq.currency} {convertCurrency(aq.quoted_price_mt, aq.currency, enq.currency).toFixed(2)}/MT
                                          </span>
                                        )}
                                        <button
                                          type="button"
                                          onClick={() => openSupplierEmailModal(aq.supplier_name, aq.supplier_email, aq.rfq_id, aq)}
                                          className="text-[11px] text-blue-700 hover:underline font-medium"
                                          title="View RFQ sent & supplier reply email"
                                        >
                                          ({aq.supplier_name})
                                        </button>
                                      </div>
                                    ))}
                                  </div>
                                ) : enq.cost_price_mt ? (
                                  <div className="flex items-center gap-1.5 whitespace-nowrap">
                                    <span className="inline-flex items-center px-2 py-0.5 rounded-md text-xs font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                                      {(enq.fuel_grade || 'VLSFO').split(',')[0].trim()}: {enq.currency} {enq.cost_price_mt}/MT
                                    </span>
                                    <span className="text-[11px] text-slate-600">({enq.winning_supplier})</span>
                                  </div>
                                ) : allReplyGroups.length === 0 ? (
                                  <span className="text-xs text-slate-400">Awaiting Quote</span>
                                ) : (
                                  <div className="space-y-1.5">
                                    {allReplyGroups.map((grp) => (
                                      <div key={grp.grade} className="flex items-center gap-1.5 whitespace-nowrap">
                                        <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-bold bg-cyan-50 text-cyan-800 border border-cyan-200">
                                          Best {grp.grade}: {grp.lowestQuote.currency} {grp.lowestQuote.quoted_price_mt}/MT
                                        </span>
                                        <button
                                          type="button"
                                          onClick={() => openSupplierEmailModal(grp.lowestQuote.supplier_name, grp.lowestQuote.supplier_email, grp.lowestQuote.rfq_id, grp.lowestQuote)}
                                          className="text-[11px] text-blue-700 hover:underline font-medium"
                                          title="View RFQ sent & supplier reply email"
                                        >
                                          ({grp.lowestQuote.supplier_name})
                                        </button>
                                        <span className="text-[10px] text-slate-400">({grp.validQuotes.length})</span>
                                      </div>
                                    ))}
                                  </div>
                                )}
                              </td>
                              <td className="px-4 py-3.5 whitespace-nowrap">
                                {acceptedList.length > 1 && enq.offer_sent_at ? (
                                  <div className="space-y-1 text-xs font-semibold text-blue-700">
                                    {acceptedList.map((aq) => (
                                      <div key={aq.id} className="whitespace-nowrap">
                                        {normalizeQuoteGrade(aq)}: {Number(aq.margin_per_mt || 0) >= 0 ? '+' : ''}{enq.currency} {Number(aq.margin_per_mt || 0).toFixed(2)}/MT
                                      </div>
                                    ))}
                                  </div>
                                ) : marginMt !== null ? (
                                  <span className="font-semibold text-blue-700">
                                    {marginMt >= 0 ? '+' : ''}{enq.currency} {marginMt.toFixed(2)}/MT
                                  </span>
                                ) : (
                                  '—'
                                )}
                              </td>
                              <td className="px-4 py-3.5 font-bold text-slate-900 whitespace-nowrap">
                                {acceptedList.length > 1 && enq.offer_sent_at ? (
                                  <div className="space-y-1 text-xs">
                                    {acceptedList.map((aq) => (
                                      <div key={aq.id} className="whitespace-nowrap">
                                        {normalizeQuoteGrade(aq)}: {enq.currency} {Number(aq.selling_price_mt || 0).toFixed(2)}/MT
                                      </div>
                                    ))}
                                  </div>
                                ) : enq.offer_sent_at && enq.selling_price_mt ? (
                                  `${enq.currency} ${enq.selling_price_mt}/MT`
                                ) : (
                                  '—'
                                )}
                              </td>
                              <td className="px-4 py-3.5 text-xs text-slate-500 whitespace-nowrap">{formatLocalDateTime(enq.created_at)}</td>
                              <td className="px-4 py-3.5 text-right whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                                <div className="inline-flex items-center gap-1.5">
                                  {Number(enq.cost_price_mt) > 0 && (() => {
                                    const offerAlreadySent = Boolean(enq.offer_sent_at || stage.kind === 'OFFER' || stage.kind === 'CONFIRMED');
                                    return (
                                      <button
                                        type="button"
                                        disabled={offerAlreadySent}
                                        onClick={() => openCustomerOfferModal(enq)}
                                        className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold whitespace-nowrap ${
                                          offerAlreadySent
                                            ? 'bg-slate-100 text-slate-400 border border-slate-200 cursor-not-allowed'
                                            : 'bg-blue-600 text-white hover:bg-blue-700'
                                        }`}
                                        title={offerAlreadySent ? 'Offer already sent to customer' : 'Enter selling price & send offer'}
                                      >
                                        {offerAlreadySent ? '✓ Offer Sent' : 'Send Offer →'}
                                      </button>
                                    );
                                  })()}
                                  <button
                                    onClick={() => setConfirmDelete({ type: 'enquiry', id: enq.id, label: `${enq.id} (${enq.customer_name})` })}
                                    className="p-1.5 rounded-lg text-red-500 hover:bg-red-50 hover:text-red-700 transition"
                                    title="Delete enquiry"
                                  >
                                    <Trash2 className="w-4 h-4" />
                                  </button>
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* INBOX (QUOTES RECEIVED + INQUIRIES RECEIVED) */}
          {tab === 'emails' && (
            <div className="max-w-6xl space-y-5">
              {/* Top Bar matching reference: Search + Check mail */}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h1 className="text-2xl font-bold text-slate-900 tracking-tight">Inbox</h1>
                <div className="flex items-center gap-2.5 flex-wrap">
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      value={emailSearch}
                      onChange={(e) => setEmailSearch(e.target.value)}
                      placeholder="Search or jump to..."
                      className="pl-8 pr-3 py-2 text-xs bg-white border border-slate-300 rounded-xl w-64 focus:outline-none focus:ring-2 focus:ring-blue-500"
                    />
                  </div>
                  <button
                    onClick={handleSyncMailbox}
                    disabled={syncing}
                    className="px-3.5 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-800 flex items-center gap-1.5 shadow-2xs"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
                    {syncing ? 'Checking mail...' : 'Check mail'}
                  </button>
                </div>
              </div>

              {/* Primary Underline Tabs: Inquiries received | Quotes received */}
              <div className="border-b border-slate-200 flex items-center gap-6">
                <button
                  type="button"
                  onClick={() => setInboxMainTab('inquiries')}
                  className={`pb-3 text-sm font-semibold border-b-2 transition flex items-center gap-2 ${
                    inboxMainTab === 'inquiries'
                      ? 'border-slate-900 text-slate-900'
                      : 'border-transparent text-slate-500 hover:text-slate-800'
                  }`}
                >
                  <span>Inquiries received</span>
                  {unreadInquiriesCount > 0 && (
                    <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-blue-100 text-blue-800">
                      {unreadInquiriesCount}
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => setInboxMainTab('quotes')}
                  className={`pb-3 text-sm font-semibold border-b-2 transition flex items-center gap-2 ${
                    inboxMainTab === 'quotes'
                      ? 'border-slate-900 text-slate-900'
                      : 'border-transparent text-slate-500 hover:text-slate-800'
                  }`}
                >
                  <span>Quotes received</span>
                  {unreadReviewQuotesCount > 0 && (
                    <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-amber-100 text-amber-800">
                      {unreadReviewQuotesCount}
                    </span>
                  )}
                </button>
              </div>

              {/* QUOTES RECEIVED TAB */}
              {inboxMainTab === 'quotes' && (() => {
                const qSearch = emailSearch.trim().toLowerCase();
                const filterQuote = (q) => {
                  if (!qSearch) return true;
                  return (
                    (q.supplier_name || '').toLowerCase().includes(qSearch) ||
                    (q.supplier_email || '').toLowerCase().includes(qSearch) ||
                    (q.rfq_id || '').toLowerCase().includes(qSearch) ||
                    (q.fuel_grade || '').toLowerCase().includes(qSearch) ||
                    (q.raw_reply || '').toLowerCase().includes(qSearch)
                  );
                };
                const baseList =
                  quotesSubTab === 'needs_review'
                    ? needsReviewQuotes
                    : quotesSubTab === 'recorded'
                    ? recordedQuotes
                    : quotes;
                const displayedQuotes = baseList.filter(filterQuote);
                // Group split grade rows belonging to the exact same supplier email reply into 1 clean reply card
                const replyGroupsMap = new Map();
                displayedQuotes.forEach((q) => {
                  const key = `${(q.rfq_id || '').trim()}__${(q.supplier_email || q.supplier_name || '').trim().toLowerCase()}__${q.received_at || q.id}`;
                  if (!replyGroupsMap.has(key)) {
                    replyGroupsMap.set(key, []);
                  }
                  replyGroupsMap.get(key).push(q);
                });
                const groupedReplies = Array.from(replyGroupsMap.values());

                return (
                  <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm space-y-4">
                    {/* Segmented Sub-tabs + Section Delete Action */}
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="inline-flex items-center p-1 rounded-xl bg-slate-100 border border-slate-200/80 gap-1">
                        <button
                          type="button"
                          onClick={() => setQuotesSubTab('needs_review')}
                          className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold transition flex items-center gap-1.5 ${
                            quotesSubTab === 'needs_review'
                              ? 'bg-white text-slate-900 shadow-xs'
                              : 'text-slate-600 hover:text-slate-900'
                          }`}
                        >
                          <span>Needs review</span>
                          {unreadReviewQuotesCount > 0 && (
                            <span className="px-1.5 py-0.2 rounded-full bg-amber-100 text-amber-800 text-[10px] font-bold">
                              {unreadReviewQuotesCount}
                            </span>
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() => setQuotesSubTab('recorded')}
                          className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold transition flex items-center gap-1.5 ${
                            quotesSubTab === 'recorded'
                              ? 'bg-white text-slate-900 shadow-xs'
                              : 'text-slate-600 hover:text-slate-900'
                          }`}
                        >
                          <span>Recorded</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setQuotesSubTab('all')}
                          className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold transition flex items-center gap-1.5 ${
                            quotesSubTab === 'all'
                              ? 'bg-white text-slate-900 shadow-xs'
                              : 'text-slate-600 hover:text-slate-900'
                          }`}
                        >
                          <span>All replies</span>
                        </button>
                      </div>

                      {displayedQuotes.length > 0 && (
                        <button
                          type="button"
                          onClick={() =>
                            setConfirmDelete({
                              type: 'quotes_bulk',
                              ids: displayedQuotes.map((item) => item.id),
                              label: `Delete ${groupedReplies.length} supplier reply email(s) (${displayedQuotes.length} grade quote lines) from "${
                                quotesSubTab === 'needs_review'
                                  ? 'Needs review'
                                  : quotesSubTab === 'recorded'
                                  ? 'Recorded'
                                  : 'All replies'
                              }"`,
                            })
                          }
                          className="px-3 py-1.5 rounded-lg border border-red-200 bg-red-50 hover:bg-red-100 text-red-700 text-xs font-semibold flex items-center gap-1.5"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          Delete All ({groupedReplies.length})
                        </button>
                      )}
                    </div>

                    {groupedReplies.length === 0 ? (
                      <div className="border border-slate-200 rounded-2xl py-14 px-6 text-center bg-slate-50/40">
                        <div className="w-11 h-11 rounded-xl bg-amber-50 border border-amber-100 text-slate-700 flex items-center justify-center mx-auto mb-3">
                          <Mail className="w-5 h-5" />
                        </div>
                        <div className="text-sm font-bold text-slate-900">
                          {quotesSubTab === 'needs_review'
                            ? 'Nothing to review'
                            : quotesSubTab === 'recorded'
                            ? 'No recorded quotes yet'
                            : 'No supplier replies yet'}
                        </div>
                        <p className="text-xs text-slate-500 mt-1 max-w-md mx-auto">
                          Suppliers can reply once to the RFQ email covering all grades, e.g. &ldquo;VLSFO 600 USD/MT, HSFO 520 USD/MT&rdquo;.
                        </p>
                      </div>
                    ) : (
                      <div className="space-y-3">
                        {groupedReplies.map((groupQuotes) => {
                          const primaryQ = groupQuotes[0];
                          const isPendingReview = groupQuotes.some((item) => quoteNeedsReview(item));
                          const groupUnread = groupQuotes.some((item) => quoteNeedsReview(item) && !readItems[`q:${item.id}`]);
                          const allReasons = Array.from(new Set(groupQuotes.flatMap((item) => getQuoteReviewReasons(item))));
                          const linkedRfq = rfqs.find((r) => r.id === primaryQ.rfq_id);
                          const groupKey = `${primaryQ.id}-reply`;
                          return (
                            <div
                              key={groupKey}
                              className={`p-4 rounded-xl border transition space-y-3 ${
                                isPendingReview
                                  ? groupUnread
                                    ? 'bg-amber-50/55 border-amber-300'
                                    : 'bg-white border-slate-200'
                                  : 'bg-white border-slate-200 hover:border-slate-300'
                              }`}
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex items-center gap-2 flex-wrap">
                                  {isPendingReview && (
                                    <span
                                      className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                                        groupUnread
                                          ? 'bg-amber-600 text-white border-amber-600'
                                          : 'bg-slate-100 text-slate-600 border-slate-200'
                                      }`}
                                    >
                                      {groupUnread ? '● Unread' : '✓ Read'}
                                    </span>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() => openSupplierEmailModal(primaryQ.supplier_name, primaryQ.supplier_email, primaryQ.rfq_id, primaryQ)}
                                    className="font-bold text-sm text-blue-700 hover:underline flex items-center gap-1"
                                    title="Tap to view RFQ sent & supplier reply email"
                                  >
                                    <Mail className="w-3.5 h-3.5 shrink-0" />
                                    <span>{primaryQ.supplier_name}</span>
                                  </button>
                                  <span className="text-xs text-slate-500">{primaryQ.supplier_email}</span>
                                  <span
                                    className={`px-2 py-0.5 rounded text-[11px] font-semibold ${
                                      (primaryQ.rfq_id || '').trim()
                                        ? 'bg-slate-100 text-slate-700'
                                        : 'bg-rose-50 text-rose-700 border border-rose-200'
                                    }`}
                                  >
                                    {primaryQ.rfq_id || '⚠ Missing Ref ID'}
                                  </span>
                                  {linkedRfq?.vessel_name && (
                                    <span className="text-xs text-slate-600 font-medium">
                                      {linkedRfq.vessel_name} ({linkedRfq.port})
                                    </span>
                                  )}
                                  {groupQuotes.length > 1 && (
                                    <span className="px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700 border border-indigo-200 text-[10px] font-bold">
                                      1 Reply • {groupQuotes.length} Grades Quoted
                                    </span>
                                  )}
                                  {primaryQ.is_forwarded && (
                                    <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-amber-50 text-amber-800 border border-amber-200">
                                      FW
                                    </span>
                                  )}
                                  {primaryQ.attachment_summary && (
                                    <span className="px-2 py-0.5 rounded bg-purple-50 text-purple-700 border border-purple-200 text-[10px] font-semibold">
                                      📎 {primaryQ.attachment_summary}
                                    </span>
                                  )}
                                </div>
                                <div className="flex items-center gap-2">
                                  <span className="text-[11px] text-slate-400">{formatLocalDateTime(primaryQ.received_at)}</span>
                                  {isPendingReview && (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        if (groupUnread) {
                                          markKeysRead(groupQuotes.map((x) => `q:${x.id}`));
                                        } else {
                                          updateReadItems((prev) => {
                                            const next = { ...prev };
                                            groupQuotes.forEach((x) => delete next[`q:${x.id}`]);
                                            return next;
                                          });
                                        }
                                      }}
                                      className="px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-[11px] font-semibold"
                                      title={groupUnread ? 'Mark opened / read to clear badge number' : 'Mark unread again'}
                                    >
                                      {groupUnread ? 'Mark Read' : 'Mark Unread'}
                                    </button>
                                  )}
                                  {(primaryQ.rfq_id || '').trim() && (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        markKeysRead(groupQuotes.map((x) => `q:${x.id}`));
                                        setSelectedRfqId(primaryQ.rfq_id);
                                        navigateTab('rfqs');
                                      }}
                                      className="px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold"
                                    >
                                      Compare
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setConfirmDelete({
                                        type: 'quotes_bulk',
                                        ids: groupQuotes.map((x) => x.id),
                                        label: `Delete supplier reply from ${primaryQ.supplier_name} (${groupQuotes.length} grade quote line${groupQuotes.length > 1 ? 's' : ''})`,
                                      })
                                    }
                                    className="p-1.5 rounded-lg border border-slate-200 text-slate-500 hover:text-red-600 hover:bg-red-50"
                                    title="Delete entire supplier reply"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                              </div>

                              {/* Clean Grade Price Cards inside this 1 Reply */}
                              <div className={`grid gap-2 text-xs ${groupQuotes.length === 1 ? 'grid-cols-1' : groupQuotes.length === 2 ? 'grid-cols-1 md:grid-cols-2' : 'grid-cols-1 md:grid-cols-3'}`}>
                                {groupQuotes.map((gq) => {
                                  const gNeeds = quoteNeedsReview(gq);
                                  return (
                                    <div key={gq.id} className="p-3 rounded-lg bg-slate-50 border border-slate-200 flex items-center justify-between gap-2">
                                      <div>
                                        <div className="flex items-center gap-1.5 flex-wrap">
                                          <span className="px-2 py-0.5 rounded bg-indigo-50 text-indigo-700 border border-indigo-200 text-[10px] font-bold">
                                            {normalizeQuoteGrade(gq)}
                                          </span>
                                          {Number(gq.version || 1) > 1 && (
                                            <span className="px-1.5 py-0.5 rounded bg-blue-50 text-blue-700 border border-blue-200 text-[10px] font-bold">
                                              v{gq.version}
                                            </span>
                                          )}
                                          {gq.status === 'ACCEPTED' && (
                                            <span className="px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 border border-emerald-200 text-[10px] font-bold">
                                              ✓ Accepted
                                            </span>
                                          )}
                                        </div>
                                        <div className="font-bold text-slate-900 text-sm mt-1">
                                          {Number(gq.quoted_price_mt) > 0 ? `${gq.currency} ${gq.quoted_price_mt}/MT` : (
                                            <span className="text-amber-700">Missing Price</span>
                                          )}
                                          {Number(gq.quoted_price_mt) > 0 && (gq.currency || 'USD').toUpperCase() !== 'USD' && (
                                            <span className="text-[10px] font-normal text-indigo-600 ml-1">(≈ ${quoteToUsd(gq).toFixed(0)})</span>
                                          )}
                                        </div>
                                        <div className="text-[11px] text-slate-500 mt-0.5">
                                          Qty: {gq.offered_qty_mt ? `${gq.offered_qty_mt} MT` : 'As requested'}
                                        </div>
                                      </div>
                                      <button
                                        type="button"
                                        onClick={() => openQuoteReviewModal(gq)}
                                        className={`px-2.5 py-1.5 rounded-lg text-[11px] font-semibold shrink-0 ${
                                          gNeeds
                                            ? 'bg-amber-600 hover:bg-amber-700 text-white'
                                            : 'border border-slate-300 bg-white hover:bg-slate-50 text-slate-800'
                                        }`}
                                      >
                                        {gNeeds ? 'Review' : 'Edit'}
                                      </button>
                                    </div>
                                  );
                                })}
                              </div>

                              <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-600">
                                <span><strong>Validity:</strong> {primaryQ.validity || 'Not specified'}</span>
                                <span>•</span>
                                <span><strong>Terms:</strong> {primaryQ.terms || 'Not specified'}</span>
                                {allReasons.length > 0 && isPendingReview && (
                                  <span className="flex flex-wrap items-center gap-1.5 ml-auto">
                                    {allReasons.map((rsn) => (
                                      <span
                                        key={rsn}
                                        className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-900 border border-amber-300"
                                      >
                                        ⚠ {rsn}
                                      </span>
                                    ))}
                                  </span>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })()}

              {/* INQUIRIES RECEIVED TAB */}
              {inboxMainTab === 'inquiries' && (
                <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-sm">
                  <div className="px-6 py-4 border-b border-slate-200 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <h2 className="font-semibold text-slate-900">
                          Inquiries received{unreadInquiriesCount > 0 ? ` (${unreadInquiriesCount} unread)` : filteredEmails.length > 0 ? ` (All ${filteredEmails.length} read)` : ''}
                        </h2>
                        <p className="text-xs text-slate-500">Classified by AI/keyword rules across enquiries, amendments, negotiations, confirmations, and operations</p>
                      </div>
                      {filteredEmails.length > 0 && (
                        <button
                          type="button"
                          onClick={() =>
                            setConfirmDelete({
                              type: 'emails_bulk',
                              ids: filteredEmails.map((item) => item.id),
                              label: `Dismiss / delete ${filteredEmails.length} inquiry email(s) from Inbox`,
                            })
                          }
                          className="px-3 py-1.5 rounded-lg border border-red-200 bg-red-50 hover:bg-red-100 text-red-700 text-xs font-semibold flex items-center gap-1.5"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          Delete All ({filteredEmails.length})
                        </button>
                      )}
                    </div>
                    {filteredEmails.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        {[
                          ['ALL', 'All'],
                          ['URGENT', '🔥 Urgent'],
                          ['ENQUIRY', 'Enquiries & Availability'],
                          ['AMEND_NEG', 'Amendments & Negotiations'],
                          ['OPS', 'Orders, Schedule & Quality/BDN'],
                        ].map(([key, label]) => (
                          <button
                            key={key}
                            type="button"
                            onClick={() => setInboxCategoryFilter(key)}
                            className={`px-2.5 py-1 rounded-full text-[11px] font-semibold border transition ${
                              inboxCategoryFilter === key
                                ? 'bg-slate-900 text-white border-slate-900'
                                : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100'
                            }`}
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                  {(() => {
                    const catFilteredEmails = filteredEmails.filter((em) => {
                      const cat = em.email_category || 'NEW_ENQUIRY';
                      if (inboxCategoryFilter === 'URGENT') return em.priority === 'Urgent';
                      if (inboxCategoryFilter === 'ENQUIRY') {
                        return ['NEW_ENQUIRY', 'AVAILABILITY_ENQUIRY', 'CONTRACT_ENQUIRY', 'ALTERNATIVE_FUEL_ENQUIRY', 'CREDIT_TERMS_ENQUIRY'].includes(cat);
                      }
                      if (inboxCategoryFilter === 'AMEND_NEG') {
                        return ['QUANTITY_AMENDMENT', 'ETA_AMENDMENT', 'QUOTATION_NEGOTIATION'].includes(cat);
                      }
                      if (inboxCategoryFilter === 'OPS') {
                        return ['ORDER_CONFIRMATION', 'DELIVERY_SCHEDULE', 'CANCELLATION_REQUEST', 'QUALITY_COMPLAINT', 'INVOICE_BDN_ENQUIRY'].includes(cat);
                      }
                      return true;
                    });
                    if (catFilteredEmails.length === 0) {
                      return (
                        <div className="p-10 text-center text-sm text-slate-500">
                          No pending customer bunker emails in this filter.
                        </div>
                      );
                    }
                    return (
                    <div className="divide-y divide-slate-200">
                      {catFilteredEmails.map((em) => {
                        const fw = getEmailForwardMeta(em);
                        const ext = extractEnquiryFromEmail(em, ports, customers);
                        const catMeta = EMAIL_CATEGORY_META[em.email_category] || EMAIL_CATEGORY_META.NEW_ENQUIRY;
                        const isUrgent = (em.priority || '').toLowerCase() === 'urgent';
                        const missingItems = [];
                        if (!ext.customer_name) missingItems.push('Customer');
                        if (!ext.contact_email) missingItems.push('Email');
                        if (!ext.vessel_name) missingItems.push('Vessel');
                        if (!ext.imo && !['CREDIT_TERMS_ENQUIRY', 'CONTRACT_ENQUIRY', 'INVOICE_BDN_ENQUIRY', 'DELIVERY_SCHEDULE'].includes(em.email_category)) missingItems.push('IMO');
                        if (!ext.port && em.email_category !== 'CREDIT_TERMS_ENQUIRY') missingItems.push('Port');
                        if ((!ext.min_qty || !ext.max_qty) && ['NEW_ENQUIRY', 'AVAILABILITY_ENQUIRY', 'QUANTITY_AMENDMENT'].includes(em.email_category || 'NEW_ENQUIRY')) missingItems.push('Qty');
                        const isEmailUnread = !readItems[`e:${em.id}`];
                        const linkedEnq = em.linked_enquiry_id
                          ? enquiries.find((item) => item.id === em.linked_enquiry_id)
                          : null;
                        const isReviseFlow = Boolean(linkedEnq && ['QUANTITY_AMENDMENT', 'ETA_AMENDMENT'].includes(em.email_category));
                        const isNonEnquiryReplyCat = ['AVAILABILITY_ENQUIRY', 'CREDIT_TERMS_ENQUIRY', 'DELIVERY_SCHEDULE', 'QUALITY_COMPLAINT', 'INVOICE_BDN_ENQUIRY'].includes(em.email_category);
                        return (
                          <div
                            key={em.id}
                            onDoubleClick={() => (isReviseFlow ? openEmailToReviseEnquiry(em, linkedEnq) : openEmailForEnquiry(em))}
                            className={`p-5 hover:bg-slate-50 flex items-center justify-between gap-4 cursor-pointer ${isEmailUnread ? 'bg-blue-50/20' : ''}`}
                          >
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-2 flex-wrap">
                                <span
                                  className={`px-2 py-0.5 text-[10px] font-bold rounded-full border ${
                                    isEmailUnread
                                      ? 'bg-blue-600 text-white border-blue-600'
                                      : 'bg-slate-100 text-slate-600 border-slate-200'
                                  }`}
                                >
                                  {isEmailUnread ? '● Unread' : '✓ Read'}
                                </span>
                                <span className={`text-sm text-slate-900 ${isEmailUnread ? 'font-bold' : 'font-semibold'}`}>{em.sender_name || em.sender_email}</span>
                                <span className="text-xs text-slate-500">&lt;{em.sender_email}&gt;</span>
                                <span className={`px-2 py-0.5 text-[11px] font-bold rounded border ${catMeta.cls}`}>
                                  {catMeta.label}
                                </span>
                                {isUrgent && (
                                  <span className="px-2 py-0.5 text-[11px] font-bold rounded bg-red-600 text-white">
                                    URGENT
                                  </span>
                                )}
                                {(em.attachment_names || '').toLowerCase().includes('.pdf') && (
                                  <span className="px-2 py-0.5 text-[11px] font-bold rounded bg-violet-50 text-violet-700 border border-violet-200">
                                    PDF attached · review
                                  </span>
                                )}
                                {fw.isForwarded && (
                                  <span
                                    className={`px-2 py-0.5 text-[11px] font-bold rounded border ${
                                      fw.byEmployee
                                        ? 'bg-amber-50 text-amber-800 border-amber-300'
                                        : 'bg-indigo-50 text-indigo-700 border-indigo-200'
                                    }`}
                                  >
                                    FW {fw.byEmployee ? `• Forwarded by ${fw.forwardedBy} (Trader Desk)` : '• Forwarded'}
                                  </span>
                                )}
                                {em.duplicate_of_id && (
                                  <span className="px-2 py-0.5 text-[11px] font-bold rounded bg-orange-100 text-orange-900 border border-orange-300">
                                    ⚠ Duplicate of {em.duplicate_of_id}
                                  </span>
                                )}
                                {linkedEnq && (
                                  <span className="px-2 py-0.5 text-[11px] font-bold rounded bg-amber-100 text-amber-900 border border-amber-300">
                                    Linked: {linkedEnq.id}
                                  </span>
                                )}
                                {!linkedEnq && missingItems.length > 0 && (
                                  <span className="px-2 py-0.5 text-[11px] font-semibold rounded bg-amber-50 text-amber-800 border border-amber-200">
                                    Missing: {missingItems.join(', ')}
                                  </span>
                                )}
                                <span className="text-[11px] text-slate-400">{formatLocalDateTime(em.received_at)}</span>
                              </div>
                              <div className="font-medium text-sm text-slate-800 mt-1">{em.subject}</div>
                              <div className="text-xs text-slate-500 truncate mt-1">{em.body}</div>
                            </div>
                            <div className="flex items-center gap-2 shrink-0 flex-wrap justify-end" onClick={(e) => e.stopPropagation()}>
                              <button
                                type="button"
                                onClick={() => toggleKeyRead(`e:${em.id}`)}
                                className="px-2.5 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold"
                                title={isEmailUnread ? 'Mark as read' : 'Mark as unread'}
                              >
                                {isEmailUnread ? 'Mark Read' : 'Mark Unread'}
                              </button>
                              {(isNonEnquiryReplyCat || (!linkedEnq && missingItems.length > 0) || em.email_category === 'CANCELLATION_REQUEST') && (
                                <button
                                  type="button"
                                  onClick={() => openEmailReplyModal(em, missingItems)}
                                  className="px-3 py-2 rounded-lg border border-blue-200 bg-blue-50 hover:bg-blue-100 text-blue-700 text-xs font-semibold"
                                >
                                  {missingItems.length > 0 && !isNonEnquiryReplyCat ? 'Clarify Missing' : 'Draft Reply'}
                                </button>
                              )}
                              {isReviseFlow ? (
                                <button
                                  type="button"
                                  onClick={() => openEmailToReviseEnquiry(em, linkedEnq)}
                                  className="px-3.5 py-2 rounded-lg text-xs font-semibold bg-amber-600 hover:bg-amber-700 text-white"
                                >
                                  Review &amp; Revise {linkedEnq.id} →
                                </button>
                              ) : linkedEnq ? (
                                <button
                                  type="button"
                                  onClick={() => openEnquiryDetails(linkedEnq)}
                                  className="px-3.5 py-2 rounded-lg text-xs font-semibold bg-emerald-700 hover:bg-emerald-800 text-white"
                                >
                                  Open {linkedEnq.id} →
                                </button>
                              ) : (
                                <button
                                  onClick={() => {
                                    openEmailForEnquiry(em);
                                    if (missingItems.length > 0) {
                                      navigateTab('new-enquiry');
                                    }
                                  }}
                                  className={`px-3.5 py-2 rounded-lg text-xs font-semibold ${
                                    missingItems.length > 0
                                      ? 'bg-amber-600 hover:bg-amber-700 text-white'
                                      : 'bg-slate-900 hover:bg-slate-800 text-white'
                                  }`}
                                >
                                  {missingItems.length > 0 ? 'Review' : 'Open & Extract'}
                                </button>
                              )}
                              <button
                                onClick={() => handleDismissEmail(em.id)}
                                className="p-2 rounded-lg border border-slate-200 text-slate-500 hover:text-red-600 hover:bg-red-50"
                                title="Ignore email"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                    );
                  })()}
                </div>
              )}
            </div>
          )}

          {/* EMAIL DETAIL & EXTRACTION */}
          {tab === 'email-detail' && selectedEmail && (
            <div className="max-w-5xl space-y-5">
              <button onClick={() => navigateTab('emails')} className="text-xs text-slate-600 hover:text-slate-900 flex items-center gap-1">
                <ArrowLeft className="w-3.5 h-3.5" /> Back to Inbox
              </button>
              <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-sm">
                <div className="flex items-center justify-between border-b border-slate-200 pb-4 gap-3 flex-wrap">
                  <div>
                    <div className="flex items-center gap-2 flex-wrap">
                      <h2 className="text-lg font-bold text-slate-900">{selectedEmail.subject}</h2>
                      {(() => {
                        const catMeta = EMAIL_CATEGORY_META[selectedEmail.email_category] || EMAIL_CATEGORY_META.NEW_ENQUIRY;
                        return (
                          <span className={`px-2 py-0.5 rounded text-[11px] font-bold border ${catMeta.cls}`}>
                            {catMeta.label}
                          </span>
                        );
                      })()}
                      {(selectedEmail.priority || '').toLowerCase() === 'urgent' && (
                        <span className="px-2 py-0.5 rounded text-[11px] font-bold bg-red-600 text-white">
                          URGENT
                        </span>
                      )}
                      {selectedEmail.duplicate_of_id && (
                        <span className="px-2 py-0.5 rounded text-[11px] font-bold bg-orange-100 text-orange-900 border border-orange-300">
                          ⚠ Duplicate of {selectedEmail.duplicate_of_id}
                        </span>
                      )}
                      {(() => {
                        const fw = getEmailForwardMeta(selectedEmail);
                        if (!fw.isForwarded) return null;
                        return (
                          <span
                            className={`px-2 py-0.5 rounded text-[11px] font-bold border ${
                              fw.byEmployee
                                ? 'bg-amber-50 text-amber-800 border-amber-300'
                                : 'bg-indigo-50 text-indigo-700 border-indigo-200'
                            }`}
                          >
                            FW {fw.byEmployee ? `• Forwarded by ${fw.forwardedBy} (Trader Desk)` : `• Forwarded by ${fw.forwardedBy}`}
                          </span>
                        );
                      })()}
                    </div>
                    <p className="text-xs text-slate-500 mt-1">
                      From: {selectedEmail.sender_name} &lt;{selectedEmail.sender_email}&gt; • {formatLocalDateTime(selectedEmail.received_at)}
                    </p>
                  </div>
                  <div className="flex items-center gap-2 flex-wrap">
                    {(() => {
                      const linkedEnq = selectedEmail.linked_enquiry_id
                        ? enquiries.find((item) => item.id === selectedEmail.linked_enquiry_id)
                        : null;
                      return linkedEnq ? (
                        <button
                          type="button"
                          onClick={() => openEmailToReviseEnquiry(selectedEmail, linkedEnq)}
                          className="px-4 py-2 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold"
                        >
                          Review &amp; Revise {linkedEnq.id} →
                        </button>
                      ) : null;
                    })()}
                    <button
                      type="button"
                      onClick={() => openEmailReplyModal(selectedEmail, selectedEmail.extracted?.missing_fields || [])}
                      className="px-4 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-xs font-semibold"
                    >
                      Draft &amp; Send Reply
                    </button>
                    <button
                      onClick={() => navigateTab('new-enquiry')}
                      className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold"
                    >
                      Proceed to New Sales Enquiry →
                    </button>
                  </div>
                </div>
                {selectedEmail.extracted?.action_hint && (
                  <div className="mt-4 p-3 rounded-xl bg-blue-50 border border-blue-200 text-xs text-blue-950 flex flex-wrap items-center justify-between gap-2">
                    <span>
                      <strong>Recommended Action:</strong> {selectedEmail.extracted.action_hint}
                    </span>
                    {selectedEmail.extracted.missing_fields?.length > 0 && (
                      <span className="px-2 py-0.5 rounded bg-amber-100 text-amber-900 border border-amber-300 font-semibold">
                        Missing: {selectedEmail.extracted.missing_fields.join(', ')}
                      </span>
                    )}
                  </div>
                )}
                <pre className="mt-4 whitespace-pre-wrap font-sans text-sm text-slate-700 bg-slate-50 p-4 rounded-xl border border-slate-200">
                  {selectedEmail.body}
                </pre>
              </div>
            </div>
          )}

          {/* NEW SALES ENQUIRY FORM */}
          {tab === 'new-enquiry' && (
            <div className="max-w-6xl space-y-5 pb-24">
              {(() => {
                const sourceEmail =
                  selectedEmail || (form.source_email_id ? emails.find((em) => em.id === form.source_email_id) : null);
                const extractedFromMail = sourceEmail ? extractEnquiryFromEmail(sourceEmail, ports, customers) : null;
                const fw = sourceEmail ? getEmailForwardMeta(sourceEmail) : null;
                const editingSentRfqsCount = editingEnquiryId
                  ? rfqs.filter((r) => r.enquiry_id === editingEnquiryId && r.dispatch_status !== 'FAILED').length
                  : 0;
                const mailChecks = [
                  {
                    key: 'customer_name',
                    label: 'Customer Name',
                    required: true,
                    inMail: Boolean(extractedFromMail?.customer_name?.trim()),
                    filled: Boolean(form.customer_name.trim()),
                  },
                  {
                    key: 'contact_email',
                    label: 'Customer Email',
                    required: false,
                    inMail: Boolean(extractedFromMail?.contact_email?.trim()),
                    filled: Boolean(form.contact_email.trim()),
                  },
                  {
                    key: 'vessel_name',
                    label: 'Vessel Name',
                    required: false,
                    inMail: Boolean(extractedFromMail?.vessel_name?.trim()),
                    filled: Boolean(form.vessel_name.trim()),
                  },
                  {
                    key: 'imo',
                    label: 'IMO Number',
                    required: false,
                    inMail: Boolean(extractedFromMail?.imo?.trim()),
                    filled: Boolean(form.imo.trim()),
                  },
                  {
                    key: 'port',
                    label: 'Delivery Port',
                    required: true,
                    inMail: Boolean(extractedFromMail?.port?.trim()),
                    filled: Boolean(form.port.trim()),
                  },
                  {
                    key: 'fuel_grade',
                    label: 'Fuel Grade',
                    required: true,
                    inMail: Boolean(extractedFromMail?.fuel_grade?.trim()),
                    filled: Boolean(productRows[0]?.product),
                  },
                  {
                    key: 'quantity',
                    label: 'Quantity (Min/Max MT)',
                    required: true,
                    inMail: Boolean(extractedFromMail?.min_qty && extractedFromMail?.max_qty),
                    filled: Boolean(productRows[0]?.min_qty && productRows[0]?.max_qty),
                  },
                  {
                    key: 'eta',
                    label: 'ETA Window',
                    required: false,
                    inMail: false,
                    filled: Boolean(form.eta_from || form.eta_to),
                  },
                ];
                const missingFromMail = mailChecks.filter((c) => (sourceEmail ? !c.inMail && !c.filled : !c.filled));
                const stillMissingRequired = mailChecks.filter((c) => c.required && !c.filled);
                const capturedList = mailChecks.filter((c) => c.filled);

                return (
                  <div className="space-y-3">
                    {editingEnquiryId && editingSentRfqsCount > 0 && (
                      <div className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-xs text-amber-950 flex flex-wrap items-center justify-between gap-3">
                        <div className="space-y-1">
                          <div className="font-bold flex items-center gap-1.5">
                            <AlertCircle className="w-4 h-4 text-amber-600 shrink-0" />
                            Revising {editingEnquiryId} — {editingSentRfqsCount} RFQ(s) Already Sent
                          </div>
                          <div>
                            Review and record the updated requirement below. If quantities or fuel grades change, previously sent RFQs will be flagged so you can send revised RFQs to suppliers.
                          </div>
                        </div>
                        {sourceEmail && extractedFromMail && Array.isArray(extractedFromMail.product_lines) && extractedFromMail.product_lines.length > 0 && (
                          <button
                            type="button"
                            onClick={() => {
                              setProductRows(
                                extractedFromMail.product_lines.map((pl, idx) => ({
                                  id: Date.now() + idx,
                                  product: pl.product || 'VLSFO',
                                  spec: pl.spec || DEFAULT_GRADE_SPECS[pl.product] || 'ISO 8217:2017',
                                  min_qty: pl.min_qty ?? '',
                                  max_qty: pl.max_qty ?? '',
                                  uom: pl.uom || 'MT',
                                  remarks: pl.remarks || '',
                                }))
                              );
                              notify('Applied extracted grade & quantity from customer email — review before saving.');
                            }}
                            className="px-3 py-1.5 rounded-lg bg-amber-700 hover:bg-amber-800 text-white font-semibold shrink-0"
                          >
                            Apply Extracted Quantities ({extractedFromMail.product_lines.map((p) => `${p.product} ${p.min_qty || '?'}-${p.max_qty || '?'} MT`).join(', ')})
                          </button>
                        )}
                      </div>
                    )}
                    <div
                      className={`rounded-xl border p-5 shadow-xs space-y-3 ${
                        missingFromMail.length > 0
                          ? 'bg-amber-50/70 border-amber-200'
                          : 'bg-emerald-50/70 border-emerald-200'
                      }`}
                    >
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="flex items-center gap-2 flex-wrap">
                        {missingFromMail.length > 0 ? (
                          <AlertCircle className="w-4 h-4 text-amber-600 shrink-0" />
                        ) : (
                          <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                        )}
                        <h3 className="text-sm font-bold text-slate-900">
                          {sourceEmail ? 'Mail Extraction & Missing Info Check' : 'Enquiry Completeness Check'}
                        </h3>
                        {fw?.isForwarded && (
                          <span
                            className={`px-2 py-0.5 rounded text-[11px] font-bold border ${
                              fw.byEmployee
                                ? 'bg-amber-100 text-amber-900 border-amber-300'
                                : 'bg-indigo-50 text-indigo-700 border-indigo-200'
                            }`}
                          >
                            FW {fw.byEmployee ? `• Forwarded by ${fw.forwardedBy} (Trader Desk)` : `• Forwarded by ${fw.forwardedBy}`}
                          </span>
                        )}
                      </div>
                      {sourceEmail && (
                        <button
                          type="button"
                          onClick={() => setShowSourceEmailInForm((v) => !v)}
                          className="px-3 py-1 rounded-lg bg-white border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                        >
                          {showSourceEmailInForm ? 'Hide Source Mail' : 'View Source Mail'}
                        </button>
                      )}
                    </div>

                    {missingFromMail.length > 0 ? (
                      <div className="space-y-1.5">
                        <div className="text-xs font-semibold text-amber-900">
                          {sourceEmail ? 'Missing in Mail (please verify or enter manually):' : 'Fields still empty:'}
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {missingFromMail.map((item) => (
                            <span
                              key={item.key}
                              className={`px-2.5 py-1 rounded-full text-[11px] font-semibold border ${
                                item.required
                                  ? 'bg-red-50 text-red-700 border-red-200'
                                  : 'bg-white text-amber-800 border-amber-300'
                              }`}
                            >
                              {item.label}{item.required ? ' *' : ''}
                            </span>
                          ))}
                        </div>
                      </div>
                    ) : (
                      <div className="text-xs font-semibold text-emerald-800">
                        All key bunker enquiry details are filled and ready.
                      </div>
                    )}

                    {capturedList.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                        <span className="font-semibold text-slate-600 mr-1">
                          {sourceEmail ? 'Captured / Filled:' : 'Filled:'}
                        </span>
                        {capturedList.map((item) => (
                          <span
                            key={item.key}
                            className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 border border-emerald-200 font-medium"
                          >
                            ✓ {item.label}
                          </span>
                        ))}
                        {stillMissingRequired.length > 0 && (
                          <span className="ml-2 text-red-700 font-semibold">
                            ({stillMissingRequired.length} mandatory * field{stillMissingRequired.length === 1 ? '' : 's'} remaining)
                          </span>
                        )}
                      </div>
                    )}

                    {sourceEmail && showSourceEmailInForm && (
                      <div className="bg-white rounded-lg border border-slate-200 p-3 text-xs space-y-1">
                        <div className="font-semibold text-slate-800">
                          Subject: {sourceEmail.subject} • From: {sourceEmail.sender_name} &lt;{sourceEmail.sender_email}&gt;
                        </div>
                        <pre className="whitespace-pre-wrap font-sans text-slate-600 max-h-48 overflow-y-auto pt-1 border-t border-slate-100">
                          {sourceEmail.body}
                        </pre>
                      </div>
                    )}
                  </div>
                  </div>
                );
              })()}

              {/* Vessel Info */}
              <div className="bg-white rounded-xl border border-slate-200 p-6">
                <div className="flex items-center gap-2 mb-4">
                  <Ship className="w-4 h-4 text-blue-600" />
                  <h3 className="font-semibold text-slate-900">A. Vessel Info</h3>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Vessel Lookup (Name or IMO)</label>
                    <input
                      list="vessel-list"
                      value={form.vessel_name}
                      onChange={(e) => {
                        const val = e.target.value;
                        const found = vessels.find((v) => v.name.toLowerCase() === val.toLowerCase() || v.imo === val);
                        setForm((prev) => ({
                          ...prev,
                          vessel_name: found ? found.name : val,
                          imo: found ? found.imo : prev.imo,
                        }));
                      }}
                      placeholder="IMO number or vessel name"
                      className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm"
                    />
                    <datalist id="vessel-list">
                      {vessels.map((v) => (
                        <option key={v.imo} value={v.name}>{`${v.name} (IMO ${v.imo})`}</option>
                      ))}
                    </datalist>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">IMO Number</label>
                    <input
                      value={form.imo}
                      onChange={(e) => setForm({ ...form, imo: e.target.value })}
                      placeholder="7-digit IMO"
                      className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm"
                    />
                  </div>
                </div>

                {matchedVessel && (
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mt-4 pt-4 border-t border-slate-100">
                    {[
                      ['Vessel Name', matchedVessel.name],
                      ['IMO (Demo)', matchedVessel.imo],
                      ['Call Sign', matchedVessel.callSign],
                      ['GRT', matchedVessel.grt],
                      ['Flag', matchedVessel.flag],
                      ['Vessel Type', matchedVessel.type],
                      ['Registered Owner', matchedVessel.owner],
                      ['ISM Manager', matchedVessel.manager],
                    ].map(([k, v]) => (
                      <div key={k} className="bg-slate-50 rounded-lg p-3 border border-slate-200">
                        <div className="text-[11px] text-slate-500">{k}</div>
                        <div className="text-xs font-semibold text-slate-900 mt-0.5">{v}</div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Customer */}
              <div className="bg-white rounded-xl border border-slate-200 p-6">
                <div className="flex items-center justify-between gap-2 mb-4">
                  <div className="flex items-center gap-2">
                    <Building2 className="w-4 h-4 text-blue-600" />
                    <h3 className="font-semibold text-slate-900">B. Customer</h3>
                  </div>
                  <button
                    type="button"
                    onClick={() => navigateTab('customers')}
                    className="text-xs font-semibold text-blue-600 hover:underline"
                  >
                    + Create / Manage Customers
                  </button>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Customer <span className="text-red-600">*</span></label>
                    <input
                      list="customer-list"
                      value={form.customer_name}
                      onChange={(e) => {
                        const val = e.target.value;
                        const found = customers.find((c) => c.name.toLowerCase() === val.toLowerCase());
                        setForm((prev) => ({
                          ...prev,
                          customer_name: val,
                          contact_name: found ? found.contact : prev.contact_name,
                          contact_email: found ? found.email : prev.contact_email,
                          payment_term: found ? found.term : prev.payment_term,
                        }));
                      }}
                      aria-invalid={createEnquiryAttempted && createEnquiryErrors.customer_name}
                      className={`w-full border rounded-lg px-3 py-2 text-sm ${
                        createEnquiryAttempted && createEnquiryErrors.customer_name
                          ? 'border-red-500 ring-2 ring-red-100 bg-red-50/40'
                          : 'border-slate-300'
                      }`}
                    />
                    {createEnquiryAttempted && createEnquiryErrors.customer_name && (
                      <p className="mt-1 text-[11px] text-red-600">Customer is required.</p>
                    )}
                    <datalist id="customer-list">
                      {customers.map((c) => (
                        <option key={c.name} value={c.name} />
                      ))}
                    </datalist>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Contact Name</label>
                    <input
                      value={form.contact_name}
                      onChange={(e) => setForm({ ...form, contact_name: e.target.value })}
                      className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Contact Email</label>
                    <input
                      value={form.contact_email}
                      onChange={(e) => setForm({ ...form, contact_email: e.target.value })}
                      className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Inquiry Date <span className="text-red-600">*</span></label>
                    <input
                      type="date"
                      value={form.inquiry_date}
                      onChange={(e) => setForm({ ...form, inquiry_date: e.target.value })}
                      aria-invalid={createEnquiryAttempted && createEnquiryErrors.inquiry_date}
                      className={`w-full border rounded-lg px-3 py-2 text-sm ${
                        createEnquiryAttempted && createEnquiryErrors.inquiry_date
                          ? 'border-red-500 ring-2 ring-red-100 bg-red-50/40'
                          : 'border-slate-300'
                      }`}
                    />
                    {createEnquiryAttempted && createEnquiryErrors.inquiry_date && (
                      <p className="mt-1 text-[11px] text-red-600">Inquiry date is required.</p>
                    )}
                  </div>
                </div>
              </div>

              {/* Delivery Requirements */}
              <div className="bg-white rounded-xl border border-slate-200 p-6">
                <div className="flex items-center gap-2 mb-4">
                  <MapPin className="w-4 h-4 text-blue-600" />
                  <h3 className="font-semibold text-slate-900">C. Delivery Requirements</h3>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Port(s) <span className="text-red-600">*</span>
                      <span className="ml-1 text-[10px] font-normal text-slate-500">(comma-separated for multi-port)</span>
                    </label>
                    <input
                      list="port-list"
                      value={form.port}
                      onChange={(e) => setForm({ ...form, port: e.target.value })}
                      placeholder="e.g. Singapore or Singapore, Fujairah"
                      aria-invalid={createEnquiryAttempted && createEnquiryErrors.port}
                      className={`w-full border rounded-lg px-3 py-2 text-sm ${
                        createEnquiryAttempted && createEnquiryErrors.port
                          ? 'border-red-500 ring-2 ring-red-100 bg-red-50/40'
                          : 'border-slate-300'
                      }`}
                    />
                    {createEnquiryAttempted && createEnquiryErrors.port && (
                      <p className="mt-1 text-[11px] text-red-600">Port is required.</p>
                    )}
                    <datalist id="port-list">
                      {ports.map((p) => (
                        <option key={p} value={p} />
                      ))}
                    </datalist>
                    {ports.length > 0 && (
                      <div className="space-y-1.5 mt-2">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <button
                            type="button"
                            onClick={() => setForm({ ...form, port: ports.join(', ') })}
                            className="px-2 py-0.5 rounded bg-indigo-50 hover:bg-indigo-100 text-indigo-800 border border-indigo-200 text-[10px] font-bold"
                          >
                            Select All Ports ({ports.length})
                          </button>
                          {form.port && (
                            <button
                              type="button"
                              onClick={() => setForm({ ...form, port: '' })}
                              className="px-2 py-0.5 rounded bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-200 text-[10px] font-semibold"
                            >
                              Clear
                            </button>
                          )}
                        </div>
                        <div className="flex flex-wrap gap-1 max-h-24 overflow-y-auto">
                          {ports.map((pName) => {
                            const curPorts = splitCsvTokens(form.port);
                            const isSelected = curPorts.some((x) => x.toLowerCase() === pName.toLowerCase());
                            return (
                              <button
                                key={pName}
                                type="button"
                                onClick={() => {
                                  const nextPorts = isSelected
                                    ? curPorts.filter((x) => x.toLowerCase() !== pName.toLowerCase())
                                    : [...curPorts, pName];
                                  setForm({ ...form, port: nextPorts.join(', ') });
                                }}
                                className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border transition ${
                                  isSelected
                                    ? 'bg-blue-600 text-white border-blue-600'
                                    : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100'
                                }`}
                              >
                                {isSelected ? '✓ ' : '+ '}{pName}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}
                    {splitCsvTokens(form.port).length > 1 && (
                      <p className="mt-1 text-[11px] font-medium text-indigo-700">
                        Multi-port enquiry ({splitCsvTokens(form.port).length} ports): separate per-port RFQs can be sent and compared.
                      </p>
                    )}
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Delivery Location</label>
                    <input
                      value={form.delivery_location}
                      onChange={(e) => setForm({ ...form, delivery_location: e.target.value })}
                      placeholder="e.g. OPL / Eastern Anchorage"
                      className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Delivery Type</label>
                    <select
                      value={form.delivery_type}
                      onChange={(e) => setForm({ ...form, delivery_type: e.target.value })}
                      className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm bg-white"
                    >
                      <option>Barge</option>
                      <option>Ex-Pipe</option>
                      <option>Truck</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">ETA From</label>
                    <input
                      type="datetime-local"
                      value={form.eta_from}
                      onChange={(e) => setForm({ ...form, eta_from: e.target.value })}
                      className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">ETA To</label>
                    <input
                      type="datetime-local"
                      value={form.eta_to}
                      onChange={(e) => setForm({ ...form, eta_to: e.target.value })}
                      className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">ETD</label>
                    <input
                      type="datetime-local"
                      value={form.etd}
                      onChange={(e) => setForm({ ...form, etd: e.target.value })}
                      className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm"
                    />
                  </div>
                </div>
              </div>

              {/* Products & Quantities */}
              <div className="bg-white rounded-xl border border-slate-200 p-6">
                <div className="flex items-center justify-between mb-4">
                  <div>
                    <div className="flex items-center gap-2">
                      <Fuel className="w-4 h-4 text-blue-600" />
                      <h3 className="font-semibold text-slate-900">D. Products & Quantities</h3>
                    </div>
                    <p className="text-xs text-slate-500">Grades, specification and the min/max quantity tolerance.</p>
                  </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          const allOpts = getAllFuelGradeOptions(productRows.map((r) => r.product));
                          const used = new Set(productRows.map((r) => (r.product || '').toUpperCase()));
                          const nextGrade = allOpts.find((g) => !used.has(g.toUpperCase())) || 'MGO';
                          setProductRows([
                            ...productRows,
                            {
                              id: Date.now() + productRows.length,
                              product: nextGrade,
                              spec: DEFAULT_GRADE_SPECS[nextGrade] || 'ISO 8217:2017',
                              min_qty: '',
                              max_qty: '',
                              uom: 'MT',
                              remarks: '',
                            },
                          ]);
                        }}
                        className="px-3 py-1.5 rounded-lg border border-slate-300 text-xs font-medium hover:bg-slate-50"
                      >
                        + Add Line
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setProductRows([
                            ...productRows,
                            {
                              id: Date.now() + productRows.length,
                              product: '',
                              isCustom: true,
                              spec: '',
                              min_qty: '',
                              max_qty: '',
                              uom: 'MT',
                              remarks: '',
                            },
                          ]);
                        }}
                        className="px-3 py-1.5 rounded-lg border border-dashed border-indigo-300 bg-indigo-50/70 text-indigo-800 text-xs font-medium hover:bg-indigo-100"
                      >
                        + New Fuel (Optional)
                      </button>
                    </div>
                  </div>

                  <table className="w-full text-sm text-left">
                    <thead className="bg-slate-50 text-xs text-slate-500 border-b border-slate-200">
                      <tr>
                        <th className="p-2">#</th>
                        <th className="p-2">Product *</th>
                        <th className="p-2">Specification</th>
                        <th className="p-2">Min Qty *</th>
                        <th className="p-2">Max Qty *</th>
                        <th className="p-2">UOM</th>
                        <th className="p-2">Remarks</th>
                        <th className="p-2"></th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {productRows.map((row, idx) => {
                        const gradeOptions = getAllFuelGradeOptions([row.product]);
                        const showCustomInput = Boolean(row.isCustom) || (row.product && !gradeOptions.some((g) => g.toUpperCase() === row.product.toUpperCase()));
                        return (
                        <tr key={row.id}>
                          <td className="p-2 text-xs text-slate-500">{idx + 1}</td>
                          <td className="p-2">
                            {showCustomInput ? (
                              <div className="flex items-center gap-1">
                                <input
                                  type="text"
                                  value={row.product}
                                  placeholder="e.g. Methanol, B50"
                                  onChange={(e) => {
                                    const copy = [...productRows];
                                    copy[idx].product = e.target.value;
                                    copy[idx].isCustom = true;
                                    setProductRows(copy);
                                  }}
                                  aria-invalid={createEnquiryAttempted && createEnquiryErrors.productRows[idx]?.product}
                                  className={`w-36 border rounded px-2 py-1.5 text-sm bg-white ${
                                    createEnquiryAttempted && createEnquiryErrors.productRows[idx]?.product
                                      ? 'border-red-500 ring-2 ring-red-100'
                                      : 'border-indigo-400'
                                  }`}
                                />
                                <button
                                  type="button"
                                  title="Back to preset fuel list"
                                  onClick={() => {
                                    const copy = [...productRows];
                                    copy[idx].isCustom = false;
                                    if (!copy[idx].product?.trim()) {
                                      copy[idx].product = 'VLSFO';
                                      copy[idx].spec = DEFAULT_GRADE_SPECS.VLSFO;
                                    }
                                    setProductRows(copy);
                                  }}
                                  className="px-1.5 py-1 rounded border border-slate-300 text-[11px] text-slate-500 hover:bg-slate-100"
                                >
                                  List
                                </button>
                              </div>
                            ) : (
                              <select
                                value={row.product}
                                onChange={(e) => {
                                  const nextProd = e.target.value;
                                  const copy = [...productRows];
                                  if (nextProd === '__CUSTOM__') {
                                    copy[idx].isCustom = true;
                                    copy[idx].product = '';
                                    copy[idx].spec = '';
                                    setProductRows(copy);
                                    return;
                                  }
                                  const prevSpec = copy[idx].spec;
                                  const isDefaultSpec = !prevSpec || prevSpec === 'ISO 8217:2017' || Object.values(DEFAULT_GRADE_SPECS).includes(prevSpec) || prevSpec === 'DMA 0.10% S';
                                  copy[idx].isCustom = false;
                                  copy[idx].product = nextProd;
                                  if (isDefaultSpec && DEFAULT_GRADE_SPECS[nextProd]) {
                                    copy[idx].spec = DEFAULT_GRADE_SPECS[nextProd];
                                  }
                                  setProductRows(copy);
                                }}
                                aria-invalid={createEnquiryAttempted && createEnquiryErrors.productRows[idx]?.product}
                                className={`border rounded px-2 py-1.5 text-sm bg-white ${
                                  createEnquiryAttempted && createEnquiryErrors.productRows[idx]?.product
                                    ? 'border-red-500 ring-2 ring-red-100'
                                    : 'border-slate-300'
                                }`}
                              >
                                {gradeOptions.map((g) => (
                                  <option key={g} value={g}>{g}</option>
                                ))}
                                <option value="__CUSTOM__">+ New Fuel (Optional)...</option>
                              </select>
                            )}
                          </td>
                        <td className="p-2">
                          <input
                            value={row.spec}
                            onChange={(e) => {
                              const copy = [...productRows];
                              copy[idx].spec = e.target.value;
                              setProductRows(copy);
                            }}
                            className="w-full border border-slate-300 rounded px-2 py-1.5 text-sm"
                          />
                        </td>
                        <td className="p-2">
                          <input
                            type="number"
                            value={row.min_qty}
                            onChange={(e) => {
                              const copy = [...productRows];
                              copy[idx].min_qty = e.target.value;
                              setProductRows(copy);
                            }}
                            aria-invalid={createEnquiryAttempted && createEnquiryErrors.productRows[idx]?.min_qty}
                            className={`w-24 border rounded px-2 py-1.5 text-sm ${
                              createEnquiryAttempted && createEnquiryErrors.productRows[idx]?.min_qty
                                ? 'border-red-500 ring-2 ring-red-100 bg-red-50/40'
                                : 'border-slate-300'
                            }`}
                          />
                          {createEnquiryAttempted && createEnquiryErrors.productRows[idx]?.min_qty && (
                            <p className="mt-1 text-[10px] text-red-600">Must be greater than 0.</p>
                          )}
                        </td>
                        <td className="p-2">
                          <input
                            type="number"
                            value={row.max_qty}
                            onChange={(e) => {
                              const copy = [...productRows];
                              copy[idx].max_qty = e.target.value;
                              setProductRows(copy);
                            }}
                            aria-invalid={createEnquiryAttempted && createEnquiryErrors.productRows[idx]?.max_qty}
                            className={`w-24 border rounded px-2 py-1.5 text-sm ${
                              createEnquiryAttempted && createEnquiryErrors.productRows[idx]?.max_qty
                                ? 'border-red-500 ring-2 ring-red-100 bg-red-50/40'
                                : 'border-slate-300'
                            }`}
                          />
                          {createEnquiryAttempted && createEnquiryErrors.productRows[idx]?.max_qty && (
                            <p className="mt-1 text-[10px] text-red-600">Must be ≥ min qty and greater than 0.</p>
                          )}
                        </td>
                        <td className="p-2 text-xs font-medium">MT</td>
                        <td className="p-2">
                          <input
                            value={row.remarks}
                            onChange={(e) => {
                              const copy = [...productRows];
                              copy[idx].remarks = e.target.value;
                              setProductRows(copy);
                            }}
                            className="w-full border border-slate-300 rounded px-2 py-1.5 text-sm"
                          />
                        </td>
                        <td className="p-2">
                          {productRows.length > 1 && (
                            <button
                              onClick={() => setProductRows(productRows.filter((_, i) => i !== idx))}
                              className="text-red-500 hover:text-red-700"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          )}
                        </td>
                      </tr>
                        );
                      })}
                    </tbody>
                  </table>
              </div>

              {/* Remarks & Commercial Terms */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                <div className="bg-white rounded-xl border border-slate-200 p-6 space-y-3">
                  <div>
                    <h3 className="font-semibold text-slate-900 mb-2">E. Internal Remarks</h3>
                    <textarea
                      rows={3}
                      value={form.remarks}
                      onChange={(e) => setForm({ ...form, remarks: e.target.value })}
                      placeholder="Internal desk notes..."
                      className="w-full border border-slate-300 rounded-lg p-3 text-sm"
                    />
                  </div>
                  {editingEnquiryId && (
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">Revision Note (Reason for Update)</label>
                      <input
                        value={form.revision_note || ''}
                        onChange={(e) => setForm({ ...form, revision_note: e.target.value })}
                        placeholder="e.g. Customer increased VLSFO quantity from 500 MT to 800 MT"
                        className="w-full border border-slate-300 rounded-lg px-3 py-2 text-xs"
                      />
                    </div>
                  )}
                </div>
                <div className="bg-white rounded-xl border border-slate-200 p-6">
                  <h3 className="font-semibold text-slate-900 mb-3">F. Commercial Terms</h3>
                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">Currency <span className="text-red-600">*</span></label>
                      <select
                        value={form.currency}
                        onChange={(e) => setForm({ ...form, currency: e.target.value })}
                        aria-invalid={createEnquiryAttempted && createEnquiryErrors.currency}
                        className={`w-full border rounded-lg px-3 py-2 text-sm bg-white ${
                          createEnquiryAttempted && createEnquiryErrors.currency
                            ? 'border-red-500 ring-2 ring-red-100 bg-red-50/40'
                            : 'border-slate-300'
                        }`}
                      >
                        <option>USD</option>
                        <option>EUR</option>
                        <option>SGD</option>
                        <option>INR</option>
                        <option>AED</option>
                      </select>
                      {createEnquiryAttempted && createEnquiryErrors.currency && (
                        <p className="mt-1 text-[11px] text-red-600">Currency is required.</p>
                      )}
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">Payment Term</label>
                      <select
                        value={form.payment_term}
                        onChange={(e) => setForm({ ...form, payment_term: e.target.value })}
                        className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm bg-white"
                      >
                        <option>Advance Payment</option>
                        <option>Cash Before Delivery</option>
                        <option>7 Days</option>
                        <option>15 Days</option>
                        <option>30 Days</option>
                        <option>45 Days</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">Priority</label>
                      <select
                        value={form.priority || 'Normal'}
                        onChange={(e) => setForm({ ...form, priority: e.target.value })}
                        className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm bg-white"
                      >
                        <option value="Normal">Normal</option>
                        <option value="Urgent">Urgent / High Priority</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">Enquiry Type</label>
                      <input
                        value={form.enquiry_type || 'New Bunker Enquiry'}
                        onChange={(e) => setForm({ ...form, enquiry_type: e.target.value })}
                        className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm"
                      />
                    </div>
                  </div>
                </div>
              </div>

              {/* Sticky Bottom Action Bar */}
              <div className="fixed bottom-0 left-64 right-0 bg-white border-t border-slate-200 px-8 py-3.5 flex items-center justify-end gap-3 z-10">
                <button
                  onClick={() => (editingEnquiryId ? openEnquiryDetails(selectedEnquiry) : navigateTab('dashboard'))}
                  className="px-4 py-2 rounded-lg border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                >
                  {editingEnquiryId ? 'BACK TO ENQUIRY' : 'CANCEL'}
                </button>
                <button
                  onClick={handleSaveDraft}
                  className="px-4 py-2 rounded-lg border border-slate-800 text-xs font-semibold text-slate-900 hover:bg-slate-100"
                >
                  SAVE AS DRAFT
                </button>
                <button
                  onClick={handleCreateEnquiry}
                  className="px-5 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold"
                >
                  {editingEnquiryId ? 'SAVE ENQUIRY CHANGES' : 'CREATE ENQUIRY'}
                </button>
              </div>
            </div>
          )}

          {/* ALL ENQUIRIES */}
          {tab === 'enquiries' && (
            <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden max-w-6xl shadow-sm">
              <div className="px-6 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="font-semibold text-slate-900">
                    Sales Enquiries{newEnquiriesCount > 0 ? ` (${newEnquiriesCount} New)` : ''}
                  </h2>
                  <p className="text-xs text-slate-500">Click any enquiry row to open full details & quote comparison</p>
                </div>
                <div className="flex items-center gap-2">
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      value={enquirySearch}
                      onChange={(e) => setEnquirySearch(e.target.value)}
                      placeholder="Search ID, customer, vessel, port..."
                      className="pl-8 pr-3 py-1.5 text-xs border border-slate-300 rounded-lg w-56"
                    />
                  </div>
                  <button
                    onClick={startFreshEnquiry}
                    className="px-3.5 py-1.5 rounded-lg bg-slate-900 text-white text-xs font-medium hover:bg-slate-800"
                  >
                    + Create Enquiry
                  </button>
                </div>
              </div>
              {filteredEnquiries.length === 0 ? (
                <div className="p-10 text-center text-sm text-slate-500">No enquiries found.</div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm text-left">
                    <thead className="bg-slate-50 text-xs uppercase text-slate-500 border-b border-slate-200">
                      <tr>
                        <th className="px-4 py-3 whitespace-nowrap">Enquiry ID</th>
                        <th className="px-4 py-3 whitespace-nowrap">Stage</th>
                        <th className="px-4 py-3 whitespace-nowrap">Customer</th>
                        <th className="px-4 py-3 whitespace-nowrap">Vessel &amp; Port</th>
                        <th className="px-4 py-3 whitespace-nowrap">Grade &amp; Qty</th>
                        <th className="px-4 py-3 whitespace-nowrap">Supplier Cost / MT</th>
                        <th className="px-4 py-3 whitespace-nowrap">Margin / MT</th>
                        <th className="px-4 py-3 whitespace-nowrap">Offer Price / MT</th>
                        <th className="px-4 py-3 whitespace-nowrap">Created (Local)</th>
                        <th className="px-4 py-3 whitespace-nowrap text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {filteredEnquiries.map((enq) => {
                        const stage = getEnquiryStage(enq);
                        const acceptedQuotesForEnq = getAcceptedQuotesForEnquiry(enq.id);
                        const lowestReplyGroups = groupQuotesByGrade(getSortedQuotesForReference(enq.id)).filter((g) => g.lowestQuote);
                        const marginMt =
                          enq.cost_price_mt != null &&
                          enq.selling_price_mt != null &&
                          (enq.offer_sent_at || Number(enq.selling_price_mt) !== Number(enq.cost_price_mt))
                            ? Number((Number(enq.selling_price_mt) - Number(enq.cost_price_mt)).toFixed(2))
                            : null;
                        return (
                          <tr
                            key={enq.id}
                            onClick={() => openEnquiryDetails(enq)}
                            className="hover:bg-blue-50/50 cursor-pointer transition align-top"
                          >
                            <td className="px-4 py-3.5 font-bold text-blue-600 whitespace-nowrap">
                              <span>{enq.id}</span>
                              {Number(enq.revision || 1) > 1 && (
                                <span className="ml-1.5 px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 border border-indigo-200 text-[10px] font-bold">
                                  Rev {enq.revision}
                                </span>
                              )}
                              {(enq.priority || '').toLowerCase() === 'urgent' && (
                                <span className="ml-1.5 px-1.5 py-0.5 rounded bg-red-600 text-white text-[10px] font-bold">
                                  URGENT
                                </span>
                              )}
                            </td>
                            <td className="px-4 py-3.5" onClick={(e) => e.stopPropagation()}>
                              <span className={`inline-block px-2.5 py-0.5 rounded-full text-[11px] font-semibold border whitespace-nowrap ${stage.cls}`}>
                                {stage.label}
                              </span>
                              {(stage.kind === 'CONFIRMED' || enq.confirmation_note) && (
                                <div className="mt-1">
                                  <button
                                    type="button"
                                    onClick={() => openCustomerEmailModal(enq)}
                                    className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 hover:text-emerald-900 hover:underline text-left whitespace-nowrap"
                                    title={enq.confirmation_note || 'View customer reply email'}
                                  >
                                    <Mail className="w-3 h-3 shrink-0" />
                                    <span>Customer Reply Email</span>
                                  </button>
                                </div>
                              )}
                            </td>
                            <td className="px-4 py-3.5 font-medium text-slate-900 whitespace-nowrap">
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  openCustomerEmailModal(enq);
                                }}
                                className="text-left font-semibold text-blue-700 hover:text-blue-900 hover:underline inline-flex items-center gap-1"
                                title="View customer enquiry / offer email"
                              >
                                <Mail className="w-3 h-3 shrink-0" />
                                <span>{enq.customer_name}</span>
                              </button>
                            </td>
                            <td className="px-4 py-3.5 whitespace-nowrap">
                              <div className="font-medium text-slate-900">{enq.vessel_name || 'TBN'}</div>
                              <div className="text-xs text-slate-500">{enq.port}</div>
                            </td>
                            <td className="px-4 py-3.5">{renderEnquiryGradesPills(enq)}</td>
                            <td className="px-4 py-3.5 font-semibold text-emerald-700 whitespace-nowrap">
                              {acceptedQuotesForEnq.length > 0 ? (
                                <div className="space-y-1">
                                  {acceptedQuotesForEnq.map((aq) => (
                                    <div key={aq.id} className="text-xs">
                                      <span className="font-bold text-slate-700 mr-1">{normalizeQuoteGrade(aq)}:</span>
                                      {aq.currency} {Number(aq.quoted_price_mt).toFixed(2)}/MT{' '}
                                      {(aq.currency || 'USD').toUpperCase() !== (enq.currency || 'USD').toUpperCase() && (
                                        <span className="text-[10px] text-slate-500">
                                          (≈ {enq.currency} {convertCurrency(aq.quoted_price_mt, aq.currency, enq.currency).toFixed(2)}/MT){' '}
                                        </span>
                                      )}
                                      <button
                                        type="button"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          openSupplierEmailModal(aq.supplier_name, aq.supplier_email, aq.rfq_id, aq);
                                        }}
                                        className="text-blue-700 hover:underline font-medium"
                                        title="View RFQ sent & supplier reply email"
                                      >
                                        ({aq.supplier_name})
                                      </button>
                                    </div>
                                  ))}
                                </div>
                              ) : enq.cost_price_mt ? (
                                <span>
                                  <span className="font-bold text-slate-700 mr-1">{(enq.fuel_grade || 'VLSFO').split(',')[0].trim()}:</span>
                                  {enq.currency} {enq.cost_price_mt}/MT{' '}
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      openSupplierEmailModal(enq.winning_supplier || 'Supplier', '', null, null);
                                    }}
                                    className="text-blue-700 hover:underline font-medium"
                                  >
                                    ({enq.winning_supplier})
                                  </button>
                                </span>
                              ) : lowestReplyGroups.length > 0 ? (
                                <div className="space-y-1">
                                  {lowestReplyGroups.map((grp) => (
                                    <div key={grp.grade} className="text-xs text-cyan-800">
                                      Best {grp.grade}: {grp.lowestQuote.currency} {Number(grp.lowestQuote.quoted_price_mt).toFixed(2)}/MT{' '}
                                      <button
                                        type="button"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          openSupplierEmailModal(grp.lowestQuote.supplier_name, grp.lowestQuote.supplier_email, grp.lowestQuote.rfq_id, grp.lowestQuote);
                                        }}
                                        className="text-blue-700 hover:underline font-medium"
                                        title="View RFQ sent & supplier reply email"
                                      >
                                        ({grp.lowestQuote.supplier_name})
                                      </button>
                                    </div>
                                  ))}
                                </div>
                              ) : '—'}
                            </td>
                            <td className="px-4 py-3.5 font-semibold text-blue-700 whitespace-nowrap">
                              {acceptedQuotesForEnq.length > 1 ? (
                                <div className="space-y-1 text-xs">
                                  {acceptedQuotesForEnq.map((aq) => {
                                    const m = aq.margin_per_mt != null ? Number(aq.margin_per_mt) : 0;
                                    const convertedCost = convertCurrency(aq.quoted_price_mt, aq.currency, enq.currency);
                                    const showM = enq.offer_sent_at || (aq.selling_price_mt != null && Number(aq.selling_price_mt) !== convertedCost);
                                    return (
                                      <div key={aq.id}>
                                        {normalizeQuoteGrade(aq)}: {showM ? `${m >= 0 ? '+' : ''}${enq.currency} ${m.toFixed(2)}` : '—'}
                                      </div>
                                    );
                                  })}
                                </div>
                              ) : marginMt !== null ? `${marginMt >= 0 ? '+' : ''}${enq.currency} ${marginMt.toFixed(2)}/MT` : '—'}
                            </td>
                            <td className="px-4 py-3.5 font-bold text-slate-900 whitespace-nowrap">
                              {acceptedQuotesForEnq.length > 1 ? (
                                <div className="space-y-1 text-xs">
                                  {acceptedQuotesForEnq.map((aq) => {
                                    const sp = aq.selling_price_mt != null ? Number(aq.selling_price_mt) : null;
                                    const showSp = sp != null && (enq.offer_sent_at || Number(sp) !== Number(aq.quoted_price_mt));
                                    return (
                                      <div key={aq.id}>
                                        {normalizeQuoteGrade(aq)}: {showSp ? `${enq.currency} ${sp.toFixed(2)}/MT` : 'Set manual'}
                                      </div>
                                    );
                                  })}
                                </div>
                              ) : enq.selling_price_mt && (enq.offer_sent_at || Number(enq.selling_price_mt) !== Number(enq.cost_price_mt)) ? (
                                `${enq.currency} ${Number(enq.selling_price_mt).toFixed(2)}/MT`
                              ) : enq.cost_price_mt ? (
                                <span className="text-xs font-semibold text-amber-700">Set manual</span>
                              ) : '—'}
                            </td>
                            <td className="px-4 py-3.5 text-xs text-slate-500 whitespace-nowrap">{formatLocalDateTime(enq.created_at)}</td>
                            <td className="px-4 py-3.5 text-right whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                              <div className="inline-flex items-center gap-1.5">
                                {Number(enq.cost_price_mt) > 0 && (() => {
                                  const offerAlreadySent = Boolean(enq.offer_sent_at || stage.kind === 'OFFER' || stage.kind === 'CONFIRMED');
                                  return (
                                    <button
                                      type="button"
                                      disabled={offerAlreadySent}
                                      onClick={() => openCustomerOfferModal(enq)}
                                      className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold whitespace-nowrap ${
                                        offerAlreadySent
                                          ? 'bg-slate-100 text-slate-400 border border-slate-200 cursor-not-allowed'
                                          : 'bg-blue-600 hover:bg-blue-700 text-white'
                                      }`}
                                      title={offerAlreadySent ? 'Offer already sent to customer' : 'Enter selling price & send offer'}
                                    >
                                      {offerAlreadySent ? '✓ Offer Sent' : 'Send Offer →'}
                                    </button>
                                  );
                                })()}
                                <button
                                  onClick={() => setConfirmDelete({ type: 'enquiry', id: enq.id, label: `${enq.id} (${enq.customer_name})` })}
                                  className="p-1.5 rounded-lg text-red-500 hover:bg-red-50 hover:text-red-700 transition"
                                  title="Delete enquiry"
                                >
                                  <Trash2 className="w-4 h-4" />
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {/* ENQUIRY DETAIL */}
          {tab === 'enquiry-detail' && selectedEnquiry && (
            <div className="max-w-5xl space-y-5">
              <div className="flex items-center justify-between">
                <button
                  onClick={() => navigateTab('enquiries')}
                  className="text-xs font-medium text-slate-600 hover:text-slate-900 flex items-center gap-1.5"
                >
                  <ArrowLeft className="w-3.5 h-3.5" /> Back to All Enquiries
                </button>
                <span className="text-xs text-slate-500">Created: {formatLocalDateTime(selectedEnquiry.created_at)}</span>
              </div>

              {renderWorkflowStepper(selectedEnquiry)}

              <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-sm">
                <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-4">
                  <div>
                    <div className="flex items-center gap-3 flex-wrap">
                      <h2 className="text-xl font-bold text-slate-900">{selectedEnquiry.id}</h2>
                      {Number(selectedEnquiry.revision || 1) > 1 && (
                        <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-indigo-50 text-indigo-700 border border-indigo-200">
                          Rev {selectedEnquiry.revision}
                        </span>
                      )}
                      {(selectedEnquiry.priority || '').toLowerCase() === 'urgent' && (
                        <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-red-600 text-white">
                          URGENT
                        </span>
                      )}
                      {selectedEnquiry.enquiry_type && selectedEnquiry.enquiry_type !== 'New Bunker Enquiry' && (
                        <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-slate-100 text-slate-700 border border-slate-200">
                          {selectedEnquiry.enquiry_type}
                        </span>
                      )}
                      {(() => {
                        const st = getEnquiryStage(selectedEnquiry);
                        return (
                          <span className={`px-2.5 py-0.5 rounded-full text-xs font-semibold border ${st.cls}`}>
                            {st.label}
                          </span>
                        );
                      })()}
                    </div>
                    <p className="text-xs text-slate-500 mt-1 flex flex-wrap items-center gap-1">
                      <span>Customer:</span>
                      <button
                        type="button"
                        onClick={() => openCustomerEmailModal(selectedEnquiry)}
                        className="font-bold text-blue-700 hover:underline inline-flex items-center gap-1"
                        title="View customer enquiry / sent offer emails"
                      >
                        <Mail className="w-3 h-3" />
                        {selectedEnquiry.customer_name}
                      </button>
                      <span>• Vessel: <strong>{selectedEnquiry.vessel_name || 'TBN'}</strong> {selectedEnquiry.imo ? `(IMO ${selectedEnquiry.imo})` : ''} • Port: <strong>{selectedEnquiry.port}</strong></span>
                    </p>
                  </div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <button
                      type="button"
                      onClick={() => navigateTab('enquiries')}
                      className="px-3.5 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold flex items-center gap-1.5"
                    >
                      <ArrowLeft className="w-3.5 h-3.5" /> Back to Enquiries
                    </button>
                    {!(selectedEnquiry.confirmed_at || selectedEnquiry.status === 'Confirmed' || selectedEnquiry.status === 'Confirmed / Stem Fixed') && (
                      <button
                        type="button"
                        onClick={startEditingSelectedEnquiry}
                        className="px-3.5 py-2 rounded-lg border border-blue-200 bg-blue-50 hover:bg-blue-100 text-blue-700 text-xs font-semibold flex items-center gap-1.5"
                      >
                        <FileEdit className="w-3.5 h-3.5" />
                        {rfqs.some((rfq) => rfq.enquiry_id === selectedEnquiry.id) ? 'Revise Enquiry' : 'Edit Enquiry'}
                      </button>
                    )}
                    <button
                      onClick={() => setConfirmDelete({ type: 'enquiry', id: selectedEnquiry.id, label: `${selectedEnquiry.id} (${selectedEnquiry.customer_name})` })}
                      className="px-3.5 py-2 rounded-lg border border-red-200 bg-red-50 hover:bg-red-100 text-red-700 text-xs font-semibold flex items-center gap-1.5"
                    >
                      <Trash2 className="w-3.5 h-3.5" /> Delete Enquiry
                    </button>
                    {Number(selectedEnquiry.cost_price_mt) > 0 && (() => {
                      const offerAlreadySent = Boolean(
                        selectedEnquiry.offer_sent_at ||
                        selectedEnquiry.confirmed_at ||
                        selectedEnquiry.status === 'Offer Sent to Customer' ||
                        selectedEnquiry.status === 'Confirmed' ||
                        selectedEnquiry.status === 'Confirmed / Stem Fixed'
                      );
                      return (
                        <button
                          type="button"
                          disabled={offerAlreadySent}
                          onClick={() => openCustomerOfferModal(selectedEnquiry)}
                          className={`px-4 py-2 rounded-lg text-xs font-semibold flex items-center gap-1.5 ${
                            offerAlreadySent
                              ? 'bg-slate-100 text-slate-400 border border-slate-200 cursor-not-allowed'
                              : 'bg-blue-600 hover:bg-blue-700 text-white shadow-sm'
                          }`}
                        >
                          <Send className="w-3.5 h-3.5" />
                          {offerAlreadySent ? '✓ Offer Sent' : 'Send Offer to Customer →'}
                        </button>
                      );
                    })()}
                    <button
                      onClick={() => {
                        const enqPorts = splitCsvTokens(selectedEnquiry.port);
                        const curRev = Number(selectedEnquiry.revision || 1);
                        const unsentPorts = enqPorts.filter(
                          (p) =>
                            !rfqs.some(
                              (r) =>
                                r.enquiry_id === selectedEnquiry.id &&
                                Number(r.enquiry_revision || 1) === curRev &&
                                (r.port || '').trim().toLowerCase() === p.trim().toLowerCase() &&
                                r.dispatch_status !== 'FAILED'
                            )
                        );
                        setRfqTargetPort((unsentPorts.length > 0 ? unsentPorts : enqPorts).join(', '));
                        setRfqSelectedGrades([]);
                        setRfqRouteAllSuppliersAllPorts(false);
                        setRfqSupplierEmails([]);
                        setRfqSupplierSearch('');
                        setShowAllRfqSuppliers(false);
                        navigateTab('prepare-rfq');
                      }}
                      className="px-4 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold"
                    >
                      Prepare Supplier RFQ →
                    </button>
                  </div>
                </div>

                {(() => {
                  const enqPorts = splitCsvTokens(selectedEnquiry.port);
                  if (enqPorts.length <= 1) return null;
                  const curRev = Number(selectedEnquiry.revision || 1);
                  return (
                    <div className="mt-4 p-4 rounded-xl bg-indigo-50/70 border border-indigo-200 flex flex-wrap items-center justify-between gap-3">
                      <div className="space-y-1">
                        <div className="text-xs font-bold uppercase text-indigo-900">
                          Multi-Port Enquiry ({enqPorts.length} Ports) — Per-Port RFQ Status
                        </div>
                        <div className="flex flex-wrap gap-2">
                          {enqPorts.map((pName) => {
                            const portRfqs = rfqs.filter(
                              (r) =>
                                r.enquiry_id === selectedEnquiry.id &&
                                Number(r.enquiry_revision || 1) === curRev &&
                                (r.port || '').trim().toLowerCase() === pName.trim().toLowerCase() &&
                                r.dispatch_status !== 'FAILED'
                            );
                            return (
                              <button
                                key={pName}
                                type="button"
                                onClick={() => {
                                  setRfqTargetPort(pName);
                                  setRfqSelectedGrades([]);
                                  setRfqRouteAllSuppliersAllPorts(false);
                                  setRfqSupplierEmails([]);
                                  setRfqSupplierSearch('');
                                  setShowAllRfqSuppliers(false);
                                  navigateTab('prepare-rfq');
                                }}
                                className={`px-3 py-1.5 rounded-lg border text-xs font-semibold transition ${
                                  portRfqs.length > 0
                                    ? 'bg-emerald-50 text-emerald-800 border-emerald-300 hover:bg-emerald-100'
                                    : 'bg-white text-amber-900 border-amber-300 hover:bg-amber-50'
                                }`}
                              >
                                {portRfqs.length > 0 ? `✓ ${pName} (${portRfqs.length} RFQ)` : `⏳ ${pName}: Prepare RFQ →`}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    </div>
                  );
                })()}

                {(selectedEnquiry.cancellation_requested || selectedEnquiry.status === 'Cancellation Review') && (
                  <div className="mt-4 p-4 rounded-xl bg-red-50 border border-red-300 flex flex-wrap items-center justify-between gap-3">
                    <div className="space-y-1 text-xs text-red-950">
                      <div className="font-bold flex items-center gap-1.5">
                        <AlertCircle className="w-4 h-4 text-red-600 shrink-0" />
                        Cancellation Requested — Review Order
                      </div>
                      {selectedEnquiry.cancellation_note && (
                        <div className="whitespace-pre-wrap bg-white/90 rounded p-2 border border-red-200">
                          {selectedEnquiry.cancellation_note}
                        </div>
                      )}
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => handleResolveCancellation(selectedEnquiry.id, 'reject_cancel')}
                        className="px-3 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-xs font-semibold"
                      >
                        Keep Order Active
                      </button>
                      <button
                        type="button"
                        onClick={() => handleResolveCancellation(selectedEnquiry.id, 'approve_cancel')}
                        className="px-3.5 py-2 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-semibold"
                      >
                        Confirm Cancellation
                      </button>
                    </div>
                  </div>
                )}

                {(() => {
                  const curRev = Number(selectedEnquiry.revision || 1);
                  const enqRfqs = rfqs.filter((r) => r.enquiry_id === selectedEnquiry.id && r.dispatch_status !== 'FAILED');
                  const olderRfqs = enqRfqs.filter((r) => Number(r.enquiry_revision || 1) < curRev);
                  const showRevBanner = Boolean(selectedEnquiry.revised_rfq_required) || selectedEnquiry.status === 'Revised — Review RFQs';
                  if (!showRevBanner) return null;
                  const earlierEmails = Array.from(
                    new Set(
                      olderRfqs
                        .flatMap((r) => (r.suppliers || []).map((s) => s.supplier_email))
                        .filter((em) => isValidEmailAddress(em))
                    )
                  );
                  return (
                    <div className="mt-4 p-4 rounded-xl bg-amber-50 border border-amber-300 flex flex-wrap items-center justify-between gap-3">
                      <div className="space-y-1 text-xs text-amber-950">
                        <div className="font-bold flex items-center gap-1.5">
                          <AlertCircle className="w-4 h-4 text-amber-600 shrink-0" />
                          Requirement Updated (Rev {curRev}) — Review Sent RFQs
                        </div>
                        <div>
                          {selectedEnquiry.revision_note
                            ? `Recorded change: ${selectedEnquiry.revision_note}. `
                            : 'Enquiry requirements were updated after RFQs were sent. '}
                          {olderRfqs.length > 0
                            ? `${olderRfqs.length} earlier RFQ(s) (${olderRfqs.map((r) => r.id).join(', ')}) were sent for a prior revision — revised RFQs may need to be sent to suppliers.`
                            : 'Review whether revised RFQs need to be sent to suppliers.'}
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0 flex-wrap">
                        <button
                          type="button"
                          onClick={() => handleClearRevisedRfq(selectedEnquiry.id)}
                          className="px-3 py-2 rounded-lg border border-amber-300 bg-white hover:bg-amber-100 text-amber-900 text-xs font-semibold"
                        >
                          No Revised RFQ Needed
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setRfqTargetPort(splitCsvTokens(selectedEnquiry.port).join(', '));
                            setRfqSelectedGrades([]);
                            setRfqRouteAllSuppliersAllPorts(false);
                            setRfqSupplierEmails(earlierEmails);
                            setRfqSupplierSearch('');
                            setShowAllRfqSuppliers(false);
                            navigateTab('prepare-rfq');
                          }}
                          className="px-3.5 py-2 rounded-lg bg-amber-700 hover:bg-amber-800 text-white text-xs font-semibold flex items-center gap-1.5"
                        >
                          <Send className="w-3.5 h-3.5" />
                          Send Revised RFQs ({earlierEmails.length || 'Select Suppliers'}) →
                        </button>
                      </div>
                    </div>
                  );
                })()}

                {selectedEnquiry.cost_price_mt && (() => {
                  const mkt = getMarketBenchmark(selectedEnquiry.port, selectedEnquiry.fuel_grade);
                  const marginVal = Number(selectedEnquiry.selling_price_mt || 0) - Number(selectedEnquiry.cost_price_mt || 0);
                  const acceptedMulti = getAcceptedQuotesForEnquiry(selectedEnquiry.id);
                  const singleAccepted = acceptedMulti[0] || null;
                  return (
                    <div className="mt-4 p-4 rounded-xl bg-emerald-50 border border-emerald-200 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="text-xs font-bold uppercase text-emerald-800 flex items-center gap-1.5 flex-wrap">
                          <span>Accepted Supplier:</span>
                          <button
                            type="button"
                            onClick={() =>
                              openSupplierEmailModal(
                                selectedEnquiry.winning_supplier || singleAccepted?.supplier_name || 'Supplier',
                                singleAccepted?.supplier_email || '',
                                singleAccepted?.rfq_id || null,
                                singleAccepted
                              )
                            }
                            className="text-blue-700 hover:underline inline-flex items-center gap-1 normal-case font-bold"
                            title="View RFQ sent & supplier reply email"
                          >
                            <Mail className="w-3.5 h-3.5" />
                            {selectedEnquiry.winning_supplier}
                          </button>
                          <span>• Cost vs Market vs Selling Price</span>
                        </div>
                        {(() => {
                          const offerAlreadySent = Boolean(
                            selectedEnquiry.offer_sent_at ||
                            selectedEnquiry.confirmed_at ||
                            selectedEnquiry.status === 'Offer Sent to Customer' ||
                            selectedEnquiry.status === 'Confirmed' ||
                            selectedEnquiry.status === 'Confirmed / Stem Fixed'
                          );
                          const supConfirmed = supplierConfirmations.some((c) => c.enquiry_id === selectedEnquiry.id);
                          return (
                            <div className="flex flex-wrap items-center gap-2 shrink-0">
                              <button
                                type="button"
                                disabled={supConfirmed}
                                onClick={() => openSupplierConfirmModal(selectedEnquiry)}
                                className={`px-3.5 py-2 rounded-lg text-xs font-semibold flex items-center gap-1.5 ${
                                  supConfirmed
                                    ? 'bg-slate-100 text-slate-400 border border-slate-200 cursor-not-allowed'
                                    : 'bg-emerald-700 hover:bg-emerald-800 text-white'
                                }`}
                                title="Send 1 email if 1 winning supplier, or separate emails if different suppliers won"
                              >
                                <Send className="w-3.5 h-3.5" />
                                {supConfirmed ? '✓ Supplier Confirmed' : 'Confirm Supplier(s) →'}
                              </button>
                              <button
                                type="button"
                                disabled={offerAlreadySent}
                                onClick={() => openCustomerOfferModal(selectedEnquiry)}
                                className={`px-4 py-2 rounded-lg text-xs font-semibold flex items-center gap-1.5 ${
                                  offerAlreadySent
                                    ? 'bg-slate-100 text-slate-400 border border-slate-200 cursor-not-allowed'
                                    : 'bg-blue-600 hover:bg-blue-700 text-white'
                                }`}
                              >
                                <Mail className="w-3.5 h-3.5" />
                                {offerAlreadySent ? '✓ Offer Sent' : 'Set Selling Price & Send Offer →'}
                              </button>
                            </div>
                          );
                        })()}
                      </div>
                      {acceptedMulti.length > 1 ? (
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 text-xs">
                          {acceptedMulti.map((aq) => {
                            const g = normalizeQuoteGrade(aq);
                            const m = Number(aq.margin_per_mt ?? 0);
                            const convertedCost = convertCurrency(aq.quoted_price_mt, aq.currency, selectedEnquiry.currency);
                            const sp = Number(aq.selling_price_mt ?? (convertedCost + m));
                            return (
                              <div key={aq.id} className="bg-white p-3 rounded-lg border border-emerald-200 flex items-center justify-between gap-2">
                                <div>
                                  <span className="px-2 py-0.5 rounded bg-slate-900 text-white text-[10px] font-bold">{g}</span>
                                  <div className="mt-1">
                                    <button
                                      type="button"
                                      onClick={() => openSupplierEmailModal(aq.supplier_name, aq.supplier_email, aq.rfq_id, aq)}
                                      className="font-semibold text-blue-700 hover:underline inline-flex items-center gap-1"
                                      title="View RFQ sent & supplier reply email"
                                    >
                                      <Mail className="w-3 h-3" />
                                      {aq.supplier_name}
                                    </button>
                                  </div>
                                </div>
                                <div className="text-right">
                                  <div className="text-emerald-700 font-bold">Cost {aq.currency} {Number(aq.quoted_price_mt).toFixed(2)}/MT</div>
                                  {(aq.currency || 'USD').toUpperCase() !== (selectedEnquiry.currency || 'USD').toUpperCase() && (
                                    <div className="text-[10px] text-slate-500">
                                      ≈ {selectedEnquiry.currency} {convertCurrency(aq.quoted_price_mt, aq.currency, selectedEnquiry.currency).toFixed(2)}/MT
                                    </div>
                                  )}
                                  <div className="text-blue-700 font-semibold">
                                    {selectedEnquiry.offer_sent_at || Number(sp) !== convertedCost
                                      ? `Margin ${m >= 0 ? '+' : ''}${selectedEnquiry.currency} ${m.toFixed(2)} • Offer ${selectedEnquiry.currency} ${sp.toFixed(2)}/MT`
                                      : 'Manual selling price not set yet'}
                                  </div>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      ) : (
                        <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-xs">
                          <div className="bg-white p-3 rounded-lg border border-emerald-200">
                            <div className="text-slate-500">Accepted Cost / MT</div>
                            <div className="text-base font-bold text-emerald-700 mt-0.5">{selectedEnquiry.currency} {selectedEnquiry.cost_price_mt}</div>
                          </div>
                          <div className="bg-white p-3 rounded-lg border border-slate-200">
                            <div className="flex items-center justify-between gap-1">
                              <span className="text-slate-500">Market Index ({selectedEnquiry.port})</span>
                              <button
                                type="button"
                                disabled={syncingMarketPrices}
                                onClick={() => handleSyncLiveMarketPrices({ targetPort: selectedEnquiry.port, targetGrade: selectedEnquiry.fuel_grade })}
                                title="Fetch live daily Ship & Bunker market prices"
                                className="text-[10px] font-semibold text-indigo-700 hover:text-indigo-900 inline-flex items-center gap-1 disabled:opacity-50"
                              >
                                <RefreshCw className={`w-2.5 h-2.5 ${syncingMarketPrices ? 'animate-spin' : ''}`} />
                                {syncingMarketPrices ? 'Syncing' : 'Sync Live'}
                              </button>
                            </div>
                            <div className="text-base font-bold text-slate-800 mt-0.5">
                              {mkt ? `${mkt.currency} ${mkt.market_price_mt}` : '—'}
                            </div>
                            {mkt?.source && (
                              <div className="text-[10px] text-slate-400 truncate mt-0.5" title={mkt.source}>
                                {mkt.source}
                              </div>
                            )}
                          </div>
                          <div className="bg-white p-3 rounded-lg border border-blue-200">
                            <div className="text-slate-500">Margin / MT</div>
                            <div className="text-base font-bold text-blue-700 mt-0.5">+{selectedEnquiry.currency} {marginVal.toFixed(2)}</div>
                          </div>
                          <div className="bg-slate-900 text-white p-3 rounded-lg">
                            <div className="text-slate-300">Selling / Offer Price / MT</div>
                            <div className="text-base font-bold mt-0.5">{selectedEnquiry.currency} {selectedEnquiry.selling_price_mt}</div>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })()}

                {(selectedEnquiry.confirmed_at || selectedEnquiry.status === 'Confirmed' || selectedEnquiry.status === 'Confirmed / Stem Fixed') && (
                  <div className="mt-4 p-4 rounded-xl bg-emerald-100/80 border border-emerald-300 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="text-xs font-bold uppercase text-emerald-900 flex items-center gap-1.5">
                        <CheckCircle2 className="w-4 h-4 text-emerald-700" />
                        Confirmed — Customer Reply Email
                        {selectedEnquiry.confirmed_at && (
                          <span className="font-normal text-emerald-800 ml-1">({formatLocalDateTime(selectedEnquiry.confirmed_at)})</span>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => openCustomerEmailModal(selectedEnquiry)}
                        className="px-2.5 py-1 rounded-lg bg-white border border-emerald-300 text-emerald-800 hover:bg-emerald-50 text-[11px] font-semibold inline-flex items-center gap-1"
                      >
                        <Mail className="w-3 h-3" /> View Full Email Thread
                      </button>
                    </div>
                    <div className="text-[11px] text-emerald-900">
                      From: <strong>{selectedEnquiry.customer_name}</strong> ({selectedEnquiry.offer_to_email || selectedEnquiry.contact_email || 'Customer'})
                    </div>
                    {selectedEnquiry.confirmation_note && (
                      <div className="text-xs text-emerald-950 bg-white/90 rounded-lg p-3 border border-emerald-200 whitespace-pre-wrap font-mono">
                        {selectedEnquiry.confirmation_note}
                      </div>
                    )}
                  </div>
                )}

                {(() => {
                  const enqOffers = offers.filter((o) => o.enquiry_id === selectedEnquiry.id);
                  if (enqOffers.length === 0) return null;
                  return (
                    <div className="mt-4 p-4 rounded-xl bg-indigo-50/70 border border-indigo-200 space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="text-xs font-bold uppercase text-indigo-800">
                          Offers Sent to Customer ({enqOffers.length})
                        </div>
                        <button
                          type="button"
                          onClick={() => openCustomerEmailModal(selectedEnquiry)}
                          className="text-[11px] font-semibold text-blue-700 hover:underline inline-flex items-center gap-1"
                        >
                          <Mail className="w-3 h-3" /> View Sent &amp; Reply Emails
                        </button>
                      </div>
                      {enqOffers.map((of) => (
                        <div key={of.id} className="bg-white rounded-lg p-3 border border-indigo-100 text-xs flex flex-wrap items-center justify-between gap-2">
                          <div className="space-y-1 flex-1 min-w-[240px]">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="font-bold text-slate-900">To: {of.customer_email}</span>
                              <span className="text-slate-500">({formatLocalDateTime(of.sent_at)})</span>
                              {of.status === 'CONFIRMED' && (
                                <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 border border-emerald-300 text-[10px] font-bold">
                                  ✓ CONFIRMED
                                </span>
                              )}
                            </div>
                            <div className="text-slate-600">
                              Validity: <strong>{of.validity || '—'}</strong> • Terms: <strong>{of.terms || '—'}</strong>
                            </div>
                            {of.confirmation_reply && (
                              <div className="text-emerald-900 bg-emerald-50 border border-emerald-200 rounded p-2 mt-1 whitespace-pre-wrap">
                                <span className="font-bold">Customer Reply Email:</span> {of.confirmation_reply}
                              </div>
                            )}
                          </div>
                          <div className="text-right">
                            <div className="font-bold text-indigo-700 text-sm">
                              Offer: {of.currency} {of.offer_price_mt}/MT
                            </div>
                            <div className="text-[11px] text-slate-500">
                              Cost {of.currency} {of.cost_price_mt}/MT + Margin {of.currency} {of.margin_per_mt}/MT
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  );
                })()}

                <div className="grid grid-cols-2 md:grid-cols-4 gap-3.5 mt-5 text-sm">
                  {[
                    ['Customer', selectedEnquiry.customer_name],
                    ['Contact Person', selectedEnquiry.contact_name || '—'],
                    ['Contact Email', selectedEnquiry.contact_email || '—'],
                    ['Vessel & IMO', `${selectedEnquiry.vessel_name || 'TBN'} ${selectedEnquiry.imo ? `(${selectedEnquiry.imo})` : ''}`],
                    ['Delivery Port', selectedEnquiry.port],
                    ['Location / Mode', `${selectedEnquiry.delivery_location || '—'} • ${selectedEnquiry.delivery_type || 'Barge'}`],
                    ['Fuel Grade', selectedEnquiry.fuel_grade],
                    [
                      'Quantity',
                      Array.isArray(selectedEnquiry.product_lines) && selectedEnquiry.product_lines.length > 1
                        ? selectedEnquiry.product_lines.map((pl) => `${pl.product}: ${pl.min_qty}-${pl.max_qty} ${pl.uom || 'MT'}`).join(' | ')
                        : `${selectedEnquiry.min_qty} - ${selectedEnquiry.max_qty} ${selectedEnquiry.uom || 'MT'}`,
                    ],
                    ['Currency', selectedEnquiry.currency],
                    ['Payment Term', selectedEnquiry.payment_term || '—'],
                    ['ETA Window', selectedEnquiry.eta_from || selectedEnquiry.eta_to ? `${selectedEnquiry.eta_from || '—'} → ${selectedEnquiry.eta_to || '—'}` : '—'],
                    ['ETD', selectedEnquiry.etd || '—'],
                  ].map(([label, val]) => (
                    <div key={label} className="p-3 bg-slate-50 rounded-xl border border-slate-100">
                      <div className="text-[11px] text-slate-500">{label}</div>
                      <div className="font-semibold text-slate-900 mt-0.5 break-words">{val}</div>
                    </div>
                  ))}
                </div>

                {selectedEnquiry.remarks && (
                  <div className="mt-4 p-3.5 bg-slate-50 rounded-xl border border-slate-200 text-xs text-slate-700">
                    <span className="font-semibold text-slate-900">Remarks: </span>
                    {selectedEnquiry.remarks}
                  </div>
                )}
              </div>

              {/* Linked RFQs & Supplier Quote Comparison inside Enquiry Details */}
              {(() => {
                const linkedRfqs = rfqs.filter((r) => r.enquiry_id === selectedEnquiry.id);
                if (linkedRfqs.length === 0) return null;
                const refQuotes = getSortedQuotesForReference(selectedEnquiry.id);
                const requestedRefQuotes = refQuotes.filter((q) => !isOutOfScopeGradeQuote(q, selectedEnquiry));
                const unrequestedRefQuotes = refQuotes.filter((q) => isOutOfScopeGradeQuote(q, selectedEnquiry));
                const refGradeGroups = groupQuotesByGrade(requestedRefQuotes);
                const refCoverage = getRequestedGradeCoverage(selectedEnquiry, requestedRefQuotes);
                return (
                  <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-sm space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h3 className="font-semibold text-slate-900">
                          Reference Quote Comparison for {selectedEnquiry.id} ({requestedRefQuotes.length} requested quote lines across {linkedRfqs.length} RFQ)
                        </h3>
                        {refCoverage.requestedGrades.length > 1 && (
                          <div className="flex flex-wrap items-center gap-1.5 mt-1.5">
                            {refCoverage.groupsByRequestedGrade.map((grp) => (
                              <span
                                key={grp.grade}
                                className={`px-2 py-0.5 rounded-full text-[11px] font-semibold border ${
                                  grp.isPending
                                    ? 'bg-amber-50 text-amber-800 border-amber-300'
                                    : 'bg-emerald-50 text-emerald-800 border-emerald-300'
                                }`}
                              >
                                {grp.isPending ? `⏳ ${grp.grade}: Pending` : `✓ ${grp.grade}: ${grp.validQuotes.length} quote${grp.validQuotes.length === 1 ? '' : 's'}`}
                              </span>
                            ))}
                          </div>
                        )}
                        {refGradeGroups.some((g) => g.lowestQuote) && (
                          <div className="space-y-0.5 mt-1">
                            {refGradeGroups.map((grp) => grp.lowestQuote && (
                              <p key={grp.grade} className="text-xs text-emerald-700 font-semibold">
                                [{grp.grade}] Lowest Cost: {grp.lowestQuote.currency} {grp.lowestQuote.quoted_price_mt}/MT ({grp.lowestQuote.supplier_name}) • Margin: +{selectedEnquiry.currency} {getQuoteMargin(grp.lowestQuote).toFixed(2)}/MT • Offer: {selectedEnquiry.currency} {(convertCurrency(grp.lowestQuote.quoted_price_mt, grp.lowestQuote.currency, selectedEnquiry.currency) + getQuoteMargin(grp.lowestQuote)).toFixed(2)}/MT
                              </p>
                            ))}
                          </div>
                        )}
                      </div>
                      <button
                        onClick={() => {
                          setSelectedRfqId(linkedRfqs[0].id);
                          setCompareScope('reference');
                          navigateTab('rfqs');
                        }}
                        className="text-xs font-semibold text-blue-600 hover:underline flex items-center gap-1"
                      >
                        Compare &amp; Manage in RFQ Management <ExternalLink className="w-3 h-3" />
                      </button>
                    </div>

                    {requestedRefQuotes.length === 0 ? (
                      <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-600">
                        RFQs dispatched ({linkedRfqs.map((r) => r.id).join(', ')}) — awaiting matching requested-grade replies.
                      </div>
                    ) : (
                      <div className="overflow-x-auto border border-slate-200 rounded-xl">
                        <table className="w-full text-left text-xs">
                          <thead className="bg-slate-50 text-slate-500 uppercase border-b border-slate-200">
                            <tr>
                              <th className="px-3.5 py-2.5">Supplier</th>
                              <th className="px-3.5 py-2.5">Grade</th>
                              <th className="px-3.5 py-2.5">Validity</th>
                              <th className="px-3.5 py-2.5">Terms</th>
                              <th className="px-3.5 py-2.5">Cost / MT</th>
                              <th className="px-3.5 py-2.5">Margin / MT</th>
                              <th className="px-3.5 py-2.5">Offer / MT</th>
                              <th className="px-3.5 py-2.5">Status</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {refCoverage.groupsByRequestedGrade.map((grp) => (
                              <React.Fragment key={grp.grade}>
                                {refCoverage.groupsByRequestedGrade.length > 1 && (
                                  <tr className="bg-slate-100/80 border-y border-slate-200">
                                    <td colSpan={8} className="px-3.5 py-1.5 text-[11px] font-bold uppercase tracking-wider text-slate-700">
                                      Fuel Grade: {grp.grade} ({grp.quotes.length} {grp.quotes.length === 1 ? 'quote' : 'quotes'})
                                      {grp.lowestQuote ? ` • Lowest: ${grp.lowestQuote.currency} ${grp.lowestQuote.quoted_price_mt}/MT` : ' • Pending'}
                                    </td>
                                  </tr>
                                )}
                                {grp.quotes.length === 0 ? (
                                  <tr className="bg-amber-50/40 text-amber-900">
                                    <td className="px-3.5 py-2.5 italic" colSpan={7}>
                                      Awaiting supplier quote for {grp.grade}
                                      {grp.line ? ` (${formatQtyRange(grp.line.min_qty, grp.line.max_qty, grp.line.uom || 'MT')})` : ''}
                                    </td>
                                    <td className="px-3.5 py-2.5">
                                      <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 border border-amber-300 font-semibold">
                                        Pending
                                      </span>
                                    </td>
                                  </tr>
                                ) : grp.quotes.map((q) => {
                                  const isLowest = grp.lowestQuote && q.id === grp.lowestQuote.id;
                                  const isAccepted = q.status === 'ACCEPTED';
                                  const qMargin = getQuoteMargin(q);
                                  const convertedCost = convertCurrency(q.quoted_price_mt, q.currency, selectedEnquiry.currency);
                                  const offerVal = Number(q.quoted_price_mt || 0) > 0
                                    ? Number((isAccepted ? q.selling_price_mt : null) ?? (convertedCost + qMargin)).toFixed(2)
                                    : '—';
                                  return (
                                    <tr key={q.id} className={isAccepted ? 'bg-emerald-50/70' : isLowest ? 'bg-emerald-50/30' : ''}>
                                      <td className="px-3.5 py-2.5">
                                        <div className="font-semibold text-slate-900 flex items-center gap-1.5 flex-wrap">
                                          {q.supplier_name}
                                          {(() => {
                                            const qRfqPort = (rfqs.find((r) => r.id === q.rfq_id)?.port || '').trim();
                                            if (!qRfqPort || splitCsvTokens(selectedEnquiry.port).length <= 1) return null;
                                            return (
                                              <span className="px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 border border-indigo-200 text-[10px] font-bold">
                                                {qRfqPort}
                                              </span>
                                            );
                                          })()}
                                          {isLowest && <span className="px-1.5 py-0.5 rounded bg-emerald-600 text-white text-[10px]">LOWEST</span>}
                                          {q.qty_shortfall && (
                                            <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 border border-amber-300 text-[10px] font-bold">
                                              ⚠ Partial Qty: {q.offered_qty_mt} MT
                                            </span>
                                          )}
                                        </div>
                                        <div className="text-[11px] text-slate-500">
                                          {q.rfq_id} • {q.supplier_email}
                                          {q.offered_qty_mt ? ` • Offered ${q.offered_qty_mt} MT` : ''}
                                        </div>
                                      </td>
                                      <td className="px-3.5 py-2.5">
                                        <span className="px-2 py-0.5 rounded bg-indigo-50 text-indigo-700 border border-indigo-200 font-bold text-[11px]">
                                          {grp.grade}
                                        </span>
                                      </td>
                                      <td className="px-3.5 py-2.5 text-slate-700">{q.validity || '—'}</td>
                                      <td className="px-3.5 py-2.5 text-slate-700">{q.terms || '—'}</td>
                                      <td className="px-3.5 py-2.5 font-bold text-slate-900">
                                        {Number(q.quoted_price_mt) > 0 ? `${q.currency} ${q.quoted_price_mt}/MT` : 'No Price'}
                                      </td>
                                      <td className="px-3.5 py-2.5 font-semibold text-blue-700">+{selectedEnquiry.currency} {qMargin.toFixed(2)}/MT</td>
                                      <td className="px-3.5 py-2.5 font-bold text-slate-900">
                                        {offerVal !== '—' ? `${selectedEnquiry.currency} ${offerVal}/MT` : '—'}
                                      </td>
                                      <td className="px-3.5 py-2.5">
                                        <span className={`px-2 py-0.5 rounded-full font-semibold ${isAccepted ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-100 text-slate-700'}`}>
                                          {isAccepted ? '✓ ACCEPTED' : q.status}
                                        </span>
                                      </td>
                                    </tr>
                                  );
                                })}
                              </React.Fragment>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}

                    {unrequestedRefQuotes.length > 0 && (
                      <div className="p-4 rounded-xl bg-amber-50 border border-amber-200 space-y-2.5">
                        <div className="flex items-center justify-between gap-2 flex-wrap">
                          <div className="text-xs font-bold text-amber-900 uppercase tracking-wide flex items-center gap-1.5">
                            <AlertCircle className="w-4 h-4 text-amber-600 shrink-0" />
                            Needs Review — Unrequested Grade(s) Not Requested in {selectedEnquiry.id} ({unrequestedRefQuotes.length})
                          </div>
                          <span className="text-[11px] text-amber-800">
                            Requested: <strong>{selectedEnquiry.fuel_grade}</strong> • Cannot be accepted unless corrected
                          </span>
                        </div>
                        <div className="space-y-2">
                          {unrequestedRefQuotes.map((uq) => (
                            <div key={uq.id} className="bg-white rounded-lg p-3 border border-amber-200 flex flex-wrap items-center justify-between gap-3 text-xs">
                              <div>
                                <div className="flex items-center gap-2 flex-wrap">
                                  <span className="font-bold text-slate-900">{uq.supplier_name}</span>
                                  <span className="px-2 py-0.5 rounded bg-red-100 text-red-800 border border-red-200 font-bold text-[10px]">
                                    {normalizeQuoteGrade(uq)} (Not Requested)
                                  </span>
                                  <span className="font-bold text-slate-800">
                                    {Number(uq.quoted_price_mt) > 0 ? `${uq.currency} ${uq.quoted_price_mt}/MT` : 'No Price'}
                                  </span>
                                  {uq.offered_qty_mt && <span className="text-slate-500">• {uq.offered_qty_mt} MT</span>}
                                </div>
                                <div className="text-[11px] text-slate-500 mt-0.5">
                                  {uq.rfq_id} • {uq.attachment_summary || `Quoted ${normalizeQuoteGrade(uq)} by mistake`}
                                </div>
                              </div>
                              <div className="flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => openQuoteReviewModal(uq)}
                                  className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-[11px] font-semibold"
                                >
                                  Review / Fix Grade
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setConfirmDelete({
                                      type: 'quote',
                                      id: uq.id,
                                      label: `Delete mismatched ${normalizeQuoteGrade(uq)} quote from ${uq.supplier_name}?`,
                                    })
                                  }
                                  className="p-1.5 rounded-lg border border-red-200 text-red-600 hover:bg-red-50"
                                  title="Delete mismatched quote"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })()}
            </div>
          )}

          {/* PREPARE RFQ */}
          {tab === 'prepare-rfq' && selectedEnquiry && (() => {
            const enquiryPorts = splitCsvTokens(selectedEnquiry.port);
            const selectedPortTokens = splitCsvTokens(rfqTargetPort).filter((p) =>
              enquiryPorts.some((ep) => ep.toLowerCase() === p.toLowerCase())
            );
            const activeTargetPorts =
              enquiryPorts.length > 1
                ? (selectedPortTokens.length > 0 ? selectedPortTokens : [enquiryPorts[0]])
                : (enquiryPorts.length === 1 ? [enquiryPorts[0]] : [selectedEnquiry.port || '']);
            const activeTargetPortCsv = activeTargetPorts.join(', ');
            const isAllPortsSelected = enquiryPorts.length > 1 && activeTargetPorts.length === enquiryPorts.length;

            const allEnquiryGradeLines = getRfqGradeLines(selectedEnquiry);
            const allEnquiryGradeNames = allEnquiryGradeLines.map((g) => g.product).filter(Boolean);
            const activeGradeLines = getSelectedGradeLines(selectedEnquiry, rfqSelectedGrades);
            const activeGradeNames = activeGradeLines.map((g) => g.product).filter(Boolean);
            const activeGradeNamesUpper = activeGradeNames.map((g) => g.trim().toUpperCase());
            const isAllGradesSelected =
              allEnquiryGradeLines.length > 1 && activeGradeLines.length === allEnquiryGradeLines.length;

            const draftPreview = buildRfqDraftContent(
              selectedEnquiry,
              'RFQ-2026-PREVIEW',
              activeTargetPorts[0],
              activeGradeNames
            );
            const curRev = Number(selectedEnquiry.revision || 1);
            const sentPortGradesByEmail = {};
            const sentPortRfqIdByEmail = {};
            const sentGradesOnActivePorts = new Set();
            rfqs
              .filter(
                (r) =>
                  r.enquiry_id === selectedEnquiry.id &&
                  Number(r.enquiry_revision || 1) === curRev &&
                  r.dispatch_status !== 'FAILED'
              )
              .forEach((r) => {
                const rPortL = (r.port || '').trim().toLowerCase();
                if (activeTargetPorts.length > 0 && !activeTargetPorts.some((ap) => ap.toLowerCase() === rPortL)) {
                  return;
                }
                const rGradesU = getRfqGradeLines(r)
                  .map((g) => String(g.product || '').trim().toUpperCase())
                  .filter(Boolean);
                rGradesU.forEach((g) => sentGradesOnActivePorts.add(g));
                (r.suppliers || []).forEach((s) => {
                  const emL = (s.supplier_email || '').toLowerCase();
                  if (!emL) return;
                  if (!sentPortGradesByEmail[emL]) sentPortGradesByEmail[emL] = {};
                  if (!sentPortGradesByEmail[emL][rPortL]) sentPortGradesByEmail[emL][rPortL] = new Set();
                  rGradesU.forEach((g) => sentPortGradesByEmail[emL][rPortL].add(g));
                  if (!sentPortRfqIdByEmail[emL]) sentPortRfqIdByEmail[emL] = {};
                  sentPortRfqIdByEmail[emL][rPortL] = r.id;
                });
              });
            const alreadySentByEmail = {};
            Object.entries(sentPortGradesByEmail).forEach(([emL, portMap]) => {
              const allPortsAndGradesSent =
                activeTargetPorts.length > 0 &&
                activeGradeNamesUpper.length > 0 &&
                activeTargetPorts.every((ap) => {
                  const gSet = portMap[ap.toLowerCase()];
                  return gSet && activeGradeNamesUpper.every((g) => gSet.has(g));
                });
              if (allPortsAndGradesSent) {
                alreadySentByEmail[emL] = Object.values(sentPortRfqIdByEmail[emL] || {})[0];
              }
            });
            const selectableEmails = rfqSupplierEmails.filter(
              (em) => isValidEmailAddress(em) && !alreadySentByEmail[(em || '').toLowerCase()]
            );
            const switchPreparedEnquiry = (nextEnq) => {
              if (!nextEnq) return;
              const nextPorts = splitCsvTokens(nextEnq.port);
              setSelectedEnquiry(nextEnq);
              setRfqTargetPort(nextPorts.join(', '));
              setRfqSelectedGrades([]);
              setRfqRouteAllSuppliersAllPorts(false);
              setRfqPreviewExpanded(false);
              setRfqPreviewPort('');
              setRfqSupplierEmails([]);
              setRfqSupplierSearch('');
              setShowAllRfqSuppliers(false);
            };
            const evaluatedSuppliers = suppliers
              .map((sup) => ({ sup, match: evaluateSupplierForEnquiry(sup, selectedEnquiry, activeGradeLines, activeTargetPortCsv) }))
              .sort((a, b) => {
                const rank = { FULL: 0, PARTIAL: 1, MISMATCH: 2 };
                const dRank = (rank[a.match.matchLevel] ?? 3) - (rank[b.match.matchLevel] ?? 3);
                if (dRank !== 0) return dRank;
                return (b.match.matchedGrades.length - a.match.matchedGrades.length) || (a.sup.name || '').localeCompare(b.sup.name || '');
              });
            const matchingCount = evaluatedSuppliers.filter((x) => x.match.recommended).length;
            const searchTerm = rfqSupplierSearch.trim().toLowerCase();
            const searchedSuppliers = searchTerm
              ? evaluatedSuppliers.filter(({ sup }) =>
                  [sup.name, sup.email, sup.contact_person, sup.fuel_grades, sup.ports]
                    .some((value) => (value || '').toLowerCase().includes(searchTerm))
                )
              : evaluatedSuppliers;
            const allSelectableSuppliers = searchedSuppliers.filter(
              ({ sup, match }) => match.validEmail && !alreadySentByEmail[(sup.email || '').toLowerCase()]
            );
            const visibleSuppliers = showAllRfqSuppliers || searchTerm
              ? searchedSuppliers
              : searchedSuppliers.filter((x) => x.match.recommended || rfqSupplierEmails.includes(x.sup.email) || Boolean(alreadySentByEmail[(x.sup.email || '').toLowerCase()]));
            const gradeCount = draftPreview.gradeLines.length;
            const pendingEnqPorts = enquiryPorts.filter(
              (pName) =>
                !rfqs.some(
                  (r) =>
                    r.enquiry_id === selectedEnquiry.id &&
                    Number(r.enquiry_revision || 1) === curRev &&
                    (r.port || '').trim().toLowerCase() === pName.trim().toLowerCase() &&
                    r.dispatch_status !== 'FAILED'
                )
            );
            const pendingGradeNames = allEnquiryGradeNames.filter(
              (gName) => !sentGradesOnActivePorts.has(gName.trim().toUpperCase())
            );
            const previewPortName = activeTargetPorts.includes(rfqPreviewPort) ? rfqPreviewPort : activeTargetPorts[0];
            const activePreviewDraft = buildRfqDraftContent(selectedEnquiry, 'RFQ-2026-PREVIEW', previewPortName, activeGradeNames);
            return (
              <div className="max-w-5xl bg-white rounded-xl border border-slate-200 p-5 space-y-4">
                {/* Header */}
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-3.5">
                  <div>
                    <button
                      type="button"
                      onClick={() => openEnquiryDetails(selectedEnquiry)}
                      className="mb-1 inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 hover:text-slate-900"
                    >
                      <ArrowLeft className="w-3.5 h-3.5" /> Back to Enquiry
                    </button>
                    <h2 className="text-lg font-bold text-slate-900">Send Supplier RFQ</h2>
                    <div className="flex flex-wrap items-center gap-1.5 mt-1 text-xs text-slate-600">
                      <span className="font-semibold text-slate-800">{selectedEnquiry.id}</span>
                      <span>&bull;</span>
                      <span>{selectedEnquiry.vessel_name || 'TBN'}</span>
                      <span>&bull;</span>
                      <span>{activeTargetPorts.length} {activeTargetPorts.length === 1 ? 'Port' : 'Ports'}</span>
                      <span>&bull;</span>
                      <span>{gradeCount} {gradeCount === 1 ? 'Grade' : 'Grades'}</span>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <label className="text-[11px] font-bold uppercase text-slate-500">Enquiry</label>
                    <select
                      value={selectedEnquiry.id}
                      onChange={(e) => {
                        const target = enquiries.find((item) => item.id === e.target.value);
                        if (target) switchPreparedEnquiry(target);
                      }}
                      className="border border-slate-300 rounded-lg px-2.5 py-1.5 text-xs font-semibold text-slate-800 bg-white max-w-xs"
                    >
                      {enquiries.map((item) => {
                        const itemGrades = getRfqGradeLines(item);
                        return (
                          <option key={item.id} value={item.id}>
                            {item.id} • {item.vessel_name || 'TBN'} ({itemGrades.map((g) => g.product).join(', ')})
                          </option>
                        );
                      })}
                    </select>
                  </div>
                </div>

                {/* Port & Grade Selectors */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {/* Ports Card */}
                  <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="text-xs font-bold uppercase text-slate-700">
                        1. Ports ({activeTargetPorts.length}/{enquiryPorts.length})
                      </div>
                      {enquiryPorts.length > 1 && (
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => {
                              setRfqTargetPort(enquiryPorts.join(', '));
                              setRfqSupplierEmails([]);
                            }}
                            className={`px-2 py-0.5 rounded text-[11px] font-semibold border transition ${
                              isAllPortsSelected
                                ? 'bg-slate-900 text-white border-slate-900'
                                : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                            }`}
                          >
                            All ({enquiryPorts.length})
                          </button>
                          {pendingEnqPorts.length > 0 && pendingEnqPorts.length < enquiryPorts.length && (
                            <button
                              type="button"
                              onClick={() => {
                                setRfqTargetPort(pendingEnqPorts.join(', '));
                                setRfqSupplierEmails([]);
                              }}
                              className="px-2 py-0.5 rounded text-[11px] font-semibold border border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100"
                            >
                              Pending ({pendingEnqPorts.length})
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => {
                              setRfqTargetPort(enquiryPorts[0] || '');
                              setRfqSupplierEmails([]);
                            }}
                            className="px-2 py-0.5 rounded text-[11px] font-semibold border border-slate-300 bg-white text-slate-600 hover:bg-slate-100"
                          >
                            First Only
                          </button>
                        </div>
                      )}
                    </div>

                    <div className="flex flex-wrap gap-2">
                      {enquiryPorts.map((pName) => {
                        const portSentCount = rfqs.filter(
                          (r) =>
                            r.enquiry_id === selectedEnquiry.id &&
                            Number(r.enquiry_revision || 1) === curRev &&
                            (r.port || '').trim().toLowerCase() === pName.trim().toLowerCase() &&
                            r.dispatch_status !== 'FAILED'
                        ).length;
                        const isActivePort = activeTargetPorts.some((ap) => ap.toLowerCase() === pName.toLowerCase());
                        return (
                          <button
                            key={pName}
                            type="button"
                            disabled={enquiryPorts.length <= 1}
                            onClick={() => {
                              if (enquiryPorts.length <= 1) return;
                              const next = isActivePort
                                ? activeTargetPorts.filter((ap) => ap.toLowerCase() !== pName.toLowerCase())
                                : [...activeTargetPorts, pName];
                              setRfqTargetPort((next.length > 0 ? next : [pName]).join(', '));
                              setRfqSupplierEmails([]);
                            }}
                            className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition flex items-center gap-1.5 ${
                              isActivePort
                                ? 'bg-blue-600 text-white border-blue-600'
                                : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                            }`}
                          >
                            {enquiryPorts.length > 1 && <span>{isActivePort ? '☑' : '☐'}</span>}
                            <span>{pName}</span>
                            <span
                              className={`text-[10px] px-1.5 py-0.5 rounded-full ${
                                portSentCount > 0
                                  ? 'bg-emerald-500/20 text-emerald-100'
                                  : isActivePort
                                  ? 'bg-white/20 text-white'
                                  : 'bg-slate-100 text-slate-500'
                              }`}
                            >
                              {portSentCount > 0 ? `${portSentCount} Sent` : 'Pending'}
                            </span>
                          </button>
                        );
                      })}
                    </div>

                    {activeTargetPorts.length > 1 && (
                      <div className="pt-2 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2">
                        <span className="text-[11px] font-semibold text-slate-600">Send Mode</span>
                        <div className="flex items-center gap-1 bg-white p-0.5 rounded-lg border border-slate-200">
                          <button
                            type="button"
                            onClick={() => setRfqRouteAllSuppliersAllPorts(false)}
                            className={`px-2.5 py-1 rounded-md text-[11px] font-semibold transition ${
                              !rfqRouteAllSuppliersAllPorts
                                ? 'bg-blue-600 text-white'
                                : 'text-slate-600 hover:text-slate-900'
                            }`}
                          >
                            By Port Match
                          </button>
                          <button
                            type="button"
                            onClick={() => setRfqRouteAllSuppliersAllPorts(true)}
                            className={`px-2.5 py-1 rounded-md text-[11px] font-semibold transition ${
                              rfqRouteAllSuppliersAllPorts
                                ? 'bg-indigo-600 text-white'
                                : 'text-slate-600 hover:text-slate-900'
                            }`}
                          >
                            All Selected to All Ports
                          </button>
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Fuel Grades Card */}
                  <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="text-xs font-bold uppercase text-slate-700">
                        2. Fuel Grades ({gradeCount}/{allEnquiryGradeLines.length})
                      </div>
                      {allEnquiryGradeLines.length > 1 && (
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => setRfqSelectedGrades([])}
                            className={`px-2 py-0.5 rounded text-[11px] font-semibold border transition ${
                              isAllGradesSelected
                                ? 'bg-slate-900 text-white border-slate-900'
                                : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                            }`}
                          >
                            All ({allEnquiryGradeLines.length})
                          </button>
                          {pendingGradeNames.length > 0 && pendingGradeNames.length < allEnquiryGradeLines.length && (
                            <button
                              type="button"
                              onClick={() => setRfqSelectedGrades(pendingGradeNames)}
                              className="px-2 py-0.5 rounded text-[11px] font-semibold border border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100"
                            >
                              Pending ({pendingGradeNames.length})
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => {
                              const firstG = allEnquiryGradeNames[0];
                              if (firstG) setRfqSelectedGrades([firstG]);
                            }}
                            className="px-2 py-0.5 rounded text-[11px] font-semibold border border-slate-300 bg-white text-slate-600 hover:bg-slate-100"
                          >
                            First Only
                          </button>
                        </div>
                      )}
                    </div>

                    <div className="flex flex-wrap gap-2">
                      {allEnquiryGradeLines.map((gl, i) => {
                        const gUpper = String(gl.product || '').trim().toUpperCase();
                        const isSelectedGrade = activeGradeNamesUpper.includes(gUpper);
                        const isAlreadySentGrade = sentGradesOnActivePorts.has(gUpper);
                        const canUncheck = !isSelectedGrade || activeGradeLines.length > 1;
                        return (
                          <button
                            key={`${gl.product}-${i}`}
                            type="button"
                            disabled={allEnquiryGradeLines.length === 1}
                            onClick={() => {
                              if (allEnquiryGradeLines.length <= 1) return;
                              if (isSelectedGrade) {
                                if (!canUncheck) return;
                                setRfqSelectedGrades(activeGradeNames.filter((n) => n.trim().toUpperCase() !== gUpper));
                              } else {
                                const next = allEnquiryGradeNames.filter(
                                  (n) => n.trim().toUpperCase() === gUpper || activeGradeNamesUpper.includes(n.trim().toUpperCase())
                                );
                                setRfqSelectedGrades(next.length === allEnquiryGradeLines.length ? [] : next);
                              }
                            }}
                            className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition flex items-center gap-2 ${
                              isSelectedGrade
                                ? 'bg-indigo-600 text-white border-indigo-600'
                                : 'bg-white text-slate-600 border-slate-300 hover:bg-slate-100'
                            } ${allEnquiryGradeLines.length > 1 ? 'cursor-pointer' : ''}`}
                          >
                            {allEnquiryGradeLines.length > 1 && <span>{isSelectedGrade ? '☑' : '☐'}</span>}
                            <span>{gl.product}</span>
                            <span className={`text-[11px] font-medium ${isSelectedGrade ? 'text-indigo-100' : 'text-slate-500'}`}>
                              {formatQtyRange(gl.min_qty, gl.max_qty, gl.uom || selectedEnquiry.uom || 'MT')}
                            </span>
                            {isAlreadySentGrade && (
                              <span className="px-1.5 py-0.5 rounded bg-emerald-500/20 text-[10px] font-bold">
                                ✓ Sent
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>

                {/* Clear Per-Grade Breakdown Box */}
                {(() => {
                  const earlierSuppliers = Array.from(
                    new Map(
                      rfqs
                        .filter(
                          (r) =>
                            r.enquiry_id === selectedEnquiry.id &&
                            Number(r.enquiry_revision || 1) < curRev &&
                            r.dispatch_status !== 'FAILED'
                        )
                        .flatMap((r) => (r.suppliers || []).map((s) => ({ email: s.supplier_email, name: s.supplier_name })))
                        .filter((s) => isValidEmailAddress(s.email) && !alreadySentByEmail[(s.email || '').toLowerCase()])
                        .map((s) => [s.email.toLowerCase(), s])
                    ).values()
                  );
                  if (curRev <= 1 || earlierSuppliers.length === 0) return null;
                  return (
                    <div className="px-3.5 py-2.5 rounded-xl bg-amber-50 border border-amber-300 text-xs text-amber-950 flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <AlertCircle className="w-4 h-4 text-amber-600 shrink-0" />
                        <span>
                          <strong>Rev {curRev}:</strong> {selectedEnquiry.revision_note || `${earlierSuppliers.length} previous supplier(s) pending update`}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => setRfqSupplierEmails(earlierSuppliers.map((s) => s.email))}
                        className="px-2.5 py-1 rounded-lg bg-amber-700 hover:bg-amber-800 text-white font-semibold shrink-0"
                      >
                        Select Previous ({earlierSuppliers.length})
                      </button>
                    </div>
                  );
                })()}
                {/* Step 3: Suppliers */}
                <div className="space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <h3 className="text-xs font-bold uppercase text-slate-700">
                        3. Suppliers ({selectableEmails.length} Selected)
                      </h3>
                      <span className="text-xs text-slate-500">
                        &bull; {matchingCount} matched / {suppliers.length} total
                      </span>
                    </div>
                    {suppliers.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => setShowAllRfqSuppliers((prev) => !prev)}
                          className={`px-2.5 py-1 rounded-lg border text-[11px] font-semibold ${
                            showAllRfqSuppliers
                              ? 'bg-slate-900 text-white border-slate-900'
                              : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                          }`}
                        >
                          {showAllRfqSuppliers ? `All (${suppliers.length})` : `Matched Only (${matchingCount})`}
                        </button>
                        <button
                          type="button"
                          onClick={() => setRfqSupplierEmails(allSelectableSuppliers.map(({ sup }) => sup.email))}
                          disabled={allSelectableSuppliers.length === 0}
                          className="px-2.5 py-1 rounded-lg border border-indigo-300 bg-indigo-50 text-indigo-800 hover:bg-indigo-100 disabled:opacity-50 disabled:cursor-not-allowed text-[11px] font-semibold"
                        >
                          Select All ({allSelectableSuppliers.length})
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            const recEmails = evaluatedSuppliers
                              .filter((x) => x.match.recommended && !alreadySentByEmail[(x.sup.email || '').toLowerCase()])
                              .map((x) => x.sup.email);
                            setRfqSupplierEmails(recEmails);
                          }}
                          className="px-2.5 py-1 rounded-lg border border-emerald-300 bg-emerald-50 text-emerald-800 hover:bg-emerald-100 text-[11px] font-semibold"
                        >
                          Select Matched ({matchingCount})
                        </button>
                        <button
                          type="button"
                          onClick={() => setRfqSupplierEmails([])}
                          className="px-2.5 py-1 rounded-lg border border-slate-300 text-slate-600 hover:bg-slate-50 text-[11px] font-semibold"
                        >
                          Clear
                        </button>
                      </div>
                    )}
                  </div>
                  {suppliers.length > 0 && (
                    <div className="relative">
                      <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
                      <input
                        type="search"
                        value={rfqSupplierSearch}
                        onChange={(e) => setRfqSupplierSearch(e.target.value)}
                        placeholder="Search supplier name, email, port, or grade..."
                        aria-label="Search suppliers"
                        className="w-full border border-slate-300 rounded-lg pl-9 pr-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
                      />
                    </div>
                  )}
                  {suppliers.length === 0 ? (
                    <div className="p-3.5 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-800 flex items-center justify-between">
                      <span>No suppliers added yet.</span>
                      <button onClick={() => navigateTab('suppliers')} className="px-3 py-1.5 bg-slate-900 text-white rounded-lg font-medium">
                        + Add Suppliers
                      </button>
                    </div>
                  ) : visibleSuppliers.length === 0 && searchTerm ? (
                    <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200 text-xs text-slate-600 flex items-center justify-between gap-2">
                      <span>No suppliers match “{rfqSupplierSearch}”.</span>
                      <button
                        type="button"
                        onClick={() => setRfqSupplierSearch('')}
                        className="px-3 py-1 rounded-lg border border-slate-300 bg-white font-semibold hover:bg-slate-100"
                      >
                        Clear
                      </button>
                    </div>
                  ) : visibleSuppliers.length === 0 ? (
                    <div className="p-3.5 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900 flex flex-wrap items-center justify-between gap-2">
                      <span>
                        No suppliers matched <strong>{activeTargetPortCsv}</strong> ({activeGradeNames.join(', ')}).
                      </span>
                      <button
                        type="button"
                        onClick={() => setShowAllRfqSuppliers(true)}
                        className="px-3 py-1.5 rounded-lg bg-slate-900 text-white font-semibold"
                      >
                        Show All ({suppliers.length})
                      </button>
                    </div>
                  ) : (
                    <div className="space-y-1.5">
                      {visibleSuppliers.map(({ sup, match }) => {
                        const sentRfqId = alreadySentByEmail[(sup.email || '').toLowerCase()];
                        const isBlockedEmail = !match.validEmail;
                        const isChecked = !sentRfqId && !isBlockedEmail && rfqSupplierEmails.includes(sup.email);
                        const badgeCls =
                          match.matchLevel === 'FULL'
                            ? 'bg-emerald-100 text-emerald-800 border-emerald-300'
                            : match.matchLevel === 'PARTIAL'
                            ? 'bg-amber-100 text-amber-800 border-amber-300'
                            : isBlockedEmail
                            ? 'bg-red-100 text-red-800 border-red-300'
                            : 'bg-slate-100 text-slate-600 border-slate-300';
                        const shortBadge =
                          match.matchLevel === 'FULL'
                            ? '✓ Matched'
                            : match.matchLevel === 'PARTIAL'
                            ? `~ Missing ${match.missingGrades.join(', ')}`
                            : !match.validEmail
                            ? '✕ Invalid Email'
                            : !match.portMatch
                            ? `✕ Port: ${match.supPorts.join(', ') || 'None'}`
                            : '✕ Grade Mismatch';
                        return (
                          <label
                            key={sup.id}
                            title={match.reason}
                            className={`flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 rounded-lg border ${
                              sentRfqId
                                ? 'border-emerald-200 bg-emerald-50/40 cursor-not-allowed opacity-85'
                                : isBlockedEmail
                                ? 'border-red-200 bg-red-50/40 cursor-not-allowed opacity-75'
                                : isChecked
                                ? 'border-blue-500 bg-blue-50/40 cursor-pointer'
                                : 'border-slate-200 hover:bg-slate-50 cursor-pointer'
                            }`}
                          >
                            <div className="flex items-center gap-3">
                              <input
                                type="checkbox"
                                disabled={Boolean(sentRfqId) || isBlockedEmail}
                                checked={isChecked}
                                onChange={(e) => {
                                  if (sentRfqId || isBlockedEmail) return;
                                  if (e.target.checked) setRfqSupplierEmails([...selectableEmails, sup.email]);
                                  else setRfqSupplierEmails(selectableEmails.filter((em) => em !== sup.email));
                                }}
                              />
                              <div>
                                <div className="text-sm font-semibold text-slate-900">
                                  {sup.name} <span className="text-xs font-normal text-slate-500">&lt;{sup.email || 'No email'}&gt;</span>
                                </div>
                                <div className="text-[11px] text-slate-500">
                                  {sup.ports || '—'} &bull; {sup.fuel_grades || '—'}
                                </div>
                              </div>
                            </div>
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span className={`px-2 py-0.5 rounded-full border text-[10px] font-bold ${badgeCls}`}>
                                {shortBadge}
                              </span>
                              {sentRfqId && (
                                <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 border border-emerald-300 text-[10px] font-bold">
                                  ✓ Sent ({sentRfqId})
                                </span>
                              )}
                            </div>
                          </label>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* Collapsible Tabbed Email Preview */}
                <div className="rounded-xl bg-slate-50 border border-slate-200 text-xs">
                  <div className="px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2">
                    <div className="text-slate-700 truncate max-w-2xl">
                      <span className="font-bold uppercase text-slate-500 mr-2">Subject:</span>
                      <span className="font-medium">{activePreviewDraft.subject}</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setRfqPreviewExpanded((prev) => !prev)}
                      className="px-2.5 py-1 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-[11px] font-semibold text-slate-700 shrink-0"
                    >
                      {rfqPreviewExpanded ? 'Hide Preview' : 'Preview Email'}
                    </button>
                  </div>
                  {rfqPreviewExpanded && (
                    <div className="px-3.5 pb-3.5 pt-1 border-t border-slate-200 space-y-2">
                      {activeTargetPorts.length > 1 && (
                        <div className="flex flex-wrap gap-1.5 pt-1">
                          {activeTargetPorts.map((pName) => (
                            <button
                              key={pName}
                              type="button"
                              onClick={() => setRfqPreviewPort(pName)}
                              className={`px-2.5 py-1 rounded-md text-[11px] font-semibold border ${
                                previewPortName === pName
                                  ? 'bg-slate-900 text-white border-slate-900'
                                  : 'bg-white text-slate-600 border-slate-300 hover:bg-slate-100'
                              }`}
                            >
                              {pName}
                            </button>
                          ))}
                        </div>
                      )}
                      <pre className="p-3 rounded-lg bg-white border border-slate-200 font-mono text-[11px] text-slate-800 whitespace-pre-wrap">
                        {activePreviewDraft.body}
                      </pre>
                    </div>
                  )}
                </div>

                <div className="flex items-center justify-between gap-3 pt-3 border-t border-slate-200">
                  <button onClick={() => openEnquiryDetails(selectedEnquiry)} className="px-4 py-2 rounded-lg border border-slate-300 text-xs font-semibold hover:bg-slate-50">
                    Back
                  </button>
                  <button
                    onClick={() => handleSendRfq(activeTargetPorts, activeGradeNames, rfqRouteAllSuppliersAllPorts)}
                    disabled={sendingRfq || selectableEmails.length === 0}
                    className="px-5 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 disabled:opacity-50 disabled:cursor-not-allowed text-white text-xs font-semibold flex items-center gap-2"
                  >
                    <Send className="w-3.5 h-3.5" />
                    {sendingRfq
                      ? 'Sending RFQ...'
                      : selectableEmails.length === 0
                      ? `Already Sent (${activeTargetPortCsv})`
                      : activeTargetPorts.length > 1
                      ? `Send ${activeTargetPorts.length} Port RFQs → ${selectableEmails.length} Supplier${selectableEmails.length === 1 ? '' : 's'}`
                      : `Send RFQ (${activeTargetPorts[0]} • ${activeGradeNames.join(', ')}) → ${selectableEmails.length} Supplier${selectableEmails.length === 1 ? '' : 's'}`}
                  </button>
                </div>
              </div>
            );
          })()}

          {/* RFQ MANAGEMENT & AUTO SUPPLIER QUOTES */}
          {tab === 'rfqs' && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 max-w-full">
              <div className="lg:col-span-3 bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-sm h-fit">
                <div className="px-4 py-3.5 border-b border-slate-200 font-semibold text-sm">
                  RFQs{awaitingRfqsCount > 0 ? ` (${awaitingRfqsCount} Awaiting)` : ''}
                </div>
                <div className="divide-y divide-slate-100">
                  {rfqs.map((r) => {
                    const rSorted = getSortedQuotesForRfq(r.id).filter((q) => Number(q.quoted_price_mt) > 0);
                    const rBest = rSorted[0];
                    const linkedEnqForRfq = r.enquiry_id ? enquiries.find((e) => e.id === r.enquiry_id) : null;
                    const isSupersededRfq = Boolean(
                      linkedEnqForRfq && Number(r.enquiry_revision || 1) < Number(linkedEnqForRfq.revision || 1)
                    );
                    return (
                      <div
                        key={r.id}
                        onClick={() => setSelectedRfqId(r.id)}
                        className={`p-4 cursor-pointer transition ${activeRfq?.id === r.id ? 'bg-blue-50/80 border-l-4 border-l-blue-600' : 'hover:bg-slate-50'}`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="font-bold text-xs text-blue-700">{r.id}</span>
                            {Number(r.enquiry_revision || 1) > 1 && (
                              <span className="text-[10px] px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 border border-indigo-200 font-bold">
                                Rev {r.enquiry_revision}
                              </span>
                            )}
                            {isSupersededRfq && (
                              <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 border border-amber-300 font-bold" title={`Enquiry is now at Rev ${linkedEnqForRfq.revision}`}>
                                Outdated (Rev {r.enquiry_revision || 1})
                              </span>
                            )}
                          </div>
                          <div className="flex items-center gap-1.5">
                            {r.dispatch_status === 'FAILED' && (
                              <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-red-100 text-red-700 border border-red-200 font-bold" title={r.dispatch_error || 'SMTP send failed'}>
                                Failed
                              </span>
                            )}
                            <span className={`text-[11px] px-2 py-0.5 rounded-full font-medium ${
                              r.status === 'Partially Quoted'
                                ? 'bg-amber-100 text-amber-900 border border-amber-300 font-semibold'
                                : 'bg-slate-100'
                            }`}>{r.status}</span>
                            <button
                              onClick={(e) => {
                                e.stopPropagation();
                                handleDeleteRfq(r.id);
                              }}
                              className="p-1 rounded text-slate-400 hover:text-red-600 hover:bg-red-50"
                              title="Delete RFQ"
                            >
                              <Trash2 className="w-3 h-3" />
                            </button>
                          </div>
                        </div>
                        <div className="text-sm font-semibold text-slate-900 mt-1">{r.vessel_name} • {r.port}</div>
                        <div className="text-xs text-slate-500 mt-0.5 space-y-0.5">
                          <div>{r.enquiry_id ? `${r.enquiry_id} • ` : ''}{getRfqGradeLines(r).length} Fuel Grade{getRfqGradeLines(r).length > 1 ? 's' : ''}</div>
                          <div className="flex flex-wrap gap-1 pt-0.5">
                            {getRfqGradeLines(r).map((ln, idx) => {
                              const gU = (ln.product || '').trim().toUpperCase();
                              const isQuotedG = Array.isArray(r.quoted_grades) && r.quoted_grades.includes(gU);
                              const isPendingG = Array.isArray(r.pending_grades) && r.pending_grades.includes(gU) && (r.quoted_grades?.length || 0) > 0;
                              return (
                                <span
                                  key={idx}
                                  className={`px-1.5 py-0.5 rounded border text-[10px] font-semibold ${
                                    isQuotedG
                                      ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                                      : isPendingG
                                      ? 'bg-amber-50 text-amber-800 border-amber-300'
                                      : 'bg-slate-100 text-slate-700 border-slate-200'
                                  }`}
                                >
                                  {isQuotedG ? '✓ ' : isPendingG ? '⏳ ' : ''}{ln.product}: {formatQtyRange(ln.min_qty, ln.max_qty, ln.uom || 'MT')}
                                </span>
                              );
                            })}
                          </div>
                        </div>
                        <div className="flex items-center justify-between mt-2">
                          <span className="text-[11px] text-slate-400">{formatLocalDateTime(r.created_at)}</span>
                          {rBest && (
                            <span className="text-[11px] font-bold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-full border border-emerald-200">
                              Lowest: {rBest.currency} {rBest.quoted_price_mt}/MT
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="lg:col-span-9 bg-white rounded-2xl border border-slate-200 p-6 shadow-sm">
                {!activeRfq ? (
                  <div className="text-sm text-slate-500 text-center py-10">No RFQs dispatched yet.</div>
                ) : (
                  <div className="space-y-5">
                    {(() => {
                      const linkedEnq = enquiries.find((e) => e.id === activeRfq.enquiry_id);
                      return linkedEnq ? renderWorkflowStepper(linkedEnq) : null;
                    })()}
                    <div className="border-b border-slate-200 pb-4 flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <div className="flex items-center gap-2 flex-wrap">
                          <h3 className="text-lg font-bold text-slate-900">{activeRfq.id} — {activeRfq.vessel_name} ({activeRfq.port})</h3>
                          {Number(activeRfq.enquiry_revision || 1) > 1 && (
                            <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700 border border-indigo-200">
                              Enq Rev {activeRfq.enquiry_revision}
                            </span>
                          )}
                          {(() => {
                            const linkedEnq = activeRfq.enquiry_id ? enquiries.find((e) => e.id === activeRfq.enquiry_id) : null;
                            if (!linkedEnq || Number(activeRfq.enquiry_revision || 1) >= Number(linkedEnq.revision || 1)) return null;
                            return (
                              <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-amber-100 text-amber-900 border border-amber-300">
                                ⚠ Outdated — Enquiry is now Rev {linkedEnq.revision}
                              </span>
                            );
                          })()}
                          {activeRfq.dispatch_status === 'FAILED' && (
                            <span className="text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-red-50 text-red-700 border border-red-200" title={activeRfq.dispatch_error || ''}>
                              ⚠ SMTP Failed
                            </span>
                          )}
                          {activeRfq.dispatch_status === 'NOT_CONFIGURED' && (
                            <span className="text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-amber-50 text-amber-800 border border-amber-200">
                              SMTP Not Configured
                            </span>
                          )}
                          {activeRfq.enquiry_id && (
                            <button
                              onClick={() => {
                                const linked = enquiries.find((e) => e.id === activeRfq.enquiry_id);
                                if (linked) openEnquiryDetails(linked);
                              }}
                              className="text-xs font-semibold text-blue-600 bg-blue-50 px-2.5 py-0.5 rounded-full border border-blue-200 hover:bg-blue-100"
                            >
                              Enquiry: {activeRfq.enquiry_id} →
                            </button>
                          )}
                        </div>
                        <p className="text-xs text-slate-500 mt-1">
                          Sent to: {(activeRfq.suppliers || []).map((s) => s.supplier_email).join(', ')} • {formatLocalDateTime(activeRfq.created_at)}
                        </p>
                        <div className="flex flex-wrap gap-1.5 mt-2">
                          {getRfqGradeLines(activeRfq).map((ln, idx) => {
                            const gU = (ln.product || '').trim().toUpperCase();
                            const isQuotedG = Array.isArray(activeRfq.quoted_grades) && activeRfq.quoted_grades.includes(gU);
                            const isPendingG = Array.isArray(activeRfq.pending_grades) && activeRfq.pending_grades.includes(gU);
                            return (
                              <span
                                key={idx}
                                className={`px-2 py-0.5 rounded-md border text-[11px] font-bold ${
                                  isQuotedG
                                    ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                                    : isPendingG && (activeRfq.quoted_grades?.length || 0) > 0
                                    ? 'bg-amber-50 text-amber-800 border-amber-300'
                                    : 'bg-indigo-50 text-indigo-800 border-indigo-200'
                                }`}
                              >
                                {isQuotedG ? '✓ ' : isPendingG && (activeRfq.quoted_grades?.length || 0) > 0 ? '⏳ Pending: ' : ''}
                                {ln.product}: {formatQtyRange(ln.min_qty, ln.max_qty, ln.uom || 'MT')}
                              </span>
                            );
                          })}
                        </div>
                      </div>
                      <div className="flex items-center gap-2 flex-wrap">
                        {activeRfq.enquiry_id && (
                          <div className="inline-flex rounded-lg border border-slate-200 p-0.5 bg-slate-100 text-xs">
                            <button
                              onClick={() => setCompareScope('reference')}
                              className={`px-2.5 py-1 rounded-md font-medium transition ${
                                compareScope === 'reference' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                              }`}
                            >
                              All Quotes for {activeRfq.enquiry_id}
                            </button>
                            <button
                              onClick={() => setCompareScope('rfq')}
                              className={`px-2.5 py-1 rounded-md font-medium transition ${
                                compareScope === 'rfq' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                              }`}
                            >
                              Only {activeRfq.id}
                            </button>
                          </div>
                        )}
                        {(activeRfq.dispatch_status === 'FAILED' || activeRfq.dispatch_status === 'NOT_CONFIGURED') && (
                          <button
                            type="button"
                            disabled={retryingRfqId === activeRfq.id}
                            onClick={() => handleRetryRfqSend(activeRfq.id)}
                            className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 disabled:opacity-60 text-white text-xs font-semibold"
                          >
                            {retryingRfqId === activeRfq.id ? 'Retrying...' : 'Retry Send RFQ'}
                          </button>
                        )}
                        <button onClick={handleSyncMailbox} className="px-3 py-1.5 rounded-lg border border-slate-300 text-xs font-medium hover:bg-slate-50">
                          Check Replies Now
                        </button>
                      </div>
                    </div>

                    {/* Best (Lowest) Quote Suggestions Per Fuel Grade */}
                    {(() => {
                      const allReferenceQuotes = activeRfq.enquiry_id
                        ? getSortedQuotesForReference(activeRfq.enquiry_id)
                        : getSortedQuotesForRfq(activeRfq.id);
                      const linkedEnq = enquiries.find((e) => e.id === activeRfq.enquiry_id);
                      const requestedGradesSet = new Set(
                        getRfqGradeLines(linkedEnq || activeRfq).map((gl) => (gl.product || '').trim().toUpperCase()).filter(Boolean)
                      );
                      const isRequestedQuote = (q) => {
                        if ((q.attachment_summary || '').toUpperCase().includes('GRADE MISMATCH')) return false;
                        if (requestedGradesSet.size === 0) return true;
                        return requestedGradesSet.has(normalizeQuoteGrade(q));
                      };
                      const cov = getRequestedGradeCoverage(linkedEnq || activeRfq, allReferenceQuotes.filter(isRequestedQuote));
                      const allGradeGroups = cov.groupsByRequestedGrade;
                      const groupsWithLowest = allGradeGroups.filter((g) => g.lowestQuote);
                      if (groupsWithLowest.length === 0) return null;
                      const totalValidReplies = allReferenceQuotes.filter((q) => isRequestedQuote(q) && Number(q.quoted_price_mt) > 0).length;
                      return (
                        <div className="p-4 rounded-xl bg-gradient-to-r from-emerald-50 to-teal-50 border border-emerald-200 space-y-3">
                          <div className="flex flex-wrap items-center justify-between gap-3">
                            <div className="flex items-center gap-2.5">
                              <div className="w-9 h-9 rounded-xl bg-emerald-600 text-white flex items-center justify-center shrink-0">
                                <Award className="w-4 h-4" />
                              </div>
                              <div>
                                <div className="text-xs font-bold uppercase tracking-wider text-emerald-900">
                                  Best (Lowest) Quote Suggestions — Per Grade
                                </div>
                                <div className="text-[11px] text-emerald-800">
                                  {totalValidReplies} supplier {totalValidReplies === 1 ? 'price' : 'prices'} compared • {cov.quotedGrades.length} of {cov.requestedGrades.length || allGradeGroups.length} requested grade{(cov.requestedGrades.length || allGradeGroups.length) === 1 ? '' : 's'} quoted
                                  {cov.pendingGrades.length > 0 ? ` • Pending: ${cov.pendingGrades.join(', ')}` : ' • Tap any supplier name to read emails'}
                                </div>
                              </div>
                            </div>
                            {linkedEnq && Number(linkedEnq.cost_price_mt) > 0 && (() => {
                              const offerAlreadySent = Boolean(
                                linkedEnq.offer_sent_at ||
                                linkedEnq.confirmed_at ||
                                linkedEnq.status === 'Offer Sent to Customer' ||
                                linkedEnq.status === 'Confirmed' ||
                                linkedEnq.status === 'Confirmed / Stem Fixed'
                              );
                              const supConfirmed = supplierConfirmations.some((c) => c.enquiry_id === linkedEnq.id);
                              return (
                                <div className="flex flex-wrap items-center gap-2">
                                  <button
                                    type="button"
                                    disabled={supConfirmed}
                                    onClick={() => openSupplierConfirmModal(linkedEnq)}
                                    className={`px-3.5 py-2 rounded-lg text-xs font-semibold flex items-center gap-1.5 ${
                                      supConfirmed
                                        ? 'bg-slate-100 text-slate-400 border border-slate-200 cursor-not-allowed'
                                        : 'bg-emerald-700 hover:bg-emerald-800 text-white shadow-sm'
                                    }`}
                                    title="Send 1 email if 1 supplier won, or separate emails if different suppliers won"
                                  >
                                    <Send className="w-3.5 h-3.5" />
                                    {supConfirmed ? '✓ Supplier Confirmed' : 'Confirm Supplier(s) →'}
                                  </button>
                                  <button
                                    type="button"
                                    disabled={offerAlreadySent}
                                    onClick={() => openCustomerOfferModal(linkedEnq)}
                                    className={`px-3.5 py-2 rounded-lg text-xs font-semibold flex items-center gap-1.5 ${
                                      offerAlreadySent
                                        ? 'bg-slate-100 text-slate-400 border border-slate-200 cursor-not-allowed'
                                        : 'bg-blue-600 hover:bg-blue-700 text-white shadow-sm'
                                    }`}
                                  >
                                    <Send className="w-3.5 h-3.5" />
                                    {offerAlreadySent ? '✓ Offer Sent' : 'Enter Selling Price & Send Offer →'}
                                  </button>
                                </div>
                              );
                            })()}
                          </div>

                          <div className={`grid gap-3 ${allGradeGroups.length === 1 ? 'grid-cols-1' : allGradeGroups.length === 2 ? 'grid-cols-1 md:grid-cols-2' : 'grid-cols-1 md:grid-cols-3'}`}>
                            {allGradeGroups.map((grp) => {
                              if (!grp.lowestQuote) {
                                return (
                                  <div key={grp.grade} className="bg-amber-50/90 rounded-xl p-3.5 border border-amber-300 shadow-xs flex flex-col justify-between gap-2.5">
                                    <div>
                                      <div className="flex items-center justify-between gap-2">
                                        <span className="inline-block px-2 py-0.5 rounded bg-amber-800 text-white text-[10px] font-bold">
                                          {grp.grade}
                                        </span>
                                        <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-900 border border-amber-300 text-[10px] font-bold">
                                          Pending
                                        </span>
                                      </div>
                                      <div className="text-sm font-bold text-amber-950 mt-2">
                                        Awaiting Supplier Quote
                                      </div>
                                      {grp.line && (
                                        <div className="text-xs text-amber-900 mt-0.5">
                                          Requested Qty: {formatQtyRange(grp.line.min_qty, grp.line.max_qty, grp.line.uom || 'MT')}
                                        </div>
                                      )}
                                    </div>
                                    <div className="text-[11px] text-amber-800">
                                      No supplier has quoted {grp.grade} yet.
                                    </div>
                                  </div>
                                );
                              }
                              const bestQ = grp.lowestQuote;
                              const spread =
                                grp.highestQuote && Number(grp.highestQuote.quoted_price_mt) > Number(bestQ.quoted_price_mt)
                                  ? (Number(grp.highestQuote.quoted_price_mt) - Number(bestQ.quoted_price_mt)).toFixed(2)
                                  : null;
                              const isBestAccepted = grp.acceptedQuote && grp.acceptedQuote.id === bestQ.id;
                              return (
                                <div key={grp.grade} className="bg-white rounded-xl p-3.5 border border-emerald-200 shadow-xs flex flex-col justify-between gap-2.5">
                                  <div className="flex items-start justify-between gap-2">
                                    <div>
                                      <div className="flex items-center gap-1.5 flex-wrap">
                                        <span className="inline-block px-2 py-0.5 rounded bg-slate-900 text-white text-[10px] font-bold">
                                          {grp.grade}
                                        </span>
                                        {(() => {
                                          const bPort = (rfqs.find((r) => r.id === bestQ.rfq_id)?.port || '').trim();
                                          if (!bPort || splitCsvTokens(linkedEnq?.port).length <= 1) return null;
                                          return (
                                            <span className="inline-block px-2 py-0.5 rounded bg-indigo-50 text-indigo-700 border border-indigo-200 text-[10px] font-bold">
                                              {bPort}
                                            </span>
                                          );
                                        })()}
                                      </div>
                                      <div className="text-lg font-extrabold text-emerald-700 mt-1.5">
                                        {bestQ.currency} {Number(bestQ.quoted_price_mt).toFixed(2)}
                                        <span className="text-xs font-semibold text-slate-500 ml-1">/ MT</span>
                                      </div>
                                    </div>
                                    {spread && (
                                      <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[10px] font-bold">
                                        Saves {bestQ.currency} {spread}/MT
                                      </span>
                                    )}
                                  </div>
                                  <div className="text-xs text-slate-600 space-y-1">
                                    <div>
                                      Best Supplier:{' '}
                                      <button
                                        type="button"
                                        onClick={() => openSupplierEmailModal(bestQ.supplier_name, bestQ.supplier_email, bestQ.rfq_id, bestQ)}
                                        className="font-bold text-blue-700 hover:underline inline-flex items-center gap-1"
                                        title="View RFQ sent & supplier reply email"
                                      >
                                        <Mail className="w-3 h-3" />
                                        {bestQ.supplier_name}
                                      </button>
                                    </div>
                                    {bestQ.offered_qty_mt != null && Number(bestQ.offered_qty_mt) > 0 && (
                                      <div className={bestQ.qty_shortfall ? 'text-amber-800 font-semibold' : 'text-slate-500'}>
                                        Qty: {bestQ.offered_qty_mt} MT {bestQ.qty_shortfall ? '(Partial Qty ⚠)' : ''}
                                      </div>
                                    )}
                                  </div>
                                  <div className="pt-1">
                                    {isBestAccepted ? (
                                      <span className="w-full py-1.5 rounded-lg bg-emerald-100 text-emerald-800 border border-emerald-300 text-[11px] font-bold flex items-center justify-center gap-1">
                                        <CheckCircle2 className="w-3.5 h-3.5" /> Accepted for {grp.grade}
                                      </span>
                                    ) : (
                                      <button
                                        type="button"
                                        onClick={() => handleAcceptQuote(bestQ)}
                                        className="w-full py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-semibold"
                                      >
                                        {grp.acceptedQuote ? `Switch ${grp.grade} to Best` : `Accept Best ${grp.grade}`}
                                      </button>
                                    )}
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })()}

                    {/* Simple Supplier Quote Comparison Matrix (Grouped by Fuel Grade) */}
                    {(() => {
                      const linkedEnqRfq = enquiries.find((e) => e.id === activeRfq.enquiry_id);
                      const reqSortedQuotes = sortedActiveQuotes.filter((q) => !isOutOfScopeGradeQuote(q, linkedEnqRfq || activeRfq));
                      const outOfScopeQuotes = sortedActiveQuotes.filter((q) => isOutOfScopeGradeQuote(q, linkedEnqRfq || activeRfq));
                      const scopeRfqIdsSet = new Set(scopeRfqs.map((r) => r.id));
                      const supersededCount = quotes.filter((q) => scopeRfqIdsSet.has(q.rfq_id) && q.is_latest === false).length;
                      return (
                        <>
                          <div>
                            <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
                              <div>
                                <h4 className="text-xs font-bold uppercase text-slate-600">
                                  Supplier Quote Comparison{awaitingSuppliersForScope.length > 0 ? ` (${awaitingSuppliersForScope.length} awaiting)` : ''}
                                </h4>
                                <p className="text-[11px] text-slate-500 mt-0.5">
                                  Compare each supplier&apos;s latest offer per grade. Click a supplier name to view the email thread, accept the winning quote, then set your customer selling price.
                                </p>
                              </div>
                              {supersededCount > 0 && (
                                <label
                                  title="Show earlier superseded supplier quote rounds (v1, v2) alongside the latest offer"
                                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-xs font-semibold cursor-pointer select-none transition ${
                                    showSupersededQuotes
                                      ? 'bg-slate-900 text-white border-slate-900'
                                      : 'bg-white text-slate-600 border-slate-300 hover:bg-slate-50'
                                  }`}
                                >
                                  <input
                                    type="checkbox"
                                    checked={showSupersededQuotes}
                                    onChange={(e) => setShowSupersededQuotes(e.target.checked)}
                                    className="rounded border-slate-300"
                                  />
                                  <span>Include Earlier Quote Rounds ({supersededCount})</span>
                                </label>
                              )}
                            </div>
                            <div className="overflow-x-auto border border-slate-200 rounded-xl">
                              <table className="w-full text-left text-xs">
                                <thead className="bg-slate-50 text-slate-500 uppercase border-b border-slate-200">
                                  <tr>
                                    <th className="px-4 py-3">Supplier (Tap to View Email)</th>
                                    <th className="px-4 py-3">Grade</th>
                                    <th className="px-4 py-3">Offered Price / MT</th>
                                    <th className="px-4 py-3">Offered Qty</th>
                                    <th className="px-4 py-3">Validity &amp; Terms</th>
                                    <th className="px-4 py-3 text-right">Action</th>
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-slate-100">
                                  {getRequestedGradeCoverage(linkedEnqRfq || activeRfq, reqSortedQuotes).groupsByRequestedGrade.map((grp) => (
                              <React.Fragment key={grp.grade}>
                                <tr className="bg-slate-100/90 border-y border-slate-200">
                                  <td colSpan={6} className="px-4 py-2 text-[11px] font-bold uppercase tracking-wider text-slate-700">
                                    Fuel Grade: {grp.grade} ({grp.quotes.length} {grp.quotes.length === 1 ? 'quote' : 'quotes'})
                                    {grp.lowestQuote ? ` • Best: ${grp.lowestQuote.supplier_name} @ ${grp.lowestQuote.currency} ${Number(grp.lowestQuote.quoted_price_mt).toFixed(2)}/MT` : ' • Pending Quote'}
                                    {grp.acceptedQuote ? ` • Accepted: ${grp.acceptedQuote.supplier_name}` : ''}
                                  </td>
                                </tr>
                                {grp.quotes.length === 0 ? (
                                  <tr className="bg-amber-50/40 text-amber-900">
                                    <td className="px-4 py-3 italic" colSpan={5}>
                                      No supplier quote received yet for {grp.grade}
                                      {grp.line ? ` (${formatQtyRange(grp.line.min_qty, grp.line.max_qty, grp.line.uom || 'MT')})` : ''}
                                    </td>
                                    <td className="px-4 py-3 text-right">
                                      <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 border border-amber-300 text-[10px] font-semibold">
                                        Pending
                                      </span>
                                    </td>
                                  </tr>
                                ) : grp.quotes.map((q) => {
                                  const isLowest = grp.lowestQuote && q.id === grp.lowestQuote.id;
                                  const isAccepted = q.status === 'ACCEPTED';
                                  const gradeHasAccepted = Boolean(grp.acceptedQuote);
                                  const numericCost = Number(q.quoted_price_mt || 0);
                                  const linkedEnqForScope = enquiries.find((e) => e.id === activeRfq.enquiry_id);
                                  const reqGradesForScope = new Set(
                                    getRfqGradeLines(linkedEnqForScope || activeRfq).map((gl) => (gl.product || '').trim().toUpperCase()).filter(Boolean)
                                  );
                                  const isWrongGrade =
                                    (q.attachment_summary || '').toUpperCase().includes('GRADE MISMATCH') ||
                                    (reqGradesForScope.size > 0 && !reqGradesForScope.has(grp.grade));
                                  const delta =
                                    grp.lowestQuote && numericCost > 0 && !isLowest
                                      ? (quoteToUsd(q) - quoteToUsd(grp.lowestQuote)).toFixed(2)
                                      : null;

                                  return (
                                    <tr
                                      key={q.id}
                                      className={
                                        isAccepted
                                          ? 'bg-emerald-50/70'
                                          : isLowest
                                          ? 'bg-emerald-50/30'
                                          : 'hover:bg-slate-50/60'
                                      }
                                    >
                                      <td className="px-4 py-3.5 align-top">
                                        <div className="font-bold text-slate-900 flex items-center gap-1.5 flex-wrap">
                                          <button
                                            type="button"
                                            onClick={() => openSupplierEmailModal(q.supplier_name, q.supplier_email, q.rfq_id, q)}
                                            className="text-blue-700 hover:underline inline-flex items-center gap-1 text-left"
                                            title="Tap to view RFQ sent & supplier reply email"
                                          >
                                            <Mail className="w-3.5 h-3.5 shrink-0" />
                                            <span>{q.supplier_name}</span>
                                          </button>
                                          {isLowest && (
                                            <span className="px-1.5 py-0.5 rounded-full bg-emerald-600 text-white text-[10px] font-bold">
                                              ★ BEST
                                            </span>
                                          )}
                                          {isAccepted && (
                                            <span className="px-1.5 py-0.5 rounded-full bg-slate-900 text-white text-[10px] font-bold">
                                              ✓ ACCEPTED
                                            </span>
                                          )}
                                          {Number(q.version || 1) > 1 && (
                                            <span className="px-1.5 py-0.5 rounded bg-blue-50 text-blue-700 border border-blue-200 text-[10px] font-bold">
                                              v{q.version}
                                            </span>
                                          )}
                                          {q.is_latest === false && (
                                            <span className="px-1.5 py-0.5 rounded bg-slate-200 text-slate-600 text-[10px] font-semibold">
                                              SUPERSEDED
                                            </span>
                                          )}
                                          {isWrongGrade && (
                                            <span className="px-1.5 py-0.5 rounded bg-red-100 text-red-800 border border-red-300 text-[10px] font-bold">
                                              ✕ Not Requested on RFQ
                                            </span>
                                          )}
                                          {q.ambiguous_rfq && (
                                            <button
                                              type="button"
                                              onClick={() => openQuoteReviewModal(q)}
                                              className="px-1.5 py-0.5 rounded bg-rose-50 text-rose-700 border border-rose-200 text-[10px] font-bold hover:bg-rose-100"
                                            >
                                              ⚠ Verify RFQ Link
                                            </button>
                                          )}
                                        </div>
                                        <div className="text-[11px] text-slate-500 mt-0.5 flex items-center gap-1.5 flex-wrap">
                                          <span>{q.supplier_email} • {q.rfq_id}</span>
                                          {(() => {
                                            const qPort = (rfqs.find((r) => r.id === q.rfq_id)?.port || '').trim();
                                            const parentPorts = linkedEnqForScope ? splitCsvTokens(linkedEnqForScope.port) : [];
                                            if (!qPort || parentPorts.length <= 1) return null;
                                            return (
                                              <span className="px-1.5 py-0.2 rounded bg-indigo-50 text-indigo-700 border border-indigo-200 text-[10px] font-bold">
                                                {qPort}
                                              </span>
                                            );
                                          })()}
                                        </div>
                                        {(() => {
                                          const supPending = getSupplierPendingGradesForQuote(q);
                                          if (supPending.length === 0) return null;
                                          return (
                                            <div className="text-[10px] font-semibold text-amber-800 mt-0.5">
                                              ⏳ Pending from this supplier: {supPending.join(', ')}
                                            </div>
                                          );
                                        })()}
                                        {q.attachment_summary && (
                                          <div className="text-[10px] font-semibold text-purple-700 mt-0.5">
                                            📎 {q.attachment_summary}
                                          </div>
                                        )}
                                      </td>
                                      <td className="px-4 py-3.5 align-top">
                                        <span className="px-2 py-0.5 rounded bg-indigo-50 text-indigo-700 border border-indigo-200 font-bold text-[11px]">
                                          {grp.grade}
                                        </span>
                                      </td>
                                      <td className="px-4 py-3.5 align-top">
                                        {numericCost > 0 ? (
                                          <div className="font-bold text-slate-900 text-sm whitespace-nowrap">
                                            {q.currency} {numericCost.toFixed(2)} / MT
                                          </div>
                                        ) : (
                                          <span className="text-amber-700 font-semibold">Missing Price</span>
                                        )}
                                        {numericCost > 0 && (q.currency || 'USD').toUpperCase() !== 'USD' && (
                                          <div className="text-[10px] text-indigo-700 font-semibold mt-0.5">
                                            ≈ USD {quoteToUsd(q).toFixed(2)}/MT
                                          </div>
                                        )}
                                        {delta && Number(delta) > 0 && (
                                          <div className="text-[10px] text-amber-700 font-semibold mt-0.5">
                                            +USD {delta}/MT vs lowest
                                          </div>
                                        )}
                                      </td>
                                      <td className="px-4 py-3.5 align-top whitespace-nowrap">
                                        {q.offered_qty_mt != null && Number(q.offered_qty_mt) > 0 ? (
                                          <span
                                            className={`text-[11px] font-bold inline-block px-2 py-0.5 rounded border ${
                                              q.qty_shortfall
                                                ? 'bg-amber-100 text-amber-900 border-amber-300'
                                                : 'bg-slate-100 text-slate-700 border-slate-200'
                                            }`}
                                          >
                                            {q.qty_shortfall
                                              ? `⚠ Partial: ${q.offered_qty_mt} MT`
                                              : `${q.offered_qty_mt} MT`}
                                          </span>
                                        ) : (
                                          <span className="text-slate-400">Standard</span>
                                        )}
                                      </td>
                                      <td className="px-4 py-3.5 align-top max-w-[220px]">
                                        <div className="text-slate-800 font-medium">{q.validity || 'No validity noted'}</div>
                                        <div className="text-[11px] text-slate-500 mt-0.5">{q.terms || 'Standard terms'}</div>
                                      </td>
                                      <td className="px-4 py-3.5 align-top text-right">
                                        <div className="inline-flex items-center gap-1.5">
                                          {isAccepted ? (
                                            <span className="px-2.5 py-1.5 rounded-lg bg-emerald-100 text-emerald-800 border border-emerald-300 text-[11px] font-bold flex items-center gap-1">
                                              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" /> Accepted
                                            </span>
                                          ) : (
                                            <button
                                              disabled={numericCost <= 0 || isWrongGrade}
                                              onClick={() => handleAcceptQuote(q)}
                                              className={`px-3 py-1.5 rounded-lg text-[11px] font-semibold flex items-center gap-1 transition disabled:opacity-40 disabled:cursor-not-allowed ${
                                                gradeHasAccepted
                                                  ? 'bg-slate-800 hover:bg-slate-900 text-white'
                                                  : 'bg-emerald-600 hover:bg-emerald-700 text-white'
                                              }`}
                                              title={isWrongGrade ? 'Unrequested fuel grade — cannot accept for this RFQ' : undefined}
                                            >
                                              <Check className="w-3 h-3" />
                                              {isWrongGrade ? 'Not Requested' : gradeHasAccepted ? 'Switch' : 'Accept'}
                                            </button>
                                          )}
                                          <button
                                            type="button"
                                            onClick={() => openQuoteReviewModal(q)}
                                            className="px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-[11px] font-semibold"
                                            title="Edit quote price, validity or terms"
                                          >
                                            Edit
                                          </button>
                                          <button
                                            onClick={() => handleDeleteQuote(q.id)}
                                            className="p-1.5 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50"
                                            title="Delete quote"
                                          >
                                            <Trash2 className="w-3.5 h-3.5" />
                                          </button>
                                        </div>
                                      </td>
                                    </tr>
                                  );
                                })}
                              </React.Fragment>
                            ))}
                            {awaitingSuppliersForScope.map((sup) => (
                              <tr key={`${sup.rfq_id}-${sup.supplier_email}`} className="bg-slate-50/40 text-slate-500">
                                <td className="px-4 py-3">
                                  <button
                                    type="button"
                                    onClick={() => openSupplierEmailModal(sup.supplier_name, sup.supplier_email, sup.rfq_id, null)}
                                    className="font-semibold text-blue-700 hover:underline inline-flex items-center gap-1 text-left"
                                    title="View RFQ email sent to this supplier"
                                  >
                                    <Mail className="w-3 h-3 shrink-0" />
                                    <span>{sup.supplier_name}</span>
                                  </button>
                                  <div className="text-[11px] text-slate-400">{sup.supplier_email} • {sup.rfq_id}</div>
                                </td>
                                <td className="px-4 py-3">—</td>
                                <td className="px-4 py-3 italic">Awaiting Reply</td>
                                <td className="px-4 py-3">—</td>
                                <td className="px-4 py-3">—</td>
                                <td className="px-4 py-3 text-right">
                                  <span className="px-2 py-0.5 rounded-full bg-amber-50 text-amber-700 border border-amber-200 text-[10px] font-semibold">
                                    Pending
                                  </span>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>

                          {outOfScopeQuotes.length > 0 && (
                            <div className="p-4 rounded-xl bg-amber-50 border border-amber-200 space-y-2.5">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="text-xs font-bold text-amber-900 uppercase tracking-wide flex items-center gap-1.5">
                                  <AlertCircle className="w-4 h-4 text-amber-600 shrink-0" />
                                  Needs Review — Unrequested Grade(s) Not Requested on This RFQ ({outOfScopeQuotes.length})
                                </div>
                                <span className="text-[11px] text-amber-800">
                                  Excluded from Best Suggestions &amp; Acceptance — Review, Fix Grade, or Delete
                                </span>
                              </div>
                              <div className="space-y-2">
                                {outOfScopeQuotes.map((oq) => (
                                  <div key={oq.id} className="bg-white rounded-lg p-3 border border-amber-200 flex flex-wrap items-center justify-between gap-3 text-xs">
                                    <div>
                                      <div className="flex items-center gap-2 flex-wrap">
                                        <button
                                          type="button"
                                          onClick={() => openSupplierEmailModal(oq.supplier_name, oq.supplier_email, oq.rfq_id, oq)}
                                          className="font-bold text-blue-700 hover:underline inline-flex items-center gap-1"
                                        >
                                          <Mail className="w-3 h-3" />
                                          {oq.supplier_name}
                                        </button>
                                        <span className="px-2 py-0.5 rounded bg-red-100 text-red-800 border border-red-200 font-bold text-[10px]">
                                          {normalizeQuoteGrade(oq)} (Not Requested)
                                        </span>
                                        <span className="font-bold text-slate-900">
                                          {Number(oq.quoted_price_mt) > 0 ? `${oq.currency} ${Number(oq.quoted_price_mt).toFixed(2)} / MT` : 'No Price'}
                                        </span>
                                        {oq.offered_qty_mt && <span className="text-slate-500">• {oq.offered_qty_mt} MT</span>}
                                      </div>
                                      <div className="text-[11px] text-slate-500 mt-0.5">
                                        {oq.rfq_id} • {oq.attachment_summary || `Quoted ${normalizeQuoteGrade(oq)} by mistake`}
                                      </div>
                                    </div>
                                    <div className="flex items-center gap-1.5">
                                      <button
                                        type="button"
                                        onClick={() => openQuoteReviewModal(oq)}
                                        className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-[11px] font-semibold"
                                      >
                                        Review / Fix Grade
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => handleDeleteQuote(oq.id)}
                                        className="p-1.5 rounded-lg border border-red-200 text-red-600 hover:bg-red-50"
                                        title="Delete mismatched quote"
                                      >
                                        <Trash2 className="w-3.5 h-3.5" />
                                      </button>
                                    </div>
                                  </div>
                                ))}
                              </div>
                            </div>
                          )}
                        </>
                      );
                    })()}

                    {/* Clean Supplier Reply Messages */}
                    {sortedActiveQuotes.length > 0 && (
                      <div className="space-y-2.5">
                        <h4 className="text-xs font-bold uppercase text-slate-600">Cleaned Supplier Reply Messages</h4>
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                          {sortedActiveQuotes.map((q) => (
                            <div key={`msg-${q.id}`} className="p-3.5 rounded-xl border border-slate-200 bg-slate-50/70 text-xs">
                              <div className="flex items-center justify-between gap-2 mb-1">
                                <span className="font-bold text-slate-900">{q.supplier_name} ({q.rfq_id})</span>
                                <span className="text-[11px] text-slate-400">{formatLocalDateTime(q.received_at)}</span>
                              </div>
                              <pre className="whitespace-pre-wrap font-sans text-slate-700 leading-relaxed">{q.raw_reply || '—'}</pre>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* DRAFTS */}
          {tab === 'drafts' && (
            <div className="bg-white rounded-xl border border-slate-200 overflow-hidden max-w-5xl">
              <div className="px-6 py-4 border-b border-slate-200 font-semibold">Saved Draft Enquiries ({drafts.length})</div>
              {drafts.length === 0 ? (
                <div className="p-8 text-center text-sm text-slate-500">No saved drafts.</div>
              ) : (
                <div className="divide-y divide-slate-100">
                  {drafts.map((d) => (
                    <div key={d.id} className="p-4 flex items-center justify-between">
                      <div>
                        <div className="font-semibold text-sm">{d.form.customer_name || 'Unnamed Customer'} — {d.form.vessel_name || 'TBN'}</div>
                        <div className="text-xs text-slate-500">Port: {d.form.port || '—'} • Saved: {d.updatedAt}</div>
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          onClick={() => {
                            setForm({ ...createDefaultEnquiryForm(), ...d.form });
                            setProductRows(d.productRows?.length ? d.productRows : createDefaultProductRows());
                            setCreateEnquiryAttempted(false);
                            setEditingDraftId(d.id);
                            setEditingEnquiryId(null);
                            navigateTab('new-enquiry');
                          }}
                          className="px-3 py-1.5 rounded-lg bg-slate-900 text-white text-xs font-medium"
                        >
                          Continue Editing
                        </button>
                        <button
                          onClick={() => handleDeleteDraft(d.id)}
                          className="p-1.5 rounded-lg border border-slate-200 text-red-500 hover:bg-red-50"
                          title="Delete draft"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* CUSTOMERS */}
          {tab === 'customers' && (
            <div className="grid grid-cols-1 md:grid-cols-3 gap-6 max-w-6xl">
              <form onSubmit={handleAddCustomer} className="bg-white rounded-2xl border border-slate-200 p-5 space-y-3 h-fit shadow-sm">
                <h3 className="font-semibold text-slate-900">Create New Customer</h3>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Customer / Company Name *</label>
                  <input
                    required
                    value={custForm.name}
                    onChange={(e) => setCustForm({ ...custForm, name: e.target.value })}
                    placeholder="e.g. Keerthi Solutions"
                    className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Contact Person</label>
                  <input
                    value={custForm.contact_name}
                    onChange={(e) => setCustForm({ ...custForm, contact_name: e.target.value })}
                    placeholder="e.g. Operations / Chartering"
                    className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Email Address</label>
                  <input
                    type="email"
                    value={custForm.email}
                    onChange={(e) => setCustForm({ ...custForm, email: e.target.value })}
                    placeholder="bunkers@company.com"
                    className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Default Payment Term</label>
                  <select
                    value={custForm.payment_term}
                    onChange={(e) => setCustForm({ ...custForm, payment_term: e.target.value })}
                    className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm bg-white"
                  >
                    <option>Advance Payment</option>
                    <option>Cash Before Delivery</option>
                    <option>7 Days</option>
                    <option>15 Days</option>
                    <option>30 Days</option>
                    <option>45 Days</option>
                  </select>
                </div>
                <button type="submit" className="w-full py-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold">
                  Save Customer
                </button>
              </form>

              <div className="md:col-span-2 bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-sm">
                <div className="px-5 py-3.5 border-b border-slate-200 font-semibold text-sm">
                  Registered Customers ({customers.length})
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-sm text-left">
                    <thead className="bg-slate-50 text-xs text-slate-500 border-b border-slate-200">
                      <tr>
                        <th className="px-4 py-2.5">Customer</th>
                        <th className="px-4 py-2.5">Contact</th>
                        <th className="px-4 py-2.5">Email</th>
                        <th className="px-4 py-2.5">Payment Term</th>
                        <th className="px-4 py-2.5 text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {customers.map((c) => (
                        <tr key={c.id || c.name} className="hover:bg-slate-50/70">
                          <td className="px-4 py-3 font-medium text-slate-900">{c.name}</td>
                          <td className="px-4 py-3 text-xs text-slate-600">{c.contact || '—'}</td>
                          <td className="px-4 py-3 text-xs text-blue-600">{c.email || '—'}</td>
                          <td className="px-4 py-3 text-xs text-slate-600">{c.term || '30 Days'}</td>
                          <td className="px-4 py-3 text-right">
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => {
                                  setForm({
                                    ...createDefaultEnquiryForm(),
                                    customer_name: c.name,
                                    contact_name: c.contact || '',
                                    contact_email: c.email || '',
                                    payment_term: c.term || '30 Days',
                                  });
                                  setProductRows(createDefaultProductRows());
                                  setSelectedEmail(null);
                                  setEditingDraftId(null);
                                  setCreateEnquiryAttempted(false);
                                  navigateTab('new-enquiry');
                                }}
                                className="px-2.5 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-[11px] font-medium"
                              >
                                + New Enquiry
                              </button>
                              {c.id && (
                                <button
                                  type="button"
                                  onClick={() => handleDeleteCustomer(c.id)}
                                  className="text-red-500 hover:text-red-700 p-1"
                                  title="Delete customer"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* SUPPLIERS */}
          {tab === 'suppliers' && (() => {
            const selectedGradesList = splitCsvTokens(supForm.fuel_grades).map((g) => g.toUpperCase());
            const selectedPortsList = splitCsvTokens(supForm.ports);
            const selectedPortsLower = selectedPortsList.map((p) => p.toLowerCase());
            const availablePorts = Array.from(new Set(['Singapore', 'Fujairah', 'Rotterdam', 'Houston', 'Gibraltar', ...(ports || [])]));
            const toggleSupGrade = (grade) => {
              const gUp = grade.toUpperCase();
              const has = selectedGradesList.includes(gUp);
              const next = has ? selectedGradesList.filter((x) => x !== gUp) : [...selectedGradesList, gUp];
              setSupForm({ ...supForm, fuel_grades: next.join(', ') });
            };
            const toggleSupPort = (portName) => {
              const has = selectedPortsLower.includes(portName.toLowerCase());
              const next = has
                ? selectedPortsList.filter((x) => x.toLowerCase() !== portName.toLowerCase())
                : [...selectedPortsList, portName];
              setSupForm({ ...supForm, ports: next.join(', ') });
            };
            return (
              <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 max-w-6xl">
                <form noValidate onSubmit={handleAddSupplier} className="bg-white rounded-xl border border-slate-200 p-5 space-y-3 h-fit">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="font-semibold text-slate-900">
                      {editingSupplierId ? 'Edit Supplier' : 'Add Real Supplier'}
                    </h3>
                    {editingSupplierId && (
                      <button
                        type="button"
                        onClick={resetSupplierForm}
                        className="text-xs font-semibold text-slate-500 hover:text-slate-800"
                      >
                        Cancel Edit
                      </button>
                    )}
                  </div>
                  {supFormError && (
                    <div className="p-2.5 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700 font-medium">
                      {supFormError}
                    </div>
                  )}
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Supplier Name *</label>
                    <input
                      value={supForm.name}
                      onChange={(e) => {
                        setSupFormError('');
                        setSupForm({ ...supForm, name: e.target.value });
                      }}
                      placeholder="e.g. Supplier A"
                      className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Contact Person</label>
                    <input
                      value={supForm.contact_person}
                      onChange={(e) => setSupForm({ ...supForm, contact_person: e.target.value })}
                      placeholder="e.g. Trading Desk"
                      className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Real Email Address *</label>
                    <input
                      type="email"
                      value={supForm.email}
                      onChange={(e) => {
                        setSupFormError('');
                        setSupForm({ ...supForm, email: e.target.value });
                      }}
                      placeholder="supplier@company.com"
                      className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Supported Fuel Grades</label>
                    <div className="flex flex-wrap gap-1.5 mb-1.5">
                      {getAllFuelGradeOptions(selectedGradesList).map((g) => {
                        const active = selectedGradesList.includes(g.toUpperCase());
                        return (
                          <button
                            key={g}
                            type="button"
                            onClick={() => toggleSupGrade(g)}
                            className={`px-2 py-0.5 rounded-md text-[11px] font-semibold border ${
                              active
                                ? 'bg-slate-900 text-white border-slate-900'
                                : 'bg-white text-slate-600 border-slate-300 hover:bg-slate-50'
                            }`}
                          >
                            {active ? '✓ ' : '+ '}
                            {g}
                          </button>
                        );
                      })}
                    </div>
                    <div className="flex gap-1.5 mb-1.5">
                      <input
                        value={supNewFuelInput}
                        onChange={(e) => setSupNewFuelInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            const val = supNewFuelInput.trim();
                            if (!val) return;
                            registerCustomFuelGrade(val);
                            if (!selectedGradesList.includes(val.toUpperCase())) toggleSupGrade(val);
                            setSupNewFuelInput('');
                          }
                        }}
                        placeholder="Optional: add new fuel (e.g. Methanol)"
                        className="flex-1 border border-slate-300 rounded-lg px-2.5 py-1.5 text-xs"
                      />
                      <button
                        type="button"
                        onClick={() => {
                          const val = supNewFuelInput.trim();
                          if (!val) return;
                          registerCustomFuelGrade(val);
                          if (!selectedGradesList.includes(val.toUpperCase())) toggleSupGrade(val);
                          setSupNewFuelInput('');
                        }}
                        className="px-2.5 py-1.5 rounded-lg border border-indigo-300 bg-indigo-50 text-indigo-800 hover:bg-indigo-100 text-xs font-semibold shrink-0"
                      >
                        + Add Fuel
                      </button>
                    </div>
                    <input
                      value={supForm.fuel_grades}
                      onChange={(e) => setSupForm({ ...supForm, fuel_grades: e.target.value })}
                      placeholder="e.g. VLSFO, HSFO, MGO"
                      className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Supported Ports</label>
                    <div className="flex flex-wrap gap-1.5 mb-1.5">
                      {availablePorts.slice(0, 6).map((p) => {
                        const active = selectedPortsLower.includes(p.toLowerCase());
                        return (
                          <button
                            key={p}
                            type="button"
                            onClick={() => toggleSupPort(p)}
                            className={`px-2 py-0.5 rounded-md text-[11px] font-semibold border ${
                              active
                                ? 'bg-blue-700 text-white border-blue-700'
                                : 'bg-white text-slate-600 border-slate-300 hover:bg-slate-50'
                            }`}
                          >
                            {active ? '✓ ' : '+ '}
                            {p}
                          </button>
                        );
                      })}
                    </div>
                    <input
                      value={supForm.ports}
                      onChange={(e) => setSupForm({ ...supForm, ports: e.target.value })}
                      placeholder="e.g. Singapore, Fujairah, Rotterdam"
                      className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Default Margin (USD / MT)</label>
                    <input
                      type="number"
                      step="0.5"
                      value={supForm.default_margin}
                      onChange={(e) => setSupForm({ ...supForm, default_margin: e.target.value })}
                      placeholder="Optional (defaults to 0)"
                      className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm"
                    />
                  </div>
                  <button type="submit" className="w-full py-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold">
                    {editingSupplierId ? 'Update Supplier' : 'Save Supplier'}
                  </button>
                </form>

                <div className="lg:col-span-2 bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-sm">
                  <div className="px-5 py-3.5 border-b border-slate-200 font-semibold text-sm">Registered Suppliers ({suppliers.length})</div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm text-left">
                      <thead className="bg-slate-50 text-xs text-slate-500 border-b border-slate-200">
                        <tr>
                          <th className="px-4 py-2.5">Supplier</th>
                          <th className="px-4 py-2.5">Email</th>
                          <th className="px-4 py-2.5">Grades</th>
                          <th className="px-4 py-2.5">Ports</th>
                          <th className="px-4 py-2.5">Margin / MT (USD)</th>
                          <th className="px-4 py-2.5 text-right">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {suppliers.map((s) => {
                          const val = supMargins[s.id] !== undefined ? supMargins[s.id] : String(s.default_margin ?? 0);
                          const hasValidEmail = isValidEmailAddress(s.email);
                          return (
                            <tr key={s.id}>
                              <td className="px-4 py-3">
                                <div className="font-medium text-slate-900">{s.name}</div>
                                {s.contact_person && <div className="text-xs text-slate-500">{s.contact_person}</div>}
                              </td>
                              <td className="px-4 py-3">
                                {hasValidEmail ? (
                                  <span className="text-blue-600 text-xs">{s.email}</span>
                                ) : (
                                  <span className="px-2 py-0.5 rounded bg-red-50 text-red-700 border border-red-200 text-[11px] font-semibold">
                                    Invalid / Missing Email
                                  </span>
                                )}
                              </td>
                              <td className="px-4 py-3 text-xs text-slate-700 font-medium">{s.fuel_grades || '—'}</td>
                              <td className="px-4 py-3 text-xs text-slate-600">{s.ports || '—'}</td>
                              <td className="px-4 py-3">
                                <div className="flex items-center gap-1.5">
                                  <input
                                    type="number"
                                    step="0.5"
                                    value={val}
                                    onChange={(e) => setSupMargins({ ...supMargins, [s.id]: e.target.value })}
                                    className="w-20 border border-slate-300 rounded-lg px-2 py-1 text-xs font-semibold"
                                  />
                                  <button
                                    onClick={() => handleUpdateSupplierMargin(s.id, val)}
                                    className="px-2.5 py-1 rounded-lg bg-slate-900 text-white text-[11px] font-medium hover:bg-slate-800"
                                  >
                                    Save
                                  </button>
                                </div>
                              </td>
                              <td className="px-4 py-3 text-right whitespace-nowrap">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditingSupplierId(s.id);
                                    setSupFormError('');
                                    setSupForm({
                                      name: s.name || '',
                                      contact_person: s.contact_person || '',
                                      email: s.email || '',
                                      fuel_grades: s.fuel_grades || '',
                                      ports: s.ports || '',
                                      phone: s.phone || '',
                                      default_margin: String(s.default_margin ?? 0),
                                    });
                                  }}
                                  className="px-2 py-1 rounded border border-slate-300 text-[11px] font-semibold text-slate-700 hover:bg-slate-50 mr-1.5"
                                >
                                  Edit
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setConfirmDelete({
                                      type: 'supplier',
                                      id: s.id,
                                      label: `Remove supplier "${s.name}" (${s.email || 'no email'})? Any past RFQs/quotes remain preserved for history.`,
                                    })
                                  }
                                  className="text-red-500 hover:text-red-700 p-1 align-middle"
                                  title="Delete supplier"
                                >
                                  <Trash2 className="w-3.5 h-3.5 inline" />
                                </button>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            );
          })()}

          {/* SETTINGS */}
          {tab === 'settings' && (
            <div className="max-w-4xl space-y-6">
              <form onSubmit={handleSaveFilterRules} className="bg-white rounded-2xl border border-slate-200 p-6 space-y-4 shadow-sm">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
                  <div>
                    <h2 className="text-lg font-bold text-slate-900">Bunker Email Keyword Filtering</h2>
                    <p className="text-xs text-slate-500">Only emails matching bunker keywords (and not matching blocked terms/senders) are captured.</p>
                  </div>
                  <button
                    type="button"
                    onClick={handleCleanupEmails}
                    className="px-3 py-1.5 rounded-lg border border-slate-300 text-xs font-semibold hover:bg-slate-50"
                  >
                    Clean Existing Unrelated Emails
                  </button>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Required Bunker Keywords (comma-separated)</label>
                  <input
                    value={filterRules.include_keywords || ''}
                    onChange={(e) => setFilterRules({ ...filterRules, include_keywords: e.target.value })}
                    className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Blocked / Unrelated Keywords (comma-separated)</label>
                  <input
                    value={filterRules.exclude_keywords || ''}
                    onChange={(e) => setFilterRules({ ...filterRules, exclude_keywords: e.target.value })}
                    className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Blocked Sender Patterns (comma-separated)</label>
                  <input
                    value={filterRules.exclude_senders || ''}
                    onChange={(e) => setFilterRules({ ...filterRules, exclude_senders: e.target.value })}
                    className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm"
                  />
                </div>
                <button type="submit" className="px-4 py-2 rounded-lg bg-slate-900 text-white text-xs font-semibold hover:bg-slate-800">
                  Save Keyword Filter Rules
                </button>
              </form>

              <form onSubmit={handleSaveMailboxConfig} className="bg-white rounded-2xl border border-slate-200 p-6 space-y-4 shadow-sm">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
                  <div>
                    <h2 className="text-lg font-bold text-slate-900">Member Mailbox &amp; Sync Settings ({userEmail})</h2>
                    <p className="text-xs text-slate-500">
                      Each signed-in trader syncs and dispatches emails using their own connected mailbox.
                    </p>
                  </div>
                  <span
                    className={`px-2.5 py-1 rounded-full text-xs font-semibold border ${
                      isMailboxConfigured
                        ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                        : 'bg-amber-50 text-amber-800 border-amber-200'
                    }`}
                  >
                    {isMailboxConfigured ? 'Connected & Syncing' : 'App Password Needed'}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="text-slate-500 font-semibold">Quick Presets:</span>
                  <button
                    type="button"
                    onClick={() =>
                      setMailboxForm((p) => ({ ...p, imap_host: 'imap.gmail.com', smtp_host: 'smtp.gmail.com', smtp_port: '465' }))
                    }
                    className="px-2.5 py-1 rounded-lg border border-slate-300 hover:bg-slate-50 font-medium"
                  >
                    Gmail / Google Workspace
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setMailboxForm((p) => ({ ...p, imap_host: 'outlook.office365.com', smtp_host: 'smtp.office365.com', smtp_port: '587' }))
                    }
                    className="px-2.5 py-1 rounded-lg border border-slate-300 hover:bg-slate-50 font-medium"
                  >
                    Microsoft 365 / Outlook
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setMailboxForm((p) => ({ ...p, imap_host: 'imap.zoho.com', smtp_host: 'smtp.zoho.com', smtp_port: '465' }))
                    }
                    className="px-2.5 py-1 rounded-lg border border-slate-300 hover:bg-slate-50 font-medium"
                  >
                    Zoho Mail
                  </button>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">Mailbox Email *</label>
                    <input
                      type="email"
                      required
                      value={mailboxForm.mailbox_email}
                      onChange={(e) => setMailboxForm({ ...mailboxForm, mailbox_email: e.target.value })}
                      placeholder={userEmail}
                      className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">Email App Password</label>
                    <input
                      type="password"
                      value={mailboxForm.mailbox_app_password}
                      onChange={(e) => setMailboxForm({ ...mailboxForm, mailbox_app_password: e.target.value })}
                      placeholder={isMailboxConfigured ? 'Saved (leave blank to keep existing)' : 'Enter IMAP/SMTP app password'}
                      autoComplete="new-password"
                      className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">IMAP Host (Port 993 SSL)</label>
                    <input
                      value={mailboxForm.imap_host}
                      onChange={(e) => setMailboxForm({ ...mailboxForm, imap_host: e.target.value })}
                      placeholder="imap.gmail.com"
                      className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm"
                    />
                  </div>
                  <div className="grid grid-cols-3 gap-2">
                    <div className="col-span-2">
                      <label className="block text-xs font-semibold text-slate-700 mb-1">SMTP Host</label>
                      <input
                        value={mailboxForm.smtp_host}
                        onChange={(e) => setMailboxForm({ ...mailboxForm, smtp_host: e.target.value })}
                        placeholder="smtp.gmail.com"
                        className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">SMTP Port</label>
                      <input
                        type="number"
                        value={mailboxForm.smtp_port}
                        onChange={(e) => setMailboxForm({ ...mailboxForm, smtp_port: e.target.value })}
                        className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm"
                      />
                    </div>
                  </div>
                </div>

                <div className="flex items-center justify-between gap-3">
                  <button
                    type="submit"
                    disabled={savingMailbox}
                    className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-xs font-semibold"
                  >
                    {savingMailbox ? 'Testing & Saving...' : 'Save & Test Mailbox Connection'}
                  </button>
                  <span className="text-[11px] text-slate-500">
                    Active poller (5s): <strong>{activeMailbox}</strong>
                  </span>
                </div>

                <div className="bg-slate-900 text-slate-100 rounded-xl p-4 font-mono text-xs space-y-1">
                  <div>DATABASE_URL=postgresql://postgres:***@localhost:5432/maritime_desk</div>
                  <div>ACTIVE_MAILBOX={activeMailbox}</div>
                  <div>IMAP={mailboxInfo?.imap_host || 'imap.gmail.com'}:993 | SMTP={mailboxInfo?.smtp_host || 'smtp.gmail.com'}:{mailboxInfo?.smtp_port || 465}</div>
                  <div>APP_PORT=8000</div>
                </div>
              </form>

              <div className="bg-white rounded-2xl border border-slate-200 p-6 space-y-5 shadow-sm">
                <div className="border-b border-slate-200 pb-3">
                  <h2 className="text-lg font-bold text-slate-900">Authorized Desk Login Accounts</h2>
                  <p className="text-xs text-slate-500">
                    Add or update login emails, desk passwords, and optional Email App Passwords here without editing code. Signing in with any account automatically switches mail sync to that user.
                  </p>
                </div>

                <form onSubmit={handleSaveDeskAccount} className="grid grid-cols-1 md:grid-cols-3 gap-3 bg-slate-50 p-4 rounded-xl border border-slate-200">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">Login Email *</label>
                    <input
                      type="email"
                      required
                      value={accountForm.email}
                      onChange={(e) => setAccountForm({ ...accountForm, email: e.target.value })}
                      placeholder="trader@company.com"
                      className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm bg-white"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">Full Name</label>
                    <input
                      value={accountForm.full_name}
                      onChange={(e) => setAccountForm({ ...accountForm, full_name: e.target.value })}
                      placeholder="Trader Name"
                      className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm bg-white"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">Role</label>
                    <input
                      value={accountForm.role}
                      onChange={(e) => setAccountForm({ ...accountForm, role: e.target.value })}
                      placeholder="Desk Trader"
                      className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm bg-white"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">Desk Login Password *</label>
                    <input
                      type="password"
                      value={accountForm.password}
                      onChange={(e) => setAccountForm({ ...accountForm, password: e.target.value })}
                      placeholder="Required for new user (blank keeps existing)"
                      autoComplete="new-password"
                      className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm bg-white"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">Mail Provider</label>
                    <select
                      value={accountForm.provider}
                      onChange={(e) => setAccountForm({ ...accountForm, provider: e.target.value })}
                      className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm bg-white"
                    >
                      <option value="auto">Auto-detect from Email</option>
                      <option value="gmail">Gmail / Google Workspace</option>
                      <option value="outlook">Outlook / Microsoft 365</option>
                      <option value="zoho">Zoho Mail</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">Email App Password (for Direct Sync)</label>
                    <input
                      type="password"
                      value={accountForm.mailbox_app_password}
                      onChange={(e) => setAccountForm({ ...accountForm, mailbox_app_password: e.target.value })}
                      placeholder="Optional — connect mail right away"
                      autoComplete="new-password"
                      className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm bg-white"
                    />
                  </div>
                  <div className="md:col-span-3 flex justify-end">
                    <button
                      type="submit"
                      disabled={savingAccount}
                      className="px-4 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 disabled:opacity-60 text-white text-xs font-semibold flex items-center gap-1.5"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      {savingAccount ? 'Saving...' : 'Add / Update Authorized Login'}
                    </button>
                  </div>
                </form>

                <div className="divide-y divide-slate-200 border border-slate-200 rounded-xl overflow-hidden">
                  {deskAccounts.map((acc) => {
                    const isSelf = acc.email.toLowerCase() === userEmail.toLowerCase();
                    return (
                      <div key={acc.email} className="px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs hover:bg-slate-50">
                        <div>
                          <div className="font-bold text-slate-900 flex items-center gap-2 flex-wrap">
                            <span>{acc.email}</span>
                            {isSelf && (
                              <span className="px-2 py-0.5 rounded-full bg-blue-50 text-blue-700 border border-blue-200 text-[10px] font-bold">
                                Signed In
                              </span>
                            )}
                            <span
                              className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${
                                acc.mailbox_configured
                                  ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                  : 'bg-amber-50 text-amber-800 border-amber-200'
                              }`}
                            >
                              {acc.mailbox_configured ? 'Mail Sync Ready' : 'App Password Not Set'}
                            </span>
                          </div>
                          <div className="text-slate-500 mt-0.5">
                            {acc.full_name || 'Desk User'} • {acc.role} • {acc.imap_host}
                          </div>
                        </div>
                        {!isSelf && (
                          <button
                            type="button"
                            onClick={() => handleRemoveDeskAccount(acc.email)}
                            className="px-2.5 py-1.5 rounded-lg border border-red-200 bg-red-50 hover:bg-red-100 text-red-700 font-semibold flex items-center gap-1"
                          >
                            <Trash2 className="w-3.5 h-3.5" /> Remove
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="bg-white rounded-2xl border border-slate-200 p-6 space-y-4 shadow-sm">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="text-lg font-bold text-slate-900">Database Backup &amp; Export</h2>
                    <p className="text-xs text-slate-500">Download a JSON snapshot of enquiries, line items, RFQs, quotes, offers, customers, vessels, and audit logs.</p>
                  </div>
                  <button
                    type="button"
                    onClick={handleDownloadBackup}
                    className="px-4 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold flex items-center gap-2"
                  >
                    <Database className="w-4 h-4" /> Download Full JSON Backup
                  </button>
                </div>
              </div>

              <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-sm">
                <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
                  <div>
                    <h2 className="text-lg font-bold text-slate-900">Security &amp; Action Audit Trail</h2>
                    <p className="text-xs text-slate-500">Latest {auditLogs.length} recorded user logins, dispatches, quote revisions, and exports.</p>
                  </div>
                </div>
                {auditLogs.length === 0 ? (
                  <div className="p-6 text-xs text-slate-500">No audit events recorded yet.</div>
                ) : (
                  <div className="overflow-x-auto max-h-80 overflow-y-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-slate-50 text-slate-500 uppercase border-b border-slate-200 sticky top-0">
                        <tr>
                          <th className="px-4 py-2.5">Timestamp</th>
                          <th className="px-4 py-2.5">Actor</th>
                          <th className="px-4 py-2.5">Action</th>
                          <th className="px-4 py-2.5">Target</th>
                          <th className="px-4 py-2.5">Details</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {auditLogs.map((log) => (
                          <tr key={log.id} className="hover:bg-slate-50/70">
                            <td className="px-4 py-2 text-slate-500 whitespace-nowrap">{formatLocalDateTime(log.created_at)}</td>
                            <td className="px-4 py-2 font-medium text-slate-800">{log.actor_email}</td>
                            <td className="px-4 py-2">
                              <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-800 font-bold text-[10px]">{log.action}</span>
                            </td>
                            <td className="px-4 py-2 font-mono text-slate-700">{log.target_id || '—'}</td>
                            <td className="px-4 py-2 text-slate-600">{log.details || '—'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          )}
        </main>
      </div>

      {/* Send Offer Directly to Customer Modal */}
      {offerModal && (
        <div className="fixed inset-0 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4 z-50">
          <form onSubmit={handleSendOfferToCustomer} className="bg-white rounded-2xl max-w-2xl w-full p-6 space-y-4 shadow-2xl border border-slate-200 max-h-[92vh] overflow-y-auto">
            <div className="flex items-start justify-between gap-3 border-b border-slate-200 pb-3">
              <div>
                <h3 className="font-bold text-lg text-slate-900">Send Official Bunker Offer to Customer</h3>
                <p className="text-xs text-slate-500">
                  {offerModal.enquiry.id} • {offerModal.enquiry.customer_name} • {offerModal.enquiry.vessel_name || 'TBN'} ({offerModal.enquiry.port})
                </p>
              </div>
              <button type="button" onClick={() => setOfferModal(null)} className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100">
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* 5-Step Process Banner inside Modal */}
            {renderWorkflowStepper(offerModal.enquiry)}

            {/* Market Benchmark + Manual Selling Price Decision Engine */}
            {(() => {
              const mkt = getMarketBenchmark(offerModal.enquiry.port, offerModal.enquiry.fuel_grade);
              const cost = Number(offerModal.cost_price_mt || 0);
              const selling = Number(offerModal.offer_price_mt || 0);
              const margin = selling - cost;
              const liveMarketNum =
                marketEditVal !== '' && Number.isFinite(Number(marketEditVal)) && Number(marketEditVal) > 0
                  ? Number(marketEditVal)
                  : null;
              const effectiveMktPrice = liveMarketNum ?? (mkt ? Number(mkt.market_price_mt) : null);
              const mktDiff = effectiveMktPrice != null ? effectiveMktPrice - selling : null;
              return (
                <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-3">
                  {/* Market Price Reference Strip */}
                  <div className="bg-white rounded-xl p-3 border border-indigo-200 flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <div className="text-[11px] font-bold uppercase text-indigo-700">
                        Market Reference Price ({offerModal.enquiry.port} • {offerModal.enquiry.fuel_grade})
                      </div>
                      <div className="text-xs text-slate-600 mt-0.5">
                        {effectiveMktPrice != null ? (
                          <>
                            Index Benchmark:{' '}
                            <strong className="text-slate-900 text-sm">
                              {mkt?.currency || 'USD'} {effectiveMktPrice.toFixed(2)}/MT
                            </strong>
                            <span className="ml-2 text-slate-400">
                              ({liveMarketNum != null && (!mkt || Number(mkt.market_price_mt) !== liveMarketNum) ? 'Live Preview' : mkt?.source || 'Manual Market Benchmark'})
                            </span>
                          </>
                        ) : (
                          <span>No benchmark saved yet for {offerModal.enquiry.port} — enter below or sync live</span>
                        )}
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        disabled={syncingMarketPrices}
                        onClick={() => handleSyncLiveMarketPrices({ targetPort: offerModal.enquiry.port, targetGrade: offerModal.enquiry.fuel_grade })}
                        className="px-2.5 py-1 rounded-lg border border-emerald-300 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 text-[11px] font-semibold inline-flex items-center gap-1 disabled:opacity-50"
                        title="Fetch live Ship & Bunker prices"
                      >
                        <RefreshCw className={`w-3 h-3 ${syncingMarketPrices ? 'animate-spin' : ''}`} />
                        {syncingMarketPrices ? 'Syncing...' : 'Sync Live'}
                      </button>
                      <input
                        type="number"
                        step="0.5"
                        value={marketEditVal}
                        onChange={(e) => setMarketEditVal(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            handleSaveMarketPrice(offerModal.enquiry.port, offerModal.enquiry.fuel_grade, marketEditVal);
                          }
                        }}
                        onBlur={() => {
                          const num = Number(marketEditVal);
                          if (Number.isFinite(num) && num > 0 && (!mkt || Number(mkt.market_price_mt) !== num)) {
                            handleSaveMarketPrice(offerModal.enquiry.port, offerModal.enquiry.fuel_grade, num, true);
                          }
                        }}
                        placeholder="Market/MT"
                        className="w-24 border border-slate-300 rounded-lg px-2.5 py-1 text-xs font-semibold"
                      />
                      <button
                        type="button"
                        onClick={() => handleSaveMarketPrice(offerModal.enquiry.port, offerModal.enquiry.fuel_grade, marketEditVal)}
                        className="px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-semibold"
                      >
                        Update Index
                      </button>
                    </div>
                  </div>

                  {/* Manual Selling Price Entry (Per Grade or Single Grade) */}
                  {(offerModal.acceptedQuotes || []).length > 1 ? (
                    <div className="bg-white rounded-xl p-3.5 border border-slate-200 space-y-2.5">
                      <div className="text-xs font-bold uppercase text-slate-800">
                        Enter Selling Price to Customer (Per Accepted Grade) *
                      </div>
                      <div className="space-y-2">
                        {offerModal.acceptedQuotes.map((aq) => {
                          const g = normalizeQuoteGrade(aq);
                          const aqCost = Number(aq.quoted_price_mt || 0);
                          const convertedAqCost = convertCurrency(aqCost, aq.currency, offerModal.enquiry.currency);
                          const rawVal = offerModal.gradeSellingPrices?.[aq.id] ?? '';
                          const parsedVal = Number(rawVal);
                          const gMargin = rawVal !== '' && Number.isFinite(parsedVal) ? parsedVal - convertedAqCost : null;
                          return (
                            <div key={aq.id} className="grid grid-cols-1 sm:grid-cols-4 gap-2 items-center p-2.5 rounded-lg bg-slate-50 border border-slate-200 text-xs">
                              <div>
                                <span className="px-2 py-0.5 rounded bg-slate-900 text-white text-[10px] font-bold">{g}</span>
                                <div className="text-[11px] text-slate-600 mt-1">{aq.supplier_name}</div>
                              </div>
                              <div>
                                <div className="text-[10px] uppercase text-slate-500 font-semibold">Supplier Cost</div>
                                <div className="font-bold text-emerald-700 text-sm">{aq.currency} {aqCost.toFixed(2)}/MT</div>
                                {(aq.currency || 'USD').toUpperCase() !== (offerModal.enquiry.currency || 'USD').toUpperCase() && (
                                  <div className="text-[10px] text-slate-500">
                                    ≈ {offerModal.enquiry.currency} {convertedAqCost.toFixed(2)}/MT
                                  </div>
                                )}
                              </div>
                              <div>
                                <label className="block text-[10px] uppercase text-blue-700 font-bold mb-0.5">
                                  Selling Price ({offerModal.enquiry.currency}/MT) *
                                </label>
                                <input
                                  type="number"
                                  step="0.5"
                                  required
                                  placeholder="e.g. 520"
                                  value={rawVal}
                                  onChange={(e) => {
                                    const val = e.target.value;
                                    setOfferModal((prev) => {
                                      const nextGradeMap = { ...(prev.gradeSellingPrices || {}), [aq.id]: val };
                                      const primaryId = prev.acceptedQuoteId || prev.acceptedQuotes?.[0]?.id;
                                      const nextPrimary = primaryId === aq.id ? val : prev.offer_price_mt;
                                      const primaryQuote = prev.acceptedQuotes?.find((quote) => quote.id === primaryId);
                                      const primaryCost = primaryQuote
                                        ? convertCurrency(primaryQuote.quoted_price_mt, primaryQuote.currency, prev.enquiry.currency)
                                        : Number(prev.cost_price_mt || 0);
                                      const nextMargin =
                                        nextPrimary !== '' && Number.isFinite(Number(nextPrimary))
                                          ? (Number(nextPrimary) - primaryCost).toFixed(2)
                                          : '';
                                      return {
                                        ...prev,
                                        offer_price_mt: nextPrimary,
                                        margin_per_mt: nextMargin,
                                        gradeSellingPrices: nextGradeMap,
                                        body: buildOfferEmailBody(
                                          prev.enquiry,
                                          nextPrimary,
                                          prev.validity,
                                          prev.terms,
                                          prev.acceptedQuotes || [],
                                          nextGradeMap
                                        ),
                                      };
                                    });
                                  }}
                                  className="w-full border border-blue-300 rounded-md px-2.5 py-1.5 text-sm font-bold text-slate-900 bg-white"
                                />
                              </div>
                              <div className="text-right">
                                <div className="text-[10px] uppercase text-slate-500 font-semibold">Your Margin / MT</div>
                                <div className={`font-bold text-sm ${gMargin == null ? 'text-slate-400' : gMargin >= 0 ? 'text-blue-700' : 'text-red-600'}`}>
                                  {gMargin == null ? '—' : `${gMargin >= 0 ? '+' : ''}${offerModal.enquiry.currency} ${gMargin.toFixed(2)}`}
                                </div>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                      <div className="bg-white p-3 rounded-lg border border-slate-200">
                        <div className="text-[11px] font-semibold uppercase text-slate-500">1. Accepted Supplier Cost</div>
                        <div className="text-lg font-bold text-emerald-700 mt-1">
                          {offerModal.enquiry.currency} {cost.toFixed(2)} / MT
                        </div>
                        <div className="text-[10px] text-slate-500 mt-1">
                          Supplier: {offerModal.enquiry.winning_supplier || 'Selected Supplier'}
                        </div>
                      </div>

                      <div className="bg-white p-3 rounded-lg border border-blue-300">
                        <label className="block text-[11px] font-bold uppercase text-blue-700">
                          2. Enter Selling Price / MT ({offerModal.enquiry.currency}) *
                        </label>
                        <input
                          type="number"
                          step="0.5"
                          required
                          placeholder="Enter customer price"
                          value={offerModal.offer_price_mt}
                          onChange={(e) => {
                            const sp = e.target.value;
                            const nextMargin =
                              sp !== '' && Number.isFinite(Number(sp))
                                ? (Number(sp) - cost).toFixed(2)
                                : '';
                            setOfferModal((prev) => {
                              const nextGradeMap = prev.acceptedQuoteId
                                ? { ...(prev.gradeSellingPrices || {}), [prev.acceptedQuoteId]: sp }
                                : prev.gradeSellingPrices || {};
                              return {
                                ...prev,
                                offer_price_mt: sp,
                                margin_per_mt: nextMargin,
                                gradeSellingPrices: nextGradeMap,
                                body: buildOfferEmailBody(
                                  prev.enquiry,
                                  sp,
                                  prev.validity,
                                  prev.terms,
                                  prev.acceptedQuotes || [],
                                  nextGradeMap
                                ),
                              };
                            });
                          }}
                          className="w-full mt-1 border border-blue-300 rounded-md px-2.5 py-1.5 text-sm font-bold text-slate-900"
                        />
                        <div className="text-[10px] text-slate-500 mt-1">
                          Manually set the exact price quoted to {offerModal.enquiry.customer_name}
                        </div>
                      </div>

                      <div className="bg-slate-900 text-white p-3 rounded-lg border border-slate-800">
                        <div className="text-[11px] font-semibold uppercase text-blue-300">
                          3. Your Margin ({offerModal.enquiry.currency}/MT)
                        </div>
                        <div className="text-xl font-bold text-white mt-1">
                          {offerModal.offer_price_mt !== '' && Number.isFinite(selling)
                            ? `${margin >= 0 ? '+' : ''}${offerModal.enquiry.currency} ${margin.toFixed(2)}`
                            : '—'}
                        </div>
                        <div className="text-[10px] mt-1">
                          {mktDiff !== null && offerModal.offer_price_mt !== '' ? (
                            <span className={mktDiff >= 0 ? 'text-emerald-300 font-semibold' : 'text-amber-300 font-semibold'}>
                              {mktDiff >= 0
                                ? `${offerModal.enquiry.currency} ${mktDiff.toFixed(2)}/MT below market`
                                : `${offerModal.enquiry.currency} ${Math.abs(mktDiff).toFixed(2)}/MT above market`}
                            </span>
                          ) : offerModal.offer_price_mt !== '' && Number.isFinite(selling) ? (() => {
                            const minQ = Number(offerModal.enquiry.min_qty || 0);
                            const maxQ = Number(offerModal.enquiry.max_qty || 0);
                            const fmtLocale = (offerModal.enquiry.currency || 'USD').toUpperCase() === 'INR' ? 'en-IN' : 'en-US';
                            const minTot = Math.round(margin * minQ).toLocaleString(fmtLocale);
                            const maxTot = Math.round(margin * maxQ).toLocaleString(fmtLocale);
                            const sameQty = !maxQ || minQ === maxQ;
                            return (
                              <span className="text-slate-300">
                                {sameQty
                                  ? `Total: ${offerModal.enquiry.currency} ${minTot} (${minQ} ${offerModal.enquiry.uom || 'MT'})`
                                  : `Total: ${offerModal.enquiry.currency} ${minTot} – ${maxTot} (${minQ}–${maxQ} ${offerModal.enquiry.uom || 'MT'})`}
                              </span>
                            );
                          })() : (
                            <span className="text-slate-400">Enter selling price to calculate total margin</span>
                          )}
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              );
            })()}

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Customer Email *</label>
                <input
                  required
                  type="email"
                  value={offerModal.customer_email}
                  onChange={(e) => setOfferModal({ ...offerModal, customer_email: e.target.value })}
                  placeholder="customer@company.com"
                  className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Offer Validity</label>
                {(() => {
                  const validityPresets = [
                    'Valid for 6 hours',
                    'Valid for 12 hours',
                    'Valid for 24 hours',
                    'Valid for 48 hours',
                    'Valid for 72 hours',
                    'Valid until End of Day (17:00)',
                    'Subject to Stem & Availability',
                  ];
                  const curVal = (offerModal.validity || '').trim();
                  const opts = curVal && !validityPresets.includes(curVal) ? [curVal, ...validityPresets] : validityPresets;
                  const updateValidity = (v) =>
                    setOfferModal((prev) => ({
                      ...prev,
                      validity: v,
                      body: buildOfferEmailBody(
                        prev.enquiry,
                        prev.offer_price_mt,
                        v,
                        prev.terms,
                        prev.acceptedQuotes || [],
                        prev.gradeSellingPrices || {}
                      ),
                    }));
                  return offerModal.isCustomValidity ? (
                    <div className="flex gap-1.5">
                      <input
                        value={offerModal.validity}
                        onChange={(e) => updateValidity(e.target.value)}
                        placeholder="e.g. Valid 24 hrs"
                        className="flex-1 border border-indigo-400 rounded-lg px-3 py-2 text-sm"
                      />
                      <button
                        type="button"
                        onClick={() => setOfferModal((prev) => ({ ...prev, isCustomValidity: false }))}
                        className="px-2.5 py-2 rounded-lg border border-slate-300 text-xs font-semibold text-slate-600 hover:bg-slate-50"
                      >
                        List
                      </button>
                    </div>
                  ) : (
                    <select
                      value={offerModal.validity || 'Valid for 24 hours'}
                      onChange={(e) => {
                        if (e.target.value === '__CUSTOM__') {
                          setOfferModal((prev) => ({ ...prev, isCustomValidity: true }));
                        } else {
                          updateValidity(e.target.value);
                        }
                      }}
                      className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm bg-white"
                    >
                      {opts.map((opt) => (
                        <option key={opt} value={opt}>{opt}</option>
                      ))}
                      <option value="__CUSTOM__">+ Custom (Optional)...</option>
                    </select>
                  );
                })()}
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Payment &amp; Delivery Terms</label>
                {(() => {
                  const termsPresets = [
                    '30 Days',
                    '30 Days Credit, Barge',
                    '30 Days Credit, Ex-Pipe',
                    '14 Days Credit',
                    '15 Days Credit',
                    '45 Days Credit',
                    '60 Days Credit',
                    'Advance Payment (Prepayment)',
                    'Cash Against Documents (CAD)',
                    'Letter of Credit (L/C)',
                  ];
                  const curTerms = (offerModal.terms || '').trim();
                  const opts = curTerms && !termsPresets.includes(curTerms) ? [curTerms, ...termsPresets] : termsPresets;
                  const updateTerms = (tm) =>
                    setOfferModal((prev) => ({
                      ...prev,
                      terms: tm,
                      body: buildOfferEmailBody(
                        prev.enquiry,
                        prev.offer_price_mt,
                        prev.validity,
                        tm,
                        prev.acceptedQuotes || [],
                        prev.gradeSellingPrices || {}
                      ),
                    }));
                  return offerModal.isCustomTerms ? (
                    <div className="flex gap-1.5">
                      <input
                        value={offerModal.terms}
                        onChange={(e) => updateTerms(e.target.value)}
                        placeholder="e.g. 30 Days Credit, Barge"
                        className="flex-1 border border-indigo-400 rounded-lg px-3 py-2 text-sm"
                      />
                      <button
                        type="button"
                        onClick={() => setOfferModal((prev) => ({ ...prev, isCustomTerms: false }))}
                        className="px-2.5 py-2 rounded-lg border border-slate-300 text-xs font-semibold text-slate-600 hover:bg-slate-50"
                      >
                        List
                      </button>
                    </div>
                  ) : (
                    <select
                      value={offerModal.terms || '30 Days'}
                      onChange={(e) => {
                        if (e.target.value === '__CUSTOM__') {
                          setOfferModal((prev) => ({ ...prev, isCustomTerms: true }));
                        } else {
                          updateTerms(e.target.value);
                        }
                      }}
                      className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm bg-white"
                    >
                      {opts.map((opt) => (
                        <option key={opt} value={opt}>{opt}</option>
                      ))}
                      <option value="__CUSTOM__">+ Custom (Optional)...</option>
                    </select>
                  );
                })()}
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Email Subject *</label>
              <input
                required
                value={offerModal.subject}
                onChange={(e) => setOfferModal({ ...offerModal, subject: e.target.value })}
                className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Offer Email Message (Supplier cost &amp; name kept confidential)</label>
              <textarea
                required
                rows={10}
                value={offerModal.body}
                onChange={(e) => setOfferModal({ ...offerModal, body: e.target.value })}
                className="w-full border border-slate-300 rounded-lg p-3 text-xs font-mono"
              />
            </div>

            <div className="flex flex-wrap justify-end gap-2 pt-2 border-t border-slate-200">
              <button type="button" onClick={() => setOfferModal(null)} className="px-4 py-2 text-xs font-semibold border border-slate-300 rounded-lg hover:bg-slate-50">
                Cancel
              </button>
              {offerModal.acceptedQuoteId && (
                <button
                  type="button"
                  onClick={handleSaveSellingPriceOnly}
                  className="px-4 py-2 text-xs font-semibold border border-slate-800 text-slate-900 rounded-lg hover:bg-slate-100"
                >
                  Save Selling Price Only
                </button>
              )}
              <button
                type="submit"
                disabled={sendingOffer || Boolean(offerModal.enquiry?.offer_sent_at || offerModal.enquiry?.confirmed_at)}
                className="px-5 py-2 text-xs bg-blue-600 hover:bg-blue-700 disabled:bg-slate-200 disabled:text-slate-500 disabled:cursor-not-allowed text-white rounded-lg font-semibold flex items-center gap-1.5"
              >
                <Send className="w-3.5 h-3.5" />
                {offerModal.enquiry?.offer_sent_at || offerModal.enquiry?.confirmed_at
                  ? '✓ Offer Already Sent'
                  : sendingOffer
                  ? 'Sending Offer...'
                  : 'Send Official Offer to Customer via Gmail SMTP'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {confirmDelete && (
        <div className="fixed inset-0 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 space-y-4 shadow-2xl border border-slate-200">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-full bg-red-100 text-red-600 flex items-center justify-center shrink-0">
                <Trash2 className="w-5 h-5" />
              </div>
              <div>
                <h3 className="font-bold text-slate-900">Confirm Deletion</h3>
                <p className="text-xs text-slate-500">This removes the record and any linked RFQs/quotes from PostgreSQL.</p>
              </div>
            </div>
            <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 text-xs font-medium text-slate-800">
              {confirmDelete.label}
            </div>
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setConfirmDelete(null)}
                className="px-4 py-2 rounded-lg border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                onClick={async () => {
                  const target = confirmDelete;
                  setConfirmDelete(null);
                  if (target.type === 'enquiry') {
                    await handleDeleteEnquiry(target.id);
                  } else if (target.type === 'quote') {
                    await handleDeleteQuote(target.id);
                  } else if (target.type === 'supplier') {
                    await handleDeleteSupplier(target.id);
                  } else if (target.type === 'quotes_bulk' && Array.isArray(target.ids)) {
                    await Promise.all(
                      target.ids.map((qid) =>
                        authFetch(`${API_BASE}/quotes/${encodeURIComponent(qid)}`, { method: 'DELETE' }).catch(() => {})
                      )
                    );
                    await loadState();
                    notify(`Deleted ${target.ids.length} quote(s)`);
                  } else if (target.type === 'emails_bulk' && Array.isArray(target.ids)) {
                    await Promise.all(
                      target.ids.map((eid) =>
                        authFetch(`${API_BASE}/emails/${encodeURIComponent(eid)}`, { method: 'DELETE' }).catch(() => {})
                      )
                    );
                    await loadState();
                    notify(`Removed ${target.ids.length} email(s) from Inbox`);
                  }
                }}
                className="px-4 py-2 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-semibold"
              >
                Delete Permanently
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Quote Review Modal */}
      {reviewQuoteModal && (
        <div className="fixed inset-0 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4 z-50">
          <form onSubmit={handleSaveReviewedQuote} className="bg-white rounded-2xl max-w-xl w-full p-6 space-y-4 shadow-2xl border border-slate-200 max-h-[90vh] overflow-y-auto">
            <div className="flex items-start justify-between gap-3 border-b border-slate-200 pb-3">
              <div>
                <h3 className="font-bold text-lg text-slate-900">Review Supplier Quote</h3>
                <p className="text-xs text-slate-500">
                  {reviewQuoteModal.quote.supplier_name} ({reviewQuoteModal.quote.supplier_email}) • {reviewQuoteModal.quote.rfq_id || 'Unassigned RFQ'} • {normalizeQuoteGrade(reviewQuoteModal.quote)}
                </p>
              </div>
              <button type="button" onClick={() => setReviewQuoteModal(null)} className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100">
                <X className="w-4 h-4" />
              </button>
            </div>

            {getQuoteReviewReasons(reviewQuoteModal.quote).length > 0 && (
              <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 space-y-1">
                <div className="text-xs font-bold text-amber-900">Items Flagged for Review:</div>
                <div className="flex flex-wrap gap-1.5">
                  {getQuoteReviewReasons(reviewQuoteModal.quote).map((rsn) => (
                    <span key={rsn} className="px-2 py-0.5 rounded-full bg-white border border-amber-300 text-[11px] font-semibold text-amber-900">
                      ⚠ {rsn}
                    </span>
                  ))}
                </div>
              </div>
            )}

            <div>
              <div className="text-xs font-semibold text-slate-700 mb-1">Supplier Reply Message</div>
              <pre className="whitespace-pre-wrap font-sans text-xs text-slate-700 bg-slate-50 p-3 rounded-xl border border-slate-200 max-h-40 overflow-y-auto">
                {reviewQuoteModal.quote.raw_reply || '—'}
              </pre>
              {reviewQuoteModal.quote.attachment_summary && (
                <div className="mt-1.5 text-[11px] font-semibold text-purple-700">
                  📎 Attachments: {reviewQuoteModal.quote.attachment_summary}
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Assigned RFQ Reference *</label>
                <select
                  required
                  value={reviewQuoteModal.rfq_id || ''}
                  onChange={(e) => setReviewQuoteModal({ ...reviewQuoteModal, rfq_id: e.target.value })}
                  className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm bg-white"
                >
                  <option value="">-- Select RFQ Reference --</option>
                  {rfqs.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.id} — {r.vessel_name} ({r.port})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Fuel Grade</label>
                {reviewQuoteModal.isCustomGrade ? (
                  <div className="flex gap-1.5">
                    <input
                      type="text"
                      value={reviewQuoteModal.fuel_grade || ''}
                      onChange={(e) => setReviewQuoteModal({ ...reviewQuoteModal, fuel_grade: e.target.value })}
                      placeholder="e.g. Methanol"
                      className="flex-1 border border-indigo-400 rounded-lg px-3 py-2 text-sm bg-white font-semibold"
                    />
                    <button
                      type="button"
                      onClick={() => setReviewQuoteModal({ ...reviewQuoteModal, isCustomGrade: false, fuel_grade: reviewQuoteModal.fuel_grade || 'VLSFO' })}
                      className="px-2.5 py-2 rounded-lg border border-slate-300 text-xs font-semibold text-slate-600 hover:bg-slate-50"
                    >
                      List
                    </button>
                  </div>
                ) : (
                  <select
                    value={reviewQuoteModal.fuel_grade || 'VLSFO'}
                    onChange={(e) => {
                      if (e.target.value === '__CUSTOM__') {
                        setReviewQuoteModal({ ...reviewQuoteModal, isCustomGrade: true, fuel_grade: '' });
                      } else {
                        setReviewQuoteModal({ ...reviewQuoteModal, isCustomGrade: false, fuel_grade: e.target.value });
                      }
                    }}
                    className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm bg-white font-semibold"
                  >
                    {getAllFuelGradeOptions([reviewQuoteModal.fuel_grade]).map((g) => (
                      <option key={g} value={g}>{g}</option>
                    ))}
                    <option value="__CUSTOM__">+ New Fuel (Optional)...</option>
                  </select>
                )}
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Currency</label>
                <select
                  value={reviewQuoteModal.currency || 'USD'}
                  onChange={(e) => setReviewQuoteModal({ ...reviewQuoteModal, currency: e.target.value })}
                  className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm bg-white"
                >
                  <option value="USD">USD</option>
                  <option value="EUR">EUR</option>
                  <option value="SGD">SGD</option>
                  <option value="INR">INR</option>
                  <option value="AED">AED</option>
                  <option value="GBP">GBP</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Cost Price / MT ({reviewQuoteModal.currency || 'USD'}) *</label>
                <input
                  required
                  type="number"
                  step="0.5"
                  min="1"
                  value={reviewQuoteModal.quoted_price_mt}
                  onChange={(e) => setReviewQuoteModal({ ...reviewQuoteModal, quoted_price_mt: e.target.value })}
                  placeholder="e.g. 565"
                  className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm font-bold"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Margin / MT ({getQuoteEnquiryCurrency(reviewQuoteModal.quote)})</label>
                <input
                  type="number"
                  step="0.5"
                  value={reviewQuoteModal.margin_per_mt ?? ''}
                  onChange={(e) => setReviewQuoteModal({ ...reviewQuoteModal, margin_per_mt: e.target.value })}
                  placeholder="10"
                  className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm font-semibold text-blue-700"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Offered Quantity (MT)</label>
                <input
                  type="number"
                  step="1"
                  value={reviewQuoteModal.offered_qty_mt}
                  onChange={(e) => setReviewQuoteModal({ ...reviewQuoteModal, offered_qty_mt: e.target.value })}
                  placeholder="e.g. 500"
                  className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Validity</label>
                <input
                  value={reviewQuoteModal.validity}
                  onChange={(e) => setReviewQuoteModal({ ...reviewQuoteModal, validity: e.target.value })}
                  placeholder="e.g. Valid 24 hrs"
                  className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Terms</label>
                <input
                  value={reviewQuoteModal.terms}
                  onChange={(e) => setReviewQuoteModal({ ...reviewQuoteModal, terms: e.target.value })}
                  placeholder="e.g. 30 Days Credit, Barge"
                  className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm"
                />
              </div>
            </div>

            <div className="flex flex-wrap justify-between items-center gap-2 pt-2 border-t border-slate-200">
              <button
                type="button"
                onClick={() => {
                  const q = reviewQuoteModal.quote;
                  setReviewQuoteModal(null);
                  setConfirmDelete({
                    type: 'quote',
                    id: q.id,
                    label: `Quote from ${q.supplier_name} (${q.rfq_id} • ${normalizeQuoteGrade(q)})`,
                  });
                }}
                className="px-3.5 py-2 text-xs font-semibold border border-red-200 bg-red-50 hover:bg-red-100 text-red-700 rounded-lg flex items-center gap-1.5"
              >
                <Trash2 className="w-3.5 h-3.5" /> Delete Quote
              </button>
              <div className="flex flex-wrap justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setReviewQuoteModal(null)}
                  className="px-4 py-2 text-xs font-semibold border border-slate-300 rounded-lg hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const rid = reviewQuoteModal.quote.rfq_id;
                    setReviewQuoteModal(null);
                    setSelectedRfqId(rid);
                    navigateTab('rfqs');
                  }}
                  className="px-4 py-2 text-xs font-semibold border border-slate-800 text-slate-900 rounded-lg hover:bg-slate-100"
                >
                  Open in RFQ Comparison
                </button>
                <button
                  type="submit"
                  disabled={savingReview}
                  className="px-4 py-2 text-xs bg-slate-900 hover:bg-slate-800 disabled:opacity-60 text-white rounded-lg font-semibold"
                >
                  {savingReview ? 'Saving...' : 'Save & Mark Reviewed'}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}

      {/* Manual / Direct Email Intake Modal */}
      {showIntakeModal && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center p-4 z-50">
          <form onSubmit={handleManualIntake} className="bg-white rounded-xl max-w-2xl w-full p-6 space-y-4 max-h-[90vh] overflow-y-auto">
            <h3 className="font-bold text-slate-900">Intake Customer Enquiry or Supplier Reply</h3>
            <div>
              <div className="text-[11px] font-bold uppercase text-slate-500 mb-1.5">Quick Demo Presets (Click to Fill):</div>
              <div className="flex flex-wrap gap-1.5">
                {[
                  ['Availability (HK)', 'James Wilson', 'james.wilson@marineproc.com', 'Fuel Availability Confirmation – MV Sea Pearl – Hong Kong', 'Dear Team,\n\nPlease confirm whether the following bunker grades are available at Hong Kong:\nVLSFO: 400 MT\nLSMGO: 75 MT\nVessel ETA: 24 December 2026\n\nRegards,\nJames Wilson'],
                  ['Urgent', 'Elena Petrova', 'bunkers@seastarmaritime.com', 'URGENT Bunker Enquiry – MV Ocean Star – Singapore', 'Dear Team,\n\nUrgent stem required for MV Ocean Star (IMO 9876543) at Singapore.\nETA: 2026-12-22\nVLSFO: 500 MT\nMGO: 100 MT\nPlease quote ASAP.'],
                  ['Multi-Port', 'Edward Wilson', 'edward.wilson@intlshipping.com', 'Enquiry for Annual Bunker Supply Agreement – Fleet Requirements', 'Dear Sales Team,\n\nWe are planning supply across Singapore, Fujairah, Rotterdam, Houston.\nVLSFO: 5,000 MT\nMGO: 800 MT\nPlease send your 12-month proposal.'],
                  ['Missing Info', 'Capt. Rao', 'ops@coastalshipping.in', 'Bunker Enquiry – MV Horizon', 'Dear Team,\n\nKindly quote VLSFO for MV Horizon.\nPlease revert soon.'],
                  ['Negotiation', 'Peter Johnson', 'peter.johnson@bunkerbuy.com', 'Request for Revised Bunker Offer – MV Atlantic Queen', 'Dear Team,\n\nWe have received your offer for VLSFO at USD 525/MT for Singapore. Please review your pricing and provide your best revised offer for 500 MT.'],
                  ['Order Confirm', 'Andrew Thomas', 'andrew.thomas@fleet.com', 'Bunker Order Confirmation – MV Eastern Glory – Singapore', 'Dear Team,\n\nWe are pleased to confirm the bunker supply order as per your quotation.\nVessel: MV Eastern Glory\nPort: Singapore\nProduct: VLSFO 0.50%\nQuantity: 450 MT\nAgreed Price: USD 520/MT'],
                  ['Qty Amend', 'Christopher Lee', 'c.lee@oceanexplorer.com', 'Amendment to Bunker Quantity – MV Ocean Explorer', 'Dear Team,\n\nOriginal requirement:\nVLSFO: 500 MT\n\nRevised requirement:\nVLSFO: 650 MT\nMGO: 50 MT\nPort: Singapore\nETA: 26 December 2026'],
                  ['Cancellation', 'Richard Clark', 'r.clark@marinespirit.com', 'Cancellation Request – Bunker Order – MV Marine Spirit', 'Dear Team,\n\nWe would like to cancel the confirmed bunker supply.\nVessel: MV Marine Spirit\nPort: Fujairah\nQuantity: 400 MT VLSFO'],
                  ['Credit Terms', 'Thomas Anderson', 't.anderson@seavoyager.com', 'Request for Credit Terms – Bunker Supply – MV Sea Voyager', 'Dear Team,\n\nExpected monthly bunker requirement is 3,000 MT across Singapore and Fujairah.\nKindly advise available credit period, approval requirements, and currency.'],
                  ['Quality Issue', 'William Harris', 'w.harris@northernstar.com', 'Urgent – Bunker Quality Concern – MV Northern Star', 'Dear Supplier,\n\nUrgent concern regarding VLSFO supplied to MV Northern Star at Singapore.\nBDN Reference: BDN-2026-4587\nFuel analysis indicates off-spec parameters. Please provide Certificate of Quality.'],
                  ['Invoice / BDN', 'George Martin', 'accounts@pacificglory.com', 'Request for Bunker Invoice and BDN – MV Pacific Glory', 'Dear Accounts Team,\n\nPlease provide the final invoice and Bunker Delivery Note for MV Pacific Glory at Rotterdam (VLSFO 350 MT).'],
                  ['LNG / Biofuel', 'Samuel Roberts', 's.roberts@greenmarine.com', 'Enquiry for Alternative Marine Fuel Supply – Singapore', 'Dear Team,\n\nPlease confirm availability at Singapore for:\nLNG marine fuel: 300 MT\nB24 biofuel blend: 200 MT\nB30 biofuel blend: 150 MT'],
                ].map(([label, sName, sMail, subj, bodyTxt]) => (
                  <button
                    key={label}
                    type="button"
                    onClick={() => setIntakeForm({ sender_name: sName, sender_email: sMail, subject: subj, body: bodyTxt })}
                    className="px-2 py-1 rounded-md bg-slate-100 hover:bg-slate-200 text-slate-700 text-[11px] font-semibold"
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <input
                required
                placeholder="Sender Name"
                value={intakeForm.sender_name}
                onChange={(e) => setIntakeForm({ ...intakeForm, sender_name: e.target.value })}
                className="border border-slate-300 rounded-lg px-3 py-2 text-sm"
              />
              <input
                required
                type="email"
                placeholder="Sender Email"
                value={intakeForm.sender_email}
                onChange={(e) => setIntakeForm({ ...intakeForm, sender_email: e.target.value })}
                className="border border-slate-300 rounded-lg px-3 py-2 text-sm"
              />
            </div>
            <input
              required
              placeholder="Email Subject (include RFQ-2026-XXXX for supplier quote)"
              value={intakeForm.subject}
              onChange={(e) => setIntakeForm({ ...intakeForm, subject: e.target.value })}
              className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm"
            />
            <textarea
              required={!intakePdfFile}
              rows={6}
              placeholder={intakePdfFile ? 'Paste email body (optional when a PDF is attached)...' : 'Paste full email body...'}
              value={intakeForm.body}
              onChange={(e) => setIntakeForm({ ...intakeForm, body: e.target.value })}
              className="w-full border border-slate-300 rounded-lg p-3 text-sm"
            />
            <div className="space-y-1">
              <label className="block text-xs font-semibold text-slate-700" htmlFor="intake-pdf">
                Attach PDF (optional)
              </label>
              <input
                id="intake-pdf"
                type="file"
                accept="application/pdf,.pdf"
                onChange={(e) => {
                  const file = e.target.files?.[0] || null;
                  if (file && !file.name.toLowerCase().endsWith('.pdf')) {
                    notify('Please select a PDF file.', 'error');
                    e.target.value = '';
                    setIntakePdfFile(null);
                    return;
                  }
                  if (file && file.size > 15 * 1024 * 1024) {
                    notify('PDF attachment must be 15 MB or smaller.', 'error');
                    e.target.value = '';
                    setIntakePdfFile(null);
                    return;
                  }
                  setIntakePdfFile(file);
                }}
                className="block w-full text-xs text-slate-700 file:mr-3 file:rounded-lg file:border-0 file:bg-slate-100 file:px-3 file:py-2 file:text-xs file:font-semibold hover:file:bg-slate-200"
              />
              <p className="text-[11px] text-slate-500">
                PDFs up to 15 MB are accepted for Inbox review. Text-based PDFs are extracted automatically; scanned PDFs need manual review.
              </p>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setShowIntakeModal(false);
                  setIntakePdfFile(null);
                }}
                className="px-4 py-2 text-xs border rounded-lg"
              >
                Cancel
              </button>
              <button type="submit" className="px-4 py-2 text-xs bg-slate-900 text-white rounded-lg font-semibold">
                Process & Route
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Winning Supplier Confirmation Modal (1 email if 1 winner; separate emails if different suppliers) */}
      {supplierConfirmModal && (
        <div className="fixed inset-0 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4 z-50">
          <form onSubmit={handleSendSupplierConfirmations} className="bg-white rounded-2xl max-w-2xl w-full p-6 space-y-4 shadow-2xl border border-slate-200 max-h-[90vh] overflow-y-auto">
            <div className="flex items-start justify-between gap-3 border-b border-slate-200 pb-3">
              <div>
                <h3 className="font-bold text-lg text-slate-900">
                  Send Order Confirmation to Winning Supplier{supplierConfirmModal.items.length > 1 ? 's' : ''}
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  {supplierConfirmModal.enquiry.id} • {supplierConfirmModal.enquiry.vessel_name || 'TBN'} ({supplierConfirmModal.enquiry.port})
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSupplierConfirmModal(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className={`p-3 rounded-xl border text-xs font-semibold ${
              supplierConfirmModal.items.length === 1
                ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                : 'bg-indigo-50 border-indigo-200 text-indigo-900'
            }`}>
              {supplierConfirmModal.items.length === 1
                ? `1 Winning Supplier (${supplierConfirmModal.items[0].supplier_name}) → Only 1 single combined email will be sent covering: ${supplierConfirmModal.items[0].fuel_grades}.`
                : `${supplierConfirmModal.items.length} Different Winning Suppliers → ${supplierConfirmModal.items.length} separate emails will be sent (each supplier only sees their own awarded grade(s)).`}
            </div>

            <div className="space-y-4">
              {supplierConfirmModal.items.map((item, idx) => (
                <div key={item.supplier_email} className="rounded-xl border border-slate-200 p-4 bg-slate-50/70 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-xs font-bold text-slate-900">
                      Email {idx + 1} of {supplierConfirmModal.items.length}: {item.supplier_name} ({item.supplier_email})
                    </div>
                    <span className="px-2 py-0.5 rounded bg-slate-900 text-white text-[10px] font-bold">
                      Grades: {item.fuel_grades}
                    </span>
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-700 mb-1">Subject</label>
                    <input
                      required
                      value={item.subject}
                      onChange={(e) => {
                        const val = e.target.value;
                        setSupplierConfirmModal((prev) => ({
                          ...prev,
                          items: prev.items.map((x, i) => (i === idx ? { ...x, subject: val } : x)),
                        }));
                      }}
                      className="w-full border border-slate-300 rounded-lg px-3 py-1.5 text-xs bg-white"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-700 mb-1">Confirmation Email Body</label>
                    <textarea
                      required
                      rows={8}
                      value={item.body}
                      onChange={(e) => {
                        const val = e.target.value;
                        setSupplierConfirmModal((prev) => ({
                          ...prev,
                          items: prev.items.map((x, i) => (i === idx ? { ...x, body: val } : x)),
                        }));
                      }}
                      className="w-full border border-slate-300 rounded-lg p-2.5 text-xs font-mono bg-white"
                    />
                  </div>
                </div>
              ))}
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
              <button
                type="button"
                onClick={() => setSupplierConfirmModal(null)}
                className="px-4 py-2 text-xs font-semibold border border-slate-300 rounded-lg hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={sendingSupplierConfirm || supplierConfirmations.some((c) => c.enquiry_id === supplierConfirmModal.enquiry.id)}
                className="px-5 py-2 text-xs bg-emerald-700 hover:bg-emerald-800 disabled:bg-slate-200 disabled:text-slate-500 text-white rounded-lg font-semibold flex items-center gap-1.5"
              >
                <Send className="w-3.5 h-3.5" />
                {sendingSupplierConfirm
                  ? 'Sending...'
                  : `Send ${supplierConfirmModal.items.length} Confirmation Email${supplierConfirmModal.items.length > 1 ? 's' : ''}`}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Email Reply / Clarification Modal */}
      {emailReplyModal && (
        <div className="fixed inset-0 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4 z-50">
          <form onSubmit={handleSendEmailReply} className="bg-white rounded-2xl max-w-xl w-full p-6 space-y-4 shadow-2xl border border-slate-200">
            <div className="flex items-start justify-between gap-2 border-b border-slate-200 pb-3">
              <div>
                <h3 className="font-bold text-slate-900">{emailReplyModal.title}</h3>
                <p className="text-xs text-slate-500 mt-0.5">To: {emailReplyModal.to_email}</p>
              </div>
              <button type="button" onClick={() => setEmailReplyModal(null)} className="p-1 text-slate-400 hover:text-slate-700">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Recipient Email</label>
              <input
                required
                type="email"
                value={emailReplyModal.to_email}
                onChange={(e) => setEmailReplyModal({ ...emailReplyModal, to_email: e.target.value })}
                className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Subject</label>
              <input
                required
                value={emailReplyModal.subject}
                onChange={(e) => setEmailReplyModal({ ...emailReplyModal, subject: e.target.value })}
                className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Email Message</label>
              <textarea
                required
                rows={8}
                value={emailReplyModal.body}
                onChange={(e) => setEmailReplyModal({ ...emailReplyModal, body: e.target.value })}
                className="w-full border border-slate-300 rounded-lg p-3 text-xs font-mono"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
              <button type="button" onClick={() => setEmailReplyModal(null)} className="px-4 py-2 text-xs border rounded-lg">
                Cancel
              </button>
              <button
                type="submit"
                disabled={sendingEmailReply}
                className="px-4 py-2 text-xs bg-blue-600 hover:bg-blue-700 text-white rounded-lg font-semibold flex items-center gap-1.5"
              >
                <Send className="w-3.5 h-3.5" />
                {sendingEmailReply ? 'Sending...' : 'Send & Mark Handled'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Email Viewer Modal (Tap Customer or Supplier Name in Enquiries / Quotes) */}
      {emailViewerModal && (
        <div className="fixed inset-0 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-2xl max-w-2xl w-full p-6 space-y-4 shadow-2xl border border-slate-200 max-h-[88vh] overflow-y-auto">
            <div className="flex items-start justify-between gap-3 border-b border-slate-200 pb-3">
              <div>
                <h3 className="font-bold text-lg text-slate-900">{emailViewerModal.title}</h3>
                {emailViewerModal.subtitle && (
                  <p className="text-xs text-slate-500 mt-0.5">{emailViewerModal.subtitle}</p>
                )}
              </div>
              <button
                type="button"
                onClick={() => setEmailViewerModal(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {emailViewerModal.items.length === 0 ? (
              <div className="p-6 text-center bg-slate-50 rounded-xl border border-slate-200 text-xs text-slate-600">
                No email history recorded yet for this contact.
              </div>
            ) : (
              <div className="space-y-3">
                {emailViewerModal.items.map((item, idx) => (
                  <div key={idx} className="rounded-xl border border-slate-200 overflow-hidden bg-slate-50/70">
                    <div className="px-4 py-2.5 bg-white border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                            (item.direction || '').toUpperCase() === 'SENT'
                              ? 'bg-blue-100 text-blue-800 border border-blue-200'
                              : 'bg-emerald-100 text-emerald-800 border border-emerald-200'
                          }`}
                        >
                          {(item.direction || '').toUpperCase() === 'SENT' ? 'Sent Email' : 'Received Email'}
                        </span>
                        <span className="text-xs font-bold text-slate-900">{item.label || item.badge}</span>
                      </div>
                      {item.timestamp && (
                        <span className="text-[11px] text-slate-500">{formatLocalDateTime(item.timestamp)}</span>
                      )}
                    </div>
                    <div className="p-4 space-y-2 text-xs">
                      {item.from && (
                        <div className="text-slate-600">
                          <strong className="text-slate-800">From:</strong> {item.from}
                        </div>
                      )}
                      {item.to && (
                        <div className="text-slate-600">
                          <strong className="text-slate-800">To:</strong> {item.to}
                        </div>
                      )}
                      {item.subject && (
                        <div className="text-slate-800">
                          <strong>Subject:</strong> {item.subject}
                        </div>
                      )}
                      <pre className="mt-2 p-3 rounded-lg bg-white border border-slate-200 text-slate-800 whitespace-pre-wrap font-mono text-[11px] max-h-72 overflow-y-auto">
                        {item.body || '(No email body saved)'}
                      </pre>
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div className="flex justify-end pt-2 border-t border-slate-200">
              <button
                type="button"
                onClick={() => setEmailViewerModal(null)}
                className="px-4 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold"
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
