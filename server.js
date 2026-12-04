process.on('uncaughtException', (err) => {
    try { require('fs').writeFileSync('crash_error.txt', 'UNCAUGHT EXCEPTION: ' + (err?.stack || err) + '\n'); } catch (e) {}
    console.error('UNCAUGHT EXCEPTION:', err);
});
process.on('unhandledRejection', (reason) => {
    try { require('fs').writeFileSync('crash_error.txt', 'UNHANDLED REJECTION: ' + (reason?.stack || reason) + '\n'); } catch (e) {}
    console.error('UNHANDLED REJECTION:', reason);
});
console.log('[Server Startup] 1. Initializing environment...');
require('dotenv').config();
console.log('[Server Startup] 2. Loading core dependencies...');
const express = require('express');
const fs = require('fs');
const path = require('path');
const https = require('https');
const http = require('http');
console.log('[Server Startup] 3. Loading firebase service...');
const firebaseService = require('./firebase-service');
const { attachUser, requireAuth, requireAdmin, requireSuperAdmin } = require('./auth-middleware');
const servicePricing = require('./public/service-pricing');
const { createServicePriceStore } = require('./service-prices');
const tokenBalances = require('./token-balances');
const { createExchangeRates } = require('./exchange-rates');
const { loadMessageBox, replyToConversation } = require('./message-box');
const { extractMetadata, detectPlatform } = require('./metadata-extractor');
const { createStrategyPlanService, StrategyChatTurnInputSchema } = require('./strategy-plan');
const {
    createRegionalEduService,
    RegionalEduChatTurnInputSchema,
    SuperadminDraftSaveSchema,
    SuperadminImprovedPlanSchema
} = require('./regional-edu-plan');
const {
    createToolGovernanceService,
    ToolGovernanceChatTurnInputSchema,
    SuperadminFinalToolAdvisorySchema
} = require('./tool-governance-plan');
const {
    createManagedAgentService,
    ManagedAgentChatTurnInputSchema,
    SuperadminFinalManagedAgentSchema
} = require('./managed-agent-plan');
const { createMembershipService } = require('./membership');
const { createRbacService } = require('./rbac');
console.log('[Server Startup] 4. Dependencies loaded.');

const app = express();

let _stripe = null;
function getStripe() {
    if (!_stripe && process.env.STRIPE_SECRET_KEY) {
        const Stripe = require('stripe');
        _stripe = new Stripe(process.env.STRIPE_SECRET_KEY);
    }
    return _stripe;
}

// Log the full error server-side; send the browser a generic message.
// Stripe card/validation errors are written for customers, so those are passed through.
function sendServerError(res, err, publicMessage = 'Something went wrong. Please try again.') {
    const isCustomerFacing = err && (err.type === 'StripeCardError' || err.type === 'StripeInvalidRequestError');
    res.status(500).json({ error: isCustomerFacing ? err.message : publicMessage });
}
const PORT = process.env.PORT || 3000;
const DATA_FILE = path.join(__dirname, 'data', 'posts.json');
const COMM_DATA_FILE = path.join(__dirname, 'data', 'community.json');
const TECH_DATA_FILE = path.join(__dirname, 'data', 'tech.json');
const PROJECTS_DATA_FILE = path.join(__dirname, 'data', 'projects.json');
const servicePrices = createServicePriceStore();
const tokenStore = tokenBalances.createTokenStore();
const exchangeRates = createExchangeRates();
const strategyPlan = createStrategyPlanService({
    firebase: firebaseService,
    getStripe,
    getServicePrices: () => servicePrices.read()
});
const regionalEduPlan = createRegionalEduService({
    firebase: firebaseService,
    getStripe,
    getServicePrices: () => servicePrices.read()
});
const toolGovernancePlan = createToolGovernanceService({
    firebase: firebaseService,
    getStripe,
    getServicePrices: () => servicePrices.read()
});
const managedAgentPlan = createManagedAgentService({
    firebase: firebaseService,
    getStripe,
    getServicePrices: () => servicePrices.read()
});
const membership = createMembershipService({ firebase: firebaseService, getStripe });
const rbac = createRbacService({ firebase: firebaseService });

app.disable('x-powered-by');

// Security headers on every response
app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    // Clickjacking: only this site and AI Foundation portals may frame these pages
    res.setHeader('Content-Security-Policy', "frame-ancestors 'self' https://*.aifoundation.net.au; object-src 'none'; base-uri 'self'");
    // geolocation=(self): the location bar (site-locale.js) can ask for the visitor's position on this site only
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(self), payment=(self "https://js.stripe.com")');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
    if (req.secure || req.headers['x-forwarded-proto'] === 'https') {
        res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    next();
});

// One-off payments use no Stripe webhooks. Every Checkout Session is saved as pending before the redirect, then
// verified with stripe.checkout.sessions.retrieve() on return, on reload, or by the SuperAdmin's Verify pending
// payments (POST /api/admin/payments/verify-pending). Settling is idempotent everywhere.
// The annual membership is the one exception (AI_DEPLOYMENT_RULES.md rule 8): renewals and cancellations happen
// while the member is away, so this webhook hears about them. It acts only on membership.HANDLED_EVENTS.
// The raw body is needed to check Stripe's signature, so this route sits before express.json()
app.post('/api/stripe/webhook', express.raw({ type: 'application/json', limit: '1mb' }), async (req, res) => {
    const stripe = getStripe();
    const webhookSecret = String(process.env.STRIPE_WEBHOOK_SECRET || '').trim();
    const signature = req.headers['stripe-signature'];
    if (!stripe || !webhookSecret || !signature) {
        return res.status(400).json({ error: 'Stripe webhook verification unavailable.' });
    }
    let event;
    try {
        event = stripe.webhooks.constructEvent(req.body, signature, webhookSecret);
    } catch (err) {
        console.warn('[Stripe Webhook] Signature verification failed:', err.message);
        return res.status(400).json({ error: 'Invalid Stripe webhook signature.' });
    }
    try {
        const result = await membership.handleWebhookEvent(event);
        res.json({ received: true, handled: Boolean(result.handled) });
    } catch (e) {
        console.error('[Stripe Webhook] Membership handler error:', e);
        res.status(500).json({ error: 'Webhook processing failed.' }); // Stripe retries
    }
});

app.use(express.json({ limit: '10mb' }));

// The owner's other apps may read and spend their users' tokens from the browser (GET /api/tokens, POST /api/tokens/spend).
// Their sites are listed, comma separated, in TOKEN_API_ORIGINS (e.g. https://lms.example.com). Without it, only this site can
const TOKEN_API_ORIGINS = String(process.env.TOKEN_API_ORIGINS || '').split(',').map(o => o.trim().replace(/\/+$/, '')).filter(Boolean);
app.use('/api/tokens', (req, res, next) => {
    const origin = req.headers.origin;
    if (!origin || !TOKEN_API_ORIGINS.includes(origin) || !['/', '/spend'].includes(req.path)) return next();
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    if (req.method === 'OPTIONS') {
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST');
        res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
        res.setHeader('Access-Control-Max-Age', '600');
        return res.status(204).end();
    }
    next();
});

// Every /api request: verify the Firebase ID token (if sent) and expose it as req.user
app.use('/api', attachUser);
// The original Services page (public/services.html) is kept but hidden for now: its addresses open Services 2
// on the home page instead. On Vercel /services.html is served without reaching this app, so services.html
// also redirects itself. To show the original page again, remove this redirect and the one in services.html
app.get(['/services', '/services.html'], (req, res) => {
    res.redirect(302, '/#services2');
});
app.get(['/privacy', '/privacy-policy'], (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'privacy.html'));
});
app.get(['/terms', '/terms-of-service'], (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'terms.html'));
});
app.use(express.static(path.join(__dirname, 'public'), {
    setHeaders: (res, filePath) => {
        if (filePath.endsWith('.html') || filePath.endsWith('.js') || filePath.endsWith('.css')) {
            res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
            res.setHeader('Pragma', 'no-cache');
            res.setHeader('Expires', '0');
        }
    }
}));

// Ensure data folder & initial posts exist
if (!fs.existsSync(path.join(__dirname, 'data'))) {
    fs.mkdirSync(path.join(__dirname, 'data'), { recursive: true });
}

if (!fs.existsSync(DATA_FILE)) {
    const initialPosts = [
        {
            id: 'post_1',
            title: 'Empowering Educational Equity: Flexible, Community-Driven Learning',
            summary: 'Exploring how flexible AI solutions and community initiatives are transforming education access across Australia.',
            link: 'https://www.linkedin.com/pulse/empowering-educational-equity-flexible-community-driven-cyr3c/',
            imageUrl: 'https://i.ibb.co/L8mN8vX/education-ai.jpg',
            platform: 'linkedin',
            author: 'AI Foundation Australia',
            date: new Date().toISOString()
        },
        {
            id: 'post_2',
            title: 'AI Solutions with Real Impact - Community Update',
            summary: 'Latest updates on AI Foundation deployment and industry partnerships delivering real AI impact.',
            link: 'https://share.google/Rs9exGIaP2MQqmjnD',
            imageUrl: 'https://i.ibb.co/q1zR6D4/google-share-update.jpg',
            platform: 'google',
            author: 'AI Foundation Australia',
            date: new Date(Date.now() - 86400000).toISOString()
        }
    ];
    fs.writeFileSync(DATA_FILE, JSON.stringify(initialPosts, null, 2));
}

if (!fs.existsSync(COMM_DATA_FILE)) {
    fs.writeFileSync(COMM_DATA_FILE, JSON.stringify([], null, 2));
}

if (!fs.existsSync(TECH_DATA_FILE)) {
    fs.writeFileSync(TECH_DATA_FILE, JSON.stringify([], null, 2));
}

function getPosts() {
    try {
        return JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    } catch (e) {
        return [];
    }
}

const PUBLIC_DATA_DIR = path.join(__dirname, 'public', 'data');
if (!fs.existsSync(PUBLIC_DATA_DIR)) {
    fs.mkdirSync(PUBLIC_DATA_DIR, { recursive: true });
}

function deduplicateItems(items) {
    if (!Array.isArray(items)) return [];
    const seen = new Set();
    const result = [];
    for (const item of items) {
        if (!item) continue;
        const normLink = (item.link || '').trim().toLowerCase().replace(/\/+$/, '');
        const normTitle = (item.title || '').trim().toLowerCase();
        const id = (item.id || '').trim();
        const key = id || normLink || normTitle;
        if (key && seen.has(key)) continue;
        if (normLink && seen.has(normLink)) continue;
        if (normTitle && seen.has(normTitle)) continue;
        if (key) seen.add(key);
        if (normLink) seen.add(normLink);
        if (normTitle) seen.add(normTitle);
        result.push(item);
    }
    return result;
}

function savePosts(posts) {
    const deduped = deduplicateItems(posts);
    try {
        fs.writeFileSync(DATA_FILE, JSON.stringify(deduped, null, 2));
    } catch (e) {
        console.warn('[Sync] Read-only environment, skipping DATA_FILE write:', e.message);
    }
    try {
        fs.writeFileSync(path.join(PUBLIC_DATA_DIR, 'posts.json'), JSON.stringify(deduped, null, 2));
    } catch (e) {
        console.warn('[Sync] Read-only environment, skipping public/data write:', e.message);
    }
}

function getCommunityPosts() {
    try {
        return JSON.parse(fs.readFileSync(COMM_DATA_FILE, 'utf8'));
    } catch (e) {
        return [];
    }
}

function saveCommunityPosts(posts) {
    const deduped = deduplicateItems(posts);
    try {
        fs.writeFileSync(COMM_DATA_FILE, JSON.stringify(deduped, null, 2));
    } catch (e) {
        console.warn('[Sync] Read-only environment, skipping COMM_DATA_FILE write:', e.message);
    }
    try {
        fs.writeFileSync(path.join(PUBLIC_DATA_DIR, 'community.json'), JSON.stringify(deduped, null, 2));
    } catch (e) {
        console.warn('[Sync] Read-only environment, skipping public/data write:', e.message);
    }
}

function getTechPosts() {
    try {
        return JSON.parse(fs.readFileSync(TECH_DATA_FILE, 'utf8'));
    } catch (e) {
        return [];
    }
}

function saveTechPosts(posts) {
    const deduped = deduplicateItems(posts);
    try {
        fs.writeFileSync(TECH_DATA_FILE, JSON.stringify(deduped, null, 2));
    } catch (e) {
        console.warn('[Sync] Read-only environment, skipping TECH_DATA_FILE write:', e.message);
    }
    try {
        fs.writeFileSync(path.join(PUBLIC_DATA_DIR, 'tech.json'), JSON.stringify(deduped, null, 2));
    } catch (e) {
        console.warn('[Sync] Read-only environment, skipping public/data write:', e.message);
    }
}

function getProjects() {
    try {
        return JSON.parse(fs.readFileSync(PROJECTS_DATA_FILE, 'utf8'));
    } catch (e) {
        return [];
    }
}

function saveProjects(projects) {
    const deduped = deduplicateItems(projects);
    try {
        fs.writeFileSync(PROJECTS_DATA_FILE, JSON.stringify(deduped, null, 2));
    } catch (e) {
        console.warn('[Sync] Read-only environment, skipping PROJECTS_DATA_FILE write:', e.message);
    }
    try {
        fs.writeFileSync(path.join(PUBLIC_DATA_DIR, 'projects.json'), JSON.stringify(deduped, null, 2));
    } catch (e) {
        console.warn('[Sync] Read-only environment, skipping public/data write:', e.message);
    }
}

// Helper to upload any image other than posts to ImgBB (using IMGBB_API_KEY)
async function uploadToImgBB(imageInput) {
    if (!imageInput || typeof imageInput !== 'string') return imageInput;
    const trimmed = imageInput.trim();
    if (!trimmed || trimmed === 'assets/logo.png') return trimmed;
    // Already on ImgBB
    if (trimmed.includes('i.ibb.co') || trimmed.includes('ibb.co/')) {
        return trimmed;
    }

    const apiKey = process.env.IMGBB_API_KEY;
    if (!apiKey) {
        console.warn('IMGBB_API_KEY is not set in .env; skipping external image upload.');
        return imageInput;
    }
    try {
        const formData = new FormData();
        if (trimmed.startsWith('data:image')) {
            const cleanBase64 = trimmed.replace(/^data:image\/\w+;base64,/, '');
            formData.append('image', cleanBase64);
        } else {
            formData.append('image', trimmed);
        }

        const res = await fetch(`https://api.imgbb.com/1/upload?key=${encodeURIComponent(apiKey)}`, {
            method: 'POST',
            headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
            },
            body: formData
        });
        const result = await res.json();
        if (result.success && result.data && result.data.url) {
            console.log(`[ImgBB] Successfully uploaded image to ${result.data.url}`);
            return result.data.url;
        } else {
            console.warn('[ImgBB] Upload returned non-success:', result.error || result);
            return trimmed;
        }
    } catch (err) {
        console.error('[ImgBB] Upload network failure:', err.message);
        return trimmed;
    }
}

// Keep the original thumbnail as imageUrl (the one displayed) and record an ImgBB copy of it as imageBackupUrl.
// Images already on ImgBB need no copy; an uploaded file (base64) has no original web address, so its ImgBB copy is shown
async function withImgBBBackup(imageUrl, imageBackupUrl) {
    if (!imageUrl || imageUrl === 'assets/logo.png' || imageUrl.includes('i.ibb.co')) {
        return { imageUrl, imageBackupUrl: '' };
    }
    const backupUrl = imageBackupUrl || await uploadToImgBB(imageUrl);
    if (!backupUrl || !backupUrl.includes('i.ibb.co')) {
        return { imageUrl, imageBackupUrl: '' };
    }
    return imageUrl.startsWith('data:') ? { imageUrl: backupUrl, imageBackupUrl: '' } : { imageUrl, imageBackupUrl: backupUrl };
}

// GET all posts
app.get('/api/posts', (req, res) => {
    const posts = getPosts();
    res.json(posts.sort((a, b) => new Date(b.date || 0) - new Date(a.date || 0)));
});

// CREATE new post
app.post('/api/posts', requireAdmin, async (req, res) => {
    const { title, summary, link, imageUrl, platform, author, id, firestoreSynced } = req.body;
    if (!title || !link) {
        return res.status(400).json({ error: 'Title and link are required' });
    }
    const posts = getPosts();
    const newPost = {
        id: id || ('post_' + Date.now()),
        title: title.trim(),
        summary: (summary || '').trim(),
        link: link.trim(),
        imageUrl: imageUrl || '',
        platform: platform || detectPlatform(link),
        author: author || 'AI Foundation Australia',
        date: req.body.date || new Date().toISOString()
    };
    const idx = posts.findIndex(p => p.id === newPost.id || (p.link && p.link === newPost.link));
    if (idx >= 0) {
        posts[idx] = newPost;
    } else {
        posts.unshift(newPost);
    }
    savePosts(posts);

    // Only write to Firestore if not already synchronized directly by client
    if (!firestoreSynced) {
        try {
            await firebaseService.writeDocument('content', newPost.id, {
                ...newPost,
                category: 'articles',
                tag: 'aifoundation',
                businessId: '#aifoundation'
            }, true);
        } catch (e) {
            console.warn('[Firebase] Warning writing post to firestore:', e.message);
        }
    }

    res.json({ success: true, post: newPost });
});

// DELETE post
app.delete('/api/posts/:id', requireAdmin, async (req, res) => {
    let posts = getPosts();
    posts = posts.filter(p => p.id !== req.params.id);
    savePosts(posts);
    try {
        await firebaseService.deleteDocument('content', req.params.id);
    } catch (e) {}
    res.json({ success: true });
});

// COMMUNITY API
app.get('/api/community', (req, res) => {
    const posts = getCommunityPosts();
    res.json(posts.sort((a, b) => new Date(b.date) - new Date(a.date)));
});

app.post('/api/community', requireAdmin, async (req, res) => {
    const { title, summary, link, imageUrl, imageBase64, imageBackupUrl, platform, id, firestoreSynced } = req.body;
    const images = await withImgBBBackup(imageUrl || imageBase64 || '', imageBackupUrl);
    const posts = getCommunityPosts();
    const newPost = {
        id: id || ('comm_' + Date.now()),
        title: title || 'Untitled',
        summary: summary || '',
        platform: platform || 'linkedin',
        link: link || '',
        imageUrl: images.imageUrl,
        imageBackupUrl: images.imageBackupUrl,
        date: req.body.date || new Date().toISOString()
    };
    const idx = posts.findIndex(p => p.id === newPost.id || (p.link && p.link === newPost.link));
    if (idx >= 0) {
        posts[idx] = newPost;
    } else {
        posts.unshift(newPost);
    }
    saveCommunityPosts(posts);

    if (!firestoreSynced) {
        try {
            await firebaseService.writeDocument('content', newPost.id, {
                ...newPost,
                category: 'community',
                tag: 'aifoundation',
                businessId: '#aifoundation'
            }, true);
        } catch (e) {
            console.warn('[Firebase] Warning writing community to firestore:', e.message);
        }
    }

    res.json({ success: true, post: newPost });
});

app.delete('/api/community/:id', requireAdmin, async (req, res) => {
    let posts = getCommunityPosts();
    posts = posts.filter(p => p.id !== req.params.id);
    saveCommunityPosts(posts);
    try {
        await firebaseService.deleteDocument('content', req.params.id);
    } catch (e) {}
    res.json({ success: true });
});

// TECH API (original thumbnails shown, ImgBB backup copies kept)
app.get('/api/tech', (req, res) => {
    const posts = getTechPosts();
    res.json(posts.sort((a, b) => new Date(b.date) - new Date(a.date)));
});

app.post('/api/tech', requireAdmin, async (req, res) => {
    const { title, summary, link, imageUrl, imageBase64, imageBackupUrl, platform, id, firestoreSynced } = req.body;
    const images = await withImgBBBackup(imageUrl || imageBase64 || '', imageBackupUrl);
    const posts = getTechPosts();
    const newPost = {
        id: id || ('tech_' + Date.now()),
        title: title || 'Untitled',
        summary: summary || '',
        platform: platform || 'linkedin',
        link: link || '',
        imageUrl: images.imageUrl,
        imageBackupUrl: images.imageBackupUrl,
        date: req.body.date || new Date().toISOString()
    };
    const idx = posts.findIndex(p => p.id === newPost.id || (p.link && p.link === newPost.link));
    if (idx >= 0) {
        posts[idx] = newPost;
    } else {
        posts.unshift(newPost);
    }
    saveTechPosts(posts);

    if (!firestoreSynced) {
        try {
            await firebaseService.writeDocument('content', newPost.id, {
                ...newPost,
                category: 'tech',
                tag: 'aifoundation',
                businessId: '#aifoundation'
            }, true);
        } catch (e) {
            console.warn('[Firebase] Warning writing tech to firestore:', e.message);
        }
    }

    res.json({ success: true, post: newPost });
});

app.delete('/api/tech/:id', requireAdmin, async (req, res) => {
    let posts = getTechPosts();
    posts = posts.filter(p => p.id !== req.params.id);
    saveTechPosts(posts);
    try {
        await firebaseService.deleteDocument('content', req.params.id);
    } catch (e) {}
    res.json({ success: true });
});

// PROJECTS API (original thumbnails shown, ImgBB backup copies kept)
app.get('/api/projects', (req, res) => {
    const projects = getProjects();
    res.json(projects.sort((a, b) => new Date(b.date || 0) - new Date(a.date || 0)));
});

app.post('/api/projects', requireAdmin, async (req, res) => {
    const { title, summary, link, imageUrl, imageBase64, imageBackupUrl, platform, author, id, firestoreSynced } = req.body;
    if (!title || !link) {
        return res.status(400).json({ error: 'Title and link are required' });
    }
    const images = await withImgBBBackup(imageUrl || imageBase64 || 'assets/logo.png', imageBackupUrl);
    const projects = getProjects();
    const newProject = {
        id: id || ('proj_' + Date.now()),
        title: title.trim(),
        summary: (summary || '').trim(),
        link: link.trim(),
        imageUrl: images.imageUrl,
        imageBackupUrl: images.imageBackupUrl,
        platform: platform || detectPlatform(link),
        author: author || 'AI Foundation Australia',
        date: req.body.date || new Date().toISOString()
    };
    const idx = projects.findIndex(p => p.id === newProject.id || (p.link && p.link === newProject.link));
    if (idx >= 0) {
        projects[idx] = newProject;
    } else {
        projects.unshift(newProject);
    }
    saveProjects(projects);

    // Only write to Firestore if not already synchronized directly by client
    if (!firestoreSynced) {
        try {
            await firebaseService.writeDocument('content', newProject.id, {
                ...newProject,
                category: 'projects',
                tag: 'aifoundation',
                businessId: '#aifoundation'
            }, true);
        } catch (e) {
            console.warn('[Firebase] Warning writing project to firestore:', e.message);
        }
    }

    res.json({ success: true, project: newProject });
});

app.delete('/api/projects/:id', requireAdmin, async (req, res) => {
    let projects = getProjects();
    projects = projects.filter(p => p.id !== req.params.id);
    saveProjects(projects);
    try {
        await firebaseService.deleteDocument('content', req.params.id);
    } catch (e) {}
    res.json({ success: true });
});

// SERVICE PRICES API (Services 2)
// Admins enter prices in USD and AUD; the browser shows AUD to visitors in Australia and USD to everyone else
// (rule in public/service-pricing.js). Visitor's country from Vercel's IP geolocation, '' when unknown (local)
function visitorCountry(req) {
    const code = String(req.headers['x-vercel-ip-country'] || '').trim().toUpperCase();
    return /^[A-Z]{2}$/.test(code) ? code : '';
}

app.get('/api/services/prices', async (req, res) => {
    try {
        const [saved, rateInfo] = await Promise.all([
            servicePrices.read(),
            exchangeRates.audToUsd().catch(() => null)
        ]);
        // The answer depends on the visitor's country, so it must never be cached and shared
        res.setHeader('Cache-Control', 'private, no-store');
        res.json({
            country: visitorCountry(req),
            prices: saved.prices,
            audToUsdRate: rateInfo ? rateInfo.rate : null,
            updatedAt: saved.updatedAt
        });
    } catch (e) {
        console.error('[Service Prices] Read error:', e);
        sendServerError(res, e);
    }
});

// Replaces every price (blank boxes are saved as null)
app.put('/api/services/prices', requireAdmin, async (req, res) => {
    const input = req.body && req.body.prices;
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
        return res.status(400).json({ error: 'prices is required.' });
    }
    const { prices, errors } = servicePricing.cleanPrices(input);
    if (errors.length) {
        return res.status(400).json({ error: errors[0].message, errors });
    }
    try {
        const saved = await servicePrices.save(prices, req.user.email);
        if (!saved.firestore && !saved.file) {
            return res.status(503).json({ error: 'The database could not be reached, so the prices were not saved. Please try again.' });
        }
        res.json({ success: true, prices, updatedAt: saved.updatedAt, savedToDatabase: saved.firestore });
    } catch (e) {
        console.error('[Service Prices] Save error:', e);
        sendServerError(res, e);
    }
});

// Today's AUD to USD rate for Services & Pricing (AUD is default; USD box auto-fills & non-AU visitors convert AUD -> USD)
app.get('/api/exchange-rates/aud-usd', requireAdmin, async (req, res) => {
    try {
        const { rate, date } = await exchangeRates.audToUsd();
        res.json({ rate, date, source: 'Frankfurter' });
    } catch (e) {
        console.warn('[Exchange Rate] Lookup failed:', e.message);
        res.status(503).json({ error: 'Today\'s exchange rate could not be fetched.' });
    }
});

// Compatibility route returning inverse rate (USD to AUD)
app.get('/api/exchange-rates/usd-aud', requireAdmin, async (req, res) => {
    try {
        const { rate, date } = await exchangeRates.usdToAud();
        res.json({ rate, date, source: 'Frankfurter' });
    } catch (e) {
        console.warn('[Exchange Rate] Lookup failed:', e.message);
        res.status(503).json({ error: 'Today\'s exchange rate could not be fetched.' });
    }
});

// TOKENS API (token-balances.js). One balance per user, users/{uid}.token_balance, shared by all the owner's apps.
// Tokens cost the admin's price per token (Services & Pricing; AUD $1 default when blank) and are bought 10 at a time:
// AUD by default (Australia or unknown country), converted to USD for visitors geolocating outside Australia.

// The price of one token for this visitor (token prices keep their cents)
async function tokenPriceFor(req) {
    const [saved, rateInfo] = await Promise.all([
        servicePrices.read(),
        exchangeRates.audToUsd().catch(() => null)
    ]);
    return servicePricing.tokenPrice(saved.prices, visitorCountry(req), {
        audToUsdRate: rateInfo ? rateInfo.rate : null
    });
}

// Keep the transactions record in step with a settled token checkout (best effort: the balance is what counts)
async function syncTokenTransaction(session, status) {
    const txStatus = status === 'credited' ? 'succeeded' : (status === 'expired' ? 'failed' : null);
    if (!txStatus) return;
    try {
        await firebaseService.updateTransactionStatus(session.id, txStatus, {
            paymentMethod: 'stripe',
            amount: (session.amount_total || 0) / 100,
            userId: session.metadata.uid
        });
    } catch (e) {
        console.warn(`[Tokens] Could not update transaction ${session.id}:`, e.message);
    }
}

// Check the user's unpaid checkouts with Stripe and credit any paid since (covers buyers who closed the tab
// before Stripe sent them back). The 10 newest are checked, at the same time
async function settlePendingTokenCheckouts(uid, pendingCheckouts) {
    const stripe = getStripe();
    if (!stripe) return;
    await Promise.all(pendingCheckouts.slice(-10).map(async sessionId => {
        try {
            const session = await stripe.checkout.sessions.retrieve(sessionId);
            if (!session.metadata || session.metadata.uid !== uid) {
                await tokenStore.removePendingCheckout(uid, sessionId);
                return;
            }
            const result = await tokenStore.settleCheckout(session);
            await syncTokenTransaction(session, result.status);
        } catch (e) {
            // A checkout Stripe has never heard of (e.g. made with test keys) will never be paid
            if (e && e.code === 'resource_missing') await tokenStore.removePendingCheckout(uid, sessionId);
            else console.warn(`[Tokens] Could not check checkout ${sessionId}:`, e.message);
        }
    }));
}

// The signed-in user's balance (null when Firestore can't be reached) and token price
app.get('/api/tokens', requireAuth, async (req, res) => {
    try {
        const pending = await tokenStore.getPendingCheckouts(req.user.uid);
        if (pending && pending.length) await settlePendingTokenCheckouts(req.user.uid, pending);
        const account = await tokenStore.getBalance(req.user.uid);
        const price = await tokenPriceFor(req);
        res.setHeader('Cache-Control', 'private, no-store');
        res.json({
            balance: account ? account.balance : null,
            hasProfile: account ? account.exists : null,
            price,
            limits: servicePricing.TOKEN_LIMITS,
            minPayment: servicePricing.MIN_CARD_PAYMENT,
            maxPayment: servicePricing.MAX_CARD_PAYMENT,
            canPay: Boolean(getStripe())
        });
    } catch (e) {
        console.error('[Tokens] Balance error:', e);
        sendServerError(res, e);
    }
});

// Start a Stripe Checkout for { tokens }; answers { url } to send the buyer to
app.post('/api/tokens/checkout', requireAuth, async (req, res) => {
    try {
        const stripe = getStripe();
        if (!stripe) return res.status(503).json({ error: 'Card payments are not set up yet. Please try again later.' });

        const tokens = servicePricing.parseTokenQuantity(req.body && req.body.tokens, { multipleOf: servicePricing.TOKEN_LIMITS.step });
        if (Number.isNaN(tokens)) {
            return res.status(400).json({ error: 'Tokens are bought 10 at a time: choose 10, 20, 30 and so on.' });
        }
        const price = await tokenPriceFor(req);
        if (!price) return res.status(409).json({ error: 'Tokens are not on sale yet. Please try again later.' });
        const total = servicePricing.tokenTotal(price, tokens);
        if (total.amount < servicePricing.MIN_CARD_PAYMENT) {
            return res.status(400).json({ error: `The smallest card payment is ${total.currency} $0.50, so please choose more tokens.` });
        }
        if (total.amount > servicePricing.MAX_CARD_PAYMENT) {
            return res.status(400).json({ error: `One card payment can be at most ${total.currency} $999,999.99, so please choose fewer tokens.` });
        }
        // A payment can only be credited to a profile that can be reached, so nothing is sold without one
        const account = await tokenStore.getBalance(req.user.uid);
        if (!account) {
            return res.status(503).json({ error: 'Token balances can\'t be reached right now, so nothing was charged. Please try again shortly.' });
        }
        if (!account.exists) {
            return res.status(409).json({ error: 'Your account isn\'t fully set up yet, so nothing was charged. Please sign out, sign in again, and try again.' });
        }

        const origin = req.headers.origin || `${req.protocol}://${req.get('host')}`;
        // Same-site paths only ("//host" would leave the site)
        const returnPath = typeof req.body.returnPath === 'string' && /^\/(?!\/)[A-Za-z0-9._~\-/]*$/.test(req.body.returnPath)
            ? req.body.returnPath : '/';
        const tokensText = tokens.toLocaleString('en-AU');
        const metadata = {
            tag: 'aifoundation',
            businessId: '#aifoundation',
            businessName: 'AI Foundation',
            source: 'aifoundation',
            kind: 'tokens',
            uid: req.user.uid,
            tokens: String(tokens)
        };
        const checkoutCurrency = total.currency.toLowerCase();
        const session = await stripe.checkout.sessions.create({
            mode: 'payment',
            currency: checkoutCurrency,
            automatic_tax: { enabled: true },
            customer_creation: 'always',
            invoice_creation: { enabled: true },
            line_items: [{
                price_data: {
                    currency: checkoutCurrency,
                    tax_behavior: 'exclusive',
                    product_data: { name: `${tokensText} AI Foundation tokens` },
                    unit_amount: Math.round(total.amount * 100)
                },
                quantity: 1
            }],
            customer_email: req.user.email || undefined,
            client_reference_id: req.user.uid,
            metadata,
            payment_intent_data: { metadata },
            success_url: `${origin}${returnPath}?tokens=success&session_id={CHECKOUT_SESSION_ID}`,
            cancel_url: `${origin}${returnPath}?tokens=cancelled`
        });

        // Both best effort: the return page also confirms the payment by its session ID
        if (!(await tokenStore.addPendingCheckout(req.user.uid, session.id))) {
            console.warn(`[Tokens] Could not list checkout ${session.id} as pending`);
        }
        try {
            await firebaseService.recordTransaction({
                transactionId: session.id,
                amount: total.amount,
                currency: total.currency.toLowerCase(),
                paymentMethod: 'stripe',
                paymentType: 'tokens',
                status: 'initiated',
                description: `${tokensText} AI Foundation tokens (${servicePricing.formatPrice(total)})`,
                originUrl: `${origin}${returnPath}`,
                customerEmail: req.user.email,
                customerName: req.user.name,
                metadata: { userId: req.user.uid, tokens }
            });
        } catch (fbErr) {
            console.warn('[Firebase] Warning recording token checkout:', fbErr.message);
        }

        res.json({ url: session.url });
    } catch (e) {
        console.error('[Tokens] Checkout error:', e);
        sendServerError(res, e, 'Could not start the card payment. Please try again.');
    }
});

// The page Stripe sends the buyer back to: credit the checkout now if it's paid. Only the buyer can confirm it
app.post('/api/tokens/confirm', requireAuth, async (req, res) => {
    const sessionId = String((req.body && req.body.sessionId) || '').trim();
    if (!tokenBalances.SESSION_PATTERN.test(sessionId)) return res.status(400).json({ error: 'sessionId is required.' });
    const stripe = getStripe();
    if (!stripe) return res.status(503).json({ error: 'Card payments are not set up yet.' });

    let session;
    try {
        session = await stripe.checkout.sessions.retrieve(sessionId);
    } catch (e) {
        return res.status(404).json({ error: 'Payment not found.' });
    }
    if (!session.metadata || session.metadata.kind !== 'tokens' || session.metadata.uid !== req.user.uid) {
        return res.status(404).json({ error: 'Payment not found.' });
    }

    try {
        const result = await tokenStore.settleCheckout(session);
        await syncTokenTransaction(session, result.status);
        const account = await tokenStore.getBalance(req.user.uid);
        res.json({ status: result.status, tokens: result.tokens, balance: account ? account.balance : null });
    } catch (e) {
        console.error('[Tokens] Confirm error:', e);
        sendServerError(res, e, 'Your payment went through, but the tokens could not be added just now. Open Buy Tokens again in a minute to try again.');
    }
});

// Spend some of the signed-in user's tokens, from this site or another app: { tokens, app, reference, description }.
// reference is the app's own ID for the purchase, so sending the same one again never takes tokens twice.
// 409 with the balance when there aren't enough tokens (nothing is taken)
app.post('/api/tokens/spend', requireAuth, async (req, res) => {
    const body = req.body || {};
    const tokens = servicePricing.parseTokenQuantity(body.tokens, { min: 1 });
    if (Number.isNaN(tokens)) return res.status(400).json({ error: 'tokens must be a whole number, at least 1.' });
    if (!tokenBalances.APP_PATTERN.test(String(body.app || ''))) {
        return res.status(400).json({ error: 'app must be the app\'s tag in lower case, e.g. "lms".' });
    }
    if (!tokenBalances.REFERENCE_PATTERN.test(String(body.reference || ''))) {
        return res.status(400).json({ error: 'reference must be the purchase ID in your app: up to 100 letters, numbers or _ . : -' });
    }
    try {
        const result = await tokenStore.spendTokens({
            uid: req.user.uid, tokens, app: body.app, reference: body.reference, description: body.description
        });
        if (result.status === 'insufficient') {
            return res.status(409).json({ error: 'Not enough tokens.', status: result.status, balance: result.balance });
        }
        res.json({ status: result.status, spent: tokens, balance: result.balance });
    } catch (e) {
        console.error('[Tokens] Spend error:', e);
        sendServerError(res, e, 'Tokens could not be spent just now, and none were taken. Please try again.');
    }
});

// ANNUAL MEMBERSHIP (membership.js): status, Checkout, return confirm, Stripe Billing Portal, members chat
function sendMembershipError(res, e, label, fallback) {
    if (e && e.statusCode) return res.status(e.statusCode).json({ error: e.message });
    console.error(`[Membership] ${label} error:`, e);
    sendServerError(res, e, fallback);
}
function requestOrigin(req) {
    return req.headers.origin || `${req.protocol}://${req.get('host')}`;
}

app.get('/api/membership/config', (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({
        priceAudCents: require('./membership').membershipPriceCents(),
        accessCodeEnabled: require('./membership').isAccessCodeEnabled(),
        topics: require('./membership').CHAT_TOPICS
    });
});

app.get('/api/membership', requireAuth, async (req, res) => {
    try {
        res.setHeader('Cache-Control', 'private, no-store');
        res.json({ ...(await membership.getStatus(req.user.uid, { isSuperAdmin: req.user.isSuperAdmin })), canPay: Boolean(getStripe()) });
    } catch (e) { sendMembershipError(res, e, 'Status', 'Could not load your membership.'); }
});

// Verify university student/staff SPECIAL_ACCESS_CODE before Google registration (rate-limited, timing-safe)
app.post('/api/membership/verify-access-code', (req, res) => {
    try {
        const ipKey = String(req.headers['x-forwarded-for'] || req.ip || 'anon').split(',')[0].trim();
        res.json(membership.checkAccessCode({ rateKey: ipKey, body: req.body }));
    } catch (e) { sendMembershipError(res, e, 'AccessCodeVerify', 'Invalid special access code.'); }
});

app.post('/api/membership/redeem-access-code', requireAuth, async (req, res) => {
    try {
        res.json(await membership.redeemAccessCode({ user: req.user, body: req.body }));
    } catch (e) { sendMembershipError(res, e, 'AccessCodeRedeem', 'Could not verify your access code.'); }
});

app.post('/api/membership/checkout', requireAuth, async (req, res) => {
    try {
        res.json(await membership.createCheckout({ user: req.user, origin: requestOrigin(req), body: req.body }));
    } catch (e) { sendMembershipError(res, e, 'Checkout', 'Could not start the membership payment. Please try again.'); }
});

app.post('/api/membership/confirm', requireAuth, async (req, res) => {
    try {
        res.json(await membership.confirmCheckout({ uid: req.user.uid, sessionId: req.body && req.body.sessionId }));
    } catch (e) { sendMembershipError(res, e, 'Confirm', 'Your payment went through, but your membership could not be confirmed just now. Reload the page in a minute.'); }
});

app.post('/api/membership/portal', requireAuth, async (req, res) => {
    try {
        res.json(await membership.createPortal({ uid: req.user.uid, origin: requestOrigin(req) }));
    } catch (e) { sendMembershipError(res, e, 'Portal', 'Could not open membership management. Please try again.'); }
});

app.get('/api/members-chat', requireAuth, async (req, res) => {
    try {
        res.setHeader('Cache-Control', 'private, no-store');
        res.json({ messages: await membership.listMessages(req.user, String(req.query.topic || '')), canModerate: Boolean(req.user.isAdmin) });
    } catch (e) { sendMembershipError(res, e, 'Chat list', 'Could not load the chat.'); }
});

app.post('/api/members-chat', requireAuth, async (req, res) => {
    try {
        res.json({ message: await membership.postMessage(req.user, req.body) });
    } catch (e) { sendMembershipError(res, e, 'Chat post', 'Could not send your message.'); }
});

app.delete('/api/members-chat/:id', requireAdmin, async (req, res) => {
    try {
        if (!req.body || req.body.confirmDelete !== true) return res.status(400).json({ error: 'Confirm the delete first.' });
        res.json(await membership.deleteMessage(req.user, req.params.id));
    } catch (e) { sendMembershipError(res, e, 'Chat delete', 'Could not delete the message.'); }
});

// Members Hub: SuperAdmin AI Brief, Personal Information Box, Calendar & URL-only Messaging
app.get('/api/members-hub/notes', requireAuth, async (req, res) => {
    try {
        res.setHeader('Cache-Control', 'private, no-store');
        res.json(await membership.getNotesAndBriefs(req.user));
    } catch (e) { sendMembershipError(res, e, 'Notes fetch', 'Could not load notes and AI briefs.'); }
});

app.post('/api/members-hub/superadmin-brief', requireSuperAdmin, async (req, res) => {
    try {
        res.json(await membership.saveSuperAdminBrief(req.user, req.body));
    } catch (e) { sendMembershipError(res, e, 'SuperAdmin brief', 'Could not save the AI brief.'); }
});

app.delete('/api/members-hub/superadmin-brief/:id', requireSuperAdmin, async (req, res) => {
    try {
        res.json(await membership.deleteSuperAdminBrief(req.user, req.params.id, req.body));
    } catch (e) { sendMembershipError(res, e, 'SuperAdmin brief delete', 'Could not delete the AI brief.'); }
});

app.post('/api/members-hub/personal-notes', requireAuth, async (req, res) => {
    try {
        res.json(await membership.savePersonalBox(req.user, req.body));
    } catch (e) { sendMembershipError(res, e, 'Personal box', 'Could not save your personal information box.'); }
});

app.delete('/api/members-hub/personal-notes', requireAuth, async (req, res) => {
    try {
        res.json(await membership.clearPersonalBox(req.user, req.body));
    } catch (e) { sendMembershipError(res, e, 'Personal box clear', 'Could not clear your personal information box.'); }
});

app.get('/api/members-hub/topics-feed', requireAuth, async (req, res) => {
    try {
        res.setHeader('Cache-Control', 'private, no-store');
        res.json(await membership.listPublishedTopics(req.user));
    } catch (e) { sendMembershipError(res, e, 'Topics feed', 'Could not load member topics.'); }
});

app.post('/api/members-hub/topics-feed', requireAuth, async (req, res) => {
    try {
        res.json(await membership.publishUserTopicUpdate(req.user, req.body));
    } catch (e) { sendMembershipError(res, e, 'Publish topic update', 'Could not publish your update to Topics Chat.'); }
});

app.post('/api/members-hub/topics-feed/:id/replies', requireAuth, async (req, res) => {
    try {
        res.json({ reply: await membership.postTopicReply(req.user, req.params.id, req.body) });
    } catch (e) { sendMembershipError(res, e, 'Topic reply', 'Could not post reply.'); }
});

app.delete('/api/members-hub/topics-feed/:id', requireAuth, async (req, res) => {
    try {
        res.json(await membership.deletePublishedTopic(req.user, req.params.id, req.body));
    } catch (e) { sendMembershipError(res, e, 'Delete topic', 'Could not delete published topic.'); }
});

app.delete('/api/members-hub/match-notifications/:id', requireAuth, async (req, res) => {
    try {
        res.json(await membership.dismissMatchNotification(req.user, req.params.id, req.body));
    } catch (e) { sendMembershipError(res, e, 'Dismiss match notification', 'Could not clear match notification.'); }
});

app.get('/api/members-hub/directory', requireAuth, async (req, res) => {
    try {
        res.setHeader('Cache-Control', 'private, no-store');
        res.json(await membership.listDirectory(req.user));
    } catch (e) { sendMembershipError(res, e, 'Directory', 'Could not load members directory.'); }
});

app.get('/api/members-hub/appointments', requireAuth, async (req, res) => {
    try {
        res.setHeader('Cache-Control', 'private, no-store');
        res.json({ appointments: await membership.listAppointments(req.user) });
    } catch (e) { sendMembershipError(res, e, 'Appointments list', 'Could not load appointments.'); }
});

app.post('/api/members-hub/appointments', requireAuth, async (req, res) => {
    try {
        res.json({ appointment: await membership.createAppointment(req.user, req.body) });
    } catch (e) { sendMembershipError(res, e, 'Appointment create', 'Could not book appointment.'); }
});

app.patch('/api/members-hub/appointments/:id', requireAuth, async (req, res) => {
    try {
        res.json({ appointment: await membership.respondAppointment(req.user, req.params.id, req.body) });
    } catch (e) { sendMembershipError(res, e, 'Appointment respond', 'Could not update appointment.'); }
});

app.delete('/api/members-hub/appointments/:id', requireAuth, async (req, res) => {
    try {
        res.json(await membership.deleteAppointment(req.user, req.params.id, req.body));
    } catch (e) { sendMembershipError(res, e, 'Appointment delete', 'Could not delete appointment.'); }
});

app.get('/api/members-hub/threads', requireAuth, async (req, res) => {
    try {
        res.setHeader('Cache-Control', 'private, no-store');
        res.json(await membership.listMemberThreads(req.user));
    } catch (e) { sendMembershipError(res, e, 'Member threads', 'Could not load message threads.'); }
});

app.post('/api/members-hub/threads', requireAuth, async (req, res) => {
    try {
        res.json(await membership.createMemberThread(req.user, req.body));
    } catch (e) { sendMembershipError(res, e, 'Create thread', 'Could not create message thread.'); }
});

app.post('/api/members-hub/threads/:id/participants', requireAuth, async (req, res) => {
    try {
        res.json(await membership.addThreadParticipants(req.user, req.params.id, req.body));
    } catch (e) { sendMembershipError(res, e, 'Add thread participants', 'Could not add members to thread.'); }
});

app.get('/api/members-hub/messages', requireAuth, async (req, res) => {
    try {
        res.setHeader('Cache-Control', 'private, no-store');
        res.json({
            messages: await membership.listMemberMessages(req.user, {
                appointmentId: req.query.appointmentId,
                peerUid: req.query.peerUid,
                threadId: req.query.threadId
            })
        });
    } catch (e) { sendMembershipError(res, e, 'Member messages', 'Could not load messages.'); }
});

app.post('/api/members-hub/messages', requireAuth, async (req, res) => {
    try {
        res.json({ message: await membership.postMemberMessage(req.user, req.body) });
    } catch (e) { sendMembershipError(res, e, 'Member message post', 'Could not send message.'); }
});

app.delete('/api/members-hub/messages/:id', requireAuth, async (req, res) => {
    try {
        res.json(await membership.deleteMemberMessage(req.user, req.params.id, req.body));
    } catch (e) { sendMembershipError(res, e, 'Member message delete', 'Could not delete message.'); }
});

// SuperAdmin RBAC & Role Management
app.get('/api/rbac/users', requireSuperAdmin, async (req, res) => {
    try {
        res.setHeader('Cache-Control', 'private, no-store');
        res.json(await rbac.listUsers());
    } catch (e) { sendMembershipError(res, e, 'RBAC list', 'Could not load registered user roles.'); }
});

app.post('/api/rbac/role', requireSuperAdmin, async (req, res) => {
    try {
        res.json(await rbac.setUserRole({ actor: req.user, body: req.body }));
    } catch (e) { sendMembershipError(res, e, 'RBAC update', 'Could not update user role.'); }
});

// SuperAdmin: every account (profiles from all apps) with its token balance
app.get('/api/tokens/accounts', requireSuperAdmin, async (req, res) => {
    try {
        const accounts = await tokenStore.listAccounts();
        if (!accounts) return res.status(503).json({ error: 'Accounts can\'t be reached right now. Please try again shortly.' });
        res.setHeader('Cache-Control', 'private, no-store');
        res.json({ accounts });
    } catch (e) {
        console.error('[Tokens] Accounts error:', e);
        sendServerError(res, e);
    }
});

// SuperAdmin: the Total Token Count (every app) and AI Foundation Token Count: tokens bought minus tokens paid to people
// (grants, gifts and trainer shares), each { bought, paidOut, count }
app.get('/api/tokens/counts', requireSuperAdmin, async (req, res) => {
    try {
        const counts = await tokenStore.countTokens();
        if (!counts) return res.status(503).json({ error: 'The token counts can\'t be worked out right now. Please try again shortly.' });
        res.setHeader('Cache-Control', 'private, no-store');
        res.json(counts);
    } catch (e) {
        console.error('[Tokens] Counts error:', e);
        sendServerError(res, e);
    }
});

// SuperAdmin: add tokens to an account, { uid, tokens, requestId, note }. requestId is made once per click in the
// browser, so a retried request isn't added twice
app.post('/api/tokens/grant', requireSuperAdmin, async (req, res) => {
    const body = req.body || {};
    const tokens = servicePricing.parseTokenQuantity(body.tokens, { min: 1 });
    if (Number.isNaN(tokens)) return res.status(400).json({ error: 'Enter a whole number of tokens, at least 1.' });
    if (!tokenBalances.UID_PATTERN.test(String(body.uid || ''))) return res.status(400).json({ error: 'Choose an account.' });
    if (!tokenBalances.REQUEST_ID_PATTERN.test(String(body.requestId || ''))) return res.status(400).json({ error: 'requestId is required.' });
    try {
        const result = await tokenStore.grantTokens({
            uid: body.uid, tokens, requestId: body.requestId, grantedBy: req.user.email, note: body.note
        });
        const account = await tokenStore.getBalance(body.uid);
        res.json({ status: result.granted ? 'granted' : 'already-granted', tokens, balance: account ? account.balance : null });
    } catch (e) {
        if (/no profile/.test(e.message)) {
            return res.status(404).json({ error: 'That account has no profile, so tokens can\'t be added to it.' });
        }
        console.error('[Tokens] Grant error:', e);
        sendServerError(res, e, 'The tokens could not be added just now. Please try again.');
    }
});

// SERVICES - GOOGLE AI STRATEGY & FIRST-MONTH PLAN (Advisory-Only)
app.get('/api/strategy-plan/session', requireAuth, async (req, res) => {
    try {
        const [pricing, session] = await Promise.all([
            strategyPlan.getStrategyPlanPricing(),
            strategyPlan.getLatestUserSession(req.user.uid)
        ]);
        res.setHeader('Cache-Control', 'private, no-store');
        res.json({
            pricing,
            canPay: Boolean(getStripe()),
            session
        });
    } catch (e) {
        console.error('[Strategy Plan] Session load error:', e);
        sendServerError(res, e, 'Could not load consultation status.');
    }
});

app.post('/api/strategy-plan/checkout', requireAuth, async (req, res) => {
    try {
        const origin = req.headers.origin || `${req.protocol}://${req.get('host')}`;
        const returnPath = req.body && typeof req.body.returnPath === 'string' ? req.body.returnPath : '/';
        const result = await strategyPlan.createCheckoutSession({
            user: req.user,
            origin,
            returnPath
        });
        res.json(result);
    } catch (e) {
        if (e && e.statusCode) return res.status(e.statusCode).json({ error: e.message });
        console.error('[Strategy Plan] Checkout error:', e);
        sendServerError(res, e, 'Could not start consultation checkout.');
    }
});

app.post('/api/strategy-plan/confirm', requireAuth, async (req, res) => {
    try {
        const sessionId = String((req.body && req.body.sessionId) || '').trim();
        const session = await strategyPlan.confirmCheckoutSession({
            uid: req.user.uid,
            sessionId
        });
        res.json({ session });
    } catch (e) {
        if (e && e.statusCode) return res.status(e.statusCode).json({ error: e.message });
        console.error('[Strategy Plan] Confirm error:', e);
        sendServerError(res, e, 'Could not confirm consultation payment.');
    }
});

app.post('/api/strategy-plan/message', requireAuth, async (req, res) => {
    try {
        const parsedBody = StrategyChatTurnInputSchema.safeParse(req.body);
        if (!parsedBody.success) {
            return res.status(400).json({ error: parsedBody.error.issues[0]?.message || 'Invalid plain-text consultation input.' });
        }
        const result = await strategyPlan.submitIntakeAnswer({
            uid: req.user.uid,
            sessionId: parsedBody.data.sessionId,
            message: parsedBody.data.message
        });
        res.json(result);
    } catch (e) {
        if (e && e.statusCode) return res.status(e.statusCode).json({ error: e.message });
        console.error('[Strategy Plan] Message error:', e);
        sendServerError(res, e, 'Could not record your answer. Please try again.');
    }
});

app.get('/api/strategy-plan/superadmin/briefs', requireSuperAdmin, async (req, res) => {
    try {
        const data = await strategyPlan.listSuperAdminBriefs();
        res.setHeader('Cache-Control', 'private, no-store');
        res.json(data);
    } catch (e) {
        console.error('[Strategy Plan] SuperAdmin briefs error:', e);
        sendServerError(res, e, 'Could not load strategy advisory briefs.');
    }
});

app.post('/api/strategy-plan/superadmin/briefs/:id/read', requireSuperAdmin, async (req, res) => {
    try {
        const brief = await strategyPlan.markBriefRead(req.params.id);
        res.json({ brief });
    } catch (e) {
        if (e && e.statusCode) return res.status(e.statusCode).json({ error: e.message });
        console.error('[Strategy Plan] Mark brief read error:', e);
        sendServerError(res, e);
    }
});

app.delete('/api/strategy-plan/superadmin/briefs/:id', requireSuperAdmin, async (req, res) => {
    try {
        const confirmed = Boolean(
            (req.body && req.body.confirmDelete === true) ||
            req.query.confirm === 'true'
        );
        const result = await strategyPlan.deleteSuperAdminBrief(req.params.id, { confirmed });
        res.json(result);
    } catch (e) {
        if (e && e.statusCode) return res.status(e.statusCode).json({ error: e.message });
        console.error('[Strategy Plan] Delete brief error:', e);
        sendServerError(res, e);
    }
});

// SERVICES - REGIONAL EDUCATION & AI LITERACY (Purely Client Advisory + SuperAdmin Studio)
app.get('/api/regional-edu/session', requireAuth, async (req, res) => {
    try {
        const [pricing, session] = await Promise.all([
            regionalEduPlan.getRegionalEduPricing(),
            regionalEduPlan.getLatestUserSession(req.user.uid)
        ]);
        res.setHeader('Cache-Control', 'private, no-store');
        res.json({
            pricing,
            canPay: Boolean(getStripe()),
            session
        });
    } catch (e) {
        console.error('[Regional Edu] Session load error:', e);
        sendServerError(res, e, 'Could not load Regional Education advisory status.');
    }
});

app.post('/api/regional-edu/checkout', requireAuth, async (req, res) => {
    try {
        const origin = req.headers.origin || `${req.protocol}://${req.get('host')}`;
        const returnPath = req.body && typeof req.body.returnPath === 'string' ? req.body.returnPath : '/';
        const result = await regionalEduPlan.createCheckoutSession({
            user: req.user,
            origin,
            returnPath
        });
        res.json(result);
    } catch (e) {
        if (e && e.statusCode) return res.status(e.statusCode).json({ error: e.message });
        console.error('[Regional Edu] Checkout error:', e);
        sendServerError(res, e, 'Could not start Regional Education advisory checkout.');
    }
});

app.post('/api/regional-edu/confirm', requireAuth, async (req, res) => {
    try {
        const sessionId = String((req.body && req.body.sessionId) || '').trim();
        const session = await regionalEduPlan.confirmCheckoutSession({
            uid: req.user.uid,
            sessionId
        });
        res.json({ session });
    } catch (e) {
        if (e && e.statusCode) return res.status(e.statusCode).json({ error: e.message });
        console.error('[Regional Edu] Confirm error:', e);
        sendServerError(res, e, 'Could not confirm consultation payment.');
    }
});

app.post('/api/regional-edu/message', requireAuth, async (req, res) => {
    try {
        const parsedBody = RegionalEduChatTurnInputSchema.safeParse(req.body);
        if (!parsedBody.success) {
            return res.status(400).json({ error: parsedBody.error.issues[0]?.message || 'Invalid plain-text consultation input.' });
        }
        const result = await regionalEduPlan.submitIntakeAnswer({
            uid: req.user.uid,
            sessionId: parsedBody.data.sessionId,
            message: parsedBody.data.message
        });
        res.json(result);
    } catch (e) {
        if (e && e.statusCode) return res.status(e.statusCode).json({ error: e.message });
        console.error('[Regional Edu] Message error:', e);
        sendServerError(res, e, 'Could not record your answer. Please try again.');
    }
});

app.get('/api/regional-edu/superadmin/reviews', requireSuperAdmin, async (req, res) => {
    try {
        const data = await regionalEduPlan.listSuperAdminReviews();
        res.setHeader('Cache-Control', 'private, no-store');
        res.json(data);
    } catch (e) {
        console.error('[Regional Edu] SuperAdmin reviews error:', e);
        sendServerError(res, e, 'Could not load Regional Education advisory reviews.');
    }
});

app.post('/api/regional-edu/superadmin/reviews/:id/read', requireSuperAdmin, async (req, res) => {
    try {
        const review = await regionalEduPlan.markReviewRead(req.params.id);
        res.json({ review });
    } catch (e) {
        if (e && e.statusCode) return res.status(e.statusCode).json({ error: e.message });
        console.error('[Regional Edu] Mark review read error:', e);
        sendServerError(res, e);
    }
});

app.put('/api/regional-edu/superadmin/reviews/:id/draft', requireSuperAdmin, async (req, res) => {
    try {
        const parsedBody = SuperadminDraftSaveSchema.safeParse(req.body);
        if (!parsedBody.success) {
            return res.status(400).json({ error: parsedBody.error.issues[0]?.message || 'Invalid working draft payload.' });
        }
        const review = await regionalEduPlan.saveReviewDraft(req.params.id, parsedBody.data);
        res.json({ review });
    } catch (e) {
        if (e && e.statusCode) return res.status(e.statusCode).json({ error: e.message });
        console.error('[Regional Edu] Save draft error:', e);
        sendServerError(res, e);
    }
});

app.post('/api/regional-edu/superadmin/reviews/:id/approve', requireSuperAdmin, async (req, res) => {
    try {
        const parsedBody = SuperadminImprovedPlanSchema.safeParse(req.body);
        if (!parsedBody.success) {
            return res.status(400).json({ error: parsedBody.error.issues[0]?.message || 'Explicit confirmation and improved TXT content are required.' });
        }
        const result = await regionalEduPlan.approveAndDeliverFinalPlan(req.params.id, parsedBody.data, req.user);
        res.json(result);
    } catch (e) {
        if (e && e.statusCode) return res.status(e.statusCode).json({ error: e.message });
        console.error('[Regional Edu] Approve final plan error:', e);
        sendServerError(res, e);
    }
});

app.delete('/api/regional-edu/superadmin/reviews/:id', requireSuperAdmin, async (req, res) => {
    try {
        const confirmed = Boolean(
            (req.body && req.body.confirmDelete === true) ||
            req.query.confirm === 'true'
        );
        const result = await regionalEduPlan.deleteReview(req.params.id, { confirmed });
        res.json(result);
    } catch (e) {
        if (e && e.statusCode) return res.status(e.statusCode).json({ error: e.message });
        console.error('[Regional Edu] Delete review error:', e);
        sendServerError(res, e);
    }
});

// Shared parameterized route binder for Zero-Access Client Advisory + SuperAdmin Studio services
function mountAdvisoryRoutes({ basePath, label, service, getPricing, chatTurnSchema, approveSchema }) {
    app.get(`${basePath}/session`, requireAuth, async (req, res) => {
        try {
            const [pricing, session] = await Promise.all([
                getPricing(),
                service.getLatestUserSession(req.user.uid)
            ]);
            res.setHeader('Cache-Control', 'private, no-store');
            res.json({ pricing, canPay: Boolean(getStripe()), session });
        } catch (e) {
            console.error(`[${label}] Session load error:`, e);
            sendServerError(res, e, `Could not load ${label} advisory status.`);
        }
    });

    app.post(`${basePath}/checkout`, requireAuth, async (req, res) => {
        try {
            const origin = req.headers.origin || `${req.protocol}://${req.get('host')}`;
            const returnPath = req.body && typeof req.body.returnPath === 'string' ? req.body.returnPath : '/';
            const result = await service.createCheckoutSession({ user: req.user, origin, returnPath });
            res.json(result);
        } catch (e) {
            if (e && e.statusCode) return res.status(e.statusCode).json({ error: e.message });
            console.error(`[${label}] Checkout error:`, e);
            sendServerError(res, e, `Could not start ${label} checkout.`);
        }
    });

    app.post(`${basePath}/confirm`, requireAuth, async (req, res) => {
        try {
            const sessionId = String((req.body && req.body.sessionId) || '').trim();
            const session = await service.confirmCheckoutSession({ uid: req.user.uid, sessionId });
            res.json({ session });
        } catch (e) {
            if (e && e.statusCode) return res.status(e.statusCode).json({ error: e.message });
            console.error(`[${label}] Confirm error:`, e);
            sendServerError(res, e, 'Could not confirm consultation payment.');
        }
    });

    app.post(`${basePath}/message`, requireAuth, async (req, res) => {
        try {
            const parsedBody = chatTurnSchema.safeParse(req.body);
            if (!parsedBody.success) {
                return res.status(400).json({ error: parsedBody.error.issues[0]?.message || 'Invalid plain-text consultation input.' });
            }
            const result = await service.submitIntakeAnswer({
                uid: req.user.uid,
                sessionId: parsedBody.data.sessionId,
                message: parsedBody.data.message
            });
            res.json(result);
        } catch (e) {
            if (e && e.statusCode) return res.status(e.statusCode).json({ error: e.message });
            console.error(`[${label}] Message error:`, e);
            sendServerError(res, e, 'Could not record your answer. Please try again.');
        }
    });

    app.get(`${basePath}/superadmin/reviews`, requireSuperAdmin, async (req, res) => {
        try {
            const data = await service.listSuperAdminReviews();
            res.setHeader('Cache-Control', 'private, no-store');
            res.json(data);
        } catch (e) {
            console.error(`[${label}] SuperAdmin reviews error:`, e);
            sendServerError(res, e, `Could not load ${label} reviews.`);
        }
    });

    app.post(`${basePath}/superadmin/reviews/:id/read`, requireSuperAdmin, async (req, res) => {
        try {
            const review = await service.markReviewRead(req.params.id);
            res.json({ review });
        } catch (e) {
            if (e && e.statusCode) return res.status(e.statusCode).json({ error: e.message });
            console.error(`[${label}] Mark review read error:`, e);
            sendServerError(res, e);
        }
    });

    app.put(`${basePath}/superadmin/reviews/:id/draft`, requireSuperAdmin, async (req, res) => {
        try {
            const parsedBody = SuperadminDraftSaveSchema.safeParse(req.body);
            if (!parsedBody.success) {
                return res.status(400).json({ error: parsedBody.error.issues[0]?.message || 'Invalid working draft payload.' });
            }
            const review = await service.saveReviewDraft(req.params.id, parsedBody.data);
            res.json({ review });
        } catch (e) {
            if (e && e.statusCode) return res.status(e.statusCode).json({ error: e.message });
            console.error(`[${label}] Save draft error:`, e);
            sendServerError(res, e);
        }
    });

    app.post(`${basePath}/superadmin/reviews/:id/approve`, requireSuperAdmin, async (req, res) => {
        try {
            const parsedBody = approveSchema.safeParse(req.body);
            if (!parsedBody.success) {
                return res.status(400).json({ error: parsedBody.error.issues[0]?.message || 'Explicit confirmation and improved TXT content are required.' });
            }
            const result = await service.approveAndDeliverFinalPlan(req.params.id, parsedBody.data, req.user);
            res.json(result);
        } catch (e) {
            if (e && e.statusCode) return res.status(e.statusCode).json({ error: e.message });
            console.error(`[${label}] Approve final plan error:`, e);
            sendServerError(res, e);
        }
    });

    app.delete(`${basePath}/superadmin/reviews/:id`, requireSuperAdmin, async (req, res) => {
        try {
            const confirmed = Boolean(
                (req.body && req.body.confirmDelete === true) ||
                req.query.confirm === 'true'
            );
            const result = await service.deleteReview(req.params.id, { confirmed });
            res.json(result);
        } catch (e) {
            if (e && e.statusCode) return res.status(e.statusCode).json({ error: e.message });
            console.error(`[${label}] Delete review error:`, e);
            sendServerError(res, e);
        }
    });
}

// SERVICES - AI TOOL SELECTION & GOVERNANCE ADVISORY
mountAdvisoryRoutes({
    basePath: '/api/tool-governance',
    label: 'Tool Governance',
    service: toolGovernancePlan,
    getPricing: () => toolGovernancePlan.getToolGovernancePricing(),
    chatTurnSchema: ToolGovernanceChatTurnInputSchema,
    approveSchema: SuperadminFinalToolAdvisorySchema
});

// SERVICES - MANAGED AI AGENT HOSTING & MAINTENANCE
mountAdvisoryRoutes({
    basePath: '/api/managed-agent',
    label: 'Managed Agent',
    service: managedAgentPlan,
    getPricing: () => managedAgentPlan.getManagedAgentPricing(),
    chatTurnSchema: ManagedAgentChatTurnInputSchema,
    approveSchema: SuperadminFinalManagedAgentSchema
});

// PROJECTS PAGE ROUTE
app.get('/projects', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'projects.html'));
});

// SERVICES PAGE ROUTE (not reached while the redirect above express.static hides the original page)
app.get('/services', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'services.html'));
});

// RAW DATA CONTRACTS MARKDOWN ROUTE
app.get('/data-contracts.md', (req, res) => {
    res.sendFile(path.join(__dirname, 'data-contracts.md'));
});

app.post('/api/extract-metadata', requireAdmin, async (req, res) => {
    const rawUrl = req.body?.url;
    try {
        const result = await extractMetadata(rawUrl);
        res.json(result);
    } catch (e) {
        if (e && e.statusCode === 400) {
            return res.status(400).json({ error: e.message });
        }
        const safeFallbackUrl = typeof rawUrl === 'string' ? rawUrl.trim() : '';
        res.json({
            title: 'Update from link',
            summary: '',
            imageUrl: '',
            platform: detectPlatform(safeFallbackUrl),
            link: safeFallbackUrl,
            partial: true
        });
    }
});

// PROXY Upload to ImgBB (https://api.imgbb.com/1/upload)
app.post('/api/upload-imgbb', requireAdmin, async (req, res) => {
    const { imageBase64, imageUrl, apiKey, name } = req.body;
    const finalKey = apiKey || process.env.IMGBB_API_KEY;
    if (!finalKey) {
        return res.status(500).json({ error: 'IMGBB_API_KEY is not configured in .env' });
    }
    try {
        const imagePayload = imageBase64 || imageUrl;
        if (!imagePayload) {
            return res.status(400).json({ error: 'No image provided (imageBase64 or imageUrl required)' });
        }
        const formData = new FormData();
        const clean = imagePayload.replace(/^data:image\/\w+;base64,/, '');
        formData.append('image', clean);
        if (name) {
            formData.append('name', name);
        }

        const fetchRes = await fetch(`https://api.imgbb.com/1/upload?key=${encodeURIComponent(finalKey)}`, {
            method: 'POST',
            headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
            },
            body: formData
        });
        const data = await fetchRes.json();
        if (data.success && data.data) {
            res.json({ success: true, url: data.data.url, display_url: data.data.display_url, data: data.data });
        } else {
            res.status(400).json({ error: data.error?.message || 'ImgBB upload failed', details: data });
        }
    } catch (e) {
        console.error('Upload ImgBB Error:', e);
        sendServerError(res, e);
    }
});

// Record a transaction directly into Firestore with tag 'aifoundation'
app.post('/api/transactions/record', requireAdmin, async (req, res) => {
    try {
        const txData = req.body;
        txData.tag = 'aifoundation';
        txData.businessId = '#aifoundation';
        const result = await firebaseService.recordTransaction(txData);
        res.json({ success: true, result });
    } catch (e) {
        console.error('[Transactions] Record error:', e);
        sendServerError(res, e);
    }
});

// Fetch recent transactions tagged with 'aifoundation'
app.get('/api/transactions', requireAdmin, async (req, res) => {
    try {
        const list = await firebaseService.listAIFoundationTransactions(50);
        res.json({ count: list.length, tag: 'aifoundation', transactions: list });
    } catch (e) {
        console.error('[Transactions] Query error:', e);
        sendServerError(res, e);
    }
});

// SuperAdmin: Verify pending payments. There are no Stripe webhooks, so this is the manual check. Every checkout is saved
// as an 'initiated' transaction before the customer goes to Stripe; this looks each one up with
// stripe.checkout.sessions.retrieve() and settles it through the same idempotent code as the return and reload checks:
// tokens are credited, paid services unlocked, abandoned checkouts marked failed. Safe to run at any time, and again.
// Up to 50 checkouts per run, 5 at a time; `more` says whether others are still waiting
const VERIFY_BATCH = 50;
const SERVICE_PLANS = [strategyPlan, regionalEduPlan, toolGovernancePlan, managedAgentPlan];

// One pending checkout: 'paid' (settled, now or before), 'pending' (not paid yet), 'expired' (never will be) or
// 'not-found' (Stripe doesn't know it with the current keys, e.g. it was made with test keys)
async function verifyPendingCheckout(stripe, sessionId) {
    let session;
    try {
        session = await stripe.checkout.sessions.retrieve(sessionId);
    } catch (e) {
        if (e && e.code === 'resource_missing') return 'not-found';
        throw e;
    }
    const markRecord = status => firebaseService.updateTransactionStatus(session.id, status, status === 'succeeded'
        ? { paymentMethod: 'stripe', amount: (session.amount_total || 0) / 100 }
        : { paymentMethod: 'stripe' });

    if (session.metadata?.kind === 'tokens') {
        const result = await tokenStore.settleCheckout(session);
        const outcome = result.status === 'credited' || result.status === 'already-credited' ? 'paid' : result.status;
        await syncTokenTransaction(session, outcome === 'paid' ? 'credited' : result.status);
        return outcome;
    }
    for (const plan of SERVICE_PLANS) {
        const result = await plan.settleCheckoutSession(session);
        if (!result.handled) continue;
        if (result.status === 'paid') await markRecord('succeeded');
        if (result.status === 'expired') await markRecord('failed');
        return result.status;
    }
    // Any other checkout (e.g. an old donation): bring its record in line with Stripe
    if (session.payment_status === 'paid') {
        await markRecord('succeeded');
        return 'paid';
    }
    if (session.status === 'expired') {
        await markRecord('failed');
        return 'expired';
    }
    return 'pending';
}

app.post('/api/admin/payments/verify-pending', requireSuperAdmin, async (req, res) => {
    const stripe = getStripe();
    if (!stripe) return res.status(503).json({ error: 'Stripe is not configured on the server.' });
    const pending = await firebaseService.listPendingTransactions(200);
    if (!pending) return res.status(503).json({ error: 'The database could not be reached. Please try again.' });

    // Only Stripe Checkout Sessions can be verified; older records (PayPal orders, PaymentIntents) are left as they are
    const sessionIds = [...new Set(pending.map(tx => String(tx.transactionId || '')).filter(id => /^cs_[A-Za-z0-9_]+$/.test(id)))];
    const batch = sessionIds.slice(0, VERIFY_BATCH);
    const counts = { checked: batch.length, paid: 0, pending: 0, expired: 0, notFound: 0, errors: 0 };
    for (let i = 0; i < batch.length; i += 5) {
        await Promise.all(batch.slice(i, i + 5).map(async id => {
            try {
                const outcome = await verifyPendingCheckout(stripe, id);
                counts[outcome === 'not-found' ? 'notFound' : outcome] += 1;
            } catch (e) {
                counts.errors += 1;
                console.warn(`[Verify Payments] Could not verify ${id}:`, e.message);
            }
        }));
    }
    res.json({ ...counts, skipped: pending.length - sessionIds.length, more: sessionIds.length > batch.length || pending.length >= 200 });
});

// Expose safe public Firebase config for frontend clients
app.get('/api/firebase/config', (req, res) => {
    res.json(firebaseService.getFirebasePublicConfig());
});

// Synchronize Firebase Google Auth user profile with tag 'aifoundation'
app.post('/api/auth/sync', requireAuth, async (req, res) => {
    try {
        // Identity comes from the verified ID token; role/status in the body are ignored
        const { displayName, photoURL, phoneNumber, address, detailsRegistered, registeredAt } = req.body;
        const normalizedEmail = req.user.email;
        const normUid = req.user.uid;

        // Verify superadmin status strictly: ONLY ZK79FRQoVlYhsgvMibhi81dRUWj2 and L5euSJAfNKdDOX6mT0qmrCGjUA53
        const isSuperAdmin = firebaseService.isSuperAdminUser(normUid, req.user.emailVerified ? normalizedEmail : '');
        const isAdmin = isSuperAdmin || req.user.isAdmin;

        // These two are the ONLY superadmin allowed; everyone else is admin or supporter
        const assignedRole = isSuperAdmin ? 'superadmin' : (isAdmin ? 'admin' : 'supporter');
        const assignedStatus = isSuperAdmin ? 'superadmin' : (isAdmin ? 'admin' : 'supporter');

        const result = await firebaseService.syncUser({
            uid: normUid,
            email: normalizedEmail,
            emailVerified: req.user.emailVerified,
            displayName,
            photoURL,
            phoneNumber,
            address,
            role: assignedRole,
            status: assignedStatus,
            detailsRegistered,
            registeredAt
        });
        res.json({ success: true, user: result.user, isAdmin, isSuperAdmin });
    } catch (e) {
        console.error('[Auth Sync] Error:', e);
        sendServerError(res, e);
    }
});

// Retrieve user profile by UID
app.get('/api/users/:uid', requireAuth, async (req, res) => {
    try {
        if (req.params.uid !== req.user.uid && !req.user.isAdmin) {
            return res.status(403).json({ error: 'You can only view your own profile.' });
        }
        const user = await firebaseService.getUser(req.params.uid);
        if (!user) {
            return res.status(404).json({ error: 'User not found' });
        }
        res.json(user);
    } catch (e) {
        console.error('[User Fetch] Error:', e);
        sendServerError(res, e);
    }
});

// Verify if a Google Auth user is authorized as an Admin or SuperAdmin in Firebase
app.post('/api/auth/admin-verify', requireAuth, async (req, res) => {
    try {
        const normalizedEmail = req.user.email;
        const isSuperAdmin = Boolean(req.user.isSuperAdmin);
        const isAuthorized = Boolean(req.user.isAdmin || isSuperAdmin);
        const role = isSuperAdmin ? 'superadmin' : (isAuthorized ? 'admin' : 'supporter');

        res.json({
            authorized: isAuthorized,
            email: normalizedEmail,
            role,
            status: role,
            isSuperAdmin
        });
    } catch (e) {
        console.error('[Admin Verify] Error:', e);
        sendServerError(res, e);
    }
});

// Fast check if a user is listed as an Admin or SuperAdmin in Firebase
app.get('/api/auth/admin-check', requireAuth, async (req, res) => {
    try {
        const email = req.user.email;
        const isSuperAdmin = Boolean(req.user.isSuperAdmin);
        const isAdmin = Boolean(req.user.isAdmin || isSuperAdmin);
        res.json({ email, isAdmin, isSuperAdmin });
    } catch (e) {
        console.error('[Admin Check] Error:', e);
        sendServerError(res, e);
    }
});

// Retrieve recent inputs from the whole multi-tenant database (Admin only)
app.get('/api/admin/database-inputs', requireAdmin, async (req, res) => {
    try {
        const { tenant = 'all', collection = 'all', limit = 50 } = req.query;
        const result = await firebaseService.getDatabaseRecentInputs({
            tenant,
            collection,
            limit: Number(limit) || 50
        });
        res.json(result);
    } catch (e) {
        console.error('[Admin DB Inputs] Error:', e);
        sendServerError(res, e);
    }
});

// ==========================================
// SUPPORTER CHAT (Behind Login Panel)
// Compliance: 7-Year Retention, No Uploads, Links Supported
// ==========================================

// Send a chat message (Supporter to SuperAdmin, or SuperAdmin reply)
app.post('/api/chat/send', requireAuth, async (req, res) => {
    try {
        let {
            tenant,
            subject,
            recipientUid,
            recipientEmail,
            recipientName,
            conversationId,
            userMessage,
            message,
            hasUploads
        } = req.body;

        // Strict rejection: uploads are not allowed
        if (hasUploads || req.body.file || req.body.attachment || req.body.files) {
            return res.status(400).json({ error: 'File uploads are not permitted. Only text and web links are allowed.' });
        }

        const msgText = (userMessage || message || '').trim();
        if (!msgText) {
            return res.status(400).json({ error: 'Message cannot be empty.' });
        }

        // Sender identity always comes from the verified ID token
        const senderUid = req.user.uid;
        const senderEmail = req.user.email;
        const senderName = String(req.body.senderName || req.user.name || '').trim().slice(0, 120);
        const senderPhoto = req.user.picture || '';
        const senderRole = req.user.isSuperAdmin ? 'superadmin' : 'supporter';
        const cleanSubject = String(subject || 'Customer Enquiries').trim().slice(0, 200);
        const isDirectToSuperAdmin = !req.user.isSuperAdmin || req.body.directToSuperAdmin === true || (recipientUid === 'superadmin' && !conversationId);

        // Anyone signed in (supporters and site admins alike) messages the SuperAdmin in their own conversation.
        // The two SuperAdmins can reply into any conversation across all AI Foundation apps and databases,
        // or send a direct test message via the Contact Us form.
        let result;
        if (isDirectToSuperAdmin) {
            result = await firebaseService.sendChatMessage({
                senderUid,
                senderEmail,
                senderName,
                senderPhoto,
                senderRole,
                recipientUid: 'superadmin',
                recipientEmail: 'support@aifoundation.net.au',
                recipientName: 'David (Super Admin)',
                subject: cleanSubject,
                conversationId: `conv_${senderUid}`,
                userMessage: msgText,
                tag: 'aifoundation',
                businessId: '#aifoundation',
                businessName: 'AI Foundation',
                source: 'aifoundation'
            });
        } else {
            if (!conversationId && !recipientUid && !recipientEmail) {
                return res.status(400).json({ error: 'A target conversation or recipient is required to send a reply.' });
            }
            result = await replyToConversation({
                tenant: tenant || 'aifoundation',
                conversationId: conversationId || '',
                counterpart: {
                    uid: recipientUid || '',
                    email: recipientEmail || '',
                    name: recipientName || ''
                },
                subject: subject || '',
                text: msgText,
                senderUid,
                senderEmail,
                senderName,
                senderPhoto
            });
        }

        if (!result.success) {
            return res.status(500).json({ error: result.error || 'Failed to record chat message in Firebase.' });
        }

        res.json({
            success: true,
            message: result.message,
            retentionYears: 7,
            retainedUntil: result.message?.retainedUntil
        });
    } catch (e) {
        console.error('[Chat Send] Error:', e);
        sendServerError(res, e);
    }
});

// Retrieve message history for a conversation
app.get('/api/chat/messages', requireAuth, async (req, res) => {
    try {
        const { conversationId, limit = 100 } = req.query;
        const uid = req.user.uid;
        const email = req.user.email;
        // Only the two SuperAdmins read other people's conversations and see tenant tags (Invariant 9.2)
        const isSuperAdmin = req.user.isSuperAdmin;

        // Supporters may only read their own conversation
        const convId = isSuperAdmin ? (conversationId || `conv_${uid}`) : `conv_${uid}`;

        const messages = await firebaseService.getChatMessages(convId, { 
            limit: Number(limit) || 100,
            isSuperAdmin: isSuperAdmin,
            requesterUid: uid,
            requesterEmail: email
        });

        res.json({
            success: true,
            conversationId: convId,
            count: messages.length,
            isSuperAdmin: isSuperAdmin,
            messages: messages,
            retentionPolicy: '7-Year Statutory Record Retention (Corporations Act 2001 & APP 11)'
        });
    } catch (e) {
        console.error('[Chat Messages Fetch] Error:', e);
        sendServerError(res, e);
    }
});

// MESSAGE BOX: every conversation with the SuperAdmin from all tenant apps, each tagged with its tenant
// (message-box.js). SuperAdmin only, because it spans every app's users (data-contracts.md, Invariants 9.1-9.2)
app.get('/api/message-box', requireSuperAdmin, async (req, res) => {
    try {
        const box = await loadMessageBox();
        res.setHeader('Cache-Control', 'private, no-store');
        if (!box) {
            return res.status(503).json({ error: 'The message database could not be reached. Please try again.' });
        }
        res.json(box);
    } catch (e) {
        console.error('[Message Box] Error:', e);
        sendServerError(res, e);
    }
});

// Retrieve list of supporter conversations (Admin / SuperAdmin inbox across all tenants)
app.get('/api/chat/conversations', requireSuperAdmin, async (req, res) => {
    try {
        const conversations = await firebaseService.getChatConversations();
        res.json({
            success: true,
            count: conversations.length,
            conversations: conversations
        });
    } catch (e) {
        console.error('[Chat Conversations Fetch] Error:', e);
        sendServerError(res, e);
    }
});

app.listen(PORT, '0.0.0.0', () => {
    console.log(`AI Foundation website running on http://localhost:${PORT}`);
});