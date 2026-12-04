// AI Foundation - Annual Membership, University Access Code (SPECIAL_ACCESS_CODE), Members Hub
// (Topics Chat, SuperAdmin Notes -> AI Brief, Updates & AI Brief, Member Calendar & URL Messaging)
// NOTE: Strictly builds pure DOM nodes (never using the forbidden string property).
(() => {
    'use strict';
    const $ = (id) => document.getElementById(id);
    const els = {
        section: $('membershipSection'), state: $('membershipState'), msg: $('membershipMsg'),
        join: $('membershipJoinBtn'), chat: $('membershipChatBtn'), telegram: $('membershipTelegramLink'), manage: $('membershipManageBtn'),
        accessBox: $('membershipAccessBox'), accessRow: $('membershipAccessRow'), accessInput: $('membershipAccessCodeInput'),
        verifyCodeBtn: $('membershipVerifyCodeBtn'), codeGoogleBtn: $('membershipCodeGoogleBtn'),
        dialog: $('membersChatDialog'), matchInbox: $('membersMatchInbox'), topics: $('membersChatTopics'), log: $('membersChatLog'),
        form: $('membersChatForm'), input: $('membersChatInput'), send: $('membersChatSend'), chatMsg: $('membersChatMsg'),
        chatTelegram: $('membersChatTelegramLink'), search: $('membersChatSearch'), searchCount: $('membersChatSearchCount'),
        tabNotes: $('membersTabNotesBtn'), tabTopics: $('membersTabTopicsBtn'), tabMessages: $('membersTabMessagesBtn'),
        panelNotes: $('membersPanelNotes'), panelTopics: $('membersPanelTopics'), panelCalendar: $('membersPanelCalendar'), panelMessages: $('membersPanelMessages'),
        personalInput: $('personalRawNotesInput'),
        personalPublishBtn: $('personalPublishBtn'), personalConfirmPublishBtn: $('personalConfirmPublishBtn'), personalCancelPublishBtn: $('personalCancelPublishBtn'),
        personalClearBtn: $('personalClearBtn'), personalConfirmClearBtn: $('personalConfirmClearBtn'),
        personalTopicPills: $('personalTopicPills'),
        personalBriefDisplay: $('personalBriefDisplay'), personalBriefMeta: $('personalBriefMeta'),
        personalSimilar: $('personalSimilarProjects'),
        calBackBtn: $('calendarBackToMsgBtn'), calPrevBtn: $('membersCalendarPrevBtn'), calNextBtn: $('membersCalendarNextBtn'), calTitle: $('membersCalendarTitle'), calGrid: $('membersCalendarGrid'),
        aptForm: $('membersAppointmentForm'), aptInvitee: $('appointmentInviteeSelect'), aptExtraInvitees: $('appointmentExtraInvitees'), aptTitle: $('appointmentTitleInput'),
        aptDate: $('appointmentDateInput'), aptTime: $('appointmentTimeInput'), aptDuration: $('appointmentDurationSelect'),
        aptUrl: $('appointmentUrlInput'), aptCreateBtn: $('appointmentCreateBtn'), aptList: $('membersAppointmentsList'),
        dmPanel: $('membersDirectMsgPanel'), msgSetupMeetingBtn: $('msgSetupMeetingBtn'), dmTarget: $('memberMsgTargetSelect'),
        msgAddMemberSelect: $('msgAddMemberSelect'), msgAddMemberBtn: $('msgAddMemberBtn'), msgParticipants: $('memberMsgParticipants'),
        dmLog: $('memberMsgLog'), dmForm: $('memberMsgForm'), dmInput: $('memberMsgInput'), dmSendBtn: $('memberMsgSendBtn')
    };
    if (!els.section) return;

    const PENDING_CODE_KEY = 'aif_pending_access_code';
    let status = null;
    let publicConfig = { accessCodeEnabled: true };
    let selectedCategory = 'all';
    let expandedTopicId = '';
    let activeHubTab = 'notes';
    let isSuperAdminUserFlag = false;
    let pollTimer = null;
    let verifiedPendingCode = '';
    let publishedTopics = [];
    let availableCategories = [];
    let matchNotifications = [];
    let directoryMembers = [];
    let appointments = [];
    let memberThreads = [];
    let directMessages = [];
    const selectedMeetingInvitees = new Set();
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
            ['notes', els.tabNotes, els.panelNotes],
            ['topics', els.tabTopics, els.panelTopics],
            ['messages', els.tabMessages, els.panelMessages],
            ['calendar', null, els.panelCalendar]
        ];
        map.forEach(([id, btn, panel]) => {
            const on = id === tabId;
            if (btn) btn.setAttribute('aria-selected', String(on || (tabId === 'calendar' && id === 'messages')));
            show(panel, on);
        });
        setMsg(els.chatMsg, '');
        if (tabId === 'topics') loadMessages(false);
        if (tabId === 'notes') loadNotesAndBriefs();
        if (tabId === 'calendar' || tabId === 'messages') loadCalendarAndDirectory();
    }
    [els.tabNotes, els.tabTopics, els.tabMessages].forEach(btn => {
        if (btn) btn.addEventListener('click', () => switchHubTab(btn.dataset.hubTab));
    });

    // ---- Topics Chat (Rows of Collapsed AI-Categorized User Topics + Match Notifications) ----
    function renderTopicPills(container, categories) {
        if (!container) return;
        const list = Array.isArray(categories) ? categories.filter(Boolean) : [];
        if (!list.length) {
            container.replaceChildren();
            show(container, false);
            return;
        }
        container.replaceChildren(...list.map(cat => {
            const pill = document.createElement('span');
            pill.className = 'members-topic-tag';
            pill.textContent = cat;
            return pill;
        }));
        show(container, true);
    }

    function renderMatchInbox() {
        if (!els.matchInbox) return;
        if (!matchNotifications.length) {
            els.matchInbox.replaceChildren();
            show(els.matchInbox, false);
            return;
        }
        const head = document.createElement('div');
        head.className = 'members-match-inbox-head';
        const icon = document.createElement('i');
        icon.className = 'fa-solid fa-bell';
        icon.setAttribute('aria-hidden', 'true');
        head.append(icon, ` Similar Project & Topic Messages (${matchNotifications.length})`);

        const rows = matchNotifications.map(n => {
            const item = document.createElement('div');
            item.className = 'members-match-inbox-item';
            item.dataset.testid = 'match-notification-item';
            const txt = document.createElement('div');
            renderMessageText(txt, n.text);
            const actions = document.createElement('div');
            actions.className = 'members-hub-btn-row';
            if (n.peerUid) {
                const openBtn = document.createElement('button');
                openBtn.type = 'button';
                openBtn.className = 'membership-btn membership-btn-primary';
                openBtn.textContent = `Message ${n.peerName || 'Member'}`;
                openBtn.dataset.agentId = 'match-inbox-open-btn';
                openBtn.dataset.testid = 'match-inbox-open-btn';
                openBtn.addEventListener('click', () => withBusy(openBtn, () => openDirectMessageWithPeer(n.peerUid, n.peerName || 'Member')));
                actions.append(openBtn);
            }
            actions.append(twoStepDelete(async () => {
                try {
                    await api(`/api/members-hub/match-notifications/${encodeURIComponent(n.id)}`, {
                        method: 'DELETE',
                        body: JSON.stringify({ confirmDelete: true })
                    });
                    matchNotifications = matchNotifications.filter(x => x.id !== n.id);
                    renderMatchInbox();
                } catch (e) { setMsg(els.chatMsg, e.message, true); }
            }, 'Dismiss', 'Confirm dismiss'));
            item.append(txt, actions);
            return item;
        });

        els.matchInbox.replaceChildren(head, ...rows);
        show(els.matchInbox, true);
    }

    function renderTopics() {
        if (!els.topics) return;
        const chips = [{ key: 'all', label: `All Topics (${publishedTopics.length})` }];
        availableCategories.forEach(c => chips.push({ key: c.name.toLowerCase(), label: `${c.name} (${c.count})` }));
        if (selectedCategory !== 'all' && !chips.some(c => c.key === selectedCategory)) {
            selectedCategory = 'all';
        }
        els.topics.replaceChildren(...chips.map(c => {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = 'members-chat-topic';
            b.setAttribute('role', 'tab');
            b.setAttribute('aria-selected', String(c.key === selectedCategory));
            b.dataset.agentId = `members-chat-topic-${c.key.replace(/[^a-z0-9]+/g, '-')}`;
            b.dataset.testid = `members-chat-topic-${c.key.replace(/[^a-z0-9]+/g, '-')}`;
            b.textContent = c.label;
            b.addEventListener('click', () => { selectedCategory = c.key; renderTopics(); renderLog(false); });
            return b;
        }));
    }

    function updateTopicComposerPlaceholder() {
        if (!els.input) return;
        const active = publishedTopics.find(t => t.id === expandedTopicId);
        els.input.placeholder = active
            ? `Reply to "${active.shortTitle}" (https:// links allowed)...`
            : 'Expand a topic row to reply, or type an update to open Updates & AI Brief...';
    }

    function topicRowItem(item, term = '') {
        const li = document.createElement('li');
        li.className = 'members-topic-row';
        li.dataset.id = item.id;

        const isOpen = expandedTopicId === item.id;
        const toggleBtn = document.createElement('button');
        toggleBtn.type = 'button';
        toggleBtn.className = 'members-topic-row-toggle';
        toggleBtn.setAttribute('aria-expanded', String(isOpen));
        toggleBtn.dataset.agentId = 'topic-row-toggle-btn';
        toggleBtn.dataset.testid = 'topic-row-toggle-btn';

        const chev = document.createElement('i');
        chev.className = isOpen ? 'fa-solid fa-chevron-down' : 'fa-solid fa-chevron-right';
        chev.setAttribute('aria-hidden', 'true');

        const main = document.createElement('span');
        main.className = 'members-topic-row-main';
        const titleEl = document.createElement('span');
        titleEl.className = 'members-topic-row-title';
        renderMessageText(titleEl, item.shortTitle, term);
        const metaEl = document.createElement('span');
        metaEl.className = 'members-topic-row-meta';
        const when = formatDate(item.createdAt);
        metaEl.textContent = `${item.mine ? 'You' : item.authorName}${when ? ' · ' + when : ''}${item.replyCount ? ` · ${item.replyCount} repl${item.replyCount === 1 ? 'y' : 'ies'}` : ''}`;

        const tagRow = document.createElement('span');
        tagRow.className = 'members-topic-pills-row';
        (item.categories || []).forEach(cat => {
            const pill = document.createElement('span');
            pill.className = 'members-topic-tag';
            pill.textContent = cat;
            tagRow.append(pill);
        });
        main.append(titleEl, metaEl, tagRow);

        const hint = document.createElement('span');
        hint.className = 'members-sa-expand-hint';
        hint.textContent = isOpen ? 'Collapse' : 'Expand';
        toggleBtn.append(chev, main, hint);

        const bodyDiv = document.createElement('div');
        bodyDiv.className = 'members-topic-row-body';
        bodyDiv.hidden = !isOpen;

        const briefDiv = document.createElement('div');
        briefDiv.className = 'members-brief-text';
        renderMessageText(briefDiv, item.sortedBrief, term);
        bodyDiv.append(briefDiv);

        const actionRow = document.createElement('div');
        actionRow.className = 'members-hub-btn-row';
        if (!item.mine && item.peerUid) {
            const msgBtn = document.createElement('button');
            msgBtn.type = 'button';
            msgBtn.className = 'membership-btn membership-btn-secondary';
            msgBtn.textContent = `Message ${item.authorName}`;
            msgBtn.dataset.agentId = 'topic-message-author-btn';
            msgBtn.dataset.testid = 'topic-message-author-btn';
            msgBtn.addEventListener('click', () => withBusy(msgBtn, () => openDirectMessageWithPeer(item.peerUid, item.authorName)));
            actionRow.append(msgBtn);
        }
        if (item.canDelete) {
            actionRow.append(twoStepDelete(async () => {
                try {
                    await api(`/api/members-hub/topics-feed/${encodeURIComponent(item.id)}`, {
                        method: 'DELETE',
                        body: JSON.stringify({ confirmDelete: true })
                    });
                    if (expandedTopicId === item.id) expandedTopicId = '';
                    await loadMessages(false);
                    setMsg(els.chatMsg, 'Published topic deleted.');
                } catch (e) { setMsg(els.chatMsg, e.message, true); }
            }));
        }
        if (actionRow.childNodes.length) bodyDiv.append(actionRow);

        if (Array.isArray(item.replies) && item.replies.length) {
            const repList = document.createElement('ul');
            repList.className = 'members-topic-replies';
            item.replies.forEach(r => {
                const rli = document.createElement('li');
                rli.className = 'members-topic-reply-item';
                const rMeta = document.createElement('div');
                rMeta.className = 'members-chat-meta';
                rMeta.textContent = `${r.mine ? 'You' : r.authorName} · ${formatDate(r.createdAt)}`;
                const rTxt = document.createElement('div');
                renderMessageText(rTxt, r.text, term);
                rli.append(rMeta, rTxt);
                repList.append(rli);
            });
            bodyDiv.append(repList);
        }

        toggleBtn.addEventListener('click', () => {
            expandedTopicId = expandedTopicId === item.id ? '' : item.id;
            renderLog(false);
        });

        li.append(toggleBtn, bodyDiv);
        return li;
    }

    const searchTerm = () => (els.search ? els.search.value.trim().toLowerCase() : '');
    function renderLog() {
        const term = searchTerm();
        const byCat = selectedCategory === 'all'
            ? publishedTopics
            : publishedTopics.filter(t => (t.categories || []).some(c => c.toLowerCase() === selectedCategory));
        const shown = term
            ? byCat.filter(t => (
                String(t.shortTitle || '').toLowerCase().includes(term) ||
                String(t.sortedBrief || '').toLowerCase().includes(term) ||
                String(t.authorName || '').toLowerCase().includes(term) ||
                (t.categories || []).some(c => c.toLowerCase().includes(term))
            ))
            : byCat;
        els.log.replaceChildren(...shown.map(item => topicRowItem(item, term)));
        if (!shown.length) {
            const empty = document.createElement('li');
            empty.className = 'members-chat-empty';
            empty.textContent = term
                ? 'No published topics match your search.'
                : 'No user topics published yet. Open Updates & AI Brief to confirm and publish the first topic!';
            els.log.append(empty);
        }
        if (els.searchCount) els.searchCount.textContent = term ? `${shown.length} of ${byCat.length}` : '';
        updateTopicComposerPlaceholder();
    }

    async function loadMessages() {
        try {
            const data = await api('/api/members-hub/topics-feed');
            publishedTopics = Array.isArray(data.topics) ? data.topics : [];
            availableCategories = Array.isArray(data.availableCategories) ? data.availableCategories : [];
            matchNotifications = Array.isArray(data.matchNotifications) ? data.matchNotifications : [];
            renderMatchInbox();
            renderTopics();
            renderLog();
        } catch (e) { setMsg(els.chatMsg, e.message, true); }
    }

    // ---- Single Updates & AI Brief Box + Confirm Submission + Project Matching ----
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

    function renderPersonalBriefState(p) {
        renderTopicPills(els.personalTopicPills, p && p.categories);
        if (!els.personalBriefDisplay) return;
        const body = String((p && p.sortedBrief) || '').trim();
        if (!body) {
            renderBriefBox(els.personalBriefDisplay, '', 'Write your update above, then click "Submit to Topics Chat" and confirm.');
            return;
        }
        if (p && p.published) {
            const card = document.createElement('div');
            card.className = 'members-sa-collapse-item';
            const toggleBtn = document.createElement('button');
            toggleBtn.type = 'button';
            toggleBtn.className = 'members-sa-toggle-btn';
            toggleBtn.setAttribute('aria-expanded', 'false');
            toggleBtn.dataset.agentId = 'personal-submitted-toggle-btn';
            toggleBtn.dataset.testid = 'personal-submitted-toggle-btn';

            const icon = document.createElement('i');
            icon.className = 'fa-solid fa-chevron-right';
            icon.setAttribute('aria-hidden', 'true');
            const titleSpan = document.createElement('span');
            titleSpan.className = 'members-sa-short-title';
            titleSpan.textContent = p.shortTitle || 'Submitted Update (Public in Topics Chat)';
            const hintSpan = document.createElement('span');
            hintSpan.className = 'members-sa-expand-hint';
            hintSpan.textContent = 'Expand';
            toggleBtn.append(icon, titleSpan, hintSpan);

            const bodyDiv = document.createElement('div');
            bodyDiv.className = 'members-sa-collapse-body';
            bodyDiv.hidden = true;
            const textDiv = document.createElement('div');
            textDiv.className = 'members-brief-text';
            renderMessageText(textDiv, body);
            bodyDiv.append(textDiv);

            toggleBtn.addEventListener('click', () => {
                const nextOpen = bodyDiv.hidden;
                bodyDiv.hidden = !nextOpen;
                toggleBtn.setAttribute('aria-expanded', String(nextOpen));
                hintSpan.textContent = nextOpen ? 'Collapse' : 'Expand';
                icon.className = nextOpen ? 'fa-solid fa-chevron-down' : 'fa-solid fa-chevron-right';
            });

            card.append(toggleBtn, bodyDiv);
            els.personalBriefDisplay.replaceChildren(card);
            return;
        }
        renderBriefBox(els.personalBriefDisplay, body, '');
    }

    function resetPublishConfirmButtons() {
        show(els.personalPublishBtn, true);
        show(els.personalConfirmPublishBtn, false);
        show(els.personalCancelPublishBtn, false);
    }

    async function openDirectMessageWithPeer(peerUid, displayName) {
        switchHubTab('messages');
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

    async function loadNotesAndBriefs() {
        try {
            const data = await api('/api/members-hub/notes');
            const p = data.personalBox || {};
            if (els.personalInput && typeof p.rawNotes === 'string') els.personalInput.value = p.rawNotes;
            renderPersonalBriefState(p);
            if (els.personalBriefMeta) {
                els.personalBriefMeta.textContent = p.published
                    ? `Published ${formatDate(p.updatedAt)} · public in Topics Chat`
                    : (p.updatedAt ? `Draft saved ${formatDate(p.updatedAt)} · ${p.modelUsed || 'private'}` : 'One brief per member · AI categorized');
            }
            resetPublishConfirmButtons();
            renderSimilarProjects(data.similarProjects || []);
            if (Array.isArray(data.matchNotifications)) {
                matchNotifications = data.matchNotifications;
                renderMatchInbox();
            }
        } catch (e) {
            setMsg(els.chatMsg, e.message, true);
        }
    }

    async function confirmPublishPersonal() {
        const rawNotes = (els.personalInput ? els.personalInput.value : '').trim();
        if (!rawNotes) { setMsg(els.chatMsg, 'Write your project update first.', true); resetPublishConfirmButtons(); return; }
        setMsg(els.chatMsg, 'Categorizing topics with AI, publishing to Topics Chat, and messaging similar members...');
        try {
            dismissedMatchUids.clear();
            const res = await api('/api/members-hub/topics-feed', { method: 'POST', body: JSON.stringify({ rawNotes, confirmSubmit: true }) });
            renderPersonalBriefState(res.personalBox);
            if (els.personalBriefMeta) els.personalBriefMeta.textContent = `Published just now · collapsed in Topics Chat`;
            renderSimilarProjects(res.similarProjects || []);
            if (Array.isArray(res.matchNotifications)) {
                matchNotifications = res.matchNotifications;
                renderMatchInbox();
            }
            resetPublishConfirmButtons();
            await loadMessages();
            const count = Array.isArray(res.notifiedPeers) ? res.notifiedPeers.length : 0;
            const catList = (res.personalBox.categories || []).join(', ');
            setMsg(
                els.chatMsg,
                `Confirmed & published to Topics Chat (${catList}).${count ? ` Informed ${count} member${count === 1 ? '' : 's'} with similar projects by message!` : ''}`
            );
        } catch (e) {
            resetPublishConfirmButtons();
            setMsg(els.chatMsg, e.message, true);
        }
    }

    if (els.personalPublishBtn && els.personalConfirmPublishBtn && els.personalCancelPublishBtn) {
        els.personalPublishBtn.addEventListener('click', () => {
            const rawNotes = (els.personalInput ? els.personalInput.value : '').trim();
            if (!rawNotes) { setMsg(els.chatMsg, 'Write your project update first.', true); return; }
            show(els.personalPublishBtn, false);
            show(els.personalConfirmPublishBtn, true);
            show(els.personalCancelPublishBtn, true);
            els.personalConfirmPublishBtn.focus();
            setMsg(els.chatMsg, 'Click "Confirm Submission" to collapse and publish your update publicly in Topics Chat.');
        });
        els.personalCancelPublishBtn.addEventListener('click', () => {
            resetPublishConfirmButtons();
            setMsg(els.chatMsg, '');
        });
        els.personalConfirmPublishBtn.addEventListener('click', () => withBusy(els.personalConfirmPublishBtn, confirmPublishPersonal));
    }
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
                renderPersonalBriefState({ sortedBrief: '', categories: [], published: false });
                renderSimilarProjects([]);
                resetPublishConfirmButtons();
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

    function getActiveThreadPeerUids() {
        const me = currentUser();
        const myUid = me ? me.uid : '';
        const target = parseTargetValue();
        if (!target) return [];
        if (target.threadId) {
            const th = memberThreads.find(t => t.id === target.threadId);
            return th ? (th.participantUids || []).filter(u => u && u !== myUid) : [];
        }
        if (target.appointmentId) {
            const apt = appointments.find(a => a.id === target.appointmentId);
            if (!apt) return [];
            const uids = [apt.organizerUid, ...(apt.inviteeUids || []), apt.inviteeUid].filter(Boolean);
            return [...new Set(uids)].filter(u => u !== myUid);
        }
        if (target.peerUid) return [target.peerUid];
        return [];
    }

    function renderActiveThreadParticipants() {
        const me = currentUser();
        const myUid = me ? me.uid : '';
        const peerUids = getActiveThreadPeerUids();
        if (els.msgParticipants) {
            if (!peerUids.length) {
                els.msgParticipants.replaceChildren();
                show(els.msgParticipants, false);
            } else {
                const pills = ['You', ...peerUids.map(uid => {
                    const found = directoryMembers.find(m => m.uid === uid);
                    if (found) return found.displayName;
                    for (const th of memberThreads) {
                        const p = (th.participants || []).find(x => x.uid === uid);
                        if (p) return p.displayName;
                    }
                    return 'Member';
                })].map(label => {
                    const span = document.createElement('span');
                    span.className = 'members-topic-tag';
                    span.textContent = label;
                    return span;
                });
                els.msgParticipants.replaceChildren(...pills);
                show(els.msgParticipants, true);
            }
        }
        if (els.msgAddMemberSelect) {
            const excluded = new Set([myUid, ...peerUids]);
            const addable = directoryMembers.filter(m => !excluded.has(m.uid));
            const opts = [];
            const def = document.createElement('option');
            def.value = '';
            def.textContent = addable.length ? 'Add another user to thread...' : 'All members are in this thread';
            opts.push(def);
            addable.forEach(p => {
                const o = document.createElement('option');
                o.value = p.uid;
                o.textContent = `${p.displayName} (${p.roleLabel})`;
                opts.push(o);
            });
            els.msgAddMemberSelect.replaceChildren(...opts);
        }
    }

    function renderMeetingInviteeCheckboxes() {
        if (!els.aptExtraInvitees) return;
        const me = currentUser();
        const peers = directoryMembers.filter(m => !me || m.uid !== me.uid);
        if (!peers.length) {
            els.aptExtraInvitees.replaceChildren();
            return;
        }
        const label = document.createElement('span');
        label.className = 'members-field-label';
        label.textContent = 'Add other users to meeting:';
        const chips = peers.map(p => {
            const wrap = document.createElement('label');
            wrap.className = 'members-invitee-chip';
            const cb = document.createElement('input');
            cb.type = 'checkbox';
            cb.value = p.uid;
            cb.checked = selectedMeetingInvitees.has(p.uid);
            cb.dataset.agentId = `meeting-invitee-checkbox-${p.uid}`;
            cb.addEventListener('change', () => {
                if (cb.checked) selectedMeetingInvitees.add(p.uid);
                else selectedMeetingInvitees.delete(p.uid);
            });
            wrap.append(cb, document.createTextNode(p.displayName));
            return wrap;
        });
        els.aptExtraInvitees.replaceChildren(label, ...chips);
    }

    function populateMemberSelects() {
        const me = currentUser();
        const peers = directoryMembers.filter(m => !me || m.uid !== me.uid);
        if (els.aptInvitee) {
            const prev = els.aptInvitee.value;
            const opts = [];
            const def = document.createElement('option');
            def.value = '';
            def.textContent = peers.length ? 'Select member (or tick below)...' : 'No other active members yet';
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
        renderMeetingInviteeCheckboxes();
        if (els.dmTarget) {
            const prev = els.dmTarget.value;
            const opts = [];
            memberThreads.forEach(th => {
                const o = document.createElement('option');
                o.value = `thread:${th.id}`;
                o.textContent = `Group Thread: ${th.title}`;
                opts.push(o);
            });
            appointments.forEach(a => {
                const o = document.createElement('option');
                o.value = `apt:${a.id}`;
                o.textContent = `Meeting: ${a.title} (${a.organizerName} ↔ ${a.inviteeName})`;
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
                o.textContent = 'Select a thread, meeting, or member';
                opts.push(o);
            }
            els.dmTarget.replaceChildren(...opts);
            if (prev && [...opts].some(o => o.value === prev)) els.dmTarget.value = prev;
        }
        renderActiveThreadParticipants();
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
            msgBtn.addEventListener('click', async () => {
                switchHubTab('messages');
                await loadCalendarAndDirectory();
                if (els.dmTarget) els.dmTarget.value = `apt:${a.id}`;
                await loadDirectMessages();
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
        if (val.startsWith('thread:')) return { threadId: val.slice(7) };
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
        renderActiveThreadParticipants();
        const target = parseTargetValue();
        if (!target) { directMessages = []; renderDirectMessages(); return; }
        const qs = target.threadId
            ? `threadId=${encodeURIComponent(target.threadId)}`
            : (target.appointmentId
                ? `appointmentId=${encodeURIComponent(target.appointmentId)}`
                : `peerUid=${encodeURIComponent(target.peerUid)}`);
        try {
            const data = await api(`/api/members-hub/messages?${qs}`);
            directMessages = Array.isArray(data.messages) ? data.messages : [];
            renderDirectMessages();
        } catch (e) { setMsg(els.chatMsg, e.message, true); }
    }

    async function loadCalendarAndDirectory() {
        try {
            const [dirRes, aptRes, thRes] = await Promise.all([
                api('/api/members-hub/directory'),
                api('/api/members-hub/appointments'),
                api('/api/members-hub/threads')
            ]);
            directoryMembers = Array.isArray(dirRes.members) ? dirRes.members : [];
            appointments = Array.isArray(aptRes.appointments) ? aptRes.appointments : [];
            memberThreads = Array.isArray(thRes.threads) ? thRes.threads : [];
            populateMemberSelects();
            renderCalendarGrid();
            renderAppointmentsList();
            await loadDirectMessages();
        } catch (e) { setMsg(els.chatMsg, e.message, true); }
    }

    if (els.calBackBtn) els.calBackBtn.addEventListener('click', () => switchHubTab('messages'));
    if (els.calPrevBtn) els.calPrevBtn.addEventListener('click', () => { calCursor = new Date(calCursor.getFullYear(), calCursor.getMonth() - 1, 1); renderCalendarGrid(); });
    if (els.calNextBtn) els.calNextBtn.addEventListener('click', () => { calCursor = new Date(calCursor.getFullYear(), calCursor.getMonth() + 1, 1); renderCalendarGrid(); });
    if (els.dmTarget) els.dmTarget.addEventListener('change', loadDirectMessages);

    if (els.msgSetupMeetingBtn) {
        els.msgSetupMeetingBtn.addEventListener('click', async () => {
            const peerUids = getActiveThreadPeerUids();
            selectedMeetingInvitees.clear();
            peerUids.forEach(uid => selectedMeetingInvitees.add(uid));
            switchHubTab('calendar');
            await loadCalendarAndDirectory();
            if (els.aptInvitee && peerUids[0]) els.aptInvitee.value = peerUids[0];
            renderMeetingInviteeCheckboxes();
            if (els.aptTitle) els.aptTitle.focus();
            setMsg(els.chatMsg, peerUids.length ? 'Thread members pre-selected. You can tick more members below to include them in this meeting.' : 'Choose members below to schedule a calendar meeting.');
        });
    }

    if (els.msgAddMemberBtn) {
        els.msgAddMemberBtn.addEventListener('click', () => withBusy(els.msgAddMemberBtn, async () => {
            const newUid = els.msgAddMemberSelect ? els.msgAddMemberSelect.value : '';
            if (!newUid) { setMsg(els.chatMsg, 'Choose a user to add to this message thread.', true); return; }
            const target = parseTargetValue();
            try {
                let nextTargetVal = '';
                if (target && target.threadId) {
                    const res = await api(`/api/members-hub/threads/${encodeURIComponent(target.threadId)}/participants`, {
                        method: 'POST',
                        body: JSON.stringify({ participantUids: [newUid] })
                    });
                    nextTargetVal = `thread:${res.thread.id}`;
                } else {
                    const existingPeers = getActiveThreadPeerUids();
                    const res = await api('/api/members-hub/threads', {
                        method: 'POST',
                        body: JSON.stringify({ participantUids: [...existingPeers, newUid] })
                    });
                    nextTargetVal = `thread:${res.thread.id}`;
                }
                await loadCalendarAndDirectory();
                if (els.dmTarget && nextTargetVal) els.dmTarget.value = nextTargetVal;
                await loadDirectMessages();
                setMsg(els.chatMsg, 'User added to this message thread.');
            } catch (err) { setMsg(els.chatMsg, err.message, true); }
        }));
    }

    if (els.aptForm) {
        els.aptForm.addEventListener('submit', (e) => {
            e.preventDefault();
            withBusy(els.aptCreateBtn, async () => {
                setMsg(els.chatMsg, '');
                const primaryUid = els.aptInvitee ? els.aptInvitee.value : '';
                const inviteeUids = [...new Set([...(primaryUid ? [primaryUid] : []), ...selectedMeetingInvitees])];
                if (!inviteeUids.length) { setMsg(els.chatMsg, 'Select at least one member for the meeting.', true); return; }
                const title = (els.aptTitle ? els.aptTitle.value : '').trim();
                const d = els.aptDate ? els.aptDate.value : selectedCalDay;
                const t = els.aptTime ? els.aptTime.value : '10:00';
                const startIso = new Date(`${d}T${t}`).toISOString();
                const durationMinutes = Number(els.aptDuration ? els.aptDuration.value : 30) || 30;
                const meetingUrl = (els.aptUrl ? els.aptUrl.value : '').trim();
                try {
                    const res = await api('/api/members-hub/appointments', {
                        method: 'POST',
                        body: JSON.stringify({ inviteeUids, title, startAt: startIso, durationMinutes, meetingUrl })
                    });
                    if (els.aptTitle) els.aptTitle.value = '';
                    if (els.aptUrl) els.aptUrl.value = '';
                    selectedMeetingInvitees.clear();
                    await loadCalendarAndDirectory();
                    if (els.dmTarget && res.appointment) els.dmTarget.value = `apt:${res.appointment.id}`;
                    await loadDirectMessages();
                    setMsg(els.chatMsg, 'Calendar meeting booked!');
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

    // ---- Dialog Open / Close & Topic Search ----
    if (els.search) {
        els.search.addEventListener('input', () => renderLog(false));
        els.search.addEventListener('keydown', (e) => { if (e.key === 'Escape' && els.search.value) { e.preventDefault(); e.stopPropagation(); els.search.value = ''; renderLog(true); } });
    }

    els.chat.addEventListener('click', () => {
        setMsg(els.chatMsg, '');
        expandedTopicId = '';
        renderTopics();
        switchHubTab('notes');
        els.dialog.showModal();
        loadMessages();
        clearInterval(pollTimer);
        pollTimer = setInterval(() => {
            if (!els.dialog.open || document.hidden) return;
            if (activeHubTab === 'topics') loadMessages();
            if (activeHubTab === 'messages') loadDirectMessages();
        }, 10000);
    });
    els.dialog.addEventListener('close', () => { clearInterval(pollTimer); pollTimer = null; expandedTopicId = ''; });

    els.form.addEventListener('submit', (e) => {
        e.preventDefault();
        const text = els.input.value.trim();
        if (!text) return;
        if (!expandedTopicId) {
            if (els.personalInput) els.personalInput.value = text;
            els.input.value = '';
            switchHubTab('notes');
            setMsg(els.chatMsg, 'Draft loaded in Updates & AI Brief. Click "Submit to Topics Chat" and confirm to publish it as a collapsed topic row.');
            if (els.personalPublishBtn) els.personalPublishBtn.focus();
            return;
        }
        withBusy(els.send, async () => {
            try {
                await api(`/api/members-hub/topics-feed/${encodeURIComponent(expandedTopicId)}/replies`, {
                    method: 'POST',
                    body: JSON.stringify({ text })
                });
                els.input.value = '';
                setMsg(els.chatMsg, '');
                await loadMessages();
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
