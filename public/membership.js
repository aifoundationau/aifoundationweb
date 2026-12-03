// AI Foundation - Annual Membership, University Access Code (SPECIAL_ACCESS_CODE), Members Hub
// (Topics Chat, SuperAdmin Notes -> AI Brief, Personal Information Box, Member Calendar & URL Messaging, RBAC)
// NOTE: Strictly builds pure DOM nodes (never using the forbidden string property).
(() => {
    'use strict';
    const $ = (id) => document.getElementById(id);
    const els = {
        section: $('membershipSection'), state: $('membershipState'), msg: $('membershipMsg'),
        join: $('membershipJoinBtn'), chat: $('membershipChatBtn'), telegram: $('membershipTelegramLink'), manage: $('membershipManageBtn'),
        accessBox: $('membershipAccessBox'), accessRow: $('membershipAccessRow'), accessInput: $('membershipAccessCodeInput'),
        verifyCodeBtn: $('membershipVerifyCodeBtn'), codeGoogleBtn: $('membershipCodeGoogleBtn'),
        dialog: $('membersChatDialog'), topics: $('membersChatTopics'), log: $('membersChatLog'),
        form: $('membersChatForm'), input: $('membersChatInput'), send: $('membersChatSend'), chatMsg: $('membersChatMsg'),
        chatTelegram: $('membersChatTelegramLink'), search: $('membersChatSearch'), searchCount: $('membersChatSearchCount'),
        tabTopics: $('membersTabTopicsBtn'), tabNotes: $('membersTabNotesBtn'), tabCalendar: $('membersTabCalendarBtn'), tabRbac: $('membersTabRbacBtn'),
        panelTopics: $('membersPanelTopics'), panelNotes: $('membersPanelNotes'), panelCalendar: $('membersPanelCalendar'), panelRbac: $('membersPanelRbac'),
        saCard: $('superadminBriefCard'), saCardToggle: $('superadminCardToggleBtn'),
        saCardChevron: $('superadminCardChevron'), saCardPreview: $('superadminCollapsedPreview'),
        saCardBody: $('superadminCardBody'), saEditorWrap: $('superadminEditorWrap'),
        saEditorToggle: $('superadminEditorToggleBtn'), saRawEditor: $('superadminRawEditor'),
        saTitleInput: $('superadminBriefTitleInput'),
        saRawInput: $('superadminRawNotesInput'), saSortBtn: $('superadminSortBriefBtn'),
        saBriefDisplay: $('superadminBriefDisplay'), saBriefMeta: $('superadminBriefMeta'),
        personalInput: $('personalRawNotesInput'), personalSaveBtn: $('personalSaveNotesBtn'), personalSortBtn: $('personalSortBriefBtn'),
        personalClearBtn: $('personalClearBtn'), personalConfirmClearBtn: $('personalConfirmClearBtn'),
        personalBriefDisplay: $('personalBriefDisplay'), personalBriefMeta: $('personalBriefMeta'),
        personalSimilar: $('personalSimilarProjects'),
        calPrevBtn: $('membersCalendarPrevBtn'), calNextBtn: $('membersCalendarNextBtn'), calTitle: $('membersCalendarTitle'), calGrid: $('membersCalendarGrid'),
        aptForm: $('membersAppointmentForm'), aptInvitee: $('appointmentInviteeSelect'), aptTitle: $('appointmentTitleInput'),
        aptDate: $('appointmentDateInput'), aptTime: $('appointmentTimeInput'), aptDuration: $('appointmentDurationSelect'),
        aptUrl: $('appointmentUrlInput'), aptCreateBtn: $('appointmentCreateBtn'), aptList: $('membersAppointmentsList'),
        dmPanel: $('membersDirectMsgPanel'), dmTarget: $('memberMsgTargetSelect'), dmLog: $('memberMsgLog'),
        dmForm: $('memberMsgForm'), dmInput: $('memberMsgInput'), dmSendBtn: $('memberMsgSendBtn'),
        rbacSearch: $('rbacUserSearchInput'), rbacList: $('rbacUsersList'), rbacAuditList: $('rbacAuditList')
    };
    if (!els.section) return;

    const PENDING_CODE_KEY = 'aif_pending_access_code';
    let status = null;
    let publicConfig = { accessCodeEnabled: true };
    let currentTopic = 'joint-projects';
    let activeHubTab = 'topics';
    let canModerate = false;
    let isSuperAdminUserFlag = false;
    let pollTimer = null;
    let verifiedPendingCode = '';
    let messages = [];
    let directoryMembers = [];
    let appointments = [];
    let directMessages = [];
    let rbacData = { users: [], auditLogs: [] };
    let latestSaBriefCount = 0;
    let latestSimilarMatches = [];
    const dismissedMatchUids = new Set();
    let calCursor = new Date();
    calCursor = new Date(calCursor.getFullYear(), calCursor.getMonth(), 1);
    let selectedCalDay = new Date().toISOString().slice(0, 10);

    try { verifiedPendingCode = sessionStorage.getItem(PENDING_CODE_KEY) || ''; } catch (_) { /* ignore */ }

    const currentUser = () => (window.firebaseService && window.firebaseService.getCurrentUser) ? window.firebaseService.getCurrentUser() : null;
    const setMsg = (el, text, isError) => { if (!el) return; el.textContent = text || ''; el.classList.toggle('is-error', Boolean(isError)); };
    const show = (el, on) => { if (el) el.hidden = !on; };

    function checkUserIsSuperAdmin() {
        const u = currentUser();
        if (!u) return false;
        if (window.firebaseService && window.firebaseService.isSuperAdminUser && window.firebaseService.isSuperAdminUser(u.uid, u.email)) return true;
        return Boolean(u.isSuperAdmin || String(u.role || '').toLowerCase() === 'superadmin');
    }

    async function api(url, options = {}) {
        const res = await fetch(url, { ...options, headers: { 'Content-Type': 'application/json', ...(options.headers || {}) } });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'Something went wrong. Please try again.');
        return data;
    }

    function formatDate(iso) {
        const d = new Date(iso);
        return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('en-AU', { day: 'numeric', month: 'long', year: 'numeric' });
    }

    async function withBusy(btn, fn) {
        if (!btn) return fn();
        btn.disabled = true;
        btn.setAttribute('aria-busy', 'true');
        try { await fn(); } finally { btn.disabled = false; btn.removeAttribute('aria-busy'); }
    }

    function setSuperAdminEditorOpen(open) {
        const allow = Boolean(open && isSuperAdminUserFlag);
        show(els.saRawEditor, allow);
        if (els.saEditorToggle) els.saEditorToggle.setAttribute('aria-expanded', String(allow));
    }

    function setSuperAdminCardOpen(open) {
        const nextOpen = Boolean(open);
        show(els.saCardBody, nextOpen);
        if (els.saCard) els.saCard.classList.toggle('is-collapsed', !nextOpen);
        if (els.saCardToggle) els.saCardToggle.setAttribute('aria-expanded', String(nextOpen));
        if (els.saCardChevron) els.saCardChevron.className = nextOpen ? 'fa-solid fa-chevron-down' : 'fa-solid fa-chevron-right';
        if (els.saBriefMeta) {
            els.saBriefMeta.textContent = nextOpen
                ? 'Collapse'
                : (latestSaBriefCount ? `${latestSaBriefCount} brief${latestSaBriefCount === 1 ? '' : 's'} · Expand` : 'Expand');
        }
        if (!nextOpen) setSuperAdminEditorOpen(false);
    }

    function render() {
        const signedIn = Boolean(currentUser());
        const member = Boolean(status && status.isMember);
        const complimentary = Boolean(status && status.status === 'complimentary');
        const accessGrant = Boolean(status && status.status === 'access_code');
        isSuperAdminUserFlag = complimentary || checkUserIsSuperAdmin();

        const hasVerifiedCode = Boolean(verifiedPendingCode);
        show(els.join, !member && !hasVerifiedCode);
        if (els.join && els.join.querySelector('span')) {
            els.join.querySelector('span').textContent = signedIn ? 'Join for $90/year' : 'Sign in to join';
        }
        const allowCodeBox = !member && (status ? status.accessCodeEnabled !== false : publicConfig.accessCodeEnabled !== false);
        show(els.accessBox, allowCodeBox);
        show(els.accessRow, !member && !hasVerifiedCode);
        show(els.codeGoogleBtn, !member && hasVerifiedCode);

        show(els.chat, member);
        show(els.telegram, member && Boolean(status.telegramUrl));
        if (member && status.telegramUrl) els.telegram.href = status.telegramUrl;
        show(els.chatTelegram, member && Boolean(status.telegramUrl));
        if (els.chatTelegram && member && status.telegramUrl) els.chatTelegram.href = status.telegramUrl;
        show(els.manage, Boolean(status && status.status !== 'none' && !complimentary && !accessGrant));
        show(els.tabRbac, isSuperAdminUserFlag);
        show(els.saEditorWrap, isSuperAdminUserFlag);
        if (!isSuperAdminUserFlag) setSuperAdminEditorOpen(false);

        if (complimentary) {
            els.state.textContent = 'Complimentary SuperAdmin membership · no charge';
        } else if (accessGrant) {
            els.state.textContent = 'Active University Student & Staff Membership · no payment required';
        } else if (member) {
            const end = formatDate(status.currentPeriodEnd);
            els.state.textContent = status.cancelAtPeriodEnd ? `Member until ${end} (not renewing)` : `Active member · renews ${end}`;
        } else if (status && status.status === 'past_due') {
            els.state.textContent = 'Your renewal payment failed. Update your card in Manage membership to restore access.';
        } else {
            els.state.textContent = '';
        }
    }

    async function loadPublicConfig() {
        try {
            publicConfig = await api('/api/membership/config');
            render();
        } catch (_) { /* keep defaults */ }
    }

    async function loadStatus() {
        if (!currentUser()) { status = null; render(); return; }
        try {
            status = await api('/api/membership');
            if (status && status.isMember && verifiedPendingCode) {
                verifiedPendingCode = '';
                try { sessionStorage.removeItem(PENDING_CODE_KEY); } catch (_) {}
            } else if (verifiedPendingCode && status && !status.isMember) {
                try {
                    status = await api('/api/membership/redeem-access-code', {
                        method: 'POST',
                        body: JSON.stringify({ accessCode: verifiedPendingCode })
                    });
                    verifiedPendingCode = '';
                    try { sessionStorage.removeItem(PENDING_CODE_KEY); } catch (_) {}
                    setMsg(els.msg, 'University access code activated! Welcome to the Members Hub.', false);
                } catch (redeemErr) {
                    verifiedPendingCode = '';
                    try { sessionStorage.removeItem(PENDING_CODE_KEY); } catch (_) {}
                    setMsg(els.msg, redeemErr.message, true);
                }
            }
        } catch (e) {
            status = null;
            setMsg(els.msg, e.message, true);
        }
        render();
    }

    async function handleReturn() {
        const params = new URLSearchParams(window.location.search);
        const result = params.get('membership');
        if (!result) return;
        const sessionId = params.get('session_id') || '';
        params.delete('membership'); params.delete('session_id');
        const clean = window.location.pathname + (params.toString() ? `?${params}` : '') + window.location.hash;
        window.history.replaceState(null, '', clean);
        if (result === 'cancelled') { setMsg(els.msg, 'Payment cancelled. Nothing was charged.'); return; }
        if (result !== 'success' || !sessionId) return;
        setMsg(els.msg, 'Confirming your membership…');
        try {
            status = await api('/api/membership/confirm', { method: 'POST', body: JSON.stringify({ sessionId }) });
            setMsg(els.msg, status.isMember ? 'Welcome! Your membership is active.' : 'Payment received. Your membership will be active in a moment.');
            render();
        } catch (e) {
            setMsg(els.msg, e.message, true);
        }
    }

    els.join.addEventListener('click', () => withBusy(els.join, async () => {
        setMsg(els.msg, '');
        try {
            if (!currentUser()) {
                if (!window.firebaseService || !window.firebaseService.signInWithGoogle) throw new Error('Sign-in is loading. Please try again in a moment.');
                await window.firebaseService.signInWithGoogle();
                await loadStatus();
                if (status && status.isMember) return;
            }
            const { url } = await api('/api/membership/checkout', { method: 'POST', body: JSON.stringify({ returnPath: window.location.pathname }) });
            if (!/^https:\/\/checkout\.stripe\.com\//.test(url)) throw new Error('Could not open the payment page.');
            window.location.assign(url);
        } catch (e) {
            if (e && e.code === 'auth/popup-closed-by-user') return;
            setMsg(els.msg, e.message, true);
        }
    }));

    if (els.verifyCodeBtn) {
        els.verifyCodeBtn.addEventListener('click', () => withBusy(els.verifyCodeBtn, async () => {
            setMsg(els.msg, '');
            const code = (els.accessInput ? els.accessInput.value : '').trim();
            if (!code) { setMsg(els.msg, 'Enter the university student/staff access code first.', true); return; }
            try {
                if (currentUser()) {
                    status = await api('/api/membership/redeem-access-code', { method: 'POST', body: JSON.stringify({ accessCode: code }) });
                    if (els.accessInput) els.accessInput.value = '';
                    setMsg(els.msg, 'University access code activated! Welcome to the Members Hub.');
                    render();
                } else {
                    await api('/api/membership/verify-access-code', { method: 'POST', body: JSON.stringify({ accessCode: code }) });
                    verifiedPendingCode = code;
                    try { sessionStorage.setItem(PENDING_CODE_KEY, code); } catch (_) {}
                    if (els.accessInput) els.accessInput.value = '';
                    setMsg(els.msg, 'Access code accepted! Click Register with Google to finish (no payment form).');
                    render();
                }
            } catch (e) {
                setMsg(els.msg, e.message, true);
            }
        }));
    }

    if (els.codeGoogleBtn) {
        els.codeGoogleBtn.addEventListener('click', () => withBusy(els.codeGoogleBtn, async () => {
            setMsg(els.msg, '');
            try {
                if (!window.firebaseService || !window.firebaseService.signInWithGoogle) throw new Error('Sign-in is loading. Please try again in a moment.');
                await window.firebaseService.signInWithGoogle();
                await loadStatus();
            } catch (e) {
                if (e && e.code === 'auth/popup-closed-by-user') return;
                setMsg(els.msg, e.message, true);
            }
        }));
    }

    els.manage.addEventListener('click', () => withBusy(els.manage, async () => {
        try {
            const { url } = await api('/api/membership/portal', { method: 'POST', body: '{}' });
            if (!/^https:\/\/billing\.stripe\.com\//.test(url)) throw new Error('Could not open membership management.');
            window.location.assign(url);
        } catch (e) { setMsg(els.msg, e.message, true); }
    }));

    // ---- Shared Safe Text + URL Link Renderer (pure DOM nodes only) ----
    function appendHighlighted(parent, text, term) {
        if (!text) return;
        if (!term) { parent.append(document.createTextNode(text)); return; }
        const lower = text.toLowerCase();
        let i = 0;
        let hit = lower.indexOf(term);
        while (hit !== -1) {
            if (hit > i) parent.append(document.createTextNode(text.slice(i, hit)));
            const mark = document.createElement('mark');
            mark.textContent = text.slice(hit, hit + term.length);
            parent.append(mark);
            i = hit + term.length;
            hit = lower.indexOf(term, i);
        }
        if (i < text.length) parent.append(document.createTextNode(text.slice(i)));
    }

    function splitTrailingPunctuation(token) {
        let urlPart = token;
        let tail = '';
        while (urlPart.length) {
            if (/[.,!?;:]$/.test(urlPart)) { tail = urlPart.slice(-1) + tail; urlPart = urlPart.slice(0, -1); continue; }
            if (urlPart.endsWith(')') && (urlPart.match(/\)/g) || []).length > (urlPart.match(/\(/g) || []).length) {
                tail = ')' + tail; urlPart = urlPart.slice(0, -1); continue;
            }
            break;
        }
        return [urlPart, tail];
    }

    function renderMessageText(el, text, term = '') {
        if (!el) return;
        el.replaceChildren();
        const raw = String(text || '');
        const urlPattern = /((?:https?:\/\/|www\.)[^\s<>"']+)/gi;
        let cursor = 0;
        let match;
        while ((match = urlPattern.exec(raw)) !== null) {
            if (match.index > cursor) appendHighlighted(el, raw.slice(cursor, match.index), term);
            const [rawUrl, tail] = splitTrailingPunctuation(match[0]);
            const candidate = /^www\./i.test(rawUrl) ? `https://${rawUrl}` : rawUrl;
            let parsed = null;
            try {
                const u = new URL(candidate);
                if (u.protocol === 'http:' || u.protocol === 'https:') parsed = u;
            } catch (_) { parsed = null; }
            if (parsed && rawUrl) {
                const link = document.createElement('a');
                link.className = 'members-chat-link';
                link.href = parsed.href;
                link.target = '_blank';
                link.rel = 'noopener noreferrer';
                appendHighlighted(link, rawUrl, term);
                el.append(link);
                if (tail) appendHighlighted(el, tail, term);
            } else {
                appendHighlighted(el, match[0], term);
            }
            cursor = match.index + match[0].length;
        }
        if (cursor < raw.length) appendHighlighted(el, raw.slice(cursor), term);
    }

    function twoStepDelete(onConfirm, labelText = 'Delete', confirmText = 'Confirm delete') {
        const wrap = document.createElement('div');
        wrap.className = 'members-chat-delete';
        const del = document.createElement('button');
        del.type = 'button';
        del.className = 'members-chat-del-btn';
        del.textContent = labelText;
        del.dataset.agentId = 'members-chat-delete';
        del.dataset.testid = 'members-chat-delete';
        const cancel = document.createElement('button');
        cancel.type = 'button';
        cancel.className = 'members-chat-del-btn';
        cancel.textContent = 'Cancel';
        cancel.hidden = true;
        const confirmBtn = document.createElement('button');
        confirmBtn.type = 'button';
        confirmBtn.className = 'members-chat-del-btn is-danger';
        confirmBtn.textContent = confirmText;
        confirmBtn.hidden = true;
        confirmBtn.dataset.agentId = 'members-chat-confirm-delete';
        confirmBtn.dataset.testid = 'members-chat-confirm-delete';
        del.addEventListener('click', () => { del.hidden = true; cancel.hidden = false; confirmBtn.hidden = false; cancel.focus(); });
        cancel.addEventListener('click', () => { del.hidden = false; cancel.hidden = true; confirmBtn.hidden = true; del.focus(); });
        confirmBtn.addEventListener('click', () => withBusy(confirmBtn, onConfirm));
        wrap.append(del, cancel, confirmBtn);
        return wrap;
    }

    // ---- Hub Tab Switching ----
    function switchHubTab(tabId) {
        activeHubTab = tabId;
        const map = [
            ['topics', els.tabTopics, els.panelTopics],
            ['notes', els.tabNotes, els.panelNotes],
            ['calendar', els.tabCalendar, els.panelCalendar],
            ['rbac', els.tabRbac, els.panelRbac]
        ];
        map.forEach(([id, btn, panel]) => {
            const on = id === tabId;
            if (btn) btn.setAttribute('aria-selected', String(on));
            show(panel, on);
        });
        setMsg(els.chatMsg, '');
        if (tabId === 'notes') { setSuperAdminCardOpen(false); loadNotesAndBriefs(); }
        if (tabId === 'calendar') loadCalendarAndDirectory();
        if (tabId === 'rbac' && isSuperAdminUserFlag) loadRbacUsers();
    }
    [els.tabTopics, els.tabNotes, els.tabCalendar, els.tabRbac].forEach(btn => {
        if (btn) btn.addEventListener('click', () => switchHubTab(btn.dataset.hubTab));
    });

    // ---- Topics Chat ----
    function renderTopics() {
        els.topics.replaceChildren(...((status && status.topics) || []).map(t => {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = 'members-chat-topic';
            b.setAttribute('role', 'tab');
            b.setAttribute('aria-selected', String(t.id === currentTopic));
            b.dataset.agentId = `members-chat-topic-${t.id}`;
            b.dataset.testid = `members-chat-topic-${t.id}`;
            b.textContent = t.label;
            b.addEventListener('click', () => { currentTopic = t.id; renderTopics(); loadMessages(true); });
            return b;
        }));
    }

    function messageItem(m, term = '') {
        const li = document.createElement('li');
        li.className = `members-chat-item${m.mine ? ' is-mine' : ''}`;
        li.dataset.id = m.id;
        const meta = document.createElement('div');
        meta.className = 'members-chat-meta';
        const when = new Date(m.createdAt);
        meta.textContent = `${m.mine ? 'You' : m.authorName} · ${Number.isNaN(when.getTime()) ? '' : when.toLocaleString('en-AU', { dateStyle: 'medium', timeStyle: 'short' })}`;
        const text = document.createElement('p');
        text.className = 'members-chat-text';
        renderMessageText(text, m.text, term);
        li.append(meta, text);
        if (canModerate) {
            li.append(twoStepDelete(async () => {
                try {
                    await api(`/api/members-chat/${encodeURIComponent(m.id)}`, { method: 'DELETE', body: JSON.stringify({ confirmDelete: true }) });
                    messages = messages.filter(x => x.id !== m.id);
                    renderLog(false);
                } catch (e) { setMsg(els.chatMsg, e.message, true); }
            }));
        }
        return li;
    }

    const searchTerm = () => (els.search ? els.search.value.trim().toLowerCase() : '');
    function renderLog(scrollToEnd) {
        const term = searchTerm();
        const shown = term
            ? messages.filter(m => m.text.toLowerCase().includes(term) || String(m.authorName).toLowerCase().includes(term))
            : messages;
        const nearEnd = els.log.scrollHeight - els.log.scrollTop - els.log.clientHeight < 60;
        els.log.replaceChildren(...shown.map(m => messageItem(m, term)));
        if (!shown.length) {
            const empty = document.createElement('li');
            empty.className = 'members-chat-empty';
            empty.textContent = term ? 'No messages match your search.' : 'No messages yet. Start the conversation!';
            els.log.append(empty);
        }
        if (els.searchCount) els.searchCount.textContent = term ? `${shown.length} of ${messages.length}` : '';
        if (!term && (scrollToEnd || nearEnd)) els.log.scrollTop = els.log.scrollHeight;
    }

    async function loadMessages(scrollToEnd) {
        try {
            const data = await api(`/api/members-chat?topic=${encodeURIComponent(currentTopic)}`);
            canModerate = Boolean(data.canModerate);
            messages = Array.isArray(data.messages) ? data.messages : [];
            renderLog(scrollToEnd);
        } catch (e) { setMsg(els.chatMsg, e.message, true); }
    }

    // ---- Notes & AI Brief + Project Matching ----
    function renderBriefBox(container, text, emptyFallback) {
        if (!container) return;
        const body = String(text || '').trim();
        if (!body) {
            const p = document.createElement('p');
            p.className = 'members-brief-empty';
            p.textContent = emptyFallback;
            container.replaceChildren(p);
            return;
        }
        const pre = document.createElement('div');
        pre.className = 'members-brief-text';
        renderMessageText(pre, body);
        container.replaceChildren(pre);
    }

    function renderSuperAdminBriefs(briefsList, fallbackBrief) {
        if (!els.saBriefDisplay) return;
        const items = Array.isArray(briefsList) && briefsList.length
            ? briefsList
            : (fallbackBrief && fallbackBrief.sortedBrief ? [fallbackBrief] : []);
        if (!items.length) {
            const p = document.createElement('p');
            p.className = 'members-brief-empty';
            p.textContent = 'No SuperAdmin updates posted yet.';
            els.saBriefDisplay.replaceChildren(p);
            return;
        }
        const listEl = document.createElement('div');
        listEl.className = 'members-sa-collapse-list';
        items.forEach(b => {
            const card = document.createElement('div');
            card.className = 'members-sa-collapse-item';
            const head = document.createElement('div');
            head.className = 'members-sa-collapse-head';

            const toggleBtn = document.createElement('button');
            toggleBtn.type = 'button';
            toggleBtn.className = 'members-sa-toggle-btn';
            toggleBtn.setAttribute('aria-expanded', 'false');
            toggleBtn.dataset.agentId = 'superadmin-brief-toggle-btn';
            toggleBtn.dataset.testid = 'superadmin-brief-toggle-btn';

            const icon = document.createElement('i');
            icon.className = 'fa-solid fa-chevron-right';
            icon.setAttribute('aria-hidden', 'true');
            const titleSpan = document.createElement('span');
            titleSpan.className = 'members-sa-short-title';
            titleSpan.textContent = b.shortTitle || 'SuperAdmin Update';
            const hintSpan = document.createElement('span');
            hintSpan.className = 'members-sa-expand-hint';
            hintSpan.textContent = 'Expand';
            toggleBtn.append(icon, titleSpan, hintSpan);
            head.append(toggleBtn);

            const bodyDiv = document.createElement('div');
            bodyDiv.className = 'members-sa-collapse-body';
            bodyDiv.hidden = true;
            const metaDiv = document.createElement('div');
            metaDiv.className = 'members-sa-item-meta';
            metaDiv.textContent = b.updatedAt
                ? `Updated ${formatDate(b.updatedAt)} · ${b.modelUsed || 'AI sorted'}`
                : (b.modelUsed || 'AI sorted');
            const textDiv = document.createElement('div');
            textDiv.className = 'members-brief-text';
            renderMessageText(textDiv, b.sortedBrief);
            bodyDiv.append(metaDiv, textDiv);

            if (isSuperAdminUserFlag && b.id) {
                bodyDiv.append(twoStepDelete(async () => {
                    try {
                        await api(`/api/members-hub/superadmin-brief/${encodeURIComponent(b.id)}`, {
                            method: 'DELETE',
                            body: JSON.stringify({ confirmDelete: true })
                        });
                        await loadNotesAndBriefs();
                        setMsg(els.chatMsg, 'SuperAdmin brief deleted.');
                    } catch (e) { setMsg(els.chatMsg, e.message, true); }
                }));
            }

            toggleBtn.addEventListener('click', () => {
                const nextOpen = bodyDiv.hidden;
                bodyDiv.hidden = !nextOpen;
                toggleBtn.setAttribute('aria-expanded', String(nextOpen));
                hintSpan.textContent = nextOpen ? 'Collapse' : 'Expand';
                icon.className = nextOpen ? 'fa-solid fa-chevron-down' : 'fa-solid fa-chevron-right';
            });

            card.append(head, bodyDiv);
            listEl.append(card);
        });
        els.saBriefDisplay.replaceChildren(listEl);
    }

    async function openDirectMessageWithPeer(peerUid, displayName) {
        switchHubTab('calendar');
        await loadCalendarAndDirectory();
        if (els.dmTarget) {
            const targetVal = `peer:${peerUid}`;
            if (![...els.dmTarget.options].some(o => o.value === targetVal)) {
                const opt = document.createElement('option');
                opt.value = targetVal;
                opt.textContent = `Direct Message: ${displayName}`;
                els.dmTarget.append(opt);
            }
            els.dmTarget.value = targetVal;
        }
        await loadDirectMessages();
        if (els.dmPanel && typeof els.dmPanel.scrollIntoView === 'function') {
            els.dmPanel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
        if (els.dmInput) {
            if (!els.dmInput.value.trim()) {
                els.dmInput.value = `Hi ${displayName}, AI Brief noticed we are working on similar projects — would you like to connect?`;
            }
            els.dmInput.focus();
        }
    }

    function renderSimilarProjects(matches) {
        latestSimilarMatches = Array.isArray(matches) ? matches : [];
        if (!els.personalSimilar) return;
        const visible = latestSimilarMatches.filter(m => m && m.peerUid && !dismissedMatchUids.has(m.peerUid));
        if (!visible.length) {
            els.personalSimilar.replaceChildren();
            show(els.personalSimilar, false);
            return;
        }
        const heading = document.createElement('h4');
        heading.className = 'members-similar-heading';
        const headingIcon = document.createElement('i');
        headingIcon.className = 'fa-solid fa-people-arrows';
        headingIcon.setAttribute('aria-hidden', 'true');
        heading.append(headingIcon, ' Similar Member Projects Found');

        const cards = visible.map(m => {
            const card = document.createElement('div');
            card.className = 'members-match-card';
            card.dataset.testid = 'similar-project-card';

            const nameEl = document.createElement('strong');
            nameEl.textContent = `${m.displayName || 'Member'} (${m.roleLabel || 'Member'})`;

            const summaryEl = document.createElement('p');
            summaryEl.className = 'members-match-summary';
            summaryEl.textContent = m.projectSummary || '';

            const questionEl = document.createElement('p');
            questionEl.className = 'members-match-question';
            questionEl.textContent = `Do you wish to message ${m.displayName || 'this member'} about their project?`;

            const btnRow = document.createElement('div');
            btnRow.className = 'members-hub-btn-row';

            const yesBtn = document.createElement('button');
            yesBtn.type = 'button';
            yesBtn.className = 'membership-btn membership-btn-primary';
            yesBtn.textContent = `Yes, message ${m.displayName || 'Member'}`;
            yesBtn.dataset.agentId = 'match-message-yes-btn';
            yesBtn.dataset.testid = 'match-message-yes-btn';
            yesBtn.setAttribute('aria-label', `Message ${m.displayName || 'Member'}`);
            yesBtn.addEventListener('click', () => withBusy(yesBtn, () => openDirectMessageWithPeer(m.peerUid, m.displayName || 'Member')));

            const noBtn = document.createElement('button');
            noBtn.type = 'button';
            noBtn.className = 'members-chat-del-btn';
            noBtn.textContent = 'Not now';
            noBtn.dataset.agentId = 'match-message-dismiss-btn';
            noBtn.dataset.testid = 'match-message-dismiss-btn';
            noBtn.setAttribute('aria-label', `Dismiss match for ${m.displayName || 'Member'}`);
            noBtn.addEventListener('click', () => {
                dismissedMatchUids.add(m.peerUid);
                renderSimilarProjects(latestSimilarMatches);
            });

            btnRow.append(yesBtn, noBtn);
            card.append(nameEl, summaryEl, questionEl, btnRow);
            return card;
        });

        els.personalSimilar.replaceChildren(heading, ...cards);
        show(els.personalSimilar, true);
    }

    if (els.saCardToggle) {
        els.saCardToggle.addEventListener('click', () => setSuperAdminCardOpen(Boolean(els.saCardBody && els.saCardBody.hidden)));
    }
    if (els.saEditorToggle) {
        els.saEditorToggle.addEventListener('click', () => setSuperAdminEditorOpen(Boolean(els.saRawEditor && els.saRawEditor.hidden)));
    }

    async function loadNotesAndBriefs() {
        try {
            const data = await api('/api/members-hub/notes');
            const sa = data.superadminBrief || {};
            const briefsList = Array.isArray(data.superadminBriefs) ? data.superadminBriefs : [];
            latestSaBriefCount = briefsList.length || (sa.sortedBrief ? 1 : 0);
            renderSuperAdminBriefs(briefsList, sa);
            if (els.saCardPreview) {
                const topTitle = (briefsList[0] && briefsList[0].shortTitle) || sa.shortTitle || '';
                els.saCardPreview.textContent = topTitle || 'No updates yet · click to expand';
            }
            if (!els.saCardBody || els.saCardBody.hidden) setSuperAdminCardOpen(false);
            else if (els.saBriefMeta) els.saBriefMeta.textContent = 'Collapse';

            const p = data.personalBox || {};
            if (els.personalInput && typeof p.rawNotes === 'string') els.personalInput.value = p.rawNotes;
            renderBriefBox(els.personalBriefDisplay, p.sortedBrief, 'Save updates or click "Sort Updates into AI Brief" to organise and match similar projects.');
            if (els.personalBriefMeta) {
                els.personalBriefMeta.textContent = p.updatedAt
                    ? `Saved ${formatDate(p.updatedAt)} · ${p.modelUsed || 'private'}`
                    : 'Your updates & project matching';
            }
            renderSimilarProjects(data.similarProjects || []);
        } catch (e) {
            setMsg(els.chatMsg, e.message, true);
        }
    }

    if (els.saSortBtn) {
        els.saSortBtn.addEventListener('click', () => withBusy(els.saSortBtn, async () => {
            const rawNotes = (els.saRawInput ? els.saRawInput.value : '').trim();
            const title = (els.saTitleInput ? els.saTitleInput.value : '').trim();
            if (!rawNotes) { setMsg(els.chatMsg, 'Enter notes or updates to sort first.', true); return; }
            setMsg(els.chatMsg, 'Sorting notes into AI Brief...');
            try {
                const payload = title ? { title, rawNotes, sortWithAi: true } : { rawNotes, sortWithAi: true };
                const res = await api('/api/members-hub/superadmin-brief', { method: 'POST', body: JSON.stringify(payload) });
                if (els.saTitleInput) els.saTitleInput.value = '';
                if (els.saRawInput) els.saRawInput.value = '';
                setSuperAdminEditorOpen(false);
                setSuperAdminCardOpen(false);
                await loadNotesAndBriefs();
                setMsg(els.chatMsg, res.hadSecrets ? 'AI Brief updated (sensitive tokens were automatically scrubbed).' : 'SuperAdmin AI Brief added (collapsed for members).');
            } catch (e) { setMsg(els.chatMsg, e.message, true); }
        }));
    }

    async function savePersonal(sortWithAi) {
        const rawNotes = (els.personalInput ? els.personalInput.value : '').trim();
        if (!rawNotes) { setMsg(els.chatMsg, 'Write your project updates or notes first.', true); return; }
        setMsg(els.chatMsg, sortWithAi ? 'Reading updates and finding similar projects with AI...' : 'Saving your updates...');
        try {
            dismissedMatchUids.clear();
            const res = await api('/api/members-hub/personal-notes', { method: 'POST', body: JSON.stringify({ rawNotes, sortWithAi }) });
            renderBriefBox(els.personalBriefDisplay, res.personalBox.sortedBrief, 'Updates saved without AI sorting yet.');
            if (els.personalBriefMeta) els.personalBriefMeta.textContent = `Saved just now · ${res.personalBox.modelUsed || 'private'}`;
            renderSimilarProjects(res.similarProjects || []);
            const matchNote = Array.isArray(res.similarProjects) && res.similarProjects.length
                ? ` Found ${res.similarProjects.length} similar project${res.similarProjects.length === 1 ? '' : 's'} below!`
                : '';
            setMsg(els.chatMsg, (res.hadSecrets ? 'Saved (sensitive secrets were automatically scrubbed).' : (sortWithAi ? 'Updates sorted into AI Brief!' : 'Updates saved.')) + matchNote);
        } catch (e) { setMsg(els.chatMsg, e.message, true); }
    }
    if (els.personalSaveBtn) els.personalSaveBtn.addEventListener('click', () => withBusy(els.personalSaveBtn, () => savePersonal(false)));
    if (els.personalSortBtn) els.personalSortBtn.addEventListener('click', () => withBusy(els.personalSortBtn, () => savePersonal(true)));
    if (els.personalClearBtn && els.personalConfirmClearBtn) {
        els.personalClearBtn.addEventListener('click', () => {
            show(els.personalClearBtn, false);
            show(els.personalConfirmClearBtn, true);
            els.personalConfirmClearBtn.focus();
        });
        els.personalConfirmClearBtn.addEventListener('click', () => withBusy(els.personalConfirmClearBtn, async () => {
            try {
                await api('/api/members-hub/personal-notes', { method: 'DELETE', body: JSON.stringify({ confirmDelete: true }) });
                if (els.personalInput) els.personalInput.value = '';
                renderBriefBox(els.personalBriefDisplay, '', 'Updates & AI Brief cleared.');
                renderSimilarProjects([]);
                show(els.personalConfirmClearBtn, false);
                show(els.personalClearBtn, true);
                setMsg(els.chatMsg, 'Updates & AI Brief deleted.');
            } catch (e) { setMsg(els.chatMsg, e.message, true); }
        }));
    }

    // ---- Calendar, Appointments & Attached URL Messaging ----
    function renderCalendarGrid() {
        if (!els.calGrid || !els.calTitle) return;
        const year = calCursor.getFullYear();
        const month = calCursor.getMonth();
        els.calTitle.textContent = calCursor.toLocaleDateString('en-AU', { month: 'long', year: 'numeric' });
        const aptDates = new Set(appointments.map(a => String(a.startAt || '').slice(0, 10)));
        const firstDay = new Date(year, month, 1).getDay();
        const daysInMonth = new Date(year, month + 1, 0).getDate();

        const cells = [];
        ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].forEach(d => {
            const hd = document.createElement('div');
            hd.className = 'members-cal-dow';
            hd.textContent = d;
            cells.push(hd);
        });
        for (let i = 0; i < firstDay; i++) cells.push(document.createElement('div'));
        for (let day = 1; day <= daysInMonth; day++) {
            const isoDay = `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = `members-cal-day${isoDay === selectedCalDay ? ' is-selected' : ''}${aptDates.has(isoDay) ? ' has-apt' : ''}`;
            btn.textContent = String(day);
            btn.addEventListener('click', () => {
                selectedCalDay = isoDay;
                if (els.aptDate) els.aptDate.value = isoDay;
                renderCalendarGrid();
            });
            cells.push(btn);
        }
        els.calGrid.replaceChildren(...cells);
        if (els.aptDate && !els.aptDate.value) els.aptDate.value = selectedCalDay;
    }

    function populateMemberSelects() {
        const me = currentUser();
        const peers = directoryMembers.filter(m => !me || m.uid !== me.uid);
        if (els.aptInvitee) {
            const prev = els.aptInvitee.value;
            const opts = [];
            const def = document.createElement('option');
            def.value = '';
            def.textContent = peers.length ? 'Select user to meet with...' : 'No other active members yet';
            opts.push(def);
            peers.forEach(p => {
                const o = document.createElement('option');
                o.value = p.uid;
                o.textContent = `${p.displayName} (${p.roleLabel})`;
                opts.push(o);
            });
            els.aptInvitee.replaceChildren(...opts);
            if (prev) els.aptInvitee.value = prev;
        }
        if (els.dmTarget) {
            const prev = els.dmTarget.value;
            const opts = [];
            appointments.forEach(a => {
                const o = document.createElement('option');
                o.value = `apt:${a.id}`;
                o.textContent = `Appointment: ${a.title} (${a.organizerName} ↔ ${a.inviteeName})`;
                opts.push(o);
            });
            peers.forEach(p => {
                const o = document.createElement('option');
                o.value = `peer:${p.uid}`;
                o.textContent = `Direct Message: ${p.displayName} (${p.roleLabel})`;
                opts.push(o);
            });
            if (!opts.length) {
                const o = document.createElement('option');
                o.value = '';
                o.textContent = 'Select a member or appointment';
                opts.push(o);
            }
            els.dmTarget.replaceChildren(...opts);
            if (prev && [...opts].some(o => o.value === prev)) els.dmTarget.value = prev;
        }
    }

    function renderAppointmentsList() {
        if (!els.aptList) return;
        if (!appointments.length) {
            const li = document.createElement('li');
            li.className = 'members-chat-empty';
            li.textContent = 'No appointments scheduled yet.';
            els.aptList.replaceChildren(li);
            return;
        }
        els.aptList.replaceChildren(...appointments.map(a => {
            const li = document.createElement('li');
            li.className = 'members-apt-item';
            const top = document.createElement('div');
            top.className = 'members-apt-top';
            const title = document.createElement('strong');
            title.textContent = `${a.title} (${a.status})`;
            const when = document.createElement('span');
            when.className = 'members-apt-when';
            when.textContent = `${new Date(a.startAt).toLocaleString('en-AU', { dateStyle: 'medium', timeStyle: 'short' })} · ${a.durationMinutes}m`;
            top.append(title, when);
            const people = document.createElement('div');
            people.className = 'members-apt-people';
            people.textContent = `${a.organizerName} with ${a.inviteeName}`;
            li.append(top, people);
            if (a.meetingUrl) {
                const link = document.createElement('a');
                link.className = 'members-chat-link';
                link.href = a.meetingUrl;
                link.target = '_blank';
                link.rel = 'noopener noreferrer';
                link.textContent = a.meetingUrl;
                li.append(link);
            }
            const actions = document.createElement('div');
            actions.className = 'members-hub-btn-row';
            const msgBtn = document.createElement('button');
            msgBtn.type = 'button';
            msgBtn.className = 'members-chat-del-btn';
            msgBtn.textContent = 'Open Messages';
            msgBtn.addEventListener('click', () => {
                if (els.dmTarget) els.dmTarget.value = `apt:${a.id}`;
                loadDirectMessages();
                if (els.dmInput) els.dmInput.focus();
            });
            actions.append(msgBtn);
            if (a.canRespond && a.status === 'pending') {
                const acc = document.createElement('button');
                acc.type = 'button';
                acc.className = 'members-chat-del-btn';
                acc.textContent = 'Accept';
                acc.addEventListener('click', () => respondAppointment(a.id, 'accepted'));
                const dec = document.createElement('button');
                dec.type = 'button';
                dec.className = 'members-chat-del-btn';
                dec.textContent = 'Decline';
                dec.addEventListener('click', () => respondAppointment(a.id, 'declined'));
                actions.append(acc, dec);
            }
            if (a.canDelete) {
                actions.append(twoStepDelete(() => deleteAppointmentById(a.id)));
            }
            li.append(actions);
            return li;
        }));
    }

    async function respondAppointment(id, nextStatus) {
        try {
            await api(`/api/members-hub/appointments/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ status: nextStatus }) });
            await loadCalendarAndDirectory();
        } catch (e) { setMsg(els.chatMsg, e.message, true); }
    }

    async function deleteAppointmentById(id) {
        try {
            await api(`/api/members-hub/appointments/${encodeURIComponent(id)}`, { method: 'DELETE', body: JSON.stringify({ confirmDelete: true }) });
            appointments = appointments.filter(x => x.id !== id);
            renderCalendarGrid();
            renderAppointmentsList();
            populateMemberSelects();
        } catch (e) { setMsg(els.chatMsg, e.message, true); }
    }

    function parseTargetValue() {
        const val = els.dmTarget ? els.dmTarget.value : '';
        if (val.startsWith('apt:')) return { appointmentId: val.slice(4) };
        if (val.startsWith('peer:')) return { peerUid: val.slice(5) };
        return null;
    }

    function renderDirectMessages() {
        if (!els.dmLog) return;
        if (!directMessages.length) {
            const empty = document.createElement('li');
            empty.className = 'members-chat-empty';
            empty.textContent = 'No messages yet. Share a note or https:// URL below (document uploads are disabled).';
            els.dmLog.replaceChildren(empty);
            return;
        }
        els.dmLog.replaceChildren(...directMessages.map(m => {
            const li = document.createElement('li');
            li.className = `members-chat-item${m.mine ? ' is-mine' : ''}`;
            const meta = document.createElement('div');
            meta.className = 'members-chat-meta';
            meta.textContent = `${m.mine ? 'You' : m.senderName} · ${new Date(m.createdAt).toLocaleString('en-AU', { dateStyle: 'medium', timeStyle: 'short' })}`;
            const p = document.createElement('p');
            p.className = 'members-chat-text';
            renderMessageText(p, m.text);
            li.append(meta, p);
            if (m.canDelete) {
                li.append(twoStepDelete(async () => {
                    try {
                        await api(`/api/members-hub/messages/${encodeURIComponent(m.id)}`, { method: 'DELETE', body: JSON.stringify({ confirmDelete: true }) });
                        directMessages = directMessages.filter(x => x.id !== m.id);
                        renderDirectMessages();
                    } catch (e) { setMsg(els.chatMsg, e.message, true); }
                }));
            }
            return li;
        }));
        els.dmLog.scrollTop = els.dmLog.scrollHeight;
    }

    async function loadDirectMessages() {
        const target = parseTargetValue();
        if (!target) { directMessages = []; renderDirectMessages(); return; }
        const qs = target.appointmentId ? `appointmentId=${encodeURIComponent(target.appointmentId)}` : `peerUid=${encodeURIComponent(target.peerUid)}`;
        try {
            const data = await api(`/api/members-hub/messages?${qs}`);
            directMessages = Array.isArray(data.messages) ? data.messages : [];
            renderDirectMessages();
        } catch (e) { setMsg(els.chatMsg, e.message, true); }
    }

    async function loadCalendarAndDirectory() {
        try {
            const [dirRes, aptRes] = await Promise.all([
                api('/api/members-hub/directory'),
                api('/api/members-hub/appointments')
            ]);
            directoryMembers = Array.isArray(dirRes.members) ? dirRes.members : [];
            appointments = Array.isArray(aptRes.appointments) ? aptRes.appointments : [];
            populateMemberSelects();
            renderCalendarGrid();
            renderAppointmentsList();
            await loadDirectMessages();
        } catch (e) { setMsg(els.chatMsg, e.message, true); }
    }

    if (els.calPrevBtn) els.calPrevBtn.addEventListener('click', () => { calCursor = new Date(calCursor.getFullYear(), calCursor.getMonth() - 1, 1); renderCalendarGrid(); });
    if (els.calNextBtn) els.calNextBtn.addEventListener('click', () => { calCursor = new Date(calCursor.getFullYear(), calCursor.getMonth() + 1, 1); renderCalendarGrid(); });
    if (els.dmTarget) els.dmTarget.addEventListener('change', loadDirectMessages);

    if (els.aptForm) {
        els.aptForm.addEventListener('submit', (e) => {
            e.preventDefault();
            withBusy(els.aptCreateBtn, async () => {
                setMsg(els.chatMsg, '');
                const inviteeUid = els.aptInvitee ? els.aptInvitee.value : '';
                const title = (els.aptTitle ? els.aptTitle.value : '').trim();
                const d = els.aptDate ? els.aptDate.value : selectedCalDay;
                const t = els.aptTime ? els.aptTime.value : '10:00';
                const startIso = new Date(`${d}T${t}`).toISOString();
                const durationMinutes = Number(els.aptDuration ? els.aptDuration.value : 30) || 30;
                const meetingUrl = (els.aptUrl ? els.aptUrl.value : '').trim();
                try {
                    const res = await api('/api/members-hub/appointments', {
                        method: 'POST',
                        body: JSON.stringify({ inviteeUid, title, startAt: startIso, durationMinutes, meetingUrl })
                    });
                    if (els.aptTitle) els.aptTitle.value = '';
                    if (els.aptUrl) els.aptUrl.value = '';
                    await loadCalendarAndDirectory();
                    if (els.dmTarget && res.appointment) els.dmTarget.value = `apt:${res.appointment.id}`;
                    await loadDirectMessages();
                    setMsg(els.chatMsg, 'Appointment booked!');
                } catch (err) { setMsg(els.chatMsg, err.message, true); }
            });
        });
    }

    if (els.dmPanel) {
        ['dragenter', 'dragover', 'drop'].forEach(evt => els.dmPanel.addEventListener(evt, (e) => {
            if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) {
                e.preventDefault();
                e.stopPropagation();
                if (evt === 'drop') setMsg(els.chatMsg, 'Document uploads are prohibited. Share https:// URLs instead.', true);
            }
        }));
    }

    if (els.dmForm) {
        els.dmForm.addEventListener('submit', (e) => {
            e.preventDefault();
            const text = (els.dmInput ? els.dmInput.value : '').trim();
            const target = parseTargetValue();
            if (!text || !target) return;
            withBusy(els.dmSendBtn, async () => {
                try {
                    await api('/api/members-hub/messages', { method: 'POST', body: JSON.stringify({ ...target, text }) });
                    if (els.dmInput) els.dmInput.value = '';
                    setMsg(els.chatMsg, '');
                    await loadDirectMessages();
                } catch (err) { setMsg(els.chatMsg, err.message, true); }
            });
        });
    }

    // ---- SuperAdmin RBAC & Role Powers ----
    function renderRbacUsers() {
        if (!els.rbacList || !els.rbacAuditList) return;
        const term = (els.rbacSearch ? els.rbacSearch.value : '').trim().toLowerCase();
        const users = (rbacData.users || []).filter(u => !term || u.displayName.toLowerCase().includes(term) || u.email.toLowerCase().includes(term));

        els.rbacList.replaceChildren(...users.map(u => {
            const li = document.createElement('li');
            li.className = 'members-rbac-item';
            const info = document.createElement('div');
            info.className = 'members-rbac-info';
            const nameEl = document.createElement('strong');
            nameEl.textContent = u.displayName;
            const mailEl = document.createElement('span');
            mailEl.className = 'members-rbac-email';
            mailEl.textContent = `${u.email} · ${u.isFoundingSuperAdmin ? 'Founding SuperAdmin' : u.classification}`;
            info.append(nameEl, mailEl);

            const controls = document.createElement('div');
            controls.className = 'members-hub-btn-row';
            const sel = document.createElement('select');
            sel.className = 'members-rbac-select';
            sel.disabled = u.isFoundingSuperAdmin;
            sel.setAttribute('aria-label', `Role for ${u.displayName}`);
            [['supporter', 'Supporter'], ['admin', 'Admin'], ['superadmin', 'SuperAdmin']].forEach(([val, label]) => {
                const o = document.createElement('option');
                o.value = val;
                o.textContent = label;
                sel.append(o);
            });
            sel.value = u.role;

            const applyBtn = document.createElement('button');
            applyBtn.type = 'button';
            applyBtn.className = 'members-chat-del-btn';
            applyBtn.textContent = 'Update Role';
            applyBtn.disabled = u.isFoundingSuperAdmin;
            const cancelBtn = document.createElement('button');
            cancelBtn.type = 'button';
            cancelBtn.className = 'members-chat-del-btn';
            cancelBtn.textContent = 'Cancel';
            cancelBtn.hidden = true;
            const confirmBtn = document.createElement('button');
            confirmBtn.type = 'button';
            confirmBtn.className = 'members-chat-del-btn is-danger';
            confirmBtn.textContent = 'Confirm Role';
            confirmBtn.hidden = true;

            applyBtn.addEventListener('click', () => { applyBtn.hidden = true; cancelBtn.hidden = false; confirmBtn.hidden = false; cancelBtn.focus(); });
            cancelBtn.addEventListener('click', () => { applyBtn.hidden = false; cancelBtn.hidden = true; confirmBtn.hidden = true; });
            confirmBtn.addEventListener('click', () => withBusy(confirmBtn, async () => {
                try {
                    const res = await api('/api/rbac/role', {
                        method: 'POST',
                        body: JSON.stringify({ targetUid: u.uid, role: sel.value, confirmRoleChange: true })
                    });
                    setMsg(els.chatMsg, `Updated ${res.user.displayName} to ${res.user.classification}.`);
                    await loadRbacUsers();
                } catch (e) { setMsg(els.chatMsg, e.message, true); }
            }));
            controls.append(sel, applyBtn, cancelBtn, confirmBtn);
            li.append(info, controls);
            return li;
        }));

        const audits = rbacData.auditLogs || [];
        if (!audits.length) {
            const li = document.createElement('li');
            li.className = 'members-chat-empty';
            li.textContent = 'No role changes recorded yet.';
            els.rbacAuditList.replaceChildren(li);
        } else {
            els.rbacAuditList.replaceChildren(...audits.map(a => {
                const li = document.createElement('li');
                li.className = 'members-rbac-audit-item';
                li.textContent = `${a.targetEmail || a.targetUid}: ${a.previousRole} -> ${a.newRole} by ${a.actorEmail} (${formatDate(a.createdAt)})`;
                return li;
            }));
        }
    }

    async function loadRbacUsers() {
        try {
            rbacData = await api('/api/rbac/users');
            renderRbacUsers();
        } catch (e) { setMsg(els.chatMsg, e.message, true); }
    }
    if (els.rbacSearch) els.rbacSearch.addEventListener('input', renderRbacUsers);

    // ---- Dialog Open / Close & Topic Search ----
    if (els.search) {
        els.search.addEventListener('input', () => renderLog(false));
        els.search.addEventListener('keydown', (e) => { if (e.key === 'Escape' && els.search.value) { e.preventDefault(); e.stopPropagation(); els.search.value = ''; renderLog(true); } });
    }

    els.chat.addEventListener('click', () => {
        setMsg(els.chatMsg, '');
        renderTopics();
        switchHubTab('topics');
        els.dialog.showModal();
        loadMessages(true);
        clearInterval(pollTimer);
        pollTimer = setInterval(() => {
            if (!els.dialog.open || document.hidden) return;
            if (activeHubTab === 'topics') loadMessages(false);
            if (activeHubTab === 'calendar') loadDirectMessages();
        }, 10000);
    });
    els.dialog.addEventListener('close', () => { clearInterval(pollTimer); pollTimer = null; setSuperAdminCardOpen(false); });

    els.form.addEventListener('submit', (e) => {
        e.preventDefault();
        const text = els.input.value.trim();
        if (!text) return;
        withBusy(els.send, async () => {
            try {
                await api('/api/members-chat', { method: 'POST', body: JSON.stringify({ topic: currentTopic, text }) });
                els.input.value = '';
                setMsg(els.chatMsg, '');
                await loadMessages(true);
            } catch (err) { setMsg(els.chatMsg, err.message, true); }
        });
    });
    els.input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); els.form.requestSubmit(); }
    });

    let returnHandled = false;
    window.addEventListener('firebaseAuthChanged', async () => {
        await loadStatus();
        if (!returnHandled && currentUser()) { returnHandled = true; await handleReturn(); }
    });
    loadPublicConfig();
    render();
})();
