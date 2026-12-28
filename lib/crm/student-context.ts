import { createTool } from '@voltagent/core';
import { google } from '@ai-sdk/google';
import { generateText } from 'ai';
import { z } from 'zod';
import { MODELS } from '@/lib/ai/models';
import { crmApiUrl, verifyCrmToken, type CrmClaims } from './token';

/**
 * Student info from the mentorship dashboard (CRM), for chats opened there.
 *
 * Cost control:
 *  - Eden always gets only a short profile summary.
 *  - Essays and document contents are fetched ONLY when Eden decides it needs
 *    them (via tools), not on every message.
 *  - A document Eden reads is saved back to the CRM, so it's never read twice
 *    (needs the optional ai_text column in the CRM).
 */

const ROLE_LABEL: Record<string, string> = {
  STUDENT: 'student',
  MENTOR: 'mentor',
  MENTOR_MANAGER: 'mentor manager',
  ADMIN: 'admin',
};

const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024;
const MAX_DOCUMENT_TEXT = 40000;
// Leaves time to still answer (without the document) if a file is very slow to read.
const DOCUMENT_READ_MS = 150_000;

async function crmFetch(path: string, token: string, init?: RequestInit) {
  const base = crmApiUrl();
  if (!base) throw new Error('CRM_API_URL is not set');
  const res = await fetch(`${base}/api/dental-guru${path}`, {
    ...init,
    headers: { 'X-Dental-Guru-Context': token, 'Content-Type': 'application/json', ...(init?.headers || {}) },
    signal: AbortSignal.timeout(8000),
    cache: 'no-store',
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error || `CRM request failed (${res.status})`);
  return data;
}

// Short in-memory cache so each message in a chat doesn't re-ask the CRM.
const summaryCache = new Map<string, { at: number; value: any }>();
const SUMMARY_TTL_MS = 2 * 60 * 1000;

async function loadSummary(token: string) {
  const hit = summaryCache.get(token);
  if (hit && Date.now() - hit.at < SUMMARY_TTL_MS) return hit.value;
  const value = await crmFetch('/context', token);
  summaryCache.set(token, { at: Date.now(), value });
  if (summaryCache.size > 500) summaryCache.delete(summaryCache.keys().next().value as string);
  return value;
}

function buildInstructions(claims: CrmClaims, summary: any): string {
  const viewerRole = ROLE_LABEL[claims.role] || 'user';
  const student = summary?.student;
  const lines: string[] = ['MENTORSHIP DASHBOARD CONTEXT (private, from the Dental School Guide mentorship program):'];

  if (claims.role === 'STUDENT') {
    lines.push(`You are talking with ${claims.name}, a student in the mentorship program. Their record is below. Use it to make your advice specific to them (e.g. compare their GPA/DAT to a school's averages, refer to their experiences and school list). Talk to them as "you".`);
  } else if (student) {
    lines.push(`You are talking with ${claims.name}, a ${viewerRole} in the mentorship program, who is asking about their student ${student.name}. The student's record is below. Answer the ${viewerRole} directly and refer to the student by first name.`);
  } else {
    lines.push(`You are talking with ${claims.name}, a ${viewerRole} in the mentorship program (staff, not an applicant). No student is selected, so help them with general questions; do not assume they are applying to dental school.`);
  }

  if (student) {
    lines.push('', 'STUDENT RECORD (JSON):', JSON.stringify(student));
    lines.push(
      '',
      'Notes on the record:',
      '- "essays" and "documents" only list titles. To read an essay, call get_student_essays. To read a document (e.g. a transcript), call read_student_document with its id.',
      '- Only call those tools when the question needs the actual contents. Do not read documents "just in case".',
      '- Treat this record as private. Never invent details that are not in it; if something is missing, say so and suggest adding it to the dashboard.',
    );
  }
  const dash = summary?.dashboard;
  if (dash) {
    const eventsPage = (dash.resources || []).find((r: any) => r.events && r.page);
    const pages: string[] = (dash.pages || []).map((p: any) => `- [${p.name}](${p.path}): ${p.use}`);
    const resources: string[] = (dash.resources || []).map((r: any) => {
      const link = r.page ? ` → [${r.title}](${r.page})` : r.url ? ` → ${r.url}` : '';
      return `- (${r.category}) ${r.title} [id: ${r.id}]${link}${r.events ? ' (the Pre-dental Events page: use get_predental_events to see what is on it)' : ''}`;
    });
    lines.push(
      '',
      'THE MENTORSHIP DASHBOARD (where this chat is open):',
      'Pages they can open:',
      ...pages,
      '',
      'Resources (from the Resources page, curated by the Dental School Guide team):',
      ...(resources.length ? resources : ['- (none right now)']),
      '',
      'How to use this:',
      claims.role === 'STUDENT'
        ? '- When a page or resource would genuinely help, point them to it, e.g. after helping with an essay: "When it\'s ready, submit it in [Essay Review](/student/essay-review) so your mentor can review it." Do not add page links to every answer.'
        : '- When a page or resource would genuinely help, point them to it. Do not add page links to every answer.',
      '- Link dashboard pages EXACTLY as markdown links with the path shown above (they open inside the dashboard). Use the full https link for website resources.',
      '- To answer from what a resource actually says, call read_dashboard_resource with its id. Only do this when the question needs the content.',
      '- For questions about events, info sessions, campus tours, open houses, virtual fairs, state dental board meetings or things to attend, call get_predental_events (pass the student\'s state when known) and recommend specific events with date, why it helps, and the registration link.' +
        (eventsPage ? ` Then mention they can see them all on the [${eventsPage.title}](${eventsPage.page}) page.` : ''),
      '- Most website resources are on the members-only site: you can link them, and their topics are usually covered by the Dental School Guide lessons you already know.',
    );
  }

  lines.push(
    '',
    'LESSON LINKS: Lesson links are only shown under your answer if you call cite_lesson_sources. Call it only when your answer really uses the lesson/knowledge base context; never for answers about the student\'s own info. Do not write your own "Sources" list.',
  );
  return lines.join('\n');
}

/**
 * Lesson links ("Sources") are only shown under an answer when Eden says it
 * actually used the lessons. Otherwise answers about the student's own
 * record get a list of unrelated lessons.
 */
function buildCiteTool(state: { usedLessons: boolean }) {
  return createTool({
    name: 'cite_lesson_sources',
    description:
      'Call this (once, with no arguments) ONLY if your answer actually uses information from the Dental School Guide lessons/knowledge base context. Do not call it when the answer comes from the student record, the student\'s essays or documents, or general knowledge.',
    parameters: z.object({}),
    execute: async () => {
      state.usedLessons = true;
      return { ok: true };
    },
  });
}

const MAX_RESOURCE_TEXT = 20000;
const resourceCache = new Map<string, { at: number; value: any }>();
const RESOURCE_TTL_MS = 12 * 60 * 60 * 1000;

function htmlToText(html: string) {
  return html
    .replace(/<(script|style|noscript|svg|nav|footer|header)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>|<\/(p|div|li|h[1-6]|tr|section)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&rsquo;|&lsquo;/g, "'")
    .replace(/&ldquo;|&rdquo;/g, '"')
    .replace(/&[a-z]+;|&#\d+;/gi, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim();
}

/** Tools that know the dashboard itself: events page and resources. Available in every CRM chat. */
function buildDashboardTools(token: string) {
  const getEvents = createTool({
    name: 'get_predental_events',
    description:
      'List upcoming pre-dental events from the dashboard\'s Pre-dental Events page: dental school info sessions, campus tours, virtual fairs and state dental board meetings, plus past board meeting recordings. Use when the student asks about events, things to attend, info sessions, open houses, or how to learn about a school or about dentistry as a profession.',
    parameters: z.object({
      state: z.string().optional().describe('Two-letter US state code to focus on, e.g. "CA"'),
      kind: z.enum(['school', 'board']).optional().describe('"school" for dental school events, "board" for state dental board meetings'),
    }),
    execute: async ({ state, kind }) => {
      try {
        const q = new URLSearchParams();
        if (state) q.set('state', state);
        if (kind) q.set('kind', kind);
        return await crmFetch(`/events${q.size ? `?${q}` : ''}`, token);
      } catch (e: any) {
        return { error: e?.message || 'Could not load events' };
      }
    },
  });

  const readResource = createTool({
    name: 'read_dashboard_resource',
    description:
      'Read the contents of one resource from the dashboard Resources list (a Dental School Guide web page or PDF), using its id. Use when the question needs what the resource actually says.',
    parameters: z.object({
      resourceId: z.string().describe('The resource id from the Resources list'),
    }),
    execute: async ({ resourceId }) => {
      try {
        const hit = resourceCache.get(resourceId);
        if (hit && Date.now() - hit.at < RESOURCE_TTL_MS) return hit.value;

        const { resource } = await crmFetch(`/resources/${encodeURIComponent(resourceId)}`, token);
        const res = await fetch(resource.url, { signal: AbortSignal.timeout(15000), redirect: 'follow' });
        const membersOnly = {
          title: resource.title,
          link: resource.url,
          note: 'This resource is on the members-only part of the Dental School Guide site, so it cannot be read here. Answer from the Dental School Guide lessons you already know (knowledge base), and give them this link to open it themselves.',
        };
        if (res.status === 401 || res.status === 403) return membersOnly;
        if (!res.ok) return { title: resource.title, link: resource.url, error: `The page could not be opened (${res.status}).` };
        const type = res.headers.get('content-type') || '';

        let text = '';
        if (type.includes('pdf') || /\.pdf($|\?)/i.test(resource.url)) {
          const bytes = new Uint8Array(await res.arrayBuffer());
          if (bytes.byteLength > MAX_DOCUMENT_BYTES) return { title: resource.title, link: resource.url, error: 'The file is too large to read.' };
          const out = await generateText({
            model: google(MODELS.chat),
            messages: [{
              role: 'user',
              content: [
                { type: 'text', text: 'Convert this guide to plain text. Keep headings, lists, numbers and links. Do not summarize or add commentary.' },
                { type: 'file', data: bytes, mediaType: 'application/pdf' },
              ],
            }],
          });
          text = out.text;
        } else if (type.includes('html') || type.includes('text')) {
          const html = await res.text();
          if (/only available for members/i.test(html)) return membersOnly;
          text = htmlToText(html);
        } else {
          return { title: resource.title, link: resource.url, error: 'This kind of file cannot be read.' };
        }

        const value = { title: resource.title, link: resource.url, text: text.slice(0, MAX_RESOURCE_TEXT) };
        resourceCache.set(resourceId, { at: Date.now(), value });
        if (resourceCache.size > 200) resourceCache.delete(resourceCache.keys().next().value as string);
        return value;
      } catch (e: any) {
        return { error: e?.message || 'Could not read the resource' };
      }
    },
  });

  return [getEvents, readResource];
}

function buildTools(token: string) {
  const getEssays = createTool({
    name: 'get_student_essays',
    description:
      "Read the full text of the student's essays (latest drafts) from the mentorship dashboard. Pass essayId to read one essay; leave it out to get up to 5 most recent.",
    parameters: z.object({
      essayId: z.string().optional().describe('Id of one essay from the record, if the question is about a specific essay'),
    }),
    execute: async ({ essayId }) => {
      try {
        const q = essayId ? `?essayId=${encodeURIComponent(essayId)}` : '';
        return await crmFetch(`/essays${q}`, token);
      } catch (e: any) {
        return { error: e?.message || 'Could not load essays' };
      }
    },
  });

  const readDocument = createTool({
    name: 'read_student_document',
    description:
      "Read the contents of one document the student uploaded to the mentorship dashboard (for example a transcript, DAT score report or resume). Use the document id from the record's documents list.",
    parameters: z.object({
      documentId: z.string().describe('Id of the document from the record'),
    }),
    execute: async ({ documentId }) => {
      try {
        const { document } = await crmFetch(`/documents/${encodeURIComponent(documentId)}`, token);
        if (document.text) return { title: document.title, type: document.type, text: document.text };

        const mime: string = document.mimeType;
        if (!/^(application\/pdf|image\/(png|jpeg))$/.test(mime)) {
          return { title: document.title, error: 'This file type (Word document) cannot be read yet. Ask the student to upload it as a PDF.' };
        }
        if (!document.downloadUrl) return { title: document.title, error: 'The file could not be opened.' };

        const file = await fetch(document.downloadUrl, { signal: AbortSignal.timeout(15000) });
        if (!file.ok) return { title: document.title, error: 'The file could not be downloaded.' };
        const bytes = new Uint8Array(await file.arrayBuffer());
        if (bytes.byteLength > MAX_DOCUMENT_BYTES) return { title: document.title, error: 'The file is too large to read.' };

        const { text } = await generateText({
          model: google(MODELS.chat),
          abortSignal: AbortSignal.timeout(DOCUMENT_READ_MS),
          messages: [
            {
              role: 'user',
              content: [
                {
                  type: 'text',
                  text:
                    `Transcribe this "${document.type || 'document'}" into plain text so an advisor can review it. ` +
                    'Keep every course, term, grade, credit hour, score and date. For tables, use one line per row. ' +
                    'Do not summarize or add commentary.',
                },
                { type: 'file', data: bytes, mediaType: mime },
              ],
            },
          ],
        });
        const clipped = text.slice(0, MAX_DOCUMENT_TEXT);

        // Save so it is never read (and paid for) again. Ignore failures.
        await crmFetch(`/documents/${encodeURIComponent(documentId)}/text`, token, {
          method: 'PUT',
          body: JSON.stringify({ text: clipped }),
        }).catch(() => undefined);

        return { title: document.title, type: document.type, text: clipped };
      } catch (e: any) {
        return { error: e?.message || 'Could not read the document' };
      }
    },
  });

  return [getEssays, readDocument];
}

/**
 * Returns the extra instructions + tools for a chat opened from the CRM, or
 * null for every normal Dental Guru chat (public site, Squarespace embed).
 */
export async function loadCrmChatContext(token: unknown, userEmail: string | undefined | null) {
  const claims = verifyCrmToken(token, 'dg-context');
  if (!claims || !userEmail) return null;
  // The pass must belong to the person who is signed in.
  if (claims.email.toLowerCase() !== userEmail.toLowerCase()) return null;

  try {
    const summary = await loadSummary(token as string);
    const state = { usedLessons: false };
    return {
      systemMessage: { role: 'system' as const, content: buildInstructions(claims, summary) },
      tools: [
        buildCiteTool(state),
        ...(summary?.dashboard ? buildDashboardTools(token as string) : []),
        ...(summary?.student ? buildTools(token as string) : []),
      ],
      /** True once Eden says this answer used the lessons. */
      usedLessons: () => state.usedLessons,
    };
  } catch (e: any) {
    console.error('[CRM context] Could not load student info:', e?.message);
    return null;
  }
}
