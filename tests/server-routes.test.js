// server.js over HTTP: starts it on a free port and checks Services 2 (pages, redirect, prices API) and that the
// Message Box and chat routes refuse callers without a valid sign-in.
// Usage: npm test. The server runs with the Firebase service account turned off, so Firestore is never touched,
// and nothing is saved (saving needs a real admin sign-in).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { SERVICES, PRICE_GROUPS } = require('../public/service-pricing');

const root = path.join(__dirname, '..');
let server;
let baseUrl;
let serverLog = '';

function freePort() {
    return new Promise((resolve, reject) => {
        const probe = net.createServer();
        probe.once('error', reject);
        probe.listen(0, '127.0.0.1', () => {
            const { port } = probe.address();
            probe.close(() => resolve(port));
        });
    });
}

before(async () => {
    const port = await freePort();
    baseUrl = `http://127.0.0.1:${port}`;
    server = spawn(process.execPath, ['server.js'], {
        cwd: root,
        // Empty credentials turn Firestore off: dotenv never overrides variables that are already set
        env: { ...process.env, PORT: String(port), FIREBASE_CLIENT_EMAIL: '', FIREBASE_PRIVATE_KEY: '', TOKEN_API_ORIGINS: 'https://apps.example.com' },
        stdio: ['ignore', 'pipe', 'pipe']
    });
    server.stderr.on('data', chunk => { serverLog += chunk; });
    await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`Server did not start:\n${serverLog}`)), 20000);
        server.stdout.on('data', chunk => {
            serverLog += chunk;
            if (String(chunk).includes('running on')) {
                clearTimeout(timer);
                resolve();
            }
        });
        server.once('exit', code => {
            clearTimeout(timer);
            reject(new Error(`Server exited with code ${code}:\n${serverLog}`));
        });
    });
});

after(() => {
    if (server) server.kill();
});

const get = (urlPath, options) => fetch(`${baseUrl}${urlPath}`, options);

test('GET /api/services/prices lists every service and is never cached', async () => {
    const res = await get('/api/services/prices');
    assert.equal(res.status, 200);
    assert.match(res.headers.get('cache-control'), /no-store/);
    const body = await res.json();
    assert.equal(body.country, '');
    assert.deepEqual(Object.keys(body.prices), PRICE_GROUPS.map(s => s.id));
    assert.deepEqual(Object.keys(body.prices['ai-agent-hosting']), ['setup']);
    assert.deepEqual(Object.keys(body.prices.tokens), ['perToken']);
    assert.ok('audToUsdRate' in body, 'audToUsdRate field is included');
    assert.ok(!('updatedBy' in body), 'the admin email is never public');
});

test('the visitor country comes from the x-vercel-ip-country header', async () => {
    for (const [header, expected] of [['AU', 'AU'], ['us', 'US'], [' nz ', 'NZ'], ['A1B', ''], ['', '']]) {
        const res = await get('/api/services/prices', { headers: { 'x-vercel-ip-country': header } });
        assert.equal((await res.json()).country, expected, `header ${JSON.stringify(header)}`);
    }
});

test('saving prices needs an admin sign-in', async () => {
    const put = headers => get('/api/services/prices', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify({ prices: { '30-day-roadmap': { price: { usd: 1 } } } })
    });
    assert.equal((await put({})).status, 401);
    assert.equal((await put({ Authorization: 'Bearer not-a-real-token' })).status, 401);
});

test('the membership webhook refuses unsigned or forged events, and verifying pending payments needs a SuperAdmin sign-in', async () => {
    const hook = headers => get('/api/stripe/webhook', { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: '{"type":"invoice.paid"}' });
    assert.equal((await hook({})).status, 400, 'no stripe-signature header');
    assert.equal((await hook({ 'stripe-signature': 't=1,v1=forged' })).status, 400, 'forged signature');
    const verify = headers => get('/api/admin/payments/verify-pending', { method: 'POST', headers });
    assert.equal((await verify({})).status, 401);
    assert.equal((await verify({ Authorization: 'Bearer not-a-real-token' })).status, 401);
});

test('membership and members chat routes need a sign-in (deleting needs an admin)', async () => {
    const forged = { Authorization: 'Bearer not-a-real-token' };
    for (const [method, urlPath] of [
        ['GET', '/api/membership'], ['POST', '/api/membership/checkout'], ['POST', '/api/membership/confirm'],
        ['POST', '/api/membership/portal'], ['GET', '/api/members-chat?topic=jobs'], ['POST', '/api/members-chat'],
        ['DELETE', '/api/members-chat/msg_1794960000000_abcdefgh'],
        ['POST', '/api/membership/redeem-access-code'], ['GET', '/api/members-hub/notes'],
        ['POST', '/api/members-hub/superadmin-brief'], ['DELETE', '/api/members-hub/superadmin-brief/brief_1794960000000_abcdef'],
        ['POST', '/api/members-hub/personal-notes'],
        ['GET', '/api/members-hub/topics-feed'], ['POST', '/api/members-hub/topics-feed'],
        ['POST', '/api/members-hub/topics-feed/topic_1794960000000_abcdef/replies'],
        ['DELETE', '/api/members-hub/topics-feed/topic_1794960000000_abcdef'],
        ['DELETE', '/api/members-hub/match-notifications/mmsg_1794960000000_abcdefgh'],
        ['GET', '/api/members-hub/directory'], ['GET', '/api/members-hub/appointments'], ['POST', '/api/members-hub/appointments'],
        ['POST', '/api/members-hub/messages'], ['GET', '/api/members-hub/threads'],
        ['POST', '/api/members-hub/threads'], ['POST', '/api/members-hub/threads/thread_1794960000000_abcdef/participants'],
        ['GET', '/api/rbac/users'], ['POST', '/api/rbac/role']
    ]) {
        const opts = { method, headers: { 'Content-Type': 'application/json' }, body: method === 'GET' ? undefined : '{}' };
        assert.equal((await get(urlPath, opts)).status, 401, `${method} ${urlPath} without sign-in`);
        assert.equal((await get(urlPath, { ...opts, headers: { ...opts.headers, ...forged } })).status, 401, `${method} ${urlPath} forged`);
    }
});

test('the membership card replaces the donation bar on the home and projects pages', () => {
    for (const page of ['index.html', 'projects.html']) {
        const html = fs.readFileSync(path.join(root, 'public', page), 'utf8');
        assert.doesNotMatch(html, /Support the AI Foundation/, `${page}: donation bar removed`);
        assert.match(html, /id="membershipSection"/, `${page}: membership card`);
        assert.match(html, /AUD \$90<\/strong> per year <span class="membership-gst">\(plus GST\)/, `${page}: price shown ex GST`);
        assert.match(html, /<dialog id="membersChatDialog"/, `${page}: members chat dialog`);
        assert.match(html, /<script src="membership\.js\?v=\d+"><\/script>/, `${page}: membership script`);
        for (const id of ['membership-join-btn', 'membership-chat-btn', 'membership-telegram-link', 'membership-manage-btn', 'members-chat-send', 'members-chat-telegram-link', 'members-chat-search']) {
            assert.match(html, new RegExp(`data-agent-id="${id}" data-testid="${id}"`), `${page}: ${id} has agent/test ids`);
        }
    }
    const clientJs = fs.readFileSync(path.join(root, 'public', 'membership.js'), 'utf8');
    assert.match(clientJs, /\.className\s*=\s*'members-chat-link'/, 'members chat creates safe anchor elements');
    assert.match(clientJs, /\.target\s*=\s*'_blank'/, 'members chat links open in a new tab');
    assert.match(clientJs, /\.rel\s*=\s*'noopener noreferrer'/, 'members chat links set noopener noreferrer');
    assert.doesNotMatch(clientJs, /innerHTML/, 'members chat never renders untrusted HTML');
});

test('membership config is public and the Members Hub UI has access code, notes, calendar and RBAC controls without file uploads', async () => {
    const res = await get('/api/membership/config');
    assert.equal(res.status, 200);
    assert.equal(typeof (await res.json()).accessCodeEnabled, 'boolean');
    for (const page of ['index.html', 'projects.html']) {
        const html = fs.readFileSync(path.join(root, 'public', page), 'utf8');
        for (const id of ['membership-access-code-input', 'membership-code-google-btn', 'members-tab-notes', 'members-tab-topics', 'members-tab-messages', 'msg-setup-meeting-btn', 'msg-add-member-btn', 'appointment-extra-invitees', 'calendar-back-to-msg-btn', 'personal-similar-projects', 'personal-publish-btn', 'personal-confirm-publish-btn', 'members-match-inbox']) {
            assert.match(html, new RegExp(`data-agent-id="${id}"`), `${page}: ${id}`);
        }
        assert.match(html, /id="membersPanelMessages"/, `${page}: separate Messages panel`);
        const navIdxNotes = html.indexOf('id="membersTabNotesBtn"');
        const navIdxTopics = html.indexOf('id="membersTabTopicsBtn"');
        const navIdxMessages = html.indexOf('id="membersTabMessagesBtn"');
        assert.ok(navIdxNotes > 0 && navIdxNotes < navIdxTopics && navIdxTopics < navIdxMessages, `${page}: tab order is Updates -> Topics -> Messages`);
        assert.match(html, /id="membersTabNotesBtn"[^>]*>.*?\bUpdates<\/button>/, `${page}: concise Updates tab label`);
        assert.match(html, /id="membersTabTopicsBtn"[^>]*>.*?\bTopics<\/button>/, `${page}: concise Topics tab label`);
        assert.match(html, /id="membersTabMessagesBtn"[^>]*>.*?\bMessages<\/button>/, `${page}: concise Messages tab label`);
        assert.match(html, /Updates &amp; AI Brief/, `${page}: single Updates & AI Brief box`);
        assert.match(html, /university students and staff/i, `${page}: access code audience stated`);
        const dialog = html.slice(html.indexOf('<dialog id="membersChatDialog"'), html.indexOf('</dialog>', html.indexOf('<dialog id="membersChatDialog"')));
        assert.doesNotMatch(dialog, /type="file"/, `${page}: no file uploads in the Members Hub`);
        assert.doesNotMatch(dialog, /membersTabRbacBtn|membersPanelRbac|members-tab-rbac/, `${page}: RBAC tab removed from Members Hub`);
        assert.doesNotMatch(dialog, /id="superadminBriefCard"/, `${page}: single Updates & AI Brief box (no separate SuperAdmin card)`);
        assert.doesNotMatch(dialog, /personalBriefTitleInput|personal-brief-title-input/, `${page}: AI always creates short title (no manual title input)`);
        assert.doesNotMatch(dialog, /personalSaveNotesBtn|personalSortBriefBtn|personal-save-notes-btn|personal-sort-brief-btn/, `${page}: Save Draft and Preview buttons removed`);
    }
    const clientJs = fs.readFileSync(path.join(root, 'public', 'membership.js'), 'utf8');
    assert.match(clientJs, /topic-row-toggle-btn/);
    assert.match(clientJs, /els\.personalInput\.value\s*=\s*''/);
    assert.match(clientJs, /match-inbox-open-btn/);
    assert.match(clientJs, /confirmSubmit:\s*true/);
    assert.match(clientJs, /match-message-yes-btn/);
    assert.match(clientJs, /Do you wish to message/);
    const styleCss = fs.readFileSync(path.join(root, 'public', 'style.css'), 'utf8');
    assert.match(styleCss, /\.members-hub-nav\s*\{[^}]*overflow:\s*hidden;/, 'Members Hub tab bar fits without scrollbar on Android/iPhone');
    assert.match(styleCss, /\.members-topic-row\s*\{\s*flex:\s*0\s+0\s+auto;/, 'topic rows never squish in flex column');
    assert.match(styleCss, /\.members-topic-row-body\s*\{[^}]*overflow-y:\s*auto;/, 'expanded topic body shows vertical scrollbar when text overflows');
    assert.match(styleCss, /\.members-chat-log\s*\{[^}]*overflow-y:\s*auto;/, 'topics list scrolls vertically');
});

test('extracting metadata needs an admin sign-in', async () => {
    const post = headers => get('/api/extract-metadata', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify({ url: 'https://www.linkedin.com/feed/update/urn:li:share:7520768453159407616/' })
    });
    assert.equal((await post({})).status, 401);
    assert.equal((await post({ Authorization: 'Bearer not-a-real-token' })).status, 401);
});

test('Message Box and chat routes refuse callers without a valid sign-in', async () => {
    const forged = { Authorization: 'Bearer not-a-real-token' };
    for (const [method, urlPath] of [['GET', '/api/message-box'], ['GET', '/api/chat/conversations'], ['GET', '/api/chat/messages'], ['POST', '/api/chat/send']]) {
        const body = method === 'POST' ? JSON.stringify({ userMessage: 'hello' }) : undefined;
        const headers = method === 'POST' ? { 'Content-Type': 'application/json' } : {};
        assert.equal((await get(urlPath, { method, headers, body })).status, 401, `${method} ${urlPath} without sign-in`);
        assert.equal((await get(urlPath, { method, headers: { ...headers, ...forged }, body })).status, 401, `${method} ${urlPath} with a forged token`);
    }
});

test('token routes refuse callers without a valid sign-in, and the exchange rate needs an admin', async () => {
    const forged = { Authorization: 'Bearer not-a-real-token' };
    const routes = [
        ['GET', '/api/tokens'],
        ['POST', '/api/tokens/checkout', { tokens: 10 }],
        ['POST', '/api/tokens/confirm', { sessionId: 'cs_test_a1b2c3' }],
        ['POST', '/api/tokens/spend', { tokens: 10, app: 'lms', reference: 'order-1' }],
        ['GET', '/api/tokens/accounts'],
        ['GET', '/api/tokens/counts'],
        ['POST', '/api/tokens/grant', { uid: 'user123', tokens: 10, requestId: 'req-0001-abcd' }],
        ['GET', '/api/exchange-rates/aud-usd'],
        ['GET', '/api/exchange-rates/usd-aud']
    ];
    for (const [method, urlPath, payload] of routes) {
        const body = payload ? JSON.stringify(payload) : undefined;
        const headers = payload ? { 'Content-Type': 'application/json' } : {};
        assert.equal((await get(urlPath, { method, headers, body })).status, 401, `${method} ${urlPath} without sign-in`);
        assert.equal((await get(urlPath, { method, headers: { ...headers, ...forged }, body })).status, 401, `${method} ${urlPath} with a forged token`);
    }
});

test('other apps listed in TOKEN_API_ORIGINS may call the balance and spend routes from a browser; no other site may', async () => {
    const preflight = (urlPath, origin) => get(urlPath, {
        method: 'OPTIONS',
        headers: { Origin: origin, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'authorization,content-type' }
    });
    for (const urlPath of ['/api/tokens', '/api/tokens/spend']) {
        const allowed = await preflight(urlPath, 'https://apps.example.com');
        assert.equal(allowed.status, 204, urlPath);
        assert.equal(allowed.headers.get('access-control-allow-origin'), 'https://apps.example.com', urlPath);
        assert.match(allowed.headers.get('access-control-allow-headers'), /Authorization/, urlPath);
        assert.equal((await preflight(urlPath, 'https://evil.example.net')).headers.get('access-control-allow-origin'), null, urlPath);
    }
    // SuperAdmin routes are never opened to other sites
    for (const urlPath of ['/api/tokens/grant', '/api/tokens/accounts', '/api/tokens/counts']) {
        assert.equal((await preflight(urlPath, 'https://apps.example.com')).headers.get('access-control-allow-origin'), null, urlPath);
    }
    const res = await get('/api/tokens', { headers: { Origin: 'https://apps.example.com' } });
    assert.equal(res.status, 401);
    assert.equal(res.headers.get('access-control-allow-origin'), 'https://apps.example.com', 'errors are readable by the app too');
});

test('Buy Tokens is in both panels and Token Accounts in the SuperAdmin panel on every page, with the shared price rules loaded', () => {
    for (const file of ['index.html', 'projects.html', 'services.html']) {
        const html = fs.readFileSync(path.join(root, 'public', file), 'utf8');
        assert.match(html, /<div id="admin-buy-tokens" class="admin-tab-content"/, `${file}: Buy Tokens content`);
        assert.match(html, /<div id="admin-token-accounts" class="admin-tab-content"/, `${file}: Token Accounts content`);
        const tokenAccounts = html.slice(html.indexOf('<div id="admin-token-accounts"'), html.indexOf('id="tokenAccountsList"'));
        assert.match(tokenAccounts, />Total Token Count<\/span>\s*<strong id="tokenCountTotal"/, `${file}: Total Token Count in Token Accounts`);
        assert.match(tokenAccounts, />AI Foundation Token Count<\/span>\s*<strong id="tokenCountAifoundation"/, `${file}: AI Foundation Token Count in Token Accounts`);
        const superTabs = html.slice(html.indexOf('id="adminSuperTabs"'), html.indexOf('id="adminSupporterSidebar"'));
        const supporterTabs = html.slice(html.indexOf('id="adminSupporterTabs"'));
        const supporterMenu = supporterTabs.slice(0, supporterTabs.indexOf('</ul>'));
        assert.match(superTabs, /data-target="admin-buy-tokens"/, `${file}: Buy Tokens in the SuperAdmin menu`);
        assert.match(superTabs, /data-target="admin-token-accounts"/, `${file}: Token Accounts in the SuperAdmin menu`);
        assert.match(supporterMenu, /data-target="admin-buy-tokens"/, `${file}: Buy Tokens in the supporter menu`);
        assert.doesNotMatch(supporterMenu, /admin-token-accounts/, `${file}: supporters don't get Token Accounts`);
        assert.match(html, /id="buyTokensAmount" inputmode="numeric" autocomplete="off" value="10"/, `${file}: Buy Tokens starts at 10`);
        assert.match(html, /id="tokenGrantAmount" inputmode="numeric" autocomplete="off" value="10"/, `${file}: adding tokens starts at 10`);
        assert.match(html, /<script src="service-pricing\.js\?v=\d+"><\/script>\s*<script src="app\.js/, `${file}: service-pricing.js before app.js`);
    }
});

test('the admin panel Sign Out asks first, then signs out with the function firebase-client.js really exposes', () => {
    const app = fs.readFileSync(path.join(root, 'public', 'app.js'), 'utf8');
    const client = fs.readFileSync(path.join(root, 'public', 'firebase-client.js'), 'utf8');
    assert.match(app, /panelSignOutBtn\.addEventListener\('click', async \(\) => \{\s*if \(await confirmSignOut\(\)\) await signOutOfSite\(\);/);
    assert.match(app, /Yes, log out/);
    assert.match(app, /No, stay logged in/);
    assert.match(app, /window\.firebaseService\.signOutGoogle\(\)/);
    assert.doesNotMatch(app, /firebaseService\??\.signOut(?!Google)\b/, 'window.firebaseService has signOutGoogle, not signOut');
    assert.match(client, /^\s*signOutGoogle,$/m, 'firebase-client.js exposes signOutGoogle');
});

test('the original Services page addresses open Services 2', async () => {
    for (const urlPath of ['/services', '/services.html', '/Services', '/services/']) {
        const res = await get(urlPath, { redirect: 'manual' });
        assert.equal(res.status, 302, urlPath);
        assert.equal(res.headers.get('location'), '/#services2', urlPath);
    }
});

test('services.html redirects itself too (Vercel serves it without reaching server.js)', () => {
    const html = fs.readFileSync(path.join(root, 'public', 'services.html'), 'utf8');
    assert.match(html, /<script>location\.replace\('\/#services2'\);<\/script>/);
    assert.match(html, /<meta http-equiv="refresh" content="0; url=\/#services2">/);
    assert.match(html, /<div id="section-services" class="content-section"/, 'original content kept');
});

test('home page: Services opens Services 2, the original section is kept, and the admin tab exists', async () => {
    const res = await get('/');
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.match(html, /<li class="sidebar-item" data-target="section-services2">\s*<i class="fa-solid fa-briefcase"><\/i>\s*<span>Services<\/span>/);
    assert.doesNotMatch(html, /data-target="section-services"/, 'nothing opens the original section');
    assert.match(html, /<div id="section-services" class="content-section" style="display: none;/, 'original section kept, hidden');
    assert.match(html, /<div id="section-services2" class="content-section"/);
    for (const service of SERVICES) {
        assert.match(html, new RegExp(`data-service-price="${service.id}"`), service.id);
    }
    for (const title of ['Google AI Strategy &amp; First-Month Plan', 'Regional Education &amp; AI Literacy',
        'AI Tool Selection &amp; Governance Advisory', 'Managed AI Agent Hosting &amp; Maintenance']) {
        assert.ok(html.includes(`<h3 class="service-title">${title}</h3>`), title);
    }
    assert.match(html, /<div id="admin-services-pricing" class="admin-tab-content"/);
    assert.match(html, /<script src="service-pricing\.js\?v=\d+"><\/script>\s*<script src="app\.js/);
});

test('projects page: Services goes to Services 2 and the admin tab exists', async () => {
    const html = await (await get('/projects.html')).text();
    assert.match(html, /onclick="window\.location\.href='index\.html#services2'"/);
    assert.doesNotMatch(html, /services\.html'/);
    assert.match(html, /<div id="admin-services-pricing" class="admin-tab-content"/);
    assert.match(html, /<script src="service-pricing\.js\?v=\d+"><\/script>/);
});

test('service-pricing.js is served to the browser', async () => {
    const res = await get('/service-pricing.js');
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /javascript/);
    assert.match(await res.text(), /root\.ServicePricing = api/);
});

test('public privacy and terms routes serve their pages with hashtag footers', async () => {
    for (const urlPath of ['/privacy', '/privacy.html', '/privacy-policy']) {
        const res = await get(urlPath);
        assert.equal(res.status, 200, urlPath);
        const html = await res.text();
        assert.match(html, /<title>Public Privacy Policy \| AI Foundation Australia<\/title>/);
        assert.match(html, /class="footer-legal-bar"/);
        assert.match(html, /fa-hashtag.*?PrivacyPolicy/);
        assert.match(html, /fa-hashtag.*?TermsOfService/);
    }
    for (const urlPath of ['/terms', '/terms.html', '/terms-of-service']) {
        const res = await get(urlPath);
        assert.equal(res.status, 200, urlPath);
        const html = await res.text();
        assert.match(html, /<title>Applications Terms of Service \| AI Foundation Australia<\/title>/);
        assert.match(html, /class="footer-legal-bar"/);
        assert.match(html, /fa-hashtag.*?TermsOfService/);
        assert.match(html, /fa-hashtag.*?PrivacyPolicy/);
    }
    for (const page of ['index.html', 'projects.html', 'services.html']) {
        const html = fs.readFileSync(path.join(root, 'public', page), 'utf8');
        assert.match(html, /class="footer-legal-row"/, `${page} has footer-legal-row`);
        assert.match(html, /href="privacy\.html".*?PrivacyPolicy/s, `${page} links to privacy.html`);
        assert.match(html, /href="terms\.html".*?TermsOfService/s, `${page} links to terms.html`);
    }
});

test('SEO discovery files and head metadata (keywords, robots, OG, Twitter, JSON-LD) are valid across all pages', async () => {
    const robotsRes = await get('/robots.txt');
    assert.equal(robotsRes.status, 200);
    const robotsTxt = await robotsRes.text();
    assert.match(robotsTxt, /Sitemap: https:\/\/www\.aifoundation\.net\.au\/sitemap\.xml/);

    const sitemapRes = await get('/sitemap.xml');
    assert.equal(sitemapRes.status, 200);
    const sitemapXml = await sitemapRes.text();
    assert.match(sitemapXml, /<urlset xmlns="http:\/\/www\.sitemaps\.org\/schemas\/sitemap\/0\.9">/);
    assert.match(sitemapXml, /<loc>https:\/\/www\.aifoundation\.net\.au\/<\/loc>/);

    const manifestRes = await get('/site.webmanifest');
    assert.equal(manifestRes.status, 200);
    const manifest = JSON.parse(await manifestRes.text());
    assert.equal(manifest.name, 'AI Foundation Australia');
    assert.ok(Array.isArray(manifest.icons) && manifest.icons.length > 0);

    for (const page of ['index.html', 'projects.html', 'services.html', 'privacy.html', 'terms.html']) {
        const html = fs.readFileSync(path.join(root, 'public', page), 'utf8');
        assert.match(html, /<title>.+?<\/title>/, `${page}: title`);
        assert.match(html, /<meta name="description" content=".+?">/, `${page}: description`);
        assert.match(html, /<meta name="keywords" content=".+?">/, `${page}: keywords`);
        assert.match(html, /<meta name="robots" content=".+?">/, `${page}: robots`);
        assert.match(html, /<link rel="canonical" href="https:\/\/www\.aifoundation\.net\.au\/.*?">/, `${page}: canonical`);
        assert.match(html, /<meta property="og:site_name" content="AI Foundation Australia">/, `${page}: og:site_name`);
        assert.match(html, /<meta property="og:locale" content="en_AU">/, `${page}: og:locale`);
        assert.match(html, /<meta name="twitter:card" content="summary_large_image">/, `${page}: twitter:card`);
        assert.match(html, /<script type="application\/ld\+json">\s*([\s\S]*?)\s*<\/script>/);
        const ldMatch = html.match(/<script type="application\/ld\+json">\s*([\s\S]*?)\s*<\/script>/);
        assert.ok(ldMatch, `${page}: JSON-LD script block`);
        const parsedLd = JSON.parse(ldMatch[1]);
        assert.equal(parsedLd['@context'], 'https://schema.org', `${page}: Schema.org context`);
    }
});

test('Strategy Plan routes require auth/SuperAdmin, reject file uploads, and isolate SuperAdmin brief tabs', async () => {
    const forged = { Authorization: 'Bearer not-a-real-token' };
    const protectedRoutes = [
        ['GET', '/api/strategy-plan/session'],
        ['POST', '/api/strategy-plan/checkout', { returnPath: '/' }],
        ['POST', '/api/strategy-plan/confirm', { sessionId: 'cs_test_a1b2c3' }],
        ['POST', '/api/strategy-plan/message', { sessionId: 'strat_cs_test_a1b2c3', message: 'hi' }],
        ['GET', '/api/strategy-plan/superadmin/briefs'],
        ['POST', '/api/strategy-plan/superadmin/briefs/brief_123456/read'],
        ['DELETE', '/api/strategy-plan/superadmin/briefs/brief_123456', { confirmDelete: true }]
    ];
    for (const [method, urlPath, payload] of protectedRoutes) {
        const body = payload ? JSON.stringify(payload) : undefined;
        const headers = payload ? { 'Content-Type': 'application/json' } : {};
        assert.equal((await get(urlPath, { method, headers, body })).status, 401, `${method} ${urlPath} without sign-in`);
        assert.equal((await get(urlPath, { method, headers: { ...headers, ...forged }, body })).status, 401, `${method} ${urlPath} with forged token`);
    }

    const indexHtml = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8');
    const modalBlock = indexHtml.slice(
        indexHtml.indexOf('id="strategyPlanModal"'),
        indexHtml.indexOf('<!-- Firebase SDK & Client Integration -->')
    );
    assert.doesNotMatch(modalBlock, /type=["']file["']/i, '#strategyPlanModal must never include file upload inputs');
    assert.match(modalBlock, /data-agent-id="strategy-chat-input"/);
    assert.match(modalBlock, /data-testid="strategy-download-txt-btn"/);

    for (const page of ['index.html', 'projects.html', 'services.html']) {
        const html = fs.readFileSync(path.join(root, 'public', page), 'utf8');
        const superTabs = html.slice(html.indexOf('id="adminSuperTabs"'), html.indexOf('id="adminSupporterSidebar"'));
        const supporterTabs = html.slice(html.indexOf('id="adminSupporterTabs"'));
        const supporterMenu = supporterTabs.slice(0, supporterTabs.indexOf('</ul>'));
        assert.match(superTabs, /data-target="admin-strategy-briefs"/, `${page}: Strategy Briefs in SuperAdmin menu`);
        assert.doesNotMatch(supporterMenu, /admin-strategy-briefs/, `${page}: Supporters cannot access Strategy Briefs`);
        assert.match(html, /id="confirmDeleteStrategyBriefBtn"/, `${page}: 2-step confirm delete button exists`);
    }
});

test('Regional Education routes require auth/SuperAdmin, forbid client file inputs, and restrict Studio tab to SuperAdmin', async () => {
    const forged = { Authorization: 'Bearer not-a-real-token' };
    const protectedRoutes = [
        ['GET', '/api/regional-edu/session'],
        ['POST', '/api/regional-edu/checkout', { returnPath: '/' }],
        ['POST', '/api/regional-edu/confirm', { sessionId: 'cs_test_regedu_a1b2c3' }],
        ['POST', '/api/regional-edu/message', { sessionId: 'regedu_cs_test_a1b2c3', message: 'hi' }],
        ['GET', '/api/regional-edu/superadmin/reviews'],
        ['POST', '/api/regional-edu/superadmin/reviews/rev_123456/read'],
        ['PUT', '/api/regional-edu/superadmin/reviews/rev_123456/draft', { improvedTxtContent: 'Updated plain text advisory draft lines for learners.' }],
        ['POST', '/api/regional-edu/superadmin/reviews/rev_123456/approve', { improvedTxtContent: 'Final Specialist-Reviewed Regional Education AI Advisory Plan for regional schools and communities.', confirmApprove: true }],
        ['DELETE', '/api/regional-edu/superadmin/reviews/rev_123456', { confirmDelete: true }]
    ];
    for (const [method, urlPath, payload] of protectedRoutes) {
        const body = payload ? JSON.stringify(payload) : undefined;
        const headers = payload ? { 'Content-Type': 'application/json' } : {};
        assert.equal((await get(urlPath, { method, headers, body })).status, 401, `${method} ${urlPath} without sign-in`);
        assert.equal((await get(urlPath, { method, headers: { ...headers, ...forged }, body })).status, 401, `${method} ${urlPath} with forged token`);
    }

    const indexHtml = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8');
    const modalBlock = indexHtml.slice(
        indexHtml.indexOf('id="regionalEduModal"'),
        indexHtml.indexOf('<!-- Firebase SDK & Client Integration -->')
    );
    assert.doesNotMatch(modalBlock, /type=["']file["']/i, '#regionalEduModal must never include client file upload inputs');
    assert.match(modalBlock, /id="regEduLandingOverview"/, '#regionalEduModal wraps landing cards for zero-scrollbar responsive stages');
    assert.match(modalBlock, /data-agent-id="reg-edu-answer-input"/);
    assert.match(modalBlock, /data-testid="reg-edu-download-final-btn"/);
    assert.match(indexHtml, /id="openRegionalEduModalBtn"/);

    const styleCss = fs.readFileSync(path.join(root, 'public', 'style.css'), 'utf8');
    assert.match(styleCss, /\.modal\.reg-edu-modal-backdrop[\s\S]*?height:\s*100dvh/, 'Regional Edu backdrop uses dynamic viewport height');
    assert.match(styleCss, /\.modal-content\.reg-edu-modal-content[\s\S]*?scrollbar-width:\s*none/, 'Regional Edu modal hides scrollbars cleanly');
    assert.match(styleCss, /\.reg-edu-modal-backdrop\[data-stage="chat"\]/, 'Responsive zero-scrollbar stage collapse applies across advisory modals');

    for (const page of ['index.html', 'projects.html', 'services.html']) {
        const html = fs.readFileSync(path.join(root, 'public', page), 'utf8');
        const superTabs = html.slice(html.indexOf('id="adminSuperTabs"'), html.indexOf('id="adminSupporterSidebar"'));
        const supporterTabs = html.slice(html.indexOf('id="adminSupporterTabs"'));
        const supporterMenu = supporterTabs.slice(0, supporterTabs.indexOf('</ul>'));
        assert.match(superTabs, /data-target="admin-regional-edu-studio"/, `${page}: Regional Edu Studio in SuperAdmin menu`);
        assert.doesNotMatch(supporterMenu, /admin-regional-edu-studio/, `${page}: Supporters cannot access Regional Edu Studio`);
        assert.match(html, /id="regEduConfirmDeleteBtn"/, `${page}: 2-step confirm delete button exists`);
        assert.match(html, /id="regEduLocalFileInput"/, `${page}: SuperAdmin-only local TXT FileReader input exists`);
    }
});

test('Tool Governance and Managed Agent routes require auth/SuperAdmin, forbid client uploads, and isolate Studio tabs', async () => {
    const forged = { Authorization: 'Bearer not-a-real-token' };
    const endpoints = [
        ['GET', '/api/tool-governance/session'],
        ['POST', '/api/tool-governance/checkout', { returnPath: '/' }],
        ['POST', '/api/tool-governance/confirm', { sessionId: 'cs_test_toolgov_a1b2c3' }],
        ['POST', '/api/tool-governance/message', { sessionId: 'toolgov_cs_test_a1b2c3', message: 'clinic scoping' }],
        ['GET', '/api/tool-governance/superadmin/reviews'],
        ['POST', '/api/tool-governance/superadmin/reviews/tgrev_123456/read'],
        ['PUT', '/api/tool-governance/superadmin/reviews/tgrev_123456/draft', { improvedTxtContent: 'Updated vetted tool compliance draft for clinicians.' }],
        ['POST', '/api/tool-governance/superadmin/reviews/tgrev_123456/approve', { improvedTxtContent: 'Final Vetted AI Tool Selection & Governance Advisory Plan approved for procurement.', confirmApprove: true }],
        ['DELETE', '/api/tool-governance/superadmin/reviews/tgrev_123456', { confirmDelete: true }],
        ['GET', '/api/managed-agent/session'],
        ['POST', '/api/managed-agent/checkout', { returnPath: '/' }],
        ['POST', '/api/managed-agent/confirm', { sessionId: 'cs_test_mgagent_a1b2c3' }],
        ['POST', '/api/managed-agent/message', { sessionId: 'mgagent_cs_test_a1b2c3', message: 'ops workflow' }],
        ['GET', '/api/managed-agent/superadmin/reviews'],
        ['POST', '/api/managed-agent/superadmin/reviews/marev_123456/read'],
        ['PUT', '/api/managed-agent/superadmin/reviews/marev_123456/draft', { improvedTxtContent: 'Updated zero-downtime agent hosting draft blueprint text.' }],
        ['POST', '/api/managed-agent/superadmin/reviews/marev_123456/approve', { improvedTxtContent: 'Final Reviewed Managed AI Agent Hosting & Maintenance Advisory Plan approved.', confirmApprove: true }],
        ['DELETE', '/api/managed-agent/superadmin/reviews/marev_123456', { confirmDelete: true }]
    ];

    for (const [method, urlPath, payload] of endpoints) {
        const body = payload ? JSON.stringify(payload) : undefined;
        const headers = payload ? { 'Content-Type': 'application/json' } : {};
        assert.equal((await get(urlPath, { method, headers, body })).status, 401, `${method} ${urlPath} without sign-in`);
        assert.equal((await get(urlPath, { method, headers: { ...headers, ...forged }, body })).status, 401, `${method} ${urlPath} with forged token`);
    }

    const indexHtml = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8');
    assert.match(indexHtml, /id="openToolGovernanceModalBtn"/);
    assert.match(indexHtml, /id="openManagedAgentModalBtn"/);

    const toolGovSlice = indexHtml.slice(
        indexHtml.indexOf('id="toolGovernanceModal"'),
        indexHtml.indexOf('id="managedAgentModal"')
    );
    assert.doesNotMatch(toolGovSlice, /type=["']file["']/i, '#toolGovernanceModal must never include client file uploads');
    assert.match(toolGovSlice, /data-agent-id="tool-gov-answer-input"/);
    assert.match(toolGovSlice, /data-testid="tool-gov-download-final-btn"/);

    const mgAgentSlice = indexHtml.slice(
        indexHtml.indexOf('id="managedAgentModal"'),
        indexHtml.indexOf('<!-- Firebase SDK & Client Integration -->')
    );
    assert.doesNotMatch(mgAgentSlice, /type=["']file["']/i, '#managedAgentModal must never include client file uploads');
    assert.match(mgAgentSlice, /data-agent-id="mg-agent-answer-input"/);
    assert.match(mgAgentSlice, /data-testid="mg-agent-download-final-btn"/);

    for (const page of ['index.html', 'projects.html', 'services.html']) {
        const html = fs.readFileSync(path.join(root, 'public', page), 'utf8');
        const superTabs = html.slice(html.indexOf('id="adminSuperTabs"'), html.indexOf('id="adminSupporterSidebar"'));
        const supporterTabs = html.slice(html.indexOf('id="adminSupporterTabs"'));
        const supporterMenu = supporterTabs.slice(0, supporterTabs.indexOf('</ul>'));
        assert.match(superTabs, /data-target="admin-tool-governance-studio"/, `${page}: Tool Governance Studio in SuperAdmin menu`);
        assert.match(superTabs, /data-target="admin-managed-agent-studio"/, `${page}: Managed Agent Studio in SuperAdmin menu`);
        assert.doesNotMatch(supporterMenu, /admin-tool-governance-studio|admin-managed-agent-studio/, `${page}: Supporters cannot access Studios`);
        assert.match(html, /id="toolGovConfirmDeleteBtn"/);
        assert.match(html, /id="mgAgentConfirmDeleteBtn"/);
        assert.match(html, /id="toolGovLocalFileInput"/);
        assert.match(html, /id="mgAgentLocalFileInput"/);
    }
});

test('Contact Us shows Sign In to talk to David, opens chat directly, and connects to Message Box as Customer Enquiries', () => {
    const indexHtml = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8');
    const servicesHtml = fs.readFileSync(path.join(root, 'public', 'services.html'), 'utf8');
    const appJs = fs.readFileSync(path.join(root, 'public', 'app.js'), 'utf8');
    const serverJs = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
    const firebaseSvc = fs.readFileSync(path.join(root, 'firebase-service.js'), 'utf8');

    const contactSlice = indexHtml.slice(indexHtml.indexOf('id="contactCard"'), indexHtml.indexOf('id="section-messages"'));
    assert.match(contactSlice, /Sign In to talk to David/);
    assert.match(contactSlice, /id="contactGoogleSignInBtn"/);
    assert.match(contactSlice, /id="contactChatPanel"/);
    assert.match(contactSlice, /id="contactChatForm"/);
    assert.match(contactSlice, /Customer Enquiries/);
    assert.doesNotMatch(contactSlice, /Send via Email Client|mailto:/i, 'Contact card never uses email client');

    for (const [label, html] of [['index.html', indexHtml], ['services.html', servicesHtml]]) {
        assert.doesNotMatch(html, /mailto:support@aifoundation\.net\.au\?subject=/i, `${label}: service enquiry links use Contact Us instead of mailto`);
    }

    assert.doesNotMatch(appJs, /mailto:support@aifoundation\.net\.au/i, 'app.js never opens mailto:support@aifoundation.net.au');
    assert.match(appJs, /tenantDisplayLabel/);
    assert.match(appJs, /Customer Enquiries/);
    assert.match(appJs, /function syncContactChatAuthState\s*\(/);
    assert.match(appJs, /if \(targetId === 'section-david' && typeof syncContactChatAuthState === 'function'\)/);
    assert.match(appJs, /signInPrompt\.hidden = true;\s*signInPrompt\.style\.display = 'none';\s*chatPanel\.hidden = false;/);
    const firebaseClientJs = fs.readFileSync(path.join(root, 'public', 'firebase-client.js'), 'utf8');
    assert.match(firebaseClientJs, /Active session detected:.*\r?\n\s*window\.dispatchEvent\(new CustomEvent\('firebaseAuthChanged'/);
    assert.match(appJs, /directToSuperAdmin:\s*true/);
    assert.match(serverJs, /isDirectToSuperAdmin/);
    assert.match(firebaseSvc, /Customer Enquiries/);
});

test('Users, Roles & Permissions (RBAC) tab is SuperAdmin-only on every page with automation bindings and concierge', () => {
    const requiredIds = [
        'superadmin-users-roles-tab',
        'superadmin-users-roles-mobile-tab',
        'menu-users-roles-btn',
        'overview-users-roles-card',
        'rbac-refresh-btn',
        'rbac-users-search',
        'rbac-filter-all',
        'rbac-filter-superadmin',
        'rbac-filter-admin',
        'rbac-filter-supporter',
        'rbac-users-list',
        'rbac-role-select',
        'rbac-stage-role-btn',
        'rbac-confirm-apply-btn',
        'rbac-confirm-cancel-btn',
        'rbac-audit-list',
        'rbac-concierge-input',
        'rbac-concierge-run-btn'
    ];
    for (const page of ['index.html', 'projects.html', 'services.html']) {
        const html = fs.readFileSync(path.join(root, 'public', page), 'utf8');
        const superTabs = html.slice(html.indexOf('id="adminSuperTabs"'), html.indexOf('id="adminSupporterSidebar"'));
        const supporterTabs = html.slice(html.indexOf('id="adminSupporterTabs"'));
        const supporterMenu = supporterTabs.slice(0, supporterTabs.indexOf('</ul>'));
        assert.match(superTabs, /data-target="admin-users-roles"/, `${page}: Users, Roles & Permissions in SuperAdmin menu`);
        assert.doesNotMatch(supporterMenu, /admin-users-roles/, `${page}: Supporters cannot access Users, Roles & Permissions`);
        assert.match(html, /<option value="admin-users-roles">Users, Roles &amp; Permissions<\/option>/, `${page}: mobile select option`);
        assert.match(html, /data-jump="admin-users-roles"/, `${page}: overview card jump`);
        assert.match(html, /<div id="admin-users-roles" class="admin-tab-content"/, `${page}: RBAC tab pane`);
        for (const id of requiredIds) {
            assert.match(html, new RegExp(`data-agent-id="${id}"`), `${page}: data-agent-id="${id}"`);
        }
    }
    const appJs = fs.readFileSync(path.join(root, 'public', 'app.js'), 'utf8');
    assert.match(appJs, /id:\s*'admin-users-roles'/);
    assert.match(appJs, /\/api\/rbac\/users/);
    assert.match(appJs, /\/api\/rbac\/role/);
    assert.match(appJs, /confirmRoleChange:\s*true/);
    assert.match(appJs, /'x-idempotency-key':\s*rbacIdempotencyKey/);
    assert.match(appJs, /window\.AiFoundationRbacConcierge\s*=/);
    const rules = fs.readFileSync(path.join(root, 'firestore.rules'), 'utf8');
    assert.match(rules, /'aifoundationRole'/);
    assert.match(rules, /'registeredApps'/);
});

test('RBAC Review Role Change flow preserves draft role selection, hints when unchanged, stages, and confirms update', async () => {
    const vm = require('node:vm');
    const appJs = fs.readFileSync(path.join(root, 'public', 'app.js'), 'utf8');
    const startIdx = appJs.indexOf('const DEFAULT_RBAC_ROLE_DEFINITIONS = {');
    const endIdx = appJs.indexOf('// Firestore & Fallback Content Helpers');
    assert.ok(startIdx > 0 && endIdx > startIdx, 'RBAC block boundaries found in app.js');
    const rbacSlice = appJs.slice(startIdx, endIdx);

    const makeEl = (id) => {
        const listeners = {};
        return {
            id,
            value: '',
            textContent: '',
            innerHTML: '',
            className: '',
            hidden: false,
            disabled: false,
            dataset: {},
            style: {},
            focused: false,
            classList: {
                _set: new Set(),
                toggle(cls, on) { if (on) this._set.add(cls); else this._set.delete(cls); },
                add(cls) { this._set.add(cls); },
                remove(cls) { this._set.delete(cls); }
            },
            addEventListener(type, fn) { (listeners[type] ||= []).push(fn); },
            dispatch(type, event = {}) {
                return Promise.all((listeners[type] || []).map(fn => fn({ target: this, preventDefault() {}, ...event })));
            },
            setAttribute() {},
            removeAttribute(attr) { if (attr === 'hidden') this.hidden = false; },
            focus() { this.focused = true; },
            scrollIntoView() {}
        };
    };

    const ids = [
        'refreshRbacUsersBtn', 'rbacCountTotal', 'rbacCountSuperadmin', 'rbacCountAdmin', 'rbacCountSupporter',
        'rbacConciergeInput', 'rbacConciergeRunBtn', 'rbacConciergeOutput', 'rbacPermissionsMatrix',
        'rbacUsersSearch', 'rbacUsersList', 'rbacEditorPanel', 'rbacSelectedName', 'rbacSelectedCurrentBadge',
        'rbacSelectedEmail', 'rbacSelectedUid', 'rbacSelectedMeta', 'rbacFoundingLockNotice',
        'rbacRoleSelect', 'rbacRolePermissionsPreview', 'rbacStageRoleBtn', 'rbacEditorHint',
        'rbacConfirmBar', 'rbacConfirmText', 'rbacConfirmApplyBtn', 'rbacConfirmCancelBtn',
        'rbacStatusMsg', 'rbacAuditList'
    ];
    const els = new Map(ids.map(id => [id, makeEl(id)]));
    els.get('rbacEditorPanel').hidden = true;
    els.get('rbacConfirmBar').hidden = true;

    const filterBtns = ['all', 'superadmin', 'admin', 'supporter'].map(role => {
        const btn = makeEl(`rbacFilter_${role}`);
        btn.dataset.roleFilter = role;
        return btn;
    });

    const requests = [];
    const supporterUser = {
        uid: 'supporter_1',
        email: 'sam@example.com',
        displayName: 'Sam Supporter',
        role: 'supporter',
        classification: 'Supporter',
        isSuperAdmin: false,
        isFoundingSuperAdmin: false
    };

    const context = {
        document: {
            getElementById: (id) => els.get(id) || null,
            querySelectorAll: (sel) => sel.includes('rbac-filter-btn') ? filterBtns : []
        },
        window: {},
        escapeHtml: (s) => String(s ?? ''),
        fetch: async (url, options = {}) => {
            requests.push({ url, options });
            if (url === '/api/rbac/users') {
                return { ok: true, status: 200, json: async () => ({ users: [supporterUser], auditLogs: [] }) };
            }
            if (url === '/api/rbac/role' && options.method === 'POST') {
                const body = JSON.parse(options.body);
                return {
                    ok: true,
                    status: 200,
                    json: async () => ({
                        success: true,
                        user: { ...supporterUser, role: body.role, classification: 'Admin' },
                        auditEntry: { id: 'aud_1', actorEmail: 'owner@example.com', targetUid: body.targetUid, targetEmail: supporterUser.email, previousRole: 'supporter', newRole: body.role, createdAt: '2026-12-30T00:00:00.000Z' }
                    })
                };
            }
            throw new Error(`Unexpected fetch: ${url}`);
        },
        setTimeout,
        console,
        Date,
        Math,
        Array,
        Object,
        String,
        Number,
        Boolean,
        JSON,
        Promise
    };

    vm.runInNewContext(`${rbacSlice}\nwindow.__loadRbac = loadRbacUsersAndRoles;`, context);
    await context.window.__loadRbac();

    // 1. Select the supporter row
    await els.get('rbacUsersList').dispatch('click', {
        target: { closest: (sel) => sel === '.rbac-user-row' ? { dataset: { uid: 'supporter_1' } } : null }
    });
    assert.equal(els.get('rbacEditorPanel').hidden, false);
    assert.equal(els.get('rbacRoleSelect').value, 'supporter');
    assert.equal(els.get('rbacStageRoleBtn').disabled, false);

    // 2. Clicking "Review Role Change" before picking a different role shows a helpful hint
    await els.get('rbacStageRoleBtn').dispatch('click');
    assert.equal(els.get('rbacConfirmBar').hidden, true);
    assert.match(els.get('rbacEditorHint').textContent, /Choose a different role/i);

    // 3. Changing dropdown to 'admin' keeps 'admin' selected (regression check)
    els.get('rbacRoleSelect').value = 'admin';
    await els.get('rbacRoleSelect').dispatch('change');
    assert.equal(els.get('rbacRoleSelect').value, 'admin');
    assert.equal(els.get('rbacStageRoleBtn').disabled, false);

    // 4. Clicking "Review Role Change" opens the confirm bar
    await els.get('rbacStageRoleBtn').dispatch('click');
    assert.equal(els.get('rbacConfirmBar').hidden, false);
    assert.match(els.get('rbacConfirmText').textContent, /Supporter → Administrator/);

    // 5. Clicking "Confirm Role Update" posts confirmRoleChange: true and closes confirm bar
    await els.get('rbacConfirmApplyBtn').dispatch('click');
    const post = requests.find(r => r.url === '/api/rbac/role');
    assert.ok(post, 'POST /api/rbac/role called');
    assert.deepEqual(JSON.parse(post.options.body), { targetUid: 'supporter_1', role: 'admin', confirmRoleChange: true });
    assert.ok(post.options.headers['x-idempotency-key']);
    assert.equal(els.get('rbacConfirmBar').hidden, true);
    assert.equal(context.window.AiFoundationRbacConcierge.listLoadedUsers()[0].role, 'admin');
});
