---
name: member-topic-interest-matcher
description: Categorizes confirmed AI Foundation Members Hub updates into 1-5 topic tags, detects genuinely interested active members across 3 weighted signals (published projects, Topics Chat replies, and complementary collaboration/regional signals), and dispatches privacy-safe bi-directional match messages across Gemini 3.5 Flash-Lite, Claude Haiku 4.5, gpt-6-luna, and deterministic fallbacks.
---

# AI Foundation — Member Topic & Project Interest Matcher Skill

Standard operating specification for running topic categorization, 3-signal member interest detection, and privacy-safe bi-directional match messaging inside the AI Foundation Members Hub (`membership.js`).

---

## 1. Privacy, Secret Redaction & Tenant Guardrails (Non-Negotiable)

1. **Secret Redaction First**: Every update (`rawNotes`) and every peer reply (`text`) MUST pass through `redactSecrets()` before entering any AI prompt or Firestore write (`[REDACTED_SECRET]`).
2. **Opaque Candidate Labels (`C1..C8`)**: Never send user UIDs, emails, Firebase tokens, or phone numbers to any AI model. Candidates are strictly labeled `C1..C8`.
3. **Partition Keys**: All persisted topic rows (`user_topic_update`), topic replies (`user_topic_reply`), and bi-directional match notices (`project_match_notice`) carry `tag: 'aifoundation'` and `businessId: '#aifoundation'`.
4. **Two-Step Confirmation & Zero Uploads**:
   - Publishing to **Topics Chat** and clearing `aifoundation_member_notes/{uid}` requires `{ confirmSubmit: true }`.
   - Deleting a topic, draft note, or match notification requires `{ confirmDelete: true }`.
   - Reject all file upload keys/payloads (`file`, `files`, `attachment`, `attachments`, `document`, `hasUploads`, base64 data URIs). Allow plain-text URLs (`http://` / `https://`) safely rendered as `textContent` / `<a>` nodes (never `innerHTML`).
5. **Active Member Gate**: Only active members (`status: 'active' | 'trialing'` within current period, `'access_code'`, or verified admin/superadmin) are eligible for matching and messaging.

---

## 2. Three-Pillar Interest Detection & Deterministic Rubric

Each peer (`peerEntries` aggregated across `aifoundation_member_chat` published updates/replies and unsubmitted `aifoundation_member_notes`) is scored deterministically from integer pillars $P, R, C \in [0, 100]$:

| Pillar | Weight | Source Signal | Scoring Basis |
| :--- | :--- | :--- | :--- |
| **P (Published Project Overlap)** | **45%** | Published `user_topic_update` rows & draft `aifoundation_member_notes` | Overlap on AI topic tags (`myCategories`) and stemmed domain keywords (with distinct-term boost for specific terms $\ge 6$ chars). |
| **R (Topic Chat Reply Engagement)** | **35%** | `user_topic_reply` comments on Topics Chat threads | Captures active members who have replied/engaged on related topic threads (`parentTopicId` categories + reply keyword stems), even when they have not published a project update yet. |
| **C (Complementary Collaboration)** | **20%** | Regional / stage / collaboration context (`cambodia`, `khmer`, `asean`, `australia`, `capstone`, `joint`, `pilot`, `intern`, `clinic`, `classroom`, `farmer`, `agritech`) | Gated (`C = 0` when `P === 0 && R === 0`) so generic words alone never match unrelated members. |

$$\text{InterestScore} = \text{Math.round}(P \times 0.45 + R \times 0.35 + C \times 0.20)$$

- **Qualification Threshold**: Deterministic fallback qualifies a member when `InterestScore >= 20` (top 3 matches sorted by `interestScore` descending).
- **Candidate Pre-Filter**: Only candidates with `P > 0 || R > 0` are surfaced into the top `C1..C8` slots for AI refinement, ensuring unrelated members are excluded before model evaluation.

---

## 3. Universal Low-Cost Model & MCP Adapter Compatibility

This skill runs identically across **all MCP-capable models**, including low-cost tiers (`gemini-3.5-flash-lite`, `claude-haiku-4-5`, `gpt-6-luna`):

1. **Adapter Dispatch (`invokeModelPrompt`)**:
   - **Gemini / `@google/genai`**: `client.interactions.create({ model, system_instruction, input })` -> `output_text`
   - **Claude / Anthropic MCP (`claude-haiku-4-5`)**: `client.messages.create({ model, max_tokens: 600, system, messages: [{ role: 'user', content: input }] })` -> concatenated text blocks
   - **OpenAI / Gateway MCP (`gpt-6-luna`)**: `client.chat.completions.create({ model, temperature: 0.1, messages: [...] })` -> `choices[0].message.content` (or `client.responses.create` -> `output_text`)
   - **Zero-API Deterministic Fallback**: Exact schema-compatible fallback runs automatically if keys are unset or any model returns invalid JSON.
2. **Flat Single-Pass Zod Contracts (`additionalProperties: false`)**:
   - `AiCategorizeTopicsSchema`: `{ shortTitle?: string, topics: string[1..5] }`
   - `AiProjectMatchesSchema`: `{ matches: Array<{ id: "C1".."C99", projectSummary: string }>[0..5] }`
   - No nested chain-of-thought objects; Markdown code fences stripped prior to `JSON.parse`.

---

## 4. Confirmed Submission, Cleanup & Two-Way Messaging

When `publishUserTopicUpdate(user, { rawNotes, confirmSubmit: true })` completes:
1. Categorizes update (`categorizeUpdateTopics`) -> AI always creates `shortTitle` and `1..5` topic tags.
2. Writes collapsed public topic row (`kind: 'user_topic_update'`) to `aifoundation_member_chat`.
3. Runs `findSimilarMemberProjects` across published topics, active replies, and draft notes.
4. Deletes `aifoundation_member_notes/{uid}` and resets `personalBox` to empty so the submitted update is removed from **Updates & AI Brief**.
5. Writes two `project_match_notice` documents into `aifoundation_member_messages` for each matched peer:
   - Peer notification (`notifyForUid: match.peerUid`): `[Similar Project Update] [Shared Topics] <Author> posted "<ShortTitle>": <Excerpt>`
   - Author notification (`notifyForUid: user.uid`): uses `[Interested Member Match]` when `matchSource === 'topic_reply_interest'`, otherwise `[Similar Project Match]`.
