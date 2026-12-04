/**
 * AI Foundation - Annual Membership (AUD $90/yr + GST OR University Student/Staff SPECIAL_ACCESS_CODE),
 * Members Chat topics, SuperAdmin AI Notes Brief, Personal Information Box, Member Calendar,
 * and URL-only Member Messaging (document/file uploads prohibited).
 */
const crypto = require('crypto');
const { z } = require('zod');

const MEMBERS_COLLECTION = 'aifoundation_members';
const CHAT_COLLECTION = 'aifoundation_member_chat';
const BRIEFS_COLLECTION = 'aifoundation_member_briefs';
const NOTES_COLLECTION = 'aifoundation_member_notes';
const APPOINTMENTS_COLLECTION = 'aifoundation_member_appointments';
const MEMBER_MESSAGES_COLLECTION = 'aifoundation_member_messages';
const MEMBERSHIP_KIND = 'membership';
const DEFAULT_PRICE_AUD_CENTS = 9000;
const GLOBAL_BRIEF_ID = 'superadmin_global';

const HANDLED_EVENTS = Object.freeze([
    'checkout.session.completed',
    'invoice.paid',
    'invoice.payment_failed',
    'customer.subscription.updated',
    'customer.subscription.deleted'
]);

const CHAT_TOPICS = Object.freeze([
    { id: 'joint-projects', label: 'Joint Projects' },
    { id: 'jobs', label: 'Jobs' },
    { id: 'asean-projects', label: 'ASEAN Projects' },
    { id: 'cambodia-ai-centre', label: 'Cambodia AI Centre' },
    { id: 'student-collaboration', label: 'Student Collaboration' }
]);
const TOPIC_IDS = CHAT_TOPICS.map(t => t.id);

const ACTIVE_STATUSES = new Set(['active', 'trialing']);
const SESSION_ID_PATTERN = /^cs_(test|live)_[A-Za-z0-9]{10,200}$/;
const MESSAGE_ID_PATTERN = /^msg_[0-9]{13}_[a-z0-9]{8}$/;
const APPOINTMENT_ID_PATTERN = /^apt_[0-9]{13}_[a-z0-9]{6,10}$/;
const DIRECT_MSG_ID_PATTERN = /^mmsg_[0-9]{13}_[a-z0-9]{6,10}$/;
const UID_PATTERN = /^[A-Za-z0-9_-]{3,128}$/;
const SUPERADMIN_BRIEF_ID_PATTERN = /^(?:superadmin_global|brief_[0-9]{13}_[a-z0-9]{6,10})$/;
const TOPIC_UPDATE_ID_PATTERN = /^topic_[0-9]{13}_[a-z0-9]{6,10}$/;
const THREAD_ID_PATTERN = /^thread_[0-9]{13}_[a-z0-9]{6,10}$/;
const USER_TOPIC_KIND = 'user_topic_update';
const USER_TOPIC_REPLY_KIND = 'user_topic_reply';
const PROJECT_MATCH_NOTICE_KIND = 'project_match_notice';
const MEMBER_THREAD_KIND = 'member_thread';
const RETURN_PATH_PATTERN = /^\/(?!\/)[A-Za-z0-9._~\-/]*$/;
const CHAT_MESSAGE_LIMIT = 100;
const CHAT_MIN_INTERVAL_MS = 3000;
const DIRECT_MSG_MIN_INTERVAL_MS = 1500;
const ACCESS_CODE_WINDOW_MS = 60 * 1000;
const ACCESS_CODE_MAX_FAILS = 5;

const SECRET_PATTERNS = [
    /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
    /\bAIza[0-9A-Za-z_-]{20,}\b/g,
    /\b(?:sk|rk|pk)_(?:live|test)_[0-9A-Za-z]{16,}\b/g,
    /\bsk-[A-Za-z0-9_-]{16,}\b/g,
    /\bwhsec_[0-9A-Za-z]{16,}\b/g,
    /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g,
    /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g
];
const LABELED_SECRET_REGEX = /((?:password|passwd|pwd|api[_-]?key|secret[_-]?key|client[_-]?secret|access[_-]?token|auth[_-]?token|private[_-]?key)\s*[:=]\s*['"]?)([^\s'",;]{4,})(['"]?)/gi;

const stripControlChars = (s) => String(s || '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim();

const ChatPostSchema = z.object({
    topic: z.enum(TOPIC_IDS),
    text: z.string()
        .transform(stripControlChars)
        .pipe(z.string().min(1, 'Write a message first.').max(2000, 'Messages can be up to 2000 characters.'))
}).strict();

const CheckoutBodySchema = z.object({
    returnPath: z.string().max(200).optional()
}).strict();

const AccessCodeSchema = z.object({
    accessCode: z.string()
        .transform(stripControlChars)
        .pipe(z.string().min(1, 'Enter your special access code.').max(120, 'Access code is too long.'))
}).strict();

const BriefSaveSchema = z.object({
    title: z.string()
        .transform(stripControlChars)
        .pipe(z.string().max(120, 'Title can be up to 120 characters.'))
        .optional(),
    rawNotes: z.string()
        .transform(stripControlChars)
        .pipe(z.string().min(1, 'Write your notes first.').max(8000, 'Notes can be up to 8000 characters.')),
    sortWithAi: z.boolean().optional()
}).strict();

const AiProjectMatchesSchema = z.object({
    matches: z.array(z.object({
        id: z.string().regex(/^C\d{1,2}$/),
        projectSummary: z.string().min(5).max(320)
    }).strict()).max(5)
}).strict();

const AiCategorizeTopicsSchema = z.object({
    shortTitle: z.string().min(2).max(110).optional(),
    topics: z.array(z.string().min(2).max(45)).min(1).max(5)
}).strict();

const TopicPublishSchema = z.object({
    rawNotes: z.string()
        .transform(stripControlChars)
        .pipe(z.string().min(1, 'Write your updates first.').max(8000, 'Updates can be up to 8000 characters.')),
    confirmSubmit: z.literal(true)
}).strict();

const TopicReplySchema = z.object({
    text: z.string()
        .transform(stripControlChars)
        .pipe(z.string().min(1, 'Write a reply first.').max(2000, 'Replies can be up to 2000 characters.'))
}).strict();

const ClearConfirmSchema = z.object({
    confirmDelete: z.literal(true)
}).strict();

const AppointmentCreateSchema = z.object({
    inviteeUid: z.string().regex(UID_PATTERN, 'Select a member to meet with.').optional(),
    inviteeUids: z.array(z.string().regex(UID_PATTERN)).min(1).max(20).optional(),
    title: z.string()
        .transform(stripControlChars)
        .pipe(z.string().min(2, 'Enter an appointment title.').max(120, 'Title can be up to 120 characters.')),
    startAt: z.string().max(64),
    durationMinutes: z.number().int().min(15).max(240).optional(),
    meetingUrl: z.string().max(500).optional(),
    notes: z.string().transform(stripControlChars).pipe(z.string().max(1000)).optional()
}).strict();

const AppointmentRespondSchema = z.object({
    status: z.enum(['accepted', 'declined'])
}).strict();

const ThreadCreateSchema = z.object({
    participantUids: z.array(z.string().regex(UID_PATTERN)).min(1, 'Select at least one member to add.').max(20),
    title: z.string()
        .transform(stripControlChars)
        .pipe(z.string().max(120, 'Thread title can be up to 120 characters.'))
        .optional()
}).strict();

const ThreadAddMembersSchema = z.object({
    participantUids: z.array(z.string().regex(UID_PATTERN)).min(1, 'Select a member to add.').max(20)
}).strict();

const MemberMessagePostSchema = z.object({
    appointmentId: z.string().regex(APPOINTMENT_ID_PATTERN).optional(),
    peerUid: z.string().regex(UID_PATTERN).optional(),
    threadId: z.string().regex(THREAD_ID_PATTERN).optional(),
    text: z.string()
        .transform(stripControlChars)
        .pipe(z.string().min(1, 'Write a message first.').max(2000, 'Messages can be up to 2000 characters.'))
}).strict();

function httpError(statusCode, message) {
    const err = new Error(message);
    err.statusCode = statusCode;
    return err;
}

function redactSecrets(input) {
    let text = String(input || '');
    let hadSecrets = false;
    for (const pattern of SECRET_PATTERNS) {
        text = text.replace(pattern, () => { hadSecrets = true; return '[REDACTED_SECRET]'; });
    }
    text = text.replace(LABELED_SECRET_REGEX, (_full, prefix, _sec, suffix) => {
        hadSecrets = true;
        return `${prefix}[REDACTED_SECRET]${suffix}`;
    });
    return { scrubbedText: text.trim(), hadSecrets };
}

function stripHtmlAndMarkdown(text) {
    return String(text || '')
        .replace(/<[^>]+>/g, '')
        .replace(/```[a-zA-Z0-9_-]*\n?/g, '')
        .replace(/```/g, '')
        .replace(/\*\*(.*?)\*\*/g, '$1')
        .replace(/^#{1,6}\s+/gm, '')
        .replace(/\r\n/g, '\n')
        .trim();
}

function extractUrls(text) {
    const matches = String(text || '').match(/(?:https?:\/\/|www\.)[^\s<>"']+/gi) || [];
    const safe = [];
    for (const token of matches) {
        const clean = token.replace(/[.,!?;:]+$/, '');
        const candidate = /^www\./i.test(clean) ? `https://${clean}` : clean;
        try {
            const u = new URL(candidate);
            if (u.protocol === 'http:' || u.protocol === 'https:') safe.push(u.href);
        } catch (_) { /* ignore malformed */ }
    }
    return [...new Set(safe)].slice(0, 20);
}

function rejectUploads(body) {
    if (!body || typeof body !== 'object') return;
    const forbidden = ['file', 'files', 'attachment', 'attachments', 'document', 'documents', 'hasUploads', 'upload', 'uploads'];
    for (const key of forbidden) {
        if (key in body && body[key] !== false && body[key] !== null && body[key] !== undefined && body[key] !== '') {
            throw httpError(400, 'Document and file uploads are not permitted. Only text and https:// URLs are allowed.');
        }
    }
    for (const val of Object.values(body)) {
        if (typeof val === 'string' && /\bdata:[a-z0-9.+-]+\/[a-z0-9.+-]+;base64,/i.test(val)) {
            throw httpError(400, 'Document and file uploads are not permitted. Only text and https:// URLs are allowed.');
        }
    }
}

function safeMeetingUrl(rawUrl) {
    const trimmed = stripControlChars(rawUrl || '');
    if (!trimmed) return '';
    const candidate = /^www\./i.test(trimmed) ? `https://${trimmed}` : trimmed;
    let parsed;
    try { parsed = new URL(candidate); } catch (_) {
        throw httpError(400, 'Meeting URL must start with https:// or http://.');
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        throw httpError(400, 'Meeting URL must start with https:// or http://.');
    }
    return parsed.href;
}

function telegramInviteUrl(env = process.env) {
    const url = String(env.TELEGRAM_INVITE_URL || '').trim();
    return /^https:\/\/t\.me\/[A-Za-z0-9_+\-/]{2,200}$/.test(url) ? url : '';
}

function membershipPriceCents(env = process.env) {
    const cents = Math.round(Number(env.MEMBERSHIP_PRICE_AUD_CENTS));
    return Number.isInteger(cents) && cents >= 50 && cents <= 99999999 ? cents : DEFAULT_PRICE_AUD_CENTS;
}

function isAccessCodeEnabled(env = process.env) {
    return Boolean(String(env.SPECIAL_ACCESS_CODE || '').trim());
}

function toIso(unixSeconds) {
    const n = Number(unixSeconds);
    return Number.isFinite(n) && n > 0 ? new Date(n * 1000).toISOString() : '';
}

function periodEndOf(subscription) {
    const item = subscription && subscription.items && Array.isArray(subscription.items.data) ? subscription.items.data[0] : null;
    return toIso((item && item.current_period_end) || (subscription && subscription.current_period_end));
}

function idOf(value) {
    if (!value) return '';
    return typeof value === 'string' ? value : String(value.id || '');
}

function isActiveRecord(record, now = Date.now()) {
    if (!record) return false;
    if (record.status === 'access_code') return true;
    if (!ACTIVE_STATUSES.has(record.status)) return false;
    const end = Date.parse(record.currentPeriodEnd || '');
    return Number.isFinite(end) && end > now;
}

function publicStatus(record, env = process.env, { complimentary = false } = {}) {
    const accessCodeEnabled = isAccessCodeEnabled(env);
    if (complimentary) {
        return {
            isMember: true,
            status: 'complimentary',
            currentPeriodEnd: '',
            cancelAtPeriodEnd: false,
            priceAudCents: membershipPriceCents(env),
            telegramUrl: telegramInviteUrl(env),
            accessCodeEnabled,
            topics: CHAT_TOPICS
        };
    }
    const active = isActiveRecord(record);
    return {
        isMember: active,
        status: record ? record.status : 'none',
        accessGrantType: record && record.accessGrantType ? record.accessGrantType : '',
        currentPeriodEnd: record ? (record.currentPeriodEnd || '') : '',
        cancelAtPeriodEnd: Boolean(record && record.cancelAtPeriodEnd),
        priceAudCents: membershipPriceCents(env),
        telegramUrl: active ? telegramInviteUrl(env) : '',
        accessCodeEnabled,
        topics: CHAT_TOPICS
    };
}

function deterministicSortBrief(scrubbedText, scope) {
    const lines = String(scrubbedText || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    const urls = extractUrls(scrubbedText);
    const actions = [];
    const updates = [];
    const headers = scope === 'personal_box'
        ? ['PROFILE & FOCUS', 'ORGANISED NOTES & PRIORITIES', 'SAVED LINKS & REMINDERS']
        : ['SUMMARY & ANNOUNCEMENTS', 'KEY UPDATES & PROJECTS', 'ACTION ITEMS & LINKS'];

    for (const line of lines) {
        const clean = line.replace(/^[-*•]\s*/, '');
        if (/^(?:todo|task|action|deadline|due|next|reminder|follow[- ]?up|schedule|meet|call)\b|^[-\[*]|^\d+[.)]/i.test(line) || /\?$/.test(clean)) {
            actions.push(`- ${clean}`);
        } else {
            updates.push(`- ${clean}`);
        }
    }

    const summaryLine = updates[0] ? updates[0].replace(/^- /, '') : (actions[0] ? actions[0].replace(/^- /, '') : 'No notes provided yet.');
    const midItems = updates.slice(0, 8);
    const linkAndActionItems = [
        ...actions.slice(0, 8),
        ...urls.map(u => `- Link: ${u}`)
    ];

    return [
        headers[0],
        summaryLine,
        '',
        headers[1],
        ...(midItems.length ? midItems : ['- No general updates recorded.']),
        '',
        headers[2],
        ...(linkAndActionItems.length ? linkAndActionItems : ['- No action items or URLs recorded.'])
    ].join('\n');
}

const BRIEF_HEADER_OR_BOILERPLATE = new Set([
    'SUMMARY & ANNOUNCEMENTS',
    'KEY UPDATES & PROJECTS',
    'ACTION ITEMS & LINKS',
    'PROFILE & FOCUS',
    'ORGANISED NOTES & PRIORITIES',
    'SAVED LINKS & REMINDERS',
    'No general updates recorded.',
    'No notes provided yet.',
    'No action items or URLs recorded.'
]);

function deriveShortTitle(sortedBrief, scrubbedNotes, explicitTitle = '') {
    const manual = stripControlChars(explicitTitle).replace(/\s+/g, ' ').trim();
    if (manual) return manual.slice(0, 90);
    const candidates = [
        ...String(sortedBrief || '').split(/\r?\n/),
        ...String(scrubbedNotes || '').split(/\r?\n/)
    ];
    for (const rawLine of candidates) {
        const cleaned = rawLine
            .replace(/^\s*[-*•]\s*/, '')
            .replace(/^TITLE:\s*/i, '')
            .replace(/\s+/g, ' ')
            .trim();
        if (!cleaned || BRIEF_HEADER_OR_BOILERPLATE.has(cleaned) || /^Link:\s*https?:\/\//i.test(cleaned)) continue;
        return cleaned.length > 85 ? `${cleaned.slice(0, 82).trimEnd()}…` : cleaned;
    }
    return 'SuperAdmin Community Update';
}

const SHORT_DOMAIN_ACRONYMS = new Set(['ai', 'ml', 'ui', 'ux', 'vr', 'ar', 'hr', 'it', 'qa']);
const MATCH_STOPWORDS = new Set([
    'profile', 'focus', 'organised', 'notes', 'priorities', 'saved', 'links', 'reminders',
    'summary', 'announcements', 'updates', 'projects', 'action', 'items', 'general',
    'recorded', 'provided', 'project', 'update', 'working', 'building', 'making', 'using',
    'study', 'studying', 'member', 'members', 'university', 'student', 'students', 'staff',
    'group', 'team', 'hello', 'today', 'week', 'month', 'year', 'link', 'redacted', 'secret',
    'the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'about', 'your', 'have',
    'has', 'had', 'are', 'was', 'were', 'will', 'can', 'not', 'but', 'all', 'our', 'out',
    'use', 'used', 'get', 'set', 'new', 'now', 'one', 'two', 'more', 'some', 'just', 'also',
    'very', 'how', 'who', 'what', 'when', 'where', 'why', 'which', 'there', 'their', 'they',
    'them', 'been', 'being', 'would', 'could', 'should', 'here', 'need', 'want', 'work',
    'helping', 'help', 'based', 'around', 'over', 'through', 'like', 'look', 'looking'
]);
const GENERIC_SINGLE_MATCH_WORDS = new Set([
    'research', 'system', 'platform', 'application', 'website', 'software', 'program', 'course'
]);
const COLLABORATION_SIGNAL_STEMS = new Set([
    'cambodia', 'khmer', 'asean', 'australia', 'australian', 'phnom',
    'capston', 'thesi', 'joint', 'collaborat', 'intern', 'internship',
    'pilot', 'fellowship', 'mentor', 'clinic', 'classroom', 'farmer', 'agritech'
]);

function normalizeKeywordStem(token) {
    let stem = token;
    if (stem.length >= 6 && /(?:ies)$/.test(stem)) stem = `${stem.slice(0, -3)}y`;
    else if (stem.length >= 6 && /(?:ing)$/.test(stem)) stem = stem.slice(0, -3);
    else if (stem.length >= 6 && /(?:es|ed)$/.test(stem)) stem = stem.slice(0, -2);
    else if (stem.length >= 5 && stem.endsWith('s') && !stem.endsWith('ss')) stem = stem.slice(0, -1);
    return stem.length >= 4 ? stem : token;
}

function extractProjectKeywords(text) {
    const withoutUrls = String(text || '').replace(/https?:\/\/\S+|www\.\S+/gi, ' ');
    const tokens = withoutUrls.toLowerCase().match(/[a-z0-9]{2,}/g) || [];
    const stems = new Map();
    for (const raw of tokens) {
        if (MATCH_STOPWORDS.has(raw)) continue;
        if (raw.length < 3 && !SHORT_DOMAIN_ACRONYMS.has(raw)) continue;
        const stem = normalizeKeywordStem(raw);
        if (MATCH_STOPWORDS.has(stem)) continue;
        if (!stems.has(stem)) stems.set(stem, raw);
    }
    return stems;
}

function cleanExcerptText(sortedBrief, peerRaw, maxLen = 360) {
    const source = String(sortedBrief || peerRaw || '');
    const lines = source
        .split(/\r?\n/)
        .map(l => l.replace(/^\s*[-*•]\s*/, '').trim())
        .filter(l => l && !BRIEF_HEADER_OR_BOILERPLATE.has(l) && !/^Link:\s*https?:\/\//i.test(l));
    const joined = (lines.length ? lines.join(' · ') : String(peerRaw || ''))
        .replace(/\s+/g, ' ')
        .trim();
    return joined.length > maxLen ? `${joined.slice(0, maxLen - 1).trimEnd()}…` : joined;
}

const TOPIC_CATEGORY_RULES = [
    ['Joint Projects', /\b(?:joint|collaborat\w*|partner\w*|co-?author\w*|consortium|open[- ]?source)\b/i],
    ['Jobs', /\b(?:job|jobs|hiring|intern|internship|career\w*|recruit\w*|vacancy|position|fellowship)\b/i],
    ['ASEAN Projects', /\b(?:asean|southeast asia|vietnam|thailand|singapore|malaysia|indonesia|philippines|laos|myanmar|brunei)\b/i],
    ['Cambodia AI Centre', /\b(?:cambodia|phnom penh|khmer|siem reap|battambang)\b/i],
    ['Student Collaboration', /\b(?:student\w*|university|campus|thesis|capstone|undergraduate|phd|masters|lecturer|faculty)\b/i],
    ['Agriculture AI', /\b(?:agricult\w*|farm\w*|crop\w*|soil|irrigation|drone\w*|agritech)\b/i],
    ['Healthcare AI', /\b(?:health\w*|medical|clinical|hospital\w*|patient\w*|radiolog\w*|telehealth|diagnos\w*)\b/i],
    ['Education & AI Literacy', /\b(?:education\w*|literacy|school\w*|teacher\w*|classroom\w*|curriculum|learning|lms|training)\b/i],
    ['AI Agents & Automation', /\b(?:agent\w*|llm\w*|rag|mcp|chatbot\w*|automation|workflow\w*|gemini|prompt\w*)\b/i],
    ['Robotics & Energy', /\b(?:robot\w*|iot|sensor\w*|hardware|embedded|microgrid|solar|energy)\b/i],
    ['Data & Governance', /\b(?:governance|compliance|privacy|security|iso|ethics|policy|audit|regulation\w*)\b/i]
];

function sanitizeTopicTags(list) {
    const out = [];
    const seen = new Set();
    for (const raw of (Array.isArray(list) ? list : [])) {
        const clean = stripControlChars(stripHtmlAndMarkdown(String(raw || '')))
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 40);
        if (clean.length < 2) continue;
        const key = clean.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(clean);
        if (out.length >= 5) break;
    }
    return out.length ? out : ['General Updates'];
}

function deterministicCategorizeTopics(scrubbedText) {
    const text = String(scrubbedText || '');
    const matched = [];
    for (const [label, regex] of TOPIC_CATEGORY_RULES) {
        if (regex.test(text)) matched.push(label);
    }
    return sanitizeTopicTags(matched);
}

function createMembershipService({ firebase, getStripe, env = process.env, now = () => Date.now(), aiClient = null }) {
    const lastPostAt = new Map();
    const lastDirectMsgAt = new Map();
    const accessFailures = new Map();
    let cachedGenAi = aiClient;

    async function getAiClient() {
        if (cachedGenAi) return cachedGenAi;
        if (String(env.AI_SKILLS_ENABLED || '').toLowerCase() === 'false') return null;
        const apiKey = String(env.GEMINI_API_KEY || '').trim();
        if (!apiKey) return null;
        try {
            const { GoogleGenAI } = await import('@google/genai');
            cachedGenAi = new GoogleGenAI({ apiKey });
            return cachedGenAi;
        } catch (e) {
            console.warn('[Membership AI] Could not initialize @google/genai:', e.message);
            return null;
        }
    }

    async function invokeModelPrompt({ systemInstruction, input }) {
        const client = await getAiClient();
        if (!client) return null;
        const model = String(env.MEMBER_MATCHER_MODEL || env.GEMINI_MODEL || 'gemini-3.5-flash-lite').trim() || 'gemini-3.5-flash-lite';
        let rawText = '';
        if (client.interactions && typeof client.interactions.create === 'function') {
            const interaction = await client.interactions.create({
                model,
                system_instruction: systemInstruction,
                input
            });
            rawText = typeof interaction?.output_text === 'string' ? interaction.output_text : '';
        } else if (client.messages && typeof client.messages.create === 'function') {
            const msgRes = await client.messages.create({
                model,
                max_tokens: 700,
                system: systemInstruction,
                messages: [{ role: 'user', content: input }]
            });
            const blocks = Array.isArray(msgRes?.content) ? msgRes.content : [];
            rawText = blocks
                .map(b => (typeof b === 'string' ? b : (b && typeof b.text === 'string' ? b.text : '')))
                .join('\n');
        } else if (client.chat && client.chat.completions && typeof client.chat.completions.create === 'function') {
            const chatRes = await client.chat.completions.create({
                model,
                temperature: 0.1,
                messages: [
                    { role: 'system', content: systemInstruction },
                    { role: 'user', content: input }
                ]
            });
            const content = chatRes?.choices?.[0]?.message?.content;
            rawText = Array.isArray(content)
                ? content.map(p => (typeof p === 'string' ? p : String(p?.text || ''))).join('\n')
                : String(content || '');
        } else if (client.responses && typeof client.responses.create === 'function') {
            const resp = await client.responses.create({
                model,
                instructions: systemInstruction,
                input
            });
            rawText = typeof resp?.output_text === 'string' ? resp.output_text : '';
        } else {
            return null;
        }
        return { text: String(rawText || ''), model };
    }

    async function sortNotesIntoBrief(rawNotes, scope) {
        const { scrubbedText, hadSecrets } = redactSecrets(rawNotes);
        const sectionsTitle = scope === 'personal_box'
            ? 'PROFILE & FOCUS, ORGANISED NOTES & PRIORITIES, SAVED LINKS & REMINDERS'
            : 'SUMMARY & ANNOUNCEMENTS, KEY UPDATES & PROJECTS, ACTION ITEMS & LINKS';

        try {
            const systemInstruction = [
                'You are a concise organizer for AI Foundation.',
                `Organize the user's raw notes cleanly into plain text using these exact section headings: ${sectionsTitle}.`,
                'Use plain text and "- " bullets only. Zero Markdown bold/headers (no ** or ###) and zero HTML tags.',
                'Preserve any http:// or https:// URLs exactly as written. Never invent facts not in the notes.'
            ].join('\n');
            const invoked = await invokeModelPrompt({ systemInstruction, input: scrubbedText });
            const text = invoked && invoked.text ? stripHtmlAndMarkdown(invoked.text) : '';
            if (text) {
                return { sortedBrief: text.slice(0, 6000), scrubbedNotes: scrubbedText, hadSecrets, modelUsed: invoked.model };
            }
        } catch (e) {
            console.warn('[Membership AI] Brief sort fell back:', e.message);
        }

        return {
            sortedBrief: deterministicSortBrief(scrubbedText, scope).slice(0, 6000),
            scrubbedNotes: scrubbedText,
            hadSecrets,
            modelUsed: 'deterministic-fallback'
        };
    }

    function verifyAccessCode(candidate, rateKey = 'anon') {
        const configured = String(env.SPECIAL_ACCESS_CODE || '').trim();
        if (!configured) throw httpError(503, 'University access code is not configured right now.');

        const t = now();
        const entry = accessFailures.get(rateKey) || { count: 0, resetAt: t + ACCESS_CODE_WINDOW_MS };
        if (t > entry.resetAt) {
            entry.count = 0;
            entry.resetAt = t + ACCESS_CODE_WINDOW_MS;
        }
        if (entry.count >= ACCESS_CODE_MAX_FAILS) {
            throw httpError(429, 'Too many access code attempts. Please wait a minute and try again.');
        }

        const hash = (s) => crypto.createHash('sha256').update(String(s || ''), 'utf8').digest();
        const match = crypto.timingSafeEqual(hash(String(candidate || '').trim()), hash(configured));
        if (!match) {
            entry.count += 1;
            accessFailures.set(rateKey, entry);
            throw httpError(403, 'Invalid special access code. This code is for university students and staff only.');
        }
        accessFailures.delete(rateKey);
    }

    async function readMember(uid) {
        const result = await firebase.readDocument(MEMBERS_COLLECTION, uid);
        if (!result || !result.ok) throw httpError(503, 'Memberships can\'t be reached right now. Please try again shortly.');
        return result.data || null;
    }

    async function getStatus(uid, { isSuperAdmin = false } = {}) {
        if (isSuperAdmin) return publicStatus(null, env, { complimentary: true });
        return publicStatus(await readMember(uid), env);
    }

    async function isMember(uid) {
        try {
            return isActiveRecord(await readMember(uid), now());
        } catch (e) {
            return false;
        }
    }

    function checkAccessCode({ rateKey = 'anon', body }) {
        const parsed = AccessCodeSchema.safeParse(body || {});
        if (!parsed.success) throw httpError(400, parsed.error.issues[0]?.message || 'Enter your special access code.');
        verifyAccessCode(parsed.data.accessCode, rateKey);
        return { valid: true, grantType: 'university_student_staff', message: 'Access code accepted. Sign in with Google to activate your membership.' };
    }

    async function redeemAccessCode({ user, body }) {
        if (user && user.isSuperAdmin) return getStatus(user.uid, { isSuperAdmin: true });
        const parsed = AccessCodeSchema.safeParse(body || {});
        if (!parsed.success) throw httpError(400, parsed.error.issues[0]?.message || 'Enter your special access code.');
        verifyAccessCode(parsed.data.accessCode, user.uid);

        const existing = await readMember(user.uid);
        if (isActiveRecord(existing, now())) return publicStatus(existing, env);

        const nowIso = new Date(now()).toISOString();
        const record = {
            uid: user.uid,
            status: 'access_code',
            accessGrantType: 'university_student_staff',
            grantedAt: nowIso,
            currentPeriodEnd: '',
            cancelAtPeriodEnd: false,
            tag: 'aifoundation',
            businessId: '#aifoundation',
            updatedAt: nowIso
        };
        const write = await firebase.writeDocument(MEMBERS_COLLECTION, user.uid, record, true);
        if (!write || !write.success) throw httpError(503, 'Could not activate your university membership right now. Please try again.');
        return publicStatus(record, env);
    }

    async function createCheckout({ user, origin, body }) {
        const stripe = getStripe();
        if (user && user.isSuperAdmin) throw httpError(409, 'SuperAdmins have complimentary membership. No payment needed.');
        if (!stripe) throw httpError(503, 'Card payments are not set up yet. Please try again later.');
        const parsed = CheckoutBodySchema.safeParse(body || {});
        if (!parsed.success) throw httpError(400, 'Invalid membership request.');
        const returnPath = parsed.data.returnPath && RETURN_PATH_PATTERN.test(parsed.data.returnPath) ? parsed.data.returnPath : '/';

        const existing = await readMember(user.uid);
        if (isActiveRecord(existing, now())) throw httpError(409, 'You are already a member.');

        const metadata = {
            tag: 'aifoundation',
            businessId: '#aifoundation',
            businessName: 'AI Foundation',
            source: 'aifoundation',
            kind: MEMBERSHIP_KIND,
            uid: user.uid
        };
        const params = {
            mode: 'subscription',
            automatic_tax: { enabled: true },
            line_items: [{
                quantity: 1,
                price_data: {
                    currency: 'aud',
                    tax_behavior: 'exclusive',
                    unit_amount: membershipPriceCents(env),
                    recurring: { interval: 'year' },
                    product_data: { name: 'AI Foundation Annual Membership' }
                }
            }],
            client_reference_id: user.uid,
            metadata,
            subscription_data: { metadata },
            success_url: `${origin}${returnPath}?membership=success&session_id={CHECKOUT_SESSION_ID}`,
            cancel_url: `${origin}${returnPath}?membership=cancelled`
        };
        if (existing && existing.stripeCustomerId) {
            params.customer = existing.stripeCustomerId;
            params.customer_update = { address: 'auto' };
        } else if (user.email) {
            params.customer_email = user.email;
        }
        const session = await stripe.checkout.sessions.create(params);
        return { url: session.url };
    }

    async function syncSubscription(subscriptionId) {
        const stripe = getStripe();
        if (!stripe || !subscriptionId) return { status: 'ignored' };
        const sub = await stripe.subscriptions.retrieve(subscriptionId);
        const uid = sub && sub.metadata ? String(sub.metadata.uid || '') : '';
        if (!sub || !sub.metadata || sub.metadata.kind !== MEMBERSHIP_KIND || !/^[A-Za-z0-9_-]{6,128}$/.test(uid)) {
            return { status: 'ignored' };
        }
        const record = {
            uid,
            status: String(sub.status || 'incomplete'),
            stripeCustomerId: idOf(sub.customer),
            stripeSubscriptionId: String(sub.id),
            currentPeriodEnd: periodEndOf(sub),
            cancelAtPeriodEnd: Boolean(sub.cancel_at_period_end),
            tag: 'aifoundation',
            businessId: '#aifoundation',
            updatedAt: new Date(now()).toISOString()
        };
        const write = await firebase.writeDocument(MEMBERS_COLLECTION, uid, record);
        if (!write || !write.success) throw new Error(`Could not save membership for ${uid}`);
        return { status: record.status, uid, record };
    }

    async function confirmCheckout({ uid, sessionId }) {
        const id = String(sessionId || '').trim();
        if (!SESSION_ID_PATTERN.test(id)) throw httpError(400, 'sessionId is required.');
        const stripe = getStripe();
        if (!stripe) throw httpError(503, 'Card payments are not set up yet.');
        let session;
        try {
            session = await stripe.checkout.sessions.retrieve(id);
        } catch (e) {
            throw httpError(404, 'Payment not found.');
        }
        if (!session || !session.metadata || session.metadata.kind !== MEMBERSHIP_KIND || session.metadata.uid !== uid) {
            throw httpError(404, 'Payment not found.');
        }
        if (session.status === 'complete' && session.subscription) {
            await syncSubscription(idOf(session.subscription));
        }
        return getStatus(uid);
    }

    async function createPortal({ uid, origin }) {
        const stripe = getStripe();
        if (!stripe) throw httpError(503, 'Card payments are not set up yet.');
        const record = await readMember(uid);
        if (!record) throw httpError(404, 'No membership found.');
        if (!record.stripeCustomerId) {
            throw httpError(404, record.status === 'access_code' ? 'University access memberships do not have a Stripe billing subscription.' : 'No membership found.');
        }
        const portal = await stripe.billingPortal.sessions.create({ customer: record.stripeCustomerId, return_url: `${origin}/` });
        return { url: portal.url };
    }

    function subscriptionIdFromInvoice(invoice) {
        if (!invoice) return '';
        const parent = invoice.parent && invoice.parent.subscription_details;
        return idOf((parent && parent.subscription) || invoice.subscription);
    }

    async function handleWebhookEvent(event) {
        if (!event || !HANDLED_EVENTS.includes(event.type)) return { handled: false };
        const obj = event.data && event.data.object;
        let subscriptionId = '';
        if (event.type === 'checkout.session.completed') {
            if (!obj || obj.mode !== 'subscription' || !obj.metadata || obj.metadata.kind !== MEMBERSHIP_KIND) return { handled: false };
            subscriptionId = idOf(obj.subscription);
        } else if (event.type.startsWith('invoice.')) {
            subscriptionId = subscriptionIdFromInvoice(obj);
        } else {
            subscriptionId = idOf(obj);
        }
        if (!subscriptionId) return { handled: false };
        const result = await syncSubscription(subscriptionId);
        return { handled: result.status !== 'ignored', ...result };
    }

    async function assertChatAccess(user) {
        if (user.isAdmin || user.isSuperAdmin) return;
        if (!(await isMember(user.uid))) throw httpError(403, 'The members chat is for active members.');
    }

    async function listMessages(user, topic) {
        await assertChatAccess(user);
        if (!TOPIC_IDS.includes(topic)) throw httpError(400, 'Choose a topic.');
        const rows = await firebase.queryDocuments(CHAT_COLLECTION, { where: [{ field: 'topic', op: '==', value: topic }] });
        if (!rows) throw httpError(503, 'The chat can\'t be reached right now. Please try again shortly.');
        return rows
            .map(r => ({
                id: r.id,
                topic: r.fields.topic,
                text: String(r.fields.text || ''),
                authorName: String(r.fields.authorName || 'Member'),
                createdAt: String(r.fields.createdAt || ''),
                mine: r.fields.authorUid === user.uid
            }))
            .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
            .slice(-CHAT_MESSAGE_LIMIT);
    }

    async function postMessage(user, body) {
        await assertChatAccess(user);
        rejectUploads(body);
        const parsed = ChatPostSchema.safeParse(body || {});
        if (!parsed.success) throw httpError(400, parsed.error.issues[0]?.message || 'Invalid message.');
        const t = now();
        if (t - (lastPostAt.get(user.uid) || 0) < CHAT_MIN_INTERVAL_MS) throw httpError(429, 'Please wait a moment before sending another message.');
        lastPostAt.set(user.uid, t);
        const id = `msg_${t}_${Math.random().toString(36).slice(2, 10).padEnd(8, '0')}`;
        const message = {
            topic: parsed.data.topic,
            text: parsed.data.text,
            authorUid: user.uid,
            authorName: String(user.name || (user.email || '').split('@')[0] || 'Member').slice(0, 80),
            createdAt: new Date(t).toISOString(),
            tag: 'aifoundation',
            businessId: '#aifoundation'
        };
        const write = await firebase.writeDocument(CHAT_COLLECTION, id, message, false);
        if (!write || !write.success) throw httpError(503, 'Your message could not be sent. Please try again.');
        return { id, topic: message.topic, text: message.text, authorName: message.authorName, createdAt: message.createdAt, mine: true };
    }

    async function deleteMessage(user, id) {
        if (!user.isAdmin && !user.isSuperAdmin) throw httpError(403, 'Administrator access required.');
        if (!MESSAGE_ID_PATTERN.test(String(id || ''))) throw httpError(400, 'Invalid message.');
        const result = await firebase.deleteDocument(CHAT_COLLECTION, id);
        if (!result || !result.success) throw httpError(503, 'The message could not be deleted. Please try again.');
        return { deleted: id };
    }

    // ---- SuperAdmin Random Notes -> AI Brief + Personal Updates & 3-Signal Interest Matching ----
    async function categorizeUpdateTopics(scrubbedText, sortedBrief, explicitTitle = '', { useAi = true } = {}) {
        const fallbackTopics = deterministicCategorizeTopics(`${explicitTitle}\n${scrubbedText}`);
        const fallbackTitle = deriveShortTitle(sortedBrief, scrubbedText, explicitTitle);
        if (!useAi) {
            return { shortTitle: fallbackTitle, categories: fallbackTopics, modelUsed: 'deterministic-fallback' };
        }
        const systemInstruction = [
            'You categorize a member\'s project update into 1 to 5 concise topic labels and a short title.',
            'Return ONLY valid JSON with no markdown fences and no extra keys:',
            '{"shortTitle":"Concise 4-10 word headline","topics":["Topic 1","Topic 2"]}',
            'Choose all applicable topics from: Joint Projects, Jobs, ASEAN Projects, Cambodia AI Centre, Student Collaboration, plus specific domain topics (e.g. Agriculture AI, Healthcare AI, Education & AI Literacy, AI Agents & Automation, Robotics & Energy, Data & Governance).',
            'An update may belong to multiple topics. Plain text only, never invent facts.'
        ].join('\n');
        try {
            const invoked = await invokeModelPrompt({
                systemInstruction,
                input: `CATEGORIZE_UPDATE:\n${String(scrubbedText).slice(0, 2000)}`
            });
            const rawText = String(invoked?.text || '')
                .replace(/^```(?:json)?\s*/i, '')
                .replace(/```\s*$/i, '')
                .trim();
            if (rawText) {
                const parsed = AiCategorizeTopicsSchema.safeParse(JSON.parse(rawText));
                if (parsed.success) {
                    const manualTitle = stripControlChars(explicitTitle).replace(/\s+/g, ' ').trim();
                    const resolvedTitle = manualTitle
                        ? manualTitle.slice(0, 90)
                        : stripControlChars(stripHtmlAndMarkdown(parsed.data.shortTitle || fallbackTitle)).slice(0, 85) || fallbackTitle;
                    return {
                        shortTitle: resolvedTitle,
                        categories: sanitizeTopicTags(parsed.data.topics),
                        modelUsed: invoked.model
                    };
                }
            }
        } catch (e) {
            console.warn('[Membership AI] Topic categorization fell back:', e.message);
        }
        return { shortTitle: fallbackTitle, categories: fallbackTopics, modelUsed: 'deterministic-fallback' };
    }

    async function findSimilarMemberProjects(user, scrubbedNotes, { useAi = false, existingCache = null, myCategories = [] } = {}) {
        if (!scrubbedNotes || !String(scrubbedNotes).trim() || typeof firebase.listDocuments !== 'function') {
            return { matches: [], cacheEntries: [] };
        }
        const [noteDocs, memberDocs, userDocs, chatDocs] = await Promise.all([
            firebase.listDocuments(NOTES_COLLECTION),
            firebase.listDocuments(MEMBERS_COLLECTION),
            firebase.listDocuments('users'),
            firebase.listDocuments(CHAT_COLLECTION).catch(() => [])
        ]);
        if (!Array.isArray(noteDocs)) return { matches: [], cacheEntries: [] };

        const currentTime = now();
        const activeUids = new Set();
        for (const m of (memberDocs || [])) {
            if (m && m.id && m.fields && isActiveRecord(m.fields, currentTime)) activeUids.add(m.id);
        }
        const userMap = new Map();
        for (const u of (userDocs || [])) {
            if (u && u.id && u.fields) userMap.set(u.id, u.fields);
        }

        const peerEntries = new Map();
        const ensurePeerEntry = (uid) => {
            if (!peerEntries.has(uid)) {
                peerEntries.set(uid, {
                    uid,
                    rawNotes: '',
                    sortedBrief: '',
                    shortTitle: '',
                    categories: [],
                    hasPublishedProject: false,
                    hasTopicReply: false,
                    replyText: '',
                    replyCategories: [],
                    updatedAt: ''
                });
            }
            return peerEntries.get(uid);
        };

        for (const d of noteDocs) {
            if (d && d.id && d.id !== user.uid && d.fields && !d.fields.published) {
                const entry = ensurePeerEntry(d.id);
                entry.rawNotes = String(d.fields.rawNotes || '');
                entry.sortedBrief = String(d.fields.sortedBrief || '');
                entry.shortTitle = String(d.fields.shortTitle || '');
                entry.categories = Array.isArray(d.fields.categories) ? d.fields.categories : [];
                entry.hasPublishedProject = Boolean(entry.rawNotes || entry.sortedBrief);
                entry.updatedAt = String(d.fields.updatedAt || '');
            }
        }

        const chatList = Array.isArray(chatDocs) ? chatDocs : [];
        const topicsById = new Map();
        for (const c of chatList) {
            if (c && c.id && c.fields && c.fields.kind === USER_TOPIC_KIND) {
                topicsById.set(c.id, c.fields);
            }
        }

        for (const c of chatList) {
            if (!c || !c.fields || c.fields.kind !== USER_TOPIC_KIND) continue;
            const aUid = String(c.fields.authorUid || '');
            if (!aUid || aUid === user.uid) continue;
            const entry = ensurePeerEntry(aUid);
            const topicCats = Array.isArray(c.fields.categories) ? c.fields.categories : [];
            const extraText = String(c.fields.sortedBrief || c.fields.shortTitle || '').trim();
            entry.categories = sanitizeTopicTags([...entry.categories, ...topicCats]);
            if (extraText && !entry.rawNotes.includes(extraText)) {
                entry.rawNotes = (entry.rawNotes ? `${entry.rawNotes}\n${extraText}` : extraText).slice(0, 2400);
            }
            if (!entry.sortedBrief && c.fields.sortedBrief) entry.sortedBrief = String(c.fields.sortedBrief);
            if (!entry.shortTitle && c.fields.shortTitle) entry.shortTitle = String(c.fields.shortTitle);
            if (extraText) entry.hasPublishedProject = true;
            const topicTs = String(c.fields.updatedAt || c.fields.createdAt || '');
            if (topicTs > entry.updatedAt) entry.updatedAt = topicTs;
        }

        // Pillar 2 signal: active members replying to Topics Chat rows show genuine topic interest
        for (const c of chatList) {
            if (!c || !c.fields || c.fields.kind !== USER_TOPIC_REPLY_KIND) continue;
            const aUid = String(c.fields.authorUid || '');
            if (!aUid || aUid === user.uid) continue;
            const cleanReply = redactSecrets(String(c.fields.text || '')).scrubbedText.trim();
            if (!cleanReply) continue;
            const entry = ensurePeerEntry(aUid);
            const parentTopic = topicsById.get(String(c.fields.parentTopicId || '')) || {};
            const parentCats = Array.isArray(parentTopic.categories) ? parentTopic.categories : [];
            const replyOwnCats = deterministicCategorizeTopics(cleanReply).filter(cat => cat !== 'General Updates');
            entry.replyCategories = sanitizeTopicTags([...entry.replyCategories, ...parentCats, ...replyOwnCats]);
            const parentTitle = String(parentTopic.shortTitle || '').trim();
            const replyLine = parentTitle
                ? `Replied on "${parentTitle}": ${cleanReply}`
                : `Replied: ${cleanReply}`;
            if (!entry.replyText.includes(replyLine)) {
                entry.replyText = (entry.replyText ? `${entry.replyText} · ${replyLine}` : replyLine).slice(0, 1400);
            }
            entry.hasTopicReply = true;
            const repTs = String(c.fields.createdAt || '');
            if (repTs > entry.updatedAt) entry.updatedAt = repTs;
        }

        const effectiveMyCategories = (Array.isArray(myCategories) && myCategories.length)
            ? myCategories
            : deterministicCategorizeTopics(scrubbedNotes);
        const myCatSet = new Set(
            effectiveMyCategories
                .map(x => String(x || '').trim().toLowerCase())
                .filter(x => x && x !== 'general updates')
        );
        const myKeywords = extractProjectKeywords(scrubbedNotes);
        const hasDistinctSingle = (arr) => arr.length === 1 && arr[0].length >= 6 && !GENERIC_SINGLE_MATCH_WORDS.has(arr[0]);

        const candidates = [];
        for (const d of peerEntries.values()) {
            const uFields = userMap.get(d.uid) || {};
            const role = String(uFields.role || 'supporter').toLowerCase();
            const isElevated = role === 'superadmin' || role === 'super_admin' || role === 'admin' || uFields.isSuperAdmin === true;
            if (!activeUids.has(d.uid) && !isElevated) continue;

            const peerProjectRaw = d.hasPublishedProject
                ? redactSecrets(String(d.rawNotes || d.sortedBrief || '')).scrubbedText
                : '';
            const peerReplyRaw = d.hasTopicReply ? redactSecrets(String(d.replyText || '')).scrubbedText : '';
            if (!peerProjectRaw && !peerReplyRaw) continue;

            const projectKeywords = peerProjectRaw ? extractProjectKeywords(peerProjectRaw) : new Map();
            const replyKeywords = peerReplyRaw ? extractProjectKeywords(peerReplyRaw) : new Map();
            const projectSharedKeywords = [];
            const replySharedKeywords = [];
            for (const [stem, label] of myKeywords.entries()) {
                if (projectKeywords.has(stem)) projectSharedKeywords.push(label);
                if (replyKeywords.has(stem)) replySharedKeywords.push(label);
            }

            const projectSharedTopics = (Array.isArray(d.categories) ? d.categories : [])
                .filter(cat => myCatSet.has(String(cat || '').trim().toLowerCase()));
            const replySharedTopics = (Array.isArray(d.replyCategories) ? d.replyCategories : [])
                .filter(cat => myCatSet.has(String(cat || '').trim().toLowerCase()));

            // 3-pillar integer scoring (45% Published Project + 35% Topic Replies + 20% Complementary Collaboration)
            const P = d.hasPublishedProject
                ? Math.min(100, projectSharedTopics.length * 45 + projectSharedKeywords.length * 30 + (hasDistinctSingle(projectSharedKeywords) ? 35 : 0))
                : 0;
            const R = d.hasTopicReply
                ? Math.min(100, (replySharedTopics.length ? 60 + (replySharedTopics.length - 1) * 25 : 0) + replySharedKeywords.length * 30 + (hasDistinctSingle(replySharedKeywords) ? 35 : 0))
                : 0;

            let collabCount = 0;
            if (P > 0 || R > 0) {
                for (const stem of myKeywords.keys()) {
                    if (COLLABORATION_SIGNAL_STEMS.has(stem) && (projectKeywords.has(stem) || replyKeywords.has(stem))) {
                        collabCount += 1;
                    }
                }
            }
            const C = (P > 0 || R > 0) ? Math.min(100, collabCount * 50) : 0;
            const interestScore = Math.round(P * 0.45 + R * 0.35 + C * 0.20);
            if (P === 0 && R === 0) continue;

            const matchSource = (d.hasPublishedProject && d.hasTopicReply)
                ? 'project_and_reply'
                : (d.hasPublishedProject ? 'published_project' : 'topic_reply_interest');
            const shared = [...new Set([...projectSharedKeywords, ...replySharedKeywords])];
            const sharedTopics = sanitizeTopicTags([...projectSharedTopics, ...replySharedTopics])
                .filter(t => t !== 'General Updates');

            const rawName = String(uFields.displayName || '').trim();
            const emailPrefix = String(uFields.email || '').split('@')[0];
            const displayName = rawName || emailPrefix || 'Member';
            const roleLabel = (role === 'superadmin' || role === 'super_admin' || uFields.isSuperAdmin === true)
                ? 'SuperAdmin'
                : (role === 'admin' ? 'Admin' : 'Member');

            let cleanPeerExcerpt = '';
            if (matchSource === 'topic_reply_interest') {
                cleanPeerExcerpt = cleanExcerptText('', peerReplyRaw, 320);
            } else if (matchSource === 'project_and_reply' && peerReplyRaw) {
                cleanPeerExcerpt = `${cleanExcerptText(d.sortedBrief, peerProjectRaw, 220)} | ${cleanExcerptText('', peerReplyRaw, 120)}`.slice(0, 360);
            } else {
                cleanPeerExcerpt = cleanExcerptText(d.sortedBrief, peerProjectRaw, 360);
            }

            candidates.push({
                peerUid: d.uid,
                displayName,
                roleLabel,
                peerUpdatedAt: d.updatedAt,
                peerShortTitle: d.shortTitle,
                matchSource,
                interestScore,
                shared,
                sharedTopics,
                cleanPeerExcerpt
            });
        }

        if (!candidates.length) return { matches: [], cacheEntries: [] };

        const cachedByPeer = new Map();
        if (Array.isArray(existingCache)) {
            for (const c of existingCache) {
                if (c && c.peerUid && c.projectSummary) cachedByPeer.set(c.peerUid, c);
            }
        }

        if (useAi) {
            const topCandidates = [...candidates]
                .sort((a, b) => b.interestScore - a.interestScore)
                .slice(0, 8);
            const idToCandidate = new Map();
            const candidateLines = topCandidates.map((c, idx) => {
                const cid = `C${idx + 1}`;
                idToCandidate.set(cid, c);
                const sourceTag = c.matchSource === 'topic_reply_interest'
                    ? ' [Topic Reply Interest]'
                    : (c.matchSource === 'project_and_reply' ? ' [Project + Topic Reply]' : '');
                const catTag = c.sharedTopics.length ? ` [Shared topics: ${c.sharedTopics.join(', ')}]` : '';
                return `${cid}:${sourceTag}${catTag} ${c.cleanPeerExcerpt}`;
            });
            const systemInstruction = [
                'You compare a member\'s project updates with other AI Foundation members\' project excerpts and topic chat replies.',
                'Return ONLY valid JSON with no markdown fences and no extra keys:',
                '{"matches":[{"id":"C1","projectSummary":"1-2 concise plain sentences summarizing that member\'s project or topic interest."}]}',
                'Include up to 3 candidates who have genuinely similar projects, complementary collaborations, or active reply interest in related topics.',
                'Return {"matches":[]} if none are similar or interested.',
                'projectSummary must be plain text (max 240 chars), based strictly on that candidate\'s excerpt, with zero invented facts and zero contact details.'
            ].join('\n');
            const input = `USER_UPDATES:\n${String(scrubbedNotes).slice(0, 2000)}\n\nCANDIDATES:\n${candidateLines.join('\n')}`;

            try {
                const invoked = await invokeModelPrompt({ systemInstruction, input });
                const rawText = String(invoked?.text || '')
                    .replace(/^```(?:json)?\s*/i, '')
                    .replace(/```\s*$/i, '')
                    .trim();
                if (rawText) {
                    const parsed = AiProjectMatchesSchema.safeParse(JSON.parse(rawText));
                    if (parsed.success) {
                        const matches = [];
                        const cacheEntries = [];
                        const seenPeers = new Set();
                        for (const m of parsed.data.matches) {
                            const c = idToCandidate.get(m.id);
                            if (!c || seenPeers.has(c.peerUid)) continue;
                            seenPeers.add(c.peerUid);
                            const summary = stripHtmlAndMarkdown(m.projectSummary).replace(/\s+/g, ' ').trim().slice(0, 260);
                            if (!summary) continue;
                            matches.push({
                                peerUid: c.peerUid,
                                displayName: c.displayName,
                                roleLabel: c.roleLabel,
                                matchSource: c.matchSource,
                                interestScore: c.interestScore,
                                projectSummary: summary,
                                sharedTopics: c.sharedTopics,
                                modelUsed: invoked.model
                            });
                            cacheEntries.push({
                                peerUid: c.peerUid,
                                peerUpdatedAt: c.peerUpdatedAt,
                                projectSummary: summary,
                                modelUsed: invoked.model
                            });
                        }
                        return { matches, cacheEntries };
                    }
                }
            } catch (e) {
                console.warn('[Membership AI] Similar project match fell back:', e.message);
            }
        }

        const deterministicMatches = candidates
            .filter(c => c.interestScore >= 20)
            .sort((a, b) => b.interestScore - a.interestScore)
            .slice(0, 3)
            .map(c => {
                const cached = cachedByPeer.get(c.peerUid);
                if (!useAi && cached && cached.peerUpdatedAt === c.peerUpdatedAt && cached.projectSummary) {
                    return {
                        peerUid: c.peerUid,
                        displayName: c.displayName,
                        roleLabel: c.roleLabel,
                        matchSource: c.matchSource,
                        interestScore: c.interestScore,
                        projectSummary: String(cached.projectSummary),
                        sharedTopics: c.sharedTopics,
                        modelUsed: String(cached.modelUsed || 'deterministic-fallback')
                    };
                }
                const overlapLabels = [...c.sharedTopics, ...c.shared].slice(0, 4);
                const focusPrefix = c.matchSource === 'topic_reply_interest'
                    ? 'Shared topic interest'
                    : 'Shared project focus';
                const focusTag = overlapLabels.length ? ` (${focusPrefix}: ${overlapLabels.join(', ')})` : '';
                const maxExcerpt = Math.max(40, 240 - focusTag.length);
                const shortEx = c.cleanPeerExcerpt.length > maxExcerpt
                    ? `${c.cleanPeerExcerpt.slice(0, maxExcerpt - 1).trimEnd()}…`
                    : c.cleanPeerExcerpt;
                return {
                    peerUid: c.peerUid,
                    displayName: c.displayName,
                    roleLabel: c.roleLabel,
                    matchSource: c.matchSource,
                    interestScore: c.interestScore,
                    projectSummary: `${shortEx}${focusTag}`.slice(0, 260),
                    sharedTopics: c.sharedTopics,
                    modelUsed: 'deterministic-fallback'
                };
            });

        return { matches: deterministicMatches, cacheEntries: [] };
    }

    async function listMatchNotifications(user) {
        if (typeof firebase.listDocuments !== 'function') return [];
        const docs = await firebase.listDocuments(MEMBER_MESSAGES_COLLECTION).catch(() => null);
        if (!Array.isArray(docs)) return [];
        return docs
            .filter(d => d && d.id && d.fields && d.fields.kind === PROJECT_MATCH_NOTICE_KIND && d.fields.notifyForUid === user.uid)
            .map(d => ({
                id: d.id,
                peerUid: String(d.fields.peerUid || d.fields.senderUid || ''),
                peerName: String(d.fields.senderName || 'Member'),
                relatedTopicId: String(d.fields.relatedTopicId || ''),
                sharedTopics: Array.isArray(d.fields.sharedTopics) ? d.fields.sharedTopics : [],
                text: String(d.fields.text || ''),
                createdAt: String(d.fields.createdAt || '')
            }))
            .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
            .slice(0, 30);
    }

    function mapSuperAdminBriefDoc(id, doc, includeRaw) {
        const sortedBrief = String(doc.sortedBrief || '');
        const rawNotes = String(doc.rawNotes || '');
        return {
            id,
            shortTitle: String(doc.shortTitle || deriveShortTitle(sortedBrief, rawNotes)),
            sortedBrief,
            updatedAt: String(doc.updatedAt || ''),
            updatedBy: String(doc.updatedByName || 'SuperAdmin'),
            modelUsed: String(doc.modelUsed || ''),
            ...(includeRaw ? { rawNotes } : {})
        };
    }

    async function getNotesAndBriefs(user) {
        await assertChatAccess(user);
        const listBriefsPromise = typeof firebase.listDocuments === 'function'
            ? firebase.listDocuments(BRIEFS_COLLECTION).catch(() => null)
            : Promise.resolve(null);
        const [briefRes, noteRes, allBriefDocs] = await Promise.all([
            firebase.readDocument(BRIEFS_COLLECTION, GLOBAL_BRIEF_ID),
            firebase.readDocument(NOTES_COLLECTION, user.uid),
            listBriefsPromise
        ]);
        if (!briefRes || !briefRes.ok || !noteRes || !noteRes.ok) {
            throw httpError(503, 'Notes and briefs cannot be reached right now. Please try again shortly.');
        }
        const briefDoc = briefRes.data || null;
        const noteDoc = noteRes.data || null;
        let activeNoteDoc = noteDoc;
        if (noteDoc && noteDoc.published) {
            await firebase.deleteDocument(NOTES_COLLECTION, user.uid).catch(() => null);
            activeNoteDoc = null;
        }

        let superadminBriefs = [];
        if (Array.isArray(allBriefDocs)) {
            superadminBriefs = allBriefDocs
                .filter(d => d && d.id && d.id !== GLOBAL_BRIEF_ID && d.fields && String(d.fields.sortedBrief || '').trim())
                .map(d => mapSuperAdminBriefDoc(d.id, d.fields, Boolean(user.isSuperAdmin)))
                .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
        }
        if (!superadminBriefs.length && briefDoc && String(briefDoc.sortedBrief || '').trim()) {
            superadminBriefs = [mapSuperAdminBriefDoc(GLOBAL_BRIEF_ID, briefDoc, Boolean(user.isSuperAdmin))];
        }

        let similarProjects = [];
        if (activeNoteDoc && activeNoteDoc.rawNotes) {
            const sim = await findSimilarMemberProjects(user, String(activeNoteDoc.rawNotes), {
                useAi: false,
                existingCache: activeNoteDoc.similarProjectsCache,
                myCategories: Array.isArray(activeNoteDoc.categories) ? activeNoteDoc.categories : []
            });
            similarProjects = sim.matches;
        }
        const matchNotifications = await listMatchNotifications(user);

        const primaryBrief = briefDoc
            ? mapSuperAdminBriefDoc(GLOBAL_BRIEF_ID, briefDoc, Boolean(user.isSuperAdmin))
            : { id: GLOBAL_BRIEF_ID, shortTitle: '', sortedBrief: '', updatedAt: '', updatedBy: '', modelUsed: '', ...(user.isSuperAdmin ? { rawNotes: '' } : {}) };

        return {
            superadminBrief: primaryBrief,
            superadminBriefs,
            personalBox: {
                rawNotes: activeNoteDoc ? String(activeNoteDoc.rawNotes || '') : '',
                shortTitle: activeNoteDoc ? String(activeNoteDoc.shortTitle || '') : '',
                categories: activeNoteDoc && Array.isArray(activeNoteDoc.categories) ? activeNoteDoc.categories : [],
                sortedBrief: activeNoteDoc ? String(activeNoteDoc.sortedBrief || '') : '',
                published: false,
                publishedTopicId: '',
                updatedAt: activeNoteDoc ? String(activeNoteDoc.updatedAt || '') : '',
                modelUsed: activeNoteDoc ? String(activeNoteDoc.modelUsed || '') : ''
            },
            similarProjects,
            matchNotifications
        };
    }

    async function saveSuperAdminBrief(user, body) {
        if (!user.isSuperAdmin) throw httpError(403, 'SuperAdmin access required.');
        rejectUploads(body);
        const parsed = BriefSaveSchema.safeParse(body || {});
        if (!parsed.success) throw httpError(400, parsed.error.issues[0]?.message || 'Write your notes first.');

        const sorted = parsed.data.sortWithAi === false
            ? {
                sortedBrief: deterministicSortBrief(redactSecrets(parsed.data.rawNotes).scrubbedText, 'superadmin_global'),
                scrubbedNotes: redactSecrets(parsed.data.rawNotes).scrubbedText,
                hadSecrets: redactSecrets(parsed.data.rawNotes).hadSecrets,
                modelUsed: 'deterministic-fallback'
            }
            : await sortNotesIntoBrief(parsed.data.rawNotes, 'superadmin_global');

        const t = now();
        const nowIso = new Date(t).toISOString();
        const shortTitle = deriveShortTitle(sorted.sortedBrief, sorted.scrubbedNotes, parsed.data.title || '');
        const updatedByName = String(user.name || (user.email || '').split('@')[0] || 'SuperAdmin').slice(0, 80);
        const entryId = `brief_${t}_${Math.random().toString(36).slice(2, 8).padEnd(6, '0')}`;
        const baseDoc = {
            shortTitle,
            rawNotes: sorted.scrubbedNotes,
            sortedBrief: sorted.sortedBrief,
            modelUsed: sorted.modelUsed,
            updatedByUid: user.uid,
            updatedByName,
            updatedAt: nowIso,
            tag: 'aifoundation',
            businessId: '#aifoundation'
        };

        const [globalWrite, entryWrite] = await Promise.all([
            firebase.writeDocument(BRIEFS_COLLECTION, GLOBAL_BRIEF_ID, { id: GLOBAL_BRIEF_ID, ...baseDoc }, true),
            firebase.writeDocument(BRIEFS_COLLECTION, entryId, { id: entryId, ...baseDoc }, false)
        ]);
        if (!globalWrite || !globalWrite.success || !entryWrite || !entryWrite.success) {
            throw httpError(503, 'Could not save the AI brief right now.');
        }
        return {
            superadminBrief: {
                id: entryId,
                shortTitle,
                rawNotes: baseDoc.rawNotes,
                sortedBrief: baseDoc.sortedBrief,
                updatedAt: baseDoc.updatedAt,
                updatedBy: baseDoc.updatedByName,
                modelUsed: baseDoc.modelUsed
            },
            hadSecrets: sorted.hadSecrets
        };
    }

    async function deleteSuperAdminBrief(user, id, body) {
        if (!user.isSuperAdmin) throw httpError(403, 'SuperAdmin access required.');
        const targetId = String(id || '').trim();
        if (!SUPERADMIN_BRIEF_ID_PATTERN.test(targetId)) throw httpError(400, 'Invalid brief ID.');
        const parsed = ClearConfirmSchema.safeParse(body || {});
        if (!parsed.success) throw httpError(400, 'Confirm delete first.');

        const del = await firebase.deleteDocument(BRIEFS_COLLECTION, targetId);
        if (!del || !del.success) throw httpError(503, 'Could not delete the brief right now.');

        if (targetId !== GLOBAL_BRIEF_ID && typeof firebase.listDocuments === 'function') {
            const remaining = await firebase.listDocuments(BRIEFS_COLLECTION).catch(() => null);
            const hasMore = Array.isArray(remaining) && remaining.some(d => d && d.id && d.id !== GLOBAL_BRIEF_ID);
            if (!hasMore) await firebase.deleteDocument(BRIEFS_COLLECTION, GLOBAL_BRIEF_ID).catch(() => null);
        }
        return { deleted: targetId };
    }

    async function savePersonalBox(user, body) {
        await assertChatAccess(user);
        rejectUploads(body);
        const parsed = BriefSaveSchema.safeParse(body || {});
        if (!parsed.success) throw httpError(400, parsed.error.issues[0]?.message || 'Write your notes first.');

        const existingRes = await firebase.readDocument(NOTES_COLLECTION, user.uid);
        const existing = existingRes && existingRes.ok ? existingRes.data : null;
        const { scrubbedText, hadSecrets } = redactSecrets(parsed.data.rawNotes);

        let sortedBrief = existing ? String(existing.sortedBrief || '') : '';
        let modelUsed = existing ? String(existing.modelUsed || '') : '';
        if (parsed.data.sortWithAi !== false) {
            const sorted = await sortNotesIntoBrief(scrubbedText, 'personal_box');
            sortedBrief = sorted.sortedBrief;
            modelUsed = sorted.modelUsed;
        }

        const catRes = await categorizeUpdateTopics(scrubbedText, sortedBrief, '', {
            useAi: parsed.data.sortWithAi !== false
        });
        const sim = await findSimilarMemberProjects(user, scrubbedText, {
            useAi: parsed.data.sortWithAi !== false,
            myCategories: catRes.categories
        });
        const nowIso = new Date(now()).toISOString();
        const doc = {
            uid: user.uid,
            rawNotes: scrubbedText,
            shortTitle: catRes.shortTitle,
            categories: catRes.categories,
            sortedBrief,
            modelUsed,
            published: Boolean(existing && existing.published),
            publishedTopicId: existing ? String(existing.publishedTopicId || '') : '',
            similarProjectsCache: sim.cacheEntries,
            updatedAt: nowIso,
            tag: 'aifoundation',
            businessId: '#aifoundation'
        };
        const write = await firebase.writeDocument(NOTES_COLLECTION, user.uid, doc, true);
        if (!write || !write.success) throw httpError(503, 'Could not save your Updates & AI Brief right now.');
        const matchNotifications = await listMatchNotifications(user);
        return {
            personalBox: {
                rawNotes: doc.rawNotes,
                shortTitle: doc.shortTitle,
                categories: doc.categories,
                sortedBrief: doc.sortedBrief,
                published: doc.published,
                publishedTopicId: doc.publishedTopicId,
                updatedAt: doc.updatedAt,
                modelUsed: doc.modelUsed
            },
            similarProjects: sim.matches,
            matchNotifications,
            hadSecrets
        };
    }

    // ---- Confirmed User Updates -> Public Collapsed Topics Feed + Bi-Directional Match Messaging ----
    function mapPublishedTopic(doc, repliesByParent, user) {
        const f = doc.fields || {};
        const authorUid = String(f.authorUid || '');
        const replies = (repliesByParent.get(doc.id) || [])
            .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
            .slice(-CHAT_MESSAGE_LIMIT);
        return {
            id: doc.id,
            shortTitle: String(f.shortTitle || deriveShortTitle(f.sortedBrief, '')),
            categories: sanitizeTopicTags(f.categories),
            sortedBrief: String(f.sortedBrief || ''),
            authorName: String(f.authorName || 'Member'),
            peerUid: authorUid,
            createdAt: String(f.createdAt || ''),
            updatedAt: String(f.updatedAt || f.createdAt || ''),
            modelUsed: String(f.modelUsed || ''),
            replyCount: replies.length,
            replies,
            mine: authorUid === user.uid,
            canDelete: authorUid === user.uid || Boolean(user.isAdmin || user.isSuperAdmin)
        };
    }

    async function listPublishedTopics(user) {
        await assertChatAccess(user);
        if (typeof firebase.listDocuments !== 'function') {
            return { topics: [], availableCategories: [], matchNotifications: [] };
        }
        const [docs, matchNotifications] = await Promise.all([
            firebase.listDocuments(CHAT_COLLECTION),
            listMatchNotifications(user)
        ]);
        if (!Array.isArray(docs)) throw httpError(503, 'Topics feed cannot be reached right now.');

        const repliesByParent = new Map();
        const topicDocs = [];
        for (const d of docs) {
            if (!d || !d.id || !d.fields) continue;
            if (d.fields.kind === USER_TOPIC_KIND) {
                topicDocs.push(d);
            } else if (d.fields.kind === USER_TOPIC_REPLY_KIND && d.fields.parentTopicId) {
                const pid = String(d.fields.parentTopicId);
                if (!repliesByParent.has(pid)) repliesByParent.set(pid, []);
                repliesByParent.get(pid).push({
                    id: d.id,
                    text: String(d.fields.text || ''),
                    authorName: String(d.fields.authorName || 'Member'),
                    createdAt: String(d.fields.createdAt || ''),
                    mine: d.fields.authorUid === user.uid,
                    canDelete: d.fields.authorUid === user.uid || Boolean(user.isAdmin || user.isSuperAdmin)
                });
            }
        }

        const topics = topicDocs
            .map(d => mapPublishedTopic(d, repliesByParent, user))
            .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
            .slice(0, CHAT_MESSAGE_LIMIT);

        const catCounts = new Map();
        for (const item of topics) {
            for (const cat of item.categories) {
                catCounts.set(cat, (catCounts.get(cat) || 0) + 1);
            }
        }
        const availableCategories = [...catCounts.entries()]
            .map(([name, count]) => ({ name, count }))
            .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));

        return { topics, availableCategories, matchNotifications };
    }

    async function publishUserTopicUpdate(user, body) {
        await assertChatAccess(user);
        rejectUploads(body);
        const parsed = TopicPublishSchema.safeParse(body || {});
        if (!parsed.success) {
            throw httpError(400, parsed.error.issues[0]?.message || 'Confirm submission to publish your update.');
        }

        const { scrubbedText, hadSecrets } = redactSecrets(parsed.data.rawNotes);
        const sorted = await sortNotesIntoBrief(scrubbedText, 'personal_box');
        const catRes = await categorizeUpdateTopics(scrubbedText, sorted.sortedBrief, '', { useAi: true });

        const t = now();
        const nowIso = new Date(t).toISOString();
        const authorName = String(user.name || (user.email || '').split('@')[0] || 'Member').slice(0, 80);
        const topicId = `topic_${t}_${Math.random().toString(36).slice(2, 8).padEnd(6, '0')}`;
        const topicRecord = {
            id: topicId,
            kind: USER_TOPIC_KIND,
            topic: '__user_topic_update__',
            shortTitle: catRes.shortTitle,
            categories: catRes.categories,
            sortedBrief: sorted.sortedBrief,
            modelUsed: sorted.modelUsed,
            authorUid: user.uid,
            authorName,
            hasUploads: false,
            createdAt: nowIso,
            updatedAt: nowIso,
            tag: 'aifoundation',
            businessId: '#aifoundation'
        };

        const topicWrite = await firebase.writeDocument(CHAT_COLLECTION, topicId, topicRecord, false);
        if (!topicWrite || !topicWrite.success) throw httpError(503, 'Could not publish your update to Topics Chat right now.');

        const sim = await findSimilarMemberProjects(user, scrubbedText, {
            useAi: true,
            myCategories: catRes.categories
        });

        await firebase.deleteDocument(NOTES_COLLECTION, user.uid).catch(() => null);

        const notifiedPeers = [];
        const myExcerpt = cleanExcerptText(sorted.sortedBrief, scrubbedText, 180);
        for (let i = 0; i < sim.matches.length; i++) {
            const match = sim.matches[i];
            const sortedPair = [user.uid, match.peerUid].sort();
            const threadKey = `dm_${sortedPair[0]}__${sortedPair[1]}`;
            const sharedTopicLabels = (Array.isArray(match.sharedTopics) && match.sharedTopics.length)
                ? match.sharedTopics
                : catRes.categories.slice(0, 3);
            const topicHint = sharedTopicLabels.length ? ` [${sharedTopicLabels.join(', ')}]` : '';

            const peerMsgId = `mmsg_${t + i * 2}_${Math.random().toString(36).slice(2, 10).padEnd(8, '0')}`;
            const selfMsgId = `mmsg_${t + i * 2 + 1}_${Math.random().toString(36).slice(2, 10).padEnd(8, '0')}`;
            const peerNotice = {
                id: peerMsgId,
                kind: PROJECT_MATCH_NOTICE_KIND,
                notifyForUid: match.peerUid,
                threadKey,
                appointmentId: '',
                peerUid: user.uid,
                senderUid: user.uid,
                senderName: authorName,
                relatedTopicId: topicId,
                sharedTopics: sharedTopicLabels,
                text: `[Similar Project Update]${topicHint} ${authorName} posted "${catRes.shortTitle}": ${myExcerpt}`,
                links: [],
                hasUploads: false,
                createdAt: nowIso,
                tag: 'aifoundation',
                businessId: '#aifoundation'
            };
            const selfNotice = {
                id: selfMsgId,
                kind: PROJECT_MATCH_NOTICE_KIND,
                notifyForUid: user.uid,
                threadKey,
                appointmentId: '',
                peerUid: match.peerUid,
                senderUid: match.peerUid,
                senderName: match.displayName,
                relatedTopicId: topicId,
                sharedTopics: sharedTopicLabels,
                text: match.matchSource === 'topic_reply_interest'
                    ? `[Interested Member Match]${topicHint} ${match.displayName} is interested in related topics: ${match.projectSummary}`
                    : `[Similar Project Match]${topicHint} ${match.displayName} has a similar project: ${match.projectSummary}`,
                links: [],
                hasUploads: false,
                createdAt: nowIso,
                tag: 'aifoundation',
                businessId: '#aifoundation'
            };
            const [w1, w2] = await Promise.all([
                firebase.writeDocument(MEMBER_MESSAGES_COLLECTION, peerMsgId, peerNotice, false).catch(() => null),
                firebase.writeDocument(MEMBER_MESSAGES_COLLECTION, selfMsgId, selfNotice, false).catch(() => null)
            ]);
            if (w1 && w1.success && w2 && w2.success) {
                notifiedPeers.push({
                    peerUid: match.peerUid,
                    displayName: match.displayName,
                    matchSource: match.matchSource || 'published_project',
                    sharedTopics: sharedTopicLabels
                });
            }
        }

        const matchNotifications = await listMatchNotifications(user);
        return {
            publishedTopic: mapPublishedTopic({ id: topicId, fields: topicRecord }, new Map(), user),
            personalBox: {
                rawNotes: '',
                shortTitle: '',
                categories: [],
                sortedBrief: '',
                published: false,
                publishedTopicId: '',
                updatedAt: '',
                modelUsed: ''
            },
            similarProjects: sim.matches,
            notifiedPeers,
            matchNotifications,
            hadSecrets
        };
    }

    async function postTopicReply(user, topicId, body) {
        await assertChatAccess(user);
        rejectUploads(body);
        const targetId = String(topicId || '').trim();
        if (!TOPIC_UPDATE_ID_PATTERN.test(targetId)) throw httpError(400, 'Invalid topic ID.');
        const parsed = TopicReplySchema.safeParse(body || {});
        if (!parsed.success) throw httpError(400, parsed.error.issues[0]?.message || 'Write a reply first.');

        const parentRes = await firebase.readDocument(CHAT_COLLECTION, targetId);
        if (!parentRes || !parentRes.ok) throw httpError(503, 'Topic cannot be verified right now.');
        if (!parentRes.data || parentRes.data.kind !== USER_TOPIC_KIND) throw httpError(404, 'Topic not found.');

        const t = now();
        if (t - (lastPostAt.get(user.uid) || 0) < CHAT_MIN_INTERVAL_MS) {
            throw httpError(429, 'Please wait a moment before sending another reply.');
        }
        lastPostAt.set(user.uid, t);

        const id = `trep_${t}_${Math.random().toString(36).slice(2, 10).padEnd(8, '0')}`;
        const authorName = String(user.name || (user.email || '').split('@')[0] || 'Member').slice(0, 80);
        const replyRecord = {
            id,
            kind: USER_TOPIC_REPLY_KIND,
            topic: '__user_topic_reply__',
            parentTopicId: targetId,
            text: parsed.data.text,
            links: extractUrls(parsed.data.text),
            hasUploads: false,
            authorUid: user.uid,
            authorName,
            createdAt: new Date(t).toISOString(),
            tag: 'aifoundation',
            businessId: '#aifoundation'
        };
        const write = await firebase.writeDocument(CHAT_COLLECTION, id, replyRecord, false);
        if (!write || !write.success) throw httpError(503, 'Could not post reply right now.');
        return {
            id,
            parentTopicId: targetId,
            text: replyRecord.text,
            authorName,
            createdAt: replyRecord.createdAt,
            mine: true,
            canDelete: true
        };
    }

    async function deletePublishedTopic(user, topicId, body) {
        await assertChatAccess(user);
        const targetId = String(topicId || '').trim();
        if (!TOPIC_UPDATE_ID_PATTERN.test(targetId)) throw httpError(400, 'Invalid topic ID.');
        const parsed = ClearConfirmSchema.safeParse(body || {});
        if (!parsed.success) throw httpError(400, 'Confirm delete first.');

        const read = await firebase.readDocument(CHAT_COLLECTION, targetId);
        if (!read || !read.ok) throw httpError(503, 'Topics feed cannot be reached right now.');
        if (!read.data || read.data.kind !== USER_TOPIC_KIND) throw httpError(404, 'Topic not found.');
        if (read.data.authorUid !== user.uid && !user.isAdmin && !user.isSuperAdmin) {
            throw httpError(403, 'You can only delete your own published topic.');
        }
        const del = await firebase.deleteDocument(CHAT_COLLECTION, targetId);
        if (!del || !del.success) throw httpError(503, 'Could not delete topic right now.');

        if (typeof firebase.listDocuments === 'function') {
            const allDocs = await firebase.listDocuments(CHAT_COLLECTION).catch(() => []);
            for (const d of (Array.isArray(allDocs) ? allDocs : [])) {
                if (d && d.id && d.fields && d.fields.kind === USER_TOPIC_REPLY_KIND && d.fields.parentTopicId === targetId) {
                    await firebase.deleteDocument(CHAT_COLLECTION, d.id).catch(() => null);
                }
            }
        }
        return { deleted: targetId };
    }

    async function dismissMatchNotification(user, id, body) {
        await assertChatAccess(user);
        if (!DIRECT_MSG_ID_PATTERN.test(String(id || ''))) throw httpError(400, 'Invalid notification ID.');
        const parsed = ClearConfirmSchema.safeParse(body || {});
        if (!parsed.success) throw httpError(400, 'Confirm delete first.');
        const read = await firebase.readDocument(MEMBER_MESSAGES_COLLECTION, id);
        if (!read || !read.ok) throw httpError(503, 'Notifications cannot be reached right now.');
        if (!read.data) throw httpError(404, 'Notification not found.');
        if (read.data.notifyForUid !== user.uid && !user.isSuperAdmin) {
            throw httpError(403, 'You can only clear your own match notifications.');
        }
        const del = await firebase.deleteDocument(MEMBER_MESSAGES_COLLECTION, id);
        if (!del || !del.success) throw httpError(503, 'Could not dismiss notification.');
        return { deleted: id };
    }

    async function clearPersonalBox(user, body) {
        await assertChatAccess(user);
        const parsed = ClearConfirmSchema.safeParse(body || {});
        if (!parsed.success) throw httpError(400, 'Confirm delete before clearing your Personal Information Box.');
        const res = await firebase.deleteDocument(NOTES_COLLECTION, user.uid);
        if (!res || !res.success) throw httpError(503, 'Could not clear your Personal Information Box.');
        return { cleared: true };
    }

    // ---- Member Directory, Calendar Appointments & Attached URL Messaging ----
    async function listDirectory(user) {
        await assertChatAccess(user);
        const [memberDocs, userDocs] = await Promise.all([
            typeof firebase.listDocuments === 'function' ? firebase.listDocuments(MEMBERS_COLLECTION) : [],
            typeof firebase.listDocuments === 'function' ? firebase.listDocuments('users') : []
        ]);
        const currentTime = now();
        const activeMemberUids = new Set();
        for (const d of (memberDocs || [])) {
            if (d && d.id && d.fields && isActiveRecord(d.fields, currentTime)) activeMemberUids.add(d.id);
        }

        const members = [];
        const seen = new Set();
        for (const d of (userDocs || [])) {
            if (!d || !d.id || !d.fields) continue;
            const f = d.fields;
            const role = String(f.role || 'supporter').toLowerCase();
            const isElevated = role === 'superadmin' || role === 'super_admin' || role === 'admin' || f.isSuperAdmin === true;
            if (!activeMemberUids.has(d.id) && !isElevated && d.id !== user.uid) continue;
            seen.add(d.id);
            const rawName = String(f.displayName || '').trim();
            const emailPrefix = String(f.email || '').split('@')[0];
            members.push({
                uid: d.id,
                displayName: rawName || emailPrefix || 'Member',
                roleLabel: role === 'superadmin' || f.isSuperAdmin === true ? 'SuperAdmin' : (role === 'admin' ? 'Admin' : 'Member')
            });
        }
        for (const uid of activeMemberUids) {
            if (!seen.has(uid)) members.push({ uid, displayName: 'Member', roleLabel: 'Member' });
        }
        members.sort((a, b) => a.displayName.localeCompare(b.displayName));
        return { members };
    }

    function mapAppointment(id, f, user) {
        const organizerUid = String(f.organizerUid || '');
        const inviteeUid = String(f.inviteeUid || '');
        const inviteeUids = Array.isArray(f.inviteeUids) && f.inviteeUids.length
            ? f.inviteeUids.map(String)
            : (inviteeUid ? [inviteeUid] : []);
        const inviteeNames = Array.isArray(f.inviteeNames) && f.inviteeNames.length
            ? f.inviteeNames.map(String)
            : (f.inviteeName ? [String(f.inviteeName)] : ['Member']);
        const isInvitee = inviteeUid === user.uid || inviteeUids.includes(user.uid);
        return {
            id,
            title: String(f.title || ''),
            startAt: String(f.startAt || ''),
            durationMinutes: Number(f.durationMinutes) || 30,
            meetingUrl: String(f.meetingUrl || ''),
            notes: String(f.notes || ''),
            status: String(f.status || 'pending'),
            organizerUid,
            organizerName: String(f.organizerName || 'Member'),
            inviteeUid,
            inviteeUids,
            inviteeName: inviteeNames.join(', '),
            inviteeNames,
            createdAt: String(f.createdAt || ''),
            mine: organizerUid === user.uid,
            canRespond: isInvitee || Boolean(user.isSuperAdmin),
            canDelete: organizerUid === user.uid || Boolean(user.isSuperAdmin)
        };
    }

    async function listAppointments(user) {
        await assertChatAccess(user);
        const docs = await firebase.listDocuments(APPOINTMENTS_COLLECTION);
        if (!Array.isArray(docs)) throw httpError(503, 'Calendar appointments cannot be reached right now.');
        return docs
            .filter(d => d && d.id && d.fields)
            .filter(d => {
                if (user.isSuperAdmin || d.fields.organizerUid === user.uid || d.fields.inviteeUid === user.uid) return true;
                return Array.isArray(d.fields.inviteeUids) && d.fields.inviteeUids.includes(user.uid);
            })
            .map(d => mapAppointment(d.id, d.fields, user))
            .sort((a, b) => a.startAt.localeCompare(b.startAt));
    }

    async function createAppointment(user, body) {
        await assertChatAccess(user);
        rejectUploads(body);
        const parsed = AppointmentCreateSchema.safeParse(body || {});
        if (!parsed.success) throw httpError(400, parsed.error.issues[0]?.message || 'Check appointment fields.');

        const { inviteeUid, inviteeUids, title, startAt, durationMinutes = 30, meetingUrl = '', notes = '' } = parsed.data;
        const requestedUids = [...new Set([
            ...(Array.isArray(inviteeUids) ? inviteeUids : []),
            ...(inviteeUid ? [inviteeUid] : [])
        ])].filter(uid => uid !== user.uid);
        if (!requestedUids.length) throw httpError(400, 'Choose another user for your appointment.');
        const startDate = new Date(startAt);
        if (Number.isNaN(startDate.getTime())) throw httpError(400, 'Choose a valid appointment date and time.');

        const safeUrl = safeMeetingUrl(meetingUrl);
        const resolvedInvitees = [];
        for (const targetUid of requestedUids) {
            const inviteeRes = await firebase.readDocument('users', targetUid);
            const invitee = inviteeRes && inviteeRes.ok ? inviteeRes.data : null;
            if (!invitee) throw httpError(404, 'Selected member was not found.');
            const name = String(invitee.displayName || (invitee.email || '').split('@')[0] || 'Member').slice(0, 80);
            resolvedInvitees.push({ uid: targetUid, name });
        }

        const t = now();
        const id = `apt_${t}_${Math.random().toString(36).slice(2, 10).padEnd(8, '0')}`;
        const organizerName = String(user.name || (user.email || '').split('@')[0] || 'Member').slice(0, 80);
        const primaryInvitee = resolvedInvitees[0];
        const payload = {
            id,
            title,
            startAt: startDate.toISOString(),
            durationMinutes,
            meetingUrl: safeUrl,
            notes,
            status: 'pending',
            organizerUid: user.uid,
            organizerName,
            inviteeUid: primaryInvitee.uid,
            inviteeUids: resolvedInvitees.map(x => x.uid),
            inviteeName: resolvedInvitees.map(x => x.name).join(', '),
            inviteeNames: resolvedInvitees.map(x => x.name),
            participantUids: [user.uid, ...resolvedInvitees.map(x => x.uid)],
            createdAt: new Date(t).toISOString(),
            tag: 'aifoundation',
            businessId: '#aifoundation'
        };
        const write = await firebase.writeDocument(APPOINTMENTS_COLLECTION, id, payload, false);
        if (!write || !write.success) throw httpError(503, 'Could not create appointment right now.');
        return mapAppointment(id, payload, user);
    }

    async function respondAppointment(user, id, body) {
        await assertChatAccess(user);
        if (!APPOINTMENT_ID_PATTERN.test(String(id || ''))) throw httpError(400, 'Invalid appointment ID.');
        const parsed = AppointmentRespondSchema.safeParse(body || {});
        if (!parsed.success) throw httpError(400, 'Status must be accepted or declined.');
        const read = await firebase.readDocument(APPOINTMENTS_COLLECTION, id);
        if (!read || !read.ok) throw httpError(503, 'Calendar cannot be reached right now.');
        if (!read.data) throw httpError(404, 'Appointment not found.');
        const isInvitee = read.data.inviteeUid === user.uid ||
            (Array.isArray(read.data.inviteeUids) && read.data.inviteeUids.includes(user.uid));
        if (!isInvitee && !user.isSuperAdmin) {
            throw httpError(403, 'Only the invited user or a SuperAdmin can accept or decline this appointment.');
        }
        const updatedAt = new Date(now()).toISOString();
        const write = await firebase.writeDocument(APPOINTMENTS_COLLECTION, id, { status: parsed.data.status, updatedAt }, true);
        if (!write || !write.success) throw httpError(503, 'Could not update appointment.');
        return mapAppointment(id, { ...read.data, status: parsed.data.status, updatedAt }, user);
    }

    async function deleteAppointment(user, id, body) {
        await assertChatAccess(user);
        if (!APPOINTMENT_ID_PATTERN.test(String(id || ''))) throw httpError(400, 'Invalid appointment ID.');
        const parsed = ClearConfirmSchema.safeParse(body || {});
        if (!parsed.success) throw httpError(400, 'Confirm delete first.');
        const read = await firebase.readDocument(APPOINTMENTS_COLLECTION, id);
        if (!read || !read.ok) throw httpError(503, 'Calendar cannot be reached right now.');
        if (!read.data) throw httpError(404, 'Appointment not found.');
        if (read.data.organizerUid !== user.uid && !user.isSuperAdmin) {
            throw httpError(403, 'Only the organizer or a SuperAdmin can delete this appointment.');
        }
        const del = await firebase.deleteDocument(APPOINTMENTS_COLLECTION, id);
        if (!del || !del.success) throw httpError(503, 'Could not delete appointment.');
        return { deleted: id };
    }

    async function resolveParticipantProfiles(uids) {
        const profiles = [];
        for (const uid of uids) {
            const res = await firebase.readDocument('users', uid).catch(() => null);
            const f = res && res.ok && res.data ? res.data : {};
            const name = String(f.displayName || (f.email || '').split('@')[0] || 'Member').slice(0, 80);
            profiles.push({ uid, displayName: name });
        }
        return profiles;
    }

    function mapMemberThread(id, f, user) {
        const participantUids = Array.isArray(f.participantUids) ? f.participantUids.map(String) : [];
        const participantNames = Array.isArray(f.participantNames) ? f.participantNames.map(String) : [];
        const participants = participantUids.map((uid, idx) => ({
            uid,
            displayName: participantNames[idx] || 'Member'
        }));
        const fallbackTitle = participants
            .filter(p => p.uid !== user.uid)
            .map(p => p.displayName)
            .join(', ') || 'Group Message';
        return {
            id,
            title: String(f.title || fallbackTitle),
            participantUids,
            participants,
            createdAt: String(f.createdAt || ''),
            updatedAt: String(f.updatedAt || f.createdAt || ''),
            canAddMembers: participantUids.includes(user.uid) || Boolean(user.isSuperAdmin)
        };
    }

    async function listMemberThreads(user) {
        await assertChatAccess(user);
        if (typeof firebase.listDocuments !== 'function') return { threads: [] };
        const docs = await firebase.listDocuments(MEMBER_MESSAGES_COLLECTION);
        if (!Array.isArray(docs)) throw httpError(503, 'Message threads cannot be reached right now.');
        const threads = docs
            .filter(d => d && d.id && d.fields && d.fields.kind === MEMBER_THREAD_KIND)
            .filter(d => user.isSuperAdmin || (Array.isArray(d.fields.participantUids) && d.fields.participantUids.includes(user.uid)))
            .map(d => mapMemberThread(d.id, d.fields, user))
            .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
        return { threads };
    }

    async function createMemberThread(user, body) {
        await assertChatAccess(user);
        rejectUploads(body);
        const parsed = ThreadCreateSchema.safeParse(body || {});
        if (!parsed.success) throw httpError(400, parsed.error.issues[0]?.message || 'Select members for the thread.');
        const uniqueUids = [...new Set([user.uid, ...parsed.data.participantUids])];
        if (uniqueUids.length < 2) throw httpError(400, 'Add at least one other member to start a message thread.');

        const profiles = await resolveParticipantProfiles(uniqueUids);
        const t = now();
        const nowIso = new Date(t).toISOString();
        const id = `thread_${t}_${Math.random().toString(36).slice(2, 8).padEnd(6, '0')}`;
        const defaultTitle = profiles.map(p => p.displayName).join(', ').slice(0, 120);
        const record = {
            id,
            kind: MEMBER_THREAD_KIND,
            title: parsed.data.title || defaultTitle,
            participantUids: profiles.map(p => p.uid),
            participantNames: profiles.map(p => p.displayName),
            createdByUid: user.uid,
            createdAt: nowIso,
            updatedAt: nowIso,
            tag: 'aifoundation',
            businessId: '#aifoundation'
        };
        const write = await firebase.writeDocument(MEMBER_MESSAGES_COLLECTION, id, record, false);
        if (!write || !write.success) throw httpError(503, 'Could not create message thread right now.');
        return { thread: mapMemberThread(id, record, user) };
    }

    async function addThreadParticipants(user, threadId, body) {
        await assertChatAccess(user);
        rejectUploads(body);
        const targetId = String(threadId || '').trim();
        if (!THREAD_ID_PATTERN.test(targetId)) throw httpError(400, 'Invalid thread ID.');
        const parsed = ThreadAddMembersSchema.safeParse(body || {});
        if (!parsed.success) throw httpError(400, parsed.error.issues[0]?.message || 'Select a member to add.');

        const read = await firebase.readDocument(MEMBER_MESSAGES_COLLECTION, targetId);
        if (!read || !read.ok) throw httpError(503, 'Message thread cannot be reached right now.');
        if (!read.data || read.data.kind !== MEMBER_THREAD_KIND) throw httpError(404, 'Message thread not found.');
        const existingUids = Array.isArray(read.data.participantUids) ? read.data.participantUids.map(String) : [];
        if (!user.isSuperAdmin && !existingUids.includes(user.uid)) {
            throw httpError(403, 'Only participants can add members to this thread.');
        }

        const mergedUids = [...new Set([...existingUids, ...parsed.data.participantUids])].slice(0, 25);
        const profiles = await resolveParticipantProfiles(mergedUids);
        const nowIso = new Date(now()).toISOString();
        const update = {
            participantUids: profiles.map(p => p.uid),
            participantNames: profiles.map(p => p.displayName),
            title: profiles.map(p => p.displayName).join(', ').slice(0, 120),
            updatedAt: nowIso
        };
        const write = await firebase.writeDocument(MEMBER_MESSAGES_COLLECTION, targetId, update, true);
        if (!write || !write.success) throw httpError(503, 'Could not update thread participants right now.');
        return { thread: mapMemberThread(targetId, { ...read.data, ...update }, user) };
    }

    async function resolveMessageThread(user, { appointmentId, peerUid, threadId }) {
        if (threadId) {
            if (!THREAD_ID_PATTERN.test(String(threadId))) throw httpError(400, 'Invalid thread ID.');
            const read = await firebase.readDocument(MEMBER_MESSAGES_COLLECTION, threadId);
            if (!read || !read.ok) throw httpError(503, 'Message thread could not be verified.');
            if (!read.data || read.data.kind !== MEMBER_THREAD_KIND) throw httpError(404, 'Message thread not found.');
            const participants = Array.isArray(read.data.participantUids) ? read.data.participantUids : [];
            if (!user.isSuperAdmin && !participants.includes(user.uid)) {
                throw httpError(403, 'You are not a participant in this message thread.');
            }
            return { threadKey: `grp_${threadId}`, appointmentId: '', peerUid: '', threadId };
        }
        if (appointmentId) {
            if (!APPOINTMENT_ID_PATTERN.test(String(appointmentId))) throw httpError(400, 'Invalid appointment ID.');
            const aptRes = await firebase.readDocument(APPOINTMENTS_COLLECTION, appointmentId);
            if (!aptRes || !aptRes.ok) throw httpError(503, 'Appointment could not be verified.');
            if (!aptRes.data) throw httpError(404, 'Appointment not found.');
            const apt = aptRes.data;
            const isAptMember = apt.organizerUid === user.uid ||
                apt.inviteeUid === user.uid ||
                (Array.isArray(apt.inviteeUids) && apt.inviteeUids.includes(user.uid));
            if (!user.isSuperAdmin && !isAptMember) {
                throw httpError(403, 'You are not a participant in this appointment.');
            }
            const resolvedPeer = apt.organizerUid === user.uid ? apt.inviteeUid : apt.organizerUid;
            return { threadKey: `apt_${appointmentId}`, appointmentId, peerUid: resolvedPeer, threadId: '' };
        }
        if (peerUid) {
            if (!UID_PATTERN.test(String(peerUid))) throw httpError(400, 'Invalid recipient.');
            const sorted = [user.uid, String(peerUid)].sort();
            return { threadKey: `dm_${sorted[0]}__${sorted[1]}`, appointmentId: '', peerUid: String(peerUid), threadId: '' };
        }
        throw httpError(400, 'Choose a thread, appointment, or member to message.');
    }

    async function listMemberMessages(user, query = {}) {
        await assertChatAccess(user);
        const { threadKey } = await resolveMessageThread(user, query);
        const rows = await firebase.queryDocuments(MEMBER_MESSAGES_COLLECTION, { where: [{ field: 'threadKey', op: '==', value: threadKey }] });
        if (!rows) throw httpError(503, 'Member messages cannot be reached right now.');
        return rows
            .filter(r => !r.fields.notifyForUid || r.fields.notifyForUid === user.uid)
            .map(r => ({
                id: r.id,
                threadKey: String(r.fields.threadKey || ''),
                appointmentId: String(r.fields.appointmentId || ''),
                kind: String(r.fields.kind || ''),
                text: String(r.fields.text || ''),
                senderName: String(r.fields.senderName || 'Member'),
                createdAt: String(r.fields.createdAt || ''),
                mine: r.fields.senderUid === user.uid && r.fields.kind !== PROJECT_MATCH_NOTICE_KIND,
                canDelete: r.fields.senderUid === user.uid || r.fields.notifyForUid === user.uid || Boolean(user.isAdmin || user.isSuperAdmin)
            }))
            .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
            .slice(-CHAT_MESSAGE_LIMIT);
    }

    async function postMemberMessage(user, body) {
        await assertChatAccess(user);
        rejectUploads(body);
        const parsed = MemberMessagePostSchema.safeParse(body || {});
        if (!parsed.success) throw httpError(400, parsed.error.issues[0]?.message || 'Invalid message.');

        const { threadKey, appointmentId, peerUid } = await resolveMessageThread(user, parsed.data);
        const t = now();
        if (t - (lastDirectMsgAt.get(user.uid) || 0) < DIRECT_MSG_MIN_INTERVAL_MS) {
            throw httpError(429, 'Please wait a moment before sending another message.');
        }
        lastDirectMsgAt.set(user.uid, t);

        const urls = extractUrls(parsed.data.text);
        const id = `mmsg_${t}_${Math.random().toString(36).slice(2, 10).padEnd(8, '0')}`;
        const senderName = String(user.name || (user.email || '').split('@')[0] || 'Member').slice(0, 80);
        const record = {
            id,
            threadKey,
            appointmentId,
            peerUid,
            senderUid: user.uid,
            senderName,
            text: parsed.data.text,
            links: urls,
            hasUploads: false,
            createdAt: new Date(t).toISOString(),
            tag: 'aifoundation',
            businessId: '#aifoundation'
        };
        const write = await firebase.writeDocument(MEMBER_MESSAGES_COLLECTION, id, record, false);
        if (!write || !write.success) throw httpError(503, 'Could not send message right now.');
        return {
            id,
            threadKey,
            appointmentId,
            text: record.text,
            senderName,
            createdAt: record.createdAt,
            mine: true,
            canDelete: true
        };
    }

    async function deleteMemberMessage(user, id, body) {
        await assertChatAccess(user);
        if (!DIRECT_MSG_ID_PATTERN.test(String(id || ''))) throw httpError(400, 'Invalid message ID.');
        const parsed = ClearConfirmSchema.safeParse(body || {});
        if (!parsed.success) throw httpError(400, 'Confirm delete first.');
        const read = await firebase.readDocument(MEMBER_MESSAGES_COLLECTION, id);
        if (!read || !read.ok) throw httpError(503, 'Messages cannot be reached right now.');
        if (!read.data) throw httpError(404, 'Message not found.');
        if (read.data.senderUid !== user.uid && read.data.notifyForUid !== user.uid && !user.isAdmin && !user.isSuperAdmin) {
            throw httpError(403, 'You can only delete your own messages.');
        }
        const del = await firebase.deleteDocument(MEMBER_MESSAGES_COLLECTION, id);
        if (!del || !del.success) throw httpError(503, 'Could not delete message.');
        return { deleted: id };
    }

    return {
        getStatus, isMember, checkAccessCode, redeemAccessCode,
        createCheckout, confirmCheckout, createPortal, syncSubscription, handleWebhookEvent,
        listMessages, postMessage, deleteMessage,
        getNotesAndBriefs, saveSuperAdminBrief, deleteSuperAdminBrief, savePersonalBox, clearPersonalBox,
        listPublishedTopics, publishUserTopicUpdate, postTopicReply, deletePublishedTopic, dismissMatchNotification,
        listDirectory, listAppointments, createAppointment, respondAppointment, deleteAppointment,
        listMemberThreads, createMemberThread, addThreadParticipants,
        listMemberMessages, postMemberMessage, deleteMemberMessage
    };
}

module.exports = {
    MEMBERS_COLLECTION,
    CHAT_COLLECTION,
    BRIEFS_COLLECTION,
    NOTES_COLLECTION,
    APPOINTMENTS_COLLECTION,
    MEMBER_MESSAGES_COLLECTION,
    HANDLED_EVENTS,
    CHAT_TOPICS,
    ChatPostSchema,
    AccessCodeSchema,
    BriefSaveSchema,
    AppointmentCreateSchema,
    AppointmentRespondSchema,
    MemberMessagePostSchema,
    redactSecrets,
    extractUrls,
    deriveShortTitle,
    deterministicCategorizeTopics,
    isActiveRecord,
    isAccessCodeEnabled,
    publicStatus,
    membershipPriceCents,
    telegramInviteUrl,
    createMembershipService
};
