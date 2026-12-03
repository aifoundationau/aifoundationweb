// Members Hub (membership.js) and RBAC (rbac.js) tests: university access code, SuperAdmin AI brief,
// Personal Information Box, calendar appointments, URL-only member messaging and role powers.
// Fake Firebase and Stripe only: no real payments, Firestore calls or AI calls.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
    MEMBERS_COLLECTION, BRIEFS_COLLECTION, NOTES_COLLECTION, APPOINTMENTS_COLLECTION, MEMBER_MESSAGES_COLLECTION,
    isAccessCodeEnabled, isActiveRecord, redactSecrets, extractUrls, createMembershipService
} = require('../membership');
const { AUDIT_COLLECTION, createRbacService } = require('../rbac');

const NOW = Date.parse('2026-12-03T00:00:00Z');
const CODE = 'UNI-2026-Secret';
const ENV = { SPECIAL_ACCESS_CODE: CODE, TELEGRAM_INVITE_URL: 'https://t.me/+AbCdEf123' };
const student = { uid: 'student_001', email: 's@uni.edu.au', name: 'Sam', isAdmin: false, isSuperAdmin: false };
const peer = { uid: 'peer_user_002', email: 'p@uni.edu.au', name: 'Pat', isAdmin: false, isSuperAdmin: false };
const outsider = { uid: 'outsider_003', email: 'o@example.com', name: 'Olly', isAdmin: false, isSuperAdmin: false };
const superadmin = { uid: 'super_admin_9', email: 'boss@example.com', name: 'David', isAdmin: true, isSuperAdmin: true };

function fakeFirebase() {
    const cols = new Map();
    const col = (name) => { if (!cols.has(name)) cols.set(name, new Map()); return cols.get(name); };
    return {
        cols,
        SUPERADMIN_EMAILS: ['founder@example.com'],
        isFoundingSuperAdminUser: (uid, email) => uid === 'founder_uid_1' || email === 'founder@example.com',
        async readDocument(c, id) { return { ok: true, data: col(c).get(id) || null }; },
        async getDocument(c, id) { return col(c).get(id) || null; },
        async writeDocument(c, id, data) { col(c).set(id, { ...(col(c).get(id) || {}), ...JSON.parse(JSON.stringify(data)) }); return { success: true }; },
        async listDocuments(c) { return [...col(c).entries()].map(([id, fields]) => ({ id, fields })); },
        async queryDocuments(c, { where }) {
            return [...col(c).entries()].filter(([, f]) => where.every(w => f[w.field] === w.value)).map(([id, fields]) => ({ id, fields }));
        },
        async deleteDocument(c, id) { col(c).delete(id); return { success: true }; }
    };
}

function service({ env = ENV, aiClient = null, firebase = fakeFirebase() } = {}) {
    let t = NOW;
    const checkoutCalls = [];
    const stripe = { checkout: { sessions: { async create(p) { checkoutCalls.push(p); return { url: 'https://checkout.stripe.com/x' }; } } } };
    const svc = createMembershipService({ firebase, getStripe: () => stripe, env, now: () => t, aiClient });
    return { svc, firebase, checkoutCalls, advance: (ms) => { t += ms; } };
}

async function withMembers(svc) {
    await svc.redeemAccessCode({ user: student, body: { accessCode: CODE } });
    await svc.redeemAccessCode({ user: peer, body: { accessCode: CODE } });
}

// ---- University access code ----
test('access code: enabled only when SPECIAL_ACCESS_CODE is set; verify accepts the right code', () => {
    assert.equal(isAccessCodeEnabled({}), false);
    assert.equal(isAccessCodeEnabled(ENV), true);
    const { svc } = service();
    assert.equal(svc.checkAccessCode({ rateKey: 'ip1', body: { accessCode: CODE } }).valid, true);
    assert.throws(() => svc.checkAccessCode({ rateKey: 'ip1', body: { accessCode: 'wrong' } }), e => e.statusCode === 403 && /university students and staff/.test(e.message));
    assert.throws(() => svc.checkAccessCode({ rateKey: 'ip1', body: { accessCode: CODE, extra: 1 } }), e => e.statusCode === 400);
});

test('access code: unset code answers 503 and five failures lock the caller out with 429', () => {
    assert.throws(() => service({ env: {} }).svc.checkAccessCode({ body: { accessCode: CODE } }), e => e.statusCode === 503);
    const { svc } = service();
    for (let i = 0; i < 5; i++) assert.throws(() => svc.checkAccessCode({ rateKey: 'ip2', body: { accessCode: 'nope' } }), e => e.statusCode === 403);
    assert.throws(() => svc.checkAccessCode({ rateKey: 'ip2', body: { accessCode: CODE } }), e => e.statusCode === 429);
});

test('access code: redeeming activates membership with no Stripe checkout, and the portal explains there is no billing', async () => {
    const { svc, firebase, checkoutCalls } = service();
    const status = await svc.redeemAccessCode({ user: student, body: { accessCode: CODE } });
    assert.equal(status.isMember, true);
    assert.equal(status.status, 'access_code');
    assert.equal(status.accessGrantType, 'university_student_staff');
    assert.equal(checkoutCalls.length, 0, 'Stripe is never called');
    const rec = firebase.cols.get(MEMBERS_COLLECTION).get(student.uid);
    assert.equal(rec.tag, 'aifoundation');
    assert.equal(isActiveRecord(rec, NOW), true);
    await assert.rejects(svc.createPortal({ uid: student.uid, origin: 'https://x' }), e => e.statusCode === 404 && /University access/.test(e.message));
    await assert.rejects(svc.redeemAccessCode({ user: outsider, body: { accessCode: 'bad' } }), e => e.statusCode === 403);
});

// ---- SuperAdmin brief & Personal Information Box ----
test('AI brief: only SuperAdmins save it; secrets are redacted; deterministic fallback without AI', async () => {
    const { svc, firebase } = service();
    await withMembers(svc);
    await assert.rejects(svc.saveSuperAdminBrief(student, { rawNotes: 'hello' }), e => e.statusCode === 403);
    const res = await svc.saveSuperAdminBrief(superadmin, { rawNotes: 'Launch day Friday\nTODO call the uni https://uni.edu.au\napi_key=abcd1234secret' });
    assert.equal(res.hadSecrets, true);
    assert.equal(res.superadminBrief.modelUsed, 'deterministic-fallback');
    assert.match(res.superadminBrief.sortedBrief, /SUMMARY & ANNOUNCEMENTS/);
    assert.match(res.superadminBrief.sortedBrief, /https:\/\/uni\.edu\.au/);
    const stored = firebase.cols.get(BRIEFS_COLLECTION).get('superadmin_global');
    assert.doesNotMatch(JSON.stringify(stored), /abcd1234secret/);
    const seen = await svc.getNotesAndBriefs(student);
    assert.match(seen.superadminBrief.sortedBrief, /Launch day Friday/);
    assert.equal('rawNotes' in seen.superadminBrief, false, 'members see the brief, not the raw notes');
});

test('AI brief: uses the injected @google/genai interactions client and strips markdown', async () => {
    const calls = [];
    const aiClient = { interactions: { async create(p) { calls.push(p); return { output_text: '**SUMMARY & ANNOUNCEMENTS**\n- Sorted by AI' }; } } };
    const { svc } = service({ aiClient });
    const res = await svc.saveSuperAdminBrief(superadmin, { rawNotes: 'random note' });
    assert.equal(calls[0].model, 'gemini-3.5-flash-lite');
    assert.equal(res.superadminBrief.modelUsed, 'gemini-3.5-flash-lite');
    assert.doesNotMatch(res.superadminBrief.sortedBrief, /\*\*/);
    assert.match(res.superadminBrief.sortedBrief, /Sorted by AI/);
});

test('Personal Information Box: private per user, members only, clearing needs confirmDelete', async () => {
    const { svc, firebase } = service();
    await withMembers(svc);
    await assert.rejects(svc.savePersonalBox(outsider, { rawNotes: 'x' }), e => e.statusCode === 403);
    await svc.savePersonalBox(student, { rawNotes: 'My thesis on AI ethics' });
    assert.equal((await svc.getNotesAndBriefs(peer)).personalBox.rawNotes, '', 'peer cannot see student notes');
    assert.match((await svc.getNotesAndBriefs(student)).personalBox.sortedBrief, /PROFILE & FOCUS/);
    await assert.rejects(svc.savePersonalBox(student, { rawNotes: 'x', file: 'thesis.pdf' }), e => e.statusCode === 400);
    await assert.rejects(svc.clearPersonalBox(student, {}), e => e.statusCode === 400);
    assert.deepEqual(await svc.clearPersonalBox(student, { confirmDelete: true }), { cleared: true });
    assert.equal(firebase.cols.get(NOTES_COLLECTION).has(student.uid), false);
});

test('redactSecrets and extractUrls', () => {
    assert.equal(redactSecrets('key AIza' + 'A'.repeat(30)).hadSecrets, true);
    assert.deepEqual(extractUrls('see www.example.com and https://a.b/c. javascript:alert(1)'), ['https://www.example.com/', 'https://a.b/c']);
});

// ---- Calendar & URL-only messaging ----
test('calendar: members book, invitee accepts, URLs validated, organizer deletes after confirm', async () => {
    const { svc, firebase } = service();
    firebase.cols.set('users', new Map([
        [student.uid, { displayName: 'Sam', email: student.email }],
        [peer.uid, { displayName: 'Pat', email: peer.email }],
        [outsider.uid, { displayName: 'Olly', email: outsider.email }]
    ]));
    await withMembers(svc);
    const dir = await svc.listDirectory(student);
    assert.deepEqual(dir.members.map(m => m.uid).sort(), [peer.uid, student.uid].sort());
    assert.doesNotMatch(JSON.stringify(dir), /@/, 'directory never exposes emails');

    const startAt = '2026-12-10T02:00:00.000Z';
    await assert.rejects(svc.createAppointment(student, { inviteeUid: peer.uid, title: 'Sync', startAt, meetingUrl: 'javascript:alert(1)' }), e => e.statusCode === 400);
    await assert.rejects(svc.createAppointment(student, { inviteeUid: student.uid, title: 'Self', startAt }), e => e.statusCode === 400);
    await assert.rejects(svc.createAppointment(student, { inviteeUid: peer.uid, title: 'Doc', startAt, attachment: 'x.pdf' }), e => e.statusCode === 400);
    const apt = await svc.createAppointment(student, { inviteeUid: peer.uid, title: 'Project sync', startAt, meetingUrl: 'www.meet.example.com/abc' });
    assert.equal(apt.status, 'pending');
    assert.equal(apt.meetingUrl, 'https://www.meet.example.com/abc');

    await assert.rejects(svc.respondAppointment(student, apt.id, { status: 'accepted' }), e => e.statusCode === 403);
    assert.equal((await svc.respondAppointment(peer, apt.id, { status: 'accepted' })).status, 'accepted');
    assert.equal((await svc.listAppointments(peer)).length, 1);

    await assert.rejects(svc.deleteAppointment(peer, apt.id, { confirmDelete: true }), e => e.statusCode === 403);
    await assert.rejects(svc.deleteAppointment(student, apt.id, {}), e => e.statusCode === 400);
    assert.deepEqual(await svc.deleteAppointment(student, apt.id, { confirmDelete: true }), { deleted: apt.id });
    assert.equal(firebase.cols.get(APPOINTMENTS_COLLECTION).size, 0);
});

test('member messaging: links allowed, uploads rejected, threads private, delete needs confirm', async () => {
    const { svc, firebase, advance } = service();
    await withMembers(svc);
    await assert.rejects(svc.postMemberMessage(student, { peerUid: peer.uid, text: 'see file', files: ['a.pdf'] }), e => e.statusCode === 400);
    await assert.rejects(svc.postMemberMessage(student, { peerUid: peer.uid, text: 'data:application/pdf;base64,AAAA' }), e => e.statusCode === 400);
    const msg = await svc.postMemberMessage(student, { peerUid: peer.uid, text: 'Agenda: https://docs.example.com/agenda' });
    const stored = firebase.cols.get(MEMBER_MESSAGES_COLLECTION).get(msg.id);
    assert.deepEqual(stored.links, ['https://docs.example.com/agenda']);
    assert.equal(stored.hasUploads, false);
    await assert.rejects(svc.postMemberMessage(student, { peerUid: peer.uid, text: 'again' }), e => e.statusCode === 429);
    advance(2000);

    const peerView = await svc.listMemberMessages(peer, { peerUid: student.uid });
    assert.equal(peerView.length, 1);
    assert.equal(peerView[0].mine, false);
    assert.equal('senderUid' in peerView[0], false);
    await assert.rejects(svc.listMemberMessages(outsider, { peerUid: student.uid }), e => e.statusCode === 403);

    await assert.rejects(svc.deleteMemberMessage(student, msg.id, {}), e => e.statusCode === 400);
    await svc.deleteMemberMessage(student, msg.id, { confirmDelete: true });
    assert.equal(firebase.cols.get(MEMBER_MESSAGES_COLLECTION).has(msg.id), false);
});

// ---- RBAC ----
test('RBAC: SuperAdmin promotes a supporter with confirmation and the change is audited', async () => {
    const firebase = fakeFirebase();
    firebase.cols.set('users', new Map([
        ['supporter_uid', { email: 'new@example.com', displayName: 'New Person', role: 'supporter' }],
        ['founder_uid_1', { email: 'founder@example.com', displayName: 'Founder', role: 'superadmin' }]
    ]));
    const rbac = createRbacService({ firebase, now: () => NOW });

    await assert.rejects(rbac.setUserRole({ actor: student, body: { targetUid: 'supporter_uid', role: 'superadmin', confirmRoleChange: true } }), e => e.statusCode === 403);
    await assert.rejects(rbac.setUserRole({ actor: superadmin, body: { targetUid: 'supporter_uid', role: 'superadmin' } }), e => e.statusCode === 400);

    const res = await rbac.setUserRole({ actor: superadmin, body: { targetUid: 'supporter_uid', role: 'superadmin', confirmRoleChange: true } });
    assert.equal(res.user.role, 'superadmin');
    assert.equal(firebase.cols.get('users').get('supporter_uid').isSuperAdmin, true);
    assert.ok(firebase.cols.get('admins').get('admin_emails').emails.includes('new@example.com'));
    const audit = [...firebase.cols.get(AUDIT_COLLECTION).values()];
    assert.equal(audit.length, 1);
    assert.equal(audit[0].previousRole, 'supporter');
    assert.equal(audit[0].newRole, 'superadmin');

    const { users } = await rbac.listUsers();
    assert.equal(users.find(u => u.uid === 'supporter_uid').classification, 'Superadmin');
});

test('RBAC: founding SuperAdmins cannot be demoted', async () => {
    const firebase = fakeFirebase();
    firebase.cols.set('users', new Map([['founder_uid_1', { email: 'founder@example.com', role: 'superadmin' }]]));
    const rbac = createRbacService({ firebase, now: () => NOW });
    await assert.rejects(rbac.setUserRole({ actor: superadmin, body: { targetUid: 'founder_uid_1', role: 'supporter', confirmRoleChange: true } }), e => e.statusCode === 403);
    await assert.rejects(rbac.setUserRole({ actor: superadmin, body: { targetUid: 'missing_uid', role: 'admin', confirmRoleChange: true } }), e => e.statusCode === 404);
});
