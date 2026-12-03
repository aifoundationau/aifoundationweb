/**
 * AI Foundation - SuperAdmin RBAC & Role Management
 * Every new user first registers strictly as a 'supporter'.
 * SuperAdmins can inspect registered accounts and grant or revoke 'superadmin' / 'admin' / 'supporter' roles,
 * with founding SuperAdmins protected against demotion and every change logged to aifoundation_rbac_audit.
 */
const { z } = require('zod');

const AUDIT_COLLECTION = 'aifoundation_rbac_audit';
const USERS_COLLECTION = 'users';
const ADMINS_COLLECTION = 'admins';
const ADMIN_EMAILS_DOC = 'admin_emails';

const RoleUpdateSchema = z.object({
    targetUid: z.string().regex(/^[A-Za-z0-9_-]{4,128}$/, 'Invalid target user ID.'),
    role: z.enum(['supporter', 'admin', 'superadmin']),
    confirmRoleChange: z.literal(true)
}).strict();

function httpError(statusCode, message) {
    const err = new Error(message);
    err.statusCode = statusCode;
    return err;
}

const CLASSIFICATION = {
    supporter: 'Supporter',
    admin: 'Admin',
    superadmin: 'Superadmin'
};

function createRbacService({ firebase, now = () => Date.now() }) {
    const readUser = (uid) => typeof firebase.readDocument === 'function'
        ? firebase.readDocument(USERS_COLLECTION, uid)
        : firebase.getDocument(USERS_COLLECTION, uid).then(data => ({ ok: true, data })).catch(() => ({ ok: false }));

    async function listUsers() {
        const docs = await firebase.listDocuments(USERS_COLLECTION);
        if (!Array.isArray(docs)) throw httpError(503, 'Registered user accounts cannot be reached right now.');

        const roleRank = { superadmin: 0, admin: 1, supporter: 2 };
        const users = docs
            .filter(d => d && d.id && d.fields)
            .map(d => {
                const f = d.fields;
                const email = String(f.email || '').toLowerCase().trim();
                const isFounding = typeof firebase.isFoundingSuperAdminUser === 'function'
                    ? firebase.isFoundingSuperAdminUser(d.id, email)
                    : firebase.isSuperAdminUser(d.id, email);
                const rawRole = String(f.role || 'supporter').toLowerCase();
                const role = isFounding
                    ? 'superadmin'
                    : (rawRole === 'superadmin' || rawRole === 'super_admin' || f.isSuperAdmin === true
                        ? 'superadmin'
                        : (rawRole === 'admin' ? 'admin' : 'supporter'));
                return {
                    uid: d.id,
                    email,
                    displayName: String(f.displayName || '').trim() || (email ? email.split('@')[0] : d.id),
                    role,
                    classification: CLASSIFICATION[role],
                    isSuperAdmin: role === 'superadmin',
                    isFoundingSuperAdmin: isFounding,
                    createdAt: String(f.createdAt || f.registeredAt || ''),
                    roleUpdatedAt: String(f.roleUpdatedAt || ''),
                    roleUpdatedBy: String(f.roleUpdatedBy || '')
                };
            })
            .sort((a, b) => {
                const rDiff = (roleRank[a.role] ?? 9) - (roleRank[b.role] ?? 9);
                return rDiff !== 0 ? rDiff : a.displayName.localeCompare(b.displayName);
            });

        let auditLogs = [];
        try {
            const auditDocs = await firebase.listDocuments(AUDIT_COLLECTION);
            if (Array.isArray(auditDocs)) {
                auditLogs = auditDocs
                    .filter(d => d && d.fields)
                    .map(d => ({
                        id: d.id,
                        actorEmail: String(d.fields.actorEmail || ''),
                        targetUid: String(d.fields.targetUid || ''),
                        targetEmail: String(d.fields.targetEmail || ''),
                        previousRole: String(d.fields.previousRole || 'supporter'),
                        newRole: String(d.fields.newRole || 'supporter'),
                        createdAt: String(d.fields.createdAt || '')
                    }))
                    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
                    .slice(0, 30);
            }
        } catch (e) {
            console.warn('[RBAC] Audit list note:', e.message);
        }

        return { users, auditLogs };
    }

    async function syncAdminsListEmail(email, shouldInclude) {
        const cleanEmail = String(email || '').toLowerCase().trim();
        if (!cleanEmail) return;
        try {
            const existing = await firebase.getDocument(ADMINS_COLLECTION, ADMIN_EMAILS_DOC);
            const current = existing && Array.isArray(existing.emails)
                ? existing.emails.map(e => String(e || '').toLowerCase().trim()).filter(Boolean)
                : [];
            const nextSet = new Set(current);
            if (shouldInclude) nextSet.add(cleanEmail);
            else if (!firebase.SUPERADMIN_EMAILS.includes(cleanEmail)) nextSet.delete(cleanEmail);
            await firebase.writeDocument(ADMINS_COLLECTION, ADMIN_EMAILS_DOC, {
                emails: Array.from(nextSet),
                tag: 'aifoundation',
                businessId: '#aifoundation',
                updatedAt: new Date(now()).toISOString()
            }, true);
        } catch (e) {
            console.warn('[RBAC] Could not update admins/admin_emails:', e.message);
        }
    }

    async function setUserRole({ actor, body }) {
        if (!actor || !actor.isSuperAdmin) throw httpError(403, 'SuperAdmin access required.');
        const parsed = RoleUpdateSchema.safeParse(body || {});
        if (!parsed.success) {
            throw httpError(400, parsed.error.issues[0]?.message || 'Confirm the role change first.');
        }

        const { targetUid, role } = parsed.data;
        const readRes = await readUser(targetUid);
        if (!readRes || !readRes.ok) throw httpError(503, 'User accounts cannot be reached right now.');
        const target = readRes.data;
        if (!target) throw httpError(404, 'Registered user account not found.');

        const targetEmail = String(target.email || '').toLowerCase().trim();
        const isFounding = typeof firebase.isFoundingSuperAdminUser === 'function'
            ? firebase.isFoundingSuperAdminUser(targetUid, targetEmail)
            : firebase.isSuperAdminUser(targetUid, targetEmail);
        if (isFounding && role !== 'superadmin') {
            throw httpError(403, 'Founding SuperAdmin accounts cannot be demoted.');
        }

        const previousRole = String(target.role || 'supporter').toLowerCase();
        const ts = now();
        const nowIso = new Date(ts).toISOString();
        const update = {
            role,
            status: role,
            classification: CLASSIFICATION[role],
            isSuperAdmin: role === 'superadmin',
            roleUpdatedBy: String(actor.email || actor.uid || 'superadmin'),
            roleUpdatedAt: nowIso,
            updatedAt: nowIso
        };

        const writeRes = await firebase.writeDocument(USERS_COLLECTION, targetUid, update, true);
        if (!writeRes || !writeRes.success) throw httpError(503, 'Could not update the user role right now.');

        await syncAdminsListEmail(targetEmail, role === 'superadmin' || role === 'admin');
        if (typeof firebase.invalidateRoleCache === 'function') firebase.invalidateRoleCache(targetUid);

        const auditId = `rbac_${ts}_${Math.random().toString(36).slice(2, 8).padEnd(6, '0')}`;
        const auditEntry = {
            id: auditId,
            tag: 'aifoundation',
            businessId: '#aifoundation',
            actorUid: String(actor.uid || ''),
            actorEmail: String(actor.email || ''),
            targetUid,
            targetEmail,
            previousRole,
            newRole: role,
            createdAt: nowIso
        };
        try {
            await firebase.writeDocument(AUDIT_COLLECTION, auditId, auditEntry, false);
        } catch (e) {
            console.warn('[RBAC] Could not record audit log:', e.message);
        }

        return {
            success: true,
            user: {
                uid: targetUid,
                email: targetEmail,
                displayName: String(target.displayName || '').trim() || targetEmail || targetUid,
                role,
                classification: CLASSIFICATION[role],
                isSuperAdmin: role === 'superadmin',
                isFoundingSuperAdmin: isFounding,
                roleUpdatedAt: nowIso,
                roleUpdatedBy: update.roleUpdatedBy
            },
            auditEntry
        };
    }

    return { listUsers, setUserRole };
}

module.exports = { AUDIT_COLLECTION, RoleUpdateSchema, createRbacService };
