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

test('SuperAdmin briefs: shortTitle derived or explicit, multiple briefs listed newest first, delete needs confirmDelete', async () => {
    const { svc, firebase, advance } = service();
    await withMembers(svc);
    const b1 = await svc.saveSuperAdminBrief(superadmin, { rawNotes: 'Cambodia AI Summit kicks off in Phnom Penh\nhttps://aifoundation.net.au' });
    assert.equal(b1.superadminBrief.shortTitle, 'Cambodia AI Summit kicks off in Phnom Penh');
    advance(5000);
    const b2 = await svc.saveSuperAdminBrief(superadmin, { title: 'ASEAN Grant Call', rawNotes: 'Long details about university AI grants closing in January.' });
    assert.equal(b2.superadminBrief.shortTitle, 'ASEAN Grant Call');

    const memberView = await svc.getNotesAndBriefs(student);
    assert.equal(memberView.superadminBriefs.length, 2);
    assert.equal(memberView.superadminBriefs[0].shortTitle, 'ASEAN Grant Call');
    assert.equal(memberView.superadminBriefs[1].shortTitle, 'Cambodia AI Summit kicks off in Phnom Penh');
    assert.equal('rawNotes' in memberView.superadminBriefs[0], false, 'regular members never receive raw notes');

    await assert.rejects(svc.deleteSuperAdminBrief(student, b2.superadminBrief.id, { confirmDelete: true }), e => e.statusCode === 403);
    await assert.rejects(svc.deleteSuperAdminBrief(superadmin, b2.superadminBrief.id, {}), e => e.statusCode === 400);
    assert.deepEqual(await svc.deleteSuperAdminBrief(superadmin, b2.superadminBrief.id, { confirmDelete: true }), { deleted: b2.superadminBrief.id });
    assert.equal((await svc.getNotesAndBriefs(student)).superadminBriefs.length, 1);
    assert.equal(firebase.cols.get(BRIEFS_COLLECTION).has(b2.superadminBrief.id), false);
});

test('Updates & AI Brief: deterministic similar project matching summarises peer projects without leaking emails or secrets', async () => {
    const { svc, firebase } = service();
    const unrelated = { uid: 'lute_user_004', email: 'l@uni.edu.au', name: 'Leo', isAdmin: false, isSuperAdmin: false };
    firebase.cols.set('users', new Map([
        [student.uid, { displayName: 'Sam', email: student.email }],
        [peer.uid, { displayName: 'Pat', email: peer.email }],
        [unrelated.uid, { displayName: 'Leo', email: unrelated.email }]
    ]));
    await withMembers(svc);
    await svc.redeemAccessCode({ user: unrelated, body: { accessCode: CODE } });

    await svc.savePersonalBox(peer, { rawNotes: 'Building Cambodia smart agriculture sensor & Khmer farmer chatbot password=secret_pw' });
    await svc.savePersonalBox(unrelated, { rawNotes: 'Cataloguing medieval European lute sheet music compositions' });

    const saved = await svc.savePersonalBox(student, { rawNotes: 'Researching Khmer agricultural drone vision AI in Cambodia' });
    assert.equal(saved.similarProjects.length, 1);
    assert.equal(saved.similarProjects[0].peerUid, peer.uid);
    assert.equal(saved.similarProjects[0].displayName, 'Pat');
    assert.match(saved.similarProjects[0].projectSummary, /Cambodia|Khmer|agriculture|farmer/i);
    assert.doesNotMatch(JSON.stringify(saved.similarProjects), /@|secret_pw/, 'no email or secret leaked');

    const loaded = await svc.getNotesAndBriefs(student);
    assert.equal(loaded.similarProjects.length, 1);
    assert.equal(loaded.similarProjects[0].peerUid, peer.uid);
});

test('Updates & AI Brief: AI client compares updates against peer excerpts and returns validated project summaries', async () => {
    const aiClient = {
        interactions: {
            async create(p) {
                if (/CANDIDATES:/.test(p.input)) {
                    return {
                        output_text: '```json\n{"matches":[{"id":"C1","projectSummary":"Pat is building a Khmer farmer AI assistant and soil sensor kit in Cambodia."},{"id":"C99","projectSummary":"Should be ignored"}]}\n```'
                    };
                }
                return { output_text: 'PROFILE & FOCUS\n- Drone vision for farmers' };
            }
        }
    };
    const { svc, firebase } = service({ aiClient });
    firebase.cols.set('users', new Map([
        [student.uid, { displayName: 'Sam', email: student.email }],
        [peer.uid, { displayName: 'Pat', email: peer.email }]
    ]));
    await withMembers(svc);
    await svc.savePersonalBox(peer, { rawNotes: 'Khmer farmer AI assistant in Cambodia', sortWithAi: false });
    const res = await svc.savePersonalBox(student, { rawNotes: 'Khmer drone crop vision AI' });
    assert.equal(res.similarProjects.length, 1);
    assert.equal(res.similarProjects[0].peerUid, peer.uid);
    assert.equal(res.similarProjects[0].modelUsed, 'gemini-3.5-flash-lite');
    assert.equal(res.similarProjects[0].projectSummary, 'Pat is building a Khmer farmer AI assistant and soil sensor kit in Cambodia.');

    const reloaded = await svc.getNotesAndBriefs(student);
    assert.equal(reloaded.similarProjects[0].projectSummary, 'Pat is building a Khmer farmer AI assistant and soil sensor kit in Cambodia.');
});

test('Topics feed: confirmed update is categorized into multiple AI topics, made public in rows, supports replies and 2-step delete', async () => {
    const aiClient = {
        interactions: {
            async create(p) {
                if (/CATEGORIZE_UPDATE:/.test(p.input)) {
                    return {
                        output_text: '{"shortTitle":"Khmer Solar Crop Drone Capstone","topics":["Cambodia AI Centre","Student Collaboration","Agriculture AI","Robotics & Energy"]}'
                    };
                }
                if (/CANDIDATES:/.test(p.input)) return { output_text: '{"matches":[]}' };
                return { output_text: 'PROFILE & FOCUS\n- Solar crop drone capstone in Cambodia' };
            }
        }
    };
    const { svc, firebase, advance } = service({ aiClient });
    await withMembers(svc);

    await svc.savePersonalBox(student, { rawNotes: 'Draft before publishing to Topics Chat', sortWithAi: false });
    assert.equal(firebase.cols.get(NOTES_COLLECTION)?.has(student.uid), true);

    await assert.rejects(
        svc.publishUserTopicUpdate(student, { rawNotes: 'Need confirmSubmit' }),
        e => e.statusCode === 400
    );
    await assert.rejects(
        svc.publishUserTopicUpdate(student, { rawNotes: 'No uploads', confirmSubmit: true, file: 'deck.pdf' }),
        e => e.statusCode === 400
    );

    const pub = await svc.publishUserTopicUpdate(student, {
        rawNotes: 'Student capstone building solar drone vision for Khmer farmers in Cambodia',
        confirmSubmit: true
    });
    assert.equal(pub.publishedTopic.shortTitle, 'Khmer Solar Crop Drone Capstone');
    assert.deepEqual(pub.publishedTopic.categories, ['Cambodia AI Centre', 'Student Collaboration', 'Agriculture AI', 'Robotics & Energy']);
    assert.equal(pub.personalBox.rawNotes, '');
    assert.equal(pub.personalBox.sortedBrief, '');
    assert.equal(pub.personalBox.published, false);
    assert.equal(firebase.cols.get(NOTES_COLLECTION)?.has(student.uid) || false, false, 'submitted update is removed from NOTES_COLLECTION');
    assert.equal((await svc.getNotesAndBriefs(student)).personalBox.rawNotes, '', 'Updates & AI Brief box is empty after submission');

    const feed = await svc.listPublishedTopics(peer);
    assert.equal(feed.topics.length, 1);
    assert.equal(feed.topics[0].shortTitle, 'Khmer Solar Crop Drone Capstone');
    assert.equal(feed.availableCategories.length, 4);

    advance(4000);
    await assert.rejects(
        svc.postTopicReply(peer, pub.publishedTopic.id, { text: 'doc', attachment: 'a.pdf' }),
        e => e.statusCode === 400
    );
    const reply = await svc.postTopicReply(peer, pub.publishedTopic.id, { text: 'Great project! See https://aifoundation.net.au' });
    assert.equal(reply.mine, true);
    assert.equal((await svc.listPublishedTopics(student)).topics[0].replyCount, 1);

    await assert.rejects(svc.deletePublishedTopic(peer, pub.publishedTopic.id, { confirmDelete: true }), e => e.statusCode === 403);
    await assert.rejects(svc.deletePublishedTopic(student, pub.publishedTopic.id, {}), e => e.statusCode === 400);
    assert.deepEqual(await svc.deletePublishedTopic(student, pub.publishedTopic.id, { confirmDelete: true }), { deleted: pub.publishedTopic.id });
    assert.equal((await svc.listPublishedTopics(peer)).topics.length, 0);
});

test('Topics feed: confirming an update with similar projects informs BOTH users by message without leaking emails or secrets', async () => {
    const { svc, firebase, advance } = service();
    firebase.cols.set('users', new Map([
        [student.uid, { displayName: 'Sam', email: student.email }],
        [peer.uid, { displayName: 'Pat', email: peer.email }]
    ]));
    await withMembers(svc);

    await svc.publishUserTopicUpdate(peer, {
        rawNotes: 'Cambodia Khmer agriculture farmer chatbot student project api_key=hidden_secret_999',
        confirmSubmit: true
    });
    advance(4000);

    const pub = await svc.publishUserTopicUpdate(student, {
        rawNotes: 'Building Khmer agriculture drone AI in Cambodia for university students',
        confirmSubmit: true
    });
    assert.equal(pub.notifiedPeers.length, 1);
    assert.equal(pub.notifiedPeers[0].peerUid, peer.uid);
    assert.equal(pub.matchNotifications.length, 1, 'submitting user receives match message');

    const peerFeed = await svc.listPublishedTopics(peer);
    assert.equal(peerFeed.matchNotifications.length, 1, 'matched peer ALSO receives match message');
    assert.match(peerFeed.matchNotifications[0].text, /Sam/);
    assert.doesNotMatch(JSON.stringify(peerFeed.matchNotifications), /@|hidden_secret_999/);

    const studentDm = await svc.listMemberMessages(student, { peerUid: peer.uid });
    const peerDm = await svc.listMemberMessages(peer, { peerUid: student.uid });
    assert.equal(studentDm.length, 1, 'student sees only their own match notice in DM thread');
    assert.equal(peerDm.length, 1, 'peer sees only their own match notice in DM thread');
    assert.notEqual(studentDm[0].id, peerDm[0].id);

    await assert.rejects(svc.dismissMatchNotification(student, peerFeed.matchNotifications[0].id, { confirmDelete: true }), e => e.statusCode === 403);
    assert.deepEqual(await svc.dismissMatchNotification(peer, peerFeed.matchNotifications[0].id, { confirmDelete: true }), { deleted: peerFeed.matchNotifications[0].id });
    assert.equal((await svc.listPublishedTopics(peer)).matchNotifications.length, 0);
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

test('multi-user message threads and group calendar meetings: add users, message with URLs, non-participants blocked', async () => {
    const { svc, firebase, advance } = service();
    const third = { uid: 'third_user_005', email: 't@uni.edu.au', name: 'Tia', isAdmin: false, isSuperAdmin: false };
    firebase.cols.set('users', new Map([
        [student.uid, { displayName: 'Sam', email: student.email }],
        [peer.uid, { displayName: 'Pat', email: peer.email }],
        [third.uid, { displayName: 'Tia', email: third.email }],
        [outsider.uid, { displayName: 'Olly', email: outsider.email }]
    ]));
    await withMembers(svc);
    await svc.redeemAccessCode({ user: third, body: { accessCode: CODE } });

    const created = await svc.createMemberThread(student, { participantUids: [peer.uid] });
    assert.equal(created.thread.participantUids.length, 2);

    const added = await svc.addThreadParticipants(student, created.thread.id, { participantUids: [third.uid] });
    assert.equal(added.thread.participantUids.length, 3);
    await assert.rejects(svc.addThreadParticipants(outsider, created.thread.id, { participantUids: [outsider.uid] }), e => e.statusCode === 403);

    await svc.postMemberMessage(student, { threadId: created.thread.id, text: 'Welcome team https://aifoundation.net.au' });
    advance(2000);
    await svc.postMemberMessage(third, { threadId: created.thread.id, text: 'Happy to join!' });
    assert.equal((await svc.listMemberMessages(peer, { threadId: created.thread.id })).length, 2);
    await assert.rejects(svc.listMemberMessages(outsider, { threadId: created.thread.id }), e => e.statusCode === 403);

    const meeting = await svc.createAppointment(student, {
        inviteeUids: [peer.uid, third.uid],
        title: 'Group AI Sync',
        startAt: '2026-12-12T04:00:00.000Z',
        meetingUrl: 'https://meet.example.com/group'
    });
    assert.deepEqual(meeting.inviteeUids, [peer.uid, third.uid]);
    assert.equal(meeting.inviteeName, 'Pat, Tia');
    assert.equal((await svc.listAppointments(third)).length, 1);
    assert.equal((await svc.respondAppointment(third, meeting.id, { status: 'accepted' })).status, 'accepted');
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

test('RBAC: AI Foundation accounts are isolated from other web apps sharing Firestore', async () => {
    const firebase = fakeFirebase();
    firebase.cols.set('users', new Map([
        ['aif_user', { email: 'aif@example.com', displayName: 'AIF User', tag: 'aifoundation', role: 'supporter' }],
        ['legacy_user', { email: 'legacy@example.com', displayName: 'Legacy User', role: 'admin' }],
        ['rto_admin', { email: 'rto@example.com', displayName: 'RTO Admin', tenantTag: 'rto-ai', role: 'admin' }],
        ['lms_super', { email: 'lms@example.com', displayName: 'LMS Super', tag: 'lms', role: 'superadmin' }]
    ]));
    const rbac = createRbacService({ firebase, now: () => NOW });

    const { appScope, users, roleDefinitions } = await rbac.listUsers();
    assert.equal(appScope, 'aifoundation');
    assert.ok(roleDefinitions && roleDefinitions.supporter && roleDefinitions.admin && roleDefinitions.superadmin);
    assert.deepEqual(users.map(u => u.uid).sort(), ['aif_user', 'legacy_user']);
    assert.ok(Array.isArray(users.find(u => u.uid === 'aif_user').permissions));
    assert.equal(users.find(u => u.uid === 'aif_user').appScope, 'aifoundation');

    await assert.rejects(
        rbac.setUserRole({ actor: superadmin, body: { targetUid: 'rto_admin', role: 'superadmin', confirmRoleChange: true } }),
        e => e.statusCode === 404
    );
    await assert.rejects(
        rbac.setUserRole({ actor: superadmin, body: { targetUid: 'lms_super', role: 'supporter', confirmRoleChange: true } }),
        e => e.statusCode === 404
    );

    const updated = await rbac.setUserRole({ actor: superadmin, body: { targetUid: 'aif_user', role: 'admin', confirmRoleChange: true } });
    assert.equal(updated.user.aifoundationRole, undefined);
    assert.equal(updated.user.role, 'admin');
    assert.equal(updated.user.appScope, 'aifoundation');
    assert.equal(firebase.cols.get('users').get('aif_user').aifoundationRole, 'admin');
    assert.ok(firebase.cols.get('users').get('aif_user').registeredApps.includes('aifoundation'));
});

test('member-topic-interest-matcher: picks up active members who replied to related Topics Chat threads and messages both users', async () => {
    const interested = { uid: 'interested_004', email: 'i@uni.edu.au', name: 'Ines', isAdmin: false, isSuperAdmin: false };
    const { svc, firebase, advance } = service();
    firebase.cols.set('users', new Map([
        [student.uid, { displayName: 'Sam', email: student.email }],
        [peer.uid, { displayName: 'Pat', email: peer.email }],
        [interested.uid, { displayName: 'Ines', email: interested.email }]
    ]));
    await withMembers(svc);
    await svc.redeemAccessCode({ user: interested, body: { accessCode: CODE } });

    const peerTopic = await svc.publishUserTopicUpdate(peer, {
        rawNotes: 'Cambodia agriculture farmer chatbot in Phnom Penh password=hidden_pw',
        confirmSubmit: true
    });
    advance(4000);
    await svc.postTopicReply(interested, peerTopic.publishedTopic.id, {
        text: 'Very interested in joining a crop sensor pilot with this project!'
    });
    advance(4000);

    const pub = await svc.publishUserTopicUpdate(student, {
        rawNotes: 'Building solar crop sensor drone AI in Cambodia for university students',
        confirmSubmit: true
    });
    const matchedUids = pub.notifiedPeers.map(p => p.peerUid);
    assert.ok(matchedUids.includes(peer.uid), 'peer who published related topic is messaged');
    assert.ok(matchedUids.includes(interested.uid), 'member who replied with topic interest is picked up and messaged');

    const interestedInbox = (await svc.getNotesAndBriefs(interested)).matchNotifications;
    assert.equal(interestedInbox.length, 1);
    assert.match(interestedInbox[0].text, /\[Similar Project Update\].*Sam posted/);

    const studentInbox = pub.matchNotifications;
    const interestNotice = studentInbox.find(n => n.peerUid === interested.uid);
    assert.ok(interestNotice, 'submitting member receives interest match notification');
    assert.match(interestNotice.text, /\[Interested Member Match\].*Ines is interested in related topics/);
    assert.doesNotMatch(JSON.stringify([...interestedInbox, ...studentInbox]), /@|hidden_pw/);
});

test('member-topic-interest-matcher: works across Claude Haiku 4.5 and gpt-6-luna low-cost model adapters', async () => {
    let seenPromptCount = 0;
    const claudeClient = {
        messages: {
            async create(params) {
                seenPromptCount += 1;
                const userPrompt = String(params.messages?.[0]?.content || '');
                if (/CATEGORIZE_UPDATE:/.test(userPrompt)) {
                    return {
                        content: [{
                            type: 'text',
                            text: '{"shortTitle":"Khmer Clinical Literacy Bot","topics":["Cambodia AI Centre","Healthcare AI"]}'
                        }]
                    };
                }
                if (/CANDIDATES:/.test(userPrompt)) {
                    return {
                        content: [{
                            type: 'text',
                            text: '{"matches":[{"id":"C1","projectSummary":"Pat is building a rural healthcare clinic assistant in Cambodia."}]}'
                        }]
                    };
                }
                return { content: [{ type: 'text', text: 'PROFILE & FOCUS\n- Rural clinic AI assistant' }] };
            }
        }
    };
    const claudeWrap = service({ env: { ...ENV, MEMBER_MATCHER_MODEL: 'claude-haiku-4-5' }, aiClient: claudeClient });
    await withMembers(claudeWrap.svc);
    await claudeWrap.svc.savePersonalBox(peer, { rawNotes: 'Rural healthcare clinic assistant Cambodia', sortWithAi: false });
    const claudePub = await claudeWrap.svc.publishUserTopicUpdate(student, {
        rawNotes: 'Cambodia clinical literacy agent for rural healthcare',
        confirmSubmit: true
    });
    assert.equal(claudePub.publishedTopic.modelUsed, 'claude-haiku-4-5');
    assert.equal(claudePub.similarProjects[0].modelUsed, 'claude-haiku-4-5');
    assert.ok(seenPromptCount >= 3);

    const lunaClient = {
        chat: {
            completions: {
                async create(params) {
                    const userPrompt = String(params.messages?.find(m => m.role === 'user')?.content || '');
                    if (/CATEGORIZE_UPDATE:/.test(userPrompt)) {
                        return {
                            choices: [{
                                message: {
                                    content: '{"shortTitle":"ASEAN Smart Grid Capstone","topics":["ASEAN Projects","Robotics & Energy"]}'
                                }
                            }]
                        };
                    }
                    if (/CANDIDATES:/.test(userPrompt)) {
                        return {
                            choices: [{
                                message: {
                                    content: '{"matches":[{"id":"C1","projectSummary":"Pat is designing an ASEAN microgrid energy optimization controller."}]}'
                                }
                            }]
                        };
                    }
                    return { choices: [{ message: { content: 'PROFILE & FOCUS\n- ASEAN solar microgrid research' } }] };
                }
            }
        }
    };
    const lunaWrap = service({ env: { ...ENV, MEMBER_MATCHER_MODEL: 'gpt-6-luna' }, aiClient: lunaClient });
    await withMembers(lunaWrap.svc);
    await lunaWrap.svc.savePersonalBox(peer, { rawNotes: 'ASEAN microgrid solar energy controller', sortWithAi: false });
    const lunaPub = await lunaWrap.svc.publishUserTopicUpdate(student, {
        rawNotes: 'ASEAN smart microgrid energy capstone robot',
        confirmSubmit: true
    });
    assert.equal(lunaPub.publishedTopic.modelUsed, 'gpt-6-luna');
    assert.equal(lunaPub.similarProjects[0].modelUsed, 'gpt-6-luna');
});
