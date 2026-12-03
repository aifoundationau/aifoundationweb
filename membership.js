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
    rawNotes: z.string()
        .transform(stripControlChars)
        .pipe(z.string().min(1, 'Write your notes first.').max(8000, 'Notes can be up to 8000 characters.')),
    sortWithAi: z.boolean().optional()
}).strict();

const ClearConfirmSchema = z.object({
    confirmDelete: z.literal(true)
}).strict();

const AppointmentCreateSchema = z.object({
    inviteeUid: z.string().regex(UID_PATTERN, 'Select a member to meet with.'),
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

const MemberMessagePostSchema = z.object({
    appointmentId: z.string().regex(APPOINTMENT_ID_PATTERN).optional(),
    peerUid: z.string().regex(UID_PATTERN).optional(),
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

    async function sortNotesIntoBrief(rawNotes, scope) {
        const { scrubbedText, hadSecrets } = redactSecrets(rawNotes);
        const sectionsTitle = scope === 'personal_box'
            ? 'PROFILE & FOCUS, ORGANISED NOTES & PRIORITIES, SAVED LINKS & REMINDERS'
            : 'SUMMARY & ANNOUNCEMENTS, KEY UPDATES & PROJECTS, ACTION ITEMS & LINKS';
        const client = await getAiClient();
        const model = String(env.GEMINI_MODEL || 'gemini-3.5-flash-lite').trim() || 'gemini-3.5-flash-lite';

        if (client && client.interactions && typeof client.interactions.create === 'function') {
            try {
                const systemInstruction = [
                    'You are a concise organizer for AI Foundation.',
                    `Organize the user's raw notes cleanly into plain text using these exact section headings: ${sectionsTitle}.`,
                    'Use plain text and "- " bullets only. Zero Markdown bold/headers (no ** or ###) and zero HTML tags.',
                    'Preserve any http:// or https:// URLs exactly as written. Never invent facts not in the notes.'
                ].join('\n');
                const interaction = await client.interactions.create({
                    model,
                    system_instruction: systemInstruction,
                    input: scrubbedText
                });
                const text = typeof interaction?.output_text === 'string'
                    ? stripHtmlAndMarkdown(interaction.output_text)
                    : '';
                if (text) {
                    return { sortedBrief: text.slice(0, 6000), scrubbedNotes: scrubbedText, hadSecrets, modelUsed: model };
                }
            } catch (e) {
                console.warn(`[Membership AI] Brief sort (${model}) fell back:`, e.message);
            }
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

    // ---- SuperAdmin Random Notes -> AI Brief + Personal Info Box ----
    async function getNotesAndBriefs(user) {
        await assertChatAccess(user);
        const [briefRes, noteRes] = await Promise.all([
            firebase.readDocument(BRIEFS_COLLECTION, GLOBAL_BRIEF_ID),
            firebase.readDocument(NOTES_COLLECTION, user.uid)
        ]);
        if (!briefRes || !briefRes.ok || !noteRes || !noteRes.ok) {
            throw httpError(503, 'Notes and briefs cannot be reached right now. Please try again shortly.');
        }
        const briefDoc = briefRes.data || null;
        const noteDoc = noteRes.data || null;
        return {
            superadminBrief: {
                sortedBrief: briefDoc ? String(briefDoc.sortedBrief || '') : '',
                updatedAt: briefDoc ? String(briefDoc.updatedAt || '') : '',
                updatedBy: briefDoc ? String(briefDoc.updatedByName || 'SuperAdmin') : '',
                modelUsed: briefDoc ? String(briefDoc.modelUsed || '') : '',
                ...(user.isSuperAdmin ? { rawNotes: briefDoc ? String(briefDoc.rawNotes || '') : '' } : {})
            },
            personalBox: {
                rawNotes: noteDoc ? String(noteDoc.rawNotes || '') : '',
                sortedBrief: noteDoc ? String(noteDoc.sortedBrief || '') : '',
                updatedAt: noteDoc ? String(noteDoc.updatedAt || '') : '',
                modelUsed: noteDoc ? String(noteDoc.modelUsed || '') : ''
            }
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

        const nowIso = new Date(now()).toISOString();
        const doc = {
            id: GLOBAL_BRIEF_ID,
            rawNotes: sorted.scrubbedNotes,
            sortedBrief: sorted.sortedBrief,
            modelUsed: sorted.modelUsed,
            updatedByUid: user.uid,
            updatedByName: String(user.name || (user.email || '').split('@')[0] || 'SuperAdmin').slice(0, 80),
            updatedAt: nowIso,
            tag: 'aifoundation',
            businessId: '#aifoundation'
        };
        const write = await firebase.writeDocument(BRIEFS_COLLECTION, GLOBAL_BRIEF_ID, doc, true);
        if (!write || !write.success) throw httpError(503, 'Could not save the AI brief right now.');
        return {
            superadminBrief: {
                rawNotes: doc.rawNotes,
                sortedBrief: doc.sortedBrief,
                updatedAt: doc.updatedAt,
                updatedBy: doc.updatedByName,
                modelUsed: doc.modelUsed
            },
            hadSecrets: sorted.hadSecrets
        };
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

        const nowIso = new Date(now()).toISOString();
        const doc = {
            uid: user.uid,
            rawNotes: scrubbedText,
            sortedBrief,
            modelUsed,
            updatedAt: nowIso,
            tag: 'aifoundation',
            businessId: '#aifoundation'
        };
        const write = await firebase.writeDocument(NOTES_COLLECTION, user.uid, doc, true);
        if (!write || !write.success) throw httpError(503, 'Could not save your Personal Information Box right now.');
        return {
            personalBox: {
                rawNotes: doc.rawNotes,
                sortedBrief: doc.sortedBrief,
                updatedAt: doc.updatedAt,
                modelUsed: doc.modelUsed
            },
            hadSecrets
        };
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
            inviteeName: String(f.inviteeName || 'Member'),
            createdAt: String(f.createdAt || ''),
            mine: organizerUid === user.uid,
            canRespond: inviteeUid === user.uid || Boolean(user.isSuperAdmin),
            canDelete: organizerUid === user.uid || Boolean(user.isSuperAdmin)
        };
    }

    async function listAppointments(user) {
        await assertChatAccess(user);
        const docs = await firebase.listDocuments(APPOINTMENTS_COLLECTION);
        if (!Array.isArray(docs)) throw httpError(503, 'Calendar appointments cannot be reached right now.');
        return docs
            .filter(d => d && d.id && d.fields)
            .filter(d => user.isSuperAdmin || d.fields.organizerUid === user.uid || d.fields.inviteeUid === user.uid)
            .map(d => mapAppointment(d.id, d.fields, user))
            .sort((a, b) => a.startAt.localeCompare(b.startAt));
    }

    async function createAppointment(user, body) {
        await assertChatAccess(user);
        rejectUploads(body);
        const parsed = AppointmentCreateSchema.safeParse(body || {});
        if (!parsed.success) throw httpError(400, parsed.error.issues[0]?.message || 'Check appointment fields.');

        const { inviteeUid, title, startAt, durationMinutes = 30, meetingUrl = '', notes = '' } = parsed.data;
        if (inviteeUid === user.uid) throw httpError(400, 'Choose another user for your appointment.');
        const startDate = new Date(startAt);
        if (Number.isNaN(startDate.getTime())) throw httpError(400, 'Choose a valid appointment date and time.');

        const safeUrl = safeMeetingUrl(meetingUrl);
        const inviteeRes = await firebase.readDocument('users', inviteeUid);
        const invitee = inviteeRes && inviteeRes.ok ? inviteeRes.data : null;
        if (!invitee) throw httpError(404, 'Selected member was not found.');

        const t = now();
        const id = `apt_${t}_${Math.random().toString(36).slice(2, 10).padEnd(8, '0')}`;
        const organizerName = String(user.name || (user.email || '').split('@')[0] || 'Member').slice(0, 80);
        const inviteeName = String(invitee.displayName || (invitee.email || '').split('@')[0] || 'Member').slice(0, 80);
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
            inviteeUid,
            inviteeName,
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
        if (read.data.inviteeUid !== user.uid && !user.isSuperAdmin) {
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

    async function resolveMessageThread(user, { appointmentId, peerUid }) {
        if (appointmentId) {
            if (!APPOINTMENT_ID_PATTERN.test(String(appointmentId))) throw httpError(400, 'Invalid appointment ID.');
            const aptRes = await firebase.readDocument(APPOINTMENTS_COLLECTION, appointmentId);
            if (!aptRes || !aptRes.ok) throw httpError(503, 'Appointment could not be verified.');
            if (!aptRes.data) throw httpError(404, 'Appointment not found.');
            const apt = aptRes.data;
            if (!user.isSuperAdmin && apt.organizerUid !== user.uid && apt.inviteeUid !== user.uid) {
                throw httpError(403, 'You are not a participant in this appointment.');
            }
            const resolvedPeer = apt.organizerUid === user.uid ? apt.inviteeUid : apt.organizerUid;
            return { threadKey: `apt_${appointmentId}`, appointmentId, peerUid: resolvedPeer };
        }
        if (peerUid) {
            if (!UID_PATTERN.test(String(peerUid))) throw httpError(400, 'Invalid recipient.');
            const sorted = [user.uid, String(peerUid)].sort();
            return { threadKey: `dm_${sorted[0]}__${sorted[1]}`, appointmentId: '', peerUid: String(peerUid) };
        }
        throw httpError(400, 'Choose an appointment or member to message.');
    }

    async function listMemberMessages(user, query = {}) {
        await assertChatAccess(user);
        const { threadKey } = await resolveMessageThread(user, query);
        const rows = await firebase.queryDocuments(MEMBER_MESSAGES_COLLECTION, { where: [{ field: 'threadKey', op: '==', value: threadKey }] });
        if (!rows) throw httpError(503, 'Member messages cannot be reached right now.');
        return rows
            .map(r => ({
                id: r.id,
                threadKey: String(r.fields.threadKey || ''),
                appointmentId: String(r.fields.appointmentId || ''),
                text: String(r.fields.text || ''),
                senderName: String(r.fields.senderName || 'Member'),
                createdAt: String(r.fields.createdAt || ''),
                mine: r.fields.senderUid === user.uid,
                canDelete: r.fields.senderUid === user.uid || Boolean(user.isAdmin || user.isSuperAdmin)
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
        if (read.data.senderUid !== user.uid && !user.isAdmin && !user.isSuperAdmin) {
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
        getNotesAndBriefs, saveSuperAdminBrief, savePersonalBox, clearPersonalBox,
        listDirectory, listAppointments, createAppointment, respondAppointment, deleteAppointment,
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
    isActiveRecord,
    isAccessCodeEnabled,
    publicStatus,
    membershipPriceCents,
    telegramInviteUrl,
    createMembershipService
};
