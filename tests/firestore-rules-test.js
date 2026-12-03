// Compiles firestore.rules and runs test cases via the Firebase Rules API (projects:test). Nothing is deployed.
// Usage: RULES_TEST_TOKEN="$(gcloud auth print-access-token)" node tests/firestore-rules-test.js
//   (needs the firebaserules.rulesets.test permission; without RULES_TEST_TOKEN it tries the .env service account)
const crypto = require('crypto'); const fs = require('fs'); const path = require('path');
const root = path.join(__dirname, '..');
require('dotenv').config({ path: path.join(root, '.env'), quiet: true });
const PROJECT = process.env.FIREBASE_PROJECT_ID || 'ai-foundation-firebase';

async function token() {
  if (process.env.RULES_TEST_TOKEN) return process.env.RULES_TEST_TOKEN;
  const now = Math.floor(Date.now() / 1000), b = o => Buffer.from(JSON.stringify(o)).toString('base64url');
  const h = b({ alg: 'RS256', typ: 'JWT' }) + '.' + b({ iss: process.env.FIREBASE_CLIENT_EMAIL, scope: 'https://www.googleapis.com/auth/cloud-platform', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 600 });
  const jwt = h + '.' + crypto.sign('RSA-SHA256', Buffer.from(h), process.env.FIREBASE_PRIVATE_KEY.replace(/\\n/g, '\n')).toString('base64url');
  const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: `grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer&assertion=${jwt}` });
  const j = await r.json(); if (!j.access_token) throw new Error(JSON.stringify(j)); return j.access_token;
}

const P = p => `/databases/(default)/documents/${p}`;
const SUPER = { uid: 'ZK79FRQoVlYhsgvMibhi81dRUWj2', token: { email: 'support@aifoundation.net.au', email_verified: true } };
const USER = { uid: 'user1', token: { email: 'user1@example.com', email_verified: true } };
const FAKE_SUPER = { uid: 'attacker', token: { email: 'support@aifoundation.net.au', email_verified: false } };
// Signed up with email/password using an address they don't own (here the service account's, which the server's
// SuperAdmin list includes), so the email is unverified: any admin role saved on their profile must grant nothing
const UNVERIFIED = { uid: 'attacker', token: { email: 'firebase-adminsdk-fbsvc@ai-foundation-firebase.iam.gserviceaccount.com', email_verified: false } };
const noProfile = [{ function: 'exists', args: [{ anyValue: {} }], result: { value: false } }];
const adminProfile = [
  { function: 'exists', args: [{ anyValue: {} }], result: { value: true } },
  { function: 'get', args: [{ anyValue: {} }], result: { value: { data: { role: 'admin' } } } }
];
const superadminRoleProfile = [
  { function: 'exists', args: [{ anyValue: {} }], result: { value: true } },
  { function: 'get', args: [{ anyValue: {} }], result: { value: { data: { role: 'superadmin' } } } }
];
const superadminFlagProfile = [
  { function: 'exists', args: [{ anyValue: {} }], result: { value: true } },
  { function: 'get', args: [{ anyValue: {} }], result: { value: { data: { isSuperAdmin: true } } } }
];
const sup = { role: 'supporter', status: 'supporter', classification: 'Supporter', isSuperAdmin: false, email: 'user1@example.com' };

const T = (name, expectation, method, p, auth, opts = {}) => ({ name, tc: {
  expectation, functionMocks: opts.mocks || noProfile,
  request: { method, path: P(p), ...(auth ? { auth } : {}), ...(opts.newData ? { resource: { data: opts.newData } } : {}) },
  ...(opts.oldData ? { resource: { data: opts.oldData } } : {}) } });

const cases = [
  T('public can read content', 'ALLOW', 'get', 'content/a', null),
  T('anonymous cannot write content', 'DENY', 'create', 'content/a', null, { newData: { title: 'x' } }),
  T('normal user cannot write content', 'DENY', 'create', 'content/a', USER, { newData: { title: 'x' } }),
  T('admin (role in profile) can write content', 'ALLOW', 'create', 'content/a', USER, { newData: { title: 'x' }, mocks: adminProfile }),
  T('superadmin can delete content', 'ALLOW', 'delete', 'content/a', SUPER, { oldData: { title: 'x' } }),
  T('unverified email cannot impersonate superadmin', 'DENY', 'delete', 'content/a', FAKE_SUPER, { oldData: { title: 'x' } }),
  T('admin (role in profile, verified email) can read another profile', 'ALLOW', 'get', 'users/user2', USER, { oldData: sup, mocks: adminProfile }),
  T('admin role saved for an unverified email cannot write content', 'DENY', 'create', 'content/a', UNVERIFIED, { newData: { title: 'x' }, mocks: adminProfile }),
  T('superadmin role saved for an unverified email cannot write content', 'DENY', 'create', 'content/a', UNVERIFIED, { newData: { title: 'x' }, mocks: superadminRoleProfile }),
  T('superadmin role saved for an unverified email cannot read another profile', 'DENY', 'get', 'users/user2', UNVERIFIED, { oldData: sup, mocks: superadminRoleProfile }),
  T('superadmin role saved for an unverified email cannot read transactions', 'DENY', 'get', 'transactions/t1', UNVERIFIED, { oldData: { amount: 50 }, mocks: superadminRoleProfile }),
  T('superadmin role saved for an unverified email cannot read the token ledger', 'DENY', 'get', 'token_ledger/e1', UNVERIFIED, { oldData: { uid: 'user2', tokens: 5 }, mocks: superadminRoleProfile }),
  T('anonymous cannot read user profile (PII)', 'DENY', 'get', 'users/user1', null, { oldData: sup }),
  T('user cannot read another user profile', 'DENY', 'get', 'users/user2', USER, { oldData: sup }),
  T('user can read own profile', 'ALLOW', 'get', 'users/user1', USER, { oldData: sup }),
  T('superadmin can read any profile', 'ALLOW', 'get', 'users/user2', SUPER, { oldData: sup }),
  T('user can create own supporter profile', 'ALLOW', 'create', 'users/user1', USER, { newData: sup }),
  T('user cannot create own profile as admin', 'DENY', 'create', 'users/user1', USER, { newData: { ...sup, role: 'admin' } }),
  T('user cannot create own profile classified as Superadmin', 'DENY', 'create', 'users/user1', USER, { newData: { ...sup, classification: 'Superadmin' } }),
  T('user cannot create own profile classified as another app\'s role (teacher)', 'DENY', 'create', 'users/user1', USER, { newData: { ...sup, classification: 'teacher' } }),
  T('user can create own profile classified as supporter, in any case', 'ALLOW', 'create', 'users/user1', USER, { newData: { ...sup, classification: 'supporter' } }),
  T('user can create own profile without a classification', 'ALLOW', 'create', 'users/user1', USER, { newData: { role: 'supporter', email: 'user1@example.com' } }),
  T('user cannot create own profile with verifiedAdmin', 'DENY', 'create', 'users/user1', USER, { newData: { ...sup, verifiedAdmin: true } }),
  T('user cannot set verifiedAdmin on own profile', 'DENY', 'update', 'users/user1', USER, { oldData: sup, newData: { ...sup, verifiedAdmin: true } }),
  T('user cannot change own classification', 'DENY', 'update', 'users/user1', USER, { oldData: sup, newData: { ...sup, classification: 'Superadmin' } }),
  T('user can update own displayName', 'ALLOW', 'update', 'users/user1', USER, { oldData: sup, newData: { ...sup, displayName: 'New' } }),
  T('user cannot promote self to admin', 'DENY', 'update', 'users/user1', USER, { oldData: sup, newData: { ...sup, role: 'admin' } }),
  T('user cannot set isSuperAdmin', 'DENY', 'update', 'users/user1', USER, { oldData: sup, newData: { ...sup, isSuperAdmin: true } }),
  T('user cannot write another profile', 'DENY', 'update', 'users/user2', USER, { oldData: sup, newData: { ...sup, displayName: 'x' } }),
  T('user cannot read transactions', 'DENY', 'get', 'transactions/t1', USER, { oldData: { amount: 50 } }),
  T('admin can read transactions', 'ALLOW', 'get', 'transactions/t1', SUPER, { oldData: { amount: 50 } }),
  T('nobody writes transactions from client', 'DENY', 'create', 'transactions/t1', SUPER, { newData: { amount: 50 } }),
  T('user cannot read stripe_transactions', 'DENY', 'get', 'stripe_transactions/pi_1', USER, { oldData: { amount: 50 } }),
  T('admin can read paypal_transactions', 'ALLOW', 'get', 'paypal_transactions/o1', SUPER, { oldData: { amount: 50 } }),
  T('nobody writes stripe_transactions from client', 'DENY', 'create', 'stripe_transactions/pi_1', SUPER, { newData: { amount: 50 } }),
  T('user can send chat as self', 'ALLOW', 'create', 'chat_interactions/m1', USER, { newData: { senderUid: 'user1' } }),
  T('user cannot send chat as someone else', 'DENY', 'create', 'chat_interactions/m1', USER, { newData: { senderUid: 'user2' } }),
  T('user can read own chat', 'ALLOW', 'get', 'chat_interactions/m1', USER, { oldData: { senderUid: 'user1', recipientUid: 'superadmin' } }),
  T('user cannot read another chat', 'DENY', 'get', 'chat_interactions/m1', USER, { oldData: { senderUid: 'user2', recipientUid: 'superadmin' } }),
  T('public cannot read admin email list', 'DENY', 'get', 'system_settings/admin_emails', null, { oldData: { emails: [] } }),
  T('user cannot read admins list', 'DENY', 'get', 'admins/admin_emails', USER, { oldData: { emails: [] } }),
  T('public cannot read service prices directly (server only)', 'DENY', 'get', 'system_settings/aifoundation_service_prices', null, { oldData: { prices: {} } }),
  T('user cannot change service prices', 'DENY', 'update', 'system_settings/aifoundation_service_prices', USER, { oldData: { prices: {} }, newData: { prices: { x: 1 } } }),
  T('admin (role in profile) cannot change service prices directly', 'DENY', 'update', 'system_settings/aifoundation_service_prices', USER, { oldData: { prices: {} }, newData: { prices: { x: 1 } }, mocks: adminProfile }),
  // What HR: companies and HR Agents see a candidate profile only through the HR app's server, after paying tokens
  T('hr: a company cannot read a candidate profile directly', 'DENY', 'get', 'hr_candidate_profiles/cand1', USER, { oldData: { uid: 'cand1', fullName: 'Jane', email: 'jane@example.com' } }),
  T('hr: a guest cannot read a candidate profile', 'DENY', 'get', 'hr_candidate_profiles/cand1', null, { oldData: { uid: 'cand1' } }),
  T('hr: a candidate can read their own profile', 'ALLOW', 'get', 'hr_candidate_profiles/user1', USER, { oldData: { uid: 'user1' } }),
  T('hr: a candidate can read their own older profile (random ID)', 'ALLOW', 'get', 'hr_candidate_profiles/abc123', USER, { oldData: { registeredUserUid: 'user1' } }),
  T('hr: superadmin can read any candidate profile', 'ALLOW', 'get', 'hr_candidate_profiles/cand1', SUPER, { oldData: { uid: 'cand1' } }),
  T('hr: a candidate cannot create their profile directly (the server saves it, after the upload fee)', 'DENY', 'create', 'hr_candidate_profiles/user1', USER, { newData: { uid: 'user1', fullName: 'x' } }),
  T('hr: nobody can create a profile at someone else\'s uid', 'DENY', 'create', 'hr_candidate_profiles/user2', USER, { newData: { uid: 'user1' } }),
  T('hr: a candidate cannot update their profile directly (the server saves it)', 'DENY', 'update', 'hr_candidate_profiles/user1', USER, { oldData: { uid: 'user1' }, newData: { uid: 'user1', title: 'x' } }),
  T('hr: nobody can update another candidate\'s profile', 'DENY', 'update', 'hr_candidate_profiles/cand1', USER, { oldData: { uid: 'cand1' }, newData: { uid: 'cand1', title: 'x' } }),
  T('hr: a viewer can read their own unlocks', 'ALLOW', 'get', 'hr_candidate_unlocks/user1', USER, { oldData: { profiles: {} } }),
  T('hr: nobody can read another viewer\'s unlocks', 'DENY', 'get', 'hr_candidate_unlocks/user2', USER, { oldData: { profiles: {} } }),
  T('hr: unlocks are written only by the server', 'DENY', 'update', 'hr_candidate_unlocks/user1', USER, { oldData: { profiles: {} }, newData: { profiles: { cand1: {} } } }),
  T('hr: other users cannot read HR Agent resumes', 'DENY', 'get', 'hr_agent_resumes/r1', USER, { oldData: { agentId: 'agent9', rawResumeText: 'x' } }),
  T('hr: a guest cannot read HR Agent resumes', 'DENY', 'get', 'hr_agent_resumes/r1', null, { oldData: { agentId: 'agent9' } }),
  T('hr: an agent can read their own uploaded resume', 'ALLOW', 'get', 'hr_agent_resumes/r1', USER, { oldData: { agentId: 'user1' } }),
  T('hr: HR Agent resumes are written only by the server', 'DENY', 'create', 'hr_agent_resumes/r1', USER, { newData: { agentId: 'user1' } }),
  T('hr: a company can read its own inquiry to an agent', 'ALLOW', 'get', 'hr_agent_inquiries/i1', USER, { oldData: { companyUid: 'user1', agentId: 'agent9' } }),
  T('hr: others cannot read an inquiry', 'DENY', 'get', 'hr_agent_inquiries/i1', USER, { oldData: { companyUid: 'c2', agentId: 'agent9' } }),
  T('hr: a user can add an audit entry about themselves', 'ALLOW', 'create', 'hr_recruitment_audit_logs/l1', USER, { newData: { userUid: 'user1' } }),
  T('hr: audit entries are not public', 'DENY', 'get', 'hr_recruitment_audit_logs/l1', null, { oldData: { userUid: 'user1' } }),
  T('hr: the role-change log is not public', 'DENY', 'get', 'hr_rbac_audit_log/1_user1', null, { oldData: { targetEmail: 'user1@example.com' } }),
  T('hr: a signed-in user cannot read the role-change log', 'DENY', 'get', 'hr_rbac_audit_log/1_user1', USER, { oldData: { targetEmail: 'user1@example.com' } }),
  T('hr: superadmin can read the role-change log', 'ALLOW', 'get', 'hr_rbac_audit_log/1_user1', SUPER, { oldData: { targetEmail: 'user1@example.com' } }),
  T('hr: nobody writes the role-change log from the app (the HR server does)', 'DENY', 'create', 'hr_rbac_audit_log/2_user1', USER, { newData: { targetUid: 'user1', newRole: 'superadmin' } }),
  T('hr: not even a superadmin saves a candidate profile from the app (the HR server does)', 'DENY', 'create', 'hr_candidate_profiles/cand1', SUPER, { newData: { uid: 'cand1' } }),
  T('hr: not even a superadmin puts a resume in search from the app (approval on the HR server does)', 'DENY', 'update', 'hr_candidate_profiles/cand1', SUPER, { oldData: { uid: 'cand1', status: 'pending_approval' }, newData: { uid: 'cand1', status: 'active_pool' } }),
  T('hr: a candidate can still delete their own profile', 'ALLOW', 'delete', 'hr_candidate_profiles/user1', USER, { oldData: { uid: 'user1' } }),
  T('fallback: other tenant collection still public read', 'ALLOW', 'get', 'lms_courses/c1', null, { oldData: { x: 1 } }),
  T('fallback: other tenant collection signed-in write', 'ALLOW', 'create', 'lms_courses/c1', USER, { newData: { x: 1 } }),
  T('fallback: subcollection of users stays protected', 'DENY', 'get', 'users/user1/private/x', null, { oldData: { x: 1 } }),
  T('hr: even a participant cannot read a conversation directly (the server does)', 'DENY', 'get', 'hr_conversations/user1_cand1', USER, { oldData: { participants: ['user1', 'cand1'] } }),
  T('hr: messages are not public', 'DENY', 'get', 'hr_conversations/user1_cand1/messages/m1', null, { oldData: { text: 'x' } }),
  T('hr: nobody writes a message directly', 'DENY', 'create', 'hr_conversations/user1_cand1/messages/m2', USER, { newData: { senderUid: 'user1', text: 'x' } }),
  T('hr: nobody deletes a message, not even the superadmin', 'DENY', 'delete', 'hr_conversations/user1_cand1/messages/m1', SUPER, { oldData: { text: 'x' } }),
  T('hr: a guest cannot read HR user records', 'DENY', 'get', 'hr_users/user1', null, { oldData: { email: 'user1@example.com' } }),
  T('hr: a company cannot record itself (the server does, once a SuperAdmin approves it)', 'DENY', 'create', 'hr_employers/user1', USER, { newData: { uid: 'user1', companyName: 'Acme' } }),
  T('hr: a new HR profile is a supporter', 'ALLOW', 'create', 'hr_users/user1', USER, { newData: { uid: 'user1', role: 'supporter', roles: ['supporter'], isSuperAdmin: false } }),
  T('hr: nobody signs up with another role', 'DENY', 'create', 'hr_users/user1', USER, { newData: { uid: 'user1', role: 'supporter', roles: ['supporter', 'company'] } }),
  T('hr: nobody signs up with a company name', 'DENY', 'create', 'hr_users/user1', USER, { newData: { uid: 'user1', role: 'supporter', roles: ['supporter'], employerCompanyName: 'Acme' } }),
  T('hr: a supporter cannot make themselves a Main Admin', 'DENY', 'update', 'hr_users/user1', USER, { oldData: { uid: 'user1', role: 'supporter', roles: ['supporter'] }, newData: { uid: 'user1', role: 'main_admin', roles: ['supporter'] } }),
  T('hr: a supporter cannot make themselves a company', 'DENY', 'update', 'hr_users/user1', USER, { oldData: { uid: 'user1', role: 'supporter', roles: ['supporter'] }, newData: { uid: 'user1', role: 'supporter', roles: ['supporter', 'company'] } }),
  T('hr: a user saves their resume draft', 'ALLOW', 'update', 'hr_users/user1', USER, { oldData: { uid: 'user1', role: 'jobseeker', roles: ['supporter', 'jobseeker'] }, newData: { uid: 'user1', role: 'jobseeker', roles: ['supporter', 'jobseeker'], resumeDraft: { text: 'x' } } }),
  T('hr: superadmin can give a role', 'ALLOW', 'update', 'hr_users/user1', SUPER, { oldData: { uid: 'user1', role: 'supporter' }, newData: { uid: 'user1', role: 'company' } }),
  T('hr: not even a superadmin makes someone a JobSeeker from the app (only approving their resume does)', 'DENY', 'update', 'hr_users/user1', SUPER, { oldData: { uid: 'user1', role: 'supporter', roles: ['supporter'] }, newData: { uid: 'user1', role: 'jobseeker', roles: ['supporter'] } }),
  T('hr: not even a superadmin adds JobSeeker to someone\'s roles from the app', 'DENY', 'update', 'hr_users/user1', SUPER, { oldData: { uid: 'user1', role: 'company', roles: ['supporter', 'company'] }, newData: { uid: 'user1', role: 'company', roles: ['supporter', 'company', 'jobseeker'] } }),
  T('hr: not even a superadmin creates a JobSeeker profile from the app', 'DENY', 'create', 'hr_users/user2', SUPER, { newData: { uid: 'user2', role: 'jobseeker', roles: ['jobseeker'] } }),
  T('hr: superadmin can change other things for an approved JobSeeker', 'ALLOW', 'update', 'hr_users/user1', SUPER, { oldData: { uid: 'user1', role: 'jobseeker', roles: ['supporter', 'jobseeker'] }, newData: { uid: 'user1', role: 'jobseeker', roles: ['supporter', 'jobseeker'], note: 'x' } }),
  T('hr: nobody reads a registration directly, not even their own', 'DENY', 'get', 'hr_registrations/user1_company', USER, { oldData: { uid: 'user1', status: 'pending' } }),
  T('hr: nobody approves a registration directly', 'DENY', 'update', 'hr_registrations/user1_company', USER, { oldData: { uid: 'user1', status: 'pending' }, newData: { uid: 'user1', status: 'approved' } }),
  T('hr: a company reads its own registration', 'ALLOW', 'get', 'hr_employers/user1', USER, { oldData: { uid: 'user1' } }),
  T('hr: a company registration is not public', 'DENY', 'get', 'hr_employers/c2', null, { oldData: { uid: 'c2', contactEmail: 'x@acme.example' } }),
  T('hr: nobody edits another company\'s registration', 'DENY', 'update', 'hr_employers/c2', USER, { oldData: { uid: 'c2' }, newData: { uid: 'c2', companyName: 'Hijacked' } }),
  // AI Foundation membership: server writes only; a member gets only their own record; members-only chat goes through the server
  T('members: a member can read their own membership', 'ALLOW', 'get', 'aifoundation_members/user1', USER, { oldData: { uid: 'user1', status: 'active', tag: 'aifoundation' } }),
  T('members: a user cannot read another membership', 'DENY', 'get', 'aifoundation_members/user2', USER, { oldData: { uid: 'user2', status: 'active', tag: 'aifoundation' } }),
  T('members: a guest cannot read a membership', 'DENY', 'get', 'aifoundation_members/user1', null, { oldData: { uid: 'user1', status: 'active' } }),
  T('members: a normal user cannot list memberships', 'DENY', 'list', 'aifoundation_members/user1', USER, { oldData: { uid: 'user1', status: 'active' } }),
  T('members: superadmin can read any membership', 'ALLOW', 'get', 'aifoundation_members/user2', SUPER, { oldData: { uid: 'user2', status: 'active' } }),
  T('members: a user cannot make themselves a member', 'DENY', 'create', 'aifoundation_members/user1', USER, { newData: { uid: 'user1', status: 'active', tag: 'aifoundation' } }),
  T('members: a user cannot reactivate their membership', 'DENY', 'update', 'aifoundation_members/user1', USER, { oldData: { uid: 'user1', status: 'canceled' }, newData: { uid: 'user1', status: 'active' } }),
  T('members: not even a superadmin writes memberships from the app', 'DENY', 'update', 'aifoundation_members/user1', SUPER, { oldData: { uid: 'user1', status: 'canceled' }, newData: { uid: 'user1', status: 'active' } }),
  T('members: unverified email cannot impersonate superadmin to read memberships', 'DENY', 'get', 'aifoundation_members/user2', FAKE_SUPER, { oldData: { uid: 'user2', status: 'active' } }),
  T('member chat: a user cannot read chat directly', 'DENY', 'get', 'aifoundation_member_chat/m1', USER, { oldData: { authorUid: 'user1', text: 'x' } }),
  T('member chat: a guest cannot read chat', 'DENY', 'get', 'aifoundation_member_chat/m1', null, { oldData: { authorUid: 'user1', text: 'x' } }),
  T('member chat: a user cannot post directly', 'DENY', 'create', 'aifoundation_member_chat/m2', USER, { newData: { authorUid: 'user1', text: 'x', tag: 'aifoundation' } }),
  T('member chat: superadmin can read chat', 'ALLOW', 'get', 'aifoundation_member_chat/m1', SUPER, { oldData: { authorUid: 'user1', text: 'x' } }),
  T('member chat: not even a superadmin deletes chat from the app', 'DENY', 'delete', 'aifoundation_member_chat/m1', SUPER, { oldData: { authorUid: 'user1', text: 'x' } }),

  // Promoted SuperAdmin (users/{uid} role == 'superadmin' or isSuperAdmin == true with verified email)
  T('promoted superadmin (role, verified email) can read system_settings', 'ALLOW', 'get', 'system_settings/admin_emails', USER, { oldData: { emails: [] }, mocks: superadminRoleProfile }),
  T('promoted superadmin (isSuperAdmin flag, verified email) can read system_settings', 'ALLOW', 'get', 'system_settings/admin_emails', USER, { oldData: { emails: [] }, mocks: superadminFlagProfile }),
  T('promoted superadmin (role, verified email) can update another user role', 'ALLOW', 'update', 'users/user2', USER, { oldData: sup, newData: { ...sup, role: 'admin' }, mocks: superadminRoleProfile }),
  T('unverified email with role superadmin cannot read system_settings', 'DENY', 'get', 'system_settings/admin_emails', UNVERIFIED, { oldData: { emails: [] }, mocks: superadminRoleProfile }),
  T('unverified email with isSuperAdmin true cannot read system_settings', 'DENY', 'get', 'system_settings/admin_emails', UNVERIFIED, { oldData: { emails: [] }, mocks: superadminFlagProfile }),

  // Membership Hub: aifoundation_member_briefs (SuperAdmin read only; zero client writes)
  T('member briefs: guest cannot read', 'DENY', 'get', 'aifoundation_member_briefs/superadmin_global', null, { oldData: { rawNotes: 'secret' } }),
  T('member briefs: normal user cannot read', 'DENY', 'get', 'aifoundation_member_briefs/superadmin_global', USER, { oldData: { rawNotes: 'secret' } }),
  T('member briefs: admin (not superadmin) cannot read', 'DENY', 'get', 'aifoundation_member_briefs/superadmin_global', USER, { oldData: { rawNotes: 'secret' }, mocks: adminProfile }),
  T('member briefs: founding superadmin can read', 'ALLOW', 'get', 'aifoundation_member_briefs/superadmin_global', SUPER, { oldData: { rawNotes: 'secret' } }),
  T('member briefs: promoted superadmin can list', 'ALLOW', 'list', 'aifoundation_member_briefs/superadmin_global', USER, { oldData: { rawNotes: 'secret' }, mocks: superadminRoleProfile }),
  T('member briefs: unverified superadmin cannot read', 'DENY', 'get', 'aifoundation_member_briefs/superadmin_global', UNVERIFIED, { oldData: { rawNotes: 'secret' }, mocks: superadminRoleProfile }),
  T('member briefs: nobody can create from client', 'DENY', 'create', 'aifoundation_member_briefs/b1', SUPER, { newData: { rawNotes: 'x' } }),
  T('member briefs: nobody can update from client', 'DENY', 'update', 'aifoundation_member_briefs/b1', SUPER, { oldData: { rawNotes: 'x' }, newData: { rawNotes: 'y' } }),
  T('member briefs: nobody can delete from client', 'DENY', 'delete', 'aifoundation_member_briefs/b1', SUPER, { oldData: { rawNotes: 'x' } }),
  T('member briefs: subcollection stays protected', 'DENY', 'get', 'aifoundation_member_briefs/b1/history/h1', USER, { oldData: { rawNotes: 'x' } }),

  // Membership Hub: aifoundation_member_notes (owner get, SuperAdmin get/list; zero client writes)
  T('member notes: guest cannot get', 'DENY', 'get', 'aifoundation_member_notes/user1', null, { oldData: { rawNotes: 'mine' } }),
  T('member notes: owner can get own notes', 'ALLOW', 'get', 'aifoundation_member_notes/user1', USER, { oldData: { rawNotes: 'mine' } }),
  T('member notes: user cannot get another user notes', 'DENY', 'get', 'aifoundation_member_notes/user2', USER, { oldData: { rawNotes: 'theirs' } }),
  T('member notes: normal user cannot list notes', 'DENY', 'list', 'aifoundation_member_notes/user1', USER, { oldData: { rawNotes: 'mine' } }),
  T('member notes: founding superadmin can get any notes', 'ALLOW', 'get', 'aifoundation_member_notes/user2', SUPER, { oldData: { rawNotes: 'theirs' } }),
  T('member notes: promoted superadmin can list notes', 'ALLOW', 'list', 'aifoundation_member_notes/user2', USER, { oldData: { rawNotes: 'theirs' }, mocks: superadminFlagProfile }),
  T('member notes: owner cannot create directly', 'DENY', 'create', 'aifoundation_member_notes/user1', USER, { newData: { rawNotes: 'x' } }),
  T('member notes: owner cannot update directly', 'DENY', 'update', 'aifoundation_member_notes/user1', USER, { oldData: { rawNotes: 'x' }, newData: { rawNotes: 'y' } }),
  T('member notes: not even superadmin can delete directly', 'DENY', 'delete', 'aifoundation_member_notes/user1', SUPER, { oldData: { rawNotes: 'x' } }),

  // Membership Hub: aifoundation_member_appointments (SuperAdmin read only; zero client writes)
  T('member appointments: guest cannot read', 'DENY', 'get', 'aifoundation_member_appointments/apt1', null, { oldData: { title: 'Sync' } }),
  T('member appointments: normal user cannot read', 'DENY', 'get', 'aifoundation_member_appointments/apt1', USER, { oldData: { title: 'Sync' } }),
  T('member appointments: founding superadmin can read', 'ALLOW', 'get', 'aifoundation_member_appointments/apt1', SUPER, { oldData: { title: 'Sync' } }),
  T('member appointments: promoted superadmin can list', 'ALLOW', 'list', 'aifoundation_member_appointments/apt1', USER, { oldData: { title: 'Sync' }, mocks: superadminRoleProfile }),
  T('member appointments: user cannot create directly', 'DENY', 'create', 'aifoundation_member_appointments/apt1', USER, { newData: { title: 'Sync' } }),
  T('member appointments: superadmin cannot update directly', 'DENY', 'update', 'aifoundation_member_appointments/apt1', SUPER, { oldData: { title: 'Sync' }, newData: { title: 'Changed' } }),
  T('member appointments: superadmin cannot delete directly', 'DENY', 'delete', 'aifoundation_member_appointments/apt1', SUPER, { oldData: { title: 'Sync' } }),

  // Membership Hub: aifoundation_member_messages (SuperAdmin read only; zero client writes)
  T('member messages: guest cannot read', 'DENY', 'get', 'aifoundation_member_messages/mmsg1', null, { oldData: { text: 'hi' } }),
  T('member messages: normal user cannot read', 'DENY', 'get', 'aifoundation_member_messages/mmsg1', USER, { oldData: { text: 'hi' } }),
  T('member messages: founding superadmin can read', 'ALLOW', 'get', 'aifoundation_member_messages/mmsg1', SUPER, { oldData: { text: 'hi' } }),
  T('member messages: promoted superadmin can list', 'ALLOW', 'list', 'aifoundation_member_messages/mmsg1', USER, { oldData: { text: 'hi' }, mocks: superadminFlagProfile }),
  T('member messages: user cannot create directly', 'DENY', 'create', 'aifoundation_member_messages/mmsg1', USER, { newData: { text: 'hi' } }),
  T('member messages: superadmin cannot update directly', 'DENY', 'update', 'aifoundation_member_messages/mmsg1', SUPER, { oldData: { text: 'hi' }, newData: { text: 'edited' } }),
  T('member messages: superadmin cannot delete directly', 'DENY', 'delete', 'aifoundation_member_messages/mmsg1', SUPER, { oldData: { text: 'hi' } }),

  // Dynamic RBAC: aifoundation_rbac_audit (SuperAdmin read only; zero client writes)
  T('rbac audit: guest cannot read', 'DENY', 'get', 'aifoundation_rbac_audit/aud1', null, { oldData: { newRole: 'admin' } }),
  T('rbac audit: normal user cannot read', 'DENY', 'get', 'aifoundation_rbac_audit/aud1', USER, { oldData: { newRole: 'admin' } }),
  T('rbac audit: admin (not superadmin) cannot read', 'DENY', 'get', 'aifoundation_rbac_audit/aud1', USER, { oldData: { newRole: 'admin' }, mocks: adminProfile }),
  T('rbac audit: founding superadmin can read', 'ALLOW', 'get', 'aifoundation_rbac_audit/aud1', SUPER, { oldData: { newRole: 'admin' } }),
  T('rbac audit: promoted superadmin can list', 'ALLOW', 'list', 'aifoundation_rbac_audit/aud1', USER, { oldData: { newRole: 'admin' }, mocks: superadminRoleProfile }),
  T('rbac audit: unverified superadmin cannot read', 'DENY', 'get', 'aifoundation_rbac_audit/aud1', UNVERIFIED, { oldData: { newRole: 'admin' }, mocks: superadminRoleProfile }),
  T('rbac audit: user cannot create directly', 'DENY', 'create', 'aifoundation_rbac_audit/aud1', USER, { newData: { newRole: 'superadmin' } }),
  T('rbac audit: superadmin cannot update directly', 'DENY', 'update', 'aifoundation_rbac_audit/aud1', SUPER, { oldData: { newRole: 'admin' }, newData: { newRole: 'supporter' } }),
  T('rbac audit: superadmin cannot delete directly', 'DENY', 'delete', 'aifoundation_rbac_audit/aud1', SUPER, { oldData: { newRole: 'admin' } }),
];

(async () => {
  const rules = fs.readFileSync(path.join(root, 'firestore.rules'), 'utf8');
  const r = await fetch(`https://firebaserules.googleapis.com/v1/projects/${PROJECT}:test`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${await token()}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ source: { files: [{ name: 'firestore.rules', content: rules }] }, testSuite: { testCases: cases.map(c => c.tc) } })
  });
  const j = await r.json();
  if (!r.ok) { console.log('API error', r.status, JSON.stringify(j).slice(0, 800)); process.exit(2); }
  if (j.issues?.length) console.log('Compile issues:', JSON.stringify(j.issues, null, 1));
  let fail = 0;
  (j.testResults || []).forEach((t, i) => {
    const ok = t.state === 'SUCCESS'; if (!ok) fail++;
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${cases[i].name}${ok ? '' : '  ' + JSON.stringify(t.debugMessages || t.errorPosition || '')}`);
  });
  console.log(`\n${cases.length - fail}/${cases.length} passed`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e.message); process.exit(2); });
